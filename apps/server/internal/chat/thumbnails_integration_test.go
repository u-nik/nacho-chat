//go:build integration

package chat_test

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
)

// Which released images get a thumbnail (docs/specification.md 3.11): one that nobody scanned gets none, unless whoever
// runs the installation says so. The way of a file through the routes has its tests in internal/api.

// picture is a PNG of 64 by 48 pixels.
func picture(t *testing.T) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, 64, 48))
	for y := range 48 {
		for x := range 64 {
			img.SetNRGBA(x, y, color.NRGBA{R: uint8(x), G: uint8(y), B: 120, A: 255})
		}
	}
	var out bytes.Buffer
	if err := png.Encode(&out, img); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

// upload announces a file of who, puts its content in place and confirms it: from then on it waits for its scan.
func upload(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation uuid.UUID, name string, content []byte) openapi.File {
	t.Helper()
	announced, err := d.Chat.CreateFile(t.Context(), who.Principal(), space.Id, conversation, openapi.FileCreate{Name: name, Size: int64(len(content))})
	if err != nil {
		t.Fatalf("%s announces %s: %v", who.Name, name, err)
	}
	request, err := http.NewRequestWithContext(t.Context(), http.MethodPut, announced.Upload.Url, bytes.NewReader(content))
	if err != nil {
		t.Fatal(err)
	}
	for header, value := range announced.Upload.Headers {
		request.Header.Set(header, value)
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatalf("upload of %s: %v", name, err)
	}
	_ = response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("upload of %s: status %d", name, response.StatusCode)
	}
	confirmed, err := d.Chat.CompleteFile(t.Context(), who.Principal(), space.Id, announced.File.Id)
	if err != nil {
		t.Fatalf("%s confirms %s: %v", who.Name, name, err)
	}
	return confirmed
}

// fileOf is a file as who reads it now.
func fileOf(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, file uuid.UUID) openapi.File {
	t.Helper()
	got, err := d.Chat.GetFile(t.Context(), who.Principal(), space.Id, file)
	if err != nil {
		t.Fatalf("%s reads a file: %v", who.Name, err)
	}
	return got
}

// unscannedPicture gives a message a picture that was released as not checked, with its content in the object store.
func unscannedPicture(t *testing.T, d *apptest.Domain, space openapi.Space, message openapi.Message) uuid.UUID {
	t.Helper()
	content := picture(t)
	file := uuid.Must(uuid.NewV7())
	key := "spaces/" + space.Id.String() + "/" + file.String()
	if err := d.Deps.Store.Put(t.Context(), key, "image/png", content); err != nil {
		t.Fatal(err)
	}
	d.SQL(t, `insert into files (space_id, id, conversation_id, uploader_id, name, size, media_type, object_key, status, unscanned, message_id, position)
		values ($1, $2, $3, $4, 'chart.png', $5, 'image/png', $6, 'released', true, $7, 1)`,
		space.Id, file, message.ConversationId, message.Author.Id, len(content), key, message.Id)
	return file
}

// thumbnailJobs counts the jobs that make the thumbnail of a file.
func thumbnailJobs(t *testing.T, d *apptest.Domain, file uuid.UUID) int {
	t.Helper()
	return d.Count(t, "select count(*) from river.river_job where kind = 'file_thumbnail' and args->>'fileId' = $1", file.String())
}

// Where there is no scanner, every file is released as not checked, and such an image gets no thumbnail: its decoder
// would read what nobody checked.
func TestAnImageNobodyScannedGetsNoThumbnail(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	d.Scanner = nil
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	chart := upload(t, d, ada, acme, general.Id, "chart.png", picture(t))
	d.StartWorker(t)
	apptest.Eventually(t, "the release without a scanner", func() bool {
		return fileOf(t, d, ada, acme, chart.Id).Status == openapi.Released
	})
	if released := fileOf(t, d, ada, acme, chart.Id); !released.Unscanned || released.Thumbnail != nil {
		t.Errorf("without a scanner the image is %+v, want it marked as not checked and without a thumbnail", released)
	}
	if n := thumbnailJobs(t, d, chart.Id); n != 0 {
		t.Errorf("%d jobs make a thumbnail of an image nobody checked", n)
	}
}

// Whoever runs the installation may let such an image get its thumbnail all the same. It stays marked as not checked:
// nothing has scanned it.
func TestTheInstallationMayLetAnImageNobodyScannedGetAThumbnail(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	d.Scanner = nil
	d.UnscannedThumbnails = true
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	chart := upload(t, d, ada, acme, general.Id, "chart.png", picture(t))
	notes := upload(t, d, ada, acme, general.Id, "notes.txt", []byte("Hallo"))
	d.StartWorker(t)
	apptest.Eventually(t, "the thumbnail of an image nobody scanned", func() bool {
		return fileOf(t, d, ada, acme, chart.Id).Thumbnail != nil && fileOf(t, d, ada, acme, notes.Id).Status == openapi.Released
	})
	got := fileOf(t, d, ada, acme, chart.Id)
	if !got.Unscanned || got.Image == nil || got.Image.Width != 64 || got.Image.Height != 48 ||
		got.Thumbnail.Width != 64 || got.Thumbnail.Height != 48 {
		t.Errorf("the image is %+v, want it marked as not checked, 64 by 48 pixels, with a thumbnail as large", got)
	}
	// The switch is for images alone.
	if other := fileOf(t, d, ada, acme, notes.Id); !other.Unscanned || other.Thumbnail != nil || thumbnailJobs(t, d, notes.Id) != 0 {
		t.Errorf("the text file is %+v, want it marked as not checked and without a thumbnail", other)
	}
}

// The copy of a forwarded image follows the same rule at the moment it is copied: one released before the installation
// switched the thumbnails on has none to copy, and gets its own.
func TestTheCopyOfAForwardedImageNobodyScannedGetsAThumbnailOnlyWhereTheInstallationSaysSo(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	original := d.Say(t, ada, acme, general.Id, "the chart")
	unscannedPicture(t, d, acme, original)

	copied := func(service *chat.Service) openapi.File {
		t.Helper()
		sent := forward(t, d, ada, acme, general.Id, original.Id, "")
		job := &river.Job[chat.ForwardFilesArgs]{
			JobRow: &rivertype.JobRow{Attempt: 1, MaxAttempts: 10}, Args: chat.ForwardFilesArgs{SpaceID: acme.Id, MessageID: sent.Id},
		}
		if err := chat.NewForwardFilesWorker(service).Work(t.Context(), job); err != nil {
			t.Fatalf("copy the files of a forwarded message: %v", err)
		}
		files := shown(t, d, ada, acme, sent).Forwarded.Attachments
		if len(files) != 1 || files[0].Status != openapi.Released || !files[0].Unscanned {
			t.Fatalf("the copy carries %+v, want the image released and marked as not checked", files)
		}
		return files[0]
	}
	if n := thumbnailJobs(t, d, copied(d.Chat).Id); n != 0 {
		t.Errorf("%d jobs make a thumbnail of the copy of an image nobody checked", n)
	}
	allowing := chat.NewService(d.Tenants, d.Jobs, d.Deps.Public, d.Deps.Store)
	allowing.UnscannedThumbnails()
	if n := thumbnailJobs(t, d, copied(allowing).Id); n != 1 {
		t.Errorf("%d jobs make a thumbnail of the copy where the installation lets them, want 1", n)
	}
}

// The job that makes a thumbnail asks the installation once more: one queued while it let such images be decoded, and
// worked after it changed its mind, reads nothing.
func TestTheThumbnailJobOfAnImageNobodyScannedAsksTheInstallationAgain(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	chart := unscannedPicture(t, d, acme, d.Say(t, ada, acme, general.Id, "the chart"))

	work := func(service *chat.Service) {
		t.Helper()
		job := &river.Job[chat.FileThumbnailArgs]{JobRow: &rivertype.JobRow{}, Args: chat.FileThumbnailArgs{SpaceID: acme.Id, FileID: chart}}
		if err := chat.NewFileThumbnailWorker(service, nil).Work(t.Context(), job); err != nil {
			t.Fatalf("make the thumbnail: %v", err)
		}
	}
	work(d.Chat)
	if got := fileOf(t, d, ada, acme, chart); got.Thumbnail != nil || got.Image != nil {
		t.Errorf("without the word of the installation the image is %+v, want it without a thumbnail", got)
	}
	allowing := chat.NewService(d.Tenants, d.Jobs, d.Deps.Public, d.Deps.Store)
	allowing.UnscannedThumbnails()
	work(allowing)
	if got := fileOf(t, d, ada, acme, chart); got.Thumbnail == nil || got.Thumbnail.Width != 64 || got.Thumbnail.Height != 48 || !got.Unscanned {
		t.Errorf("with the word of the installation the image is %+v, want a thumbnail of 64 by 48 pixels on a file still marked as not checked", got)
	}
}
