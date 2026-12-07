package events

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
)

const (
	presenceBucket = "presence"
	// PresenceTTL is how long the store keeps an entry nobody has written again: the status of whoever was
	// connected to a pod that died goes with it (docs/specification.md 5.8).
	PresenceTTL = time.Minute
	// presenceRetry is how long the store is left alone after it failed, so that an outage is not asked
	// about with every entry.
	presenceRetry = 5 * time.Second
)

var (
	// ErrNoEntry says that the store holds nothing under a key.
	ErrNoEntry = errors.New("no entry in the presence store")
	// ErrConflict says that somebody else has written the entry since it was read.
	ErrConflict = errors.New("the entry in the presence store has changed")
	// ErrStoreUnavailable says that the store failed a moment ago and is not asked again yet.
	ErrStoreUnavailable = errors.New("the presence store is unavailable")
)

// PresenceStore is the key-value store of NATS in which the pods of realtime keep who is connected. It
// lives in memory alone: a restart of NATS empties it, and the pods fill it again with their next round.
// The bucket is made when it is first needed and again whenever it is gone, so that a role starts and
// stays ready without NATS.
type PresenceStore struct {
	conn     *nats.Conn
	name     string
	replicas int
	// readOnly says that the role only reads: it takes the bucket as the pods of realtime made it.
	readOnly bool
	now      func() time.Time

	mu      sync.Mutex
	bucket  jetstream.KeyValue
	retryAt time.Time
}

// NewPresenceStore returns the store on conn. replicas is on how many nodes of NATS an entry lies: all of
// a cluster, so that one of them can restart without the status of everybody going with it.
func NewPresenceStore(conn *nats.Conn, replicas int) *PresenceStore {
	return &PresenceStore{conn: conn, name: presenceBucket, replicas: max(replicas, 1), now: time.Now}
}

// OpenPresenceStore returns the store for a role that only reads it: worker asks who is at a browser
// before it sends a push or an e-mail. Such a role never makes or changes the bucket, so it needs to know
// nothing about how NATS is set up; until a pod of realtime has made it, every question fails.
func OpenPresenceStore(conn *nats.Conn) *PresenceStore {
	return &PresenceStore{conn: conn, name: presenceBucket, readOnly: true, now: time.Now}
}

func (p *PresenceStore) open(ctx context.Context) (jetstream.KeyValue, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.bucket != nil {
		return p.bucket, nil
	}
	if p.now().Before(p.retryAt) {
		return nil, ErrStoreUnavailable
	}
	stream, err := jetstream.New(p.conn)
	if err == nil && p.readOnly {
		p.bucket, err = stream.KeyValue(ctx, p.name)
	} else if err == nil {
		p.bucket, err = stream.CreateOrUpdateKeyValue(ctx, jetstream.KeyValueConfig{
			Bucket:      p.name,
			Description: "Who is connected to realtime, by space and member",
			History:     1,
			TTL:         PresenceTTL,
			Storage:     jetstream.MemoryStorage,
			Replicas:    p.replicas,
		})
	}
	if err != nil {
		if !errors.Is(err, context.Canceled) {
			p.retryAt = p.now().Add(presenceRetry)
		}
		return nil, err
	}
	return p.bucket, nil
}

// failed forgets the bucket after an error that is none of the answers of a store that works: NATS may
// have lost it, and the next call after a pause makes it anew. A caller that gave up says nothing about
// the store: a connection that ended while it asked must not take the store from everybody else.
func (p *PresenceStore) failed(err error) error {
	if err == nil || errors.Is(err, ErrNoEntry) || errors.Is(err, ErrConflict) || errors.Is(err, context.Canceled) {
		return err
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.bucket = nil
	p.retryAt = p.now().Add(presenceRetry)
	return err
}

// Get returns the entry under key and its revision, ErrNoEntry if there is none.
func (p *PresenceStore) Get(ctx context.Context, key string) ([]byte, uint64, error) {
	bucket, err := p.open(ctx)
	if err != nil {
		return nil, 0, err
	}
	entry, err := bucket.Get(ctx, key)
	if errors.Is(err, jetstream.ErrKeyNotFound) || errors.Is(err, jetstream.ErrKeyDeleted) {
		return nil, 0, ErrNoEntry
	}
	if err != nil {
		return nil, 0, p.failed(err)
	}
	return entry.Value(), entry.Revision(), nil
}

// Put writes the entry under key if it still is at revision, 0 meaning that there is none, and returns its
// new revision. Revisions only ever grow, also across an entry that expired in between. ErrConflict says
// that somebody else was faster.
func (p *PresenceStore) Put(ctx context.Context, key string, value []byte, revision uint64) (uint64, error) {
	bucket, err := p.open(ctx)
	if err != nil {
		return 0, err
	}
	var next uint64
	if revision == 0 {
		next, err = bucket.Create(ctx, key, value)
	} else {
		next, err = bucket.Update(ctx, key, value, revision)
	}
	if errors.Is(err, jetstream.ErrKeyExists) || errors.Is(err, jetstream.ErrKeyRevisionMismatch) {
		return 0, ErrConflict
	}
	return next, p.failed(err)
}
