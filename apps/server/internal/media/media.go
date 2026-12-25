// Package media talks to the media server of calls, LiveKit (docs/specification.md 3.29, 5.15). It signs the
// tokens with which a browser joins a room, checks the signature of what the media server reports, and asks it who is
// in a room and to remove somebody. It needs no library of LiveKit: a token is a JSON Web Token signed with HMAC-SHA256
// and the API speaks JSON over HTTP (Twirp).
package media

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/prometheus/client_golang/prometheus"
)

const (
	// TokenLifetime is how long a token lets a browser join. It joins right after it got the token; the media
	// server then renews it over the connection itself.
	TokenLifetime = 2 * time.Minute
	// adminLifetime is how long a token of api for the API of the media server holds: one request.
	adminLifetime = time.Minute
	// leeway is how far the clocks of api and the media server may lie apart.
	leeway = time.Minute
	// requestTimeout bounds one request to the API of the media server.
	requestTimeout = 5 * time.Second
	// MaxEventSize bounds what api reads of a report of the media server; one is well under 8 KiB.
	MaxEventSize = 64 << 10
	maxAnswer    = 1 << 20
)

// What the media server reports (Event.Kind). Others, such as track_published, api leaves aside.
const (
	ParticipantJoined = "participant_joined"
	ParticipantLeft   = "participant_left"
	RoomFinished      = "room_finished"
)

// Sources a participant may send: microphone, camera, and a screen with its sound.
var sources = []string{"camera", "microphone", "screen_share", "screen_share_audio"}

// ErrNoRoom is the answer of the media server for a room that does not exist (any more).
var ErrNoRoom = errors.New("the media server has no such room")

// ErrUnsigned is a report without a valid signature of the media server.
var ErrUnsigned = errors.New("the report is not signed by the media server")

// Config is where the media server is and the key pair api shares with it.
type Config struct {
	// PublicURL is where browsers reach it; APIURL how api and worker do inside the cluster.
	PublicURL *url.URL
	APIURL    *url.URL
	Key       string
	Secret    string
}

// Server is the media server, seen from api and worker. It counts its requests and the reports it took as a
// metric (prometheus.Collector).
type Server struct {
	// public is the address the installation names, publicURL the one browsers open the signalling at.
	public    *url.URL
	publicURL string
	apiURL    *url.URL
	key       string
	secret    []byte
	client    *http.Client
	now       func() time.Time
	requests  *prometheus.CounterVec
}

// Operations against the media server, the label of the metric.
const (
	opParticipants = "participants"
	opRemove       = "remove"
	opClose        = "close"
	opEvent        = "event"
)

// New returns the media server of cfg.
func New(cfg Config) *Server {
	requests := prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "nacho_media_requests_total",
		Help: "Requests to the API of the media server of calls and reports from it, by operation and result: ok, or error.",
	}, []string{"operation", "result"})
	// Every series from the start: a rate over a counter that appears late misses its first increase.
	for _, operation := range []string{opParticipants, opRemove, opClose, opEvent} {
		requests.WithLabelValues(operation, "ok")
		requests.WithLabelValues(operation, "error")
	}
	public := *cfg.PublicURL
	// Browsers open the signalling as a WebSocket at the same host.
	public.Scheme = "wss"
	return &Server{
		public:    cfg.PublicURL,
		publicURL: public.String(),
		apiURL:    cfg.APIURL,
		key:       cfg.Key,
		secret:    []byte(cfg.Secret),
		client:    &http.Client{Timeout: requestTimeout},
		now:       time.Now,
		requests:  requests,
	}
}

func (s *Server) Describe(ch chan<- *prometheus.Desc) { s.requests.Describe(ch) }

func (s *Server) Collect(ch chan<- prometheus.Metric) { s.requests.Collect(ch) }

// WithClock makes the server read the time from now: a test checks how long tokens hold.
func (s *Server) WithClock(now func() time.Time) *Server {
	s.now = now
	return s
}

// URL is where a browser connects to with its token.
func (s *Server) URL() string { return s.publicURL }

// PublicURL is the address of the media server as the installation names it: scheme and host.
func (s *Server) PublicURL() *url.URL { return s.public }

// Grant is who joins which room under which name.
type Grant struct {
	Room string
	// Identity is the member, Name what the others see of them in the call.
	Identity string
	Name     string
	// Metadata comes back with the participant who joined with the token (Participant.Metadata). Everybody in the room
	// can read it.
	Metadata string
}

// videoGrant is what LiveKit lets a token do, as its claim "video" carries it.
type videoGrant struct {
	RoomJoin          bool     `json:"roomJoin,omitempty"`
	RoomAdmin         bool     `json:"roomAdmin,omitempty"`
	RoomCreate        bool     `json:"roomCreate,omitempty"`
	Room              string   `json:"room,omitempty"`
	CanPublish        *bool    `json:"canPublish,omitempty"`
	CanSubscribe      *bool    `json:"canSubscribe,omitempty"`
	CanPublishData    *bool    `json:"canPublishData,omitempty"`
	CanPublishSources []string `json:"canPublishSources,omitempty"`
}

type claims struct {
	Issuer    string      `json:"iss"`
	Subject   string      `json:"sub,omitempty"`
	NotBefore int64       `json:"nbf"`
	Expires   int64       `json:"exp"`
	Name      string      `json:"name,omitempty"`
	Metadata  string      `json:"metadata,omitempty"`
	Video     *videoGrant `json:"video,omitempty"`
	// SHA256 is the hash of the body of a report, base64.
	SHA256 string `json:"sha256,omitempty"`
}

// Token signs what lets a browser join the room of grant, as the member it names, with microphone, camera and
// screen. It holds until the time it returns.
func (s *Server) Token(grant Grant) (string, time.Time, error) {
	yes := true
	now := s.now()
	expires := now.Add(TokenLifetime)
	token, err := s.sign(claims{
		Issuer: s.key, Subject: grant.Identity, Name: grant.Name, Metadata: grant.Metadata,
		NotBefore: now.Add(-leeway).Unix(), Expires: expires.Unix(),
		Video: &videoGrant{
			RoomJoin: true, Room: grant.Room, CanPublish: &yes, CanSubscribe: &yes, CanPublishData: &yes,
			CanPublishSources: sources,
		},
	})
	return token, expires, err
}

var header = base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))

func (s *Server) sign(c claims) (string, error) {
	payload, err := json.Marshal(c)
	if err != nil {
		return "", fmt.Errorf("encode the claims of a token: %w", err)
	}
	signed := header + "." + base64.RawURLEncoding.EncodeToString(payload)
	return signed + "." + base64.RawURLEncoding.EncodeToString(s.mac(signed)), nil
}

func (s *Server) mac(signed string) []byte {
	mac := hmac.New(sha256.New, s.secret)
	mac.Write([]byte(signed))
	return mac.Sum(nil)
}

// verify checks a token of the media server: signed with the shared secret, issued for the shared key, and valid now.
func (s *Server) verify(token string) (claims, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return claims{}, ErrUnsigned
	}
	var head struct {
		Alg string `json:"alg"`
	}
	rawHead, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil || json.Unmarshal(rawHead, &head) != nil || head.Alg != "HS256" {
		return claims{}, ErrUnsigned
	}
	signature, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || !hmac.Equal(signature, s.mac(parts[0]+"."+parts[1])) {
		return claims{}, ErrUnsigned
	}
	rawClaims, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return claims{}, ErrUnsigned
	}
	var c claims
	if err := json.Unmarshal(rawClaims, &c); err != nil || c.Issuer != s.key {
		return claims{}, ErrUnsigned
	}
	now := s.now()
	if (c.NotBefore != 0 && now.Add(leeway).Unix() < c.NotBefore) || now.Add(-leeway).Unix() > c.Expires {
		return claims{}, ErrUnsigned
	}
	return c, nil
}

// Participant is somebody in a room: the member, and the session of this connection. Who joins again after a lost
// connection comes back with a new session.
type Participant struct {
	Identity string
	Session  string
	// Metadata is what the token they joined with carries (Grant.Metadata), also after the media server renewed it.
	Metadata string
}

// Event is what the media server reports.
type Event struct {
	ID   string
	Kind string
	Room string
	// Participant is who joined or left; empty for a room.
	Participant Participant
	At          time.Time
}

// seconds is a whole number of seconds that protobuf's JSON writes as a string.
type seconds int64

func (n *seconds) UnmarshalJSON(raw []byte) error {
	value, err := strconv.ParseInt(strings.Trim(string(raw), `"`), 10, 64)
	*n = seconds(value)
	return err
}

// Event checks the signature of a report of the media server and reads it. authorization is the header the report
// came with, body the report: the token signs its hash.
func (s *Server) Event(authorization string, body []byte) (Event, error) {
	c, err := s.verify(authorization)
	if err == nil {
		sum := sha256.Sum256(body)
		expected := base64.StdEncoding.EncodeToString(sum[:])
		if !hmac.Equal([]byte(c.SHA256), []byte(expected)) {
			err = ErrUnsigned
		}
	}
	if err != nil {
		s.requests.WithLabelValues(opEvent, "error").Inc()
		return Event{}, err
	}
	var raw struct {
		ID    string `json:"id"`
		Event string `json:"event"`
		Room  *struct {
			Name string `json:"name"`
		} `json:"room"`
		Participant *struct {
			Sid      string `json:"sid"`
			Identity string `json:"identity"`
			Metadata string `json:"metadata"`
		} `json:"participant"`
		CreatedAt seconds `json:"createdAt"`
	}
	if err := json.Unmarshal(body, &raw); err != nil {
		s.requests.WithLabelValues(opEvent, "error").Inc()
		return Event{}, fmt.Errorf("read a report of the media server: %w", err)
	}
	if raw.Room == nil {
		s.requests.WithLabelValues(opEvent, "error").Inc()
		return Event{}, errors.New("a report of the media server names no room")
	}
	event := Event{ID: raw.ID, Kind: raw.Event, Room: raw.Room.Name, At: time.Unix(int64(raw.CreatedAt), 0)}
	if raw.CreatedAt == 0 {
		event.At = s.now()
	}
	if raw.Participant != nil {
		event.Participant = Participant{
			Identity: raw.Participant.Identity, Session: raw.Participant.Sid, Metadata: raw.Participant.Metadata,
		}
	}
	s.requests.WithLabelValues(opEvent, "ok").Inc()
	return event, nil
}

// Participants is who is in room now. A room that does not exist has nobody in it: LiveKit answers it with an empty
// list, as for a room everybody left, and a 404 counts the same.
func (s *Server) Participants(ctx context.Context, room string) ([]Participant, error) {
	var answer struct {
		Participants []struct {
			Sid      string `json:"sid"`
			Identity string `json:"identity"`
			Metadata string `json:"metadata"`
		} `json:"participants"`
	}
	err := s.call(ctx, opParticipants, "ListParticipants", admin(room), map[string]string{"room": room}, &answer)
	if errors.Is(err, ErrNoRoom) {
		return []Participant{}, nil
	}
	if err != nil {
		return nil, err
	}
	participants := make([]Participant, 0, len(answer.Participants))
	for _, p := range answer.Participants {
		participants = append(participants, Participant{Identity: p.Identity, Session: p.Sid, Metadata: p.Metadata})
	}
	return participants, nil
}

// Remove takes the member identity out of room. Somebody who is not there, or a room that does not exist, is no
// error: they are out.
func (s *Server) Remove(ctx context.Context, room, identity string) error {
	err := s.call(ctx, opRemove, "RemoveParticipant", admin(room), map[string]string{"room": room, "identity": identity}, nil)
	if errors.Is(err, ErrNoRoom) {
		return nil
	}
	return err
}

// Close deletes room: whoever is in it is out at once, with the reason that the room was deleted. A room that does
// not exist is no error. Somebody whose token still holds could open it anew by joining; the report of that join
// closes it again.
func (s *Server) Close(ctx context.Context, room string) error {
	// LiveKit lets only a token that may create rooms delete one.
	err := s.call(ctx, opClose, "DeleteRoom", videoGrant{RoomCreate: true}, map[string]string{"room": room}, nil)
	if errors.Is(err, ErrNoRoom) {
		return nil
	}
	return err
}

// admin is what api needs to manage the people in room.
func admin(room string) videoGrant {
	return videoGrant{RoomAdmin: true, Room: room}
}

// call makes one request to the room service of the media server, with a token that grants what the method needs.
func (s *Server) call(ctx context.Context, operation, method string, grant videoGrant, request, answer any) (err error) {
	defer func() {
		result := "ok"
		if err != nil && !errors.Is(err, ErrNoRoom) {
			result = "error"
		}
		s.requests.WithLabelValues(operation, result).Inc()
	}()
	now := s.now()
	token, err := s.sign(claims{
		Issuer: s.key, NotBefore: now.Add(-leeway).Unix(), Expires: now.Add(adminLifetime).Unix(),
		Video: &grant,
	})
	if err != nil {
		return err
	}
	body, err := json.Marshal(request)
	if err != nil {
		return fmt.Errorf("encode a request to the media server: %w", err)
	}
	address := s.apiURL.JoinPath("twirp", "livekit.RoomService", method).String()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, address, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("build a request to the media server: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := s.client.Do(req)
	if err != nil {
		return fmt.Errorf("%s at the media server: %w", method, err)
	}
	defer func() { _ = resp.Body.Close() }()
	content, err := io.ReadAll(io.LimitReader(resp.Body, maxAnswer))
	if err != nil {
		return fmt.Errorf("read the answer of the media server to %s: %w", method, err)
	}
	if resp.StatusCode != http.StatusOK {
		var failure struct {
			Code string `json:"code"`
		}
		// The code only makes the error clearer: an answer that is no JSON, such as the page of a proxy, leaves it empty,
		// and the status alone decides.
		_ = json.Unmarshal(content, &failure)
		if resp.StatusCode == http.StatusNotFound || failure.Code == "not_found" {
			return ErrNoRoom
		}
		return fmt.Errorf("%s at the media server: status %d, %s", method, resp.StatusCode, failure.Code)
	}
	if answer == nil {
		return nil
	}
	if err := json.Unmarshal(content, answer); err != nil {
		return fmt.Errorf("read the answer of the media server to %s: %w", method, err)
	}
	return nil
}
