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
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

const origin = "https://app.nacho.example"

// fakeSessions knows sessions by the value of their cookie.
type fakeSessions struct {
	mu      sync.Mutex
	byToken map[string]auth.Identity
	ended   map[uuid.UUID]bool
	fail    error
	// asked counts how often a connection asked whether its session exists.
	asked int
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
	f.asked++
	if f.fail != nil {
		return false, f.fail
	}
	return !f.ended[sessionID], nil
}

func (f *fakeSessions) askedTimes() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.asked
}

func (f *fakeSessions) end(sessionID uuid.UUID) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.ended[sessionID] = true
}

// fakeAudience says what each account listens to and who it is in its spaces.
type fakeAudience struct {
	mu       sync.Mutex
	subjects map[uuid.UUID][]string
	members  map[uuid.UUID][]events.Member
	fail     error
	// afterRead runs once, right after the next answer: a change committed between the answer of the
	// database and the moment the connection listens (onNextRead). afterEveryRead runs after each one.
	afterRead      func()
	afterEveryRead func()
	// reads counts the answers.
	reads int
}

func (f *fakeAudience) Of(_ context.Context, accountID uuid.UUID) (events.Audience, error) {
	f.mu.Lock()
	if f.fail != nil {
		err := f.fail
		f.mu.Unlock()
		return events.Audience{}, err
	}
	audience := events.Audience{
		Subjects: append([]string(nil), f.subjects[accountID]...),
		Members:  append([]events.Member(nil), f.members[accountID]...),
	}
	f.reads++
	change, always := f.afterRead, f.afterEveryRead
	f.afterRead = nil
	f.mu.Unlock()
	if change != nil {
		change()
	}
	if always != nil {
		always()
	}
	return audience, nil
}

// onEveryRead lets change happen right after every answer from now on.
func (f *fakeAudience) onEveryRead(change func()) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.afterEveryRead = change
}

// readCount returns how often the database was asked.
func (f *fakeAudience) readCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.reads
}

// onNextRead lets change happen right after the next answer, before the connection listens to it.
func (f *fakeAudience) onNextRead(change func()) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.afterRead = change
}

func (f *fakeAudience) set(accountID uuid.UUID, subjects ...string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.subjects[accountID] = subjects
}

func (f *fakeAudience) setMembers(accountID uuid.UUID, members ...events.Member) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.members[accountID] = members
}

// fakeBus stands in for NATS: whoever listens to a subject gets what is published on it.
type fakeBus struct {
	mu       sync.Mutex
	handlers map[string]func(subject string, payload []byte)
	// listened counts how often the pod started listening to a subject.
	listened map[string]int
	// failing names subjects the bus refuses to listen to.
	failing map[string]bool
	// synced counts how often the pod waited for the bus to know what it listens to.
	synced   int
	syncFail error
	// said is what the pod published itself, in its order.
	said []said
	// peers are the buses of other pods: what this one says, they hear as well.
	peers []*fakeBus
}

// said is one message a pod handed to the bus.
type said struct {
	subject string
	payload string
}

// Publish hands on what a pod says, to itself as well: NATS does the same.
func (b *fakeBus) Publish(subject string, payload []byte) error {
	b.mu.Lock()
	b.said = append(b.said, said{subject, string(payload)})
	peers := b.peers
	b.mu.Unlock()
	b.publish(subject, string(payload))
	for _, peer := range peers {
		peer.publish(subject, string(payload))
	}
	return nil
}

func (b *fakeBus) published() []said {
	b.mu.Lock()
	defer b.mu.Unlock()
	return append([]said(nil), b.said...)
}

// fakeStore stands in for the key-value store of NATS: an entry is written only at the revision it was
// read at, and revisions only ever grow.
type fakeStore struct {
	mu       sync.Mutex
	entries  map[string]storedEntry
	sequence uint64
	fail     error
	gets     int
	puts     int
	// beforePut runs once before the next write, outside the lock: another pod that is faster.
	beforePut func()
	// beforeGet runs once before the next read, outside the lock: something that happens while it is underway.
	beforeGet func()
	// conflicts is how many of the next writes lose against another pod.
	conflicts int
}

type storedEntry struct {
	value    []byte
	revision uint64
}

func newFakeStore() *fakeStore {
	return &fakeStore{entries: map[string]storedEntry{}}
}

// Get answers like NATS: a caller that gave up gets the error of its context.
func (f *fakeStore) Get(ctx context.Context, key string) ([]byte, uint64, error) {
	f.mu.Lock()
	hook := f.beforeGet
	f.beforeGet = nil
	f.mu.Unlock()
	if hook != nil {
		hook()
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.gets++
	if err := ctx.Err(); err != nil {
		return nil, 0, err
	}
	if f.fail != nil {
		return nil, 0, f.fail
	}
	entry, ok := f.entries[key]
	if !ok {
		return nil, 0, events.ErrNoEntry
	}
	return entry.value, entry.revision, nil
}

func (f *fakeStore) Put(_ context.Context, key string, value []byte, revision uint64) (uint64, error) {
	f.mu.Lock()
	hook := f.beforePut
	f.beforePut = nil
	f.mu.Unlock()
	if hook != nil {
		hook()
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.puts++
	if f.fail != nil {
		return 0, f.fail
	}
	if f.conflicts > 0 {
		f.conflicts--
		return 0, events.ErrConflict
	}
	if f.entries[key].revision != revision {
		return 0, events.ErrConflict
	}
	f.sequence++
	f.entries[key] = storedEntry{value: append([]byte(nil), value...), revision: f.sequence}
	return f.sequence, nil
}

// expire takes an entry away, as the store does with one nobody has written for a minute.
func (f *fakeStore) expire(key string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.entries, key)
}

func (f *fakeStore) beforeNextGet(hook func()) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.beforeGet = hook
}

func (f *fakeStore) conflicting(times int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.conflicts = times
}

func (f *fakeStore) failing(err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.fail = err
}

func (f *fakeStore) counts() (gets, puts int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.gets, f.puts
}

func (f *fakeStore) parts(key string) parts {
	f.mu.Lock()
	defer f.mu.Unlock()
	return decodeParts(f.entries[key].value)
}

func newFakeBus() *fakeBus {
	return &fakeBus{handlers: map[string]func(string, []byte){}, listened: map[string]int{}, failing: map[string]bool{}}
}

func (b *fakeBus) Listen(subject string, handle func(subject string, payload []byte)) (func(), error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.failing[subject] {
		return nil, errors.New("bus refuses the subject")
	}
	b.handlers[subject] = handle
	b.listened[subject]++
	return func() {
		b.mu.Lock()
		defer b.mu.Unlock()
		delete(b.handlers, subject)
	}, nil
}

func (b *fakeBus) Sync(context.Context) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.synced++
	return b.syncFail
}

func (b *fakeBus) publish(subject string, payload string) {
	b.mu.Lock()
	handle := b.handlers[subject]
	b.mu.Unlock()
	if handle != nil {
		handle(subject, []byte(payload))
	}
}

func (b *fakeBus) syncs() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.synced
}

func (b *fakeBus) listening(subject string) (now bool, times int) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.handlers[subject] != nil, b.listened[subject]
}

type harness struct {
	server   *Server
	sessions *fakeSessions
	audience *fakeAudience
	bus      *fakeBus
	store    *fakeStore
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
	audience := &fakeAudience{subjects: map[uuid.UUID][]string{}, members: map[uuid.UUID][]events.Member{}}
	bus := newFakeBus()
	store := newFakeStore()
	server := NewServer(sessions, audience, bus, store, urls.New(base), prometheus.NewRegistry())
	// The tests wait for single events; what the spread is for has tests of its own.
	server.SetSpread(0, 0)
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
	return &harness{
		server: server, sessions: sessions, audience: audience, bus: bus, store: store, identity: identity,
		url: "ws" + strings.TrimPrefix(listener.URL, "http"),
	}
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

// A pod that holds as many connections as it may refuses the next handshake instead of running out of
// memory; once one closes, there is room again.
func TestHandshakeAboveTheLimitIsRefused(t *testing.T) {
	h := newHarness(t, func(s *Server) { s.SetConnectionLimit(1) })
	first := h.connect(t)

	conn, response, err := h.dial(t, origin, "token")
	if err == nil {
		_ = conn.CloseNow()
		t.Fatal("a second connection was accepted above the limit")
	}
	if response == nil || response.StatusCode != http.StatusServiceUnavailable || response.Header.Get("Retry-After") == "" {
		t.Fatalf("response = %v, want 503 with Retry-After", response)
	}
	if got := testutil.ToFloat64(h.server.refused); got != 1 {
		t.Errorf("refused = %v, want 1", got)
	}

	_ = first.Close(websocket.StatusNormalClosure, "")
	deadline := time.Now().Add(5 * time.Second)
	for h.server.open.Load() != 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	h.connect(t)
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
