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
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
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

// The way of a file (docs/spezifikation.md 5.10): announced, uploaded past the API, confirmed, sent while
// it is still being checked, released by the worker, and only then handed out.
func TestAFileIsLockedUntilItIsReleasedAndThenHandedOutAsADownload(t *testing.T) {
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
	if err := a.owner.QueryRow(t.Context(), "select thumbnail_key from files where id = $1", file.Id).Scan(&previewKey); err != nil {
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
	// A sent file is no longer taken back on its own, not even by who uploaded it.
	if got := a.call(t, ada, http.MethodDelete, filePath(acme, file.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("taking back a sent file: status %d, body %q", got.status, got.body)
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
	if a.owner == nil {
		a.owner = a.database.Owner(t)
	}
	if err := a.owner.QueryRow(t.Context(), "select object_key from files where id = $1", file).Scan(&key); err != nil {
		t.Fatal(err)
	}
	return key
}

// What nobody sent is taken back after a day; what is deleted keeps its object for 30 days, so that a
// database set back to any moment of that time still finds its files (docs/spezifikation.md 7.4).
func TestUnsentFilesAreTakenBackAndDeletedOnesRemovedAfter30Days(t *testing.T) {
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
	if a.owner == nil {
		a.owner = a.database.Owner(t)
	}
	err := a.owner.QueryRow(t.Context(), "select scheduled_at - now() from river.river_job where kind = 'space_files_purge' and args->>'spaceId' = $1", acme.Id.String()).Scan(&wait)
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
