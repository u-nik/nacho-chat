//go:build integration

package api_test

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/imaging/imagingtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
)

func filePath(space openapi.Space, file uuid.UUID, rest ...string) string {
	return spacePath(space, "/files/"+file.String()+strings.Join(rest, ""))
}

// announce is the first step of an upload: the server learns name and size and says where the content goes.
func (a *app) announce(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, name string, size int) openapi.FileUpload {
	t.Helper()
	got := a.call(t, who, http.MethodPost, conversationPath(space, conversation, "/files"), object{"name": name, "size": size})
	announced := into[openapi.FileUpload](t, got, http.StatusCreated)
	if location := got.header.Get("Location"); location != filePath(space, announced.File.Id) {
		t.Errorf("Location = %q, want the route of the file", location)
	}
	return announced
}

// put sends content to the object store the way a browser does, with the headers the server named.
func (a *app) put(t *testing.T, target openapi.UploadTarget, content []byte) int {
	t.Helper()
	request, err := http.NewRequestWithContext(t.Context(), http.MethodPut, target.Url, bytes.NewReader(content))
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range target.Headers {
		request.Header.Set(name, value)
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatalf("upload: %v", err)
	}
	_ = response.Body.Close()
	return response.StatusCode
}

// upload announces a file, puts its content in place and confirms.
func (a *app) upload(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, name string, content []byte) openapi.File {
	t.Helper()
	announced := a.announce(t, who, space, conversation, name, len(content))
	if status := a.put(t, announced.Upload, content); status != http.StatusOK {
		t.Fatalf("upload of %s: status %d", name, status)
	}
	return into[openapi.File](t, a.call(t, who, http.MethodPut, filePath(space, announced.File.Id, "/completion"), nil), http.StatusOK)
}

// sayWith sends a message that carries files.
func (a *app) sayWith(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, text string, files ...uuid.UUID) openapi.Message {
	t.Helper()
	sent := a.call(t, who, http.MethodPost, conversationPath(space, conversation, "/messages"),
		object{"clientId": uuid.NewString(), "body": text, "attachments": files})
	return into[openapi.Message](t, sent, http.StatusCreated)
}

func (a *app) file(t *testing.T, who *person, space openapi.Space, file uuid.UUID) openapi.File {
	t.Helper()
	return into[openapi.File](t, a.call(t, who, http.MethodGet, filePath(space, file), nil), http.StatusOK)
}

// download follows the redirect of the API to the object store and returns what lies there.
func (a *app) download(t *testing.T, who *person, address string) (*http.Response, []byte) {
	t.Helper()
	redirect := a.call(t, who, http.MethodGet, address, nil)
	if redirect.status != http.StatusSeeOther {
		t.Fatalf("content: status %d, body %q, want a redirect", redirect.status, redirect.body)
	}
	if got := redirect.header.Get("Cache-Control"); got != "private, max-age=300" {
		t.Errorf("Cache-Control of the redirect = %q", got)
	}
	request, err := http.NewRequestWithContext(t.Context(), http.MethodGet, redirect.header.Get("Location"), nil)
	if err != nil {
		t.Fatal(err)
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatalf("download: %v", err)
	}
	defer func() { _ = response.Body.Close() }()
	body, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != http.StatusOK {
		t.Fatalf("download from the object store: status %d", response.StatusCode)
	}
	return response, body
}

func pngOf(t *testing.T, width, height int) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	for y := range height {
		for x := range width {
			img.SetNRGBA(x, y, color.NRGBA{R: uint8(x), G: uint8(y), B: 120, A: 255})
		}
	}
	var out bytes.Buffer
	if err := png.Encode(&out, img); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

// The way of a file (docs/specification.md 5.10): announced, uploaded past the API, confirmed, sent while
// it is still being checked, released by the worker, and only then handed out.
func TestAFileIsLockedUntilItIsReleasedAndThenHandedOutAsADownload(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	channel := a.mainChannel(t, ada, acme)
	live := a.startRealtime(t)
	miasTab := live.open(t, mia)
	content := []byte("<html><script>alert(1)</script></html>")

	announced := a.announce(t, ada, acme, channel.Id, "Bericht für März.html", len(content))
	if announced.File.Status != openapi.Uploading || announced.File.Url != nil || announced.File.MediaType != storage.UploadContentType {
		t.Errorf("announced file = %+v, want one that waits for its content", announced.File)
	}
	if left := time.Until(announced.Upload.ExpiresAt); left < 10*time.Minute || left > 16*time.Minute {
		t.Errorf("the upload may start within %s, want a quarter of an hour", left)
	}
	if status := a.put(t, announced.Upload, content); status != http.StatusOK {
		t.Fatalf("upload: status %d", status)
	}
	confirmed := into[openapi.File](t, a.call(t, ada, http.MethodPut, filePath(acme, announced.File.Id, "/completion"), nil), http.StatusOK)
	if confirmed.Status != openapi.Scanning || confirmed.MediaType != "text/html" || confirmed.Url != nil {
		t.Errorf("confirmed file = %+v, want one that is being scanned and known as HTML", confirmed)
	}

	// The message goes out at once; the file stands there as being checked, for the sender as for everybody.
	sent := a.sayWith(t, ada, acme, channel.Id, "the report", confirmed.Id)
	if len(sent.Attachments) != 1 || sent.Attachments[0].Status != openapi.Scanning || sent.Attachments[0].Name != "Bericht für März.html" {
		t.Fatalf("attachments of the sent message = %+v", sent.Attachments)
	}
	heard := miasTab.hears(t, "message.created")[0]
	if len(heard.Message.Attachments) != 1 || heard.Message.Attachments[0].Status != openapi.Scanning {
		t.Errorf("the others hear %+v, want the file as being scanned", heard.Message.Attachments)
	}
	for _, who := range []*person{ada, mia} {
		if got := a.call(t, who, http.MethodGet, filePath(acme, confirmed.Id, "/content"), nil); !got.failed(t, http.StatusConflict, "file_not_released") {
			t.Errorf("content of an unreleased file for %s: status %d, body %q", who.name, got.status, got.body)
		}
	}

	a.startWorker(t)
	updated := miasTab.hears(t, "message.updated")[0]
	released := updated.Message.Attachments[0]
	if released.Status != openapi.Released || released.Url == nil || released.Unscanned {
		t.Fatalf("after the scan the others hear %+v, want the file released", released)
	}
	if updated.Message.Revision <= sent.Revision {
		t.Errorf("revision %d after the release, %d before: a client would keep the old state", updated.Message.Revision, sent.Revision)
	}
	if got := a.history(t, mia, acme, channel.Id, ""); got[len(got)-1].Attachments[0].Status != openapi.Released {
		t.Errorf("the history shows %+v", got[len(got)-1].Attachments)
	}

	// Whatever the file is, it comes as a download of plain bytes from the object store, under its name.
	response, body := a.download(t, mia, *released.Url)
	if !bytes.Equal(body, content) {
		t.Errorf("downloaded %d bytes, want the %d uploaded ones", len(body), len(content))
	}
	if got := response.Header.Get("Content-Type"); got != storage.UploadContentType {
		t.Errorf("Content-Type = %q: an uploaded page must never be shown as one", got)
	}
	if got := response.Header.Get("Content-Disposition"); !strings.HasPrefix(got, "attachment") {
		t.Errorf("Content-Disposition = %q, want a download", got)
	}
	if got := a.call(t, mia, http.MethodGet, filePath(acme, confirmed.Id, "/content?variant=thumbnail"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("preview of what is no image: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, mia, http.MethodGet, filePath(acme, confirmed.Id, "/content?variant=poster"), nil); got.status != http.StatusBadRequest {
		t.Errorf("an unknown variant: status %d, body %q", got.status, got.body)
	}
}

func TestAnImageGetsAPreviewOnceItIsReleased(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	live := a.startRealtime(t)
	tab := live.open(t, ada)
	picture := pngOf(t, 1440, 360)

	file := a.upload(t, ada, acme, channel.Id, "chart.png", picture)
	if file.MediaType != "image/png" {
		t.Fatalf("media type = %q, want what the server read", file.MediaType)
	}
	// A file that claims to be an image and is none stays a file.
	fake := a.upload(t, ada, acme, channel.Id, "fake.png", []byte("just text, whatever the name says"))
	if fake.MediaType != "text/plain" {
		t.Errorf("media type of text named .png = %q", fake.MediaType)
	}
	a.sayWith(t, ada, acme, channel.Id, "", file.Id, fake.Id)
	tab.hears(t, "message.created")

	a.startWorker(t)
	var shown openapi.File
	eventually(t, "the preview", func() bool {
		shown = a.file(t, ada, acme, file.Id)
		return shown.Thumbnail != nil
	})
	if shown.Image == nil || shown.Image.Width != 1440 || shown.Image.Height != 360 {
		t.Errorf("image = %+v, want 1440x360", shown.Image)
	}
	if shown.Thumbnail.Width != 720 || shown.Thumbnail.Height != 180 {
		t.Errorf("preview = %+v, want 720x180", shown.Thumbnail)
	}
	// Three changes, three events: both files released, one preview made.
	var last event
	for range 3 {
		last = tab.hears(t, "message.updated")[0]
	}
	if got := last.Message.Attachments; got[0].Thumbnail == nil || got[1].Thumbnail != nil || got[1].Status != openapi.Released {
		t.Errorf("the conversation hears %+v, want the image with its preview and the text without", got)
	}

	response, body := a.download(t, ada, shown.Thumbnail.Url)
	preview, format, err := image.Decode(bytes.NewReader(body))
	if err != nil || format != "jpeg" || preview.Bounds().Dx() != 720 {
		t.Errorf("the preview is %s %v, %v; want a JPEG 720 wide", format, preview, err)
	}
	if got := response.Header.Get("Content-Type"); got != "image/jpeg" {
		t.Errorf("Content-Type of the preview = %q", got)
	}
	original, body := a.download(t, ada, *shown.Url)
	if !bytes.Equal(body, picture) {
		t.Error("the original is not what was uploaded")
	}
	if got := original.Header.Get("Content-Type"); got != "image/png" {
		t.Errorf("Content-Type of the image = %q", got)
	}
	if got := original.Header.Get("Content-Disposition"); !strings.HasPrefix(got, "inline") {
		t.Errorf("Content-Disposition of the image = %q, want it shown in place", got)
	}
}

// A WebP whose header does not bound what decoding takes, here one stored losslessly, gets its preview
// from a process of its own (docs/specification.md 3.11).
func TestALosslessWebPGetsAPreviewFromAProcessOfItsOwn(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	picture := image.NewNRGBA(image.Rect(0, 0, 1440, 360))
	for y := range 360 {
		for x := range 1440 {
			picture.SetNRGBA(x, y, color.NRGBA{R: uint8(x), G: uint8(y), B: 120, A: 255})
		}
	}
	file := a.upload(t, ada, acme, channel.Id, "chart.webp", imagingtest.Lossless(picture))
	if file.MediaType != "image/webp" {
		t.Fatalf("media type = %q, want image/webp", file.MediaType)
	}
	a.sayWith(t, ada, acme, channel.Id, "", file.Id)

	a.startWorker(t)
	var shown openapi.File
	eventually(t, "the preview", func() bool {
		shown = a.file(t, ada, acme, file.Id)
		return shown.Thumbnail != nil
	})
	if shown.Image == nil || shown.Image.Width != 1440 || shown.Image.Height != 360 {
		t.Errorf("image = %+v, want 1440x360", shown.Image)
	}
	if shown.Thumbnail.Width != 720 || shown.Thumbnail.Height != 180 {
		t.Errorf("preview = %+v, want 720x180", shown.Thumbnail)
	}
	response, body := a.download(t, ada, shown.Thumbnail.Url)
	preview, format, err := image.Decode(bytes.NewReader(body))
	if err != nil || format != "jpeg" || preview.Bounds().Dx() != 720 {
		t.Errorf("the preview is %s %v, %v; want a JPEG 720 wide", format, preview, err)
	}
	if got := response.Header.Get("Content-Type"); got != "image/jpeg" {
		t.Errorf("Content-Type of the preview = %q", got)
	}
	if got := a.thumbnails.Images.Load(); got != 1 {
		t.Errorf("the process of its own got %d images, want 1", got)
	}
}

// A crafted WebP that claims a small image and decodes large costs the process that decodes it, not
// worker: worker's memory stays flat while the image is processed, and it stays a file to download.
func TestACraftedWebPCostsWorkerNothingOfWhatDecodingItTakes(t *testing.T) { //nolint:paralleltest // measures what the whole process allocates
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	// 204 x 204 pixels, whose codes take about 140 MB to decode; the file ends before the pixels. Under the
	// production limit the codes fit, so the child ends with "not an image" because the file is cut off, not
	// at its memory limit; that the limit ends a child is the sandbox's unit test (96 MiB).
	crafted := imagingtest.ManyTables(false)
	file := a.upload(t, ada, acme, channel.Id, "crafted.webp", crafted)
	a.sayWith(t, ada, acme, channel.Id, "", file.Id)

	runtime.GC()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	a.startWorker(t)
	eventually(t, "the preview job", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'file_thumbnail' and state = 'completed'") == 1
	})
	runtime.ReadMemStats(&after)
	if allocated := after.TotalAlloc - before.TotalAlloc; allocated > 64_000_000 {
		t.Errorf("worker allocated %d MB while it processed the image", allocated/1_000_000)
	}
	if got := a.thumbnails.Images.Load(); got != 1 {
		t.Errorf("the process of its own got %d images, want 1", got)
	}
	shown := a.file(t, ada, acme, file.Id)
	if shown.Status != openapi.Released || shown.Thumbnail != nil || shown.Image != nil {
		t.Errorf("the crafted image is %s with preview %+v, want released without one", shown.Status, shown.Thumbnail)
	}
}

// pausingStore holds the second read of a whole object until the test lets it go: The first is the scan,
// the second that of the preview job, which is then between loading the file and noting its preview.
type pausingStore struct {
	chat.Store
	opens   atomic.Int32
	reading chan struct{}
	resume  chan struct{}
}

func (s *pausingStore) Open(ctx context.Context, key string) (io.ReadCloser, error) {
	if s.opens.Add(1) != 2 {
		return s.Store.Open(ctx, key)
	}
	close(s.reading)
	select {
	case <-s.resume:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	return s.Store.Open(ctx, key)
}

// A file deleted while its preview is made keeps the preview in its row, so that the cleanup removes the
// object along with the file's own.
func TestAPreviewMadeForAFileDeletedMeanwhileIsRemovedWithIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	file := a.upload(t, ada, acme, channel.Id, "chart.png", pngOf(t, 64, 48))
	store := &pausingStore{Store: a.store, reading: make(chan struct{}), resume: make(chan struct{})}
	a.startWorkerOn(t, store)

	select {
	case <-store.reading:
	case <-time.After(20 * time.Second):
		t.Fatal("the preview job did not start")
	}
	if got := a.call(t, ada, http.MethodDelete, filePath(acme, file.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("take back: status %d, body %q", got.status, got.body)
	}
	close(store.resume)
	eventually(t, "the preview noted on the deleted file", func() bool {
		return a.count(t, "select count(*) from files where id = $1 and deleted_at is not null and thumbnail_key is not null", file.Id) == 1
	})
	var previewKey string
	if err := a.Owner(t).QueryRow(t.Context(), "select thumbnail_key from files where id = $1", file.Id).Scan(&previewKey); err != nil {
		t.Fatal(err)
	}
	if !a.stored(t, previewKey) {
		t.Fatal("the preview is not stored")
	}

	a.sql(t, "update files set deleted_at = now() - interval '31 days' where id = $1", file.Id)
	// The periodic job has had its run at the start; this is the next.
	a.sql(t, "delete from river.river_job where kind = 'file_cleanup'")
	a.sql(t, `insert into river.river_job (kind, args, queue, max_attempts, priority, state) values ('file_cleanup', '{}', 'default', 25, 1, 'available')`)
	eventually(t, "the removal of the file", func() bool {
		return a.count(t, "select count(*) from files where id = $1", file.Id) == 0
	})
	if a.stored(t, previewKey) {
		t.Error("the preview of the removed file is still stored")
	}
}

// failingStore fails the first preview it stores, after storing it and after the test has let it go:
// the run of the job ends with an error although the object arrived.
type failingStore struct {
	chat.Store
	once   sync.Once
	stored chan struct{}
	resume chan struct{}
}

func (s *failingStore) Put(ctx context.Context, key, contentType string, data []byte) error {
	if err := s.Store.Put(ctx, key, contentType, data); err != nil {
		return err
	}
	failed := false
	s.once.Do(func() {
		close(s.stored)
		select {
		case <-s.resume:
		case <-ctx.Done():
		}
		failed = true
	})
	if failed {
		return errors.New("the connection broke after the object arrived")
	}
	return nil
}

// A preview that a failed run stored, but did not note, is removed with its file: The file was deleted
// before the next run, which then found nothing to do.
func TestAPreviewAFailedRunLeftBehindIsRemovedWithItsFile(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	file := a.upload(t, ada, acme, channel.Id, "chart.png", pngOf(t, 64, 48))
	store := &failingStore{Store: a.store, stored: make(chan struct{}), resume: make(chan struct{})}
	a.startWorkerOn(t, store)

	select {
	case <-store.stored:
	case <-time.After(20 * time.Second):
		t.Fatal("the preview job stored nothing")
	}
	if got := a.call(t, ada, http.MethodDelete, filePath(acme, file.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("take back: status %d, body %q", got.status, got.body)
	}
	close(store.resume)
	eventually(t, "the run after the failed one", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'file_thumbnail' and state = 'completed'") == 1
	})
	key := a.objectKey(t, file.Id)
	var previews []string
	for _, candidate := range []string{key + "-preview.jpg", key + "-preview.png"} {
		if a.stored(t, candidate) {
			previews = append(previews, candidate)
		}
	}
	if len(previews) != 1 || a.count(t, "select count(*) from files where id = $1 and thumbnail_key is null", file.Id) != 1 {
		t.Fatalf("want one preview stored and none noted, got %v", previews)
	}

	a.sql(t, "update files set deleted_at = now() - interval '31 days' where id = $1", file.Id)
	a.sql(t, "delete from river.river_job where kind = 'file_cleanup'")
	a.sql(t, `insert into river.river_job (kind, args, queue, max_attempts, priority, state) values ('file_cleanup', '{}', 'default', 25, 1, 'available')`)
	eventually(t, "the removal of the file", func() bool {
		return a.count(t, "select count(*) from files where id = $1", file.Id) == 0
	})
	if a.stored(t, previews[0]) || a.stored(t, key) {
		t.Error("the removed file left an object behind")
	}
}

func TestAFileIsOnlyThereForThoseWhoReadItsConversation(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, sam := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "sam")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member")
	a.join(t, ada, acme, sam, "admin")
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	if got := a.call(t, ada, http.MethodPut, conversationPath(acme, secret.Id, "/members/"+miaMember.Id.String()), nil); got.status >= 300 {
		t.Fatalf("add mia: status %d, body %q", got.status, got.body)
	}
	a.startWorker(t)

	// Before it is sent, a file is its uploader's alone.
	file := a.upload(t, ada, acme, secret.Id, "plan.txt", []byte("between us"))
	for _, other := range []*person{mia, sam} {
		if got := a.call(t, other, http.MethodGet, filePath(acme, file.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("unsent file for %s: status %d, body %q", other.name, got.status, got.body)
		}
		if got := a.call(t, other, http.MethodPut, filePath(acme, file.Id, "/completion"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("confirming the file of another as %s: status %d, body %q", other.name, got.status, got.body)
		}
		if got := a.call(t, other, http.MethodDelete, filePath(acme, file.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("taking back the file of another as %s: status %d, body %q", other.name, got.status, got.body)
		}
	}
	// Nobody sends the file of another, and nobody sends a file into another conversation.
	stolen := a.call(t, mia, http.MethodPost, conversationPath(acme, secret.Id, "/messages"),
		object{"clientId": uuid.NewString(), "body": "mine now", "attachments": []uuid.UUID{file.Id}})
	if !stolen.failed(t, http.StatusBadRequest, "invalid_request") || strings.Join(stolen.fields(t), ",") != "attachments: invalid" {
		t.Errorf("sending the file of another: status %d, body %q", stolen.status, stolen.body)
	}
	general := a.mainChannel(t, ada, acme)
	moved := a.call(t, ada, http.MethodPost, conversationPath(acme, general.Id, "/messages"),
		object{"clientId": uuid.NewString(), "body": "for all", "attachments": []uuid.UUID{file.Id}})
	if !moved.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("sending a file into another conversation: status %d, body %q", moved.status, moved.body)
	}
	if n := len(a.history(t, ada, acme, general.Id, "")); n != 0 {
		t.Errorf("the refused message was stored: %d messages", n)
	}

	a.sayWith(t, ada, acme, secret.Id, "the plan", file.Id)
	eventually(t, "the release", func() bool { return a.file(t, mia, acme, file.Id).Status == openapi.Released })
	if got := a.call(t, mia, http.MethodGet, filePath(acme, file.Id, "/content"), nil); got.status != http.StatusSeeOther {
		t.Errorf("content for a member of the channel: status %d, body %q", got.status, got.body)
	}
	// An admin of the space who is not in the channel learns nothing, not even that the file exists.
	for _, path := range []string{"", "/content", "/content?variant=thumbnail"} {
		if got := a.call(t, sam, http.MethodGet, filePath(acme, file.Id, path), nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("GET %q by an admin outside the channel: status %d, body %q", path, got.status, got.body)
		}
	}
	// Nor does the admin take it off its message: for them it is not there.
	if got := a.call(t, sam, http.MethodDelete, filePath(acme, file.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("removing a file by an admin outside the channel: status %d, body %q", got.status, got.body)
	}
	// Who leaves the conversation loses its files, the uploader included.
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, secret.Id, "/members/"+miaMember.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove mia: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, mia, http.MethodGet, filePath(acme, file.Id, "/content"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("content after leaving the channel: status %d, body %q", got.status, got.body)
	}
}

func TestAnAnnouncementIsHeldToTheLimitsAndTheQuotaOfTheSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	announce := func(body object) answer {
		return a.call(t, ada, http.MethodPost, conversationPath(acme, channel.Id, "/files"), body)
	}
	for name, test := range map[string]struct {
		body   object
		fields string
	}{
		"no name":            {object{"name": "", "size": 1}, "name: required"},
		"only a path":        {object{"name": "/\\", "size": 1}, "name: required"},
		"nothing to see":     {object{"name": "\u200b\u202e\u0085", "size": 1}, "name: required"},
		"a name too long":    {object{"name": strings.Repeat("ä", chat.MaxFileNameLength+1), "size": 1}, "name: too_long"},
		"nothing in it":      {object{"name": "a.txt", "size": 0}, "size: invalid"},
		"more than 100 MiB":  {object{"name": "a.iso", "size": chat.MaxFileSize + 1}, "size: invalid"},
		"both wrong at once": {object{"name": "", "size": -1}, "name: required,size: invalid"},
	} {
		got := announce(test.body)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || strings.Join(got.fields(t), ",") != test.fields {
			t.Errorf("%s: status %d, body %q, want the fields %s", name, got.status, got.body, test.fields)
		}
	}
	longest := into[openapi.FileUpload](t, announce(object{"name": strings.Repeat("ä", chat.MaxFileNameLength), "size": chat.MaxFileSize}), http.StatusCreated)
	if got := longest.File.Name; len([]rune(got)) != chat.MaxFileNameLength {
		t.Errorf("the longest name was stored with %d characters", len([]rune(got)))
	}
	cleaned := into[openapi.FileUpload](t, announce(object{"name": "..\\..\\etc/passwd\n", "size": 5}), http.StatusCreated)
	if cleaned.File.Name != "....etcpasswd" {
		t.Errorf("name = %q, want it without path and control characters", cleaned.File.Name)
	}
	// What may not stand in a name that is shown is left out: the override would show "Rechnungexe.pdf".
	turned := into[openapi.FileUpload](t, announce(object{"name": "Rechnung\u202efdp.exe\u0085\u200b", "size": 5}), http.StatusCreated)
	if turned.File.Name != "Rechnungfdp.exe" {
		t.Errorf("name = %q, want it without the marks of direction, C1 controls and what nobody sees", turned.File.Name)
	}

	// The quota counts what is announced, not only what has arrived, and gives room back at once.
	a.sql(t, "update spaces set file_quota = $2 where id = $1", acme.Id, chat.MaxFileSize+5+5+1000)
	first := into[openapi.FileUpload](t, announce(object{"name": "a.bin", "size": 600}), http.StatusCreated)
	if got := announce(object{"name": "b.bin", "size": 401}); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("an announcement beyond the quota: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, filePath(acme, first.File.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("take back: status %d, body %q", got.status, got.body)
	}
	into[openapi.FileUpload](t, announce(object{"name": "b.bin", "size": 1000}), http.StatusCreated)
	// What was announced and never uploaded stops counting after an hour.
	a.sql(t, "update files set created_at = now() - interval '61 minutes' where space_id = $1 and name = 'b.bin'", acme.Id)
	into[openapi.FileUpload](t, announce(object{"name": "c.bin", "size": 1000}), http.StatusCreated)

	archive := a.channel(t, ada, acme, "old", nil)
	archived := a.call(t, ada, http.MethodPatch, conversationPath(acme, archive.Id), object{"archived": true}, ifMatch(archive.Etag))
	if archived.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", archived.status, archived.body)
	}
	if got := a.call(t, ada, http.MethodPost, conversationPath(acme, archive.Id, "/files"), object{"name": "late.txt", "size": 1}); !got.failed(t, http.StatusConflict, "conversation_archived") {
		t.Errorf("a file for an archived channel: status %d, body %q", got.status, got.body)
	}
}

func TestAnUploadIsOnlyConfirmedOnceItsContentHasArrived(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	content := []byte("%PDF-1.7 and so on")
	announced := a.announce(t, ada, acme, channel.Id, "contract.pdf", len(content))
	completion := filePath(acme, announced.File.Id, "/completion")

	if got := a.call(t, ada, http.MethodPut, completion, nil); !got.failed(t, http.StatusConflict, "upload_incomplete") {
		t.Errorf("confirming before the upload: status %d, body %q", got.status, got.body)
	}
	// A file that is not confirmed is not sent.
	early := a.call(t, ada, http.MethodPost, conversationPath(acme, channel.Id, "/messages"),
		object{"clientId": uuid.NewString(), "body": "too early", "attachments": []uuid.UUID{announced.File.Id}})
	if !early.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("sending an unconfirmed file: status %d, body %q", early.status, early.body)
	}
	// The object store takes nothing but the announced bytes.
	if status := a.put(t, announced.Upload, append(content, "more"...)); status < 400 {
		t.Errorf("a longer upload was taken: status %d", status)
	}
	if status := a.put(t, announced.Upload, content); status != http.StatusOK {
		t.Fatalf("upload: status %d", status)
	}
	first := into[openapi.File](t, a.call(t, ada, http.MethodPut, completion, nil), http.StatusOK)
	if first.Status != openapi.Scanning || first.MediaType != "application/pdf" {
		t.Errorf("confirmed file = %+v", first)
	}
	again := into[openapi.File](t, a.call(t, ada, http.MethodPut, completion, nil), http.StatusOK)
	if again.Status != openapi.Scanning {
		t.Errorf("confirmed again = %+v", again)
	}
	if got := a.jobs(t, "file_scan"); len(got) != 1 {
		t.Errorf("%d scans queued for one file, want 1", len(got))
	}

	// An announcement stops counting against the quota after an hour; confirmed later, the file would
	// count from then on without ever having been held to the quota. It has run out.
	late := a.announce(t, ada, acme, channel.Id, "late.pdf", len(content))
	if status := a.put(t, late.Upload, content); status != http.StatusOK {
		t.Fatalf("upload: status %d", status)
	}
	a.sql(t, "update files set created_at = now() - interval '61 minutes' where space_id = $1 and id = $2", acme.Id, late.File.Id)
	if got := a.call(t, ada, http.MethodPut, filePath(acme, late.File.Id, "/completion"), nil); !got.failed(t, http.StatusConflict, "upload_incomplete") {
		t.Errorf("confirming after an hour: status %d, body %q", got.status, got.body)
	}
	if got := a.file(t, ada, acme, late.File.Id); got.Status != openapi.Uploading {
		t.Errorf("the late file is %s, want it still uploading", got.Status)
	}
	if got := a.jobs(t, "file_scan"); len(got) != 1 {
		t.Errorf("%d scans queued, want only the one of the file confirmed in time", len(got))
	}
}

func TestAMessageCarriesItsFilesAndTakesThemWithIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	messages := conversationPath(acme, channel.Id, "/messages")
	var files []uuid.UUID
	for i := range chat.MaxAttachmentsPerMessage + 1 {
		files = append(files, a.upload(t, ada, acme, channel.Id, "file-"+string(rune('a'+i))+".txt", []byte("content")).Id)
	}

	if got := a.call(t, ada, http.MethodPost, messages, object{"clientId": uuid.NewString(), "body": " "}); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("a message without text and files: status %d, body %q", got.status, got.body)
	}
	for name, attachments := range map[string][]uuid.UUID{
		"more files than a message carries": files,
		"the same file twice":               {files[0], files[0]},
		"a file that does not exist":        {uuid.New()},
	} {
		got := a.call(t, ada, http.MethodPost, messages, object{"clientId": uuid.NewString(), "body": "x", "attachments": attachments})
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || strings.Join(got.fields(t), ",") != "attachments: invalid" {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}

	// Files alone are a message, in the order they were named.
	clientID := uuid.NewString()
	body := object{"clientId": clientID, "body": "", "attachments": []uuid.UUID{files[2], files[0], files[1]}}
	sent := into[openapi.Message](t, a.call(t, ada, http.MethodPost, messages, body), http.StatusCreated)
	var names []string
	for _, file := range sent.Attachments {
		names = append(names, file.Name)
	}
	if strings.Join(names, ",") != "file-c.txt,file-a.txt,file-b.txt" || sent.Body != "" {
		t.Errorf("sent %q with %v", sent.Body, names)
	}
	// The same message again is the one there is, files included.
	repeated := into[openapi.Message](t, a.call(t, ada, http.MethodPost, messages, body), http.StatusOK)
	if repeated.Id != sent.Id || len(repeated.Attachments) != 3 {
		t.Errorf("sent again: message %s with %d files", repeated.Id, len(repeated.Attachments))
	}
	// A file hangs on one message only.
	second := a.call(t, ada, http.MethodPost, messages, object{"clientId": uuid.NewString(), "body": "again", "attachments": []uuid.UUID{files[0]}})
	if !second.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("sending a file a second time: status %d, body %q", second.status, second.body)
	}
	// An answer carries files as well.
	reply := into[openapi.Message](t, a.call(t, ada, http.MethodPost, messages+"/"+sent.Id.String()+"/replies",
		object{"clientId": uuid.NewString(), "body": "and this", "attachments": []uuid.UUID{files[3]}}), http.StatusCreated)
	if len(reply.Attachments) != 1 {
		t.Errorf("the answer carries %d files", len(reply.Attachments))
	}

	// The text of a message with files may go, that of one without may not.
	message := messages + "/" + sent.Id.String()
	edited := into[openapi.Message](t, a.call(t, ada, http.MethodPatch, message, object{"body": "now with words"}), http.StatusOK)
	if edited.Body != "now with words" || len(edited.Attachments) != 3 {
		t.Errorf("edited: %q with %d files", edited.Body, len(edited.Attachments))
	}
	into[openapi.Message](t, a.call(t, ada, http.MethodPatch, message, object{"body": ""}), http.StatusOK)
	plain := a.say(t, ada, acme, channel.Id, "only words")
	if got := a.call(t, ada, http.MethodPatch, messages+"/"+plain.Id.String(), object{"body": ""}); !got.failed(t, http.StatusBadRequest, "invalid_request") || strings.Join(got.fields(t), ",") != "body: required" {
		t.Errorf("emptying a message without files: status %d, body %q", got.status, got.body)
	}

	// With the message go its files, for everybody and at once.
	if got := a.call(t, ada, http.MethodDelete, message, nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodGet, filePath(acme, files[0]), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("file of a deleted message: status %d, body %q", got.status, got.body)
	}
	history := a.history(t, ada, acme, channel.Id, "")
	if len(history[0].Attachments) != 0 || history[0].DeletedAt == nil {
		t.Errorf("the deleted message still shows %d files", len(history[0].Attachments))
	}
	if n := a.count(t, "select count(*) from files where message_id = $1 and deleted_at is null", sent.Id); n != 0 {
		t.Errorf("%d files of the deleted message are not marked as deleted", n)
	}
}

// lastOf returns the latest message of a conversation as who sees it in the history.
func (a *app) lastOf(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID) openapi.Message {
	t.Helper()
	history := a.history(t, who, space, conversation, "")
	if len(history) == 0 {
		t.Fatal("the history is empty")
	}
	return history[len(history)-1]
}

func namesOf(files []openapi.File) []string {
	names := []string{}
	for _, file := range files {
		names = append(names, file.Name)
	}
	return names
}

// A wrong file goes without its message (docs/specification.md 3.11): the message keeps its text, its other
// files, its replies and reactions, the others see it change at once, and the search forgets the name.
func TestASentFileIsRemovedFromItsMessageWhichKeepsEverythingElse(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, tom := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "tom")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	a.join(t, ada, acme, tom, "member")
	channel := a.mainChannel(t, ada, acme)
	wrong := a.upload(t, mia, acme, channel.Id, "Payroll_2026-Q3.xlsx", []byte("everybody's salary"))
	right := a.upload(t, mia, acme, channel.Id, "agenda.txt", []byte("what we talk about"))
	sent := a.sayWith(t, mia, acme, channel.Id, "for tomorrow", wrong.Id, right.Id)
	if got := a.call(t, tom, http.MethodPut, reactionPath(acme, channel.Id, sent.Id, "👍"), nil); got.status != http.StatusOK {
		t.Fatalf("react: status %d, body %q", got.status, got.body)
	}
	a.reply(t, tom, acme, channel.Id, sent.Id, "thanks")
	if got := a.found(t, tom, acme, "payroll"); !slices.Equal(got, []string{"for tomorrow"}) {
		t.Fatalf("before the removal the search for the name finds %v", got)
	}
	usage := "select coalesce(sum(size), 0) from files where space_id = $1 and deleted_at is null"
	used := a.count(t, usage, acme.Id)
	before := a.lastOf(t, tom, acme, channel.Id)
	live := a.startRealtime(t)
	tomsTab := live.open(t, tom)

	// Whoever may not delete the message does not take its files either.
	if got := a.call(t, tom, http.MethodDelete, filePath(acme, wrong.Id), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("removing the file of another by a member: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, mia, http.MethodDelete, filePath(acme, wrong.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}

	// The others see the message lose the file, without loading anything, and everything else stays.
	heard := *tomsTab.hears(t, "message.updated")[0].Message
	after := a.lastOf(t, tom, acme, channel.Id)
	for source, message := range map[string]openapi.Message{"the event": heard, "the history": after} {
		if message.Id != sent.Id || message.Body != "for tomorrow" || !slices.Equal(namesOf(message.Attachments), []string{"agenda.txt"}) {
			t.Errorf("%s shows %q with %v, want the text and the other file", source, message.Body, namesOf(message.Attachments))
		}
		if len(message.Reactions) != 1 || message.Reactions[0].Count != 1 || message.Thread == nil || message.Thread.ReplyCount != 1 {
			t.Errorf("%s shows reactions %v and thread %+v, want both kept", source, message.Reactions, message.Thread)
		}
		if message.Revision <= before.Revision {
			t.Errorf("%s shows revision %d, %d before: a client would keep the old state", source, message.Revision, before.Revision)
		}
		// Removing a file is no edit of the text.
		if message.EditedAt != nil {
			t.Errorf("%s marks the message as edited", source)
		}
	}
	live.quiet(t, tomsTab)

	// The file is gone for everybody, its name from the search, its size from the quota.
	for _, path := range []string{"", "/content"} {
		if got := a.call(t, mia, http.MethodGet, filePath(acme, wrong.Id, path), nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("GET %q of the removed file: status %d, body %q", path, got.status, got.body)
		}
	}
	if got := a.found(t, tom, acme, "payroll"); len(got) != 0 {
		t.Errorf("after the removal the search for the name finds %v", got)
	}
	if got := a.found(t, tom, acme, "agenda"); !slices.Equal(got, []string{"for tomorrow"}) {
		t.Errorf("the search for the other file finds %v", got)
	}
	if now := a.count(t, usage, acme.Id); now != used-len("everybody's salary") {
		t.Errorf("the files of the space take %d bytes, %d before the removal", now, used)
	}
	// Removed is removed, and taking one's own file off leaves nothing in the audit log.
	if got := a.call(t, mia, http.MethodDelete, filePath(acme, wrong.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("removing the file a second time: status %d, body %q", got.status, got.body)
	}
	if n := a.audits(t, acme, "message.file_removed"); n != 0 {
		t.Errorf("%d audit entries for a file the author removed", n)
	}
}

// Whoever may delete a message of another may take a file off it (docs/specification.md 3.3): owners and
// admins in a conversation they read. The audit log keeps the name of the file, not the text. Where they do
// not read, and outside the space, the file does not exist.
func TestOwnersAndAdminsRemoveTheFilesOfOthersOnlyWhereTheyRead(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, sam, eve := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "sam"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	globex := a.space(t, eve, "globex")
	miaMember := a.join(t, ada, acme, mia, "member")
	samMember := a.join(t, ada, acme, sam, "admin")
	// The admin's private channel: the owner of the space is not in it.
	secret := a.channel(t, sam, acme, "secret", object{"private": true})
	if got := a.call(t, sam, http.MethodPut, conversationPath(acme, secret.Id, "/members/"+miaMember.Id.String()), nil); got.status >= 300 {
		t.Fatalf("add mia: status %d, body %q", got.status, got.body)
	}
	file := a.upload(t, mia, acme, secret.Id, "draft.txt", []byte("not yet"))
	sent := a.sayWith(t, mia, acme, secret.Id, "between us", file.Id)

	if got := a.call(t, ada, http.MethodDelete, filePath(acme, file.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("removing by an owner outside the private channel: status %d, body %q", got.status, got.body)
	}
	// A member of another space gets the answer of a file that does not exist, under either space.
	for _, space := range []openapi.Space{acme, globex} {
		if got := a.call(t, eve, http.MethodDelete, filePath(space, file.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("removing from %s by a member of another space: status %d, body %q", space.Slug, got.status, got.body)
		}
	}
	if attached := a.lastOf(t, mia, acme, secret.Id); len(attached.Attachments) != 1 {
		t.Fatalf("the refused removals took the file: %v", namesOf(attached.Attachments))
	}

	// Two files, so that the message keeps one: a message without text and files is not possible.
	other := a.upload(t, mia, acme, secret.Id, "final.txt", []byte("done"))
	if got := a.call(t, mia, http.MethodPatch, messagePath(acme, secret.Id, sent.Id), object{"body": ""}); got.status != http.StatusOK {
		t.Fatalf("empty the text: status %d, body %q", got.status, got.body)
	}
	second := a.sayWith(t, mia, acme, secret.Id, "", other.Id)
	if got := a.call(t, sam, http.MethodDelete, filePath(acme, other.Id), nil); !got.failed(t, http.StatusConflict, "message_would_be_empty") {
		t.Errorf("an admin removing the only content of a message: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, sam, http.MethodPatch, messagePath(acme, secret.Id, sent.Id), object{"body": "taken over"}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Fatalf("an admin editing the text of another: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, mia, http.MethodPatch, messagePath(acme, secret.Id, sent.Id), object{"body": "between us"}); got.status != http.StatusOK {
		t.Fatalf("restore the text: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, sam, http.MethodDelete, filePath(acme, file.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("removing by an admin in the channel: status %d, body %q", got.status, got.body)
	}
	if left := a.lastOf(t, mia, acme, secret.Id); left.Id != second.Id {
		t.Fatalf("the latest message is %s, want the second", left.Id)
	}

	// The audit log names who removed what from whose message, the file by its name as well, never the text.
	recorded := a.count(t, `select count(*) from audit_events
		where space_id = $1 and action = 'message.file_removed' and actor_id = $2
		  and target_type = 'message' and target_id = $3
		  and data->>'conversation' = $4 and data->>'author' = $5 and data->>'file' = $6 and data->>'name' = $7
		  and position($8 in data::text) = 0`,
		acme.Id, samMember.Id, sent.Id, secret.Id.String(), miaMember.Id.String(), file.Id.String(), "draft.txt", "between us")
	if recorded != 1 || a.audits(t, acme, "message.file_removed") != 1 {
		t.Errorf("%d matching audit entries, %d in all, want the one of the admin", recorded, a.audits(t, acme, "message.file_removed"))
	}

	// The owner does the same where they read.
	general := a.mainChannel(t, ada, acme)
	posted := a.upload(t, mia, acme, general.Id, "poster.txt", []byte("come"))
	a.sayWith(t, mia, acme, general.Id, "party", posted.Id)
	if got := a.call(t, ada, http.MethodDelete, filePath(acme, posted.Id), nil); got.status != http.StatusNoContent {
		t.Errorf("removing by the owner in the main channel: status %d, body %q", got.status, got.body)
	}
	if n := a.audits(t, acme, "message.file_removed"); n != 2 {
		t.Errorf("%d audit entries, want one for the admin and one for the owner", n)
	}
}

// A message keeps text or at least one file; an archived channel and a deleted message stay as they are; a
// blocked file goes like any other (docs/specification.md 3.11).
func TestWhatAFileCannotBeRemovedFrom(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)

	first := a.upload(t, ada, acme, channel.Id, "one.txt", []byte("1"))
	last := a.upload(t, ada, acme, channel.Id, "two.txt", []byte("2"))
	bare := a.sayWith(t, ada, acme, channel.Id, "", first.Id, last.Id)
	if got := a.call(t, ada, http.MethodDelete, filePath(acme, first.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("removing one of two files: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, filePath(acme, last.Id), nil); !got.failed(t, http.StatusConflict, "message_would_be_empty") {
		t.Errorf("removing the last file of a message without text: status %d, body %q", got.status, got.body)
	}
	if kept := a.lastOf(t, ada, acme, channel.Id); kept.Id != bare.Id || !slices.Equal(namesOf(kept.Attachments), []string{"two.txt"}) {
		t.Errorf("after the refusal the message carries %v", namesOf(kept.Attachments))
	}
	a.file(t, ada, acme, last.Id)
	// With a text, the last file can go.
	if got := a.call(t, ada, http.MethodPatch, messagePath(acme, channel.Id, bare.Id), object{"body": "now with words"}); got.status != http.StatusOK {
		t.Fatalf("add a text: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, filePath(acme, last.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("removing the last file of a message with text: status %d, body %q", got.status, got.body)
	}
	if kept := a.lastOf(t, ada, acme, channel.Id); kept.Body != "now with words" || len(kept.Attachments) != 0 {
		t.Errorf("the message is %q with %v", kept.Body, namesOf(kept.Attachments))
	}

	// A blocked file is removed the same way: that is how its entry goes.
	blocked := a.upload(t, ada, acme, channel.Id, "eicar.com", []byte("blocked"))
	a.sayWith(t, ada, acme, channel.Id, "oops", blocked.Id)
	a.sql(t, "update files set status = 'blocked' where id = $1", blocked.Id)
	if got := a.call(t, ada, http.MethodDelete, filePath(acme, blocked.Id), nil); got.status != http.StatusNoContent {
		t.Errorf("removing a blocked file: status %d, body %q", got.status, got.body)
	}

	// A deleted message took its files along; there is nothing left to remove.
	gone := a.upload(t, ada, acme, channel.Id, "gone.txt", []byte("gone"))
	deleted := a.sayWith(t, ada, acme, channel.Id, "soon gone", gone.Id)
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, channel.Id, deleted.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete the message: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, filePath(acme, gone.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("removing a file of a deleted message: status %d, body %q", got.status, got.body)
	}

	// In an archived channel everything stays as it is.
	old := a.channel(t, ada, acme, "old", nil)
	kept := a.upload(t, ada, acme, old.Id, "kept.txt", []byte("kept"))
	a.sayWith(t, ada, acme, old.Id, "for the record", kept.Id)
	if got := a.patchChannel(t, ada, acme, a.conversation(t, ada, acme, old.Id), object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, filePath(acme, kept.Id), nil); !got.failed(t, http.StatusConflict, "conversation_archived") {
		t.Errorf("removing a file in an archived channel: status %d, body %q", got.status, got.body)
	}
	if still := a.lastOf(t, ada, acme, old.Id); len(still.Attachments) != 1 {
		t.Errorf("the archived message carries %v", namesOf(still.Attachments))
	}
}

func (a *app) stored(t *testing.T, key string) bool {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_, err := a.store.Size(ctx, key)
	if err != nil && !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("look up object: %v", err)
	}
	return err == nil
}

func (a *app) objectKey(t *testing.T, file uuid.UUID) (key string) {
	t.Helper()
	if err := a.Owner(t).QueryRow(t.Context(), "select object_key from files where id = $1", file).Scan(&key); err != nil {
		t.Fatal(err)
	}
	return key
}

// What nobody sent is taken back after a day; what is deleted keeps its object for 30 days, so that a
// database set back to any moment of that time still finds its files (docs/specification.md 7.4).
func TestUnsentFilesAreTakenBackAndDeletedOnesRemovedAfter30Days(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	content := []byte("content")
	forgotten := a.upload(t, ada, acme, channel.Id, "forgotten.txt", content)
	waiting := a.upload(t, ada, acme, channel.Id, "waiting.txt", content)
	sent := a.upload(t, ada, acme, channel.Id, "sent.txt", content)
	gone := a.upload(t, ada, acme, channel.Id, "gone.txt", content)
	recent := a.upload(t, ada, acme, channel.Id, "recent.txt", content)
	a.sayWith(t, ada, acme, channel.Id, "kept", sent.Id)
	removed := a.sayWith(t, ada, acme, channel.Id, "long gone", gone.Id)
	fresh := a.sayWith(t, ada, acme, channel.Id, "just gone", recent.Id)
	for _, message := range []openapi.Message{removed, fresh} {
		if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, channel.Id, "/messages/"+message.Id.String()), nil); got.status != http.StatusNoContent {
			t.Fatalf("delete: status %d", got.status)
		}
	}
	goneKey, recentKey, forgottenKey := a.objectKey(t, gone.Id), a.objectKey(t, recent.Id), a.objectKey(t, forgotten.Id)
	a.sql(t, "update files set created_at = now() - interval '25 hours' where id = any($1)", []uuid.UUID{forgotten.Id, sent.Id})
	a.sql(t, "update files set created_at = now() - interval '23 hours' where id = $1", waiting.Id)
	a.sql(t, "update files set deleted_at = now() - interval '31 days' where id = $1", gone.Id)
	a.sql(t, "update files set deleted_at = now() - interval '29 days' where id = $1", recent.Id)

	a.startWorker(t)
	eventually(t, "the removal of the file deleted long ago", func() bool {
		return a.count(t, "select count(*) from files where id = $1", gone.Id) == 0
	})
	if a.stored(t, goneKey) {
		t.Error("the object of a file deleted 31 days ago is still stored")
	}
	if n := a.count(t, "select count(*) from files where id = $1 and deleted_at is not null", recent.Id); n != 1 || !a.stored(t, recentKey) {
		t.Error("a file deleted 29 days ago lost its row or its object")
	}
	eventually(t, "the taking back of the forgotten file", func() bool {
		return a.count(t, "select count(*) from files where id = $1 and deleted_at is not null", forgotten.Id) == 1
	})
	if !a.stored(t, forgottenKey) {
		t.Error("the object of a file taken back just now is already gone")
	}
	if n := a.count(t, "select count(*) from files where id = any($1) and deleted_at is null", []uuid.UUID{waiting.Id, sent.Id}); n != 2 {
		t.Errorf("%d of the two files that are sent or still waiting are left", n)
	}
}

// A channel that is removed for good leaves its files behind as deleted ones, and a space that is removed
// for good leaves its objects for a job that runs 30 days later.
func TestFilesOutliveTheirChannelAndTheirSpaceByTheRetention(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme, other := a.space(t, ada, "acme"), a.space(t, ada, "other")
	doomed := a.channel(t, ada, acme, "doomed", nil)
	inChannel := a.upload(t, ada, acme, doomed.Id, "in-channel.txt", []byte("content"))
	a.sayWith(t, ada, acme, doomed.Id, "here", inChannel.Id)
	elsewhere := a.upload(t, ada, acme, a.mainChannel(t, ada, acme).Id, "elsewhere.txt", []byte("content"))
	kept := a.upload(t, ada, other, a.mainChannel(t, ada, other).Id, "kept.txt", []byte("content"))
	channelKey, elsewhereKey, keptKey := a.objectKey(t, inChannel.Id), a.objectKey(t, elsewhere.Id), a.objectKey(t, kept.Id)

	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, doomed.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete channel: status %d, body %q", got.status, got.body)
	}
	a.startWorker(t)
	eventually(t, "the removal of the channel", func() bool {
		return a.count(t, "select count(*) from conversations where id = $1", doomed.Id) == 0
	})
	if n := a.count(t, "select count(*) from files where id = $1 and deleted_at is not null and conversation_id is null and message_id is null", inChannel.Id); n != 1 {
		t.Error("the file of the removed channel is not kept as a deleted one")
	}
	if n := a.count(t, "select count(*) from files where id = $1 and deleted_at is null", elsewhere.Id); n != 1 {
		t.Error("a file of another channel was deleted with it")
	}

	a.sql(t, "update spaces set deleted_at = now() - interval '31 days', purge_at = now() - interval '1 day' where id = $1", acme.Id)
	// The periodic job has had its run of this hour; this is the next.
	a.sql(t, "delete from river.river_job where kind = 'space_purge'")
	a.sql(t, `insert into river.river_job (kind, args, queue, max_attempts, priority, state) values ('space_purge', '{}', 'default', 25, 1, 'available')`)
	eventually(t, "the removal of the space", func() bool {
		return a.count(t, "select count(*) from spaces where id = $1", acme.Id) == 0
	})
	var wait time.Duration
	err := a.Owner(t).QueryRow(t.Context(), "select scheduled_at - now() from river.river_job where kind = 'space_files_purge' and args->>'spaceId' = $1", acme.Id.String()).Scan(&wait)
	if err != nil || wait < 29*24*time.Hour || wait > 30*24*time.Hour+time.Minute {
		t.Fatalf("the objects of the space are due in %s (%v), want 30 days", wait, err)
	}
	if !a.stored(t, channelKey) || !a.stored(t, elsewhereKey) {
		t.Error("objects of the space are gone before the retention is over")
	}
	a.sql(t, "update river.river_job set scheduled_at = now(), state = 'available' where kind = 'space_files_purge'")
	eventually(t, "the removal of the objects", func() bool { return !a.stored(t, channelKey) && !a.stored(t, elsewhereKey) })
	if !a.stored(t, keptKey) {
		t.Error("an object of another space went with them")
	}
}
