//go:build integration

package events

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/url"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/nats-io/nats.go"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/u-nik/nacho-chat/apps/server/internal/config"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

// heard collects what a handler receives.
type heard struct {
	mu   sync.Mutex
	what []string
}

func (h *heard) handle(subject string, payload []byte) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.what = append(h.what, subject+" "+string(payload))
}

func (h *heard) all() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return slices.Clone(h.what)
}

func within(t *testing.T, what string, done func() bool) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for !done() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func settle(t *testing.T, l *Listener) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := l.Sync(ctx); err != nil {
		t.Fatalf("Sync: %v", err)
	}
}

func listener(t *testing.T, conn *nats.Conn, backlog int) *Listener {
	t.Helper()
	l := newListener(conn, backlog, 20*time.Millisecond)
	t.Cleanup(l.Close)
	return l
}

// The events of one change go to several subjects; a browser must see them in the order they happened.
func TestWhatIsPublishedArrivesInItsOrderAcrossSubjects(t *testing.T) {
	t.Parallel()
	space, conversation, member := uuid.New(), uuid.New(), uuid.New()
	publisher := NewPublisher(testenv.NATS(t), prometheus.NewRegistry())
	l := listener(t, testenv.NATS(t), 1024)
	got := &heard{}
	subjects := []string{ToConversation(space, conversation), ToMember(space, member), ToSpace(space)}
	for _, subject := range subjects {
		if _, err := l.Listen(subject, got.handle); err != nil {
			t.Fatal(err)
		}
	}
	// Once Sync has returned nothing is missed, from whatever connection it is published.
	settle(t, l)

	var batch []Event
	var want []string
	for i := range 300 {
		subject := subjects[i%len(subjects)]
		batch = append(batch, Event{Subject: subject, Payload: map[string]int{"n": i}})
		want = append(want, fmt.Sprintf(`%s {"n":%d}`, subject, i))
	}
	// Nobody listens to this one; it is dropped and no failure.
	batch = append(batch, Event{Subject: ToAccount(uuid.New()), Payload: "lost"})
	publisher.Publish(context.Background(), batch)

	within(t, "the events", func() bool { return len(got.all()) >= len(want) })
	if !slices.Equal(got.all(), want) {
		t.Errorf("events arrived out of order or changed: first of %d is %q", len(got.all()), got.all()[0])
	}
	if failed := testutil.ToFloat64(publisher.failed); failed != 0 {
		t.Errorf("%v events counted as failed", failed)
	}
}

func TestWhatCannotBePublishedIsCountedAndHoldsNothingUp(t *testing.T) {
	t.Parallel()
	conn := testenv.NATS(t)
	publisher := NewPublisher(conn, prometheus.NewRegistry())
	l := listener(t, testenv.NATS(t), 16)
	got := &heard{}
	subject := ToSpace(uuid.New())
	if _, err := l.Listen(subject, got.handle); err != nil {
		t.Fatal(err)
	}
	settle(t, l)

	// A payload that is no JSON and a subject NATS refuses; the event between them still goes out.
	publisher.Publish(context.Background(), []Event{
		{Subject: subject, Payload: make(chan int)},
		{Subject: subject, Payload: "fine"},
		{Subject: "", Payload: "nowhere"},
	})
	within(t, "the event that could be published", func() bool { return len(got.all()) == 1 })
	if failed := testutil.ToFloat64(publisher.failed); failed != 2 {
		t.Errorf("%v events counted as failed, want 2", failed)
	}
}

func TestStoppingEndsOneSubscriptionAndLeavesTheOthers(t *testing.T) {
	t.Parallel()
	publish := testenv.NATS(t)
	l := listener(t, testenv.NATS(t), 1024)
	kept, stopped := &heard{}, &heard{}
	if _, err := l.Listen("test.kept", kept.handle); err != nil {
		t.Fatal(err)
	}
	stop, err := l.Listen("test.stopped", stopped.handle)
	if err != nil {
		t.Fatal(err)
	}
	settle(t, l)
	send := func(subject, payload string) {
		t.Helper()
		if err := publish.Publish(subject, []byte(payload)); err != nil {
			t.Fatal(err)
		}
	}

	send("test.stopped", "1")
	send("test.kept", "1")
	within(t, "the first events", func() bool { return len(kept.all()) == 1 && len(stopped.all()) == 1 })
	stop()
	settle(t, l)
	send("test.stopped", "2")
	send("test.kept", "2")
	within(t, "the event of the subscription that stayed", func() bool { return len(kept.all()) == 2 })
	if got := stopped.all(); len(got) != 1 {
		t.Errorf("a stopped subscription received %v", got)
	}

	// After Close nothing is handed on any more.
	l.Close()
	l.Close()
	send("test.kept", "3")
	if err := publish.Flush(); err != nil {
		t.Fatal(err)
	}
	time.Sleep(100 * time.Millisecond)
	if got := kept.all(); len(got) != 2 {
		t.Errorf("a closed listener handed on %v", got)
	}
}

// While the connection to NATS is down nothing arrives, and nothing is kept for later.
func TestAfterABreakTheProcessHearsThatItMayHaveMissedSomething(t *testing.T) {
	t.Parallel()
	conn := testenv.NATS(t)
	var former int
	conn.SetReconnectHandler(func(*nats.Conn) { former++ })
	l := listener(t, conn, 1024)
	got := &heard{}
	if _, err := l.Listen("test.break", got.handle); err != nil {
		t.Fatal(err)
	}
	settle(t, l)
	gaps := make(chan struct{}, 8)
	l.OnGap(func() { gaps <- struct{}{} })

	if err := conn.ForceReconnect(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-gaps:
	case <-time.After(10 * time.Second):
		t.Fatal("no word of the break")
	}
	if former != 1 {
		t.Errorf("the handler the connection had before was called %d times, want once", former)
	}
	// It listens again by itself.
	settle(t, l)
	if err := testenv.NATS(t).Publish("test.break", []byte("after")); err != nil {
		t.Fatal(err)
	}
	within(t, "an event after the break", func() bool { return len(got.all()) == 1 })
	select {
	case <-gaps:
		t.Error("one break was reported twice")
	case <-time.After(100 * time.Millisecond):
	}
}

func TestMoreThanTheProcessCanTakeIsDroppedAndReportedOnce(t *testing.T) {
	t.Parallel()
	publish := testenv.NATS(t)
	l := listener(t, testenv.NATS(t), 8)
	gaps := make(chan struct{}, 64)
	l.OnGap(func() { gaps <- struct{}{} })
	held, release := make(chan struct{}, 64), make(chan struct{})
	var received int
	var mu sync.Mutex
	handle := func(string, []byte) {
		held <- struct{}{}
		<-release
		mu.Lock()
		defer mu.Unlock()
		received++
	}
	for _, subject := range []string{"test.flood.a", "test.flood.b"} {
		if _, err := l.Listen(subject, handle); err != nil {
			t.Fatal(err)
		}
	}
	settle(t, l)

	// The handler is stuck on the first event; of the rest only what fits waits. The rest comes once the handler has the
	// first: before that, it would take a place among those that wait.
	if err := publish.Publish("test.flood.a", []byte("x")); err != nil {
		t.Fatal(err)
	}
	select {
	case <-held:
	case <-time.After(10 * time.Second):
		t.Fatal("the first event did not reach the handler")
	}
	for i := range 199 {
		if err := publish.Publish([]string{"test.flood.a", "test.flood.b"}[i%2], []byte("x")); err != nil {
			t.Fatal(err)
		}
	}
	// NATS has sent all of them once it has answered the publisher, and the process has seen all of them
	// once NATS has answered it after that.
	if err := publish.Flush(); err != nil {
		t.Fatal(err)
	}
	settle(t, l)
	// The word comes the way the events come, so it waits behind the stuck handler too.
	close(release)
	select {
	case <-gaps:
	case <-time.After(10 * time.Second):
		t.Fatal("no word of the dropped events")
	}
	within(t, "the events that fit", func() bool {
		mu.Lock()
		defer mu.Unlock()
		return received >= 9
	})
	time.Sleep(100 * time.Millisecond)
	mu.Lock()
	defer mu.Unlock()
	if received > 9 {
		t.Errorf("%d events were handed on, want at most the one in the handler and the 8 that fit", received)
	}
	// Both subjects ran over in the same moment: that is one incident.
	if extra := len(gaps); extra != 0 {
		t.Errorf("the flood was reported %d more times", extra)
	}
}

// forward makes addr lead to the NATS server of the test run, as if the server had come up there.
func forward(t *testing.T, addr string) {
	t.Helper()
	target, err := url.Parse(testenv.NATSURL(t))
	if err != nil {
		t.Fatal(err)
	}
	door, err := net.Listen("tcp", addr)
	if err != nil {
		t.Fatalf("listen where NATS is expected: %v", err)
	}
	t.Cleanup(func() { _ = door.Close() })
	go func() {
		for {
			in, err := door.Accept()
			if err != nil {
				return
			}
			out, err := net.Dial("tcp", target.Host)
			if err != nil {
				_ = in.Close()
				continue
			}
			go func() { _, _ = io.Copy(out, in); _ = out.Close() }()
			go func() { _, _ = io.Copy(in, out); _ = in.Close() }()
		}
	}()
}

// A pod that starts while NATS is away serves browsers all the same, and they hear nothing. Once NATS is
// there they have to load again, and nothing but the Listener can know to tell them.
func TestAProcessThatStartedWithoutNATSHearsOfItsFirstConnection(t *testing.T) {
	t.Parallel()
	// A port nobody listens on yet.
	door, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := door.Addr().String()
	if err := door.Close(); err != nil {
		t.Fatal(err)
	}
	conn, err := Connect(config.NATS{URL: "nats://" + addr}, "nacho-test-late", prometheus.NewRegistry())
	if err != nil {
		t.Fatalf("Connect without NATS: %v", err)
	}
	t.Cleanup(conn.Close)
	if conn.IsConnected() {
		t.Fatal("connected to a port nobody listens on")
	}
	l := listener(t, conn, 1024)
	gaps := make(chan struct{}, 8)
	l.OnGap(func() { gaps <- struct{}{} })
	got := &heard{}
	if _, err := l.Listen("test.late", got.handle); err != nil {
		t.Fatalf("Listen without NATS: %v", err)
	}
	select {
	case <-gaps:
		t.Fatal("a gap was reported while nothing could have been heard at all")
	case <-time.After(200 * time.Millisecond):
	}

	forward(t, addr)
	select {
	case <-gaps:
	case <-time.After(20 * time.Second):
		t.Fatal("no word that NATS is there now")
	}
	// What it asked to listen to while NATS was away it hears now.
	settle(t, l)
	if err := testenv.NATS(t).Publish("test.late", []byte("after")); err != nil {
		t.Fatal(err)
	}
	within(t, "an event after the first connection", func() bool { return len(got.all()) == 1 })
	select {
	case <-gaps:
		t.Error("the first connection was reported twice")
	case <-time.After(1500 * time.Millisecond):
	}
}
