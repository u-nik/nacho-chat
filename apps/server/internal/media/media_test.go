package media

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus/testutil"
)

const (
	key    = "nacho"
	secret = "a-secret-of-at-least-thirty-two-characters"
)

var moment = time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)

func server(t *testing.T, api string) *Server {
	t.Helper()
	apiURL, err := url.Parse(api)
	if err != nil {
		t.Fatal(err)
	}
	public, _ := url.Parse("https://calls.nacho.example")
	return New(Config{PublicURL: public, APIURL: apiURL, Key: key, Secret: secret}).WithClock(func() time.Time { return moment })
}

// decode reads the claims of a token after checking its signature with the shared secret, as LiveKit does.
func decode(t *testing.T, token string) map[string]any {
	t.Helper()
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		t.Fatalf("token %q has %d parts", token, len(parts))
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(parts[0] + "." + parts[1]))
	if base64.RawURLEncoding.EncodeToString(mac.Sum(nil)) != parts[2] {
		t.Fatal("the signature does not match the shared secret")
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		t.Fatal(err)
	}
	var claims map[string]any
	if err := json.Unmarshal(raw, &claims); err != nil {
		t.Fatal(err)
	}
	return claims
}

func TestTokenLetsTheMemberJoinTheirRoomOnly(t *testing.T) {
	s := server(t, "http://nacho-calls:7880")
	if s.URL() != "wss://calls.nacho.example" {
		t.Errorf("URL = %q", s.URL())
	}
	token, expires, err := s.Token(Grant{Room: "room-1", Identity: "member-1", Name: "Ada", Metadata: "join-1"})
	if err != nil {
		t.Fatal(err)
	}
	if !expires.Equal(moment.Add(TokenLifetime)) {
		t.Errorf("expires = %v", expires)
	}
	claims := decode(t, token)
	if claims["iss"] != key || claims["sub"] != "member-1" || claims["name"] != "Ada" || claims["metadata"] != "join-1" {
		t.Errorf("claims = %v", claims)
	}
	if claims["exp"] != float64(moment.Add(TokenLifetime).Unix()) {
		t.Errorf("exp = %v", claims["exp"])
	}
	video, _ := claims["video"].(map[string]any)
	if video["room"] != "room-1" || video["roomJoin"] != true || video["canPublish"] != true || video["canSubscribe"] != true {
		t.Errorf("video = %v", video)
	}
	if video["roomAdmin"] != nil || video["roomCreate"] != nil || video["roomList"] != nil || video["roomRecord"] != nil || video["canUpdateOwnMetadata"] != nil {
		t.Errorf("a browser's token is no more than a join: %v", video)
	}
	got, _ := video["canPublishSources"].([]any)
	if len(got) != len(sources) {
		t.Errorf("sources = %v", got)
	}
}

// report builds what the media server sends: the body, and the token over its hash.
func report(t *testing.T, s *Server, body string, change func(*claims)) string {
	t.Helper()
	sum := sha256.Sum256([]byte(body))
	c := claims{
		Issuer: key, NotBefore: moment.Unix(), Expires: moment.Add(5 * time.Minute).Unix(),
		SHA256: base64.StdEncoding.EncodeToString(sum[:]),
	}
	if change != nil {
		change(&c)
	}
	token, err := s.sign(c)
	if err != nil {
		t.Fatal(err)
	}
	return token
}

const joined = `{"event":"participant_joined","room":{"sid":"RM_1","name":"room-1","creationTime":"1766145500"},` +
	`"participant":{"sid":"PA_1","identity":"member-1","state":"ACTIVE","metadata":"join-1","joinedAt":"1766145600"},` +
	`"id":"EV_1","createdAt":"1766145600"}`

func TestEventReadsASignedReport(t *testing.T) {
	s := server(t, "http://nacho-calls:7880")
	event, err := s.Event(report(t, s, joined, nil), []byte(joined))
	if err != nil {
		t.Fatal(err)
	}
	want := Event{
		ID: "EV_1", Kind: ParticipantJoined, Room: "room-1",
		Participant: Participant{Identity: "member-1", Session: "PA_1", Metadata: "join-1"}, At: time.Unix(1766145600, 0),
	}
	if event != want {
		t.Errorf("event = %+v", event)
	}
	if got := testutil.ToFloat64(s.requests.WithLabelValues(opEvent, "ok")); got != 1 {
		t.Errorf("counted %v reports", got)
	}
}

func TestEventRefusesWhatTheMediaServerDidNotSign(t *testing.T) {
	s := server(t, "http://nacho-calls:7880")
	other := New(Config{
		PublicURL: &url.URL{Scheme: "https", Host: "x"}, APIURL: &url.URL{Scheme: "http", Host: "x"},
		Key: key, Secret: "another-secret-of-thirty-two-characters",
	}).WithClock(func() time.Time { return moment })
	cases := map[string]struct {
		authorization string
		body          string
	}{
		"no token":           {"", joined},
		"bearer":             {"Bearer " + report(t, s, joined, nil), joined},
		"other secret":       {report(t, other, joined, nil), joined},
		"other key":          {report(t, s, joined, func(c *claims) { c.Issuer = "someone" }), joined},
		"other body":         {report(t, s, joined, nil), strings.Replace(joined, "member-1", "member-2", 1)},
		"expired":            {report(t, s, joined, func(c *claims) { c.Expires = moment.Add(-2 * time.Minute).Unix() }), joined},
		"not yet":            {report(t, s, joined, func(c *claims) { c.NotBefore = moment.Add(2 * time.Minute).Unix() }), joined},
		"no hash":            {report(t, s, joined, func(c *claims) { c.SHA256 = "" }), joined},
		"tampered signature": {report(t, s, joined, nil) + "x", joined},
	}
	for name, c := range cases {
		if _, err := s.Event(c.authorization, []byte(c.body)); !errors.Is(err, ErrUnsigned) {
			t.Errorf("%s: err = %v", name, err)
		}
	}
	// A token whose header names no algorithm, or another one, is no signature either.
	parts := strings.Split(report(t, s, joined, nil), ".")
	none := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"none"}`)) + "." + parts[1] + "."
	if _, err := s.Event(none, []byte(joined)); !errors.Is(err, ErrUnsigned) {
		t.Errorf("alg none: err = %v", err)
	}
	if got := testutil.ToFloat64(s.requests.WithLabelValues(opEvent, "error")); got != float64(len(cases)+1) {
		t.Errorf("counted %v refused reports", got)
	}
}

// roomService stands in for the room service of LiveKit.
type roomService struct {
	t        *testing.T
	rooms    map[string][]string
	requests []string
}

func (r *roomService) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	token := strings.TrimPrefix(req.Header.Get("Authorization"), "Bearer ")
	claims := decode(r.t, token)
	video, _ := claims["video"].(map[string]any)
	var body map[string]string
	content, _ := io.ReadAll(req.Body)
	_ = json.Unmarshal(content, &body)
	r.requests = append(r.requests, req.URL.Path+" "+body["room"]+" "+body["identity"])
	allowed := video["roomAdmin"] == true && video["room"] == body["room"]
	if req.URL.Path == "/twirp/livekit.RoomService/DeleteRoom" {
		// As LiveKit: deleting a room takes a token that may create rooms; the administrator of the room may not.
		allowed = video["roomCreate"] == true
	}
	if !allowed || req.Header.Get("Content-Type") != "application/json" {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"code":"unauthenticated","msg":"permissions denied"}`))
		return
	}
	people, ok := r.rooms[body["room"]]
	if !ok {
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"code":"not_found","msg":"requested room does not exist"}`))
		return
	}
	switch req.URL.Path {
	case "/twirp/livekit.RoomService/ListParticipants":
		var answer struct {
			Participants []map[string]any `json:"participants"`
		}
		for _, identity := range people {
			answer.Participants = append(answer.Participants, map[string]any{"sid": "PA_" + identity, "identity": identity, "metadata": "join-" + identity, "joinedAt": "1766145600"})
		}
		_ = json.NewEncoder(w).Encode(answer)
	case "/twirp/livekit.RoomService/RemoveParticipant":
		if !slices.Contains(people, body["identity"]) {
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"code":"not_found","msg":"participant not found"}`))
			return
		}
		r.rooms[body["room"]] = slices.DeleteFunc(people, func(p string) bool { return p == body["identity"] })
		_, _ = w.Write([]byte(`{}`))
	case "/twirp/livekit.RoomService/DeleteRoom":
		delete(r.rooms, body["room"])
		_, _ = w.Write([]byte(`{}`))
	default:
		w.WriteHeader(http.StatusInternalServerError)
	}
}

func TestParticipantsAndRemove(t *testing.T) {
	rooms := &roomService{t: t, rooms: map[string][]string{"room-1": {"member-1", "member-2"}}}
	api := httptest.NewServer(rooms)
	defer api.Close()
	s := server(t, api.URL)
	ctx := context.Background()

	people, err := s.Participants(ctx, "room-1")
	if err != nil || len(people) != 2 || people[0] != (Participant{Identity: "member-1", Session: "PA_member-1", Metadata: "join-member-1"}) {
		t.Fatalf("participants = %+v, %v", people, err)
	}
	// A room that does not exist has nobody in it.
	if people, err := s.Participants(ctx, "room-2"); err != nil || len(people) != 0 {
		t.Errorf("a room that does not exist: %+v, %v", people, err)
	}
	if err := s.Remove(ctx, "room-1", "member-1"); err != nil {
		t.Fatal(err)
	}
	// Who is out already, and a room that is gone, are no error.
	if err := s.Remove(ctx, "room-1", "member-1"); err != nil {
		t.Errorf("remove again: %v", err)
	}
	if err := s.Remove(ctx, "room-2", "member-1"); err != nil {
		t.Errorf("remove from a room that does not exist: %v", err)
	}
	if !slices.Equal(rooms.rooms["room-1"], []string{"member-2"}) {
		t.Errorf("room-1 = %v", rooms.rooms["room-1"])
	}
	if got := testutil.ToFloat64(s.requests.WithLabelValues(opRemove, "ok")); got != 3 {
		t.Errorf("counted %v removals", got)
	}
}

func TestCloseDeletesTheRoom(t *testing.T) {
	rooms := &roomService{t: t, rooms: map[string][]string{"room-1": {"member-1", "member-2"}}}
	api := httptest.NewServer(rooms)
	defer api.Close()
	s := server(t, api.URL)
	ctx := context.Background()

	if err := s.Close(ctx, "room-1"); err != nil {
		t.Fatal(err)
	}
	if _, there := rooms.rooms["room-1"]; there {
		t.Errorf("room-1 is still there: %v", rooms.rooms)
	}
	// A room that is gone already is no error.
	if err := s.Close(ctx, "room-1"); err != nil {
		t.Errorf("close again: %v", err)
	}
	if got := testutil.ToFloat64(s.requests.WithLabelValues(opClose, "ok")); got != 2 {
		t.Errorf("counted %v closings", got)
	}
}

func TestAFailingMediaServerIsAnError(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer api.Close()
	s := server(t, api.URL)
	if _, err := s.Participants(context.Background(), "room-1"); err == nil || errors.Is(err, ErrNoRoom) {
		t.Errorf("participants: %v", err)
	}
	if err := s.Remove(context.Background(), "room-1", "member-1"); err == nil {
		t.Error("remove: no error")
	}
	if err := s.Close(context.Background(), "room-1"); err == nil {
		t.Error("close: no error")
	}
	if got := testutil.ToFloat64(s.requests.WithLabelValues(opParticipants, "error")); got != 1 {
		t.Errorf("counted %v failed requests", got)
	}
}
