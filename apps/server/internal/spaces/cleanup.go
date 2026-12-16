package spaces

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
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
		err := w.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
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
		err := w.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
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
		err := w.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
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
