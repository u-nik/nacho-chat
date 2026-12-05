package realtime

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
)

// connectAs opens a connection for another account than the one the harness knows by "token".
func (h *harness) connectAs(t *testing.T, token string, accountID uuid.UUID) *websocket.Conn {
	t.Helper()
	h.sessions.mu.Lock()
	h.sessions.byToken[token] = auth.Identity{SessionID: uuid.New(), AccountID: accountID}
	h.sessions.mu.Unlock()
	conn, _, err := h.dial(t, origin, token)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() { _ = conn.CloseNow() })
	if got := next(t, conn); !strings.Contains(got, `"hello"`) {
		t.Fatalf("first message = %q, want hello", got)
	}
	return conn
}

// next returns the next event the connection receives.
func next(t *testing.T, conn *websocket.Conn) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, payload, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read event: %v", err)
	}
	return string(payload)
}

func until(t *testing.T, what string, done func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !done() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestEventsReachExactlyTheConnectionsThatListenToTheirSubject(t *testing.T) {
	h := newHarness(t, nil)
	other := uuid.New()
	h.audience.set(h.identity.AccountID, "shared", "mine")
	h.audience.set(other, "shared", "theirs")
	first, second := h.connect(t), h.connect(t)
	stranger := h.connectAs(t, "other", other)

	// The payload is handed on as it is, to every tab of everybody who listens.
	h.bus.publish("shared", `{"type":"message.created","n":1}`)
	for name, conn := range map[string]*websocket.Conn{"first tab": first, "second tab": second, "other account": stranger} {
		if got := next(t, conn); got != `{"type":"message.created","n":1}` {
			t.Errorf("%s received %q", name, got)
		}
	}
	// What is meant for one account stays with it: the next thing the other one sees is the marker.
	h.bus.publish("mine", `{"type":"read.updated"}`)
	h.bus.publish("nobody", `{"type":"lost"}`)
	h.bus.publish("shared", `{"type":"marker"}`)
	for name, conn := range map[string]*websocket.Conn{"first tab": first, "second tab": second} {
		if got := next(t, conn); got != `{"type":"read.updated"}` {
			t.Errorf("%s received %q, want its own event", name, got)
		}
		if got := next(t, conn); got != `{"type":"marker"}` {
			t.Errorf("%s received %q, want the marker", name, got)
		}
	}
	if got := next(t, stranger); got != `{"type":"marker"}` {
		t.Errorf("the other account received %q, want nothing before the marker", got)
	}
}

func TestThePodListensToASubjectOnceAndStopsWhenNobodyIsLeft(t *testing.T) {
	h := newHarness(t, nil)
	h.audience.set(h.identity.AccountID, "a", "b")
	first, second := h.connect(t), h.connect(t)

	for _, subject := range []string{"a", "b"} {
		if now, times := h.bus.listening(subject); !now || times != 1 {
			t.Errorf("subject %s: listening = %t, started %d times; want once for both tabs", subject, now, times)
		}
	}
	if got := h.server.hub.size(); got != 2 {
		t.Errorf("the pod listens to %d subjects, want 2", got)
	}
	// Waiting for the bus is for what is new to the pod, not for every tab.
	if got := h.bus.syncs(); got != 1 {
		t.Errorf("the pod waited %d times for the bus, want once", got)
	}

	_ = first.Close(websocket.StatusNormalClosure, "")
	until(t, "the first tab to be gone", func() bool { return testutil.ToFloat64(h.server.gauge) == 1 })
	if now, _ := h.bus.listening("a"); !now {
		t.Error("the pod stopped listening while a tab was left")
	}
	_ = second.Close(websocket.StatusNormalClosure, "")
	until(t, "the pod to stop listening", func() bool { return h.server.hub.size() == 0 })
	for _, subject := range []string{"a", "b"} {
		if now, _ := h.bus.listening(subject); now {
			t.Errorf("the pod still listens to %s for nobody", subject)
		}
	}
}

func TestOnlyChangesOfWhereSomebodyBelongsMakeAConnectionListenAnew(t *testing.T) {
	space, member, conversation, account := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	for name, tc := range map[string]struct {
		subject, payload string
		want             bool
	}{
		"conversations of a member":       {events.ToMember(space, member), `{"type":"conversations.changed"}`, true},
		"conversations of everybody":      {events.ToSpace(space), `{"type":"conversations.changed"}`, true},
		"spaces of an account":            {events.ToAccount(account), `{"type":"memberships.changed"}`, true},
		"read state":                      {events.ToMember(space, member), `{"type":"read.updated"}`, false},
		"members of the space":            {events.ToSpace(space), `{"type":"members.changed"}`, false},
		"a message":                       {events.ToConversation(space, conversation), `{"type":"message.created"}`, false},
		"a message that claims otherwise": {events.ToConversation(space, conversation), `{"type":"conversations.changed"}`, false},
		"no JSON":                         {events.ToMember(space, member), `conversations.changed`, false},
		"a type that is no text":          {events.ToMember(space, member), `{"type":7}`, false},
	} {
		if got := regroups(tc.subject, []byte(tc.payload)); got != tc.want {
			t.Errorf("%s: regroups = %t, want %t", name, got, tc.want)
		}
	}
}

// The browser loads again when it reads such an event. Whatever happens after that must reach it, so the
// connection follows the change first and hands the event on after.
func TestABrowserHearsOfAChangeOnceItsConnectionFollowsIt(t *testing.T) {
	h := newHarness(t, nil)
	h.audience.set(h.identity.AccountID, "member")
	conn := h.connect(t)
	listening := func(subject string) bool {
		now, _ := h.bus.listening(subject)
		return now
	}

	for round := range 20 {
		h.audience.set(h.identity.AccountID, "member", "conversation")
		h.bus.publish("member", `{"type":"conversations.changed"}`)
		if got := next(t, conn); got != `{"type":"conversations.changed"}` {
			t.Fatalf("round %d: received %q, want the event that tells the browser to load again", round, got)
		}
		if !listening("conversation") {
			t.Fatalf("round %d: the browser heard of the conversation before its connection listened to it", round)
		}
		h.bus.publish("conversation", `{"type":"message.created"}`)
		if got := next(t, conn); got != `{"type":"message.created"}` {
			t.Fatalf("round %d: received %q from the conversation", round, got)
		}

		h.audience.set(h.identity.AccountID, "member")
		h.bus.publish("member", `{"type":"conversations.changed"}`)
		if got := next(t, conn); got != `{"type":"conversations.changed"}` {
			t.Fatalf("round %d: received %q", round, got)
		}
		if listening("conversation") {
			t.Fatalf("round %d: the connection still listens to a conversation its account has left", round)
		}
	}
	if now, times := h.bus.listening("member"); !now || times != 1 {
		t.Errorf("subject of the member: listening = %t, started %d times; want it kept as it was", now, times)
	}
}

// Somebody who leaves a space is taken off it first; what their leaving causes there is said to the others.
func TestWhatALeavingCausesIsNotSaidToTheOneWhoLeft(t *testing.T) {
	h := newHarness(t, nil)
	h.audience.set(h.identity.AccountID, "account", "space")
	conn := h.connect(t)
	stays := uuid.New()
	h.audience.set(stays, "space")
	other := h.connectAs(t, "other", stays)

	for round := range 20 {
		h.audience.set(h.identity.AccountID, "account")
		h.bus.publish("account", `{"type":"memberships.changed"}`)
		h.bus.publish("space", `{"type":"members.changed"}`)
		h.bus.publish("account", `{"type":"marker"}`)
		if got := next(t, conn); got != `{"type":"memberships.changed"}` {
			t.Fatalf("round %d: received %q, want the event that takes the account off the space", round, got)
		}
		if got := next(t, conn); got != `{"type":"marker"}` {
			t.Fatalf("round %d: received %q; what happens in the space is not for somebody who left it", round, got)
		}
		if got := next(t, other); got != `{"type":"members.changed"}` {
			t.Fatalf("round %d: who stays received %q, want to hear that somebody left", round, got)
		}

		h.audience.set(h.identity.AccountID, "account", "space")
		h.bus.publish("account", `{"type":"memberships.changed"}`)
		if got := next(t, conn); got != `{"type":"memberships.changed"}` {
			t.Fatalf("round %d: received %q on the way back in", round, got)
		}
	}
}

func TestWhatWaitsForABrowserIsDroppedOnceItsConnectionHasLeftTheSubject(t *testing.T) {
	bus := &fakeBus{handlers: map[string]func(string, []byte){}, listened: map[string]int{}}
	h := newHub(bus)
	c := newClient(uuid.New())
	if _, err := h.listen(c, []string{"account", "space"}); err != nil {
		t.Fatal(err)
	}
	bus.publish("space", `{"type":"members.changed"}`)
	bus.publish("account", `{"type":"read.updated"}`)
	h.resync([]byte(`{"type":"resync"}`))
	if _, err := h.listen(c, []string{"account"}); err != nil {
		t.Fatal(err)
	}

	want := map[string]bool{"space": false, "account": true, "": true}
	for range 3 {
		event := <-c.out
		if got := h.follows(c, event); got != want[event.subject] {
			t.Errorf("event from %q: still for the connection = %t, want %t", event.subject, got, want[event.subject])
		}
	}
}

// After a break in the connection to NATS nobody knows what the pod has missed.
func TestResyncMakesEveryConnectionAskAgainAndEveryBrowserLoadAgain(t *testing.T) {
	h := newHarness(t, nil)
	other := uuid.New()
	h.audience.set(h.identity.AccountID, "mine")
	h.audience.set(other, "theirs")
	first, second := h.connect(t), h.connect(t)
	stranger := h.connectAs(t, "other", other)

	// What changed during the break: one account belongs elsewhere now.
	h.audience.set(h.identity.AccountID, "mine", "new")
	h.server.Resync()
	for name, conn := range map[string]*websocket.Conn{"first tab": first, "second tab": second, "other account": stranger} {
		if got := next(t, conn); got != `{"type":"resync"}` {
			t.Errorf("%s received %q, want resync", name, got)
		}
	}
	if now, times := h.bus.listening("new"); !now || times != 1 {
		t.Errorf("after the resync: listening to the new subject = %t, started %d times", now, times)
	}
	if now, times := h.bus.listening("theirs"); !now || times != 1 {
		t.Errorf("the subject of the account nothing changed for: listening = %t, started %d times", now, times)
	}
}

// Events on NATS can get lost, the one that says where an account belongs among them.
func TestAConnectionCatchesUpOnWhereItsAccountBelongsWithoutAnEvent(t *testing.T) {
	h := newHarness(t, func(s *Server) { s.checkInterval = 20 * time.Millisecond })
	h.audience.set(h.identity.AccountID, "old")
	h.connect(t)

	h.audience.set(h.identity.AccountID, "new")
	until(t, "the connection to listen to the new subject", func() bool {
		now, _ := h.bus.listening("new")
		return now
	})
	until(t, "the connection to leave the old subject", func() bool {
		now, _ := h.bus.listening("old")
		return !now
	})

	// While the database is away the connection keeps what it has.
	h.audience.mu.Lock()
	h.audience.fail = errors.New("database is down")
	h.audience.mu.Unlock()
	time.Sleep(100 * time.Millisecond)
	if now, _ := h.bus.listening("new"); !now {
		t.Error("the connection stopped listening while the database did not answer")
	}
}

// A connection that hears nothing is worse than none: the browser would show a standstill as the truth.
func TestAConnectionThatCannotListenIsToldToComeBack(t *testing.T) {
	h := newHarness(t, nil)
	h.audience.set(h.identity.AccountID, "a")
	refuse := func(why string) {
		t.Helper()
		conn, _, err := h.dial(t, origin, "token")
		if err != nil {
			t.Fatalf("%s: dial: %v", why, err)
		}
		t.Cleanup(func() { _ = conn.CloseNow() })
		if status := closeStatus(t, conn); status != websocket.StatusTryAgainLater {
			t.Errorf("%s: closed with %d, want %d", why, status, websocket.StatusTryAgainLater)
		}
	}

	h.audience.mu.Lock()
	h.audience.fail = errors.New("database is down")
	h.audience.mu.Unlock()
	refuse("the database does not say what to listen to")
	h.audience.mu.Lock()
	h.audience.fail = nil
	h.audience.mu.Unlock()

	h.bus.mu.Lock()
	h.bus.failing["a"] = true
	h.bus.mu.Unlock()
	refuse("the bus refuses the subject")
	until(t, "the refused connections to be gone", func() bool { return testutil.ToFloat64(h.server.gauge) == 0 })
	if got := h.server.hub.size(); got != 0 {
		t.Errorf("the pod listens to %d subjects for connections it refused", got)
	}
	h.bus.mu.Lock()
	h.bus.failing["a"] = false
	h.bus.mu.Unlock()

	// A bus that does not confirm in time is no reason to refuse: the connection is greeted and listens
	// once the bus is back.
	h.bus.mu.Lock()
	h.bus.syncFail = context.DeadlineExceeded
	h.bus.mu.Unlock()
	h.connect(t)
}

func TestASubjectTheBusRefusesIsTriedAgainAndTheOthersAreKept(t *testing.T) {
	bus := &fakeBus{handlers: map[string]func(string, []byte){}, listened: map[string]int{}, failing: map[string]bool{"b": true}}
	h := newHub(bus)
	c := newClient(uuid.New())

	fresh, err := h.listen(c, []string{"a", "b"})
	if err == nil || !fresh {
		t.Fatalf("listen = %t, %v; want the failure reported and a kept", fresh, err)
	}
	if _, joined := c.subjects["a"]; !joined || len(c.subjects) != 1 {
		t.Fatalf("the client listens to %v, want a alone", c.subjects)
	}
	bus.failing["b"] = false
	if fresh, err := h.listen(c, []string{"a", "b"}); err != nil || !fresh {
		t.Fatalf("second listen = %t, %v", fresh, err)
	}
	if _, times := bus.listening("a"); times != 1 {
		t.Errorf("the pod started listening to a %d times, want once", times)
	}
	// Asking for what is there already is nothing new to the bus.
	if fresh, err := h.listen(c, []string{"b", "a", "a"}); err != nil || fresh {
		t.Errorf("third listen = %t, %v; want nothing new", fresh, err)
	}
	h.forget(c)
	if h.size() != 0 || len(c.subjects) != 0 {
		t.Errorf("after forgetting: %d subjects on the pod, %d on the client", h.size(), len(c.subjects))
	}
}

func TestTheHubNeverWaitsForABrowser(t *testing.T) {
	bus := &fakeBus{handlers: map[string]func(string, []byte){}, listened: map[string]int{}, failing: map[string]bool{}}
	h := newHub(bus)
	stuck, fine := newClient(uuid.New()), newClient(uuid.New())
	for _, c := range []*client{stuck, fine} {
		if _, err := h.listen(c, []string{"busy"}); err != nil {
			t.Fatal(err)
		}
	}
	isSlow := func(c *client) bool {
		select {
		case <-c.slow:
			return true
		default:
			return false
		}
	}

	// One browser reads, the other does not.
	for range outboxSize {
		bus.publish("busy", `{}`)
		<-fine.out
	}
	if isSlow(stuck) || isSlow(fine) {
		t.Fatal("a browser counts as too slow while its events still fit")
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		for range 3 {
			bus.publish("busy", `{"type":"conversations.changed"}`)
		}
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the hub waits for a browser that does not read")
	}
	if !isSlow(stuck) {
		t.Error("the browser that fell behind was not marked")
	}
	if isSlow(fine) || len(fine.out) != 3 {
		t.Errorf("the browser that keeps up: slow = %t, %d events waiting, want 3", isSlow(fine), len(fine.out))
	}
	if len(stuck.out) != outboxSize {
		t.Errorf("%d events wait for the stuck browser, want the %d that fit", len(stuck.out), outboxSize)
	}
}

func TestABrowserThatFallsBehindIsToldToConnectAgain(t *testing.T) {
	h := newHarness(t, nil)
	h.audience.set(h.identity.AccountID, "busy")
	conn := h.connect(t)

	// The browser does not read: what is written to it piles up in the socket, then in the server.
	payload := `{"type":"message.created","body":"` + strings.Repeat("x", 16*1024) + `"}`
	fellBehind := func() bool {
		h.server.hub.mu.Lock()
		defer h.server.hub.mu.Unlock()
		for c := range h.server.hub.topics["busy"].clients {
			select {
			case <-c.slow:
				return true
			default:
			}
		}
		return false
	}
	for sent := 0; !fellBehind(); sent++ {
		if sent > 200_000 {
			t.Fatal("the server keeps collecting events for a browser that does not read")
		}
		h.bus.publish("busy", payload)
	}

	// Once it reads again it gets what was on its way and then the word to come back.
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	for {
		_, _, err := conn.Read(ctx)
		if err == nil {
			continue
		}
		if status := websocket.CloseStatus(err); status != CloseTooSlow {
			t.Fatalf("closed with %d (%v), want %d", status, err, CloseTooSlow)
		}
		break
	}
	if got := testutil.ToFloat64(h.server.slow); got != 1 {
		t.Errorf("slow clients counted = %v, want 1", got)
	}
}

func TestShutdownSpreadsTheGoodbyesOverTheTimeItHas(t *testing.T) {
	h := newHarness(t, nil)
	tabs := []*websocket.Conn{h.connect(t), h.connect(t), h.connect(t)}

	var mu sync.Mutex
	var told []time.Time
	var wg sync.WaitGroup
	for _, tab := range tabs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			_, _, err := tab.Read(ctx)
			if status := websocket.CloseStatus(err); status != websocket.StatusGoingAway {
				t.Errorf("closed with %d (%v), want %d", status, err, websocket.StatusGoingAway)
			}
			mu.Lock()
			defer mu.Unlock()
			told = append(told, time.Now())
		}()
	}

	// Three tabs over six tenths of two seconds: one at once, one after 600 ms, one after 1200 ms.
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	started := time.Now()
	h.server.Shutdown(ctx)
	wg.Wait()
	if ctx.Err() != nil {
		t.Fatal("Shutdown used up its time although every tab answered")
	}
	if len(told) != 3 {
		t.Fatalf("%d tabs were told to go, want 3", len(told))
	}
	first, last := told[0], told[0]
	for _, at := range told {
		if at.Before(first) {
			first = at
		}
		if at.After(last) {
			last = at
		}
	}
	if early := first.Sub(started); early > 400*time.Millisecond {
		t.Errorf("the first tab was told after %v, want at once", early)
	}
	if spread := last.Sub(first); spread < time.Second {
		t.Errorf("the tabs were told within %v, want them spread over more than a second", spread)
	}
}
