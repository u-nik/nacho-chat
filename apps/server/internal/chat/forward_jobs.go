package chat

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// QueueForwards is the queue of the jobs somebody waits for: the files of a forwarded message, and the copies of a
// deleted one, whose text an open page shows until it hears that they are cleared. A worker of the release before them
// does not work the queue, so during a rollout it fails none as unknown; they wait for a new worker.
const QueueForwards = "forwards"

const (
	// forwardJobTimeout is how long an attempt of either job may take. Each goes on where the one before stopped.
	forwardJobTimeout = 2 * time.Minute
	// forwardFilesAttempts with the growing pause between them (river: attempt^4 seconds) is about four hours. Then the
	// message names the files it did not get.
	forwardFilesAttempts = 10
	// forwardsNoted is how long the job then still has to note that.
	forwardsNoted = 10 * time.Second
	// forwardsBatch is how many copies the jobs clear in one transaction.
	forwardsBatch = 25

	// ForwardsSweepInterval is how often worker looks for copies whose original is gone and that no job has cleared.
	ForwardsSweepInterval = time.Hour
	// forwardsSweepRows is how many of them one run clears at most, and for how many messages it queues the copying of
	// their files again.
	forwardsSweepRows = 1000
	// forwardedFilesWait is how long a file waits for its content before the sweep queues a job of its own for it: longer
	// than the first one may take.
	forwardedFilesWait = 6 * time.Hour
)

// ForwardFilesArgs copies the content of the files of a forwarded message within the object store. The transaction that
// stores the message inserts the job.
type ForwardFilesArgs struct {
	SpaceID   uuid.UUID `json:"spaceId"`
	MessageID uuid.UUID `json:"messageId"`
}

func (ForwardFilesArgs) Kind() string { return "forward_files" }

func (ForwardFilesArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: QueueForwards, MaxAttempts: forwardFilesAttempts}
}

type ForwardFilesWorker struct {
	river.WorkerDefaults[ForwardFilesArgs]
	service *Service
}

func NewForwardFilesWorker(service *Service) *ForwardFilesWorker {
	return &ForwardFilesWorker{service: service}
}

func (w *ForwardFilesWorker) Timeout(*river.Job[ForwardFilesArgs]) time.Duration {
	return forwardJobTimeout
}

// forwardedFile is a file of a forwarded message whose content is on the way.
type forwardedFile struct {
	row dbgen.ListForwardedFilesToCopyRow
	// thumbnail is where the thumbnail lies, nil without one.
	thumbnail *string
	// arrived: the content is in place, whatever became of the thumbnail.
	arrived bool
	// lost: the content is nowhere to be had.
	lost bool
}

func (w *ForwardFilesWorker) Work(ctx context.Context, job *river.Job[ForwardFilesArgs]) error {
	s, args := w.service, job.Args
	var rows []dbgen.ListForwardedFilesToCopyRow
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		var err error
		rows, err = scope.Queries.ListForwardedFilesToCopy(ctx, dbgen.ListForwardedFilesToCopyParams{SpaceID: args.SpaceID, MessageID: args.MessageID})
		return err
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("list forwarded files: %w", err)
	}
	files := make([]forwardedFile, 0, len(rows))
	var failed error
	for _, row := range rows {
		file, err := s.copyForwardedFile(ctx, row)
		if err != nil {
			failed = errors.Join(failed, err)
			if !queue.LastAttempt(ctx, job.JobRow) {
				continue
			}
			// The content of a file whose thumbnail failed is there: it gets a new one (releaseForwardedFile).
			file.lost = !file.arrived
		}
		files = append(files, file)
	}
	if len(files) > 0 {
		// Whatever the last attempt ran into, its time included: the message no longer waits for anything.
		noting, cancel := context.WithTimeout(context.WithoutCancel(ctx), forwardsNoted)
		defer cancel()
		if err := s.settleForwardedFiles(noting, args, files); err != nil {
			return errors.Join(failed, err)
		}
	}
	return failed
}

// copyForwardedFile copies the objects of one file outside of any transaction. A run that is repeated does not copy what
// is there.
func (s *Service) copyForwardedFile(ctx context.Context, row dbgen.ListForwardedFilesToCopyRow) (forwardedFile, error) {
	file := forwardedFile{row: row}
	if row.OriginalKey == nil {
		file.lost = true
		return file, nil
	}
	err := s.copyObject(ctx, *row.OriginalKey, row.ObjectKey)
	if errors.Is(err, storage.ErrNotFound) {
		file.lost = true
		return file, nil
	}
	if err != nil {
		return file, err
	}
	file.arrived = true
	if row.ThumbnailKey == nil {
		return file, nil
	}
	thumbnail := thumbnailOf(row.ObjectKey, *row.ThumbnailKey)
	err = s.copyObject(ctx, *row.ThumbnailKey, *thumbnail)
	if errors.Is(err, storage.ErrNotFound) {
		return file, nil
	}
	if err == nil {
		file.thumbnail = thumbnail
	}
	return file, err
}

// settleForwardedFiles makes the files available whose content has arrived, and has the message name those that are lost.
func (s *Service) settleForwardedFiles(ctx context.Context, args ForwardFilesArgs, files []forwardedFile) error {
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		held, err := scope.Queries.LockForwardingMessages(ctx, dbgen.LockForwardingMessagesParams{SpaceID: args.SpaceID, Ids: []uuid.UUID{args.MessageID}})
		if err != nil {
			return fmt.Errorf("lock message: %w", err)
		}
		if len(held) == 0 || held[0].DeletedAt != nil {
			return nil
		}
		changed := false
		for _, file := range files {
			settle := s.releaseForwardedFile
			if file.lost {
				settle = s.withholdForwardedFile
			}
			settled, err := settle(ctx, scope, args.MessageID, file)
			if err != nil {
				return err
			}
			changed = changed || settled
		}
		if !changed {
			return nil
		}
		touched, err := scope.Queries.TouchMessage(ctx, dbgen.TouchMessageParams{SpaceID: args.SpaceID, ID: args.MessageID})
		if err != nil {
			return fmt.Errorf("count change of message: %w", err)
		}
		// The names of its files are searched with its text.
		if err := index(ctx, scope, args.MessageID); err != nil {
			return err
		}
		shown, err := s.show(ctx, scope, touched)
		if err != nil {
			return err
		}
		return s.emitMessage(ctx, scope, openapi.MessageUpdated, shown, messageChange{})
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}

// releaseForwardedFile makes a file available whose content is in place. It reports false for one that has gone meanwhile,
// with its message or its original.
func (s *Service) releaseForwardedFile(ctx context.Context, scope *tenant.Scope, _ uuid.UUID, file forwardedFile) (bool, error) {
	release := dbgen.ReleaseForwardedFileParams{SpaceID: scope.Space.ID, ID: file.row.ID, Width: file.row.Width, Height: file.row.Height}
	if file.thumbnail != nil {
		release.ThumbnailKey, release.ThumbnailSize = file.thumbnail, file.row.ThumbnailSize
		release.ThumbnailWidth, release.ThumbnailHeight = file.row.ThumbnailWidth, file.row.ThumbnailHeight
	}
	released, err := scope.Queries.ReleaseForwardedFile(ctx, release)
	if isNoRows(err) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("release forwarded file: %w", err)
	}
	if released.ThumbnailKey == nil && previewable(released) {
		// The original was forwarded before its own thumbnail was there, or that could not be copied.
		args := FileThumbnailArgs{SpaceID: scope.Space.ID, FileID: released.ID}
		if _, err := s.jobs.InsertTx(ctx, scope.Tx, args, &river.InsertOpts{Queue: QueueImages}); err != nil {
			return false, fmt.Errorf("queue preview: %w", err)
		}
	}
	return true, nil
}

// withholdForwardedFile takes a file whose content is lost off its message, which names it from then on.
func (s *Service) withholdForwardedFile(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID, file forwardedFile) (bool, error) {
	slog.WarnContext(ctx, "a forwarded file could not be copied", "spaceId", scope.Space.ID, "messageId", messageID, "fileId", file.row.ID)
	removed, err := scope.Queries.MarkAttachedFileDeleted(ctx, dbgen.MarkAttachedFileDeletedParams{SpaceID: scope.Space.ID, ID: file.row.ID, MessageID: &messageID})
	if err != nil {
		return false, fmt.Errorf("take off lost file: %w", err)
	}
	if removed == 0 {
		return false, nil
	}
	err = scope.Queries.WithholdForwardedFile(ctx, dbgen.WithholdForwardedFileParams{
		SpaceID: scope.Space.ID, MessageID: messageID, Name: file.row.Name, Reason: string(openapi.WithheldLost),
	})
	if err != nil {
		return false, fmt.Errorf("name lost file: %w", err)
	}
	return true, nil
}

// ForwardsClearArgs clears the copies of a message that was deleted (MessageID), or of all messages of a channel that was
// (ConversationID). The deletion inserts the job in its transaction. FromElsewhere says that the message itself is still
// there and only lost what it brought from another space: then it clears the copies of that.
type ForwardsClearArgs struct {
	SpaceID        uuid.UUID  `json:"spaceId"`
	MessageID      *uuid.UUID `json:"messageId,omitempty"`
	ConversationID *uuid.UUID `json:"conversationId,omitempty"`
	FromElsewhere  bool       `json:"fromElsewhere,omitempty"`
}

func (ForwardsClearArgs) Kind() string { return "forwards_clear" }

func (ForwardsClearArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: QueueForwards}
}

type ForwardsClearWorker struct {
	river.WorkerDefaults[ForwardsClearArgs]
	service *Service
}

func NewForwardsClearWorker(service *Service) *ForwardsClearWorker {
	return &ForwardsClearWorker{service: service}
}

func (w *ForwardsClearWorker) Timeout(*river.Job[ForwardsClearArgs]) time.Duration {
	return forwardJobTimeout
}

// Work clears batch after batch. What is cleared is not listed again, so an attempt whose time runs out leaves the rest
// to the next.
func (w *ForwardsClearWorker) Work(ctx context.Context, job *river.Job[ForwardsClearArgs]) error {
	s, args := w.service, job.Args
	after := uuid.Nil
	for {
		var ids []uuid.UUID
		err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
			ids = nil
			var err error
			if args.ConversationID != nil {
				ids, err = scope.Queries.ListForwardsFrom(ctx, dbgen.ListForwardsFromParams{
					SpaceID: args.SpaceID, ConversationID: *args.ConversationID, After: after, MaxRows: forwardsBatch,
				})
			} else if args.MessageID != nil {
				ids, err = scope.Queries.ListForwardsOf(ctx, dbgen.ListForwardsOfParams{
					SpaceID: args.SpaceID, OriginalID: *args.MessageID, After: after, FromElsewhere: args.FromElsewhere, MaxRows: forwardsBatch,
				})
			}
			if err != nil {
				return fmt.Errorf("list copies: %w", err)
			}
			return s.clearCopies(ctx, scope, ids)
		})
		if errors.Is(err, tenant.ErrSpaceGone) {
			return nil
		}
		if err != nil {
			return err
		}
		if len(ids) < forwardsBatch {
			return nil
		}
		after = ids[len(ids)-1]
	}
}

// clearCopies clears what these messages forward, and tells their conversations.
func (s *Service) clearCopies(ctx context.Context, scope *tenant.Scope, ids []uuid.UUID) error {
	if len(ids) == 0 {
		return nil
	}
	held, err := scope.Queries.LockForwardingMessages(ctx, dbgen.LockForwardingMessagesParams{SpaceID: scope.Space.ID, Ids: ids})
	if err != nil {
		return fmt.Errorf("lock messages with copies: %w", err)
	}
	cleared, err := clearForwards(ctx, scope, held)
	if err != nil {
		return err
	}
	if err := s.removePreviews(ctx, scope, cleared); err != nil {
		return err
	}
	if len(cleared) > 0 {
		if err := scope.Queries.MarkFilesOfMessagesDeleted(ctx, dbgen.MarkFilesOfMessagesDeletedParams{SpaceID: scope.Space.ID, MessageIds: idsOf(cleared)}); err != nil {
			return fmt.Errorf("delete files of copies: %w", err)
		}
	}
	return s.announceForwards(ctx, scope, cleared)
}

// ForwardsSweepArgs clears the copies whose original is gone and that nobody has cleared: a pod of the release before
// them deleted it, the channel was deleted while somebody forwarded from it, or the queue gave the job up. It also queues
// again the copying of files the queue gave up without a word to the message. The job is periodic and carries nothing.
type ForwardsSweepArgs struct{}

func (ForwardsSweepArgs) Kind() string { return "forwards_sweep" }

func (ForwardsSweepArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: queue.Maintenance}
}

type ForwardsSweepWorker struct {
	river.WorkerDefaults[ForwardsSweepArgs]
	service *Service
}

func NewForwardsSweepWorker(service *Service) *ForwardsSweepWorker {
	return &ForwardsSweepWorker{service: service}
}

func (w *ForwardsSweepWorker) Timeout(*river.Job[ForwardsSweepArgs]) time.Duration {
	return forwardJobTimeout
}

func (w *ForwardsSweepWorker) Work(ctx context.Context, _ *river.Job[ForwardsSweepArgs]) error {
	s := w.service
	if err := s.queueForwardedFiles(ctx); err != nil {
		return err
	}
	var left []dbgen.ForwardsLeftBehindRow
	// The question runs across spaces, so the schema answers it through a function of its own.
	err := s.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		var err error
		left, err = queries.ForwardsLeftBehind(ctx, forwardsSweepRows)
		return err
	})
	if err != nil {
		return fmt.Errorf("list copies left behind: %w", err)
	}
	var failed []error
	// They come space by space, in the order of the messages.
	for len(left) > 0 && ctx.Err() == nil {
		spaceID := left[0].SpaceID
		end := slices.IndexFunc(left, func(row dbgen.ForwardsLeftBehindRow) bool { return row.SpaceID != spaceID })
		if end < 0 {
			end = len(left)
		}
		end = min(end, forwardsBatch)
		ids := make([]uuid.UUID, end)
		for i, row := range left[:end] {
			ids[i] = row.MessageID
		}
		left = left[end:]
		err := s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error { return s.clearCopies(ctx, scope, ids) })
		if err != nil && !errors.Is(err, tenant.ErrSpaceGone) {
			failed = append(failed, fmt.Errorf("clear copies in space %s: %w", spaceID, err))
			continue
		}
		slog.InfoContext(ctx, "copies of deleted messages cleared", "spaceId", spaceID, "count", len(ids))
	}
	// What failed is tried again with the next run; it did not hold up the others.
	return errors.Join(failed...)
}

// queueForwardedFiles queues a job for every message whose forwarded files have waited for their content long enough: the
// queue gave the first one up before that could say so, because its last attempt was killed or could not reach the
// database. A message gets one such job at a time. The first is not among them: it is queued with its message, whose
// transaction locks no job (AGENTS.md); two at once would copy the same content and settle it once.
func (s *Service) queueForwardedFiles(ctx context.Context) error {
	queued := 0
	// The question runs across spaces, so the schema answers it through a function of its own.
	err := s.tenants.Unbound(ctx, func(tx pgx.Tx, queries *dbgen.Queries) error {
		queued = 0
		// They come in the order of the key of the job (AGENTS.md).
		waiting, err := queries.ForwardedFilesWaiting(ctx, dbgen.ForwardedFilesWaitingParams{CreatedBefore: s.now().Add(-forwardedFilesWait), MaxRows: forwardsSweepRows})
		if err != nil || len(waiting) == 0 {
			return err
		}
		once := river.InsertOpts{UniqueOpts: river.UniqueOpts{
			ByArgs: true,
			ByState: []rivertype.JobState{
				rivertype.JobStateAvailable, rivertype.JobStatePending, rivertype.JobStateRunning,
				rivertype.JobStateRetryable, rivertype.JobStateScheduled,
			},
		}}
		params := make([]river.InsertManyParams, len(waiting))
		for i, row := range waiting {
			params[i] = river.InsertManyParams{Args: ForwardFilesArgs{SpaceID: row.SpaceID, MessageID: row.MessageID}, InsertOpts: &once}
		}
		results, err := s.jobs.InsertManyTx(ctx, tx, params)
		for _, result := range results {
			if !result.UniqueSkippedAsDuplicate {
				queued++
			}
		}
		return err
	})
	if err != nil {
		return fmt.Errorf("queue forwarded files again: %w", err)
	}
	if queued > 0 {
		slog.WarnContext(ctx, "copying of forwarded files queued again", "messages", queued)
	}
	return nil
}
