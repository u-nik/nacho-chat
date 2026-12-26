//go:build integration

package api_test

import (
	"net/http"
	"slices"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func linkPath(space openapi.Space, conversation, link uuid.UUID, rest ...string) string {
	return conversationPath(space, conversation, append([]string{"/links/", link.String()}, rest...)...)
}

// addLink adds a link below the header of a conversation as who.
func (a *app) addLink(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, body object) openapi.ConversationLink {
	t.Helper()
	got := a.call(t, who, http.MethodPost, conversationPath(space, conversation, "/links"), body)
	link := into[openapi.ConversationLink](t, got, http.StatusCreated)
	if location, etag := got.header.Get("Location"), got.header.Get("ETag"); location != linkPath(space, conversation, link.Id) || etag != link.Etag {
		t.Errorf("Location = %q, ETag = %q, want the route and the state of the link", location, etag)
	}
	return link
}

func (a *app) links(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID) []openapi.ConversationLink {
	t.Helper()
	return into[openapi.ConversationLinkList](t, a.call(t, who, http.MethodGet, conversationPath(space, conversation, "/links"), nil), http.StatusOK).Items
}

// The routes of the links below the header of a conversation (docs/specification.md 3.33); the rules have their tests in
// internal/chat.
func TestTheRoutesOfALink(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)

	plan := a.addLink(t, ada, acme, general.Id, object{"title": "Plan", "url": "https://plan.example.com", "emoji": "📌"})
	wiki := a.addLink(t, ada, acme, general.Id, object{"title": "Wiki", "url": "https://wiki.example.com"})
	if got := a.links(t, bob, acme, general.Id); len(got) != 2 || got[0].Id != plan.Id || got[0].Emoji == nil || got[1].Emoji != nil {
		t.Errorf("links of the channel: %+v", got)
	}
	if got := a.call(t, ada, http.MethodPost, conversationPath(acme, general.Id, "/links"), object{"title": "x", "url": "javascript:alert(1)"}); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("a link that runs a script: status %d, body %q", got.status, got.body)
	}
	read := a.call(t, bob, http.MethodGet, linkPath(acme, general.Id, plan.Id), nil)
	if link := into[openapi.ConversationLink](t, read, http.StatusOK); link.Id != plan.Id || read.header.Get("ETag") != link.Etag {
		t.Errorf("one link: %+v with the ETag %q", link, read.header.Get("ETag"))
	}

	if got := a.call(t, bob, http.MethodPatch, linkPath(acme, general.Id, plan.Id), object{"title": "Board"}); !got.failed(t, http.StatusPreconditionRequired, "precondition_required") {
		t.Errorf("a change without If-Match: status %d, body %q", got.status, got.body)
	}
	saved := a.call(t, bob, http.MethodPatch, linkPath(acme, general.Id, plan.Id), object{"title": "Board"}, ifMatch(plan.Etag))
	if link := into[openapi.ConversationLink](t, saved, http.StatusOK); link.Title != "Board" || saved.header.Get("ETag") != link.Etag || link.Etag == plan.Etag {
		t.Errorf("the changed link: %+v with the ETag %q", link, saved.header.Get("ETag"))
	}
	if got := a.call(t, ada, http.MethodPatch, linkPath(acme, general.Id, plan.Id), object{"title": "Late"}, ifMatch(plan.Etag)); !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
		t.Errorf("a change based on an old state: status %d, body %q", got.status, got.body)
	}
	moved := into[openapi.ConversationLinkList](t, a.call(t, bob, http.MethodPut, linkPath(acme, general.Id, wiki.Id, "/position"), object{"position": 0}), http.StatusOK)
	if len(moved.Items) != 2 || moved.Items[0].Id != wiki.Id {
		t.Errorf("links after moving one: %+v", moved.Items)
	}
	if got := a.call(t, bob, http.MethodDelete, linkPath(acme, general.Id, plan.Id), nil); got.status != http.StatusNoContent {
		t.Errorf("remove: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, bob, http.MethodDelete, linkPath(acme, general.Id, plan.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("remove again: status %d, body %q", got.status, got.body)
	}

	// A guest has them like any member of the channel, and a bot with the scopes of the conversation.
	gus := a.person(t, "gus")
	side := a.channel(t, ada, acme, "side", nil)
	a.guest(t, ada, acme, gus, side.Id)
	a.addLink(t, gus, acme, side.Id, object{"title": "From a guest", "url": "https://guest.example.com"})
	if got := a.call(t, gus, http.MethodGet, conversationPath(acme, general.Id, "/links"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the links of a channel a guest does not see: status %d, body %q", got.status, got.body)
	}
	bot := a.bot(t, ada, acme, "Deploy")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	reads := a.token(t, ada, acme, bot.Id, "conversations:read").Secret
	writes := a.token(t, ada, acme, bot.Id, "conversations:write").Secret
	if got := a.asBot(t, reads, http.MethodGet, conversationPath(acme, general.Id, "/links"), nil); len(into[openapi.ConversationLinkList](t, got, http.StatusOK).Items) != 1 {
		t.Errorf("links as a bot reads them: %q", got.body)
	}
	body := object{"title": "Release", "url": "https://release.example.com"}
	if got := a.asBot(t, reads, http.MethodPost, conversationPath(acme, general.Id, "/links"), body); !got.failed(t, http.StatusForbidden, "insufficient_scope") {
		t.Errorf("a link of a token that only reads: status %d, body %q", got.status, got.body)
	}
	if link := into[openapi.ConversationLink](t, a.asBot(t, writes, http.MethodPost, conversationPath(acme, general.Id, "/links"), body), http.StatusCreated); link.CreatedBy != bot.Id {
		t.Errorf("a link of a bot: %+v", link)
	}
}

// Every route of a Space is closed to outsiders (isolation_integration_test.go); here a member of another Space aims at
// the links with what they know of their own and of the other one.
func TestAMemberOfAnotherSpaceReachesNoLink(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, eve := a.person(t, "ada"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	general, own := a.mainChannel(t, ada, acme), a.mainChannel(t, eve, globex)
	link := a.addLink(t, ada, acme, general.Id, object{"title": "Internal", "url": "https://internal.example.com"})
	add := object{"title": "Planted", "url": "https://planted.example.com"}

	before := a.fingerprint(t)
	for _, attempt := range []struct {
		method, path string
		body         any
	}{
		{http.MethodGet, conversationPath(acme, general.Id, "/links"), nil},
		{http.MethodPost, conversationPath(acme, general.Id, "/links"), add},
		{http.MethodGet, conversationPath(globex, general.Id, "/links"), nil},
		{http.MethodPost, conversationPath(globex, general.Id, "/links"), add},
		{http.MethodGet, linkPath(acme, general.Id, link.Id), nil},
		{http.MethodGet, linkPath(globex, general.Id, link.Id), nil},
		{http.MethodGet, linkPath(globex, own.Id, link.Id), nil},
		{http.MethodPatch, linkPath(acme, general.Id, link.Id), object{"title": "Taken over"}},
		{http.MethodPatch, linkPath(globex, own.Id, link.Id), object{"title": "Taken over"}},
		{http.MethodPut, linkPath(acme, general.Id, link.Id, "/position"), object{"position": 0}},
		{http.MethodPut, linkPath(globex, own.Id, link.Id, "/position"), object{"position": 0}},
		{http.MethodDelete, linkPath(acme, general.Id, link.Id), nil},
		{http.MethodDelete, linkPath(globex, own.Id, link.Id), nil},
	} {
		if got := a.call(t, eve, attempt.method, attempt.path, attempt.body, ifMatch(link.Etag)); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s %s from another space: status %d, body %q", attempt.method, attempt.path, got.status, got.body)
		}
	}
	if got := a.links(t, eve, globex, own.Id); len(got) != 0 {
		t.Errorf("the own conversation lists the other's links: %+v", got)
	}
	if after := a.fingerprint(t); after != before {
		t.Error("a member of another space changed something")
	}
}

func TestTheConversationHearsThatItsLinksChanged(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "member")
	side := a.channel(t, ada, acme, "side", nil)
	a.addTo(t, ada, acme, side.Id, bobMember.Id)
	l := a.startRealtime(t)
	adaTab, bobTab, cyTab := l.open(t, ada), l.open(t, bob), l.open(t, cy)
	// Whoever is not in the channel hears nothing, though it is public.
	heard := func(what string) {
		t.Helper()
		for _, b := range []*tab{adaTab, bobTab} {
			got := b.hears(t, "conversation-links.changed")[0]
			if got.SpaceID != acme.Id || got.ConversationID != side.Id || got.Message != nil || got.Name != "" {
				t.Errorf("%s: %s hears %+v, want one that carries nothing but where", what, b.who.name, got)
			}
		}
		l.quiet(t, adaTab, bobTab, cyTab)
	}
	plan := a.addLink(t, ada, acme, side.Id, object{"title": "Plan", "url": "https://plan.example.com"})
	heard("added")
	wiki := a.addLink(t, bob, acme, side.Id, object{"title": "Wiki", "url": "https://wiki.example.com"})
	heard("a second one added")
	into[openapi.ConversationLink](t, a.call(t, bob, http.MethodPatch, linkPath(acme, side.Id, plan.Id), object{"title": "Board"}, ifMatch(plan.Etag)), http.StatusOK)
	heard("changed")
	into[openapi.ConversationLinkList](t, a.call(t, ada, http.MethodPut, linkPath(acme, side.Id, wiki.Id, "/position"), object{"position": 0}), http.StatusOK)
	heard("moved")
	// Nothing different is no change: nobody hears of it.
	into[openapi.ConversationLinkList](t, a.call(t, ada, http.MethodPut, linkPath(acme, side.Id, wiki.Id, "/position"), object{"position": 0}), http.StatusOK)
	l.quiet(t, adaTab, bobTab, cyTab)
	if got := a.call(t, bob, http.MethodDelete, linkPath(acme, side.Id, plan.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	heard("removed")
}

// A file is in the list of its conversation from the moment the virus scan has cleared it, and the browser fetches it as
// on its message (docs/specification.md 3.33). What is in the list has its tests in internal/chat.
func TestAClearedFileIsInTheListOfItsConversation(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	a.join(t, ada, acme, bob, "member")
	side := a.channel(t, ada, acme, "side", nil)
	list := func(who *person, query string) []string {
		t.Helper()
		names := []string{}
		found := into[openapi.ConversationFileList](t, a.call(t, who, http.MethodGet, conversationPath(acme, side.Id, "/files", query), nil), http.StatusOK)
		for _, item := range found.Items {
			names = append(names, item.File.Name)
		}
		return names
	}
	notes := a.upload(t, ada, acme, side.Id, "notes.txt", []byte("the notes"))
	picture := a.upload(t, ada, acme, side.Id, "picture.png", pngOf(t, 40, 30))
	sent := a.sayWith(t, ada, acme, side.Id, "both", notes.Id, picture.Id)
	if got := list(ada, ""); len(got) != 0 {
		t.Errorf("files that wait for the scan are listed: %v", got)
	}
	a.startWorker(t)
	eventually(t, "both files cleared, the picture with its thumbnail", func() bool {
		files := a.history(t, ada, acme, side.Id, "")[0].Attachments
		return files[0].Status == openapi.Released && files[1].Thumbnail != nil
	})
	if got := list(ada, ""); !slices.Equal(got, []string{"notes.txt", "picture.png"}) {
		t.Errorf("files of the channel: %v", got)
	}
	found := into[openapi.ConversationFileList](t, a.call(t, ada, http.MethodGet, conversationPath(acme, side.Id, "/files?kind=image&query=PIC&limit=10"), nil), http.StatusOK)
	if len(found.Items) != 1 || found.Items[0].MessageId != sent.Id || found.Items[0].File.Thumbnail == nil || found.Items[0].File.Url == nil {
		t.Fatalf("the picture in the list: %+v", found.Items)
	}
	if _, body := a.download(t, ada, *found.Items[0].File.Url); len(body) == 0 {
		t.Error("the picture downloads as nothing")
	}
	if got := a.call(t, ada, http.MethodGet, conversationPath(acme, side.Id, "/files?kind=video"), nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("an unknown kind: status %d, body %q", got.status, got.body)
	}

	// As the history: who has not joined the public channel is refused, and in another Space nothing is there.
	if got := a.call(t, bob, http.MethodGet, conversationPath(acme, side.Id, "/files"), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("files of a channel one has not joined: status %d, body %q", got.status, got.body)
	}
	for _, path := range []string{conversationPath(acme, side.Id, "/files"), conversationPath(globex, side.Id, "/files")} {
		if got := a.call(t, eve, http.MethodGet, path, nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s from another space: status %d, body %q", path, got.status, got.body)
		}
	}
}
