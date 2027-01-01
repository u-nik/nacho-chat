//go:build integration

package api_test

import (
	"context"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// search asks the search of a space as who. query is the query string behind the path, with its "?".
func (a *app) search(t *testing.T, who *person, space openapi.Space, query string) answer {
	t.Helper()
	return a.call(t, who, http.MethodGet, spacePath(space, "/messages")+query, nil)
}

// found returns the texts of the messages a search finds, the latest first. filters are further
// parameters, already encoded.
func (a *app) found(t *testing.T, who *person, space openapi.Space, words string, filters ...string) []string {
	t.Helper()
	query := "?query=" + url.QueryEscape(words)
	for _, filter := range filters {
		query += "&" + filter
	}
	list := into[openapi.SearchResultList](t, a.search(t, who, space, query), http.StatusOK)
	texts := []string{}
	for _, hit := range list.Items {
		texts = append(texts, hit.Message.Body)
	}
	return texts
}

func TestTheSearchFindsByWordsWhatSomebodyMayRead(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	a.space(t, eve, "globex")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	side := a.channel(t, ada, acme, "side", nil)

	if got := a.found(t, ada, acme, "report"); len(got) != 0 {
		t.Fatalf("a space nobody wrote in finds %v", got)
	}
	first := a.say(t, ada, acme, general.Id, "The reports are ready")
	a.say(t, bob, acme, general.Id, "I will read the report tomorrow")
	a.say(t, ada, acme, general.Id, "Lunch at noon?")
	a.say(t, ada, acme, secret.Id, "The secret report stays here")
	a.say(t, ada, acme, side.Id, "A report from the side")
	a.reply(t, bob, acme, general.Id, first.Id, "Reporting back: all good")

	// Every form of a word finds every other, in any case; the latest message stands first. A thread is
	// searched with its conversation.
	everything := []string{"Reporting back: all good", "A report from the side", "The secret report stays here", "I will read the report tomorrow", "The reports are ready"}
	for _, words := range []string{"report", "REPORTS", "reporting"} {
		if got := a.found(t, ada, acme, words); !slices.Equal(got, everything) {
			t.Errorf("ada searches %q and finds %v", words, got)
		}
	}
	// Somebody else finds only what they may read: not the private channel, and not the public one they
	// have not joined.
	readable := []string{"Reporting back: all good", "I will read the report tomorrow", "The reports are ready"}
	if got := a.found(t, bob, acme, "report"); !slices.Equal(got, readable) {
		t.Errorf("bob finds %v, want %v", got, readable)
	}
	a.joinChannel(t, bob, acme, side.Id, bobMember.Id)
	if got := a.found(t, bob, acme, "report side"); !slices.Equal(got, []string{"A report from the side"}) {
		t.Errorf("in the channel bob finds %v", got)
	}
	if got := a.call(t, bob, http.MethodDelete, conversationPath(acme, side.Id, "/members/", bobMember.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d", got.status)
	}
	if got := a.found(t, bob, acme, "report side"); len(got) != 0 {
		t.Errorf("after leaving the channel bob still finds %v", got)
	}
	// Outside the space there is no search, and another space finds nothing of this one.
	if got := a.search(t, eve, acme, "?query=report"); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("an outsider searches: status %d, body %q", got.status, got.body)
	}

	// All words must be there, in any order; quotes ask for words in a row, a minus excludes, "or" lets
	// one of two do. Words every text has find nothing.
	for words, want := range map[string][]string{
		"tomorrow report":       {"I will read the report tomorrow"},
		"report lunch":          {},
		`"read the report"`:     {"I will read the report tomorrow"},
		`"report read"`:         {},
		"report -secret -side":  readable,
		"lunch or tomorrow":     {"Lunch at noon?", "I will read the report tomorrow"},
		"the":                   {},
		"unheard":               {},
		"report'); drop table;": {},
	} {
		if got := a.found(t, ada, acme, words); !slices.Equal(got, want) {
			t.Errorf("ada searches %q and finds %v, want %v", words, got, want)
		}
	}

	// A hit names the words of its text that matched, as they stand there.
	hits := into[openapi.SearchResultList](t, a.search(t, ada, acme, "?query=report+ready"), http.StatusOK)
	if len(hits.Items) != 1 || !slices.Equal(hits.Items[0].Matches, []string{"reports", "ready"}) || hits.Items[0].Message.Id != first.Id {
		t.Errorf("the hit for two words = %+v", hits.Items)
	}
	if got := hits.Items[0].Message; got.Author.Name != "Ada" || got.Permalink == "" || got.Thread == nil || got.Thread.ReplyCount != 1 {
		t.Errorf("a hit is the message as the history shows it, got %+v", got)
	}

	// Ids in a text are no words: nobody finds a message by a part of the id of who it mentions.
	a.say(t, ada, acme, general.Id, "Ask "+mention(bobMember.Id)+" about the budget")
	if got := a.found(t, ada, acme, "budget"); len(got) != 1 {
		t.Fatalf("the message with a mention is found %d times", len(got))
	}
	for _, part := range []string{bobMember.Id.String(), bobMember.Id.String()[:8], bobMember.Id.String()[24:]} {
		if got := a.found(t, ada, acme, part); len(got) != 0 {
			t.Errorf("the search for %q, a part of an id, finds %v", part, got)
		}
	}
	// Nor by the id of a group it mentions.
	design := a.group(t, ada, acme, "design", nil)
	a.say(t, ada, acme, general.Id, "Ask "+groupMention(design.Id)+" about the colours")
	if got := a.found(t, ada, acme, "colours"); len(got) != 1 {
		t.Fatalf("the message with a group mention is found %d times", len(got))
	}
	for _, part := range []string{design.Id.String(), design.Id.String()[:8], design.Id.String()[24:]} {
		if got := a.found(t, ada, acme, part); len(got) != 0 {
			t.Errorf("the search for %q, a part of the id of a group, finds %v", part, got)
		}
	}

	// What an edit takes out of a text is not found any more, what it puts in is; a deleted message is gone.
	edited := a.say(t, ada, acme, general.Id, "The draft is attached")
	if got := a.call(t, ada, http.MethodPatch, messagePath(acme, general.Id, edited.Id), object{"body": "The final version is attached"}); got.status != http.StatusOK {
		t.Fatalf("edit: status %d, body %q", got.status, got.body)
	}
	if got := a.found(t, ada, acme, "draft"); len(got) != 0 {
		t.Errorf("the old text still finds %v", got)
	}
	if got := a.found(t, ada, acme, "final version"); !slices.Equal(got, []string{"The final version is attached"}) {
		t.Errorf("the new text finds %v", got)
	}
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, general.Id, edited.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d", got.status)
	}
	if got := a.found(t, ada, acme, "final version"); len(got) != 0 {
		t.Errorf("a deleted message is found: %v", got)
	}
	if n := a.count(t, "select count(*) from message_search where message_id = $1", edited.Id); n != 0 {
		t.Errorf("a deleted message keeps %d entries in the search index", n)
	}

	// With a channel go its messages.
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, side.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete channel: status %d, body %q", got.status, got.body)
	}
	if got := a.found(t, ada, acme, "report side"); len(got) != 0 {
		t.Errorf("a deleted channel is searched: %v", got)
	}
}

// Two spaces share the index of the words: a search finds what its own space says, also when only the other one says
// it, and somebody who belongs to both finds in each what is there.
func TestTheSearchStaysInItsSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, eve := a.person(t, "ada"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	a.join(t, eve, globex, ada, "member")
	general, lobby := a.mainChannel(t, ada, acme), a.mainChannel(t, eve, globex)
	a.say(t, ada, acme, general.Id, "The budget of acme")
	a.say(t, eve, globex, lobby.Id, "The budget of globex")
	a.say(t, eve, globex, lobby.Id, "The merger is secret")

	for _, tc := range []struct {
		who   *person
		space openapi.Space
		words string
		want  []string
	}{
		{ada, acme, "budget", []string{"The budget of acme"}},
		{ada, globex, "budget", []string{"The budget of globex"}},
		{eve, globex, "budget", []string{"The budget of globex"}},
		{ada, acme, "merger", []string{}},
		{ada, globex, "merger", []string{"The merger is secret"}},
	} {
		if got := a.found(t, tc.who, tc.space, tc.words); !slices.Equal(got, tc.want) {
			t.Errorf("in %s the search for %q finds %v, want %v", tc.space.Slug, tc.words, got, tc.want)
		}
	}
	// So do the order by relevance and the filters.
	link := a.say(t, eve, globex, lobby.Id, "The budget at https://example.com/globex")
	a.reply(t, eve, globex, lobby.Id, link.Id, "The budget once more")
	for filter, want := range map[string][]string{
		"sort=relevance":                {"The budget of acme"},
		"hasLink=true":                  {},
		"inThreads=true":                {},
		"inThreads=true&sort=relevance": {},
	} {
		if got := a.found(t, ada, acme, "budget", filter); !slices.Equal(got, want) {
			t.Errorf("in acme with %s ada finds %v, want %v", filter, got, want)
		}
		if got := a.search(t, eve, acme, "?query=budget&"+filter); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("an outsider searches with %s: status %d, body %q", filter, got.status, got.body)
		}
	}
	for filter, want := range map[string][]string{
		"hasLink=true&sort=relevance": {"The budget at https://example.com/globex"},
		"inThreads=true":              {"The budget once more"},
	} {
		if got := a.found(t, ada, globex, "budget", filter); !slices.Equal(got, want) {
			t.Errorf("in globex with %s ada finds %v, want %v", filter, got, want)
		}
	}
	// A cursor of one space leads to nothing of it in the other.
	first := into[openapi.SearchResultList](t, a.search(t, ada, globex, "?query=budget&sort=relevance&limit=1"), http.StatusOK)
	if first.NextCursor == nil {
		t.Fatal("in globex a page of one hit is the last")
	}
	if got := a.found(t, ada, acme, "budget", "sort=relevance", "cursor="+url.QueryEscape(*first.NextCursor)); !slices.Equal(got, []string{"The budget of acme"}) {
		t.Errorf("with a cursor of globex ada finds %v in acme, want only what acme has behind that place", got)
	}
	// A conversation of the other space is not there, even for somebody who belongs to it.
	if got := a.search(t, ada, acme, "?query=merger&conversationId="+lobby.Id.String()); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a conversation of the other space: status %d, body %q", got.status, got.body)
	}
}

func TestTheSearchIsNarrowedByConversationAuthorTimeAndFiles(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	side := a.channel(t, ada, acme, "side", nil)

	a.say(t, ada, acme, general.Id, "plan one")
	a.say(t, bob, acme, general.Id, "plan two")
	a.say(t, ada, acme, secret.Id, "plan three")
	a.say(t, ada, acme, side.Id, "plan four")
	sheet := a.upload(t, ada, acme, general.Id, "Quarterly_plan-2026.final.pdf", []byte("numbers"))
	a.sayWith(t, ada, acme, general.Id, "", sheet.Id)
	notes := a.upload(t, ada, acme, general.Id, "notes.txt", []byte("words"))
	a.sayWith(t, ada, acme, general.Id, "the plan in writing", notes.Id)

	in := func(conversation uuid.UUID) string { return "conversationId=" + conversation.String() }
	if got := a.found(t, ada, acme, "plan", in(secret.Id)); !slices.Equal(got, []string{"plan three"}) {
		t.Errorf("in the private channel ada finds %v", got)
	}
	if got := a.found(t, ada, acme, "plan", "authorId="+bobMember.Id.String()); !slices.Equal(got, []string{"plan two"}) {
		t.Errorf("of what bob wrote ada finds %v", got)
	}
	if got := a.found(t, ada, acme, "plan", "authorId="+uuid.NewString()); len(got) != 0 {
		t.Errorf("of what nobody wrote ada finds %v", got)
	}
	// Naming a conversation answers what reading it would: it is not there, or one is not in it.
	if got := a.search(t, bob, acme, "?query=plan&"+in(secret.Id)); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("bob searches the private channel: status %d, body %q", got.status, got.body)
	}
	if got := a.search(t, bob, acme, "?query=plan&"+in(uuid.New())); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("bob searches a channel that does not exist: status %d, body %q", got.status, got.body)
	}
	if got := a.search(t, bob, acme, "?query=plan&"+in(side.Id)); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("bob searches a public channel he has not joined: status %d, body %q", got.status, got.body)
	}

	// The name of a file is searched with the text: as a whole and by its parts.
	for _, words := range []string{"quarterly", "2026", "final pdf", "Quarterly_plan-2026.final.pdf"} {
		got := into[openapi.SearchResultList](t, a.search(t, ada, acme, "?query="+url.QueryEscape(words)), http.StatusOK)
		if len(got.Items) != 1 || len(got.Items[0].Message.Attachments) != 1 || got.Items[0].Message.Attachments[0].Id != sheet.Id {
			t.Errorf("the search for %q finds %+v, want the message with the file", words, got.Items)
			continue
		}
		if len(got.Items[0].Matches) != 0 {
			t.Errorf("the search for %q names words of a text that has none: %v", words, got.Items[0].Matches)
		}
	}
	if got := a.found(t, ada, acme, "plan", "hasFile=true"); !slices.Equal(got, []string{"the plan in writing", ""}) {
		t.Errorf("with a file ada finds %v", got)
	}
	if got := a.found(t, ada, acme, "plan", "hasFile=false"); len(got) != 6 {
		t.Errorf("with or without a file ada finds %d messages, want 6", len(got))
	}

	// A time: from a moment on, and up to one.
	a.sql(t, "update messages set created_at = '2026-01-10T12:00:00Z' where body = 'plan one'")
	a.sql(t, "update messages set created_at = '2026-02-10T12:00:00Z' where body = 'plan two'")
	// In the application a message keeps its time, and its entry in the search index with it.
	a.sql(t, "update search_entries e set created_at = m.created_at from messages m where m.space_id = e.space_id and m.id = e.message_id")
	for filter, want := range map[string][]string{
		"until=2026-02-01T00:00:00Z":                            {"plan one"},
		"since=2026-02-01T00:00:00Z&until=2026-03-01T00:00:00Z": {"plan two"},
		"since=2026-01-10T12:00:00Z&until=2026-02-10T12:00:00Z": {"plan one"},
		"since=2026-03-01T00:00:00%2B01:00&" + in(secret.Id):    {"plan three"},
		"since=2126-01-01T00:00:00Z":                            {},
	} {
		if got := a.found(t, ada, acme, "plan", filter); !slices.Equal(got, want) {
			t.Errorf("with %s ada finds %v, want %v", filter, got, want)
		}
	}

	// In pages, without a message twice or missing.
	var paged []string
	query := "?query=plan&limit=2"
	for pages := 0; ; pages++ {
		got := into[openapi.SearchResultList](t, a.search(t, ada, acme, query), http.StatusOK)
		for _, hit := range got.Items {
			paged = append(paged, hit.Message.Body)
		}
		if got.NextCursor == nil {
			break
		}
		if len(got.Items) != 2 || pages > 5 {
			t.Fatalf("page %d has %d hits and a cursor", pages, len(got.Items))
		}
		query = "?query=plan&limit=2&cursor=" + url.QueryEscape(*got.NextCursor)
	}
	if want := []string{"the plan in writing", "", "plan four", "plan three", "plan two", "plan one"}; !slices.Equal(paged, want) {
		t.Errorf("read in pages, ada finds %v, want %v", paged, want)
	}
	// Text copied out of a message may bring along what nobody sees: a soft hyphen, a mark of direction.
	// The search leaves it out instead of refusing the query.
	if got, want := a.found(t, ada, acme, "\u200epl\u00adan four\u200b"), a.found(t, ada, acme, "plan four"); len(want) == 0 || !slices.Equal(got, want) {
		t.Errorf("with characters nobody sees ada finds %v, want %v", got, want)
	}

	for query, want := range map[string]string{
		"":                                   "",
		"?query=":                            "query: required",
		"?query=%20%20":                      "query: required",
		"?query=" + strings.Repeat("x", 201): "query: too_long",
		"?query=plan%00":                     "query: invalid",
		"?query=%C2%AD%E2%80%8E":             "query: required",
		"?query=plan&cursor=nonsense":        "cursor: invalid",
		"?query=plan&limit=0":                "limit: invalid",
		"?query=plan&conversationId=general": "",
		"?query=plan&since=yesterday":        "",
		"?query=plan&hasFile=maybe":          "",
		"?query=plan&hasLink=maybe":          "",
		"?query=plan&inThreads=maybe":        "",
		"?query=plan&sort=oldest":            "sort: invalid",
		"?query=plan&sort=":                  "sort: invalid",
		// {"i":"…"}, a place in the order of time.
		"?query=plan&sort=relevance&cursor=eyJpIjoiMDE5OGMwZGUtMDAwMC03MDAwLTgwMDAtMDAwMDAwMDAwMDAxIn0": "cursor: invalid",
		"?query=plan&since=0000-01-01T00:00:00Z":                                                        "since: invalid",
	} {
		got := a.search(t, ada, acme, query)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("search %s: status %d, body %q", query, got.status, got.body)
			continue
		}
		if want != "" && !slices.Equal(got.fields(t), []string{want}) {
			t.Errorf("search %s blames %v, want %s", query, got.fields(t), want)
		}
	}
}

func TestTheSearchStemsWordsInTheLanguageOfTheSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, uwe := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "uwe")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	if acme.Settings.SearchLanguage != openapi.SearchLanguageEn {
		t.Fatalf("a space created from an English browser searches in %q", acme.Settings.SearchLanguage)
	}
	// A space searches in the language of whoever creates it.
	german := map[string]string{"Accept-Language": "de-DE,de;q=0.9,en;q=0.5"}
	created := a.call(t, uwe, http.MethodPost, "/api/v1/spaces", object{"name": "Werk", "slug": "werk"}, german)
	if werk := into[openapi.Space](t, created, http.StatusCreated); werk.Settings.SearchLanguage != openapi.SearchLanguageDe {
		t.Errorf("a space created from a German browser searches in %q", werk.Settings.SearchLanguage)
	}

	a.say(t, ada, acme, general.Id, "Zwei Häuser stehen am See")
	if got := a.found(t, ada, acme, "Häuser"); len(got) != 1 {
		t.Fatalf("the word as written finds %v", got)
	}
	if got := a.found(t, ada, acme, "Haus"); len(got) != 0 {
		t.Fatalf("English stems a German word: %v", got)
	}

	settings := func(who *person, language string, etag string) answer {
		return a.call(t, who, http.MethodPatch, spacePath(acme), object{"settings": object{"searchLanguage": language}}, ifMatch(etag))
	}
	if got := settings(bob, "de", acme.Etag); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member changes the search language: status %d, body %q", got.status, got.body)
	}
	if got := settings(ada, "fr", acme.Etag); !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"settings.searchLanguage: invalid"}) {
		t.Errorf("a language the search does not speak: status %d, body %q", got.status, got.body)
	}
	// Saying what holds already changes nothing and queues nothing.
	same := into[openapi.Space](t, settings(ada, "en", acme.Etag), http.StatusOK)
	if same.Etag != acme.Etag || len(a.jobs(t, "search_index")) != 0 {
		t.Fatalf("the language the space has: etag %s after %s, jobs %v", same.Etag, acme.Etag, a.jobs(t, "search_index"))
	}
	changed := into[openapi.Space](t, settings(ada, "de", acme.Etag), http.StatusOK)
	if changed.Settings.SearchLanguage != openapi.SearchLanguageDe || len(a.jobs(t, "search_index")) != 1 {
		t.Fatalf("after the change the space searches in %q, jobs %v", changed.Settings.SearchLanguage, a.jobs(t, "search_index"))
	}
	// What is written from now on is stemmed in the new language at once; what was there follows with the job.
	a.say(t, ada, acme, general.Id, "Die Bäume sind hoch")
	if got := a.found(t, ada, acme, "Baum"); len(got) != 1 {
		t.Errorf("a new message is found by its stem %d times", len(got))
	}
	a.startWorker(t)
	eventually(t, "the search index in the new language", func() bool {
		return len(a.found(t, ada, acme, "Haus")) == 1
	})
}

func TestMessagesFromBeforeTheSearchAreIndexedByAJob(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, eve := a.person(t, "ada"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	general, lobby := a.mainChannel(t, ada, acme), a.mainChannel(t, eve, globex)
	a.say(t, ada, acme, general.Id, "an old note about the harbour")
	gone := a.say(t, ada, acme, general.Id, "a deleted note about the harbour")
	a.say(t, eve, globex, lobby.Id, "the harbour of another space")
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, general.Id, gone.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d", got.status)
	}
	// The state a release before the search leaves behind, and what its pods store during a rollout.
	a.sql(t, "delete from message_search")
	a.sql(t, "update messages set search_indexed = false")
	if got := a.found(t, ada, acme, "harbour"); len(got) != 0 {
		t.Fatalf("without an index the search finds %v", got)
	}

	a.startWorker(t)
	eventually(t, "the messages in the search index", func() bool {
		return len(a.found(t, ada, acme, "harbour")) == 1 && len(a.found(t, eve, globex, "harbour")) == 1
	})
	if got := a.found(t, ada, acme, "harbour"); !slices.Equal(got, []string{"an old note about the harbour"}) {
		t.Errorf("after the job ada finds %v", got)
	}
	eventually(t, "nothing left to index", func() bool {
		return a.count(t, "select count(*) from messages where not search_indexed and deleted_at is null") == 0
	})
	// A deleted message stays out, and nothing is written twice.
	if n := a.count(t, "select count(*) from message_search"); n != 2 {
		t.Errorf("the search index holds %d messages, want 2", n)
	}
}

// What was in the index before it knew about links is missing under the filter until the job has looked at it; the
// words are found all the while.
func TestMessagesFromBeforeTheFilterForLinksGetItFromAJob(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, eve := a.person(t, "ada"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	general, lobby := a.mainChannel(t, ada, acme), a.mainChannel(t, eve, globex)
	a.say(t, ada, acme, general.Id, "the harbour at https://example.com/harbour")
	a.say(t, ada, acme, general.Id, "the harbour without a link")
	a.say(t, eve, globex, lobby.Id, "another harbour at https://example.com/other")
	// The state the release before leaves behind, and what its pods store during a rollout.
	a.sql(t, "update message_search set has_link = null")
	if got := a.found(t, ada, acme, "harbour", "hasLink=true"); len(got) != 0 {
		t.Fatalf("before the job the filter finds %v", got)
	}
	if got := a.found(t, ada, acme, "harbour"); len(got) != 2 {
		t.Fatalf("before the job the words find %v", got)
	}

	a.startWorker(t)
	eventually(t, "the links in the search index", func() bool {
		return a.count(t, "select count(*) from message_search where has_link is null") == 0
	})
	if got := a.found(t, ada, acme, "harbour", "hasLink=true"); !slices.Equal(got, []string{"the harbour at https://example.com/harbour"}) {
		t.Errorf("after the job ada finds %v", got)
	}
	if got := a.found(t, eve, globex, "harbour", "hasLink=true"); !slices.Equal(got, []string{"another harbour at https://example.com/other"}) {
		t.Errorf("after the job eve finds %v", got)
	}
	if got := a.found(t, ada, acme, "harbour"); len(got) != 2 {
		t.Errorf("after the job the words find %v", got)
	}
}

// blockedBy waits until a statement of somebody else waits for a lock the given backend holds.
func (a *app) blockedBy(t *testing.T, holder *pgx.Conn) {
	t.Helper()
	var pid int32
	if err := holder.QueryRow(t.Context(), "select pg_backend_pid()").Scan(&pid); err != nil {
		t.Fatal(err)
	}
	eventually(t, "a statement waiting for the lock", func() bool {
		return a.count(t, "select count(*) from pg_locks where not granted and $1 = any (pg_blocking_pids(pid))", pid) > 0
	})
}

// The jobs that write the index of a space wait for whoever edits or deletes a message at the same time,
// and then write what the message says: not the text from before the edit, and nothing for a message that
// is gone.
func TestTheIndexJobWritesWhatAnEditOrADeletionItMetLeftBehind(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	edited := a.say(t, ada, acme, general.Id, "an apple a day")
	deleted := a.say(t, ada, acme, general.Id, "a pear a day")

	// An edit and a deletion in the order the API makes them, not committed yet: first the message, then
	// its row in the index.
	editor := a.database.Owner(t)
	tx, err := editor.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	for _, statement := range []struct {
		sql string
		id  uuid.UUID
	}{
		{"update messages set body = 'a cherry a day, see https://example.com' where id = $1", edited.Id},
		{"update message_search set search = to_tsvector('english', 'a cherry a day'), has_link = true where message_id = $1", edited.Id},
		{"update messages set deleted_at = now(), body = '' where id = $1", deleted.Id},
		{"delete from message_search where message_id = $1", deleted.Id},
	} {
		if _, err := tx.Exec(t.Context(), statement.sql, statement.id); err != nil {
			t.Fatalf("%s: %v", statement.sql, err)
		}
	}

	// The job a change of the language queues comes in between.
	a.sql(t, `insert into river.river_job (kind, args, queue, max_attempts, priority, state)
		values ('search_index', jsonb_build_object('spaceId', $1::text, 'after', $2::text), 'default', 25, 1, 'available')`,
		acme.Id, uuid.Nil)
	a.startWorker(t)
	a.blockedBy(t, editor)
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the index job", func() bool { return slices.Equal(a.jobs(t, "search_index"), []string{"completed"}) })

	// The job looks for links in the text from after the edit as well.
	if got := a.found(t, ada, acme, "cherry", "hasLink=true"); !slices.Equal(got, []string{"a cherry a day, see https://example.com"}) {
		t.Errorf("the edited text finds %v", got)
	}
	if got := a.found(t, ada, acme, "apple"); len(got) != 0 {
		t.Errorf("the text from before the edit still finds %v", got)
	}
	if n := a.count(t, "select count(*) from message_search where message_id = $1", deleted.Id); n != 0 {
		t.Errorf("the deleted message is back in the index")
	}
}

// A message is stemmed in the language the space has when the message is written, even if the language
// changed while the message waited for its conversation (docs/specification.md 3.12).
func TestAMessageIsIndexedInTheLanguageTheSpaceHasWhenItIsWritten(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	if acme.Settings.SearchLanguage != openapi.SearchLanguageEn {
		t.Fatalf("the space searches in %q, want English to begin with", acme.Settings.SearchLanguage)
	}

	// Somebody else holds the conversation: the message has read its space and waits.
	holder := a.database.Owner(t)
	tx, err := holder.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	if _, err := tx.Exec(t.Context(), "select id from conversations where id = $1 for update", general.Id); err != nil {
		t.Fatal(err)
	}
	sent := make(chan answer, 1)
	go func() {
		sent <- a.call(t, ada, http.MethodPost, conversationPath(acme, general.Id, "/messages"),
			object{"clientId": uuid.NewString(), "body": "Zwei Häuser stehen am See"})
	}()
	a.blockedBy(t, holder)
	// Meanwhile the language changes. Its job would rewrite the index without the message, which is not
	// committed yet.
	a.sql(t, "update spaces set search_language = 'de' where id = $1", acme.Id)
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	into[openapi.Message](t, <-sent, http.StatusCreated)

	if got := a.found(t, ada, acme, "Haus"); !slices.Equal(got, []string{"Zwei Häuser stehen am See"}) {
		t.Errorf("the German stem finds %v: the message was stemmed in the language from before", got)
	}
}
