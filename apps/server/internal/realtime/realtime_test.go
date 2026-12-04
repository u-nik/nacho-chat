package realtime

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

const origin = "https://app.nacho.example"

// fakeSessions knows sessions by the value of their cookie.
type fakeSessions struct {
	mu      sync.Mutex
	byToken map[string]auth.Identity
	ended   map[uuid.UUID]bool
	fail    error
	// afterLookup runs once a handshake has found its session, before the connection is registered.
	afterLookup func()
}

func (f *fakeSessions) Lookup(_ context.Context, r *http.Request) (auth.Identity, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.fail != nil {
		return auth.Identity{}, f.fail
	}
	cookie, err := r.Cookie(auth.SessionCookie)
	if err != nil {
		return auth.Identity{}, auth.ErrNoSession
	}
	identity, ok := f.byToken[cookie.Value]
	if !ok || f.ended[identity.SessionID] {
		return auth.Identity{}, auth.ErrNoSession
	}
	if f.afterLookup != nil {
		f.afterLookup()
	}
	return identity, nil
}

func (f *fakeSessions) Active(_ context.Context, sessionID uuid.UUID) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.fail != nil {
		return false, f.fail
	}
	return !f.ended[sessionID], nil
}

func (f *fakeSessions) end(sessionID uuid.UUID) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.ended[sessionID] = true
}

type harness struct {
	server   *Server
	sessions *fakeSessions
	identity auth.Identity
	url      string
}

func newHarness(t *testing.T, configure func(*Server)) *harness {
	t.Helper()
	identity := auth.Identity{SessionID: uuid.New(), AccountID: uuid.New()}
	sessions := &fakeSessions{byToken: map[string]auth.Identity{"token": identity}, ended: map[uuid.UUID]bool{}}
	base, err := url.Parse(origin)
	if err != nil {
		t.Fatal(err)
	}
	server := NewServer(sessions, urls.New(base), prometheus.NewRegistry())
	if configure != nil {
		configure(server)
	}
	listener := httptest.NewServer(server)
	t.Cleanup(listener.Close)
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		server.Shutdown(ctx)
	})
	return &harness{server: server, sessions: sessions, identity: identity, url: "ws" + strings.TrimPrefix(listener.URL, "http")}
}

func (h *harness) dial(t *testing.T, fromOrigin, token string) (*websocket.Conn, *http.Response, error) {
	t.Helper()
	header := http.Header{}
	if fromOrigin != "" {
		header.Set("Origin", fromOrigin)
	}
	if token != "" {
		header.Set("Cookie", auth.SessionCookie+"="+token)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return websocket.Dial(ctx, h.url, &websocket.DialOptions{HTTPHeader: header})
}

// connect opens a connection of the signed-in browser and reads the hello event.
func (h *harness) connect(t *testing.T) *websocket.Conn {
	t.Helper()
	conn, _, err := h.dial(t, origin, "token")
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() { _ = conn.CloseNow() })
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	kind, payload, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read hello: %v", err)
	}
	var hello struct{ Type, Build string }
	if err := json.Unmarshal(payload, &hello); err != nil || kind != websocket.MessageText {
		t.Fatalf("first message is not a JSON text frame: %q (%v)", payload, err)
	}
	if hello.Type != "hello" || hello.Build == "" {
		t.Fatalf("first message = %q, want hello with the build", payload)
	}
	return conn
}

// closeStatus waits for the server to close the connection and returns the status it gave.
func closeStatus(t *testing.T, conn *websocket.Conn) websocket.StatusCode {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, _, err := conn.Read(ctx)
	if err == nil {
		t.Fatal("the server sent a message instead of closing the connection")
	}
	return websocket.CloseStatus(err)
}

// A WebSocket handshake is not covered by the same-origin policy: without the check, any page could
// open a connection with the cookie of the person looking at it.
func TestHandshakeIsOnlyForPagesOfTheApplicationWithASession(t *testing.T) {
	h := newHarness(t, nil)
	cases := map[string]struct {
		origin, token string
		status        int
		code          string
	}{
		"no origin":         {"", "token", http.StatusForbidden, "origin_rejected"},
		"foreign origin":    {"https://evil.example", "token", http.StatusForbidden, "origin_rejected"},
		"plain http origin": {"http://app.nacho.example", "token", http.StatusForbidden, "origin_rejected"},
		"no cookie":         {origin, "", http.StatusUnauthorized, "unauthenticated"},
		"unknown cookie":    {origin, "other", http.StatusUnauthorized, "unauthenticated"},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			conn, response, err := h.dial(t, tc.origin, tc.token)
			if err == nil {
				_ = conn.CloseNow()
				t.Fatal("the connection was accepted")
			}
			if response == nil || response.StatusCode != tc.status {
				t.Fatalf("response = %v, want status %d", response, tc.status)
			}
			var body struct{ Code string }
			if err := json.NewDecoder(response.Body).Decode(&body); err != nil || body.Code != tc.code {
				t.Errorf("error code = %q (%v), want %q", body.Code, err, tc.code)
			}
		})
	}
	if got := testutil.ToFloat64(h.server.gauge); got != 0 {
		t.Errorf("connection gauge = %v after rejected handshakes", got)
	}
}

func TestDatabaseErrorDuringHandshakeIsNotASignOut(t *testing.T) {
	h := newHarness(t, nil)
	h.sessions.fail = errors.New("database is down")

	_, response, err := h.dial(t, origin, "token")
	if err == nil || response == nil || response.StatusCode != http.StatusInternalServerError {
		t.Fatalf("response = %v, err = %v; want 500 so that the client retries instead of signing out", response, err)
	}
}

func TestConnectionGreetsWithTheBuildAndIsCounted(t *testing.T) {
	h := newHarness(t, nil)
	first := h.connect(t)
	h.connect(t)
	if got := testutil.ToFloat64(h.server.gauge); got != 2 {
		t.Errorf("connection gauge = %v, want 2", got)
	}

	_ = first.Close(websocket.StatusNormalClosure, "")
	deadline := time.Now().Add(5 * time.Second)
	for testutil.ToFloat64(h.server.gauge) != 1 {
		if time.Now().After(deadline) {
			t.Fatalf("connection gauge = %v after one tab closed, want 1", testutil.ToFloat64(h.server.gauge))
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestEndedSessionClosesAllItsConnections(t *testing.T) {
	h := newHarness(t, nil)
	tabs := []*websocket.Conn{h.connect(t), h.connect(t)}

	h.server.closeSession(h.identity.SessionID)
	for i, tab := range tabs {
		if status := closeStatus(t, tab); status != CloseSessionEnded {
			t.Errorf("tab %d closed with %d, want %d", i, status, CloseSessionEnded)
		}
	}
}

// A session that ends while its tab connects: the event comes before the connection is registered and
// finds nothing to close.
func TestConnectionOfASessionThatEndedDuringTheHandshakeIsClosed(t *testing.T) {
	h := newHarness(t, nil)
	h.sessions.afterLookup = func() {
		h.sessions.ended[h.identity.SessionID] = true
		go h.server.closeSession(h.identity.SessionID)
	}

	conn, _, err := h.dial(t, origin, "token")
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() { _ = conn.CloseNow() })
	if status := closeStatus(t, conn); status != CloseSessionEnded {
		t.Fatalf("closed with %d, want %d", status, CloseSessionEnded)
	}
}

// Events on NATS can get lost; the connection finds out by itself.
func TestConnectionNoticesEndedSessionWithoutAnEvent(t *testing.T) {
	h := newHarness(t, func(s *Server) { s.checkInterval = 20 * time.Millisecond })
	conn := h.connect(t)

	h.sessions.end(h.identity.SessionID)
	if status := closeStatus(t, conn); status != CloseSessionEnded {
		t.Fatalf("closed with %d, want %d", status, CloseSessionEnded)
	}
}

// An outage of the database must not disconnect everybody.
func TestConnectionStaysWhenTheSessionCheckFails(t *testing.T) {
	h := newHarness(t, func(s *Server) { s.checkInterval = 10 * time.Millisecond })
	conn := h.connect(t)
	h.sessions.mu.Lock()
	h.sessions.fail = errors.New("database is down")
	h.sessions.mu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Millisecond)
	defer cancel()
	_, _, err := conn.Read(ctx)
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("Read = %v; the connection must stay open while checks fail", err)
	}
}

func TestShutdownAsksClientsToReconnectElsewhere(t *testing.T) {
	h := newHarness(t, nil)
	conn := h.connect(t)

	done := make(chan struct{})
	go func() {
		defer close(done)
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		h.server.Shutdown(ctx)
	}()
	// From the moment the connections are told to go, no new one is accepted: it would be cut off
	// without a word when the process ends.
	for !h.server.isStopping() {
		time.Sleep(time.Millisecond)
	}
	_, early, err := h.dial(t, origin, "token")
	if err == nil || early == nil || early.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("while shutting down: response = %v, err = %v; want 503", early, err)
	}
	if status := closeStatus(t, conn); status != websocket.StatusGoingAway {
		t.Fatalf("closed with %d, want %d", status, websocket.StatusGoingAway)
	}
	<-done

	_, response, err := h.dial(t, origin, "token")
	if err == nil || response == nil || response.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("after shutdown: response = %v, err = %v; want 503", response, err)
	}
}
