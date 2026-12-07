package realtime

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
)

// PresenceReader answers for a role that serves no connections whether a member is at a browser: worker
// asks before it sends a push or an e-mail (docs/specification.md 3.14). It reads what the pods of
// realtime write and writes nothing itself.
type PresenceReader struct {
	store    Store
	now      func() time.Time
	failures prometheus.Counter
}

func NewPresenceReader(store Store, reg prometheus.Registerer) *PresenceReader {
	failures := prometheus.NewCounter(prometheus.CounterOpts{
		Name: "nacho_presence_read_failures_total",
		Help: "Times the store of presence did not answer a job that asked where a member is.",
	})
	reg.MustRegister(failures)
	return &PresenceReader{store: store, now: time.Now, failures: failures}
}

// Status returns what the pods say together about a member: online with somebody at a browser, away while
// only connected, offline otherwise. A store that does not answer is an error; the caller decides what the
// member counts as then.
func (r *PresenceReader) Status(ctx context.Context, spaceID, memberID uuid.UUID) (openapi.PresenceStatus, error) {
	stepCtx, cancel := context.WithTimeout(ctx, storeTimeout)
	defer cancel()
	value, _, err := r.store.Get(stepCtx, memberKey{space: spaceID, member: memberID}.store())
	if errors.Is(err, events.ErrNoEntry) {
		return openapi.Offline, nil
	}
	if err != nil {
		r.failures.Inc()
		return openapi.Offline, err
	}
	return decodeParts(value).status(r.now()), nil
}
