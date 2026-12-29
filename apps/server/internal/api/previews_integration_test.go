//go:build integration

package api_test

import (
	"bytes"
	"context"
	"image"
	"net"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/outbound"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

// site is a web site of a test that worker may call: a server on loopback, which the guard lets through
// under the name localhost only, as an installation lets in a host of its own network. Every other name
// for it is refused like any address inside.
type site struct {
	server *httptest.Server
	port   string
	mu     sync.Mutex
	hits   map[string]int
}

const articlePage = `<!doctype html><html><head>
<title>Plain title</title>
<meta property="og:title" content="Nacho ships link previews">
<meta property="og:description" content="What a link leads to, fetched once by the server.">
<meta property="og:site_name" content="Example News">
<meta property="og:image" content="/card.png">
</head><body><p>Text</p></body></html>`

func (a *app) site(t *testing.T) *site {
	t.Helper()
	s := &site{hits: map[string]int{}}
	card := pngOf(t, 1200, 630)
	s.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		s.hits[r.URL.Path]++
		s.mu.Unlock()
		switch r.URL.Path {
		case "/article", "/again", "/elsewhere":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte(strings.Replace(articlePage, "Nacho ships link previews", "Page "+r.URL.Path, 1)))
		case "/plain":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte(`<html><head><meta name="description" content="not read"></head><body>Nothing</body></html>`))
		case "/heavy":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte(`<html><head><meta property="og:title" content="Heavy"><meta property="og:image" content="/heavy.png"></head></html>`))
		case "/heavy.png":
			// Over the 5 MiB a picture may have.
			_, _ = w.Write(append(card, bytes.Repeat([]byte{0}, 6<<20)...))
		case "/card.png":
			_, _ = w.Write(card)
		case "/inside":
			// Into the installation's own network, by another name for the same server.
			http.Redirect(w, r, "http://127.0.0.1:"+s.port+"/article", http.StatusFound)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(s.server.Close)
	_, port, err := net.SplitHostPort(s.server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	s.port = port
	a.Previews = outbound.New(outbound.Config{InternalHosts: []string{"localhost"}, ExtraPorts: []string{port}})
	return s
}

// url is the address of a page of the site.
func (s *site) url(path string) string {
	return "http://localhost:" + s.port + path
}

func (s *site) hitsOf(path string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.hits[path]
}

func previewsIn(message openapi.Message) []openapi.LinkPreview {
	if message.Previews == nil {
		return nil
	}
	return *message.Previews
}

func (a *app) message(t *testing.T, who *person, space openapi.Space, conversation, message uuid.UUID) openapi.Message {
	t.Helper()
	return into[openapi.Message](t, a.call(t, who, http.MethodGet, messagePath(space, conversation, message), nil), http.StatusOK)
}

// settled waits until no link of the message waits for its preview.
func (a *app) settled(t *testing.T, message uuid.UUID) {
	t.Helper()
	eventually(t, "the previews of the message", func() bool {
		return a.count(t, "select count(*) from link_previews where message_id = $1 and state = 'pending'", message) == 0
	})
}

func (a *app) previewStates(t *testing.T, message uuid.UUID) string {
	t.Helper()
	var states string
	err := a.Owner(t).QueryRow(t.Context(), "select coalesce(string_agg(state, ',' order by position), '') from link_previews where message_id = $1", message).Scan(&states)
	if err != nil {
		t.Fatal(err)
	}
	return states
}

func previewPath(space openapi.Space, conversation, message uuid.UUID, position string, rest ...string) string {
	return messagePath(space, conversation, message) + "/previews/" + position + strings.Join(rest, "")
}

// A link shows its preview for everybody in the conversation, without a reload: the page is fetched once,
// its picture goes through the code of thumbnails and comes from the object store after the check of
// who asks (docs/specification.md 3.20).
func TestALinkShowsItsPreviewForEveryoneInTheConversation(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	pages := a.site(t)
	ada, mia, eve := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	globex := a.space(t, eve, "globex")
	channel := a.mainChannel(t, ada, acme)
	live := a.startRealtime(t)
	miasTab := live.open(t, mia)

	sent := a.say(t, ada, acme, channel.Id, "Read [this]("+pages.url("/article")+") today")
	if len(previewsIn(sent)) != 0 {
		t.Fatalf("the preview is there before worker fetched it: %+v", previewsIn(sent))
	}
	miasTab.hears(t, "message.created")
	a.startWorker(t)
	updated := miasTab.hears(t, "message.updated")[0].Message
	previews := previewsIn(*updated)
	if len(previews) != 1 {
		t.Fatalf("the event carries %d previews, want 1", len(previews))
	}
	preview := previews[0]
	if preview.Position != 0 || preview.Url != pages.url("/article") || preview.Host != "localhost" ||
		preview.Title != "Page /article" || preview.Description != "What a link leads to, fetched once by the server." || preview.SiteName != "Example News" {
		t.Errorf("preview %+v", preview)
	}
	if updated.Revision <= sent.Revision {
		t.Errorf("revision %d after the preview, %d before", updated.Revision, sent.Revision)
	}
	if preview.Image == nil || preview.Image.Width != 720 || preview.Image.Height != 378 {
		t.Fatalf("picture %+v, want 720 × 378", preview.Image)
	}
	if shown := previewsIn(a.message(t, mia, acme, channel.Id, sent.Id)); len(shown) != 1 || !reflect.DeepEqual(shown[0], preview) {
		t.Errorf("the message as mia loads it shows %+v", shown)
	}
	response, picture := a.download(t, mia, preview.Image.Url)
	config, format, err := image.DecodeConfig(bytes.NewReader(picture))
	if err != nil || format != "jpeg" || config.Width != 720 || response.Header.Get("Content-Type") != "image/jpeg" {
		t.Errorf("the picture is %s %dpx as %q: %v", format, config.Width, response.Header.Get("Content-Type"), err)
	}
	if pages.hitsOf("/article") != 1 || pages.hitsOf("/card.png") != 1 {
		t.Errorf("the page was fetched %d times, its picture %d times", pages.hitsOf("/article"), pages.hitsOf("/card.png"))
	}

	// Another space learns nothing of it, not even that the picture exists.
	for _, path := range []string{preview.Image.Url, previewPath(acme, channel.Id, sent.Id, "0", "/image")} {
		if got := a.call(t, eve, http.MethodGet, path, nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s from another space: status %d", path, got.status)
		}
	}
	if got := a.call(t, eve, http.MethodGet, strings.Replace(preview.Image.Url, acme.Id.String(), globex.Id.String(), 1), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the picture through the own space: status %d", got.status)
	}
	if got := a.call(t, ada, http.MethodGet, previewPath(acme, channel.Id, sent.Id, "1", "/image"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the picture of a place without a link: status %d", got.status)
	}
}

// A page without the tags a preview reads, a page the guard refuses after a redirect, an address on a port
// outside the web and a page whose picture is too large: none of them shows more than it has.
func TestALinkThatYieldsNothingShowsNothing(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	pages := a.site(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	nothing := a.say(t, ada, acme, channel.Id, "<"+pages.url("/plain")+"> <"+pages.url("/inside")+"> <http://localhost:6379/x>")
	heavy := a.say(t, ada, acme, channel.Id, "<"+pages.url("/heavy")+">")
	a.startWorker(t)
	a.settled(t, nothing.Id)
	a.settled(t, heavy.Id)

	if states := a.previewStates(t, nothing.Id); states != "empty,empty,empty" {
		t.Errorf("states %q, want three empty ones", states)
	}
	if got := a.message(t, ada, acme, channel.Id, nothing.Id); len(previewsIn(got)) != 0 || got.Revision != nothing.Revision {
		t.Errorf("a message whose links yield nothing shows %+v at revision %d", previewsIn(got), got.Revision)
	}
	if pages.hitsOf("/article") != 0 {
		t.Error("the redirect into the own network reached its target")
	}
	shown := previewsIn(a.message(t, ada, acme, channel.Id, heavy.Id))
	if len(shown) != 1 || shown[0].Title != "Heavy" || shown[0].Image != nil {
		t.Errorf("a page with a picture over the limit shows %+v, want its title without the picture", shown)
	}
}

// Code is no link, and neither is the installation itself; only the first three different links count.
func TestOnlyTheFirstThreeLinksOutsideOfCodeGetAPreview(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	pages := a.site(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	text := "`<" + pages.url("/plain") + ">`\n```\n<" + pages.url("/plain") + ">\n```\n" +
		a.origin + "/s/acme <" + pages.url("/article") + "> <" + pages.url("/article") + "> <" + pages.url("/again") + "> <" +
		pages.url("/heavy") + "> <" + pages.url("/elsewhere") + ">"
	sent := a.say(t, ada, acme, channel.Id, text)
	a.startWorker(t)
	a.settled(t, sent.Id)
	var urls []string
	for _, preview := range previewsIn(a.message(t, ada, acme, channel.Id, sent.Id)) {
		urls = append(urls, preview.Url)
	}
	want := []string{pages.url("/article"), pages.url("/again"), pages.url("/heavy")}
	if strings.Join(urls, " ") != strings.Join(want, " ") {
		t.Errorf("previews of %q, want %q", urls, want)
	}
	if pages.hitsOf("/plain") != 0 || pages.hitsOf("/elsewhere") != 0 {
		t.Error("a link in code or after the third one was fetched")
	}
}

// Only whoever wrote the message removes a preview, and it stays removed, also when an edit keeps the link.
func TestOnlyTheAuthorRemovesAPreviewAndItStaysRemoved(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	pages := a.site(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	channel := a.mainChannel(t, ada, acme)
	sent := a.say(t, ada, acme, channel.Id, "<"+pages.url("/article")+">")
	a.startWorker(t)
	a.settled(t, sent.Id)
	ready := a.message(t, ada, acme, channel.Id, sent.Id)
	if len(previewsIn(ready)) != 1 {
		t.Fatalf("previews %+v", previewsIn(ready))
	}
	live := a.startRealtime(t)
	miasTab := live.open(t, mia)

	if got := a.call(t, mia, http.MethodDelete, previewPath(acme, channel.Id, sent.Id, "0"), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("removed by somebody else: status %d", got.status)
	}
	if got := a.call(t, ada, http.MethodDelete, previewPath(acme, channel.Id, sent.Id, "1"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("removing a place without a link: status %d", got.status)
	}
	if got := a.call(t, ada, http.MethodDelete, previewPath(acme, channel.Id, sent.Id, "3"), nil); got.status != http.StatusBadRequest {
		t.Errorf("removing a place there cannot be: status %d", got.status)
	}
	removed := into[openapi.Message](t, a.call(t, ada, http.MethodDelete, previewPath(acme, channel.Id, sent.Id, "0"), nil), http.StatusOK)
	if len(previewsIn(removed)) != 0 || removed.Revision <= ready.Revision {
		t.Errorf("after removing: previews %+v at revision %d, before %d", previewsIn(removed), removed.Revision, ready.Revision)
	}
	if heard := miasTab.hears(t, "message.updated")[0].Message; len(previewsIn(*heard)) != 0 || heard.Revision != removed.Revision {
		t.Errorf("mia hears %+v at revision %d", previewsIn(*heard), heard.Revision)
	}
	if n := a.count(t, "select count(*) from link_preview_images_removed where space_id = $1", acme.Id); n != 1 {
		t.Errorf("%d pictures noted for removal, want the one of the preview", n)
	}
	again := into[openapi.Message](t, a.call(t, ada, http.MethodDelete, previewPath(acme, channel.Id, sent.Id, "0"), nil), http.StatusOK)
	if again.Revision != removed.Revision {
		t.Error("removing again counted a new revision")
	}

	edited := into[openapi.Message](t, a.call(t, ada, http.MethodPatch, messagePath(acme, channel.Id, sent.Id),
		object{"body": "Still <" + pages.url("/article") + ">"}), http.StatusOK)
	a.settled(t, sent.Id)
	if len(previewsIn(edited)) != 0 || a.previewStates(t, sent.Id) != "removed" || pages.hitsOf("/article") != 1 {
		t.Errorf("after an edit that keeps the link: %+v, states %q, fetched %d times", previewsIn(edited), a.previewStates(t, sent.Id), pages.hitsOf("/article"))
	}

	deleted := a.say(t, ada, acme, channel.Id, "<"+pages.url("/article")+">")
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, channel.Id, deleted.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d", got.status)
	}
	if got := a.call(t, ada, http.MethodDelete, previewPath(acme, channel.Id, deleted.Id, "0"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("removing from a deleted message: status %d", got.status)
	}
}

// An edit drops the previews of links that are gone and fetches the new ones; what it keeps moves to the
// place of its link.
func TestAnEditDropsPreviewsOfLinksThatAreGoneAndFetchesNewOnes(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	pages := a.site(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	sent := a.say(t, ada, acme, channel.Id, "<"+pages.url("/article")+"> and <"+pages.url("/heavy")+">")
	a.startWorker(t)
	a.settled(t, sent.Id)
	a.call(t, ada, http.MethodPatch, messagePath(acme, channel.Id, sent.Id), object{"body": "<" + pages.url("/again") + "> and <" + pages.url("/heavy") + ">"})
	a.settled(t, sent.Id)
	shown := previewsIn(a.message(t, ada, acme, channel.Id, sent.Id))
	if len(shown) != 2 || shown[0].Url != pages.url("/again") || shown[0].Position != 0 || shown[1].Url != pages.url("/heavy") || shown[1].Position != 1 {
		t.Fatalf("after the edit: %+v", shown)
	}
	if pages.hitsOf("/heavy") != 1 || pages.hitsOf("/again") != 1 {
		t.Errorf("the kept link was fetched %d times, the new one %d times", pages.hitsOf("/heavy"), pages.hitsOf("/again"))
	}
	if n := a.count(t, "select count(*) from link_preview_images_removed where space_id = $1", acme.Id); n != 1 {
		t.Errorf("%d pictures noted for removal, want the one of the dropped link", n)
	}
}

// A Space can switch previews off: nothing is fetched any more, not even for links still waiting; what is
// shown stays. Switched on again, new links get theirs.
func TestASpaceCanSwitchPreviewsOff(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	pages := a.site(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	switchPreviews := func(on bool) {
		t.Helper()
		current := into[openapi.Space](t, a.call(t, ada, http.MethodGet, spacePath(acme), nil), http.StatusOK)
		changed := into[openapi.Space](t, a.call(t, ada, http.MethodPatch, spacePath(acme), object{"settings": object{"linkPreviews": on}}, ifMatch(current.Etag)), http.StatusOK)
		if changed.Settings.LinkPreviews != on {
			t.Fatalf("the setting is %v, want %v", changed.Settings.LinkPreviews, on)
		}
	}
	waiting := a.say(t, ada, acme, channel.Id, "<"+pages.url("/article")+">")
	switchPreviews(false)
	off := a.say(t, ada, acme, channel.Id, "<"+pages.url("/again")+">")
	a.startWorker(t)
	a.settled(t, waiting.Id)
	if a.previewStates(t, waiting.Id) != "empty" || a.previewStates(t, off.Id) != "" || pages.hitsOf("/article")+pages.hitsOf("/again") != 0 {
		t.Errorf("switched off: states %q and %q, %d fetches", a.previewStates(t, waiting.Id), a.previewStates(t, off.Id), pages.hitsOf("/article")+pages.hitsOf("/again"))
	}
	if n := a.audits(t, acme, "space.updated"); n != 1 {
		t.Errorf("%d audit entries for the change", n)
	}
	switchPreviews(true)
	on := a.say(t, ada, acme, channel.Id, "<"+pages.url("/elsewhere")+">")
	a.settled(t, on.Id)
	if shown := previewsIn(a.message(t, ada, acme, channel.Id, on.Id)); len(shown) != 1 {
		t.Errorf("switched on again: %+v", shown)
	}
}

// The same address in the same Space is fetched once a day; another Space fetches it for itself: a shared
// result would tell it what was posted elsewhere.
func TestTheSameAddressIsFetchedOncePerSpaceAndDay(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	pages := a.site(t)
	ada := a.person(t, "ada")
	acme, globex := a.space(t, ada, "acme"), a.space(t, ada, "globex")
	inAcme, inGlobex := a.mainChannel(t, ada, acme), a.mainChannel(t, ada, globex)
	a.startWorker(t)
	first := a.say(t, ada, acme, inAcme.Id, "<"+pages.url("/article")+">")
	a.settled(t, first.Id)
	second := a.say(t, ada, acme, inAcme.Id, "again <"+pages.url("/article")+">")
	a.settled(t, second.Id)
	if pages.hitsOf("/article") != 1 {
		t.Errorf("fetched %d times for two messages of one space", pages.hitsOf("/article"))
	}
	one, two := previewsIn(a.message(t, ada, acme, inAcme.Id, first.Id)), previewsIn(a.message(t, ada, acme, inAcme.Id, second.Id))
	if len(two) != 1 || two[0].Title != one[0].Title || two[0].Image == nil {
		t.Errorf("the second message shows %+v", two)
	}
	elsewhere := a.say(t, ada, globex, inGlobex.Id, "<"+pages.url("/article")+">")
	a.settled(t, elsewhere.Id)
	if pages.hitsOf("/article") != 2 {
		t.Errorf("fetched %d times after another space posted it, want 2", pages.hitsOf("/article"))
	}
	a.sql(t, "update link_previews set fetched_at = now() - interval '25 hours' where space_id = $1", acme.Id)
	later := a.say(t, ada, acme, inAcme.Id, "a day later <"+pages.url("/article")+">")
	a.settled(t, later.Id)
	if pages.hitsOf("/article") != 3 {
		t.Errorf("fetched %d times a day later, want 3", pages.hitsOf("/article"))
	}
}

// A Space fetches at most 60 pages a minute; what goes beyond waits for the next minute.
func TestASpaceFetchesAtMost60PagesAMinute(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	pages := a.site(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	a.sql(t, "insert into link_preview_budgets (space_id, window_start, used) values ($1, now(), $2)", acme.Id, chat.MaxPreviewFetchesPerMinute)
	sent := a.say(t, ada, acme, channel.Id, "<"+pages.url("/article")+">")
	a.startWorker(t)
	eventually(t, "the job to wait for the next minute", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'link_preview' and state = 'scheduled' and scheduled_at > now() + interval '30 seconds'") == 1
	})
	if a.previewStates(t, sent.Id) != "pending" || pages.hitsOf("/article") != 0 {
		t.Fatalf("over the budget: state %q, %d fetches", a.previewStates(t, sent.Id), pages.hitsOf("/article"))
	}
	// The next minute, without waiting for it.
	a.sql(t, "update link_preview_budgets set window_start = now() - interval '2 minutes' where space_id = $1", acme.Id)
	a.sql(t, "update river.river_job set state = 'available', scheduled_at = now() where kind = 'link_preview' and state = 'scheduled'")
	a.settled(t, sent.Id)
	if a.previewStates(t, sent.Id) != "ready" || pages.hitsOf("/article") != 1 {
		t.Errorf("in the next minute: state %q, %d fetches", a.previewStates(t, sent.Id), pages.hitsOf("/article"))
	}
}

// The pictures of previews go with their message, and their objects 30 days later, like files; a picture
// that another preview of the same address still shows stays.
func TestThePicturesOfPreviewsGoWithTheirMessage(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	pages := a.site(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	doomed := a.channel(t, ada, acme, "doomed", nil)
	a.startWorker(t)
	first := a.say(t, ada, acme, channel.Id, "<"+pages.url("/article")+">")
	a.settled(t, first.Id)
	second := a.say(t, ada, acme, channel.Id, "<"+pages.url("/article")+">")
	inChannel := a.say(t, ada, acme, doomed.Id, "<"+pages.url("/again")+">")
	a.settled(t, second.Id)
	a.settled(t, inChannel.Id)
	// A second message of the channel shows the same picture: the purge notes it once.
	again := a.say(t, ada, acme, doomed.Id, "once more <"+pages.url("/again")+">")
	a.settled(t, again.Id)
	var shared, channelKey string
	if err := a.Owner(t).QueryRow(t.Context(), "select image_key from link_previews where message_id = $1", first.Id).Scan(&shared); err != nil {
		t.Fatal(err)
	}
	if err := a.Owner(t).QueryRow(t.Context(), "select image_key from link_previews where message_id = $1", inChannel.Id).Scan(&channelKey); err != nil {
		t.Fatal(err)
	}
	if n := a.count(t, "select count(*) from link_previews where image_key = $1", shared); n != 2 || !a.stored(t, shared) {
		t.Fatalf("%d previews show the picture", n)
	}
	if n := a.count(t, "select count(*) from link_preview_images_removed"); n != 0 {
		t.Errorf("%d pictures noted for removal while every preview shows its picture", n)
	}

	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, channel.Id, first.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d", got.status)
	}
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, doomed.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete channel: status %d", got.status)
	}
	eventually(t, "the removal of the channel", func() bool {
		return a.count(t, "select count(*) from conversations where id = $1", doomed.Id) == 0
	})
	if n := a.count(t, "select count(*) from link_previews where message_id = any($1)", []uuid.UUID{first.Id, inChannel.Id, again.Id}); n != 0 {
		t.Errorf("%d previews outlive their message", n)
	}
	if n := a.count(t, "select count(*) from link_preview_images_removed where object_key = any($1)", []string{shared, channelKey}); n != 2 {
		t.Errorf("%d of the two pictures are noted for removal", n)
	}
	cleanup := func() {
		t.Helper()
		jobs, err := worker.NewInserter(a.database.Pool)
		if err != nil {
			t.Fatal(err)
		}
		inserted, err := jobs.Insert(context.Background(), chat.FileCleanupArgs{}, nil)
		if err != nil {
			t.Fatal(err)
		}
		eventually(t, "the cleanup", func() bool {
			return a.count(t, "select count(*) from river.river_job where id = $1 and state = 'completed'", inserted.Job.ID) == 1
		})
	}
	a.sql(t, "update link_preview_images_removed set removed_at = now() - interval '29 days'")
	cleanup()
	if !a.stored(t, shared) || !a.stored(t, channelKey) {
		t.Fatal("a picture removed 29 days ago is gone")
	}
	a.sql(t, "update link_preview_images_removed set removed_at = now() - interval '31 days'")
	cleanup()
	if !a.stored(t, shared) {
		t.Error("the picture the second message still shows is gone")
	}
	if a.stored(t, channelKey) {
		t.Error("the picture of the removed channel is still stored 31 days later")
	}
	if n := a.count(t, "select count(*) from link_preview_images_removed"); n != 0 {
		t.Errorf("%d notes are left after the cleanup", n)
	}
	// When the last preview that shows it goes, the picture is noted again, from now on: also where an older
	// note of it is still there, as of a preview that went a month ago.
	a.sql(t, "insert into link_preview_images_removed (space_id, object_key, removed_at) values ($1, $2, now() - interval '31 days')", acme.Id, shared)
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, channel.Id, second.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d", got.status)
	}
	if n := a.count(t, "select count(*) from link_preview_images_removed where object_key = $1 and removed_at > now() - interval '1 hour'", shared); n != 1 {
		t.Fatal("the picture is not noted anew when its last preview goes")
	}
	cleanup()
	if !a.stored(t, shared) {
		t.Error("the shared picture is gone the moment its last preview went")
	}
	a.sql(t, "update link_preview_images_removed set removed_at = now() - interval '31 days'")
	cleanup()
	if a.stored(t, shared) {
		t.Error("the shared picture is still stored 31 days after the last message that showed it went")
	}
}

// In an archived channel everything stays as it is, the previews too.
func TestAPreviewInAnArchivedChannelStays(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	pages := a.site(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	town := a.channel(t, ada, acme, "town", nil)
	sent := a.say(t, ada, acme, town.Id, "<"+pages.url("/article")+">")
	a.startWorker(t)
	a.settled(t, sent.Id)
	into[openapi.Conversation](t, a.patchChannel(t, ada, acme, a.conversation(t, ada, acme, town.Id), object{"archived": true}), http.StatusOK)
	if got := a.call(t, ada, http.MethodDelete, previewPath(acme, town.Id, sent.Id, "0"), nil); !got.failed(t, http.StatusConflict, "conversation_archived") {
		t.Errorf("removing a preview in an archived channel: status %d, body %q", got.status, got.body)
	}
	if shown := previewsIn(a.message(t, ada, acme, town.Id, sent.Id)); len(shown) != 1 {
		t.Errorf("the preview in the archived channel is %+v", shown)
	}
}

// A link whose job the queue gave up waits for good, until an edit that keeps the link brings it another.
func TestAnEditBringsALinkStillWaitingAnotherJob(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	pages := a.site(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	sent := a.say(t, ada, acme, channel.Id, "<"+pages.url("/article")+">")
	a.sql(t, "delete from river.river_job where kind = 'link_preview'")
	a.call(t, ada, http.MethodPatch, messagePath(acme, channel.Id, sent.Id), object{"body": "Now with words <" + pages.url("/article") + ">"})
	a.startWorker(t)
	a.settled(t, sent.Id)
	if states := a.previewStates(t, sent.Id); states != "ready" {
		t.Errorf("after the edit: %q", states)
	}
}

// A link that a job holds is left alone by a second job for the same message, also one queued by an edit
// that keeps the link: the page is fetched once. The second job comes back when the hold runs out, and if
// the first job has gone away by then (given up by the queue), it takes the link over.
func TestASecondJobLeavesALinkHeldByAnotherAlone(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	pages := a.site(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	sent := a.say(t, ada, acme, channel.Id, "<"+pages.url("/article")+">")
	// As if another job had just taken the link; the edit keeps it and queues a second job.
	a.sql(t, "update link_previews set claimed_by = -1, claimed_at = now() where message_id = $1", sent.Id)
	a.call(t, ada, http.MethodPatch, messagePath(acme, channel.Id, sent.Id), object{"body": "Read <" + pages.url("/article") + ">"})
	if n := a.count(t, "select count(*) from link_previews where message_id = $1 and claimed_by = -1", sent.Id); n != 1 {
		t.Fatal("the edit dropped the hold of the other job")
	}
	a.startWorker(t)
	eventually(t, "both jobs to wait for the hold to run out", func() bool {
		return a.count(t, `select count(*) from river.river_job
			where kind = 'link_preview' and state = 'scheduled' and scheduled_at > now() + interval '90 seconds'`) == 2
	})
	if a.previewStates(t, sent.Id) != "pending" || pages.hitsOf("/article") != 0 {
		t.Fatalf("a link another job holds: state %q, %d fetches", a.previewStates(t, sent.Id), pages.hitsOf("/article"))
	}
	// The holder is gone and its hold ran out; the jobs come back without waiting the two minutes here.
	a.sql(t, "update link_previews set claimed_at = now() - interval '3 minutes' where message_id = $1", sent.Id)
	a.sql(t, "update river.river_job set state = 'available', scheduled_at = now() where kind = 'link_preview' and state = 'scheduled'")
	// One of them takes the link over; the other finds it held or done, and fetches nothing.
	a.settled(t, sent.Id)
	if a.previewStates(t, sent.Id) != "ready" || pages.hitsOf("/article") != 1 {
		t.Errorf("after the holder went away: state %q, %d fetches", a.previewStates(t, sent.Id), pages.hitsOf("/article"))
	}
}

// The purge of a channel waits for a job that shows a picture on one of its messages at that moment, and
// notes that picture for removal as well: otherwise the object would stay until the Space goes.
func TestThePurgeOfAChannelWaitsForAPictureBeingShown(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	doomed := a.channel(t, ada, acme, "doomed", nil)
	sent := a.say(t, ada, acme, doomed.Id, "<https://example.com/a>")
	a.sql(t, "delete from river.river_job where kind = 'link_preview'")
	// The job has noted the picture before storing it, as it does.
	key := "spaces/" + acme.Id.String() + "/previews/0123456789abcdef0123456789abcdef-preview.jpg"
	a.sql(t, "insert into link_preview_images_removed (space_id, object_key) values ($1, $2)", acme.Id, key)
	// Its note transaction: it holds the message, shows the picture and drops the note, and has not
	// committed yet.
	ctx := t.Context()
	tx, err := a.database.Owner(t).Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	for _, step := range []struct {
		statement string
		args      []any
	}{
		{"select 1 from messages where id = $1 for update", []any{sent.Id}},
		{"update link_previews set state = 'ready', title = 'A page', fetched_at = now(), image_key = $2 where message_id = $1", []any{sent.Id, key}},
		{"delete from link_preview_images_removed where object_key = $1", []any{key}},
	} {
		if _, err := tx.Exec(ctx, step.statement, step.args...); err != nil {
			t.Fatalf("%s: %v", step.statement, err)
		}
	}
	var xid string
	if err := tx.QueryRow(ctx, "select pg_current_xact_id()::xid::text").Scan(&xid); err != nil {
		t.Fatal(err)
	}
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, doomed.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete channel: status %d, body %q", got.status, got.body)
	}
	a.startWorker(t)
	eventually(t, "the purge to wait for the job", func() bool {
		return a.count(t, "select count(*) from pg_locks where locktype = 'transactionid' and transactionid::text = $1 and not granted", xid) > 0
	})
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the removal of the channel", func() bool {
		return a.count(t, "select count(*) from conversations where id = $1", doomed.Id) == 0
	})
	if n := a.count(t, "select count(*) from link_preview_images_removed where object_key = $1", key); n != 1 {
		t.Error("the picture shown while the channel was purged is noted nowhere")
	}
}

// A message whose link is longer than a preview keeps once it is escaped is sent all the same, without a
// preview for that link.
func TestALinkTooLongForAPreviewDoesNotStopTheMessage(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	sent := a.say(t, ada, acme, channel.Id, "https://example.com/"+strings.Repeat("ä", 700))
	if a.previewStates(t, sent.Id) != "" {
		t.Errorf("states %q for a link that does not fit", a.previewStates(t, sent.Id))
	}
}
