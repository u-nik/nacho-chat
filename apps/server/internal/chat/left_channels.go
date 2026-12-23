package chat

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
)

const (
	// leftChannelCleanupBatch is how many rows of each table one call removes, leftChannelCleanupRounds how
	// many calls one run makes.
	leftChannelCleanupBatch   = 5000
	leftChannelCleanupRounds  = 200
	leftChannelCleanupTimeout = 5 * time.Minute
	// leftChannelCleanupPause is after how long the job goes on when one run did not remove all.
	leftChannelCleanupPause = time.Minute
)

// LeftChannelCleanupArgs removes the thread subscriptions and notifications of members who left a channel
// before leaving it removed them (RemoveConversationMember). The job runs once: migration 00015 inserts it,
// an hour ahead, and it carries nothing. The kind is written out there too.
type LeftChannelCleanupArgs struct{}

func (LeftChannelCleanupArgs) Kind() string { return "left_channel_cleanup" }

type LeftChannelCleanupWorker struct {
	river.WorkerDefaults[LeftChannelCleanupArgs]
	service *Service
	batch   int32
	rounds  int
}

func NewLeftChannelCleanupWorker(service *Service) *LeftChannelCleanupWorker {
	return &LeftChannelCleanupWorker{service: service, batch: leftChannelCleanupBatch, rounds: leftChannelCleanupRounds}
}

// WithLimits sets how many rows of each table one call removes and how many calls one run makes: a test
// reaches the second call and the end of a run with a handful of rows.
func (w *LeftChannelCleanupWorker) WithLimits(batch int32, rounds int) *LeftChannelCleanupWorker {
	w.batch, w.rounds = batch, rounds
	return w
}

func (w *LeftChannelCleanupWorker) Timeout(*river.Job[LeftChannelCleanupArgs]) time.Duration {
	return leftChannelCleanupTimeout
}

func (w *LeftChannelCleanupWorker) Work(ctx context.Context, _ *river.Job[LeftChannelCleanupArgs]) error {
	var total int64
	done := false
	for range w.rounds {
		var removed int32
		// The question runs across spaces, so the schema answers it through a function of its own.
		err := w.service.tenants.Unbound(ctx, func(tx pgx.Tx, queries *dbgen.Queries) error {
			if err := db.AllowLonger(ctx, tx, leftChannelCleanupTimeout); err != nil {
				return err
			}
			var err error
			removed, err = queries.ForgetLeftChannels(ctx, w.batch)
			return err
		})
		if err != nil {
			return fmt.Errorf("remove what members left in channels: %w", err)
		}
		total += int64(removed)
		// A call removes up to a batch of each table: with less than one batch in all, neither was full.
		if removed < w.batch {
			done = true
			break
		}
	}
	if total > 0 {
		slog.InfoContext(ctx, "thread subscriptions and notifications of left channels removed", "count", total)
	}
	if !done {
		// More is left than one run removes: the job goes on shortly.
		slog.WarnContext(ctx, "more left in channels than one run removes; the job goes on")
		return river.JobSnooze(leftChannelCleanupPause)
	}
	return nil
}
