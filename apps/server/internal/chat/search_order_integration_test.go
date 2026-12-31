//go:build integration

package chat_test

import (
	"encoding/base64"
	"fmt"
	"slices"
	"testing"

	"github.com/google/uuid"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// The order by relevance and the filters for links and replies (docs/specification.md 3.12, 5.11). What the search finds
// at all, and the other filters, have their tests in internal/api.

// searching is a search of who, for words, before it is asked.
type searching struct {
	who    *apptest.Person
	space  openapi.Space
	words  string
	filter chat.SearchFilter
	sort   openapi.SearchSort
}

// page returns a page of the search.
func (s searching) page(t *testing.T, d *apptest.Domain, cursor *string, size int) openapi.SearchResultList {
	t.Helper()
	d.Index(t)
	list, err := d.Chat.SearchMessages(t.Context(), s.who.Principal(), s.space.Id, s.words, s.filter, &s.sort, cursor, &size)
	if err != nil {
		t.Fatalf("%s searches %q: %v", s.who.Name, s.words, err)
	}
	if len(list.Items) > size {
		t.Fatalf("a page of %d hits, want at most %d", len(list.Items), size)
	}
	return list
}

// all returns the hits of every page, and whether the search says that there are more than it lists.
func (s searching) all(t *testing.T, d *apptest.Domain, size int) ([]openapi.Message, bool) {
	t.Helper()
	list := s.page(t, d, nil, size)
	truncated := list.Truncated
	var found []openapi.Message
	for {
		for _, hit := range list.Items {
			found = append(found, hit.Message)
		}
		if list.Truncated != truncated {
			t.Errorf("the page after %d hits says truncated = %t, the first one said %t", len(found), list.Truncated, truncated)
		}
		if list.NextCursor == nil {
			return found, truncated
		}
		if len(list.Items) != size {
			t.Fatalf("a page of %d hits and a cursor", len(list.Items))
		}
		list = s.page(t, d, list.NextCursor, size)
	}
}

func textsOf(messages []openapi.Message) []string {
	texts := make([]string, len(messages))
	for i, message := range messages {
		texts[i] = message.Body
	}
	return texts
}

func idsOf(messages []openapi.Message) []uuid.UUID {
	ids := make([]uuid.UUID, len(messages))
	for i, message := range messages {
		ids[i] = message.Id
	}
	return ids
}

// wrote stores the messages number first to last of who with the same text, faster than saying them. A message with a
// higher number is newer, in whichever conversation and however long the test takes in between, and what somebody says in
// the test is newer than all of them.
func wrote(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation uuid.UUID, text string, first, last int) {
	t.Helper()
	d.SQL(t, `
		with stored as (
			insert into messages (space_id, id, conversation_id, seq, author_id, client_id, body, search_indexed, created_at)
			select $1, (lpad(to_hex(i), 12, '0') || substr(md5(i::text), 13))::uuid, $2, 1000000 + i,
			       (select id from memberships where space_id = $1 and account_id = $3), gen_random_uuid(), $4, true,
			       (select created_at from spaces where id = $1) - interval '1 day' + i * interval '1 second'
			from generate_series($5::integer, $6::integer) i
			returning space_id, id, body)
		insert into message_search (space_id, message_id, search, has_link)
		select space_id, id, to_tsvector('english', body), false from stored`,
		space.Id, conversation, who.AccountID, text, first, last)
	// What PostgreSQL chooses a plan by; autovacuum gathers it in a real installation.
	d.SQL(t, "analyze messages, message_search")
}

// encoded is a cursor that holds this position.
func encoded(position string) *string {
	return new(base64.RawURLEncoding.EncodeToString([]byte(position)))
}

func reply(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, root openapi.Message, text string, alsoInConversation bool) openapi.Message {
	t.Helper()
	message, _, err := d.Chat.CreateReply(t.Context(), who.Principal(), space.Id, root.ConversationId, root.Id,
		openapi.ReplyCreate{ClientId: uuid.New(), Body: text, AlsoInConversation: &alsoInConversation})
	if err != nil {
		t.Fatalf("%s replies %q: %v", who.Name, text, err)
	}
	return message
}

func theMostRelevantHitsComeFirst(t *testing.T, d *apptest.Domain) {
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	const (
		about   = "The budget: next year's budget is this year's budget and a bit"
		lunch   = "Lunch is not in the budget"
		asks    = "Who knows the budget?"
		answers = "Ask Bob about the budget"
	)
	thorough := d.Say(t, ada, acme, general.Id, about)
	for _, text := range []string{lunch, asks, answers} {
		d.Say(t, ada, acme, general.Id, text)
	}
	d.Say(t, ada, acme, general.Id, "Nothing about money")

	newest := searching{who: ada, space: acme, words: "budget", sort: openapi.Newest}
	if got, truncated := newest.all(t, d, 2); !slices.Equal(textsOf(got), []string{answers, asks, lunch, about}) || truncated {
		t.Errorf("by time ada finds %q, truncated %t", textsOf(got), truncated)
	}
	// The older message says it three times. The others match equally well, so the newest of them comes first.
	relevant := newest
	relevant.sort = openapi.Relevance
	want := []string{about, answers, asks, lunch}
	first, truncated := relevant.all(t, d, 50)
	if !slices.Equal(textsOf(first), want) || truncated {
		t.Errorf("by relevance ada finds %q, truncated %t, want %q", textsOf(first), truncated, want)
	}
	// The same again, and page by page.
	for _, size := range []int{50, 1, 2, 3, 4} {
		if again, _ := relevant.all(t, d, size); !slices.Equal(idsOf(again), idsOf(first)) {
			t.Errorf("in pages of %d ada finds %q, want the same order as before", size, textsOf(again))
		}
	}
	// Without a word about the order, the newest come first.
	list, err := d.Chat.SearchMessages(t.Context(), ada.Principal(), acme.Id, "budget", chat.SearchFilter{}, nil, nil, nil)
	if err != nil || list.Items[0].Message.Body != answers {
		t.Errorf("without an order ada finds %+v, %v", list.Items, err)
	}

	// The better match keeps its place for about a year and loses it to newer ones after that.
	for days, want := range map[int][]string{
		365: {about, answers, asks, lunch},
		730: {answers, asks, lunch, about},
	} {
		d.SQL(t, "update messages set created_at = now() - $2 * interval '1 day' where id = $1", thorough.Id, days)
		if got, _ := relevant.all(t, d, 50); !slices.Equal(textsOf(got), want) {
			t.Errorf("%d days later ada finds %q, want %q", days, textsOf(got), want)
		}
	}

	// Of several words, close together counts for more than far apart.
	d.Say(t, ada, acme, general.Id, "The holiday plan is ready")
	d.Say(t, ada, acme, general.Id, "The plan is that whoever is back from a holiday tells the others")
	apart := searching{who: ada, space: acme, words: "holiday plan", sort: openapi.Relevance}
	if got, _ := apart.all(t, d, 50); len(got) != 2 || got[0].Body != "The holiday plan is ready" {
		t.Errorf("for two words ada finds %q", textsOf(got))
	}
	// Words that are only excluded give no rank: the newest first.
	without := searching{who: ada, space: acme, words: "-budget", sort: openapi.Relevance}
	want = []string{"The plan is that whoever is back from a holiday tells the others", "The holiday plan is ready", "Nothing about money"}
	if got, _ := without.all(t, d, 50); !slices.Equal(textsOf(got), want) {
		t.Errorf("without a word ada finds %q, want %q", textsOf(got), want)
	}
}

// What somebody may not read moves nothing in what they find and is not counted: neither in the order nor in the notice
// that there are more hits than were ranked.
func whatSomebodyMayNotReadDoesNotShowInTheRankedList(t *testing.T, d *apptest.Domain) {
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	hidden, err := d.Chat.CreateChannel(t.Context(), ada.Principal(), acme.Id, openapi.ChannelCreate{Name: "hidden", Private: new(true)})
	if err != nil {
		t.Fatal(err)
	}
	// Bob may read exactly as many as are ranked.
	const most = chat.MaxRankedSearchResults
	wrote(t, d, ada, acme, general.Id, "the budget", 1001, 1000+most-1)
	d.Say(t, ada, acme, general.Id, "budget, budget, budget")

	bobs := searching{who: bob, space: acme, words: "budget", sort: openapi.Relevance}
	before, truncated := bobs.all(t, d, 100)
	if len(before) != most || truncated || before[0].Body != "budget, budget, budget" {
		t.Fatalf("bob finds %d messages, truncated %t, the first %q; want %d and all of them", len(before), truncated, before[0].Body, most)
	}
	// Better matches, older and newer than his, in a channel he does not belong to.
	wrote(t, d, ada, acme, hidden.Id, "budget of the budget, a budget", 1, 600)
	wrote(t, d, ada, acme, hidden.Id, "budget of the budget, a budget", 2001, 2600)
	after, truncated := bobs.all(t, d, 100)
	if truncated || !slices.Equal(idsOf(after), idsOf(before)) {
		t.Errorf("after messages bob may not read he finds %d messages, truncated %t; want the same as before", len(after), truncated)
	}
	// Whoever may read them finds them, and hears that there are more.
	adas := bobs
	adas.who = ada
	if got, truncated := adas.all(t, d, 100); len(got) != most || !truncated || got[1].ConversationId != hidden.Id {
		t.Errorf("ada finds %d messages, truncated %t, the second in %s", len(got), truncated, got[1].ConversationId)
	}

	// One more he may read, older than all: there are more than were ranked, and the oldest is the one left out. The search
	// engine ranks all of them: there it is the first.
	wrote(t, d, ada, acme, general.Id, "budget budget budget budget budget", 900, 900)
	got, truncated := bobs.all(t, d, 100)
	want := idsOf(before)
	if d.Deps.SearchEngine != nil {
		if len(got) == 0 || got[0].Body != "budget budget budget budget budget" {
			t.Fatalf("with one more bob finds %d messages with the search engine, not the oldest first", len(got))
		}
		want = append([]uuid.UUID{got[0].Id}, want[:most-1]...)
	}
	if !truncated || !slices.Equal(idsOf(got), want) {
		t.Errorf("with one more bob finds %d messages, truncated %t; want the best %d and the notice", len(got), truncated, most)
	}
	// A filter comes before the choice of the latest ones: it finds what they left out, and all there is.
	bobs.filter.Until = &before[len(before)-1].CreatedAt
	if got, truncated := bobs.all(t, d, 100); len(got) != 1 || truncated {
		t.Errorf("before the others bob finds %d messages, truncated %t; want one", len(got), truncated)
	}
	// The order of time leads to all of them, without a notice.
	bobs = searching{who: bob, space: acme, words: "budget", sort: openapi.Newest}
	if got, truncated := bobs.all(t, d, 100); len(got) != most+1 || truncated {
		t.Errorf("by time bob finds %d messages, truncated %t; want %d", len(got), truncated, most+1)
	}
}

// Somebody is taken out of a channel between the statement that finds the messages and the one that reads them: what is
// said there from then on is not theirs to read, not even the new text of a message they had found.
func TestTheHitsOfAPageAreReadOnlyByWhoStillBelongsThere(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	general, town := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "town")
	d.SQL(t, "insert into conversation_members (space_id, conversation_id, member_id) values ($1, $2, $3)", acme.Id, town.Id, bobMember.Id)
	kept, lost := d.Say(t, ada, acme, general.Id, "budget"), d.Say(t, ada, acme, town.Id, "budget")
	reads := func(when string, want ...uuid.UUID) {
		t.Helper()
		var got []uuid.UUID
		err := d.Tenants.InSpace(t.Context(), bob.Principal(), acme.Id, tenant.Live, func(scope *tenant.Scope) error {
			rows, err := scope.Queries.ListSearchHits(t.Context(), dbgen.ListSearchHitsParams{
				SearchLanguage: scope.Space.SearchLanguage, Query: "budget", MarkStart: "<", MarkEnd: ">",
				MemberID: scope.Member.ID, SpaceID: acme.Id, Ids: []uuid.UUID{lost.Id, kept.Id},
			})
			for _, row := range rows {
				got = append(got, row.Message.ID)
			}
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(got, want) {
			t.Errorf("%s bob reads %v, want %v", when, got, want)
		}
	}
	reads("as a member of both", lost.Id, kept.Id)
	d.SQL(t, "delete from conversation_members where conversation_id = $1 and member_id = $2", town.Id, bobMember.Id)
	reads("taken out of one", kept.Id)
}

// The pages of the ranked list belong to the search somebody began: what is written in between, however well it matches,
// neither repeats a hit nor hides one.
func aRankedListStaysAsItWasWhileSomebodyPages(t *testing.T, d *apptest.Domain) {
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	var said []openapi.Message
	for i := range 5 {
		said = append(said, d.Say(t, ada, acme, general.Id, fmt.Sprintf("budget %d", i)))
	}
	search := searching{who: ada, space: acme, words: "budget", sort: openapi.Relevance}
	first := search.page(t, d, nil, 2)
	d.Say(t, ada, acme, general.Id, "budget budget budget")
	second := search.page(t, d, first.NextCursor, 2)
	d.Say(t, ada, acme, general.Id, "budget and budget")
	third := search.page(t, d, second.NextCursor, 2)
	var got []uuid.UUID
	for _, hit := range slices.Concat(first.Items, second.Items, third.Items) {
		got = append(got, hit.Message.Id)
	}
	slices.Reverse(said)
	if !slices.Equal(got, idsOf(said)) || third.NextCursor != nil {
		t.Errorf("the pages hold %v, want %v and nothing after them", got, idsOf(said))
	}
	// Whoever searches again finds them.
	if again, _ := search.all(t, d, 50); len(again) != 7 || again[0].Body != "budget budget budget" {
		t.Errorf("a new search finds %q", textsOf(again))
	}
	// A place behind which nothing is left is the end, not an error.
	for _, message := range said {
		if err := d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, general.Id, message.Id); err != nil {
			t.Fatal(err)
		}
	}
	if rest := search.page(t, d, second.NextCursor, 2); len(rest.Items) != 0 || rest.NextCursor != nil {
		t.Errorf("behind the last hit there are %+v", rest)
	}

	// A cursor belongs to the order it came with, and names a place as a whole.
	newest := search
	newest.sort = openapi.Newest
	size := 1
	byTime := newest.page(t, d, nil, size).NextCursor
	for name, tc := range map[string]struct {
		sort   openapi.SearchSort
		cursor *string
	}{
		"of the ranked list, by time":        {openapi.Newest, first.NextCursor},
		"of the order of time, by relevance": {openapi.Relevance, byTime},
		"an empty place, by relevance":       {openapi.Relevance, new("e30")},
		"an empty place, by time":            {openapi.Newest, new("e30")},
		"without the last hit":               {openapi.Relevance, encoded(`{"r":1,"n":"` + said[0].Id.String() + `"}`)},
		"without the newest hit":             {openapi.Relevance, encoded(`{"r":1,"m":"` + said[0].Id.String() + `"}`)},
		"with a relevance that is no number": {openapi.Relevance, encoded(`{"r":"high","m":"` + said[0].Id.String() + `","n":"` + said[0].Id.String() + `"}`)},
	} {
		_, err := d.Chat.SearchMessages(t.Context(), ada.Principal(), acme.Id, "budget", chat.SearchFilter{}, &tc.sort, tc.cursor, &size)
		if !apptest.Refused(err, apierror.CodeInvalidRequest, "cursor: invalid") {
			t.Errorf("a cursor %s: %v", name, err)
		}
	}
}

// A hit that is deleted or edited while somebody pages through the ranked list hides no other and repeats none: the place
// after a page is that of its last hit, not a number of hits.
func aDeletionOrAnEditMovesNoOtherHitOfARankedList(t *testing.T, d *apptest.Domain) {
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	best := d.Say(t, ada, acme, general.Id, "budget budget")
	var said []openapi.Message
	for i := range 7 {
		said = append(said, d.Say(t, ada, acme, general.Id, fmt.Sprintf("budget %d", i)))
	}
	edit := func(message openapi.Message, text string) {
		t.Helper()
		if _, err := d.Chat.UpdateMessage(t.Context(), ada.Principal(), acme.Id, general.Id, message.Id, openapi.MessageUpdate{Body: text}); err != nil {
			t.Fatal(err)
		}
	}
	search := searching{who: ada, space: acme, words: "budget", sort: openapi.Relevance}
	list := search.page(t, d, nil, 2)
	next := func(what string, want ...openapi.Message) {
		t.Helper()
		var got []uuid.UUID
		for _, hit := range list.Items {
			got = append(got, hit.Message.Id)
		}
		if !slices.Equal(got, idsOf(want)) {
			t.Fatalf("%s the page holds %v, want %v", what, got, idsOf(want))
		}
		if list.NextCursor != nil {
			list = search.page(t, d, list.NextCursor, 2)
		}
	}
	// The page behind the first one is there already; it is asked for again after each change.
	first := list
	next("at first", best, said[6])
	next("before anything changes", said[5], said[4])

	list = search.page(t, d, first.NextCursor, 2)
	if err := d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, general.Id, said[6].Id); err != nil {
		t.Fatal(err)
	}
	list = search.page(t, d, first.NextCursor, 2)
	second := list
	next("after the last hit before it was deleted", said[5], said[4])

	// One that moves up from behind the place is missing until the next search, and takes no other along.
	edit(said[1], "budget budget 1")
	list = search.page(t, d, second.NextCursor, 2)
	third := list
	next("after a later hit moved up", said[3], said[2])
	// One that moves down from before the place comes a second time, where it belongs now.
	edit(best, "budget")
	list = search.page(t, d, third.NextCursor, 2)
	next("after an earlier hit moved down", said[0], best)
	if list.NextCursor != nil {
		t.Error("a page follows the last one")
	}
}

// The filters for links and replies combine with each other, with the others and with both orders.
func theSearchIsNarrowedToLinksAndReplies(t *testing.T, d *apptest.Domain) {
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	general, town := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "town")
	root := d.Say(t, ada, acme, general.Id, "budget at https://example.com/root")
	d.Say(t, bob, acme, general.Id, "budget of bob")
	reply(t, d, ada, acme, root, "budget in the thread", false)
	reply(t, d, bob, acme, root, "budget of bob at https://example.com/reply", false)
	reply(t, d, ada, acme, root, "budget for everybody", true)
	d.Say(t, ada, acme, town.Id, "budget in town, see www.example.com")

	for name, tc := range map[string]struct {
		filter chat.SearchFilter
		want   []string
	}{
		"links": {chat.SearchFilter{HasLink: true}, []string{
			"budget in town, see www.example.com", "budget of bob at https://example.com/reply", "budget at https://example.com/root",
		}},
		"replies": {chat.SearchFilter{InThreads: true}, []string{
			"budget for everybody", "budget of bob at https://example.com/reply", "budget in the thread",
		}},
		"replies with links": {chat.SearchFilter{HasLink: true, InThreads: true}, []string{"budget of bob at https://example.com/reply"}},
		"links in a channel": {chat.SearchFilter{HasLink: true, ConversationID: &general.Id}, []string{
			"budget of bob at https://example.com/reply", "budget at https://example.com/root",
		}},
		"replies of bob":           {chat.SearchFilter{InThreads: true, AuthorID: &bobMember.Id}, []string{"budget of bob at https://example.com/reply"}},
		"links and files":          {chat.SearchFilter{HasLink: true, HasFile: true}, nil},
		"links before all of them": {chat.SearchFilter{HasLink: true, Until: &root.CreatedAt}, nil},
	} {
		// All of them match about equally well, so both orders are the same here.
		for _, sort := range []openapi.SearchSort{openapi.Newest, openapi.Relevance} {
			search := searching{who: ada, space: acme, words: "budget", filter: tc.filter, sort: sort}
			if got, truncated := search.all(t, d, 2); !slices.Equal(textsOf(got), tc.want) || truncated {
				t.Errorf("%s, %s first: ada finds %q, want %q", name, sort, textsOf(got), tc.want)
			}
		}
	}
}

// A message has a link when a preview could be fetched for one (docs/specification.md 3.20), whether or not anybody
// fetches it, and what counts is its text as it is now.
func aMessageHasALinkWhenItsTextHasOneForAPreview(t *testing.T, d *apptest.Domain) {
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	linked := searching{who: ada, space: acme, words: "note", filter: chat.SearchFilter{HasLink: true}, sort: openapi.Newest}
	// The Space fetches no previews; the links are links all the same.
	d.SQL(t, "update spaces set link_previews = false where id = $1", acme.Id)
	var want []string
	for _, tc := range []struct {
		text string
		link bool
	}{
		{"note https://example.com/page", true},
		{"note [the page](https://example.com/page)", true},
		{"note www.example.com", true},
		{"note without one", false},
		{"note `https://example.com/page`", false},
		{"note ftp://example.com/page", false},
		// Into the installation itself: a link to a message, for example.
		{"note https://app.nacho.example/s/acme", false},
		{"note http://10.0.0.1/", true},
	} {
		d.Say(t, ada, acme, general.Id, tc.text)
		if tc.link {
			want = append([]string{tc.text}, want...)
		}
	}
	if got, _ := linked.all(t, d, 50); !slices.Equal(textsOf(got), want) {
		t.Errorf("with a link ada finds %q, want %q", textsOf(got), want)
	}
	if n := d.Count(t, "select count(*) from link_previews"); n != 0 {
		t.Errorf("the space without previews has %d", n)
	}

	// Without a link is an answer too: the job that looks for links has nothing left to do.
	if n := d.Count(t, "select count(*) from message_search where has_link is null"); n != 0 {
		t.Errorf("of %d messages nobody knows whether they have a link", n)
	}

	message := d.Say(t, ada, acme, general.Id, "draft of a note")
	linked.words = "draft"
	for _, tc := range []struct {
		text string
		want int
	}{{"draft at https://example.com", 1}, {"draft of a note", 0}} {
		if _, err := d.Chat.UpdateMessage(t.Context(), ada.Principal(), acme.Id, general.Id, message.Id, openapi.MessageUpdate{Body: tc.text}); err != nil {
			t.Fatal(err)
		}
		if got, _ := linked.all(t, d, 50); len(got) != tc.want {
			t.Errorf("after the edit to %q ada finds %q with a link, want %d", tc.text, textsOf(got), tc.want)
		}
	}
}

// The link of what a message forwards is one of the message (docs/specification.md 3.12, 3.32), like the words of it. It is
// gone from the search with the original, before the job that clears the copy has come by, and the job leaves the message
// the links it has itself.
func theLinkOfAForwardedMessageGoesWithIt(t *testing.T, d *apptest.Domain) {
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general, doomed := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "doomed")
	original := d.Say(t, ada, acme, doomed.Id, "the harvest, see https://example.com/barn")
	theirs := forward(t, d, ada, acme, general.Id, original.Id, "remember")
	own := forward(t, d, ada, acme, general.Id, original.Id, "remember https://example.com/market")
	plain := forward(t, d, ada, acme, general.Id, d.Say(t, ada, acme, doomed.Id, "no link").Id, "remember")

	finds := func(when, query string, withLink bool, want ...string) {
		t.Helper()
		if got := hits(t, d, ada, acme, general.Id, query, chat.SearchFilter{HasLink: withLink}); !slices.Equal(got, want) {
			t.Errorf("%s the search for %q (with a link: %t) finds %q, want %q", when, query, withLink, got, want)
		}
	}
	const remember, harvest = " remember", " harvest"
	finds("at first", "remember", true, own.Id.String()+remember, theirs.Id.String()+remember)
	finds("at first", "harvest", true, own.Id.String()+harvest, theirs.Id.String()+harvest)
	// The comment is written anew; what it stands above still has the link.
	if _, err := d.Chat.UpdateMessage(t.Context(), ada.Principal(), acme.Id, general.Id, theirs.Id, openapi.MessageUpdate{Body: "remember this"}); err != nil {
		t.Fatal(err)
	}
	finds("after an edit of the comment", "remember", true, own.Id.String()+remember, theirs.Id.String()+remember)

	if err := d.Chat.DeleteConversation(t.Context(), ada.Principal(), acme.Id, doomed.Id); err != nil {
		t.Fatal(err)
	}
	if n := d.Count(t, "select count(*) from message_search where has_link and message_id = $1", theirs.Id); n != 1 {
		t.Fatal("the index has forgotten the link before the job: the test shows nothing otherwise")
	}
	finds("before the job", "harvest", false)
	finds("before the job", "harvest", true)
	finds("before the job", "remember", true)
	finds("before the job", "remember", false, plain.Id.String()+remember, own.Id.String()+remember, theirs.Id.String()+remember)

	if err := chat.NewForwardsClearWorker(d.Chat).Work(t.Context(), &river.Job[chat.ForwardsClearArgs]{
		JobRow: &rivertype.JobRow{}, Args: chat.ForwardsClearArgs{SpaceID: acme.Id, ConversationID: &doomed.Id},
	}); err != nil {
		t.Fatal(err)
	}
	finds("after the job", "harvest", false)
	finds("after the job", "remember", true, own.Id.String()+remember)
	finds("after the job", "remember", false, plain.Id.String()+remember, own.Id.String()+remember, theirs.Id.String()+remember)
}

// The place of a copy in the ranked list says nothing about the words of an original that is gone: it is that of a
// message which only says the comment.
func aDeletedOriginalDoesNotRankItsCopies(t *testing.T, d *apptest.Domain) {
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general, doomed := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "doomed")
	loud := forward(t, d, ada, acme, general.Id, d.Say(t, ada, acme, doomed.Id, "budget, budget, budget and budget").Id, "about the budget")
	said := d.Say(t, ada, acme, general.Id, "about the budget")
	quiet := forward(t, d, ada, acme, general.Id, d.Say(t, ada, acme, doomed.Id, "the harvest").Id, "about the budget")

	ranks := func(when string, size int, want ...uuid.UUID) {
		t.Helper()
		search := searching{who: ada, space: acme, words: "budget", filter: chat.SearchFilter{ConversationID: &general.Id}, sort: openapi.Relevance}
		if got, _ := search.all(t, d, size); !slices.Equal(idsOf(got), want) {
			t.Errorf("%s the search finds %v in pages of %d, want %v", when, idsOf(got), size, want)
		}
	}
	// In pages of one the cursor carries the place of the copy as well.
	ranks("at first", 1, loud.Id, quiet.Id, said.Id)
	if err := d.Chat.DeleteConversation(t.Context(), ada.Principal(), acme.Id, doomed.Id); err != nil {
		t.Fatal(err)
	}
	if n := d.Count(t, "select count(*) from message_forwards where cleared_at is null"); n != 2 {
		t.Fatalf("%d copies wait for the job, want 2: the test shows nothing otherwise", n)
	}
	ranks("without the original", 50, quiet.Id, said.Id, loud.Id)
	if d.Deps.SearchEngine == nil {
		ranks("without the original", 1, quiet.Id, said.Id, loud.Id)
		return
	}
	// The index still has the copy at its old place, before the first page: it is left out rather than shown there. Once
	// the job has cleared it, it is back.
	ranks("without the original", 1, quiet.Id, said.Id)
	if err := chat.NewForwardsClearWorker(d.Chat).Work(t.Context(), &river.Job[chat.ForwardsClearArgs]{
		JobRow: &rivertype.JobRow{}, Args: chat.ForwardsClearArgs{SpaceID: acme.Id, ConversationID: &doomed.Id},
	}); err != nil {
		t.Fatal(err)
	}
	ranks("after the job", 1, quiet.Id, said.Id, loud.Id)
}
