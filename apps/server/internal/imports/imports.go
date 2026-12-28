// Package imports brings the public channels of a Slack workspace into a space (docs/specification.md 3.34, 5.16): an
// owner uploads the export of the workspace, a job reads what is in it, the owner chooses, and further jobs write it.
// What an export says is read by internal/slack, and channels and messages are written by internal/chat; this package
// decides who may import, who the people of the workspace are here, and where the work goes on.
//
// The work is done in jobs of limited length, one after the other. Each batch is one transaction that holds the row of
// the import, writes, and notes in the row how far it came. A job whose pod dies is taken up again and goes on from
// there; two jobs of one import at once, as after a job that was only thought dead, get in each other's way without harm:
// whoever finds the row further than it left it stops.
package imports

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/slack"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// Limits. Clients read them from x-limits of openapi/openapi.yaml; a test keeps both in step.
const (
	MaxArchiveSize = 1 << 30
	// MaxPerSpaceAndDay is how many imports a space starts within 24 hours, whatever becomes of them.
	MaxPerSpaceAndDay = 10
	// ArchiveDays is how many days an archive stays at most. An import that has not ended by then never will.
	ArchiveDays = 7
	// maxFileNameLength bounds the name of the archive, which is only shown.
	maxFileNameLength = 255
)

const day = 24 * time.Hour

// The states of an import (space_imports.status).
const (
	statusUploading  = "uploading"
	statusChecking   = "checking"
	statusReady      = "ready"
	statusImporting  = "importing"
	statusCancelling = "cancelling"
	statusDone       = "done"
	statusCancelled  = "cancelled"
	statusFailed     = "failed"
)

// Why an import failed (space_imports.failure).
const (
	failureNoExport = "no_export"
	failureTooLarge = "too_large"
	failureInfected = "infected"
	failureExpired  = "expired"
	failureError    = "error"
)

// Store is what the package needs of the object store (storage.Store).
type Store interface {
	UploadURL(key string, size int64) storage.Upload
	Size(ctx context.Context, key string) (int64, error)
	Range(ctx context.Context, key string, offset int64, n int) ([]byte, error)
	Delete(ctx context.Context, key string) error
}

// Service is the import as the routes and the jobs use it.
type Service struct {
	tenants *tenant.Tenants
	jobs    chat.Jobs
	store   Store
	chat    *chat.Service
	// limits bound what is read of an archive.
	limits slack.Limits
	now    func() time.Time
}

// NewService returns the import. store is where the archives lie.
func NewService(tenants *tenant.Tenants, jobs chat.Jobs, store Store, channels *chat.Service) *Service {
	return &Service{tenants: tenants, jobs: jobs, store: store, chat: channels, limits: slack.DefaultLimits, now: time.Now}
}

// newKey returns a place for an archive that nobody can guess, in the area of the archives.
func newKey(spaceID uuid.UUID) (string, error) {
	name := make([]byte, 16)
	if _, err := rand.Read(name); err != nil {
		return "", fmt.Errorf("draw object name: %w", err)
	}
	return chat.ImportArchives(spaceID) + hex.EncodeToString(name), nil
}

func isNoRows(err error) bool {
	return errors.Is(err, pgx.ErrNoRows)
}

// alreadyRunning reports whether err is the refusal of a second import that has not ended.
func alreadyRunning(err error) bool {
	var refused *pgconn.PgError
	return errors.As(err, &refused) && refused.Code == "23505" && refused.ConstraintName == "space_imports_open_idx"
}

// errMovedOn says that an import is not where a job left it: somebody cancelled it, or another job went on. There is
// nothing left to do for this one.
var errMovedOn = errors.New("the import has moved on")

// position is where in an archive the next batch begins: the channel by its place in the export, the file among those of
// the channel, and the message in the file.
type position struct {
	channel, day, message int32
}

func positionOf(of dbgen.SpaceImport) position {
	return position{channel: of.AtChannel, day: of.AtDay, message: of.AtMessage}
}

// hold locks the row of the import for a batch and makes sure that nobody has moved it: it has the given status and is
// at the given position.
func hold(ctx context.Context, scope *tenant.Scope, importID uuid.UUID, status string, at position) error {
	locked, err := scope.Queries.LockSpaceImport(ctx, dbgen.LockSpaceImportParams{SpaceID: scope.Space.ID, ID: importID})
	if err != nil {
		return fmt.Errorf("lock import: %w", err)
	}
	if locked.Status != status || positionOf(locked) != at {
		return errMovedOn
	}
	return nil
}

func move(ctx context.Context, scope *tenant.Scope, importID uuid.UUID, to position) error {
	err := scope.Queries.MoveSpaceImport(ctx, dbgen.MoveSpaceImportParams{
		SpaceID: scope.Space.ID, ID: importID, AtChannel: to.channel, AtDay: to.day, AtMessage: to.message,
	})
	if err != nil {
		return fmt.Errorf("note how far the import is: %w", err)
	}
	return nil
}
