//go:build integration

package chat_test

import (
	"fmt"
	"math/rand/v2"
	"regexp"
	"strings"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/searchengine"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

// tsquery writes an analyzed query as PostgreSQL would.
func tsquery(query searchengine.Query) string {
	groups := make([]string, len(query.Groups))
	for i, group := range query.Groups {
		operands := make([]string, len(group))
		for j, operand := range group {
			var out strings.Builder
			for k, word := range operand.Words {
				if k > 0 {
					fmt.Fprintf(&out, " <%d> ", word.Place-operand.Words[k-1].Place)
				}
				out.WriteString("'" + strings.ReplaceAll(strings.ReplaceAll(word.Text, `\`, `\\`), "'", "''") + "'")
			}
			operands[j] = out.String()
			if len(operand.Words) > 1 {
				operands[j] = "(" + operands[j] + ")"
			}
			if operand.Excluded {
				operands[j] = "!" + operands[j]
			}
		}
		groups[i] = strings.Join(operands, " & ")
	}
	return strings.Join(groups, " | ")
}

// notNot is an operand PostgreSQL excludes twice, which is not excluded.
var notNot = regexp.MustCompile(`!!(?:\( ([^()]*) \)|('))`)

// The search engine understands a query as PostgreSQL does: the same words, phrases and operators, whatever somebody
// types. PostgreSQL itself says what it makes of the text.
func TestAQueryIsReadAsPostgreSQLReadsIt(t *testing.T) {
	t.Parallel()
	pool := testenv.Database(t).Pool
	queries := dbgen.New(pool)
	typed := []string{
		"board", "Board plan", "board or plan", "board OR plan", "or", "or board", "board or", "board or ", "board or or plan", "board oR -plan",
		"orange or-ange", "board or\"plan b\"", "board or(plan)", "-board", "board -plan", "board - plan", "--board", "---board", "board -", "-",
		`"board plan"`, `-"board plan"`, `"board of the plan"`, `"the board"`, `"board`, `board"plan"`, `""`, `"" board`, `"board plan" or -lunch meeting`,
		"foo-bar", "report_final.pdf", "ada@example.com", "https://example.com/board?x=1", "/usr/share/board", "1.5 -3 +4 v2.0.1", "it's l'été", "don't",
		"(board) & plan | lunch !meeting", "board:plan", ":board", "board: plan", "a:b:c", "::", "Prüfung Straße", "der die das", "the of", "board the or the", "the or board",
		"board\u00a0plan", "board\u2003plan", "board\u202fplan", "🎉 board", "🎉", `\ board`, `bo\ard`, "'board'", "board*", "board:*", "<b>board</b>", "&amp; board", "board,plan;lunch",
	}
	pieces := []string{
		"board", "plan", "Prüfung", "the", "der", "or", "OR", "-", "-", "--", `"`, `"`, " ", " ", " ", " ", "(", ")", "&", "|", "!", ":", "foo-bar", "a.b", "x@y.de", "'", `\`, "🎉",
		"\u00a0", "1.5", "/", "_", "*", "<3>", "<b>",
	}
	random := rand.New(rand.NewPCG(3, 78))
	for range 3000 {
		var query strings.Builder
		for range 1 + random.IntN(9) {
			query.WriteString(pieces[random.IntN(len(pieces))])
		}
		typed = append(typed, query.String())
	}
	for i, text := range typed {
		language := []string{"en", "de"}[i%2]
		query := searchengine.Parse(text)
		texts := query.Texts()
		rows, err := queries.ListSearchWords(t.Context(), dbgen.ListSearchWordsParams{Words: texts, SearchLanguage: language})
		if err != nil {
			t.Fatal(err)
		}
		words := make([][]searchengine.Word, len(texts))
		for _, row := range rows {
			words[row.Number-1] = append(words[row.Number-1], searchengine.Word{Text: row.Word, Place: int(row.Place)})
		}
		query = query.Analyze(words)
		var got, want string
		err = pool.QueryRow(t.Context(), "select $1::tsquery::text, websearch_to_tsquery(nacho_search_config($2), $3)::text", tsquery(query), language, text).Scan(&got, &want)
		if err != nil {
			t.Fatalf("%q as %s: %v", text, tsquery(query), err)
		}
		for strings.Contains(want, "!!!") {
			want = strings.ReplaceAll(want, "!!!", "!")
		}
		if want = notNot.ReplaceAllString(want, "$1$2"); got != want {
			t.Errorf("%q is read as %s, PostgreSQL reads %s", text, got, want)
		}
	}
}
