//go:build integration

package events

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/nats-io/nats.go/jetstream"

	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

// probeStore returns a store with a bucket of its own: the tests of other packages use the real one on the
// same server at the same time.
func probeStore(t *testing.T) (*PresenceStore, jetstream.JetStream) {
	t.Helper()
	conn := testenv.NATS(t)
	stream, err := jetstream.New(conn)
	if err != nil {
		t.Fatal(err)
	}
	store := NewPresenceStore(conn, 1)
	store.name = "presence-test-" + uuid.NewString()
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = stream.DeleteKeyValue(ctx, store.name)
	})
	return store, stream
}

func TestThePresenceStoreWritesAnEntryOnlyAtTheRevisionItWasReadAt(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	store, stream := probeStore(t)
	// Keys are a space and a member, as realtime writes them.
	key := uuid.NewString() + "." + uuid.NewString()

	if _, _, err := store.Get(ctx, key); !errors.Is(err, ErrNoEntry) {
		t.Fatalf("Get of nothing = %v, want ErrNoEntry", err)
	}
	if _, err := store.Put(ctx, key, []byte("late"), 7); !errors.Is(err, ErrConflict) {
		t.Fatalf("Put at a revision of an entry that is not there = %v, want ErrConflict", err)
	}
	first, err := store.Put(ctx, key, []byte("one"), 0)
	if err != nil || first == 0 {
		t.Fatalf("first Put = %d, %v", first, err)
	}
	if _, err := store.Put(ctx, key, []byte("other"), 0); !errors.Is(err, ErrConflict) {
		t.Fatalf("Put as if there were no entry = %v, want ErrConflict", err)
	}
	second, err := store.Put(ctx, key, []byte("two"), first)
	if err != nil || second <= first {
		t.Fatalf("second Put = %d after %d, %v; revisions must grow", second, first, err)
	}
	if _, err := store.Put(ctx, key, []byte("stale"), first); !errors.Is(err, ErrConflict) {
		t.Fatalf("Put at a revision that is past = %v, want ErrConflict", err)
	}
	value, revision, err := store.Get(ctx, key)
	if err != nil || string(value) != "two" || revision != second {
		t.Fatalf("Get = %q at %d, %v; want \"two\" at %d", value, revision, err, second)
	}

	// Who is online is nothing to keep: the bucket lives in memory, and what nobody writes again is gone
	// after a minute.
	bucket, err := stream.KeyValue(ctx, store.name)
	if err != nil {
		t.Fatal(err)
	}
	status, err := bucket.Status(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if status.TTL() != PresenceTTL || status.History() != 1 {
		t.Errorf("bucket keeps %d values for %s, want 1 for %s", status.History(), status.TTL(), PresenceTTL)
	}
	info, err := stream.Stream(ctx, "KV_"+store.name)
	if err != nil {
		t.Fatal(err)
	}
	if got := info.CachedInfo().Config.Storage; got != jetstream.MemoryStorage {
		t.Errorf("bucket is stored as %v, want in memory", got)
	}
}

// NATS keeps the bucket in memory: when it restarts, the bucket is gone. The store makes it anew, after a
// pause in which it fails at once instead of asking for every entry.
func TestThePresenceStoreMakesItsBucketAnewWhenItIsGone(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	store, stream := probeStore(t)
	now := time.Now()
	store.now = func() time.Time { return now }
	key := uuid.NewString() + "." + uuid.NewString()
	revision, err := store.Put(ctx, key, []byte("one"), 0)
	if err != nil {
		t.Fatal(err)
	}

	if err := stream.DeleteKeyValue(ctx, store.name); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Put(ctx, key, []byte("two"), revision); err == nil || errors.Is(err, ErrConflict) || errors.Is(err, ErrNoEntry) {
		t.Fatalf("Put into a bucket that is gone = %v, want an error of the store", err)
	}
	if _, _, err := store.Get(ctx, key); !errors.Is(err, ErrStoreUnavailable) {
		t.Fatalf("Get right after the store failed = %v, want ErrStoreUnavailable", err)
	}

	now = now.Add(presenceRetry)
	if _, _, err := store.Get(ctx, key); !errors.Is(err, ErrNoEntry) {
		t.Fatalf("Get after the pause = %v, want ErrNoEntry from a bucket made anew", err)
	}
	if _, err := store.Put(ctx, key, []byte("three"), 0); err != nil {
		t.Fatalf("Put after the pause: %v", err)
	}
}

// A caller that gives up while the store is asked says nothing about the store: the next caller is served,
// without the pause that follows a failure.
func TestACallerThatGivesUpDoesNotTakeThePresenceStoreFromTheOthers(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	store, _ := probeStore(t)
	key := uuid.NewString() + "." + uuid.NewString()

	// Before the bucket is open and after: both ways through the store end at a context that is over.
	gone, giveUp := context.WithCancel(ctx)
	giveUp()
	if _, _, err := store.Get(gone, key); !errors.Is(err, context.Canceled) {
		t.Fatalf("Get of a caller that gave up before the bucket was open = %v, want context.Canceled", err)
	}
	revision, err := store.Put(ctx, key, []byte("one"), 0)
	if err != nil {
		t.Fatalf("Put right after a caller gave up: %v", err)
	}
	if _, _, err := store.Get(gone, key); !errors.Is(err, context.Canceled) {
		t.Fatalf("Get of a caller that gave up = %v, want context.Canceled", err)
	}
	if _, err := store.Put(gone, key, []byte("two"), revision); !errors.Is(err, context.Canceled) {
		t.Fatalf("Put of a caller that gave up = %v, want context.Canceled", err)
	}
	if value, _, err := store.Get(ctx, key); err != nil || string(value) != "one" {
		t.Fatalf("Get right after a caller gave up = %q, %v; want \"one\"", value, err)
	}
}
