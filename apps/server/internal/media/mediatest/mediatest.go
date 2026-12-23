// Package mediatest stands in for LiveKit in tests: its room service, as far as api and worker call it, and the
// signed reports it sends when somebody joins or leaves a room.
package mediatest

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Key and Secret are the key pair of the stand-in.
const (
	Key    = "nacho-test"
	Secret = "a-test-secret-of-at-least-thirty-two-characters"
)

// Participant is somebody in a room of the stand-in.
type Participant struct {
	Identity string
	Session  string
	// Metadata is what the token they joined with carries (JoinWith).
	Metadata string
}

// LiveKit is the stand-in. Its rooms change only through Join, JoinWith, Leave, Finish and what api or worker remove.
type LiveKit struct {
	URL     *url.URL
	mu      sync.Mutex
	rooms   map[string][]Participant
	removed []string
	closed  []string
	failing bool
	session int
}

// New starts the stand-in until the test ends.
func New(t *testing.T) *LiveKit {
	t.Helper()
	l := &LiveKit{rooms: map[string][]Participant{}}
	server := httptest.NewServer(http.HandlerFunc(l.serve))
	t.Cleanup(server.Close)
	l.URL, _ = url.Parse(server.URL)
	return l
}

// Fail makes the room service answer every request with an error until it is called with false.
func (l *LiveKit) Fail(failing bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.failing = failing
}

// In is who is in a room now.
func (l *LiveKit) In(room string) []Participant {
	l.mu.Lock()
	defer l.mu.Unlock()
	return slices.Clone(l.rooms[room])
}

// Removed is whom api or worker took out of which room, as "room identity", in order.
func (l *LiveKit) Removed() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return slices.Clone(l.removed)
}

// Closed is which rooms api or worker deleted, in order.
func (l *LiveKit) Closed() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return slices.Clone(l.closed)
}

// Join puts identity into room, without telling anybody, and returns the session. It carries no metadata, as with a
// token of a release before metadata.
func (l *LiveKit) Join(room, identity string) Participant {
	return l.join(room, Participant{Identity: identity})
}

// JoinWith joins the room a token of api opens, as the browser does, without telling anybody. As LiveKit: whoever is in
// the room under the same identity makes room for the new session.
func (l *LiveKit) JoinWith(t *testing.T, token string) (string, Participant) {
	t.Helper()
	claims := Claims(token)
	video, _ := claims["video"].(map[string]any)
	room, _ := video["room"].(string)
	identity, _ := claims["sub"].(string)
	metadata, _ := claims["metadata"].(string)
	if room == "" || identity == "" || video["roomJoin"] != true {
		t.Fatalf("a token that opens no room: %v", claims)
	}
	l.mu.Lock()
	l.rooms[room] = slices.DeleteFunc(l.rooms[room], func(p Participant) bool { return p.Identity == identity })
	l.mu.Unlock()
	return room, l.join(room, Participant{Identity: identity, Metadata: metadata})
}

func (l *LiveKit) join(room string, p Participant) Participant {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.session++
	p.Session = fmt.Sprintf("PA_%d", l.session)
	l.rooms[room] = append(l.rooms[room], p)
	return p
}

// Leave takes a session out of room, without telling anybody.
func (l *LiveKit) Leave(room string, p Participant) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.rooms[room] = slices.DeleteFunc(l.rooms[room], func(q Participant) bool { return q == p })
}

// Finish closes room, without telling anybody.
func (l *LiveKit) Finish(room string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.rooms, room)
}

// Report is what the media server sends to api: the header Authorization and the body.
type Report struct {
	Authorization string
	Body          []byte
}

// Joined is the report that p joined room.
func Joined(room string, p Participant) Report {
	return report(map[string]any{
		"event": "participant_joined", "room": map[string]any{"name": room, "sid": "RM_1"},
		"participant": map[string]any{"sid": p.Session, "identity": p.Identity, "state": "ACTIVE", "metadata": p.Metadata},
	})
}

// Left is the report that p left room.
func Left(room string, p Participant) Report {
	return report(map[string]any{
		"event": "participant_left", "room": map[string]any{"name": room, "sid": "RM_1"},
		"participant": map[string]any{"sid": p.Session, "identity": p.Identity, "state": "DISCONNECTED", "metadata": p.Metadata},
	})
}

// Finished is the report that room closed.
func Finished(room string) Report {
	return report(map[string]any{"event": "room_finished", "room": map[string]any{"name": room, "sid": "RM_1"}})
}

var reports atomic.Int64

func report(event map[string]any) Report {
	event["id"] = fmt.Sprintf("EV_%d", reports.Add(1))
	event["createdAt"] = fmt.Sprint(time.Now().Unix())
	body, _ := json.Marshal(event)
	sum := sha256.Sum256(body)
	now := time.Now()
	return Report{Authorization: Sign(map[string]any{
		"iss": Key, "nbf": now.Unix(), "exp": now.Add(5 * time.Minute).Unix(), "sha256": base64.StdEncoding.EncodeToString(sum[:]),
	}), Body: body}
}

// Sign signs claims with the secret of the stand-in, as LiveKit does.
func Sign(claims map[string]any) string {
	payload, _ := json.Marshal(claims)
	signed := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`)) + "." + base64.RawURLEncoding.EncodeToString(payload)
	mac := hmac.New(sha256.New, []byte(Secret))
	mac.Write([]byte(signed))
	return signed + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

// Claims reads the claims of a token after checking its signature; nil if it does not hold.
func Claims(token string) map[string]any {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil
	}
	mac := hmac.New(sha256.New, []byte(Secret))
	mac.Write([]byte(parts[0] + "." + parts[1]))
	if base64.RawURLEncoding.EncodeToString(mac.Sum(nil)) != parts[2] {
		return nil
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return nil
	}
	var claims map[string]any
	if json.Unmarshal(raw, &claims) != nil {
		return nil
	}
	return claims
}

func (l *LiveKit) serve(w http.ResponseWriter, r *http.Request) {
	claims := Claims(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
	var body map[string]string
	content, _ := io.ReadAll(r.Body)
	_ = json.Unmarshal(content, &body)
	video, _ := claims["video"].(map[string]any)
	allowed := video["roomAdmin"] == true && video["room"] == body["room"]
	if r.URL.Path == "/twirp/livekit.RoomService/DeleteRoom" {
		// As LiveKit: deleting a room takes a token that may create rooms.
		allowed = video["roomCreate"] == true
	}
	if claims == nil || claims["iss"] != Key || !allowed {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"code":"unauthenticated","msg":"permissions denied"}`))
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.failing {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	if r.URL.Path == "/twirp/livekit.RoomService/DeleteRoom" {
		l.closed = append(l.closed, body["room"])
		delete(l.rooms, body["room"])
		_, _ = w.Write([]byte(`{}`))
		return
	}
	people, ok := l.rooms[body["room"]]
	if !ok && r.URL.Path == "/twirp/livekit.RoomService/ListParticipants" {
		// As LiveKit: a room that does not exist has nobody in it.
		_, _ = w.Write([]byte(`{"participants":[]}`))
		return
	}
	if !ok {
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"code":"not_found","msg":"requested room does not exist"}`))
		return
	}
	switch r.URL.Path {
	case "/twirp/livekit.RoomService/ListParticipants":
		list := []map[string]any{}
		for _, p := range people {
			list = append(list, map[string]any{"sid": p.Session, "identity": p.Identity, "state": "ACTIVE", "metadata": p.Metadata})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"participants": list})
	case "/twirp/livekit.RoomService/RemoveParticipant":
		l.removed = append(l.removed, body["room"]+" "+body["identity"])
		if !slices.ContainsFunc(people, func(p Participant) bool { return p.Identity == body["identity"] }) {
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"code":"not_found","msg":"participant not found"}`))
			return
		}
		l.rooms[body["room"]] = slices.DeleteFunc(people, func(p Participant) bool { return p.Identity == body["identity"] })
		_, _ = w.Write([]byte(`{}`))
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}
