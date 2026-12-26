//go:build integration

package api_test

import (
	"bytes"
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/playable/playabletest"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
)

// uploadMedia is upload for audio and video, of which the client says how long it plays and how large its picture is.
func (a *app) uploadMedia(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, name string, content []byte, said object) openapi.File {
	t.Helper()
	announced := into[openapi.FileUpload](t, a.call(t, who, http.MethodPost, conversationPath(space, conversation, "/files"),
		object{"name": name, "size": len(content), "media": said}), http.StatusCreated)
	if status := a.put(t, announced.Upload, content); status != http.StatusOK {
		t.Fatalf("upload of %s: status %d", name, status)
	}
	return into[openapi.File](t, a.call(t, who, http.MethodPut, filePath(space, announced.File.Id, "/completion"), nil), http.StatusOK)
}

// released waits until the scan has cleared a file and returns it as who sees it.
func (a *app) released(t *testing.T, who *person, space openapi.Space, file uuid.UUID) openapi.File {
	t.Helper()
	var shown openapi.File
	eventually(t, "the release", func() bool {
		shown = a.file(t, who, space, file)
		return shown.Status == openapi.Released
	})
	return shown
}

// part asks the object store for some bytes of a file, the way a player does that jumps.
func (a *app) part(t *testing.T, who *person, address, bytesOf string) (*http.Response, []byte) {
	t.Helper()
	redirect := a.call(t, who, http.MethodGet, address, nil)
	if redirect.status != http.StatusSeeOther {
		t.Fatalf("content: status %d, body %q, want a redirect", redirect.status, redirect.body)
	}
	request, err := http.NewRequestWithContext(t.Context(), http.MethodGet, redirect.header.Get("Location"), nil)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Range", "bytes="+bytesOf)
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatalf("download: %v", err)
	}
	defer func() { _ = response.Body.Close() }()
	body, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	return response, body
}

// Audio and video in the formats every browser plays are handed out to be played in place, in parts, with the type the
// server has recognized, and only once the scan has cleared them (docs/specification.md 3.11, 5.10).
func TestAClipIsPlayedInPlaceOnceItIsReleased(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	channel := a.mainChannel(t, ada, acme)

	type clip struct {
		name, mediaType string
		content         []byte
		said            object
		want            openapi.FileMedia
		id              uuid.UUID
	}
	duration, width, height := int64(4200), 1280, 720
	clips := []clip{
		{name: "voice.m4a", mediaType: "audio/mp4", content: playabletest.MP4("soun"), said: object{"durationMs": duration},
			want: openapi.FileMedia{Kind: openapi.MediaAudio, DurationMs: &duration}},
		{name: "clip.mp4", mediaType: "video/mp4", content: playabletest.MP4("vide", "soun"),
			said: object{"durationMs": duration, "width": width, "height": height},
			want: openapi.FileMedia{Kind: openapi.MediaVideo, DurationMs: &duration, Width: &width, Height: &height}},
		// What the client says about a picture does not make a video of a file that has none, nor does the name.
		{name: "voice.mp4", mediaType: "audio/webm", content: playabletest.WebM("webm", playabletest.Audio),
			said: object{"width": width, "height": height}, want: openapi.FileMedia{Kind: openapi.MediaAudio}},
		// Nothing was said, as by an older client or a bot.
		{name: "clip", mediaType: "video/webm", content: playabletest.WebM("webm", playabletest.Audio, playabletest.Video),
			want: openapi.FileMedia{Kind: openapi.MediaVideo}},
	}
	var attached []uuid.UUID
	for at := range clips {
		clip := &clips[at]
		var uploaded openapi.File
		if clip.said == nil {
			uploaded = a.upload(t, ada, acme, channel.Id, clip.name, clip.content)
		} else {
			uploaded = a.uploadMedia(t, ada, acme, channel.Id, clip.name, clip.content, clip.said)
		}
		clip.id = uploaded.Id
		attached = append(attached, uploaded.Id)
		if uploaded.MediaType != clip.mediaType {
			t.Errorf("%s: media type %q, want %q", clip.name, uploaded.MediaType, clip.mediaType)
		}
		if uploaded.Media != nil || uploaded.Url != nil {
			t.Errorf("%s: %+v can be played before the scan", clip.name, uploaded)
		}
	}
	a.sayWith(t, ada, acme, channel.Id, "listen", attached...)
	for _, clip := range clips {
		if got := a.call(t, mia, http.MethodGet, filePath(acme, clip.id, "/content"), nil); !got.failed(t, http.StatusConflict, "file_not_released") {
			t.Errorf("%s while it is being scanned: status %d, body %q", clip.name, got.status, got.body)
		}
	}

	a.startWorker(t)
	for _, clip := range clips {
		shown := a.released(t, mia, acme, clip.id)
		if shown.Media == nil || shown.Url == nil {
			t.Fatalf("%s: %+v, want it to be played", clip.name, shown)
		}
		if !sameMedia(*shown.Media, clip.want) || shown.Image != nil || shown.Thumbnail != nil {
			t.Errorf("%s: media %+v, want %+v", clip.name, *shown.Media, clip.want)
		}
		whole, body := a.download(t, mia, *shown.Url)
		if !bytes.Equal(body, clip.content) {
			t.Errorf("%s: %d bytes, want the %d uploaded ones", clip.name, len(body), len(clip.content))
		}
		size := strconv.Itoa(len(clip.content))
		some, body := a.part(t, mia, *shown.Url, "1000-1999")
		if some.StatusCode != http.StatusPartialContent || some.Header.Get("Content-Range") != "bytes 1000-1999/"+size || !bytes.Equal(body, clip.content[1000:2000]) {
			t.Errorf("%s: a part comes as %d %q with %d bytes", clip.name, some.StatusCode, some.Header.Get("Content-Range"), len(body))
		}
		saved, _ := a.download(t, mia, *shown.Url+"?download=true")
		if got := saved.Header; got.Get("Content-Type") != storage.UploadContentType || !strings.HasPrefix(got.Get("Content-Disposition"), "attachment;") {
			t.Errorf("%s to be saved comes as %q, %q, want a download", clip.name, got.Get("Content-Type"), got.Get("Content-Disposition"))
		}
		last, body := a.part(t, mia, *shown.Url, "4000-")
		if last.StatusCode != http.StatusPartialContent || !bytes.Equal(body, clip.content[4000:]) {
			t.Errorf("%s: the rest comes as %d with %d bytes", clip.name, last.StatusCode, len(body))
		}
		for _, response := range []*http.Response{whole, some, last} {
			if got := response.Header.Get("Content-Type"); got != clip.mediaType {
				t.Errorf("%s: Content-Type %q, want %q", clip.name, got, clip.mediaType)
			}
			if got := response.Header.Get("Content-Disposition"); !strings.HasPrefix(got, "inline") {
				t.Errorf("%s: Content-Disposition %q, want it played in place", clip.name, got)
			}
		}
	}
}

func sameMedia(got, want openapi.FileMedia) bool {
	return got.Kind == want.Kind && same(got.DurationMs, want.DurationMs) && same(got.Width, want.Width) && same(got.Height, want.Height)
}

func same[T comparable](a, b *T) bool {
	return a == b || (a != nil && b != nil && *a == *b)
}

// What the server does not recognize as audio or video is a download of plain bytes, whatever its name, its first bytes
// and the client say.
func TestWhatIsNoClipIsNotHandedOutInPlace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	page := []byte("<!doctype html><script>alert(1)</script>")
	said := object{"durationMs": 1000, "width": 640, "height": 480}
	files := map[string][]byte{
		"page.mp4":            page,
		"page behind MP4.mp4": append([]byte("\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom"), page...),
		"page behind WebM":    append([]byte("\x1a\x45\xdf\xa3"), page...),
		"film.webm":           playabletest.WebM("matroska", playabletest.Video),
		"subtitles.mp4":       playabletest.MP4("text"),
	}
	uploaded := map[string]uuid.UUID{}
	for name, content := range files {
		file := a.uploadMedia(t, ada, acme, channel.Id, name, content, said)
		uploaded[name] = file.Id
		if strings.HasPrefix(file.MediaType, "video/") || strings.HasPrefix(file.MediaType, "audio/") {
			t.Errorf("%s is taken for %s", name, file.MediaType)
		}
	}
	a.startWorker(t)
	for name, id := range uploaded {
		shown := a.released(t, ada, acme, id)
		if shown.Media != nil {
			t.Errorf("%s: %+v, want no player", name, *shown.Media)
		}
		response, body := a.download(t, ada, *shown.Url)
		if !bytes.Equal(body, files[name]) {
			t.Errorf("%s: %d bytes, want the %d uploaded ones", name, len(body), len(files[name]))
		}
		if got := response.Header.Get("Content-Type"); got != storage.UploadContentType {
			t.Errorf("%s: Content-Type %q", name, got)
		}
		if got := response.Header.Get("Content-Disposition"); !strings.HasPrefix(got, "attachment") {
			t.Errorf("%s: Content-Disposition %q, want a download", name, got)
		}
	}
}

// A clip is there for those who read its conversation, like every other file, and for nobody once it is blocked.
func TestAClipIsOnlyThereForThoseWhoReadItsConversation(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, eve := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	a.join(t, ada, acme, mia, "member")
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	clip := a.upload(t, ada, acme, secret.Id, "voice.m4a", playabletest.MP4("soun"))
	a.sayWith(t, ada, acme, secret.Id, "for us", clip.Id)
	a.startWorker(t)
	a.released(t, ada, acme, clip.Id)

	for _, test := range []struct {
		who   *person
		space openapi.Space
		why   string
	}{
		{mia, acme, "a member who does not read the channel"},
		{eve, acme, "somebody from another space"},
		{eve, globex, "somebody who asks their own space for it"},
	} {
		for _, path := range []string{"", "/content"} {
			if got := a.call(t, test.who, http.MethodGet, filePath(test.space, clip.Id, path), nil); !got.failed(t, http.StatusNotFound, "not_found") {
				t.Errorf("%s, %q: status %d, body %q", test.why, path, got.status, got.body)
			}
		}
	}

	// What the scan found something in is handed out to nobody, not even to whoever sent it.
	a.sql(t, "update files set status = 'blocked' where space_id = $1 and id = $2", acme.Id, clip.Id)
	if got := a.call(t, ada, http.MethodGet, filePath(acme, clip.Id, "/content"), nil); !got.failed(t, http.StatusConflict, "file_not_released") {
		t.Errorf("a blocked clip: status %d, body %q", got.status, got.body)
	}
	if shown := a.file(t, ada, acme, clip.Id); shown.Media != nil || shown.Url != nil {
		t.Errorf("a blocked clip is shown as %+v", shown)
	}
}

// What a client says about a clip is held to plausible bounds, and nothing is stored if it is outside.
func TestWhatIsSaidAboutAClipIsHeldToBounds(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	announce := func(said object) answer {
		return a.call(t, ada, http.MethodPost, conversationPath(acme, channel.Id, "/files"), object{"name": "clip.mp4", "size": 100, "media": said})
	}
	for _, test := range []struct {
		said  object
		field string
	}{
		{object{"durationMs": 0}, "media.durationMs"},
		{object{"durationMs": -5}, "media.durationMs"},
		{object{"durationMs": 24*60*60*1000 + 1}, "media.durationMs"},
		{object{"width": 0, "height": 720}, "media.width"},
		{object{"width": 1280, "height": 16385}, "media.height"},
		{object{"width": 1280}, "media.height"},
		{object{"height": 720}, "media.width"},
	} {
		if got := announce(test.said); !got.failed(t, http.StatusBadRequest, "invalid_request") || !strings.Contains(string(got.body), `"`+test.field+`"`) {
			t.Errorf("%v: status %d, body %q, want %s refused", test.said, got.status, got.body, test.field)
		}
	}
	if n := a.count(t, "select count(*) from files where space_id = $1", acme.Id); n != 0 {
		t.Errorf("%d files were announced all the same", n)
	}
	for _, said := range []object{{}, {"durationMs": 24 * 60 * 60 * 1000}, {"durationMs": 1, "width": 1, "height": 16384}} {
		if got := announce(said); got.status != http.StatusCreated {
			t.Errorf("%v: status %d, body %q", said, got.status, got.body)
		}
	}
}

// A forwarded clip is played where it was forwarded to, with what its client said about it.
func TestAForwardedClipIsPlayedInTheTarget(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	video := a.uploadMedia(t, ada, acme, secret.Id, "clip.mp4", playabletest.MP4("vide", "soun"), object{"durationMs": 4200, "width": 720, "height": 1280})
	audio := a.uploadMedia(t, ada, acme, secret.Id, "clip.webm", playabletest.WebM("webm", 2), object{"durationMs": 900})
	original := a.sayWith(t, ada, acme, secret.Id, "the demo", video.Id, audio.Id)
	a.released(t, ada, acme, video.Id)
	a.released(t, ada, acme, audio.Id)
	general := a.mainChannel(t, ada, acme)
	a.arrived(t, a.forward(t, ada, acme, general.Id, original.Id, "").Id)
	copied := a.lastOf(t, bob, acme, general.Id).Forwarded.Attachments
	long, short, width, height := int64(4200), int64(900), 720, 1280
	want := []openapi.FileMedia{
		{Kind: openapi.MediaVideo, DurationMs: &long, Width: &width, Height: &height},
		{Kind: openapi.MediaAudio, DurationMs: &short},
	}
	if len(copied) != len(want) {
		t.Fatalf("%d files went along, want %d", len(copied), len(want))
	}
	for i, file := range copied {
		if file.Media == nil || !sameMedia(*file.Media, want[i]) {
			t.Errorf("media of the copy of %s = %+v, want %+v", file.Name, file.Media, want[i])
		}
	}
	if response, _ := a.download(t, bob, *copied[0].Url); response.Header.Get("Content-Type") != "video/mp4" {
		t.Errorf("Content-Type of the copy = %q", response.Header.Get("Content-Type"))
	}
}

// A clip of a shared channel is played in the other space as well, with what its client said about it.
func TestAClipOfASharedChannelIsPlayedInBothSpaces(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	clip := a.uploadMedia(t, s.ada, s.acme, s.launch.Id, "clip.mp4", playabletest.MP4("vide", "soun"), object{"durationMs": 4200, "width": 720, "height": 1280})
	a.sayWith(t, s.ada, s.acme, s.launch.Id, "the demo", clip.Id)
	copied := a.copied(t, s.tim, s.globex, s.copy.Id, "the clip in globex", func(message openapi.Message) bool {
		return message.Body == "the demo" && len(message.Attachments) == 1 && message.Attachments[0].Status == openapi.Released
	}).Attachments[0]
	duration, width, height := int64(4200), 720, 1280
	want := openapi.FileMedia{Kind: openapi.MediaVideo, DurationMs: &duration, Width: &width, Height: &height}
	if copied.Media == nil || !sameMedia(*copied.Media, want) {
		t.Fatalf("media of the copy = %+v, want %+v", copied.Media, want)
	}
	if response, _ := a.download(t, s.tim, *copied.Url); response.Header.Get("Content-Type") != "video/mp4" {
		t.Errorf("Content-Type of the copy = %q", response.Header.Get("Content-Type"))
	}
}
