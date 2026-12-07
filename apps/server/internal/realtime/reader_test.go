package realtime

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
)

// worker reads what the pods of realtime wrote, with the same eyes: a pod that stopped writing counts for
// nothing.
func TestTheReaderSaysWhatThePodsWrote(t *testing.T) {
	w := newWorld(t)
	pod, _ := w.pod()
	reader := NewPresenceReader(w.store, prometheus.NewRegistry())
	reader.now = w.clock.now
	ada, bob := uuid.New(), uuid.New()
	status := func(member uuid.UUID) openapi.PresenceStatus {
		t.Helper()
		got, err := reader.Status(context.Background(), w.space, member)
		if err != nil {
			t.Fatalf("Status: %v", err)
		}
		return got
	}

	if got := status(ada); got != openapi.Offline {
		t.Errorf("somebody nobody wrote about is %q", got)
	}
	connection := w.connection(pod, ada)
	// A new connection counts once its browser had a moment to say whether somebody is there.
	w.clock.advance(joinDelay)
	step(pod)
	if got := status(ada); got != openapi.Away {
		t.Errorf("somebody who is only connected is %q, want away", got)
	}
	pod.active(connection, 0)
	step(pod)
	if got := status(ada); got != openapi.Online {
		t.Errorf("somebody at a browser is %q, want online", got)
	}
	if got := status(bob); got != openapi.Offline {
		t.Errorf("somebody else in the space is %q", got)
	}
	if got, err := reader.Status(context.Background(), uuid.New(), ada); err != nil || got != openapi.Offline {
		t.Errorf("the same member asked for in another space is %q, %v", got, err)
	}
	// The reader writes nothing.
	puts := w.store.puts
	status(ada)
	if w.store.puts != puts {
		t.Error("reading wrote to the store")
	}

	// A pod that died without saying so stops counting once its entry is too old.
	w.clock.advance(events.PresenceTTL + 1)
	if got := status(ada); got != openapi.Offline {
		t.Errorf("after the pod stopped writing its member is %q, want offline", got)
	}
}

// A store that does not answer is the caller's to judge: the reader says so and does not guess.
func TestTheReaderReportsAStoreThatFails(t *testing.T) {
	w := newWorld(t)
	reader := NewPresenceReader(w.store, prometheus.NewRegistry())
	w.store.fail = events.ErrStoreUnavailable
	if _, err := reader.Status(context.Background(), w.space, uuid.New()); !errors.Is(err, events.ErrStoreUnavailable) {
		t.Errorf("error = %v, want the one of the store", err)
	}
	// Each failure counts: the jobs that ask say it in the log only now and then.
	if _, err := reader.Status(context.Background(), w.space, uuid.New()); err == nil {
		t.Error("a store that fails answered")
	}
	if got := testutil.ToFloat64(reader.failures); got != 2 {
		t.Errorf("nacho_presence_read_failures_total = %v, want 2", got)
	}
	// An entry nobody can read is one nobody wrote.
	w.store.fail = nil
	member := uuid.New()
	if _, err := w.store.Put(context.Background(), memberKey{space: w.space, member: member}.store(), []byte("{broken"), 0); err != nil {
		t.Fatal(err)
	}
	if got, err := reader.Status(context.Background(), w.space, member); err != nil || got != openapi.Offline {
		t.Errorf("an entry that cannot be read: %q, %v", got, err)
	}
}
