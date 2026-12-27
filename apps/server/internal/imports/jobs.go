package imports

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
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/slack"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

const (
	// Queue is the queue of the imports. A pod works one of their jobs at a time (worker.queues): an import has hours, and
	// what people wait for keeps the database.
	Queue = "imports"
	// turn is how long a job goes on before it lines up again behind those of other imports.
	turn = 20 * time.Second
	// stepTimeout is what a job may take at most: a turn, and the longest single step after it, a file that the scanner
	// takes its time for, or the transaction in which all channels appear.
	stepTimeout = 5 * time.Minute
	// stepAttempts with the growing pause between them (river: attempt^4 seconds) is about four hours, like a virus scan.
	// Every turn has them anew.
	stepAttempts = 10
	// removalWait is how long the removal waits before it looks again whether the channels are gone.
	removalWait = 5 * time.Second
	// lostTurns is how many turns in a row may begin without coming to an end before the import is given up. Such a turn took
	// its process with it, and with that the work of every other Space. Once may be the fault of something else.
	lostTurns = 2
	// standInBatch is how many stand-ins one transaction deletes. For each of them, the database looks through the tables
	// that refer to members.
	standInBatch = 20
)

// What a job does for an import. The state of the import says which one it needs, and a job whose step is another one
// ends without doing anything.
const (
	// stepCheck reads what is in the archive (checking).
	stepCheck = "check"
	// stepWrite writes the chosen channels (importing).
	stepWrite = "write"
	// stepRemove removes what was written of an import that was cancelled or cannot go on (cancelling).
	stepRemove = "remove"
	// stepClear deletes the archive of an import that has ended.
	stepClear = "clear"
)

// StepArgs goes on with an import, for one turn. The next one is a job of its own.
type StepArgs struct {
	SpaceID  uuid.UUID `json:"spaceId"`
	ImportID uuid.UUID `json:"importId"`
	Step     string    `json:"step"`
}

func (StepArgs) Kind() string { return "import_step" }

func (StepArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: Queue, MaxAttempts: stepAttempts}
}

func (s *Service) queueStep(ctx context.Context, scope *tenant.Scope, importID uuid.UUID, step string) error {
	if _, err := s.jobs.InsertTx(ctx, scope.Tx, StepArgs{SpaceID: scope.Space.ID, ImportID: importID, Step: step}, nil); err != nil {
		return fmt.Errorf("queue import: %w", err)
	}
	return nil
}

func ended(status string) bool {
	return status == statusDone || status == statusCancelled || status == statusFailed
}

// enter puts an import into another state and queues the job that goes with it.
func (s *Service) enter(ctx context.Context, scope *tenant.Scope, importID uuid.UUID, status, failure string) (dbgen.SpaceImport, error) {
	params := dbgen.SetSpaceImportStatusParams{SpaceID: scope.Space.ID, ID: importID, Status: status, Finished: ended(status)}
	if failure != "" {
		params.Failure = &failure
	}
	updated, err := scope.Queries.SetSpaceImportStatus(ctx, params)
	if err != nil {
		return updated, fmt.Errorf("move import on: %w", err)
	}
	steps := map[string]string{
		statusChecking: stepCheck, statusImporting: stepWrite, statusCancelling: stepRemove,
		statusDone: stepClear, statusCancelled: stepClear, statusFailed: stepClear,
	}
	if step, ok := steps[status]; ok {
		return updated, s.queueStep(ctx, scope, importID, step)
	}
	return updated, nil
}

// stop ends an import that has not ended, because an owner cancels it, or because it fails for the reason given. As long
// as nothing was written, that is all; otherwise a job removes it (stepRemove). The caller holds the import.
func (s *Service) stop(ctx context.Context, scope *tenant.Scope, current dbgen.SpaceImport, failure string) (dbgen.SpaceImport, error) {
	spaceID := scope.Space.ID
	last := statusCancelled
	if failure != "" {
		last = statusFailed
	}
	if current.Status != statusImporting {
		if err := s.forget(ctx, scope, current.ID); err != nil {
			return current, err
		}
		if failure != "" {
			// Whoever started it was told that they may leave.
			if err := s.queueReport(ctx, scope, ReportArgs{ImportID: current.ID}); err != nil {
				return current, err
			}
		}
		return s.enter(ctx, scope, current.ID, last, failure)
	}
	written, err := writtenChannels(ctx, scope, current.ID)
	if err != nil {
		return current, err
	}
	// From here on, no batch writes: each of them looks at the state of the import first.
	stopped, err := s.enter(ctx, scope, current.ID, statusCancelling, failure)
	if err != nil {
		return current, err
	}
	if err := s.chat.DiscardImported(ctx, scope, written); err != nil {
		return current, err
	}
	event := audit.Event{
		Action: audit.ImportCancelled, Actor: scope.Member.ID, TargetType: audit.TargetSpace, Target: spaceID,
		Data: map[string]any{"import": current.ID},
	}
	if failure != "" {
		event.Action, event.Data["reason"] = audit.ImportFailed, failure
	}
	return stopped, audit.Record(ctx, scope.Queries, spaceID, event)
}

// forget deletes what an import knows of the workspace.
func (s *Service) forget(ctx context.Context, scope *tenant.Scope, importID uuid.UUID) error {
	if err := scope.Queries.DeleteImportPeople(ctx, dbgen.DeleteImportPeopleParams{SpaceID: scope.Space.ID, ImportID: importID}); err != nil {
		return fmt.Errorf("delete people of import: %w", err)
	}
	if err := scope.Queries.DeleteImportChannels(ctx, dbgen.DeleteImportChannelsParams{SpaceID: scope.Space.ID, ImportID: importID, Everything: true}); err != nil {
		return fmt.Errorf("delete channels of import: %w", err)
	}
	return nil
}

func writtenChannels(ctx context.Context, scope *tenant.Scope, importID uuid.UUID) ([]uuid.UUID, error) {
	channels, err := scope.Queries.ListAllImportChannels(ctx, dbgen.ListAllImportChannelsParams{SpaceID: scope.Space.ID, ImportID: importID})
	if err != nil {
		return nil, fmt.Errorf("list channels of import: %w", err)
	}
	var written []uuid.UUID
	for _, channel := range channels {
		if channel.ConversationID != nil {
			written = append(written, *channel.ConversationID)
		}
	}
	return written, nil
}

// StepWorker works the jobs of the imports.
type StepWorker struct {
	river.WorkerDefaults[StepArgs]
	*Service
	// scanner is nil where the environment has none.
	scanner chat.Scanner
	// batch and size bound what one transaction writes, turn is how long a job goes on, and people how many the archive may
	// name.
	batch, size, people int
	turn                time.Duration
}

func NewStepWorker(service *Service, scanner chat.Scanner) *StepWorker {
	return &StepWorker{Service: service, scanner: scanner, batch: writeBatch, size: writeSize, people: maxPeople, turn: turn}
}

// WithBatches makes the worker write that many messages per transaction and go on for that long; for tests of what
// happens between two of them.
func (w *StepWorker) WithBatches(size int, turn time.Duration) *StepWorker {
	w.batch, w.turn = size, turn
	return w
}

// WithPeople makes the worker give up an archive that names more people; for tests.
func (w *StepWorker) WithPeople(most int) *StepWorker {
	w.people = most
	return w
}

func (w *StepWorker) Timeout(*river.Job[StepArgs]) time.Duration {
	return stepTimeout
}

// stepFunc works one turn of a step. finished says that nothing is left of it.
type stepFunc = func(ctx context.Context, args StepArgs, until time.Time) (finished bool, err error)

func (w *StepWorker) Work(ctx context.Context, job *river.Job[StepArgs]) error {
	args := job.Args
	steps := map[string]stepFunc{
		stepCheck: w.check, stepWrite: w.write, stepRemove: w.remove, stepClear: w.clear,
	}
	step, ok := steps[args.Step]
	if !ok {
		// A step of a newer release, queued while both run side by side: it waits for a worker that knows it.
		return fmt.Errorf("unknown step %q", args.Step)
	}
	if args.Step == stepCheck || args.Step == stepWrite {
		step = w.counted(step)
	}
	finished, err := step(ctx, args, time.Now().Add(w.turn))
	switch {
	case errors.Is(err, errMovedOn), errors.Is(err, tenant.ErrSpaceGone):
		return nil
	case err == nil && finished:
		return nil
	case err == nil:
		return w.goOn(ctx, args)
	}
	if reason := reasonOf(err); reason != "" {
		slog.InfoContext(ctx, "import ended", "spaceId", args.SpaceID, "importId", args.ImportID, "reason", reason, "error", err)
		return w.fail(ctx, args, reason)
	}
	if queue.LastAttempt(ctx, job.JobRow) {
		noting, cancel := queue.Lasting(ctx)
		defer cancel()
		return errors.Join(err, w.fail(noting, args, failureError))
	}
	return err
}

// errLost says that an import has ended the process that worked it, again and again.
var errLost = errors.New("the last turns of the import did not come to an end")

// counted notes that a turn of the step begins and that it has ended, whatever came of it. A job that dies with its
// process cannot say so any more: the next one finds a turn without an end. A panic is none either.
func (w *StepWorker) counted(step stepFunc) stepFunc {
	return func(ctx context.Context, args StepArgs, until time.Time) (bool, error) {
		if err := w.begin(ctx, args); err != nil {
			return false, err
		}
		finished, err := step(ctx, args, until)
		return finished, errors.Join(err, w.end(ctx, args))
	}
}

// begin notes that a turn has begun, unless too many before it have not ended. A pod that stops meanwhile does not break
// it off: nobody could tell whether the turn counts.
func (w *StepWorker) begin(ctx context.Context, args StepArgs) error {
	noting, cancel := queue.Lasting(ctx)
	defer cancel()
	return w.tenants.InSpaceAsSystem(noting, args.SpaceID, func(scope *tenant.Scope) error {
		begun, err := scope.Queries.BeginImportTurn(noting, dbgen.BeginImportTurnParams{SpaceID: args.SpaceID, ID: args.ImportID})
		switch {
		case isNoRows(err):
			return errMovedOn
		case err != nil:
			return fmt.Errorf("begin turn of import: %w", err)
		case begun > lostTurns:
			return errLost
		}
		return nil
	})
}

// end notes that the turn has come to its end, also if the pod is stopping.
func (w *StepWorker) end(ctx context.Context, args StepArgs) error {
	noting, cancel := queue.Lasting(ctx)
	defer cancel()
	err := w.tenants.InSpaceAsSystem(noting, args.SpaceID, func(scope *tenant.Scope) error {
		return scope.Queries.EndImportTurn(noting, dbgen.EndImportTurnParams{SpaceID: args.SpaceID, ID: args.ImportID})
	})
	if err != nil && !errors.Is(err, tenant.ErrSpaceGone) {
		return fmt.Errorf("end turn of import: %w", err)
	}
	return nil
}

// reasonOf says why an import can never go on after err, empty if trying again may help.
func reasonOf(err error) string {
	switch {
	case errors.Is(err, slack.ErrNoExport):
		return failureNoExport
	case errors.Is(err, slack.ErrTooLarge):
		return failureTooLarge
	case errors.Is(err, errInfected):
		return failureInfected
	case errors.Is(err, storage.ErrNotFound):
		// Nobody but this package deletes an archive, and only once its time is over (CleanupWorker).
		return failureExpired
	case errors.Is(err, errLost):
		return failureError
	}
	return ""
}

// goOn queues the next turn.
func (w *StepWorker) goOn(ctx context.Context, args StepArgs) error {
	err := w.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		return w.queueStep(ctx, scope, args.ImportID, args.Step)
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}

// fail ends an import that cannot go on.
func (w *StepWorker) fail(ctx context.Context, args StepArgs, reason string) error {
	err := w.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		current, err := lock(ctx, scope, args.ImportID)
		if err != nil {
			return err
		}
		if current.Status != statusChecking && current.Status != statusImporting {
			return nil
		}
		_, err = w.stop(ctx, scope, current, reason)
		return err
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}

// load returns an import that is in the state its job is for. An import whose space was deleted ends: nobody can look at
// it any more, and nothing more is written into a space that is about to go.
func (w *StepWorker) load(ctx context.Context, args StepArgs, status string) (dbgen.SpaceImport, error) {
	var current dbgen.SpaceImport
	err := w.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		var err error
		if current, err = find(ctx, scope, args.ImportID); err != nil {
			return err
		}
		if scope.Space.DeletedAt == nil || current.Status != status || status == statusCancelling {
			return nil
		}
		if current, err = lock(ctx, scope, args.ImportID); err != nil || current.Status != status {
			return err
		}
		current, err = w.stop(ctx, scope, current, "")
		return err
	})
	if err == nil && current.Status != status {
		err = errMovedOn
	}
	return current, err
}

// remove removes what was written of an import that was cancelled or has failed: the channels are removed by jobs of
// their own (chat.PurgeWorker), and once they are gone, nothing refers to the stand-ins any more.
func (w *StepWorker) remove(ctx context.Context, args StepArgs, until time.Time) (bool, error) {
	if _, err := w.load(ctx, args, statusCancelling); err != nil {
		return false, err
	}
	for {
		left, err := w.removeSome(ctx, args)
		if err != nil {
			return false, err
		}
		switch left {
		case channelsLeft:
			return false, river.JobSnooze(removalWait)
		case nothingLeft:
			return true, nil
		}
		if time.Now().After(until) {
			return false, nil
		}
	}
}

type leftover int

const (
	nothingLeft leftover = iota
	standInsLeft
	channelsLeft
)

// removeSome removes a batch of stand-ins, or ends the import if there are none.
func (w *StepWorker) removeSome(ctx context.Context, args StepArgs) (left leftover, err error) {
	err = w.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		left = nothingLeft
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := hold(ctx, scope, args.ImportID, statusCancelling, position{}); err != nil {
			return err
		}
		written, err := writtenChannels(ctx, scope, args.ImportID)
		if err != nil {
			return err
		}
		there, err := scope.Queries.CountConversationsAmong(ctx, dbgen.CountConversationsAmongParams{SpaceID: args.SpaceID, Ids: written})
		if err != nil {
			return fmt.Errorf("look for channels of import: %w", err)
		}
		if there > 0 {
			left = channelsLeft
			return nil
		}
		standIns, err := scope.Queries.ListStandInsToDiscard(ctx, dbgen.ListStandInsToDiscardParams{SpaceID: args.SpaceID, ImportID: args.ImportID, MaxRows: standInBatch})
		if err != nil {
			return fmt.Errorf("list stand-ins of import: %w", err)
		}
		if len(standIns) > 0 {
			left = standInsLeft
			return removeStandIns(ctx, scope, standIns)
		}
		if err := w.forget(ctx, scope, args.ImportID); err != nil {
			return err
		}
		current, err := find(ctx, scope, args.ImportID)
		if err != nil {
			return err
		}
		if current.Failure == nil {
			_, err = w.enter(ctx, scope, args.ImportID, statusCancelled, "")
			return err
		}
		if _, err = w.enter(ctx, scope, args.ImportID, statusFailed, ""); err != nil {
			return err
		}
		return w.queueReport(ctx, scope, ReportArgs{ImportID: args.ImportID})
	})
	return left, err
}

func removeStandIns(ctx context.Context, scope *tenant.Scope, ids []uuid.UUID) error {
	if err := scope.Queries.LockStandInsToDiscard(ctx, dbgen.LockStandInsToDiscardParams{SpaceID: scope.Space.ID, Ids: ids}); err != nil {
		return fmt.Errorf("lock stand-ins: %w", err)
	}
	if _, err := scope.Queries.RemoveStandIns(ctx, ids); err != nil {
		return fmt.Errorf("remove stand-ins: %w", err)
	}
	return nil
}

// clear deletes the archive of an import that has ended. One that was never confirmed may still arrive: its row keeps
// the key, and the cleanup deletes it once no upload can be under way any more.
func (w *StepWorker) clear(ctx context.Context, args StepArgs, _ time.Time) (bool, error) {
	var current dbgen.SpaceImport
	err := w.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		var err error
		current, err = find(ctx, scope, args.ImportID)
		return err
	})
	if err != nil {
		return false, err
	}
	if !ended(current.Status) || current.ObjectKey == nil {
		return true, nil
	}
	return true, w.deleteArchive(ctx, args.SpaceID, current, current.Listed)
}

// deleteArchive deletes the archive of an import and, unless it may still arrive, the note where it lies.
func (s *Service) deleteArchive(ctx context.Context, spaceID uuid.UUID, of dbgen.SpaceImport, arrived bool) error {
	if of.ObjectKey == nil {
		return nil
	}
	if err := s.store.Delete(ctx, *of.ObjectKey); err != nil {
		return err
	}
	if !arrived {
		return nil
	}
	err := s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		return scope.Queries.ForgetImportArchive(ctx, dbgen.ForgetImportArchiveParams{SpaceID: spaceID, ID: of.ID})
	})
	if err != nil && !errors.Is(err, tenant.ErrSpaceGone) {
		return fmt.Errorf("forget archive: %w", err)
	}
	return nil
}

const (
	// CleanupInterval is how often worker looks for imports that have been left behind.
	CleanupInterval = time.Hour
	cleanupTimeout  = 5 * time.Minute
	// uploadLife is how long an archive may take to arrive.
	uploadLife = day
	// stuckAfter is after how much silence the job of an import is queued again: longer than the queue tries a turn.
	stuckAfter    = 6 * time.Hour
	cleanupSpaces = 100
	cleanupBatch  = 10
)

// CleanupArgs ends the imports whose archive never arrived or has been there for ArchiveDays, deletes archives that were
// left behind, and sets imports going again that have lost their job. The job is periodic and carries nothing.
type CleanupArgs struct{}

func (CleanupArgs) Kind() string { return "import_cleanup" }

func (CleanupArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: queue.Maintenance}
}

type CleanupWorker struct {
	river.WorkerDefaults[CleanupArgs]
	*Service
}

func NewCleanupWorker(service *Service) *CleanupWorker {
	return &CleanupWorker{Service: service}
}

func (w *CleanupWorker) Timeout(*river.Job[CleanupArgs]) time.Duration {
	return cleanupTimeout
}

func (w *CleanupWorker) Work(ctx context.Context, _ *river.Job[CleanupArgs]) error {
	now := w.now()
	due := deadlines{archives: now.Add(-ArchiveDays * day), uploads: now.Add(-uploadLife), stuck: now.Add(-stuckAfter)}
	spaces, err := w.stale(ctx, due)
	if err != nil {
		return err
	}
	var failed []error
	// One space that fails does not keep the others waiting.
	for _, spaceID := range spaces {
		if err := w.tidy(ctx, spaceID, due); err != nil && !errors.Is(err, tenant.ErrSpaceGone) {
			failed = append(failed, fmt.Errorf("clean up imports of space %s: %w", spaceID, err))
		}
	}
	return errors.Join(failed...)
}

// deadlines are the moments before which something is overdue.
type deadlines struct {
	archives, uploads, stuck time.Time
}

// tidy handles the overdue imports of a space.
func (w *CleanupWorker) tidy(ctx context.Context, spaceID uuid.UUID, due deadlines) error {
	var overdue []dbgen.SpaceImport
	err := w.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		found, err := scope.Queries.ListStaleImports(ctx, dbgen.ListStaleImportsParams{
			SpaceID: spaceID, ArchivesBefore: due.archives, UploadsBefore: &due.uploads, StuckBefore: due.stuck, MaxRows: cleanupBatch,
		})
		if err != nil {
			return fmt.Errorf("list overdue imports: %w", err)
		}
		overdue = nil
		for _, stale := range found {
			current, err := lock(ctx, scope, stale.ID)
			if err != nil {
				return err
			}
			expired := current.CreatedAt.Before(due.archives) || (current.Status == statusUploading && current.UpdatedAt.Before(due.uploads))
			steps := map[string]string{statusChecking: stepCheck, statusImporting: stepWrite, statusCancelling: stepRemove}
			switch step := steps[current.Status]; {
			case ended(current.Status):
			case expired && current.Status != statusCancelling:
				if _, err := w.stop(ctx, scope, current, failureExpired); err != nil {
					return err
				}
			case step != "" && current.UpdatedAt.Before(due.stuck):
				if err := w.queueStep(ctx, scope, current.ID, step); err != nil {
					return err
				}
				// It has a job again, which may have to wait for its turn: the next cleanup queues no second one.
				if err := move(ctx, scope, current.ID, positionOf(current)); err != nil {
					return err
				}
			}
			if ended(current.Status) || expired {
				overdue = append(overdue, current)
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	for _, current := range overdue {
		if err := w.deleteArchive(ctx, spaceID, current, true); err != nil {
			return err
		}
	}
	if len(overdue) > 0 {
		slog.InfoContext(ctx, "archives of imports deleted", "spaceId", spaceID, "count", len(overdue))
	}
	return nil
}

// stale returns the spaces with something overdue. The question runs across spaces, so the schema answers it through a
// function of its own.
func (w *CleanupWorker) stale(ctx context.Context, due deadlines) ([]uuid.UUID, error) {
	var spaces []uuid.UUID
	err := w.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		var err error
		spaces, err = queries.SpacesWithStaleImports(ctx, dbgen.SpacesWithStaleImportsParams{
			ArchivesBefore: due.archives, UploadsBefore: due.uploads, StuckBefore: due.stuck, MaxRows: cleanupSpaces,
		})
		return err
	})
	if err != nil {
		return nil, fmt.Errorf("list spaces with overdue imports: %w", err)
	}
	return spaces, nil
}
