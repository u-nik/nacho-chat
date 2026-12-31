package spaces

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

const (
	// PurgeInterval is how often worker looks for spaces whose grace period has run out.
	PurgeInterval = time.Hour
	purgeTimeout  = time.Minute
	// purgePage is how many removals one statement queues.
	purgePage = 500
	// removalTimeout is for the last step of a removal, which removes the space itself in one statement. The messages
	// go before, a turn at a time (chat.PurgeTurn).
	removalTimeout = 10 * time.Minute
)

// PurgeArgs queues the removal of every space that was deleted longer ago than the grace period
// (docs/specification.md 3.2), each as a job of its own (RemovalArgs). The job is periodic and carries nothing: what is
// due stands in the database.
type PurgeArgs struct{}

func (PurgeArgs) Kind() string { return "space_purge" }

func (PurgeArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: queue.Maintenance}
}

type PurgeWorker struct {
	river.WorkerDefaults[PurgeArgs]
	tenants *tenant.Tenants
	jobs    Jobs
	page    int32
}

func NewPurgeWorker(tenants *tenant.Tenants, jobs Jobs) *PurgeWorker {
	return &PurgeWorker{tenants: tenants, jobs: jobs, page: purgePage}
}

// WithPageSize makes the worker queue that many removals per statement; for tests of what lies behind the first page.
func (w *PurgeWorker) WithPageSize(size int32) *PurgeWorker {
	w.page = size
	return w
}

func (w *PurgeWorker) Timeout(*river.Job[PurgeArgs]) time.Duration {
	return purgeTimeout
}

func (w *PurgeWorker) Work(ctx context.Context, _ *river.Job[PurgeArgs]) error {
	after := uuid.Nil
	for {
		var due []uuid.UUID
		// The question runs across spaces, so the schema answers it through a function of its own.
		err := w.tenants.Unbound(ctx, func(tx pgx.Tx, queries *dbgen.Queries) error {
			var err error
			due, err = queries.SpacesDueForPurge(ctx, dbgen.SpacesDueForPurgeParams{AfterID: after, MaxRows: w.page})
			if err != nil {
				return fmt.Errorf("list spaces due for removal: %w", err)
			}
			if len(due) == 0 {
				return nil
			}
			// In the order of their ID: queueing locks the job a space has already.
			removals := make([]river.InsertManyParams, len(due))
			for i, spaceID := range due {
				removals[i] = river.InsertManyParams{Args: RemovalArgs{SpaceID: spaceID}}
			}
			if _, err := w.jobs.InsertManyTx(ctx, tx, removals); err != nil {
				return fmt.Errorf("queue removal of spaces: %w", err)
			}
			return nil
		})
		if err != nil {
			return err
		}
		if len(due) < int(w.page) {
			return nil
		}
		after = due[len(due)-1]
	}
}

// RemovalArgs removes one deleted space for good, with everything in it.
type RemovalArgs struct {
	SpaceID uuid.UUID `json:"spaceId"`
}

func (RemovalArgs) Kind() string { return "space_removal" }

// InsertOpts gives a space at most one removal that has not ended, so the periodic job may queue every space that is
// due. One the queue has given up is queued again with the next run.
func (RemovalArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{
		Queue: queue.Maintenance,
		UniqueOpts: river.UniqueOpts{
			ByArgs: true,
			ByState: []rivertype.JobState{
				rivertype.JobStateAvailable, rivertype.JobStatePending, rivertype.JobStateRunning,
				rivertype.JobStateRetryable, rivertype.JobStateScheduled,
			},
		},
	}
}

type RemovalWorker struct {
	river.WorkerDefaults[RemovalArgs]
	tenants *tenant.Tenants
	jobs    Jobs
	batch   int32
	turn    time.Duration
	now     func() time.Time
}

func NewRemovalWorker(tenants *tenant.Tenants, jobs Jobs) *RemovalWorker {
	return &RemovalWorker{tenants: tenants, jobs: jobs, batch: chat.PurgeBatch, turn: chat.PurgeTurn, now: time.Now}
}

// WithBatches makes the worker remove that many messages per transaction and go on for that long; for tests of what
// happens between two batches.
func (w *RemovalWorker) WithBatches(size int32, turn time.Duration) *RemovalWorker {
	w.batch, w.turn = size, turn
	return w
}

func (w *RemovalWorker) Timeout(*river.Job[RemovalArgs]) time.Duration {
	return removalTimeout
}

// NextRetry waits longer after every failure, as the queue does by itself, but never longer than until the next look at
// what is due: a space has a day before its removal counts as overdue (docs/specification.md 4.4).
func (w *RemovalWorker) NextRetry(job *river.Job[RemovalArgs]) time.Time {
	wait := time.Duration(math.Pow(float64(job.Attempt), 4)) * time.Second
	return w.now().Add(min(wait, PurgeInterval))
}

// Work notes that the removal has begun, removes the messages in batches and then the space. Each batch is a
// transaction of its own: a run that is interrupted, or whose turn is over, has removed what it has removed, and the
// next one goes on behind it.
func (w *RemovalWorker) Work(ctx context.Context, job *river.Job[RemovalArgs]) error {
	spaceID := job.Args.SpaceID
	begun, err := w.begin(ctx, spaceID)
	if errors.Is(err, tenant.ErrSpaceGone) || (err == nil && !begun) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("begin removal of space %s: %w", spaceID, err)
	}
	purge := chat.MessagePurge{Tenants: w.tenants, Jobs: w.jobs, SpaceID: spaceID, Batch: w.batch, Turn: w.turn}
	done, err := purge.Run(ctx)
	if err == nil && !done {
		return river.JobSnooze(0)
	}
	if err == nil {
		err = w.remove(ctx, spaceID)
	}
	if err != nil && !errors.Is(err, tenant.ErrSpaceGone) {
		return fmt.Errorf("remove space %s: %w", spaceID, err)
	}
	return nil
}

// begin notes that the removal of the space has begun, before anything of it goes: from then on nobody restores it. It
// reports whether the removal goes on; an owner may have restored the space since the job was queued.
func (w *RemovalWorker) begin(ctx context.Context, spaceID uuid.UUID) (bool, error) {
	var begun bool
	err := w.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		begun = false
		// Whoever restores the space takes the same lock and looks at the note after it.
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if scope.Space.PurgeStartedAt != nil {
			begun = true
			return nil
		}
		marked, err := scope.Queries.MarkSpacePurgeStarted(ctx, spaceID)
		if err != nil {
			return err
		}
		if begun = marked > 0; begun {
			slog.InfoContext(ctx, "removal of deleted space begins", "spaceId", spaceID)
		}
		return nil
	})
	return begun, err
}

// remove removes the space itself with everything that is left in it, once its messages are gone.
func (w *RemovalWorker) remove(ctx context.Context, spaceID uuid.UUID) error {
	return w.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		if err := db.AllowLonger(ctx, scope.Tx, removalTimeout); err != nil {
			return err
		}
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
}
