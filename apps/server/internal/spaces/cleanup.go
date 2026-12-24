package spaces

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

const (
	// InvitationCleanupInterval is how often worker removes invitations nobody can accept any more.
	InvitationCleanupInterval = 24 * time.Hour
	// closedInvitationRetention is how long an invitation stays after it has run out or was revoked: long
	// enough to tell somebody why their link no longer works, short enough that the address of somebody
	// who never came does not stay for good (docs/specification.md 3.4).
	closedInvitationRetention = 30 * 24 * time.Hour
	// One statement removes at most a batch, so no transaction grows with what has piled up; a run stops
	// after maxInvitationCleanupBatches and leaves the rest to the next.
	invitationCleanupBatch      = 1000
	maxInvitationCleanupBatches = 100
	invitationCleanupTimeout    = 5 * time.Minute
)

// InvitationCleanupArgs removes invitations that ran out or were revoked long ago. The job is periodic and
// carries nothing.
type InvitationCleanupArgs struct{}

func (InvitationCleanupArgs) Kind() string { return "invitation_cleanup" }

func (InvitationCleanupArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: queue.Maintenance}
}

type InvitationCleanupWorker struct {
	river.WorkerDefaults[InvitationCleanupArgs]
	tenants *tenant.Tenants
	now     func() time.Time
}

func NewInvitationCleanupWorker(tenants *tenant.Tenants) *InvitationCleanupWorker {
	return &InvitationCleanupWorker{tenants: tenants, now: time.Now}
}

func (w *InvitationCleanupWorker) Timeout(*river.Job[InvitationCleanupArgs]) time.Duration {
	return invitationCleanupTimeout
}

func (w *InvitationCleanupWorker) Work(ctx context.Context, _ *river.Job[InvitationCleanupArgs]) error {
	closedBefore := w.now().Add(-closedInvitationRetention)
	total := 0
	for range maxInvitationCleanupBatches {
		var removed int32
		// The question runs across spaces, so the schema answers it through a function of its own.
		err := w.tenants.Unbound(ctx, func(tx pgx.Tx, queries *dbgen.Queries) error {
			if err := db.AllowLonger(ctx, tx, invitationCleanupTimeout); err != nil {
				return err
			}
			var err error
			removed, err = queries.RemoveClosedInvitations(ctx, dbgen.RemoveClosedInvitationsParams{
				ClosedBefore: closedBefore,
				MaxRows:      invitationCleanupBatch,
			})
			return err
		})
		if err != nil {
			return fmt.Errorf("remove closed invitations: %w", err)
		}
		total += int(removed)
		if removed < invitationCleanupBatch {
			break
		}
	}
	// The invitations of other spaces into channels go the same way (docs/specification.md 3.27).
	for range maxInvitationCleanupBatches {
		var removed int32
		err := w.tenants.Unbound(ctx, func(tx pgx.Tx, queries *dbgen.Queries) error {
			if err := db.AllowLonger(ctx, tx, invitationCleanupTimeout); err != nil {
				return err
			}
			var err error
			removed, err = queries.RemoveClosedChannelInvitations(ctx, dbgen.RemoveClosedChannelInvitationsParams{
				ClosedBefore: closedBefore,
				MaxRows:      invitationCleanupBatch,
			})
			return err
		})
		if err != nil {
			return fmt.Errorf("remove closed channel invitations: %w", err)
		}
		total += int(removed)
		if removed < invitationCleanupBatch {
			break
		}
	}
	if total > 0 {
		slog.InfoContext(ctx, "closed invitations removed", "count", total)
	}
	return nil
}

const (
	// CommandResponseCleanupInterval is how often worker removes the answer addresses of custom commands that ran
	// out. Nothing accepts them any more; removing them only keeps the table small.
	CommandResponseCleanupInterval = time.Hour
	commandResponseCleanupBatch    = 1000
	maxCommandResponseBatches      = 100
	commandResponseCleanupTimeout  = 5 * time.Minute
)

// CommandResponseCleanupArgs removes the answer addresses of custom commands that ran out. The job is periodic and
// carries nothing.
type CommandResponseCleanupArgs struct{}

func (CommandResponseCleanupArgs) Kind() string { return "command_response_cleanup" }

func (CommandResponseCleanupArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: queue.Maintenance}
}

type CommandResponseCleanupWorker struct {
	river.WorkerDefaults[CommandResponseCleanupArgs]
	tenants *tenant.Tenants
	now     func() time.Time
}

func NewCommandResponseCleanupWorker(tenants *tenant.Tenants) *CommandResponseCleanupWorker {
	return &CommandResponseCleanupWorker{tenants: tenants, now: time.Now}
}

func (w *CommandResponseCleanupWorker) Timeout(*river.Job[CommandResponseCleanupArgs]) time.Duration {
	return commandResponseCleanupTimeout
}

func (w *CommandResponseCleanupWorker) Work(ctx context.Context, _ *river.Job[CommandResponseCleanupArgs]) error {
	expiredBefore := w.now()
	total := 0
	for range maxCommandResponseBatches {
		var removed int32
		// The question runs across spaces, so the schema answers it through a function of its own.
		err := w.tenants.Unbound(ctx, func(tx pgx.Tx, queries *dbgen.Queries) error {
			if err := db.AllowLonger(ctx, tx, commandResponseCleanupTimeout); err != nil {
				return err
			}
			var err error
			removed, err = queries.RemoveExpiredCommandResponses(ctx, dbgen.RemoveExpiredCommandResponsesParams{
				ExpiredBefore: expiredBefore,
				MaxRows:       commandResponseCleanupBatch,
			})
			return err
		})
		if err != nil {
			return fmt.Errorf("remove expired answer addresses: %w", err)
		}
		total += int(removed)
		if removed < commandResponseCleanupBatch {
			break
		}
	}
	if total > 0 {
		slog.InfoContext(ctx, "expired answer addresses of commands removed", "count", total)
	}
	return nil
}

const (
	// EmojiCleanupInterval is how often worker deletes the removed emoji that nothing refers to any more.
	EmojiCleanupInterval = 24 * time.Hour
	// removedEmojiGrace is how long a removed emoji stays at least. Nothing new comes to use it once it is removed,
	// but a transaction that read it just before may still note a use; after a day it has long ended.
	removedEmojiGrace      = 24 * time.Hour
	emojiCleanupBatch      = 100
	maxEmojiCleanupBatches = 100
	emojiCleanupTimeout    = 5 * time.Minute
)

// EmojiCleanupArgs deletes the emoji of spaces that were removed and to which no message and no reaction refers any
// more (docs/specification.md 3.28). The job is periodic and carries nothing.
type EmojiCleanupArgs struct{}

func (EmojiCleanupArgs) Kind() string { return "emoji_cleanup" }

func (EmojiCleanupArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: queue.Maintenance}
}

type EmojiCleanupWorker struct {
	river.WorkerDefaults[EmojiCleanupArgs]
	tenants *tenant.Tenants
	now     func() time.Time
}

func NewEmojiCleanupWorker(tenants *tenant.Tenants) *EmojiCleanupWorker {
	return &EmojiCleanupWorker{tenants: tenants, now: time.Now}
}

func (w *EmojiCleanupWorker) Timeout(*river.Job[EmojiCleanupArgs]) time.Duration {
	return emojiCleanupTimeout
}

func (w *EmojiCleanupWorker) Work(ctx context.Context, _ *river.Job[EmojiCleanupArgs]) error {
	removedBefore := w.now().Add(-removedEmojiGrace)
	total := 0
	for range maxEmojiCleanupBatches {
		var deleted int32
		// The question runs across spaces, so the schema answers it through a function of its own.
		err := w.tenants.Unbound(ctx, func(tx pgx.Tx, queries *dbgen.Queries) error {
			if err := db.AllowLonger(ctx, tx, emojiCleanupTimeout); err != nil {
				return err
			}
			var err error
			deleted, err = queries.RemoveUnusedCustomEmoji(ctx, dbgen.RemoveUnusedCustomEmojiParams{
				RemovedBefore: removedBefore,
				MaxRows:       emojiCleanupBatch,
			})
			return err
		})
		if err != nil {
			return fmt.Errorf("delete unused emoji: %w", err)
		}
		total += int(deleted)
		if deleted < emojiCleanupBatch {
			break
		}
	}
	if total > 0 {
		slog.InfoContext(ctx, "unused emoji deleted", "count", total)
	}
	return nil
}
