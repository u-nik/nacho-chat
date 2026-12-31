//go:build integration

package chat_test

import (
	"slices"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
)

// The last word of a search finds the words that begin with it, next to every other rule of a search
// (docs/specification.md 3.12).
func TestTheLastWordOfASearchFindsWhatBeginsWithIt(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, uwe := d.Person(t, "ada"), d.Person(t, "uwe")
	uwe.Language = "de"
	const (
		release  = "The documentation of the release is ready"
		draft    = "Release the documents"
		planned  = "The plan is planned"
		planet   = "A planet full of moos"
		invoice  = "Die Rechnungsprüfung ist fertig"
		cost     = "Über die Kostenstelle der Rechnung"
		size     = "Größenordnung und Maßnahme"
		notes    = "seen in the notes"
		pictured = "im Bild"
	)
	for _, tc := range []struct {
		who   *apptest.Person
		slug  string
		texts []string
		// file is the name of a file that hangs on the last of the texts.
		file string
		want map[string][]string
	}{
		{ada, "acme", []string{release, draft, planned, planet, notes}, "Quarterly_dashboard-2026.final.pdf", map[string][]string{
			"docu": {draft, release},
			"DOCU": {draft, release},
			// Beyond the end of the stem, up to the whole word.
			"documentat":    {draft, release},
			"documentatio":  {draft, release},
			"documentation": {draft, release},
			// With what stands behind it in a sentence.
			"docu?":    {draft, release},
			"docu.":    {draft, release},
			"docu …":   {draft, release},
			"'docu',":  {draft, release},
			"docu*":    {draft, release},
			"(docu):;": {draft, release},
			// Words before it, in any order; the beginning is the last one only.
			"ready docu":   {release},
			"release docu": {draft, release},
			"docu ready":   {},
			"docu release": {},
			// A phrase, "or" and a minus before it.
			`"release is ready" docu`: {release},
			"moo or docu":             {planet, draft, release},
			"docu or moo":             {planet},
			"-ready docu":             {draft},
			// Every form of the whole word, and what begins with it: "plans" is a form of "plan" and begins no planet.
			"plan":   {planet, planned},
			"plans":  {planned},
			"plann":  {planned},
			"planni": {planned},
			"plane":  {planet},
			// No beginnings: in a phrase, behind a minus, of two characters, a stop word.
			`"the plan"`:       {planned},
			`"the docu"`:       {},
			`ready "docu`:      {},
			"ready -docu":      {release},
			"ready -documents": {},
			"pl":               {},
			"ready pl":         {},
			"the":              {},
			"planet the":       {planet},
			"planet of":        {planet},
			// The name of a file, as a whole and by its parts.
			"dashb":           {notes},
			"quarterly dashb": {notes},
			"quart":           {notes},
			"quarterly_dash":  {notes},
			"notes dashb":     {notes},
			"dashb notes":     {},
		}},
		{uwe, "werk", []string{invoice, cost, size, pictured}, "Übersichtskarte_Süd.png", map[string][]string{
			"rechn":          {cost, invoice},
			"Rechnungsprüf":  {invoice},
			"rechnungsprufu": {invoice},
			"Rechnungsprüfu": {invoice},
			"fertig rechn":   {invoice},
			"rechn fertig":   {},
			"koste":          {cost},
			// Umlauts and ß, however they are written.
			"größ":           {size},
			"groß":           {size},
			"maß":            {size},
			"mass":           {size},
			"die":            {},
			"rechnung -kost": {cost},
			"süd":            {pictured},
			"Übersichts":     {pictured},
			"bild süd":       {pictured},
			"karte":          {},
		}},
	} {
		space := d.Space(t, tc.who, tc.slug)
		channel := d.MainChannel(t, tc.who, space)
		for _, text := range tc.texts {
			message := d.Say(t, tc.who, space, channel.Id, text+" (draft)")
			if text == tc.texts[len(tc.texts)-1] {
				attach(t, d, space, message, tc.file, "application/octet-stream")
			}
			// The edit writes the index anew, now with the name of the file.
			if _, err := d.Chat.UpdateMessage(t.Context(), tc.who.Principal(), space.Id, channel.Id, message.Id, openapi.MessageUpdate{Body: text}); err != nil {
				t.Fatal(err)
			}
		}
		for words, want := range tc.want {
			search := searching{who: tc.who, space: space, words: words, sort: openapi.Newest}
			if got, _ := search.all(t, d, 50); !slices.Equal(textsOf(got), want) && len(got)+len(want) > 0 {
				t.Errorf("in %s the search for %q finds %q, want %q", tc.slug, words, textsOf(got), want)
			}
			// The other order finds the same.
			search.sort = openapi.Relevance
			got, _ := search.all(t, d, 50)
			if found, want := slices.Sorted(slices.Values(textsOf(got))), slices.Sorted(slices.Values(want)); !slices.Equal(found, want) {
				t.Errorf("in %s the search for %q finds %q by relevance, want %q", tc.slug, words, found, want)
			}
		}
	}
}

// Who only typed the beginning of a word finds the words behind it named, and the whole word first.
func TestTheWholeWordComesBeforeWhatBeginsWithIt(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	const (
		old    = "One plan of many"
		older  = "Plans for the summer"
		planet = "Planet, planets and planetary: a planet"
		plant  = "A plant"
	)
	for text, age := range map[string]string{old: "9 years", older: "12 years", planet: "0", plant: "1 year"} {
		message := d.Say(t, ada, acme, general.Id, text)
		d.SQL(t, "update messages set created_at = created_at - $2::interval where id = $1", message.Id, age)
	}
	search := searching{who: ada, space: acme, words: "plan", sort: openapi.Relevance}
	want := []string{old, older, planet, plant}
	// Page by page as well: the cursor holds where the whole words end.
	for _, size := range []int{50, 1, 2, 3} {
		if got, _ := search.all(t, d, size); !slices.Equal(textsOf(got), want) {
			t.Errorf("in pages of %d ada finds %q, want %q", size, textsOf(got), want)
		}
	}
	// Of a word that nobody says, only beginnings are left, in their order.
	search.words = "plane"
	if got, _ := search.all(t, d, 50); !slices.Equal(textsOf(got), []string{planet}) {
		t.Errorf("for a beginning alone ada finds %q", textsOf(got))
	}

	for words, want := range map[string][]string{"plane": {"Planet", "planets", "planetary"}, "summer pla": {"Plans", "summer"}} {
		search.words = words
		list := search.page(t, d, nil, 50)
		if len(list.Items) != 1 || !slices.Equal(list.Items[0].Matches, want) {
			t.Errorf("the search for %q names %+v, want %q", words, list.Items, want)
		}
	}
}

// What only begins with the last word changes nothing for the hits on the word itself: neither how they rank, which the
// cursors of the release before go by, nor which of them are among those that are ranked.
func TestBeginningsMoveNoHitOnTheWholeWord(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	const most = chat.MaxRankedSearchResults
	wrote(t, d, ada, acme, general.Id, "the plan", 1, 2)
	wrote(t, d, ada, acme, general.Id, "planets, planets and a plan for planets", 3, 3)
	wrote(t, d, ada, acme, general.Id, "the plan", 4, 4)
	// Newer, and with those above one more than are ranked.
	wrote(t, d, ada, acme, general.Id, "planet", 1001, 1000+most-3)

	search := searching{who: ada, space: acme, words: "plan", sort: openapi.Relevance}
	got, truncated := search.all(t, d, 100)
	if len(got) != most || !truncated {
		t.Fatalf("ada finds %d messages, truncated %t; want %d and the notice", len(got), truncated, most)
	}
	want := []string{"the plan", "planets, planets and a plan for planets", "the plan", "the plan", "planet"}
	if first := textsOf(got[:5]); !slices.Equal(first, want) {
		t.Errorf("first come %q, want %q", first, want)
	}
	// Left out is the oldest of those that only begin with it.
	oldest := got[4].CreatedAt
	for _, message := range got[4:] {
		if message.CreatedAt.Before(oldest) {
			oldest = message.CreatedAt
		}
	}
	search.sort, search.filter.Until = openapi.Newest, &oldest
	if rest, _ := search.all(t, d, 100); len(rest) != 5 || rest[0].Body != "planet" {
		t.Errorf("before the oldest of them ada finds %q, want one planet and the four with the word", textsOf(rest))
	}

	// As many with the word as are ranked: the list has no room for others.
	wrote(t, d, ada, acme, general.Id, "a plan", 101, 100+most-4)
	search.sort, search.filter.Until = openapi.Relevance, nil
	got, truncated = search.all(t, d, 100)
	if len(got) != most || !truncated || slices.Contains(textsOf(got), "planet") {
		t.Errorf("ada finds %d messages, truncated %t, planets among them %t", len(got), truncated, slices.Contains(textsOf(got), "planet"))
	}
}

// A beginning opens nothing: neither a conversation somebody is not in nor another space, in either order and with every
// filter.
func TestABeginningFindsNothingSomebodyMayNotRead(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, eve := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "eve")
	acme, globex := d.Space(t, ada, "acme"), d.Space(t, eve, "globex")
	bobMember := d.Join(t, ada, acme, bob)
	general, town := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "town")
	private := true
	secret, err := d.Chat.CreateChannel(t.Context(), ada.Principal(), acme.Id, openapi.ChannelCreate{Name: "secret", Private: &private})
	if err != nil {
		t.Fatal(err)
	}
	root := d.Say(t, ada, acme, general.Id, "budgeting")
	reply(t, d, bob, acme, root, "budgets, see https://example.com/reply", false)
	filed := d.Say(t, bob, acme, general.Id, "budgeted")
	attach(t, d, acme, filed, "table.csv", "text/csv")
	last := d.Say(t, ada, acme, general.Id, "budgetary")
	d.Say(t, ada, acme, town.Id, "budgets of the town at https://example.com/town")
	inSecret := d.Say(t, ada, acme, secret.Id, "budgets in secret at https://example.com/secret")
	reply(t, d, ada, acme, inSecret, "budgets in a secret thread", false)
	lobby := d.MainChannel(t, eve, globex)
	other := d.Say(t, eve, globex, lobby.Id, "budgets of globex at https://example.com/globex")
	reply(t, d, eve, globex, other, "budgets in a thread of globex", false)

	for name, tc := range map[string]struct {
		filter chat.SearchFilter
		want   []string
	}{
		"no filter":      {chat.SearchFilter{}, []string{"budgetary", "budgeted", "budgets, see https://example.com/reply", "budgeting"}},
		"a conversation": {chat.SearchFilter{ConversationID: &general.Id}, []string{"budgetary", "budgeted", "budgets, see https://example.com/reply", "budgeting"}},
		"an author":      {chat.SearchFilter{AuthorID: &bobMember.Id}, []string{"budgeted", "budgets, see https://example.com/reply"}},
		"from":           {chat.SearchFilter{Since: &last.CreatedAt}, []string{"budgetary"}},
		"until":          {chat.SearchFilter{Until: &last.CreatedAt}, []string{"budgeted", "budgets, see https://example.com/reply", "budgeting"}},
		"files":          {chat.SearchFilter{HasFile: true}, []string{"budgeted"}},
		"links":          {chat.SearchFilter{HasLink: true}, []string{"budgets, see https://example.com/reply"}},
		"replies":        {chat.SearchFilter{InThreads: true}, []string{"budgets, see https://example.com/reply"}},
	} {
		for _, sort := range []openapi.SearchSort{openapi.Newest, openapi.Relevance} {
			search := searching{who: bob, space: acme, words: "budg", filter: tc.filter, sort: sort}
			got, truncated := search.all(t, d, 2)
			if found, want := slices.Sorted(slices.Values(textsOf(got))), slices.Sorted(slices.Values(tc.want)); !slices.Equal(found, want) || truncated {
				t.Errorf("%s, %s first: bob finds %q, want %q", name, sort, found, want)
			}
			if sort == openapi.Newest && !slices.Equal(textsOf(got), tc.want) {
				t.Errorf("%s: bob finds %q, want %q", name, textsOf(got), tc.want)
			}
		}
	}
	for name, id := range map[string]*openapi.Conversation{"a private channel": &secret, "a public channel bob has not joined": &town, "a conversation of another space": &lobby} {
		_, err := d.Chat.SearchMessages(t.Context(), bob.Principal(), acme.Id, "budg", chat.SearchFilter{ConversationID: &id.Id}, nil, nil, nil)
		if !apptest.Refused(err, apierror.CodeNotFound) && !apptest.Refused(err, apierror.CodeForbidden) {
			t.Errorf("%s: error = %v, want a refusal", name, err)
		}
	}
	if _, err := d.Chat.SearchMessages(t.Context(), eve.Principal(), acme.Id, "budg", chat.SearchFilter{}, nil, nil, nil); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("an outsider searches: error = %v, want not_found", err)
	}
}
