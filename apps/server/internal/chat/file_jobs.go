package chat

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/rand/v2"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/clamav"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/imaging"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

const (
	// QueueImages is the queue of the jobs that decode images. Each of them holds a whole image in memory,
	// so a pod works only a few at a time (worker.NewClient).
	QueueImages = "images"
	// QueueScans is the queue of the virus scans: Each waits for clamd while it reads a whole file.
	QueueScans = "scans"

	// A preview is made of images up to this size that decode into at most this many bytes; a larger one
	// stays a file to download. What a pixel takes depends on its depth: four bytes for 8 bits in four
	// channels, eight for 16 bits, more for a JPEG in several passes (imaging.MakePreview). With the file
	// itself and the scaling, one job stays well below 200 MB, and a pod runs two (worker.NewClient).
	maxPreviewSource  = 25 << 20
	maxPreviewDecoded = 100_000_000
	previewWidth      = 720
	previewHeight     = 540
	fileScanTimeout   = 5 * time.Minute
	// fileScanAttempts with the growing pause between them (river: attempt^4 seconds) is about four hours.
	fileScanAttempts  = 10
	thumbnailTimeout  = 2 * time.Minute
	fileCleanupLimit  = 10 * time.Minute
	spacePurgeTimeout = 30 * time.Minute

	// FileCleanupInterval is how often worker looks for files to take back or to remove, and for files whose
	// scan the queue gave up.
	FileCleanupInterval = time.Hour
	// waitingScanAge is how long a file waits for its scan before the cleanup looks whether it still has one:
	// as long as an upload may take, so that a scan queued with the upload is no surprise.
	waitingScanAge = time.Hour
	// unsentFileRetention is how long a file may wait for the message it is meant for.
	unsentFileRetention = 24 * time.Hour
	// DeletedFileRetention is how long the object of a deleted file stays: a database set back to any
	// moment of that time still finds every file it points to (docs/specification.md 7.4).
	DeletedFileRetention = 30 * 24 * time.Hour
	fileCleanupBatch     = 500
	fileCleanupSpaces    = 100
	maxFileCleanupRounds = 20
	// closeUploadTimeout bounds what the cleanup asks the object store about one announcement: a few keys the store
	// does not answer for take none of the time of the others.
	closeUploadTimeout = 5 * time.Second
)

// fileChanged tells the conversation that something about a file of one of its messages has changed: the
// message counts a new revision and goes out again. A file that hangs on no message concerns nobody yet.
// It runs in a transaction of its own, after the one that changed the file: taking both rows at once
// would cross the order in which deleting a message takes them.
func (s *Service) fileChanged(ctx context.Context, spaceID, fileID uuid.UUID) error {
	err := s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		file, err := scope.Queries.GetFile(ctx, dbgen.GetFileParams{SpaceID: spaceID, ID: fileID})
		if isNoRows(err) || (err == nil && file.MessageID == nil) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("load file: %w", err)
		}
		message, err := scope.Queries.TouchMessage(ctx, dbgen.TouchMessageParams{SpaceID: spaceID, ID: *file.MessageID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("count revision: %w", err)
		}
		shown, err := s.show(ctx, scope, message)
		if err != nil {
			return err
		}
		if err := s.emitMessage(ctx, scope, openapi.MessageUpdated, shown, messageChange{}); err != nil {
			return err
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}

// FileScanArgs checks an uploaded file with the virus scanner and releases or blocks it. api inserts the
// job in the transaction that confirms the upload (docs/specification.md 5.10).
type FileScanArgs struct {
	SpaceID uuid.UUID `json:"spaceId"`
	FileID  uuid.UUID `json:"fileId"`
}

func (FileScanArgs) Kind() string { return "file_scan" }

// InsertOpts puts every scan into a queue of its own: what waits for clamd does not hold up the rest. While
// clamd cannot be reached, the job tries again at growing intervals, for about four hours in all; then the
// queue gives it up, which raises an alarm, and the file stays locked until the next cleanup queues it
// again. A file has at most one scan that has not ended, so the cleanup may queue every waiting file.
func (FileScanArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{
		Queue: QueueScans, MaxAttempts: fileScanAttempts,
		UniqueOpts: river.UniqueOpts{
			ByArgs: true,
			ByState: []rivertype.JobState{
				rivertype.JobStateAvailable, rivertype.JobStatePending, rivertype.JobStateRunning,
				rivertype.JobStateRetryable, rivertype.JobStateScheduled,
			},
		},
	}
}

// Scanner checks a file for known malware (clamav.Client).
type Scanner interface {
	Scan(ctx context.Context, r io.Reader) (clamav.Result, error)
}

type FileScanWorker struct {
	river.WorkerDefaults[FileScanArgs]
	service *Service
	// scanner is nil where the environment has none: Every file is then released as not checked.
	scanner Scanner
}

func NewFileScanWorker(service *Service, scanner Scanner) *FileScanWorker {
	return &FileScanWorker{service: service, scanner: scanner}
}

func (w *FileScanWorker) Timeout(*river.Job[FileScanArgs]) time.Duration {
	return fileScanTimeout
}

func (w *FileScanWorker) Work(ctx context.Context, job *river.Job[FileScanArgs]) error {
	args := job.Args
	var file dbgen.File
	err := w.service.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		var err error
		file, err = scope.Queries.GetFile(ctx, dbgen.GetFileParams{SpaceID: args.SpaceID, ID: args.FileID})
		return err
	})
	if errors.Is(err, tenant.ErrSpaceGone) || isNoRows(err) {
		// The file was taken back, or its space is gone: The cleanup removes the object with it.
		return nil
	}
	if err != nil {
		return fmt.Errorf("load file: %w", err)
	}
	if file.Status != fileScanning {
		// Judged by an earlier run, which may have failed to say so after its transaction: say it again. An
		// extra revision of the message costs less than a file that shows "being checked" until a reload.
		return w.service.fileChanged(ctx, file.SpaceID, file.ID)
	}
	result := clamav.Result{Verdict: clamav.Unscannable}
	if w.scanner != nil {
		if result, err = w.scan(ctx, file); err != nil {
			return err
		}
	}
	if result.Verdict == clamav.Infected {
		return w.block(ctx, file, result.Name)
	}
	if result.Verdict == clamav.Unscannable {
		slog.InfoContext(ctx, "file released unchecked", "spaceId", args.SpaceID, "fileId", args.FileID, "reason", result.Name)
	}
	return w.release(ctx, file, result.Verdict == clamav.Unscannable)
}

// scan reads the object from the object store and hands it to the scanner as it comes. Only a verdict on
// the whole file counts: one on fewer bytes than the upload confirmed is no verdict, unless it is a find.
func (w *FileScanWorker) scan(ctx context.Context, file dbgen.File) (clamav.Result, error) {
	object, err := w.service.store.Open(ctx, file.ObjectKey)
	if err != nil {
		// Also a confirmed upload whose object is missing: It stays locked, and the alarm says so.
		return clamav.Result{}, fmt.Errorf("open object: %w", err)
	}
	defer func() { _ = object.Close() }()
	read := &countingReader{r: object}
	result, err := w.scanner.Scan(ctx, read)
	if err != nil {
		return clamav.Result{}, fmt.Errorf("scan file: %w", err)
	}
	if result.Verdict != clamav.Infected && read.n != file.Size {
		return clamav.Result{}, fmt.Errorf("scan file: the scanner read %d of %d bytes", read.n, file.Size)
	}
	return result, nil
}

// countingReader counts what passes through it.
type countingReader struct {
	r io.Reader
	n int64
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n += int64(n)
	return n, err
}

// release makes the file available. Only now is an image read for its preview (Service.previewable).
func (w *FileScanWorker) release(ctx context.Context, file dbgen.File, unscanned bool) error {
	err := w.service.tenants.InSpaceAsSystem(ctx, file.SpaceID, func(scope *tenant.Scope) error {
		released, err := scope.Queries.ReleaseFile(ctx, dbgen.ReleaseFileParams{SpaceID: file.SpaceID, ID: file.ID, Unscanned: unscanned})
		if isNoRows(err) {
			// Released by an earlier run, or deleted in the meantime.
			return nil
		}
		if err != nil {
			return fmt.Errorf("release file: %w", err)
		}
		if w.service.previewable(released) {
			args := FileThumbnailArgs{SpaceID: file.SpaceID, FileID: file.ID}
			if _, err := w.service.jobs.InsertTx(ctx, scope.Tx, args, &river.InsertOpts{Queue: QueueImages}); err != nil {
				return fmt.Errorf("queue preview: %w", err)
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
	return w.service.fileChanged(ctx, file.SpaceID, file.ID)
}

// block locks the file for good, notes it in the audit log and tells the person who uploaded it. found is
// what clamd found, the name of a signature. The object stays, out of everyone's reach, and goes like any
// other 30 days after the file is deleted (docs/specification.md 5.10, 7.4): a restored database finds it,
// and a false alarm can be undone.
func (w *FileScanWorker) block(ctx context.Context, file dbgen.File, found string) error {
	err := w.service.tenants.InSpaceAsSystem(ctx, file.SpaceID, func(scope *tenant.Scope) error {
		blocked, err := scope.Queries.BlockFile(ctx, dbgen.BlockFileParams{SpaceID: file.SpaceID, ID: file.ID})
		if isNoRows(err) {
			// Deleted in the meantime: Nobody sees it any more, and its object goes all the same.
			return nil
		}
		if err != nil {
			return fmt.Errorf("block file: %w", err)
		}
		event := audit.Event{
			Action: audit.FileBlocked, TargetType: audit.TargetFile, Target: blocked.ID,
			Data: map[string]any{"signature": found},
		}
		if err := audit.Record(ctx, scope.Queries, file.SpaceID, event); err != nil {
			return err
		}
		scope.Emit(events.ToMember(file.SpaceID, blocked.UploaderID), openapi.FileBlockedEvent{
			Type: openapi.FileBlockedEventTypeFileBlocked, SpaceId: file.SpaceID, ConversationId: blocked.ConversationID,
			FileId: blocked.ID,
		})
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err != nil {
		return err
	}
	slog.InfoContext(ctx, "file blocked", "spaceId", file.SpaceID, "fileId", file.ID, "signature", found)
	return w.service.fileChanged(ctx, file.SpaceID, file.ID)
}

// FileThumbnailArgs makes the preview of a released image. The scan inserts the job when it releases one.
type FileThumbnailArgs struct {
	SpaceID uuid.UUID `json:"spaceId"`
	FileID  uuid.UUID `json:"fileId"`
}

func (FileThumbnailArgs) Kind() string { return "file_thumbnail" }

// Sandbox makes the preview of a WebP whose header does not bound what decoding takes, in a process with
// limits of its own (sandbox.Sandbox). An image it cannot read is imaging.ErrNotAnImage, one beyond its
// limits imaging.ErrTooLarge.
type Sandbox interface {
	MakePreview(ctx context.Context, data []byte, maxWidth, maxHeight int) (imaging.Preview, error)
}

type FileThumbnailWorker struct {
	river.WorkerDefaults[FileThumbnailArgs]
	service *Service
	// sandbox decodes the images that worker does not decode itself (imaging.ErrUnbounded); without one,
	// they stay without a preview.
	sandbox Sandbox
}

func NewFileThumbnailWorker(service *Service, sandbox Sandbox) *FileThumbnailWorker {
	return &FileThumbnailWorker{service: service, sandbox: sandbox}
}

func (w *FileThumbnailWorker) Timeout(*river.Job[FileThumbnailArgs]) time.Duration {
	return thumbnailTimeout
}

// readObject reads a whole object into memory, up to limit bytes.
func (s *Service) readObject(ctx context.Context, key string, limit int64) ([]byte, error) {
	reader, err := s.store.Open(ctx, key)
	if err != nil {
		return nil, err
	}
	defer func() { _ = reader.Close() }()
	data, err := io.ReadAll(io.LimitReader(reader, limit+1))
	if err != nil {
		return nil, fmt.Errorf("read object: %w", err)
	}
	if int64(len(data)) > limit {
		return nil, imaging.ErrTooLarge
	}
	return data, nil
}

func (w *FileThumbnailWorker) Work(ctx context.Context, job *river.Job[FileThumbnailArgs]) error {
	args := job.Args
	var file dbgen.File
	err := w.service.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		var err error
		file, err = scope.Queries.GetFile(ctx, dbgen.GetFileParams{SpaceID: args.SpaceID, ID: args.FileID})
		return err
	})
	if errors.Is(err, tenant.ErrSpaceGone) || isNoRows(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("load file: %w", err)
	}
	// Asked once more, right before the image is read: the installation may have changed its mind about images nobody
	// scanned since the job was queued.
	if file.Status != fileReleased || file.ThumbnailKey != nil || !w.service.previewable(file) {
		return nil
	}
	data, err := w.service.readObject(ctx, file.ObjectKey, maxPreviewSource)
	if errors.Is(err, storage.ErrNotFound) || errors.Is(err, imaging.ErrTooLarge) {
		return nil
	}
	if err != nil {
		return err
	}
	preview, err := imaging.MakePreview(file.MediaType, data, previewWidth, previewHeight, maxPreviewDecoded)
	if errors.Is(err, imaging.ErrUnbounded) && w.sandbox != nil {
		// What decoding it takes, only decoding tells: that happens in a process of its own, whose memory
		// is not worker's (docs/specification.md 3.11).
		preview, err = w.sandbox.MakePreview(ctx, data, previewWidth, previewHeight)
	}
	if errors.Is(err, imaging.ErrNotAnImage) || errors.Is(err, imaging.ErrTooLarge) {
		// The file stays what it is without a preview: something to download. Trying again would read the same.
		slog.InfoContext(ctx, "no preview for image", "spaceId", args.SpaceID, "fileId", args.FileID, "reason", err.Error())
		return nil
	}
	if err != nil {
		return fmt.Errorf("make preview: %w", err)
	}
	size := int64(len(preview.Data))
	if fits, err := w.service.reserveThumbnail(ctx, file, size); err != nil {
		return err
	} else if !fits {
		slog.InfoContext(ctx, "no preview for image", "spaceId", args.SpaceID, "fileId", args.FileID, "reason", "the space occupies all it may")
		return nil
	}
	// An object is never overwritten: a run that got this far before finds its preview and keeps it.
	key := previewKey(file, preview.ContentType)
	if _, err := w.service.store.Size(ctx, key); errors.Is(err, storage.ErrNotFound) {
		err = w.service.store.Put(ctx, key, preview.ContentType, preview.Data)
		if err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	// The preview is noted even on a file deleted in the meantime: the object lies there now, and the row
	// leads the cleanup to it (removeDeletedFiles). Should this run fail before, the cleanup looks for it
	// anyway (previewsOf).
	shown := false
	err = w.service.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		shown = false
		width, height := int32(preview.Width), int32(preview.Height)
		previewWidth, previewHeight := int32(preview.PreviewWidth), int32(preview.PreviewHeight)
		noted, err := scope.Queries.SetFileImage(ctx, dbgen.SetFileImageParams{
			SpaceID: args.SpaceID, ID: args.FileID, Width: &width, Height: &height,
			ThumbnailKey: &key, ThumbnailWidth: &previewWidth, ThumbnailHeight: &previewHeight, ThumbnailSize: &size,
		})
		if isNoRows(err) {
			return nil
		}
		shown = err == nil && noted.DeletedAt == nil
		return err
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("note preview: %w", err)
	}
	if !shown {
		// A deleted file concerns no conversation any more.
		return nil
	}
	return w.service.fileChanged(ctx, args.SpaceID, args.FileID)
}

// FileCleanupArgs takes back files nobody sent, queues again the scans the queue gave up, and removes for
// good what was deleted long enough ago: first the objects, then the rows that point to them. It also finds
// out which announcements nobody can confirm any more left an object behind. The job is periodic and carries
// nothing.
type FileCleanupArgs struct{}

func (FileCleanupArgs) Kind() string { return "file_cleanup" }

func (FileCleanupArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: queue.Maintenance}
}

type FileCleanupWorker struct {
	river.WorkerDefaults[FileCleanupArgs]
	service *Service
}

func NewFileCleanupWorker(service *Service) *FileCleanupWorker {
	return &FileCleanupWorker{service: service}
}

func (w *FileCleanupWorker) Timeout(*river.Job[FileCleanupArgs]) time.Duration {
	return fileCleanupLimit
}

func (w *FileCleanupWorker) Work(ctx context.Context, _ *river.Job[FileCleanupArgs]) error {
	s := w.service
	started := time.Now()
	unsentBefore := s.now().Add(-unsentFileRetention)
	abandoned := 0
	for range maxFileCleanupRounds {
		var marked int32
		// The question runs across spaces, so the schema answers it through a function of its own.
		err := s.tenants.Unbound(ctx, func(tx pgx.Tx, queries *dbgen.Queries) error {
			if err := db.AllowLonger(ctx, tx, fileCleanupLimit); err != nil {
				return err
			}
			var err error
			marked, err = queries.AbandonFiles(ctx, dbgen.AbandonFilesParams{CreatedBefore: unsentBefore, MaxRows: fileCleanupBatch})
			return err
		})
		if err != nil {
			return fmt.Errorf("take back unsent files: %w", err)
		}
		abandoned += int(marked)
		if marked < fileCleanupBatch {
			break
		}
	}
	if abandoned > 0 {
		slog.InfoContext(ctx, "unsent files taken back", "count", abandoned)
	}
	if err := s.queueWaitingScans(ctx); err != nil {
		return err
	}
	var failed []error
	if err := s.closeLapsedUploads(ctx); err != nil {
		failed = append(failed, err)
	}

	deletedBefore := s.now().Add(-DeletedFileRetention)
	var due []uuid.UUID
	err := s.tenants.Unbound(ctx, func(tx pgx.Tx, queries *dbgen.Queries) error {
		if err := db.AllowLonger(ctx, tx, fileCleanupLimit); err != nil {
			return err
		}
		var err error
		due, err = queries.SpacesWithFilesToRemove(ctx, dbgen.SpacesWithFilesToRemoveParams{DeletedBefore: deletedBefore, MaxRows: fileCleanupSpaces})
		return err
	})
	if err != nil {
		return errors.Join(append(failed, fmt.Errorf("list spaces with files to remove: %w", err))...)
	}
	// A batch of each space, and later more of those that have more: nobody uploads into a space that is full until
	// they are gone (StorageOf).
	removeBatches := func() {
		var more []uuid.UUID
		for _, spaceID := range due {
			if ctx.Err() != nil {
				break
			}
			full, err := s.removeDeletedFiles(ctx, spaceID, deletedBefore)
			if err != nil {
				failed = append(failed, fmt.Errorf("remove files of space %s: %w", spaceID, err))
			} else if full {
				more = append(more, spaceID)
			}
		}
		due = more
	}
	removeBatches()
	// The pictures of link previews that went with their message or link stay as long as deleted files.
	var withPictures []uuid.UUID
	err = s.tenants.Unbound(ctx, func(tx pgx.Tx, queries *dbgen.Queries) error {
		if err := db.AllowLonger(ctx, tx, fileCleanupLimit); err != nil {
			return err
		}
		var err error
		withPictures, err = queries.SpacesWithPreviewImagesToRemove(ctx, dbgen.SpacesWithPreviewImagesToRemoveParams{RemovedBefore: deletedBefore, MaxRows: fileCleanupSpaces})
		return err
	})
	if err != nil {
		return errors.Join(append(failed, fmt.Errorf("list spaces with pictures of previews to remove: %w", err))...)
	}
	for _, spaceID := range withPictures {
		if ctx.Err() != nil {
			break
		}
		if err := s.removeRemovedPreviewImages(ctx, spaceID, deletedBefore); err != nil {
			failed = append(failed, fmt.Errorf("remove pictures of previews of space %s: %w", spaceID, err))
		}
	}
	// Half the time of the job is enough for tens of thousands; the next run takes the rest.
	for round := 1; round < maxFileCleanupRounds && len(due) > 0 && time.Since(started) < fileCleanupLimit/2; round++ {
		removeBatches()
	}
	// What failed is tried again with the next run; it did not hold up the others.
	return errors.Join(failed...)
}

// queueWaitingScans queues a scan for every file that has waited for one long enough. Where one has not
// ended, the queue keeps it and takes none (FileScanArgs.InsertOpts); a new one goes only to a file whose
// scan the queue gave up. A clamd that stays away gets the files again every few hours, and the alarm about
// jobs given up rings again: Both last until it is back.
func (s *Service) queueWaitingScans(ctx context.Context) error {
	before := s.now().Add(-waitingScanAge)
	var afterCreated time.Time
	var afterID uuid.UUID
	queued := 0
	for range maxFileCleanupRounds {
		var page []dbgen.FilesWaitingForScanRow
		added := 0
		err := s.tenants.Unbound(ctx, func(tx pgx.Tx, queries *dbgen.Queries) error {
			added = 0
			var err error
			page, err = queries.FilesWaitingForScan(ctx, dbgen.FilesWaitingForScanParams{
				CreatedBefore: before, AfterCreated: afterCreated, AfterID: afterID, MaxRows: fileCleanupBatch,
			})
			if err != nil || len(page) == 0 {
				return err
			}
			// Sorted by the key of the job (AGENTS.md), not in the order of the page, which goes on from its
			// last row.
			files := slices.Clone(page)
			slices.SortFunc(files, func(a, b dbgen.FilesWaitingForScanRow) int {
				return cmp.Or(compareIDs(a.SpaceID, b.SpaceID), compareIDs(a.ID, b.ID))
			})
			params := make([]river.InsertManyParams, len(files))
			for i, file := range files {
				params[i] = river.InsertManyParams{Args: FileScanArgs{SpaceID: file.SpaceID, FileID: file.ID}}
			}
			results, err := s.jobs.InsertManyTx(ctx, tx, params)
			for _, result := range results {
				if !result.UniqueSkippedAsDuplicate {
					added++
				}
			}
			return err
		})
		if err != nil {
			return fmt.Errorf("queue waiting scans: %w", err)
		}
		queued += added
		if len(page) < fileCleanupBatch {
			break
		}
		last := page[len(page)-1]
		afterCreated, afterID = last.CreatedAt, last.ID
	}
	if queued > 0 {
		slog.WarnContext(ctx, "scans given up queued again", "count", queued)
	}
	return nil
}

// closeLapsedUploads looks once at every announcement that nobody can confirm any more, taken back or not, and
// notes whether its content lies in the object store: a space occupies it as long as it may (StorageOf). What
// nothing has arrived for stops counting. An object that is there goes like that of every other file, 30 days
// after the file was taken back.
func (s *Service) closeLapsedUploads(ctx context.Context) error {
	before := s.now().Add(-uploadGrace)
	// A request per file, some of which may hang: the removal of deleted files, which comes next, needs time as well.
	until := time.Now().Add(fileCleanupLimit / 4)
	var afterCreated time.Time
	var afterID uuid.UUID
	var failed []error
	for range maxFileCleanupRounds {
		var page []dbgen.LapsedUploadsRow
		err := s.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
			var err error
			page, err = queries.LapsedUploads(ctx, dbgen.LapsedUploadsParams{
				CreatedBefore: before, AfterCreated: afterCreated, AfterID: afterID, MaxRows: fileCleanupBatch,
			})
			return err
		})
		if err != nil {
			return errors.Join(append(failed, fmt.Errorf("list lapsed uploads: %w", err))...)
		}
		stop, err := s.closeUploads(ctx, page, until)
		if err != nil {
			failed = append(failed, err)
		}
		if stop || len(page) < fileCleanupBatch {
			break
		}
		last := page[len(page)-1]
		afterCreated, afterID = last.CreatedAt, last.ID
	}
	return errors.Join(failed...)
}

// closeUploads does it for a page of them. A file whose request fails counts until the next run, and the others do
// not wait for it: the store may refuse or hold up a key while an upload to it is under way. stop says that the time is
// up. The order is random, so that a run whose time does not reach all of them does not end at the same ones as the last.
func (s *Service) closeUploads(ctx context.Context, page []dbgen.LapsedUploadsRow, until time.Time) (stop bool, err error) {
	type findings struct{ arrived, missing []uuid.UUID }
	found := map[uuid.UUID]*findings{}
	var failed []error
	left, closed := 0, 0
	var last error
	for _, at := range rand.Perm(len(page)) {
		file := page[at]
		if ctx.Err() != nil || time.Now().After(until) {
			stop = true
			break
		}
		arrived, err := s.closeUpload(ctx, file.ObjectKey)
		if err != nil {
			left, last = left+1, err
			continue
		}
		if found[file.SpaceID] == nil {
			found[file.SpaceID] = &findings{}
		}
		if of := found[file.SpaceID]; arrived {
			of.arrived = append(of.arrived, file.ID)
		} else {
			of.missing = append(of.missing, file.ID)
			closed++
		}
	}
	if left > 0 {
		failed = append(failed, fmt.Errorf("%d lapsed uploads not closed, the last: %w", left, last))
	}
	// What was found counts even if the store has gone since.
	for spaceID, of := range found {
		err := s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
			if err := scope.Queries.NoteArrival(ctx, dbgen.NoteArrivalParams{SpaceID: spaceID, Ids: of.arrived, Arrived: true}); err != nil {
				return err
			}
			return scope.Queries.NoteArrival(ctx, dbgen.NoteArrivalParams{SpaceID: spaceID, Ids: of.missing, Arrived: false})
		})
		if err != nil && !errors.Is(err, tenant.ErrSpaceGone) {
			failed = append(failed, fmt.Errorf("note lapsed uploads of space %s: %w", spaceID, err))
		}
	}
	if closed > 0 {
		slog.InfoContext(ctx, "uploads that never arrived closed", "count", closed)
	}
	return stop, errors.Join(failed...)
}

// closeUpload reports whether the content of an announcement lies under the key. Where nothing does, it puts an
// empty object there, and nothing arrives any more: the signed address takes an upload only as long as the key is
// free (storage.UploadURL), and the store decides that once all of it is there, so one that is still under way is
// refused as well. Otherwise the object of a slow upload would lie there uncounted.
func (s *Service) closeUpload(ctx context.Context, key string) (arrived bool, err error) {
	ctx, cancel := context.WithTimeout(ctx, closeUploadTimeout)
	defer cancel()
	err = s.store.Create(ctx, key, storage.UploadContentType, nil)
	if err == nil {
		return false, nil
	}
	if !errors.Is(err, storage.ErrExists) {
		return false, err
	}
	size, err := s.store.Size(ctx, key)
	if err != nil {
		return false, err
	}
	// No file is empty: an empty object is the one of an earlier run that ended before it noted it.
	return size > 0, nil
}

// removeDeletedFiles removes the objects of a batch of files of a space that were deleted before the given
// moment, and then their rows; more says that there may be another batch. A run that stops in between leaves rows
// whose objects are gone; the next run removes those objects again, which is no error, and then the rows.
func (s *Service) removeDeletedFiles(ctx context.Context, spaceID uuid.UUID, deletedBefore time.Time) (more bool, err error) {
	var files []dbgen.ListFilesToRemoveRow
	err = s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		var err error
		files, err = scope.Queries.ListFilesToRemove(ctx, dbgen.ListFilesToRemoveParams{SpaceID: spaceID, DeletedBefore: &deletedBefore, MaxRows: fileCleanupBatch})
		return err
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return false, nil
	}
	if err != nil || len(files) == 0 {
		return false, err
	}
	ids := make([]uuid.UUID, 0, len(files))
	for _, file := range files {
		if err := s.store.Delete(ctx, file.ObjectKey); err != nil {
			return false, err
		}
		for _, key := range previewsOf(file) {
			if err := s.store.Delete(ctx, key); err != nil {
				return false, err
			}
		}
		ids = append(ids, file.ID)
	}
	err = s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		if err := db.AllowLonger(ctx, scope.Tx, fileCleanupLimit); err != nil {
			return err
		}
		_, err := scope.Queries.RemoveFiles(ctx, dbgen.RemoveFilesParams{SpaceID: spaceID, Ids: ids})
		return err
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	slog.InfoContext(ctx, "deleted files removed for good", "spaceId", spaceID, "count", len(ids))
	return len(files) == fileCleanupBatch, nil
}

// previewsOf names the previews a file to remove may have. The one in its row, or, of an image without
// one, both a run of the preview job may have stored: A run that failed after storing its preview leaves
// it unnoted, and once the file is deleted, the next run finds nothing to do.
func previewsOf(file dbgen.ListFilesToRemoveRow) []string {
	if file.ThumbnailKey != nil {
		return []string{*file.ThumbnailKey}
	}
	if imaging.Inline(file.MediaType) {
		return []string{file.ObjectKey + previewSuffixJPEG, file.ObjectKey + previewSuffixPNG}
	}
	return nil
}

// SpaceFilesPurgeArgs removes every object of a space that no longer exists. The job that removes the
// space for good inserts it, to run once the objects have stayed as long as those of a deleted file.
type SpaceFilesPurgeArgs struct {
	SpaceID uuid.UUID `json:"spaceId"`
}

func (SpaceFilesPurgeArgs) Kind() string { return "space_files_purge" }

func (SpaceFilesPurgeArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: queue.Maintenance}
}

type SpaceFilesPurgeWorker struct {
	river.WorkerDefaults[SpaceFilesPurgeArgs]
	store Store
}

func NewSpaceFilesPurgeWorker(store Store) *SpaceFilesPurgeWorker {
	return &SpaceFilesPurgeWorker{store: store}
}

func (w *SpaceFilesPurgeWorker) Timeout(*river.Job[SpaceFilesPurgeArgs]) time.Duration {
	return spacePurgeTimeout
}

func (w *SpaceFilesPurgeWorker) Work(ctx context.Context, job *river.Job[SpaceFilesPurgeArgs]) error {
	// An archive of an import is deleted long before, whatever became of the space; this is for one that was left behind.
	removed, err := w.removeAll(ctx, objectPrefix(job.Args.SpaceID))
	if err != nil {
		return err
	}
	archives, err := w.removeAll(ctx, ImportArchives(job.Args.SpaceID))
	if err != nil {
		return err
	}
	if removed += archives; removed > 0 {
		slog.InfoContext(ctx, "objects of removed space deleted", "spaceId", job.Args.SpaceID, "count", removed)
	}
	return nil
}

// removeAll deletes every object under a prefix and returns how many there were.
func (w *SpaceFilesPurgeWorker) removeAll(ctx context.Context, prefix string) (int, error) {
	removed := 0
	for {
		keys, more, err := w.store.List(ctx, prefix)
		if err != nil {
			return removed, err
		}
		for _, key := range keys {
			// The listing is the object store's word for what lies under the prefix; anything else stays.
			if !bytes.HasPrefix([]byte(key), []byte(prefix)) {
				continue
			}
			if err := w.store.Delete(ctx, key); err != nil {
				return removed, err
			}
			removed++
		}
		if !more || len(keys) == 0 {
			return removed, nil
		}
	}
}
