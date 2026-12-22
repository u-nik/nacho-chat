package spaces

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// Deletions of accounts outlive a rebuild of the database (docs/specification.md 7.4). Rebuilt on a point in
// time, the database has forgotten every deletion after it, and the person would be back with all they held,
// their password too. So account_delete first leaves a mark in the object store, which a rebuild does not take
// back: an empty object under deleted-accounts/<day the deletion began>/<ID of the account>.
// account_deletions_redo reads the marks and begins every deletion again whose account is there and not being
// deleted. A mark goes when no restore reaches back to its day.

const (
	deletionMarkPrefix = "deleted-accounts/"
	// DeletionMarkKeep is how long a mark stays: longer than the chart keeps restore points
	// (backup.retentionDays, which it allows up to 85 days).
	DeletionMarkKeep = 90 * 24 * time.Hour
	// DeletionRedoInterval is how often the marks are read. After a rebuild, a deletion is done again at the
	// latest this long after worker runs again, and at once when it starts.
	DeletionRedoInterval = 15 * time.Minute
	deletionRedoTimeout  = 5 * time.Minute
)

// MarkStore is what the marks need of the object store.
type MarkStore interface {
	Create(ctx context.Context, key, contentType string, data []byte) error
	ListAfter(ctx context.Context, prefix, after string) (keys []string, more bool, err error)
	Delete(ctx context.Context, key string) error
}

// DeletionMark is the key of the mark of a deletion that began at the given moment.
func DeletionMark(accountID uuid.UUID, began time.Time) string {
	return deletionMarkPrefix + began.UTC().Format(time.DateOnly) + "/" + accountID.String()
}

// parseDeletionMark reads day and account from the key of a mark; ok is false for any other key.
func parseDeletionMark(key string) (day time.Time, accountID uuid.UUID, ok bool) {
	rest, found := strings.CutPrefix(key, deletionMarkPrefix)
	if !found {
		return time.Time{}, uuid.Nil, false
	}
	date, id, found := strings.Cut(rest, "/")
	if !found {
		return time.Time{}, uuid.Nil, false
	}
	day, err := time.Parse(time.DateOnly, date)
	if err != nil {
		return time.Time{}, uuid.Nil, false
	}
	accountID, err = uuid.Parse(id)
	if err != nil {
		return time.Time{}, uuid.Nil, false
	}
	return day, accountID, true
}

// markDeletion leaves the mark of a deletion; a mark that is there already stays as it is.
func markDeletion(ctx context.Context, marks MarkStore, accountID uuid.UUID, began time.Time) error {
	err := marks.Create(ctx, DeletionMark(accountID, began), "text/plain", nil)
	if errors.Is(err, storage.ErrExists) {
		return nil
	}
	return err
}

// DeletionRedoArgs reads the marks of deletions: periodic, and when worker starts.
type DeletionRedoArgs struct{}

func (DeletionRedoArgs) Kind() string { return "account_deletions_redo" }

type DeletionRedoWorker struct {
	river.WorkerDefaults[DeletionRedoArgs]
	tenants *tenant.Tenants
	spaces  *Service
	marks   MarkStore
	now     func() time.Time
}

func NewDeletionRedoWorker(tenants *tenant.Tenants, spaces *Service, marks MarkStore) *DeletionRedoWorker {
	return &DeletionRedoWorker{tenants: tenants, spaces: spaces, marks: marks, now: time.Now}
}

func (w *DeletionRedoWorker) Timeout(*river.Job[DeletionRedoArgs]) time.Duration {
	return deletionRedoTimeout
}

// Work goes through the marks a page at a time, oldest day first. A mark older than DeletionMarkKeep goes;
// for the others, every account that is there and not being deleted is deleted again.
func (w *DeletionRedoWorker) Work(ctx context.Context, _ *river.Job[DeletionRedoArgs]) error {
	expired := w.now().Add(-DeletionMarkKeep)
	after := ""
	redone := 0
	for {
		keys, more, err := w.marks.ListAfter(ctx, deletionMarkPrefix, after)
		if err != nil {
			return fmt.Errorf("list deletion marks: %w", err)
		}
		var marked []uuid.UUID
		for _, key := range keys {
			day, accountID, ok := parseDeletionMark(key)
			if !ok {
				continue
			}
			if day.Before(expired) {
				if err := w.marks.Delete(ctx, key); err != nil {
					return fmt.Errorf("remove deletion mark: %w", err)
				}
				continue
			}
			marked = append(marked, accountID)
		}
		n, err := w.redo(ctx, marked)
		redone += n
		if err != nil {
			return err
		}
		if !more || len(keys) == 0 {
			break
		}
		after = keys[len(keys)-1]
	}
	if redone > 0 {
		slog.WarnContext(ctx, "deletions of accounts begun again that the database had forgotten", "count", redone)
	}
	return nil
}

// redo begins the deletion of every marked account again that is there and not being deleted, and says how
// many there were.
func (w *DeletionRedoWorker) redo(ctx context.Context, marked []uuid.UUID) (int, error) {
	if len(marked) == 0 {
		return 0, nil
	}
	var back []uuid.UUID
	err := w.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		var err error
		back, err = queries.ListAccountsNotBeingDeleted(ctx, marked)
		return err
	})
	if err != nil {
		return 0, fmt.Errorf("find forgotten deletions: %w", err)
	}
	for i, accountID := range back {
		if err := w.spaces.redoAccountDeletion(ctx, accountID); err != nil {
			return i, fmt.Errorf("begin deletion again: %w", err)
		}
	}
	return len(back), nil
}
