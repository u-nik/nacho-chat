//go:build integration

package chat

import (
	"math/rand/v2"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

// What the search makes of what somebody types (docs/specification.md 5.11). What it finds with it is in
// search_beginnings_integration_test.go.
func TestASearchIsReadWithItsLastWordAsABeginning(t *testing.T) {
	t.Parallel()
	app, err := pgx.Connect(t.Context(), db.DSN(testenv.Database(t).App, "nacho-test"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = app.Close(t.Context()) })
	for _, tc := range []struct {
		language, text string
		want           searchWords
	}{
		{"en", "launch pla", searchWords{"'launch' & 'pla':*", "'launch' & 'pla'"}},
		{"en", "launch or pla", searchWords{"'launch' | 'pla':*", "'launch' | 'pla'"}},
		{"en", `-draft "next year" pla`, searchWords{"!'draft' & 'next' <-> 'year' & 'pla':*", "!'draft' & 'next' <-> 'year' & 'pla'"}},
		// A form of a word is found as such; what begins with its stem, but not with it, is not.
		{"en", "plans", searchWords{"'plans':* | 'plan'", "'plan'"}},
		// The ending that stemming cuts off is completed.
		{"en", "launch documentat", searchWords{"'launch' & 'documentat':* | 'launch' & 'document'", "'launch' & 'documentat'"}},
		{"en", "plann", searchWords{"'plann':* | 'plan'", "'plann'"}},
		{"de", "Rechnung", searchWords{"'rechnung':*", "'rechnung'"}},
		{"de", "Rechnungsprü", searchWords{"'rechnungspru':*", "'rechnungspru'"}},
		{"de", "Rechnungsprüfu", searchWords{"'rechnungsprufu':* | 'rechnungspruf'", "'rechnungsprufu'"}},
		{"de", "Maß", searchWords{"'mass':*", "'mass'"}},
		// Not to a stop word, "doing" and "warst": the last word would not count any more. 'do' is the stem of "doingly".
		{"en", "doi", searchWords{"'doi':* | 'do'", "'doi'"}},
		{"en", "paper doi", searchWords{"'paper' & 'doi':* | 'paper' & 'do'", "'paper' & 'doi'"}},
		{"de", "Star Wars", searchWords{"'star' & 'wars':* | 'star' & 'war'", "'star' & 'war'"}},
		{"de", "-Star Wars", searchWords{"!'star' & 'wars':* | !'star' & 'war'", "!'star' & 'war'"}},
		{"de", "Star_Wars", searchWords{"'star' <-> 'wars':* | 'star' <-> 'war'", "'star' <-> 'war'"}},
		// Of "read-only" the whole is left, and that is how it stands in the index.
		{"en", "read-onl", searchWords{"'read-onl':* <-> 'read' <-> 'onl':* | 'read-on' <-> 'read'", "'read-onl' <-> 'read' <-> 'onl'"}},
		// One that PostgreSQL reads several words out of: each that ends where the text does.
		{"en", "dash-boar", searchWords{"'dash-boar':* <-> 'dash' <-> 'boar':*", ""}},
		// No beginnings: too short, in a phrase, excluded, a stop word, a number that is over.
		{"en", "launch pl", searchWords{"'launch' & 'pl'", ""}},
		{"en", "launch dash-bo", searchWords{"'launch' & 'dash-bo' <-> 'dash' <-> 'bo'", ""}},
		{"en", "launch c++", searchWords{"'launch' & 'c'", ""}},
		{"de", "öl", searchWords{"'ol'", ""}},
		{"en", `"launch plan"`, searchWords{"'launch' <-> 'plan'", ""}},
		{"en", `launch "pla`, searchWords{"'launch' & 'pla'", ""}},
		{"en", "launch -plan", searchWords{"'launch' & !'plan'", ""}},
		{"en", "launch the", searchWords{"'launch'", ""}},
		{"en", "the", searchWords{"", ""}},
		{"en", "version 1.5", searchWords{"'version' & '1.5'", ""}},
	} {
		if tc.want.whole == "" {
			// The same, except for the word that comes in parts.
			tc.want.whole = strings.ReplaceAll(tc.want.any, ":*", "")
		}
		if got := read(t, app, tc.language, tc.text); got != tc.want {
			t.Errorf("%q is read as\n%q, want\n%q", tc.text, got, tc.want)
		}
	}
}

// Nothing somebody types is a syntax error, and with the beginnings a search finds everything it finds without them. The
// texts are made of what means something to PostgreSQL where it reads a query, and the same in every run.
func TestNoSearchIsASyntaxError(t *testing.T) {
	t.Parallel()
	app, err := pgx.Connect(t.Context(), db.DSN(testenv.Database(t).App, "nacho-test"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = app.Close(t.Context()) })
	pieces := []string{
		"&", "|", "!", "(", ")", ":", "*", ":*", "'", "''", `\`, `"`, "-", "<->", "<", ">", " ", " ", " ", " or ", ":A", "%", "$1", "/", ".", ",", "_", "@", "#", "+",
		"board", "boar", "planni", "the", "documentat", "doi", "wars", "ü", "ß", "1", "2026", "xqx", "xq", "x", "日本語", "🎉", "e\u0301", "https://example.com/pa", "report_final.p",
	}
	r := rand.New(rand.NewPCG(56, 56))
	const texts = 4000
	batch := &pgx.Batch{}
	for i := range texts {
		var b strings.Builder
		for range 1 + r.IntN(9) {
			b.WriteString(pieces[r.IntN(len(pieces))])
		}
		text, language := b.String(), []string{"en", "de"}[i%2]
		words := read(t, app, language, text)
		batch.Queue(`
			select coalesce(bool_and(v @@ $1::text::tsquery or not v @@ websearch_to_tsquery(nacho_search_config($2), $3)), true)
			from unnest(array['the boards are planned', 'documentation of 2026', 'Größe über 1', 'https://example.com/path', 'report_final.pdf']) d
			cross join lateral to_tsvector(nacho_search_config($2), d) v`, words.any, language, text).QueryRow(func(row pgx.Row) error {
			var kept bool
			if err := row.Scan(&kept); err != nil {
				t.Errorf("%q, read as %q: %v", text, words.any, err)
				return err
			}
			if !kept {
				t.Errorf("%q, read as %q, misses what it finds without beginnings", text, words.any)
			}
			return nil
		})
	}
	if err := app.SendBatch(t.Context(), batch).Close(); err != nil {
		t.Fatal(err)
	}
}
