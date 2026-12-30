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

	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

const (
	// GuestExpiryInterval is how often worker deactivates the guests whose end date has come: a guest stays
	// at most this much longer than planned (docs/specification.md 3.3).
	GuestExpiryInterval = 5 * time.Minute
	// A run deactivates at most a batch; whatever is left is due again in the next one.
	guestExpiryBatch   = 500
	guestExpiryTimeout = 5 * time.Minute
)

// GuestExpiryArgs deactivates guests whose end date has come. The job is periodic and carries nothing.
type GuestExpiryArgs struct{}

func (GuestExpiryArgs) Kind() string { return "guest_expiry" }

type GuestExpiryWorker struct {
	river.WorkerDefaults[GuestExpiryArgs]
	tenants *tenant.Tenants
	// channels takes a guest out of the calls they may no longer be in.
	channels *chat.Service
	now      func() time.Time
}

func NewGuestExpiryWorker(tenants *tenant.Tenants, channels *chat.Service) *GuestExpiryWorker {
	return &GuestExpiryWorker{tenants: tenants, channels: channels, now: time.Now}
}

func (w *GuestExpiryWorker) Timeout(*river.Job[GuestExpiryArgs]) time.Duration {
	return guestExpiryTimeout
}

func (w *GuestExpiryWorker) Work(ctx context.Context, _ *river.Job[GuestExpiryArgs]) error {
	var due []dbgen.GuestsDueRow
	// The question runs across spaces, so the schema answers it through a function of its own.
	err := w.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		var err error
		due, err = queries.GuestsDue(ctx, guestExpiryBatch)
		return err
	})
	if err != nil {
		return fmt.Errorf("list guests due: %w", err)
	}
	expired := 0
	var failed []error
	for i, guest := range due {
		done, err := w.expire(ctx, guest.SpaceID, guest.MemberID)
		switch {
		case errors.Is(err, tenant.ErrSpaceGone):
		case err != nil:
			// A guest who cannot be deactivated holds up none of the others; the job fails afterwards, and the
			// next run tries again.
			failed = append(failed, fmt.Errorf("deactivate guest %s: %w", guest.MemberID, err))
		case done:
			expired++
		}
		if ctx.Err() != nil {
			// Timed out or shutting down: the rest would fail alike, and the next run takes them. This one did not
			// finish, and says so: guests who are due keep their access until then.
			if left := len(due) - i - 1; left > 0 {
				failed = append(failed, fmt.Errorf("stopped with %d guests left: %w", left, ctx.Err()))
			}
			break
		}
	}
	if expired > 0 {
		slog.InfoContext(ctx, "guests deactivated at their end date", "count", expired)
	}
	return errors.Join(failed...)
}

// expire deactivates one guest, as an owner would (UpdateMember), if they are still an active guest whose
// end date has come: somebody may have made them a member, let them go or given them more time since the
// list was read. In a space that has been deleted or suspended since then, the end date waits.
func (w *GuestExpiryWorker) expire(ctx context.Context, spaceID, memberID uuid.UUID) (bool, error) {
	done := false
	err := w.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		done = false
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if !tenant.InUse(scope.Space) {
			return nil
		}
		target, err := scope.Queries.LockMember(ctx, dbgen.LockMemberParams{SpaceID: spaceID, ID: memberID})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("lock guest: %w", err)
		}
		if target.Role != string(authz.RoleGuest) || target.Status != statusActive || target.GuestUntil == nil || target.GuestUntil.After(w.now()) {
			return nil
		}
		err = scope.Queries.UpdateMembership(ctx, dbgen.UpdateMembershipParams{
			SpaceID: spaceID, ID: memberID,
			Role: target.Role, Status: statusDeactivated, DisplayName: target.DisplayName, GuestUntil: target.GuestUntil,
		})
		if err != nil {
			return fmt.Errorf("deactivate guest: %w", err)
		}
		err = audit.Record(ctx, scope.Queries, spaceID, audit.Event{
			Action:     audit.MemberDeactivated,
			TargetType: audit.TargetMember,
			Target:     memberID,
			Data:       map[string]any{"reason": "expired"},
		})
		if err != nil {
			return err
		}
		// Whoever is locked out stops listening to the space before it hears of that, and leaves its calls
		// (UpdateMember, docs/specification.md 3.29).
		membershipsChanged(scope.Outbox, target.AccountID)
		change := chat.Change{Tx: scope.Tx, Queries: scope.Queries, Outbox: scope.Outbox, SpaceID: spaceID}
		if err := w.channels.LeaveCalls(ctx, change, memberID); err != nil {
			return err
		}
		done = true
		if err := membersChanged(ctx, scope.Queries, scope.Outbox, spaceID, memberID); err != nil {
			return err
		}
		if !target.HasCustomStatus {
			return nil
		}
		// Nobody is shown the status of a member who is locked out (docs/specification.md 3.13).
		return showMember(ctx, scope, memberID, false)
	})
	return done, err
}
