package chat

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/imaging"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

const (
	// QueueImages is the queue of the jobs that decode images. Each of them holds a whole image in memory,
	// so a pod works only a few at a time (worker.NewClient).
	QueueImages = "images"

	// A preview is made of images up to this size that decode into at most this many bytes; a larger one
	// stays a file to download. What a pixel takes depends on its depth: four bytes for 8 bits in four
	// channels, eight for 16 bits, more for a JPEG in several passes (imaging.MakePreview). With the file
	// itself and the scaling, one job stays well below 200 MB, and a pod runs two (worker.NewClient).
	maxPreviewSource  = 25 << 20
	maxPreviewDecoded = 100_000_000
	previewWidth      = 720
	previewHeight     = 540
	fileScanTimeout   = 5 * time.Minute
	thumbnailTimeout  = 2 * time.Minute
	fileCleanupLimit  = 10 * time.Minute
	spacePurgeTimeout = 30 * time.Minute

	// FileCleanupInterval is how often worker looks for files to take back or to remove.
	FileCleanupInterval = time.Hour
	// unsentFileRetention is how long a file may wait for the message it is meant for.
	unsentFileRetention = 24 * time.Hour
	// DeletedFileRetention is how long the object of a deleted file stays: a database set back to any
	// moment of that time still finds every file it points to (docs/spezifikation.md 7.4).
	DeletedFileRetention = 30 * 24 * time.Hour
	fileCleanupBatch     = 500
	fileCleanupSpaces    = 100
	maxFileCleanupRounds = 20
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
		emitMessage(scope, openapi.MessageUpdated, shown, nil)
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}

// FileScanArgs checks an uploaded file and releases or blocks it. api inserts the job in the transaction
// that confirms the upload. Until the scanner is connected (M5) the job releases every file: status, lock
// and job are in place, so that nothing about data or clients changes then (docs/spezifikation.md 5.10).
type FileScanArgs struct {
	SpaceID uuid.UUID `json:"spaceId"`
	FileID  uuid.UUID `json:"fileId"`
}

func (FileScanArgs) Kind() string { return "file_scan" }

type FileScanWorker struct {
	river.WorkerDefaults[FileScanArgs]
	service *Service
}

func NewFileScanWorker(service *Service) *FileScanWorker {
	return &FileScanWorker{service: service}
}

func (w *FileScanWorker) Timeout(*river.Job[FileScanArgs]) time.Duration {
	return fileScanTimeout
}

func (w *FileScanWorker) Work(ctx context.Context, job *river.Job[FileScanArgs]) error {
	args := job.Args
	err := w.service.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		file, err := scope.Queries.ReleaseFile(ctx, dbgen.ReleaseFileParams{SpaceID: args.SpaceID, ID: args.FileID})
		if isNoRows(err) {
			// Released by an earlier run, or deleted in the meantime.
			return nil
		}
		if err != nil {
			return fmt.Errorf("release file: %w", err)
		}
		// Only now is the image read: decoders are an attack surface, too.
		if imaging.Inline(file.MediaType) && file.Size <= maxPreviewSource {
			_, err := w.service.jobs.InsertTx(ctx, scope.Tx, FileThumbnailArgs(args), &river.InsertOpts{Queue: QueueImages})
			if err != nil {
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
	return w.service.fileChanged(ctx, args.SpaceID, args.FileID)
}

// FileThumbnailArgs makes the preview of a released image. The scan inserts the job when it releases one.
type FileThumbnailArgs struct {
	SpaceID uuid.UUID `json:"spaceId"`
	FileID  uuid.UUID `json:"fileId"`
}

func (FileThumbnailArgs) Kind() string { return "file_thumbnail" }

type FileThumbnailWorker struct {
	river.WorkerDefaults[FileThumbnailArgs]
	service *Service
}

func NewFileThumbnailWorker(service *Service) *FileThumbnailWorker {
	return &FileThumbnailWorker{service: service}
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
	if file.Status != fileReleased || file.ThumbnailKey != nil {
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
	if errors.Is(err, imaging.ErrNotAnImage) || errors.Is(err, imaging.ErrTooLarge) {
		// The file stays what it is without a preview: something to download. Trying again would read the same.
		slog.InfoContext(ctx, "no preview for image", "spaceId", args.SpaceID, "fileId", args.FileID, "reason", err.Error())
		return nil
	}
	if err != nil {
		return fmt.Errorf("make preview: %w", err)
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
		width, height := int32(preview.Width), int32(preview.Height)
		previewWidth, previewHeight := int32(preview.PreviewWidth), int32(preview.PreviewHeight)
		noted, err := scope.Queries.SetFileImage(ctx, dbgen.SetFileImageParams{
			SpaceID: args.SpaceID, ID: args.FileID, Width: &width, Height: &height,
			ThumbnailKey: &key, ThumbnailWidth: &previewWidth, ThumbnailHeight: &previewHeight,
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

// FileCleanupArgs takes back files nobody sent and removes for good what was deleted long enough ago:
// first the objects, then the rows that point to them. The job is periodic and carries nothing.
type FileCleanupArgs struct{}

func (FileCleanupArgs) Kind() string { return "file_cleanup" }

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
	unsentBefore := s.now().Add(-unsentFileRetention)
	abandoned := 0
	for range maxFileCleanupRounds {
		var marked int32
		// The question runs across spaces, so the schema answers it through a function of its own.
		err := s.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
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

	deletedBefore := s.now().Add(-DeletedFileRetention)
	var due []uuid.UUID
	err := s.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		var err error
		due, err = queries.SpacesWithFilesToRemove(ctx, dbgen.SpacesWithFilesToRemoveParams{DeletedBefore: deletedBefore, MaxRows: fileCleanupSpaces})
		return err
	})
	if err != nil {
		return fmt.Errorf("list spaces with files to remove: %w", err)
	}
	var failed []error
	for _, spaceID := range due {
		if err := s.removeDeletedFiles(ctx, spaceID, deletedBefore); err != nil {
			failed = append(failed, fmt.Errorf("remove files of space %s: %w", spaceID, err))
		}
		if ctx.Err() != nil {
			break
		}
	}
	// What failed is tried again with the next run; it did not hold up the others.
	return errors.Join(failed...)
}

// removeDeletedFiles removes the objects of the files of a space that were deleted before the given
// moment, and then their rows. A run that stops in between leaves rows whose objects are gone; the next
// run removes those objects again, which is no error, and then the rows.
func (s *Service) removeDeletedFiles(ctx context.Context, spaceID uuid.UUID, deletedBefore time.Time) error {
	var files []dbgen.ListFilesToRemoveRow
	err := s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		var err error
		files, err = scope.Queries.ListFilesToRemove(ctx, dbgen.ListFilesToRemoveParams{SpaceID: spaceID, DeletedBefore: &deletedBefore, MaxRows: fileCleanupBatch})
		return err
	})
	if errors.Is(err, tenant.ErrSpaceGone) || len(files) == 0 {
		return nil
	}
	if err != nil {
		return err
	}
	ids := make([]uuid.UUID, 0, len(files))
	for _, file := range files {
		if err := s.store.Delete(ctx, file.ObjectKey); err != nil {
			return err
		}
		for _, key := range previewsOf(file) {
			if err := s.store.Delete(ctx, key); err != nil {
				return err
			}
		}
		ids = append(ids, file.ID)
	}
	err = s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		_, err := scope.Queries.RemoveFiles(ctx, dbgen.RemoveFilesParams{SpaceID: spaceID, Ids: ids})
		return err
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err == nil {
		slog.InfoContext(ctx, "deleted files removed for good", "spaceId", spaceID, "count", len(ids))
	}
	return err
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
	prefix := objectPrefix(job.Args.SpaceID)
	removed := 0
	for {
		keys, more, err := w.store.List(ctx, prefix)
		if err != nil {
			return err
		}
		for _, key := range keys {
			// The listing is the object store's word for what lies under the prefix; anything else stays.
			if !bytes.HasPrefix([]byte(key), []byte(prefix)) {
				continue
			}
			if err := w.store.Delete(ctx, key); err != nil {
				return err
			}
			removed++
		}
		if !more || len(keys) == 0 {
			break
		}
	}
	if removed > 0 {
		slog.InfoContext(ctx, "objects of removed space deleted", "spaceId", job.Args.SpaceID, "count", removed)
	}
	return nil
}
