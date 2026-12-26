//go:build integration

package chat_test

import (
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
)

// The links below the header of a conversation (docs/specification.md 3.33). The routes have their tests in internal/api.

func addLink(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation uuid.UUID, title, url string) openapi.ConversationLink {
	t.Helper()
	link, err := d.Chat.CreateConversationLink(t.Context(), who.Principal(), space.Id, conversation, openapi.ConversationLinkCreate{Title: title, Url: url})
	if err != nil {
		t.Fatalf("%s adds the link %s: %v", who.Name, title, err)
	}
	return link
}

// linksOf returns the titles of the links of a conversation as who reads them, in their order.
func linksOf(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation uuid.UUID) []string {
	t.Helper()
	list, err := d.Chat.ListConversationLinks(t.Context(), who.Principal(), space.Id, conversation)
	if err != nil {
		t.Fatalf("%s reads the links: %v", who.Name, err)
	}
	return titles(list)
}

func titles(list openapi.ConversationLinkList) []string {
	found := []string{}
	for _, link := range list.Items {
		found = append(found, link.Title)
	}
	return found
}

func archive(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation uuid.UUID) {
	t.Helper()
	current, closed := d.Conversation(t, who, space, conversation), true
	if _, err := d.Chat.UpdateConversation(t.Context(), who.Principal(), space.Id, conversation, &current.Etag, openapi.ConversationUpdate{Archived: &closed}); err != nil {
		t.Fatalf("archive: %v", err)
	}
}

func TestEverybodyInAConversationKeepsItsLinks(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	jobs := d.Count(t, "select count(*) from river.river_job")

	if got := linksOf(t, d, bob, acme, general.Id); len(got) != 0 {
		t.Errorf("links of a new conversation: %v", got)
	}
	board := addLink(t, d, bob, acme, general.Id, "  Project board ", "https://board.example.com/42?view=all#week")
	if board.Title != "Project board" || board.Url != "https://board.example.com/42?view=all#week" || board.Emoji != nil || board.CreatedBy != bobMember.Id {
		t.Errorf("the new link: %+v", board)
	}
	addLink(t, d, ada, acme, general.Id, "Calendar", "http://calendar.example.com")
	wiki := addLink(t, d, ada, acme, general.Id, "Wiki", "https://wiki.example.com/start")
	if got := linksOf(t, d, bob, acme, general.Id); !slices.Equal(got, []string{"Project board", "Calendar", "Wiki"}) {
		t.Errorf("links in the order they were added: %v", got)
	}

	// Somebody else changes what Bob added, based on what they read; what the change does not name stays.
	emoji, title := "📌", "Board"
	changed, err := d.Chat.UpdateConversationLink(t.Context(), ada.Principal(), acme.Id, general.Id, board.Id, &board.Etag, openapi.ConversationLinkUpdate{Title: &title, Emoji: &emoji})
	if err != nil || changed.Title != "Board" || changed.Url != board.Url || changed.Emoji == nil || *changed.Emoji != "📌" || changed.CreatedBy != bobMember.Id || changed.Etag == board.Etag {
		t.Fatalf("the changed link: %+v, %v", changed, err)
	}
	if _, err := d.Chat.UpdateConversationLink(t.Context(), bob.Principal(), acme.Id, general.Id, board.Id, &board.Etag, openapi.ConversationLinkUpdate{Title: &title}); !apptest.Refused(err, apierror.CodePreconditionFailed) {
		t.Errorf("a change based on an old version: %v", err)
	}
	if _, err := d.Chat.UpdateConversationLink(t.Context(), bob.Principal(), acme.Id, general.Id, board.Id, nil, openapi.ConversationLinkUpdate{Title: &title}); !apptest.Refused(err, apierror.CodePreconditionRequired) {
		t.Errorf("a change that does not say what it is based on: %v", err)
	}
	if same, err := d.Chat.UpdateConversationLink(t.Context(), bob.Principal(), acme.Id, general.Id, board.Id, &changed.Etag, openapi.ConversationLinkUpdate{Title: &title}); err != nil || same.Etag != changed.Etag {
		t.Errorf("nothing different is no change: %+v, %v", same, err)
	}
	none := ""
	if plain, err := d.Chat.UpdateConversationLink(t.Context(), bob.Principal(), acme.Id, general.Id, board.Id, &changed.Etag, openapi.ConversationLinkUpdate{Emoji: &none}); err != nil || plain.Emoji != nil {
		t.Errorf("without its emoji: %+v, %v", plain, err)
	}

	// Moving counts the places without the link itself, and leaves its version alone.
	for _, move := range []struct {
		name     string
		position *int
		want     []string
	}{
		{"to the front", new(0), []string{"Wiki", "Board", "Calendar"}},
		{"to the second place", new(1), []string{"Board", "Wiki", "Calendar"}},
		{"to where it is", new(1), []string{"Board", "Wiki", "Calendar"}},
		{"beyond the end", new(99), []string{"Board", "Calendar", "Wiki"}},
		{"to the front again", new(0), []string{"Wiki", "Board", "Calendar"}},
		{"without a position", nil, []string{"Board", "Calendar", "Wiki"}},
	} {
		moved, err := d.Chat.PutConversationLinkPosition(t.Context(), bob.Principal(), acme.Id, general.Id, wiki.Id, move.position)
		if err != nil || !slices.Equal(titles(moved), move.want) || !slices.Equal(linksOf(t, d, ada, acme, general.Id), move.want) {
			t.Errorf("moved %s: %v, %v; want %v", move.name, titles(moved), err, move.want)
		}
	}
	if still, err := d.Chat.GetConversationLink(t.Context(), ada.Principal(), acme.Id, general.Id, wiki.Id); err != nil || still.Etag != wiki.Etag {
		t.Errorf("the moved link: %+v, %v", still, err)
	}
	if _, err := d.Chat.PutConversationLinkPosition(t.Context(), bob.Principal(), acme.Id, general.Id, wiki.Id, new(-1)); !apptest.Refused(err, apierror.CodeInvalidRequest, "position: invalid") {
		t.Errorf("moved in front of the first: %v", err)
	}

	// What is gone is gone for everybody, and the next one goes behind the rest.
	if err := d.Chat.DeleteConversationLink(t.Context(), ada.Principal(), acme.Id, general.Id, board.Id); err != nil {
		t.Fatalf("remove: %v", err)
	}
	if err := d.Chat.DeleteConversationLink(t.Context(), bob.Principal(), acme.Id, general.Id, board.Id); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("removing it again: %v", err)
	}
	addLink(t, d, bob, acme, general.Id, "Last", "https://last.example.com")
	if got := linksOf(t, d, ada, acme, general.Id); !slices.Equal(got, []string{"Calendar", "Wiki", "Last"}) {
		t.Errorf("links after removing one: %v", got)
	}

	// A link says nothing in the conversation and tells nobody.
	if n := d.Count(t, "select count(*) from messages where conversation_id = $1", general.Id); n != 0 {
		t.Errorf("%d messages after changing links", n)
	}
	if n := d.Count(t, "select count(*) from river.river_job"); n != jobs {
		t.Errorf("%d jobs after changing links, %d before", n, jobs)
	}
}

func TestALinkLeadsToAPageAndNowhereElse(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	link := addLink(t, d, ada, acme, general.Id, "Good", "HTTPS://example.com/a%20b")

	emoji := "📌📌"
	for name, refused := range map[string]struct {
		body openapi.ConversationLinkCreate
		want []string
	}{
		"a script":                   {openapi.ConversationLinkCreate{Title: "x", Url: "javascript:alert(1)"}, []string{"url: invalid"}},
		"a script in other case":     {openapi.ConversationLinkCreate{Title: "x", Url: " JavaScript:alert(1)"}, []string{"url: invalid"}},
		"a script behind a break":    {openapi.ConversationLinkCreate{Title: "x", Url: "java\nscript:alert(1)"}, []string{"url: invalid"}},
		"data":                       {openapi.ConversationLinkCreate{Title: "x", Url: "data:text/html,<script>alert(1)</script>"}, []string{"url: invalid"}},
		"a file":                     {openapi.ConversationLinkCreate{Title: "x", Url: "file:///etc/passwd"}, []string{"url: invalid"}},
		"an email address":           {openapi.ConversationLinkCreate{Title: "x", Url: "mailto:ada@example.com"}, []string{"url: invalid"}},
		"ftp":                        {openapi.ConversationLinkCreate{Title: "x", Url: "ftp://example.com/x"}, []string{"url: invalid"}},
		"no scheme":                  {openapi.ConversationLinkCreate{Title: "x", Url: "example.com"}, []string{"url: invalid"}},
		"only the start of a scheme": {openapi.ConversationLinkCreate{Title: "x", Url: "//example.com"}, []string{"url: invalid"}},
		"no host":                    {openapi.ConversationLinkCreate{Title: "x", Url: "https:///start"}, []string{"url: invalid"}},
		"a port without a host":      {openapi.ConversationLinkCreate{Title: "x", Url: "https://:443/"}, []string{"url: invalid"}},
		"an address without slashes": {openapi.ConversationLinkCreate{Title: "x", Url: "https:example.com"}, []string{"url: invalid"}},
		"sign-in details":            {openapi.ConversationLinkCreate{Title: "x", Url: "https://bank.example:secret@evil.example/"}, []string{"url: invalid"}},
		"a host with a backslash":    {openapi.ConversationLinkCreate{Title: "x", Url: `https://evil.example\.bank.example/`}, []string{"url: invalid"}},
		"nothing":                    {openapi.ConversationLinkCreate{Title: " ", Url: ""}, []string{"title: required", "url: required"}},
		"too long": {openapi.ConversationLinkCreate{Title: strings.Repeat("ä", chat.MaxLinkTitleLength+1), Url: "https://example.com/" + strings.Repeat("a", chat.MaxLinkURLLength)},
			[]string{"title: too_long", "url: too_long"}},
		"two emoji": {openapi.ConversationLinkCreate{Title: "x", Url: "https://example.com", Emoji: &emoji}, []string{"emoji: invalid"}},
	} {
		if _, err := d.Chat.CreateConversationLink(t.Context(), ada.Principal(), acme.Id, general.Id, refused.body); !apptest.Refused(err, apierror.CodeInvalidRequest, refused.want...) {
			t.Errorf("%s: %v, want %v", name, err, refused.want)
		}
		update := openapi.ConversationLinkUpdate{Title: &refused.body.Title, Url: &refused.body.Url, Emoji: refused.body.Emoji}
		if _, err := d.Chat.UpdateConversationLink(t.Context(), ada.Principal(), acme.Id, general.Id, link.Id, &link.Etag, update); !apptest.Refused(err, apierror.CodeInvalidRequest, refused.want...) {
			t.Errorf("changed to %s: %v, want %v", name, err, refused.want)
		}
	}
	for _, good := range []string{"http://localhost:3000/x", "https://münchen.example/straße", "https://[2001:db8::1]/", "https://example.com/?next=javascript:alert(1)"} {
		addLink(t, d, ada, acme, general.Id, strings.Repeat("ä", chat.MaxLinkTitleLength), good)
	}
	if n := d.Count(t, "select count(*) from conversation_links"); n != 5 {
		t.Errorf("%d links stored, want the 5 good ones", n)
	}
}

func TestLinksBelongToThoseWhoMayWriteInTheConversation(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	d.Join(t, ada, acme, cy)
	side := d.Channel(t, ada, acme, "side")
	link := addLink(t, d, ada, acme, side.Id, "Plan", "https://plan.example.com")
	hidden := true
	secret, err := d.Chat.CreateChannel(t.Context(), ada.Principal(), acme.Id, openapi.ChannelCreate{Name: "secret", Private: &hidden})
	if err != nil {
		t.Fatal(err)
	}
	inside := addLink(t, d, ada, acme, secret.Id, "Inside", "https://inside.example.com")

	// attempts are all calls on the links of a conversation.
	attempts := func(who *apptest.Person, conversation uuid.UUID, link openapi.ConversationLink) map[string]error {
		title := "Taken over"
		_, list := d.Chat.ListConversationLinks(t.Context(), who.Principal(), acme.Id, conversation)
		_, get := d.Chat.GetConversationLink(t.Context(), who.Principal(), acme.Id, conversation, link.Id)
		_, create := d.Chat.CreateConversationLink(t.Context(), who.Principal(), acme.Id, conversation, openapi.ConversationLinkCreate{Title: "x", Url: "https://example.com"})
		_, update := d.Chat.UpdateConversationLink(t.Context(), who.Principal(), acme.Id, conversation, link.Id, &link.Etag, openapi.ConversationLinkUpdate{Title: &title})
		_, move := d.Chat.PutConversationLinkPosition(t.Context(), who.Principal(), acme.Id, conversation, link.Id, new(0))
		remove := d.Chat.DeleteConversationLink(t.Context(), who.Principal(), acme.Id, conversation, link.Id)
		return map[string]error{"list": list, "get": get, "create": create, "update": update, "move": move, "remove": remove}
	}
	for name, err := range attempts(bob, side.Id, link) {
		if !apptest.Refused(err, apierror.CodeForbidden) {
			t.Errorf("%s in a public channel one has not joined: %v", name, err)
		}
	}
	for name, err := range attempts(bob, secret.Id, inside) {
		if !apptest.Refused(err, apierror.CodeNotFound) {
			t.Errorf("%s in a private channel of others: %v", name, err)
		}
	}
	// A link is found only under its own conversation.
	general := d.MainChannel(t, ada, acme)
	for name, err := range attempts(ada, general.Id, link) {
		if name != "list" && name != "create" && !apptest.Refused(err, apierror.CodeNotFound) {
			t.Errorf("%s of a link under another conversation: %v", name, err)
		}
	}

	// In a direct message, both sides change them; nobody else sees them.
	direct, _, err := d.Chat.OpenDirectConversation(t.Context(), ada.Principal(), acme.Id, openapi.DirectConversationOpen{MemberIds: []uuid.UUID{bobMember.Id}})
	if err != nil {
		t.Fatal(err)
	}
	shared := addLink(t, d, ada, acme, direct.Id, "Ours", "https://ours.example.com")
	for name, err := range attempts(cy, direct.Id, shared) {
		if !apptest.Refused(err, apierror.CodeNotFound) {
			t.Errorf("%s in a direct message of others: %v", name, err)
		}
	}
	for name, err := range attempts(bob, direct.Id, shared) {
		if err != nil {
			t.Errorf("%s in one's own direct message: %v", name, err)
		}
	}

	// An archived channel keeps its links as they are, and its members go on reading them.
	archive(t, d, ada, acme, side.Id)
	for name, err := range attempts(ada, side.Id, link) {
		if reads := name == "list" || name == "get"; reads && err != nil || !reads && !apptest.Refused(err, apierror.CodeConversationArchived) {
			t.Errorf("%s in an archived channel: %v", name, err)
		}
	}
	if got := linksOf(t, d, ada, acme, side.Id); !slices.Equal(got, []string{"Plan"}) {
		t.Errorf("links of an archived channel: %v", got)
	}
}

func TestAConversationHasAtMostTwentyFiveLinks(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	general, side := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "side")
	for i := range chat.MaxLinksPerConversation - 1 {
		addLink(t, d, ada, acme, general.Id, fmt.Sprintf("Link %d", i), "https://example.com")
	}
	// Two add the last one at once: one gets it, the other hears of the limit, which is counted under the lock of the
	// conversation.
	for round := range 8 {
		links, failures := make([]openapi.ConversationLink, 2), make([]error, 2)
		var wg sync.WaitGroup
		for i, who := range []*apptest.Person{ada, bob} {
			wg.Go(func() {
				links[i], failures[i] = d.Chat.CreateConversationLink(t.Context(), who.Principal(), acme.Id, general.Id, openapi.ConversationLinkCreate{Title: who.Name, Url: "https://example.com"})
			})
		}
		wg.Wait()
		won := slices.Index(failures, nil)
		if won < 0 || !apptest.Refused(failures[1-won], apierror.CodeLimitReached) {
			t.Fatalf("round %d: %v", round, failures)
		}
		if n := d.Count(t, "select count(*) from conversation_links where conversation_id = $1", general.Id); n != chat.MaxLinksPerConversation {
			t.Fatalf("round %d: %d links, want %d", round, n, chat.MaxLinksPerConversation)
		}
		if err := d.Chat.DeleteConversationLink(t.Context(), ada.Principal(), acme.Id, general.Id, links[won].Id); err != nil {
			t.Fatalf("round %d: remove: %v", round, err)
		}
	}
	// Another conversation counts on its own.
	addLink(t, d, ada, acme, side.Id, "Elsewhere", "https://example.com")
}
