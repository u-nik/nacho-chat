package spaces

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

const (
	// PurgeInterval is how often worker looks for spaces whose grace period has run out.
	PurgeInterval = time.Hour
	// purgeBatch bounds one run; what is left over waits for the next.
	purgeBatch   = 50
	purgeTimeout = 10 * time.Minute
)

// PurgeArgs removes spaces for good that were deleted longer ago than the grace period
// (docs/specification.md 3.2). The job is periodic and carries nothing: what is due stands in the database.
type PurgeArgs struct{}

func (PurgeArgs) Kind() string { return "space_purge" }

func (PurgeArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: queue.Maintenance}
}

type PurgeWorker struct {
	river.WorkerDefaults[PurgeArgs]
	tenants *tenant.Tenants
	jobs    Jobs
	now     func() time.Time
}

func NewPurgeWorker(tenants *tenant.Tenants, jobs Jobs) *PurgeWorker {
	return &PurgeWorker{tenants: tenants, jobs: jobs, now: time.Now}
}

func (w *PurgeWorker) Timeout(*river.Job[PurgeArgs]) time.Duration {
	return purgeTimeout
}

func (w *PurgeWorker) Work(ctx context.Context, _ *river.Job[PurgeArgs]) error {
	var due []uuid.UUID
	err := w.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		var err error
		due, err = queries.SpacesDueForPurge(ctx, purgeBatch)
		return err
	})
	if err != nil {
		return fmt.Errorf("list spaces due for removal: %w", err)
	}
	var failed []error
	for _, spaceID := range due {
		// One transaction per space: each is bound to the space it removes, and one that fails does not
		// take the others back.
		err := w.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
			if err := db.AllowLonger(ctx, scope.Tx, purgeTimeout); err != nil {
				return err
			}
			// The statement checks the deadline again: an owner may have restored the space since the list.
			removed, err := scope.Queries.PurgeSpace(ctx, spaceID)
			if err != nil {
				return err
			}
			if removed == 0 {
				return nil
			}
			// With the space went the rows that say where its files lie. Their objects stay as long as those
			// of any deleted file, then one job removes everything under the prefix of the space.
			_, err = w.jobs.InsertTx(ctx, scope.Tx, chat.SpaceFilesPurgeArgs{SpaceID: spaceID}, &river.InsertOpts{
				ScheduledAt: w.now().Add(chat.DeletedFileRetention),
			})
			if err != nil {
				return fmt.Errorf("queue removal of objects: %w", err)
			}
			slog.InfoContext(ctx, "deleted space removed for good", "spaceId", spaceID)
			return nil
		})
		if errors.Is(err, tenant.ErrSpaceGone) {
			continue
		}
		if err != nil {
			failed = append(failed, fmt.Errorf("remove space %s: %w", spaceID, err))
		}
		if ctx.Err() != nil {
			break
		}
	}
	// What failed is reported and tried again with the next run; it did not hold up the others.
	return errors.Join(failed...)
}
