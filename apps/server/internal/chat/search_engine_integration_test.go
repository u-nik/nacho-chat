//go:build integration

package chat_test

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

// The two searches (docs/specification.md 5.11): PostgreSQL in every installation, OpenSearch beside it in some. One
// table of cases holds both to the same rules; what only one of them finds stands apart in it.

// databaseSearch is the same installation without its search engine.
func databaseSearch(d *apptest.Domain) *chat.Service {
	return chat.NewService(d.Tenants, d.Jobs, d.Deps.Public, d.Deps.Store)
}

// answered is what a search finds, by the names the test gave the messages, sorted.
func answered(t *testing.T, service *chat.Service, who *apptest.Person, space openapi.Space, names map[uuid.UUID]string, query string, filter chat.SearchFilter, sort openapi.SearchSort) (openapi.SearchResultList, []string) {
	t.Helper()
	size := 100
	list, err := service.SearchMessages(t.Context(), who.Principal(), space.Id, query, filter, &sort, nil, &size)
	if err != nil {
		t.Fatalf("%s searches %q: %v", who.Name, query, err)
	}
	found := make([]string, len(list.Items))
	for i, hit := range list.Items {
		found[i] = names[hit.Message.Id]
	}
	slices.Sort(found)
	return list, found
}

// Whatever holds for the search in PostgreSQL holds for the other one as well. Each of these runs with both.
func TestBothSearchesKeepTheRules(t *testing.T) {
	t.Parallel()
	for name, rule := range map[string]func(t *testing.T, d *apptest.Domain){
		"the most relevant hits come first":                                theMostRelevantHitsComeFirst,
		"what somebody may not read does not show in the ranked list":      whatSomebodyMayNotReadDoesNotShowInTheRankedList,
		"a ranked list stays as it was while somebody pages":               aRankedListStaysAsItWasWhileSomebodyPages,
		"a deletion or an edit moves no other hit of a ranked list":        aDeletionOrAnEditMovesNoOtherHitOfARankedList,
		"the search is narrowed to links and replies":                      theSearchIsNarrowedToLinksAndReplies,
		"a message has a link when its text has one for a preview":         aMessageHasALinkWhenItsTextHasOneForAPreview,
		"the link of a forwarded message goes with it":                     theLinkOfAForwardedMessageGoesWithIt,
		"a deleted original does not rank its copies":                      aDeletedOriginalDoesNotRankItsCopies,
		"nothing is shown of a copy whose original is gone":                nothingIsShownOfACopyWhoseOriginalIsGone,
		"the index of a space is written anew without what goes meanwhile": theIndexIsWrittenAnewWithoutWhatGoesMeanwhile,
		"what was passed on goes with the copy it came from":               whatWasPassedOnGoesWithTheCopyItCameFrom,
		"nothing is left of a message whose period is over":                nothingIsLeftOfAMessageWhosePeriodIsOver,
		"the link of an expired message goes from its copies":              theLinkOfAnExpiredMessageGoesFromItsCopies,
		"a self-deleting message is never found":                           aSelfDeletingMessageIsNeverFound,
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			t.Run("PostgreSQL", func(t *testing.T) {
				t.Parallel()
				rule(t, apptest.NewDomain(t))
			})
			t.Run("OpenSearch", func(t *testing.T) {
				t.Parallel()
				rule(t, apptest.NewDomainWithSearchEngine(t, testenv.SearchEngine(t)))
			})
		})
	}
}

// What a self-deleting message says is in no index, not even in part, and the message itself in none either: a search that
// only leaves words out would find it (docs/specification.md 3.7, 3.12).
func aSelfDeletingMessageIsNeverFound(t *testing.T, d *apptest.Domain) {
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	allowsSelfDeleting(t, d, acme, true)
	before := covers(t, d, ada, acme, general.Id, "the harvest is in the barn")
	open := d.Say(t, ada, acme, general.Id, "the harvest is finished")
	d.Index(t) // with an engine, the index is built only now
	after := covers(t, d, ada, acme, general.Id, "the harvest is on the wagon")
	opens(t, d, bob, before, acme)

	for _, who := range []*apptest.Person{ada, bob} {
		for query, want := range map[string][]string{
			"harvest":          {open.Id.String() + " harvest"},
			"-broccoli":        {open.Id.String()},
			"barn or wagon":    {},
			"arves -finished":  {},
			"wago or \"barn\"": {},
		} {
			if got := hits(t, d, who, acme, general.Id, query, chat.SearchFilter{}); !slices.Equal(got, want) {
				t.Errorf("%s searches %s and finds %q, want %q", who.Name, query, got, want)
			}
		}
	}
	if d.Deps.SearchEngine != nil {
		if got := inIndex(t, d, acme, "harvest", general.Id); !slices.Equal(got, []uuid.UUID{open.Id}) {
			t.Errorf("the index finds %v, want only %v and neither %v nor %v", got, open.Id, before.Id, after.Id)
		}
	}
}

func TestBothSearchesFindTheSame(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomainWithSearchEngine(t, testenv.SearchEngine(t))
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	names := map[uuid.UUID]string{}
	spaces := map[string]openapi.Space{"en": d.Space(t, ada, "english"), "de": d.Space(t, ada, "deutsch")}
	d.SQL(t, "update spaces set search_language = case slug when 'english' then 'en' else 'de' end")
	filters := map[string]map[string]chat.SearchFilter{}
	for language, texts := range map[string]map[string]string{
		"en": {
			"board":      "The board meets on Monday",
			"boards":     "Two boards and a table",
			"dashboard":  "The dashboard is red again",
			"onboarding": "Onboarding starts at nine",
			"cardboard":  "Boxes of CARDBOARD, please",
			"plan":       "We plan the holiday",
			"holiday":    "The plan for our holiday is ready",
			"lunch":      "Lunch at noon?",
			"uber":       "Über den Wolken",
			"cafe":       "A café by the sea",
			"emoji":      "Done 🎉🎉🎉 for today",
			"symbols":    `Use foo.*bar, {"query":"x"} and C:\temp\new or a*b?c`,
			"mail":       "Write to ada.lovelace@example.com about v2.10.3",
			"link":       "See https://example.com/handbook/intro for more",
			"id":         "Ticket AB-1234 is open",
		},
		"de": {
			"prüfung":  "Die Prüfung ist am Montag",
			"rechnung": "Zur Rechnungsprüfung bitte melden",
			"berichte": "Drei Berichte und ein Protokoll",
			"häuser":   "Die Häuser am See",
			"straße":   "In der Hauptstraße 5",
			"mittag":   "Mittag um zwölf",
		},
	} {
		space := spaces[language]
		main := d.MainChannel(t, ada, space)
		for name, text := range texts {
			names[d.Say(t, ada, space, main.Id, text).Id] = name
		}
	}
	en := spaces["en"]
	d.Join(t, ada, en, bob)
	main := d.MainChannel(t, ada, en)
	side := d.Channel(t, ada, en, "side")
	root := d.Say(t, bob, en, main.Id, "Bob knows the board")
	names[root.Id] = "bobs"
	names[reply(t, d, ada, en, root, "a board in a thread", false).Id] = "reply"
	names[d.Say(t, ada, en, side.Id, "the side board").Id] = "side"
	old := d.Say(t, ada, en, main.Id, "an old board")
	names[old.Id] = "old"
	d.SQL(t, "update messages set created_at = now() - interval '10 days' where id = $1", old.Id)
	// Outside a test, the time of a message never changes, so nothing carries it over.
	d.SQL(t, "update search_entries set created_at = now() - interval '10 days' where message_id = $1", old.Id)
	numbers := d.Say(t, ada, en, main.Id, "The numbers")
	names[numbers.Id] = "file"
	putFile(t, d, en, numbers, 0, "skateboard_final-report.pdf", "application/pdf", "released")
	d.SQL(t, "delete from message_search where message_id = $1", numbers.Id)
	d.SQL(t, "update messages set search_indexed = false where id = $1", numbers.Id)
	source := d.Say(t, ada, en, side.Id, "the blackboard of the school")
	names[source.Id] = "source"
	names[forward(t, d, ada, en, side.Id, source.Id, "passed on").Id] = "copy"
	sweep := chat.NewSearchSweepWorker(d.Chat)
	if err := sweep.Work(t.Context(), nil); err != nil {
		t.Fatal(err)
	}
	d.Index(t)
	since, until := time.Now().Add(-24*time.Hour), time.Now().Add(-24*time.Hour)
	filters["en"] = map[string]chat.SearchFilter{
		"side":    {ConversationID: &side.Id},
		"bobs":    {AuthorID: &root.Author.Id},
		"recent":  {Since: &since},
		"earlier": {Until: &until},
		"files":   {HasFile: true},
		"links":   {HasLink: true},
		"threads": {InThreads: true},
	}

	all := strings.Fields
	for _, tc := range []struct {
		language, query, filter string
		// both is what either search finds, parts what the search engine finds besides, and ending what PostgreSQL does.
		both, parts, ending string
	}{
		// Word forms and case.
		{language: "en", query: "board", both: "board boards bobs old reply side", parts: "cardboard copy dashboard file source onboarding"},
		{language: "en", query: "BOARDS", both: "board boards bobs old reply side"},
		{language: "en", query: "plans", both: "holiday plan"},
		{language: "de", query: "Bericht", both: "berichte"},
		{language: "de", query: "Haus", both: "häuser", parts: ""},
		{language: "de", query: "Prüfungen", both: "prüfung"},
		// The beginning of the last word, from three characters on; before another word, it is a part like any other.
		{language: "en", query: "dash", both: "dashboard"},
		{language: "en", query: "das", both: "dashboard"},
		{language: "en", query: "da"},
		{language: "en", query: "BOA", both: "board boards bobs old reply side", parts: "cardboard copy dashboard file source onboarding"},
		{language: "de", query: "rechnungsprüf", both: "rechnung"},
		{language: "de", query: "Montag Prüf", both: "prüfung"},
		{language: "en", query: "red dash", both: "dashboard"},
		{language: "en", query: "dash red", parts: "dashboard"},
		{language: "en", query: "lunch or dash", both: "dashboard lunch"},
		{language: "en", query: `"boxes of" card`, both: "cardboard"},
		{language: "en", query: "skate", both: "file"},
		// PostgreSQL has only the stem of a word, so it also looks for that of what the last word may become, here of
		// "planning". The search engine has the words as they are written.
		{language: "en", query: "plann", ending: "holiday plan"},
		// Nor has it "again", a stop word.
		{language: "en", query: "agai", parts: "dashboard"},
		// Parts in the middle and at the end; of three characters and of two.
		{language: "en", query: "shboa", parts: "dashboard"},
		{language: "en", query: "ard", parts: "board boards bobs cardboard copy dashboard file old onboarding reply side source"},
		{language: "en", query: "oa"},
		{language: "en", query: "nboar", parts: "onboarding"},
		// Not across the end of a word.
		{language: "en", query: "dred"},
		{language: "de", query: "prüfung", both: "prüfung", parts: "rechnung"},
		{language: "de", query: "prufung", both: "prüfung", parts: "rechnung"},
		// PostgreSQL leaves an umlaut in capitals as it is where the database has the locale C.
		{language: "de", query: "RECHNUNGSPRÜF", parts: "rechnung"},
		{language: "de", query: "strasse", parts: "straße"},
		{language: "en", query: "uber", parts: "uber"},
		{language: "en", query: "über", parts: "uber"},
		{language: "en", query: `"über den"`, parts: "uber"},
		{language: "en", query: "afé", parts: "cafe"},
		// Phrases are whole words, in their order, over stop words as well.
		{language: "en", query: `"plan for our holiday"`, both: "holiday"},
		{language: "en", query: `"plan holiday"`},
		{language: "en", query: `"holiday plan"`},
		{language: "en", query: `"dash"`},
		{language: "en", query: `red "dash"`},
		{language: "en", query: `"red dash"`},
		{language: "en", query: `"board"`, both: "board boards bobs old reply side"},
		// Several words, or, and what is excluded: only the word itself, not where it is a part.
		{language: "en", query: "holiday plan", both: "holiday plan"},
		{language: "en", query: "lunch or cafe", both: "lunch"},
		{language: "en", query: "lunch or café", both: "cafe lunch"},
		{language: "en", query: "dash or lunch -noon", parts: "dashboard"},
		{language: "en", query: "dash -board", parts: "dashboard"},
		{language: "en", query: "board -dash -side", both: "board boards bobs old reply", parts: "cardboard copy dashboard file source onboarding"},
		{language: "en", query: "board -dashboard -side -file", both: "board boards bobs old reply", parts: "cardboard copy file onboarding source"},
		{language: "en", query: "-board -plan -holiday", both: "cafe cardboard copy dashboard emoji file id link lunch mail onboarding symbols uber source"},
		// Stop words, and what is no word.
		{language: "en", query: "the"},
		{language: "en", query: "the board", both: "board boards bobs old reply side", parts: "cardboard copy dashboard file source onboarding"},
		{language: "de", query: "der die das"},
		{language: "en", query: "holiday the", both: "holiday plan"},
		{language: "en", query: "🎉🎉🎉", both: "emoji"},
		{language: "en", query: `""`},
		// Names of files, as they are and by their words, and the text of a message that is passed on.
		{language: "en", query: "skateboard", both: "file"},
		{language: "en", query: "report", both: "file"},
		{language: "en", query: "skateboard_final-report.pdf", both: "file"},
		{language: "en", query: "board_final", parts: "file"},
		{language: "en", query: "blackboards", both: "copy source"},
		{language: "en", query: "chool", parts: "copy source"},
		// Punctuation, and what means something elsewhere.
		{language: "en", query: "(dash)", both: "dashboard"},
		{language: "en", query: "dash.", both: "dashboard"},
		{language: "en", query: "dash*", both: "dashboard"},
		{language: "en", query: "foo.*bar", both: "symbols"},
		{language: "en", query: "AB-1234", both: "id"},
		{language: "en", query: "B-123", parts: "id"},
		{language: "en", query: "lovelace@example", parts: "mail"},
		{language: "en", query: "2.10.3", parts: "mail"},
		{language: "en", query: "handbook/intro", parts: "link"},
		{language: "en", query: `{"match_all":{}}`},
		{language: "en", query: `\"} OR 1=1`},
		{language: "en", query: "own_parts:dash"},
		{language: "en", query: "_id"},
		// Every filter.
		{language: "en", query: "board", filter: "side", both: "side", parts: "copy source"},
		{language: "en", query: "board", filter: "bobs", both: "bobs"},
		{language: "en", query: "board", filter: "recent", both: "board boards bobs reply side", parts: "cardboard copy dashboard file source onboarding"},
		{language: "en", query: "board", filter: "earlier", both: "old"},
		{language: "en", query: "board", filter: "files", parts: "file"},
		{language: "en", query: "skate", filter: "files", both: "file"},
		{language: "en", query: "example", filter: "links", both: "link"},
		{language: "en", query: "more", filter: "links"},
		{language: "en", query: "board", filter: "threads", both: "reply"},
	} {
		space, filter := spaces[tc.language], filters[tc.language][tc.filter]
		for _, sort := range []openapi.SearchSort{openapi.Newest, openapi.Relevance} {
			list, got := answered(t, databaseSearch(d), ada, space, names, tc.query, filter, sort)
			if want := slices.Sorted(slices.Values(append(all(tc.both), all(tc.ending)...))); !slices.Equal(got, want) || list.PartsOfWords {
				t.Errorf("%s %q %s: PostgreSQL finds %q, want %q (parts of words: %t)", tc.language, tc.query, tc.filter, got, want, list.PartsOfWords)
			}
			list, got = answered(t, d.Chat, ada, space, names, tc.query, filter, sort)
			if want := slices.Sorted(slices.Values(append(all(tc.both), all(tc.parts)...))); !slices.Equal(got, want) || !list.PartsOfWords {
				t.Errorf("%s %q %s: the search engine finds %q, want %q (parts of words: %t)", tc.language, tc.query, tc.filter, got, want, list.PartsOfWords)
			}
		}
	}
}
