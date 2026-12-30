package spaces

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

const (
	// restoreNotifyPage is how many members one transaction tells that their space is back.
	restoreNotifyPage    = 500
	restoreNotifyTimeout = 2 * time.Minute
)

// RestoreNotifyArgs tells the active members of a restored space that it is there again. Nobody is
// connected to a deleted space, so only their accounts can hear of it (docs/specification.md 5.8). api
// inserts the job in the transaction of the restore, and also where a space is suspended, opened again or deleted while
// it is suspended (tellMembers): the members hear the same, and look at their spaces anew.
type RestoreNotifyArgs struct {
	SpaceID uuid.UUID `json:"spaceId"`
	// RestoredBy is the account that restored the space; it heard of it in that transaction already. uuid.Nil where the
	// space was not restored.
	RestoredBy uuid.UUID `json:"restoredBy"`
}

func (RestoreNotifyArgs) Kind() string { return "space_restore_notify" }

func (RestoreNotifyArgs) InsertOpts() river.InsertOpts {
	// Every connection asks again what it listens to within five minutes and then finds the space on its
	// own (docs/specification.md 5.8): the job is only faster, and a later run is worth nothing. River
	// waits about attempt^4 seconds between attempts, so four attempts that fail fast end after about 100
	// seconds; attempts that run into the timeout take longer and are worth that much less. During an
	// update a worker of the previous release may take the job and fail it as unknown; then the five
	// minutes apply.
	return river.InsertOpts{MaxAttempts: 4}
}

type RestoreNotifyWorker struct {
	river.WorkerDefaults[RestoreNotifyArgs]
	tenants *tenant.Tenants
	// pageSize is restoreNotifyPage; a test makes it small.
	pageSize int32
}

func NewRestoreNotifyWorker(tenants *tenant.Tenants) *RestoreNotifyWorker {
	return &RestoreNotifyWorker{tenants: tenants, pageSize: restoreNotifyPage}
}

// WithPageSize makes the worker tell that many members per transaction; for tests of what happens between
// two pages.
func (w *RestoreNotifyWorker) WithPageSize(size int32) *RestoreNotifyWorker {
	w.pageSize = size
	return w
}

func (w *RestoreNotifyWorker) Timeout(*river.Job[RestoreNotifyArgs]) time.Duration {
	return restoreNotifyTimeout
}

// Work goes through the active members of the space a page at a time. Each page is a transaction of its
// own, whose events go out after its commit, so no transaction grows with the space. A restored space that has been
// deleted again and one that has been removed in the meantime have nobody to tell. A repetition tells some members twice,
// which costs their browsers one more load of their spaces.
func (w *RestoreNotifyWorker) Work(ctx context.Context, job *river.Job[RestoreNotifyArgs]) error {
	args := job.Args
	after := uuid.Nil
	for {
		var rows []dbgen.ListActiveMemberAccountsRow
		err := w.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
			rows = nil
			if args.RestoredBy != uuid.Nil && scope.Space.DeletedAt != nil {
				return nil
			}
			var err error
			rows, err = scope.Queries.ListActiveMemberAccounts(ctx, dbgen.ListActiveMemberAccountsParams{
				SpaceID: args.SpaceID, AfterID: after, MaxRows: w.pageSize,
			})
			if err != nil {
				return fmt.Errorf("list members of space: %w", err)
			}
			for _, row := range rows {
				if row.AccountID != args.RestoredBy {
					membershipsChanged(scope.Outbox, &row.AccountID)
				}
			}
			return nil
		})
		if errors.Is(err, tenant.ErrSpaceGone) {
			return nil
		}
		if err != nil {
			return err
		}
		if len(rows) < int(w.pageSize) {
			return nil
		}
		after = rows[len(rows)-1].ID
	}
}
