package chat

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"math"
	"mime"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/imaging"
	"github.com/u-nik/nacho-chat/apps/server/internal/playable"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Limits of files. Clients read them from x-limits of openapi/openapi.yaml; a test keeps both in step.
const (
	MaxFileSize              = 100 << 20
	MaxFileNameLength        = 255
	MaxAttachmentsPerMessage = 10
	// MaxUploadsPerMemberAndHour bounds how many files a member announces in a space within an hour,
	// whatever becomes of them.
	MaxUploadsPerMemberAndHour = 200
	// MaxMediaDurationMs and MaxMediaSide bound what a client may say about an audio or video file it uploads.
	MaxMediaDurationMs = 24 * 60 * 60 * 1000
	MaxMediaSide       = 16384
)

// uploadWindow is the hour of MaxUploadsPerMemberAndHour, counted back from now.
const uploadWindow = time.Hour

// occupiedPerQuota is how many times its quota a space may occupy in the object store, deleted files included, whose
// objects stay for DeletedFileRetention. Without this bound, uploading and deleting in turn would fill the store
// without ever reaching the quota.
const occupiedPerQuota = 2

const (
	// sniffLength is how much of a file the server reads first to tell what it is. The headers of a recording fit into
	// it; of other audio and video it may read more (playable.Recognize).
	sniffLength = 4 << 10
	// uploadGrace is how long a file that was announced but not confirmed counts against the quota of its
	// space: the signed address works for a quarter of an hour, and the upload itself takes its time.
	uploadGrace = time.Hour
	// redirectLifetime is how long a browser may keep the redirect to the object store. It is shorter than
	// the address behind it stays valid.
	redirectLifetime = 5 * time.Minute

	fileUploading = "uploading"
	fileScanning  = "scanning"
	fileReleased  = "released"
	fileBlocked   = "blocked"
)

// UnscannedThumbnails lets images that nobody scanned get a thumbnail as well: the choice of whoever runs the
// installation (docs/specification.md 3.11). Only worker makes thumbnails, so only worker is told.
func (s *Service) UnscannedThumbnails() {
	s.unscannedThumbnails = true
}

// previewable reports whether a released file is an image that gets a thumbnail: decoders are an attack surface, too, and
// one the scanner could not look into gets none unless the installation says so (UnscannedThumbnails).
func (s *Service) previewable(file dbgen.File) bool {
	return (!file.Unscanned || s.unscannedThumbnails) && imaging.Inline(file.MediaType) && file.Size <= maxPreviewSource
}

// Downloadable reports whether a file of this status has content to fetch: only once it is released, after
// the scan (docs/specification.md 5.10). The space export follows the same rule.
func Downloadable(status string) bool {
	return status == fileReleased
}

// Store is what the service needs of the object store (storage.Store).
type Store interface {
	UploadURL(key string, size int64) storage.Upload
	DownloadURL(key string, as storage.Download) string
	Size(ctx context.Context, key string) (int64, error)
	Head(ctx context.Context, key string, n int) ([]byte, error)
	Range(ctx context.Context, key string, offset int64, n int) ([]byte, error)
	Open(ctx context.Context, key string) (io.ReadCloser, error)
	Put(ctx context.Context, key, contentType string, data []byte) error
	// Create is Put for a key nothing lies under yet (storage.ErrExists).
	Create(ctx context.Context, key, contentType string, data []byte) error
	// Copy is for the files of a shared channel, which each Space keeps under its own prefix (5.14).
	Copy(ctx context.Context, from, to string) error
	Delete(ctx context.Context, key string) error
	List(ctx context.Context, prefix string) (keys []string, more bool, err error)
}

// objectPrefix is under what the objects of a space lie.
func objectPrefix(spaceID uuid.UUID) string {
	return "spaces/" + spaceID.String() + "/"
}

// newObjectKey returns a place for a new object: under the prefix of its space, with a name nobody can guess.
func newObjectKey(spaceID uuid.UUID) (string, error) {
	name := make([]byte, 16)
	if _, err := rand.Read(name); err != nil {
		return "", fmt.Errorf("draw object name: %w", err)
	}
	return objectPrefix(spaceID) + hex.EncodeToString(name), nil
}

const (
	previewSuffixJPEG = "-preview.jpg"
	previewSuffixPNG  = "-preview.png"
)

// previewKey is where the preview of a file lies: next to it, so that making it twice stores it once. The
// ending says which of the two formats a preview can have it is.
func previewKey(file dbgen.File, contentType string) string {
	if contentType == imaging.TypePNG {
		return file.ObjectKey + previewSuffixPNG
	}
	return file.ObjectKey + previewSuffixJPEG
}

// previewType is the format of the preview under key.
func previewType(key string) string {
	if strings.HasSuffix(key, previewSuffixPNG) {
		return imaging.TypePNG
	}
	return imaging.TypeJPEG
}

func fileView(spaceID uuid.UUID, file dbgen.File) openapi.File {
	view := openapi.File{
		Id:        file.ID,
		Name:      file.Name,
		Size:      file.Size,
		MediaType: file.MediaType,
		Status:    openapi.FileStatus(file.Status),
		Unscanned: file.Unscanned,
		CreatedAt: file.CreatedAt,
	}
	if !Downloadable(file.Status) {
		return view
	}
	content := urls.FileContent(spaceID.String(), file.ID.String(), false)
	view.Url = &content
	if file.Width != nil && file.Height != nil {
		view.Image = &openapi.ImageSize{Width: int(*file.Width), Height: int(*file.Height)}
	}
	if file.ThumbnailKey != nil && file.ThumbnailWidth != nil && file.ThumbnailHeight != nil {
		view.Thumbnail = &openapi.FileThumbnail{
			Url:    urls.FileContent(spaceID.String(), file.ID.String(), true),
			Width:  int(*file.ThumbnailWidth),
			Height: int(*file.ThumbnailHeight),
		}
	}
	view.Media = mediaView(file)
	return view
}

// mediaView describes a file that is played in place, nil for any other. What it is, the server has recognized; the
// numbers are what the client that uploaded it said.
func mediaView(file dbgen.File) *openapi.FileMedia {
	if !playable.Inline(file.MediaType) {
		return nil
	}
	view := openapi.FileMedia{Kind: openapi.MediaVideo, DurationMs: file.DurationMs}
	if playable.IsAudio(file.MediaType) {
		view.Kind = openapi.MediaAudio
		return &view
	}
	if file.VideoWidth != nil && file.VideoHeight != nil {
		width, height := int(*file.VideoWidth), int(*file.VideoHeight)
		view.Width, view.Height = &width, &height
	}
	return &view
}

// attachmentsOf returns the files of the given messages, each list in the order the files were attached.
func attachmentsOf(ctx context.Context, scope *tenant.Scope, messageIDs []uuid.UUID) (map[uuid.UUID][]openapi.File, error) {
	rows, err := scope.Queries.ListAttachments(ctx, dbgen.ListAttachmentsParams{SpaceID: scope.Space.ID, MessageIds: messageIDs})
	if err != nil {
		return nil, fmt.Errorf("load attachments: %w", err)
	}
	found := map[uuid.UUID][]openapi.File{}
	for _, row := range rows {
		found[*row.MessageID] = append(found[*row.MessageID], fileView(scope.Space.ID, row))
	}
	return found, nil
}

// checkAttachments looks at the list of files a message wants to carry before anything is stored.
func checkAttachments(ids []uuid.UUID) error {
	if len(ids) > MaxAttachmentsPerMessage {
		return invalidField("attachments", apierror.FieldInvalid)
	}
	seen := make(map[uuid.UUID]bool, len(ids))
	for _, id := range ids {
		if seen[id] {
			return invalidField("attachments", apierror.FieldInvalid)
		}
		seen[id] = true
	}
	return nil
}

// attach hangs files on a message that was just stored. Only files count that the acting member uploaded
// for this conversation, confirmed, and has not sent yet, and none the scan blocked; one that does not
// takes the message back. scheduled is the scheduled message the files wait with, nil for a message sent
// now: each takes only its own.
func attach(ctx context.Context, scope *tenant.Scope, message dbgen.Message, ids []uuid.UUID, scheduled *uuid.UUID) error {
	if len(ids) == 0 {
		return nil
	}
	attached, err := scope.Queries.AttachFiles(ctx, dbgen.AttachFilesParams{
		SpaceID:            message.SpaceID,
		MessageID:          &message.ID,
		FileIds:            ids,
		ConversationID:     &message.ConversationID,
		UploaderID:         scope.Member.ID,
		ScheduledMessageID: scheduled,
	})
	if err != nil {
		return fmt.Errorf("attach files: %w", err)
	}
	if len(attached) != len(ids) {
		return invalidField("attachments", apierror.FieldInvalid)
	}
	return nil
}

// StorageOf returns what the files of the space take up, and what they may (docs/specification.md 3.11). A file that is
// in use counts against the quota; every file whose object may still lie in the object store counts against the limit,
// deleted ones included, with its thumbnail. The copies of files of a shared channel count like all others, but
// nothing holds them to either (3.27).
func StorageOf(ctx context.Context, scope *tenant.Scope, now time.Time) (openapi.SpaceStorage, error) {
	sums, err := scope.Queries.SumFileSizes(ctx, dbgen.SumFileSizesParams{
		SpaceID: scope.Space.ID, UploadingSince: now.Add(-uploadGrace), UnsentSeconds: unsentFileRetention.Seconds(),
	})
	if err != nil {
		return openapi.SpaceStorage{}, fmt.Errorf("sum up files: %w", err)
	}
	quota := scope.Space.FileQuota
	taken := openapi.SpaceStorage{
		Used: sums.Used, Quota: quota, Kept: sums.Kept, Occupied: sums.Occupied,
		// A quota set as high as it goes means no quota: twice as much would no longer fit into the number.
		Limit: min(quota, math.MaxInt64/occupiedPerQuota) * occupiedPerQuota,
	}
	if sums.Kept > 0 {
		first, last := sums.FirstWithdrawnAt.Add(DeletedFileRetention), sums.LastWithdrawnAt.Add(DeletedFileRetention)
		taken.FirstRemovalAt, taken.LastRemovalAt = &first, &last
	}
	return taken, nil
}

// reserveThumbnail notes what the thumbnail of a file is about to take up, and reports whether the space may still
// occupy that much. Without the check, images of a few bytes with large thumbnails would get past the bound that
// CreateFile holds their uploads to.
func (s *Service) reserveThumbnail(ctx context.Context, file dbgen.File, size int64) (fits bool, err error) {
	err = s.tenants.InSpaceAsSystem(ctx, file.SpaceID, func(scope *tenant.Scope) error {
		fits = false
		if err := scope.Queries.LockFileQuota(ctx, file.SpaceID.String()); err != nil {
			return fmt.Errorf("line up for the quota: %w", err)
		}
		taken, err := StorageOf(ctx, scope, s.now())
		if err != nil {
			return err
		}
		// An earlier run of the job may have noted it already.
		var noted int64
		if file.ThumbnailSize != nil {
			noted = *file.ThumbnailSize
		}
		if taken.Occupied-noted+size > taken.Limit {
			return nil
		}
		fits = true
		return scope.Queries.ReserveThumbnail(ctx, dbgen.ReserveThumbnailParams{SpaceID: file.SpaceID, ID: file.ID, ThumbnailSize: size})
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return false, nil
	}
	return fits, err
}

// mediaHints is what a client said about an audio or video file, nil where it said nothing.
type mediaHints struct {
	durationMs    *int64
	width, height *int32
}

// mediaHint checks the bounds of what a client says about an audio or video file. Whether it is true, nobody checks:
// it is for the layout only.
func mediaHint(said *openapi.FileMediaHint) (mediaHints, []apierror.FieldError) {
	if said == nil {
		return mediaHints{}, nil
	}
	var fields []apierror.FieldError
	hint := mediaHints{durationMs: said.DurationMs}
	if said.DurationMs != nil && (*said.DurationMs < 1 || *said.DurationMs > MaxMediaDurationMs) {
		fields = append(fields, apierror.FieldError{Field: "media.durationMs", Code: apierror.FieldInvalid})
	}
	side := func(field string, value, other *int) *int32 {
		switch {
		case value == nil && other == nil:
			return nil
		case value == nil:
			fields = append(fields, apierror.FieldError{Field: field, Code: apierror.FieldRequired})
			return nil
		case *value < 1 || *value > MaxMediaSide:
			fields = append(fields, apierror.FieldError{Field: field, Code: apierror.FieldInvalid})
			return nil
		}
		pixels := int32(*value) //nolint:gosec // At most MaxMediaSide.
		return &pixels
	}
	hint.width = side("media.width", said.Width, said.Height)
	hint.height = side("media.height", said.Height, said.Width)
	return hint, fields
}

// CreateFile announces a file for a conversation and returns where its content goes: a signed address in
// the object store that takes exactly this object. The file counts against the quota of the space, and
// against what the space may occupy, from now on.
func (s *Service) CreateFile(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID, body openapi.FileCreate) (openapi.FileUpload, error) {
	var fields []apierror.FieldError
	// The name comes from the disk of whoever uploads: what may not be shown in a name is left out rather
	// than refused, a turn of the direction of the text included.
	name := validate.Shown(storage.SafeName(body.Name))
	switch length := utf8.RuneCountInString(name); {
	case !utf8.ValidString(body.Name):
		fields = append(fields, apierror.FieldError{Field: "name", Code: apierror.FieldInvalid})
	case length == 0:
		fields = append(fields, apierror.FieldError{Field: "name", Code: apierror.FieldRequired})
	case length > MaxFileNameLength:
		fields = append(fields, apierror.FieldError{Field: "name", Code: apierror.FieldTooLong})
	}
	if body.Size < 1 || body.Size > MaxFileSize {
		fields = append(fields, apierror.FieldError{Field: "size", Code: apierror.FieldInvalid})
	}
	hint, refused := mediaHint(body.Media)
	fields = append(fields, refused...)
	if len(fields) > 0 {
		return openapi.FileUpload{}, apierror.InvalidFields(fields)
	}
	id, err := uuid.NewV7()
	if err != nil {
		return openapi.FileUpload{}, err
	}
	key, err := newObjectKey(spaceID)
	if err != nil {
		return openapi.FileUpload{}, err
	}

	var result openapi.FileUpload
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		conversation, err := readable(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		if conversation.ArchivedAt != nil {
			return apierror.ConversationArchived()
		}
		// Whether the file goes into a thread, the upload does not know yet; sending decides that.
		if err := checkPosting(ctx, scope, conversation, true); err != nil {
			return err
		}
		// One announcement after the other: two at once would each see room for themselves.
		if err := scope.Queries.LockFileQuota(ctx, spaceID.String()); err != nil {
			return fmt.Errorf("line up for the quota: %w", err)
		}
		now := s.now()
		taken, err := StorageOf(ctx, scope, now)
		if err != nil {
			return err
		}
		if taken.Used+body.Size > taken.Quota {
			return apierror.LimitReached("the files of the space have reached its quota")
		}
		if taken.Occupied+body.Size > taken.Limit {
			return apierror.StorageOccupied()
		}
		// With as many announcements within the hour as allowed, the next is possible once the oldest of them
		// is an hour old: waiting helps, so the answer says how long.
		oldest, err := scope.Queries.NthNewestUploadSince(ctx, dbgen.NthNewestUploadSinceParams{
			SpaceID: spaceID, UploaderID: scope.Member.ID, Since: now.Add(-uploadWindow), Skip: MaxUploadsPerMemberAndHour - 1,
		})
		switch {
		case err == nil:
			return apierror.RateLimited(oldest.Add(uploadWindow).Sub(now))
		case !errors.Is(err, pgx.ErrNoRows):
			return fmt.Errorf("count uploads: %w", err)
		}
		file, err := scope.Queries.CreateFile(ctx, dbgen.CreateFileParams{
			SpaceID: spaceID, ID: id, ConversationID: &conversationID, UploaderID: scope.Member.ID,
			Name: name, Size: body.Size, ObjectKey: key,
			DurationMs: hint.durationMs, VideoWidth: hint.width, VideoHeight: hint.height,
		})
		if err != nil {
			return fmt.Errorf("store file: %w", err)
		}
		upload := s.store.UploadURL(key, body.Size)
		result = openapi.FileUpload{
			File:   fileView(spaceID, file),
			Upload: openapi.UploadTarget{Url: upload.URL, Headers: upload.Headers, ExpiresAt: upload.ExpiresAt},
		}
		return nil
	})
	return result, err
}

// visibleFile returns a file the acting member may see: one sent in a conversation they read, or one of
// their own that is not sent yet. Everything else is as good as not there.
func visibleFile(ctx context.Context, scope *tenant.Scope, fileID uuid.UUID) (dbgen.File, error) {
	file, err := scope.Queries.GetFile(ctx, dbgen.GetFileParams{SpaceID: scope.Space.ID, ID: fileID})
	if isNoRows(err) {
		return file, apierror.NotFound()
	}
	if err != nil {
		return file, fmt.Errorf("load file: %w", err)
	}
	if file.MessageID == nil {
		if file.UploaderID != scope.Member.ID {
			return file, apierror.NotFound()
		}
		return file, nil
	}
	if file.ConversationID == nil {
		return file, apierror.NotFound()
	}
	if _, err := readable(ctx, scope, *file.ConversationID); err != nil {
		var refused *apierror.Error
		if errors.As(err, &refused) {
			// Whoever does not read the conversation learns nothing about its files, not even that they exist.
			return file, apierror.NotFound()
		}
		return file, err
	}
	if file.OriginalID != nil {
		// A forwarded file goes with the message it was copied from, at once and not only when the job comes by.
		gone, err := scope.Queries.ForwardGone(ctx, dbgen.ForwardGoneParams{SpaceID: scope.Space.ID, MessageID: *file.MessageID})
		if err != nil && !isNoRows(err) {
			return file, fmt.Errorf("look for the original of forwarded file: %w", err)
		}
		if gone {
			return file, apierror.NotFound()
		}
	}
	return file, nil
}

// ownUpload returns a file the acting member announced themselves.
func ownUpload(ctx context.Context, scope *tenant.Scope, fileID uuid.UUID) (dbgen.File, error) {
	file, err := scope.Queries.GetFile(ctx, dbgen.GetFileParams{SpaceID: scope.Space.ID, ID: fileID})
	if isNoRows(err) || (err == nil && file.UploaderID != scope.Member.ID) {
		return file, apierror.NotFound()
	}
	if err != nil {
		return file, fmt.Errorf("load file: %w", err)
	}
	return file, nil
}

// objectReader reads an object of the store from any place, one request at a time.
type objectReader struct {
	ctx   context.Context
	store Store
	key   string
}

func (r objectReader) ReadAt(into []byte, from int64) (int, error) {
	part, err := r.store.Range(r.ctx, r.key, from, len(into))
	if err != nil {
		return 0, err
	}
	if read := copy(into, part); read < len(into) {
		return read, io.EOF
	}
	return len(into), nil
}

// mediaTypeOf tells what something is from its first bytes.
func mediaTypeOf(head []byte) string {
	detected, _, err := mime.ParseMediaType(http.DetectContentType(head))
	if err != nil {
		return storage.UploadContentType
	}
	return detected
}

// uploadedType tells what a file is from its content. What the uploading browser claims counts for nothing.
func (s *Service) uploadedType(ctx context.Context, file dbgen.File) (string, error) {
	head, err := s.store.Head(ctx, file.ObjectKey, sniffLength)
	if err != nil {
		return "", err
	}
	recognized, err := playable.Recognize(head, objectReader{ctx: ctx, store: s.store, key: file.ObjectKey}, file.Size)
	if err != nil || recognized != "" {
		return recognized, err
	}
	detected := mediaTypeOf(head)
	if playable.Inline(detected) {
		// The first bytes alone say video/mp4 or video/webm of a file without a track and of any Matroska file as well:
		// what is played in place is only what was recognized above.
		return storage.UploadContentType, nil
	}
	return detected, nil
}

// CompleteFile confirms an upload: the content lies in the object store. The server checks that it is
// there and as large as announced, reads what it is, and hands the file to the scan. Confirming again
// changes nothing. An announcement older than uploadGrace no longer counts against the quota, so it can
// no longer be confirmed either: the file has run out, as if its content had never arrived.
func (s *Service) CompleteFile(ctx context.Context, who tenant.Principal, spaceID, fileID uuid.UUID) (openapi.File, error) {
	var file dbgen.File
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		var err error
		file, err = ownUpload(ctx, scope, fileID)
		return err
	})
	if err != nil {
		return openapi.File{}, err
	}
	if file.Status != fileUploading {
		return fileView(spaceID, file), nil
	}
	if !file.CreatedAt.After(s.now().Add(-uploadGrace)) {
		return openapi.File{}, apierror.UploadIncomplete()
	}
	// The object store is asked outside of any transaction: it may take its time.
	size, err := s.store.Size(ctx, file.ObjectKey)
	if errors.Is(err, storage.ErrNotFound) || (err == nil && size != file.Size) {
		return openapi.File{}, apierror.UploadIncomplete()
	}
	if err != nil {
		return openapi.File{}, err
	}
	mediaType, err := s.uploadedType(ctx, file)
	if err != nil {
		return openapi.File{}, err
	}
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		uploaded, err := scope.Queries.MarkFileUploaded(ctx, dbgen.MarkFileUploadedParams{
			SpaceID: spaceID, ID: fileID, MediaType: mediaType, UploadingSince: s.now().Add(-uploadGrace),
		})
		if isNoRows(err) {
			// Confirmed a second time at the same moment, taken back, or run out in between.
			file, err = ownUpload(ctx, scope, fileID)
			if err == nil && file.Status == fileUploading {
				return apierror.UploadIncomplete()
			}
			return err
		}
		if err != nil {
			return fmt.Errorf("mark file as uploaded: %w", err)
		}
		file = uploaded
		if _, err := s.jobs.InsertTx(ctx, scope.Tx, FileScanArgs{SpaceID: spaceID, FileID: fileID}, nil); err != nil {
			return fmt.Errorf("queue scan: %w", err)
		}
		return nil
	})
	if err != nil {
		return openapi.File{}, err
	}
	return fileView(spaceID, file), nil
}

// GetFile returns a file as the acting member sees it.
func (s *Service) GetFile(ctx context.Context, who tenant.Principal, spaceID, fileID uuid.UUID) (openapi.File, error) {
	var result openapi.File
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		file, err := visibleFile(ctx, scope, fileID)
		if err != nil {
			return err
		}
		result = fileView(spaceID, file)
		return nil
	})
	return result, err
}

// DeleteFile takes a file away. Before sending, whoever uploaded it withdraws it. Once sent, whoever may
// delete its message removes it from there, and the message keeps its text, its other files, its replies and
// its reactions (docs/specification.md 3.11).
func (s *Service) DeleteFile(ctx context.Context, who tenant.Principal, spaceID, fileID uuid.UUID) error {
	return s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		file, err := scope.Queries.GetFile(ctx, dbgen.GetFileParams{SpaceID: spaceID, ID: fileID})
		if isNoRows(err) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load file: %w", err)
		}
		// A file hangs on its message for good once it is sent: which of the two ways applies does not change
		// while the locks are taken.
		if file.MessageID != nil {
			return s.removeAttached(ctx, scope, file)
		}
		removed, err := scope.Queries.MarkFileDeleted(ctx, dbgen.MarkFileDeletedParams{SpaceID: spaceID, ID: fileID, UploaderID: scope.Member.ID})
		if err != nil {
			return fmt.Errorf("take back file: %w", err)
		}
		if removed == 0 {
			return apierror.NotFound()
		}
		return nil
	})
}

// removeAttached takes a sent file off its message, under the lock of the conversation and then of the
// message, like deleting the message. The message counts a new revision, its entry in the search index loses
// the name of the file, and the conversation hears of it. The object goes later, like that of every deleted
// file (DeletedFileRetention); the quota is free at once, what the space occupies only then (StorageOf).
func (s *Service) removeAttached(ctx context.Context, scope *tenant.Scope, file dbgen.File) error {
	spaceID, messageID := scope.Space.ID, *file.MessageID
	if file.ConversationID == nil {
		return apierror.NotFound()
	}
	conversationID := *file.ConversationID
	conversation, err := writable(ctx, scope, conversationID)
	if err != nil {
		var refused *apierror.Error
		if errors.As(err, &refused) {
			// Whoever does not read the conversation learns nothing about its files, not even that they exist.
			return apierror.NotFound()
		}
		return err
	}
	message, err := lockMessage(ctx, scope, conversationID, messageID)
	if err != nil {
		return err
	}
	if message.DeletedAt != nil {
		return apierror.NotFound()
	}
	if !scope.Member.CanDeleteMessage(message.AuthorID) {
		return apierror.Forbidden()
	}
	if conversation.ArchivedAt != nil {
		return apierror.ConversationArchived()
	}
	// What a message forwards stays as it was: it goes with the message or with the original (3.32).
	carried, err := forwardOf(ctx, scope, messageID)
	if err != nil {
		return err
	}
	if carried != nil {
		return apierror.Forbidden()
	}
	removed, err := scope.Queries.MarkAttachedFileDeleted(ctx, dbgen.MarkAttachedFileDeletedParams{
		SpaceID: spaceID, ID: file.ID, MessageID: &messageID,
	})
	if err != nil {
		return fmt.Errorf("remove file from message: %w", err)
	}
	if removed == 0 {
		// Removed by somebody else while this request waited for the lock.
		return apierror.NotFound()
	}
	if message.Body == "" {
		// Counted under the lock of the message, after the removal: two removals at once see each other.
		left, err := scope.Queries.CountAttachments(ctx, dbgen.CountAttachmentsParams{SpaceID: spaceID, MessageID: &messageID})
		if err != nil {
			return fmt.Errorf("count attachments: %w", err)
		}
		if left == 0 {
			return apierror.MessageWouldBeEmpty()
		}
	}
	touched, err := scope.Queries.TouchMessage(ctx, dbgen.TouchMessageParams{SpaceID: spaceID, ID: messageID})
	if err != nil {
		return fmt.Errorf("count revision: %w", err)
	}
	if err := s.index(ctx, scope, touched); err != nil {
		return err
	}
	if message.AuthorID != scope.Member.ID {
		err := audit.Record(ctx, scope.Queries, spaceID, audit.Event{
			Action:     audit.MessageFileRemoved,
			Actor:      scope.Member.ID,
			TargetType: audit.TargetMessage,
			Target:     messageID,
			Data: map[string]any{
				"conversation": conversationID.String(),
				"author":       message.AuthorID.String(),
				"file":         file.ID.String(),
				"name":         file.Name,
			},
		})
		if err != nil {
			return err
		}
	}
	shown, err := s.show(ctx, scope, touched)
	if err != nil {
		return err
	}
	return s.emitMessage(ctx, scope, openapi.MessageUpdated, shown, messageChange{occurred: tenant.MessageChanged})
}

// FileContent returns a signed address under which a browser loads a released file, or its preview, from
// the object store, and for how long the browser may keep the answer. This is the only place that hands
// out such an address (docs/specification.md 5.10): the check of who asks stands right before it. With download, the
// browser saves the file also where it could show or play it.
func (s *Service) FileContent(ctx context.Context, who tenant.Principal, spaceID, fileID uuid.UUID, variant openapi.FileVariant, download bool) (string, time.Duration, error) {
	if variant != "" && !slices.Contains([]openapi.FileVariant{openapi.Original, openapi.Thumbnail}, variant) {
		return "", 0, invalidField("variant", apierror.FieldInvalid)
	}
	var address string
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		file, err := visibleFile(ctx, scope, fileID)
		if err != nil {
			return err
		}
		if !Downloadable(file.Status) {
			return apierror.FileNotReleased()
		}
		if variant == openapi.Thumbnail {
			if file.ThumbnailKey == nil {
				return apierror.NotFound()
			}
			// The preview was made by this server: its type is known and harmless.
			as := storage.Download{Name: file.Name, ContentType: previewType(*file.ThumbnailKey), Inline: true}
			address = s.store.DownloadURL(*file.ThumbnailKey, as)
			return nil
		}
		as := storage.Download{Name: file.Name, ContentType: storage.UploadContentType}
		if !download && (imaging.Inline(file.MediaType) || playable.Inline(file.MediaType)) {
			as.ContentType, as.Inline = file.MediaType, true
		}
		address = s.store.DownloadURL(file.ObjectKey, as)
		return nil
	})
	return address, redirectLifetime, err
}
