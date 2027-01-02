package chat

import (
	"encoding/json"
	"errors"
	"maps"
	"math"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
)

// The web client highlights what matched and reads the same file (apps/web/tests/unit/keywords.test.mjs): what notifies a
// member is what they see marked.
func TestWhichKeywordsAMessageSays(t *testing.T) {
	encoded, err := os.ReadFile("testdata/keywords.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name     string   `json:"name"`
		Text     string   `json:"text"`
		Keywords []string `json:"keywords"`
		Says     []string `json:"says"`
		// Formulas is the setting the case is about; without it, a message says the same with both.
		Formulas *bool `json:"formulas"`
	}
	if err := json.Unmarshal(encoded, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) == 0 {
		t.Fatal("no cases")
	}
	for _, tc := range cases {
		for _, formulas := range []bool{true, false} {
			if tc.Formulas != nil && *tc.Formulas != formulas {
				continue
			}
			phrases := phrasesIn(tc.Text, formulas)
			said := []string{}
			for _, keyword := range tc.Keywords {
				if slices.Contains(phrases, strings.Join(wordsIn(keyword), " ")) {
					said = append(said, keyword)
				}
			}
			if !slices.Equal(said, tc.Says) {
				t.Errorf("%s, formulas %t: %q says %q, want %q (phrases %q)", tc.Name, formulas, tc.Text, said, tc.Says, phrases)
			}
		}
	}
}

func TestThePhrasesOfAMessage(t *testing.T) {
	for text, want := range map[string][]string{
		"":                {},
		"One two one":     {"one two one", "one two", "one", "two one", "two"},
		"a b\n\nc":        {"a b", "a", "b", "c"},
		"same same, same": {"same same same", "same same", "same"},
		// A row of words longer than a keyword may be is none.
		strings.Repeat("x", 30) + " " + strings.Repeat("y", 30): {strings.Repeat("x", 30), strings.Repeat("y", 30)},
		strings.Repeat("z", MaxKeywordLength+1):                 {},
		strings.Repeat("ü", MaxKeywordLength):                   {strings.Repeat("ü", MaxKeywordLength)},
	} {
		if got := phrasesIn(text, true); !slices.Equal(got, want) || got == nil {
			t.Errorf("phrases of %q = %q, want %q", text, got, want)
		}
	}
}

// The job reads the longest message there may be in every run, and an edit within the lock of the message. The slowest of
// these takes about 50 ms. The limit is a hundred times that and holds for the fastest of three attempts, so that a busy
// machine or the race detector does not exceed it. It finds a text that takes seconds, not one that has become a few
// times slower.
func TestTheLongestMessageIsReadInNoTime(t *testing.T) {
	const limit, attempts = 5 * time.Second, 3
	for name, text := range map[string]string{
		"short words":    strings.Repeat("a b ", MaxMessageLength/4),
		"other words":    manyWords(MaxMessageLength),
		"brackets":       strings.Repeat("[", MaxMessageLength/2) + strings.Repeat("](", MaxMessageLength/4),
		"backticks":      strings.Repeat("` `` ", MaxMessageLength/5),
		"open addresses": strings.Repeat("a@", MaxMessageLength/2),
		"nested items":   strings.Repeat("- ", MaxMessageLength/4) + "a" + strings.Repeat("\n", MaxMessageLength/2-2) + "b",
		"nested quotes":  strings.Repeat(strings.Repeat("> ", 49)+"a\n", MaxMessageLength/100),
		"tabs":           strings.Repeat("-\t", MaxMessageLength/2),
	} {
		fastest := time.Duration(math.MaxInt64)
		for attempt := 0; attempt < attempts && fastest > limit; attempt++ {
			start := time.Now()
			phrasesIn(text, true)
			fastest = min(fastest, time.Since(start))
		}
		if fastest > limit {
			t.Errorf("%s: read in %v at best, want at most %v", name, fastest, limit)
		}
	}
}

// manyWords returns a text of different words.
func manyWords(length int) string {
	var text strings.Builder
	for i := 0; text.Len() < length-4; i++ {
		text.WriteString(string([]rune{'a' + rune(i%26), 'a' + rune(i/26%26), 'a' + rune(i/676%26), ' '}))
	}
	return text.String()
}

func TestWhatAListOfKeywordsMayHold(t *testing.T) {
	many := func(n int) []string {
		return strings.Fields(manyWords(4 * (n + 1)))[:n]
	}
	invalid := func(field, code string) map[string]string {
		return map[string]string{field: code}
	}
	for _, tc := range []struct {
		name    string
		entries []string
		typed   []string
		wrong   map[string]string
	}{
		{"nothing", []string{}, []string{}, nil},
		{"no list", nil, nil, invalid("keywords", apierror.FieldRequired)},
		{"as typed, without the space around and between", []string{"  Release \t Notes "}, []string{"Release Notes"}, nil},
		{"the first of those that match the same", []string{"E-Mail", "e mail", "Invoice", "INVOICE"}, []string{"E-Mail", "Invoice"}, nil},
		{"the shortest and the longest", []string{"ab", strings.Repeat("ü", 50)}, []string{"ab", strings.Repeat("ü", 50)}, nil},
		{"three words", []string{"one two three"}, []string{"one two three"}, nil},
		{"as many as there may be", many(20), many(20), nil},
		{"one more", many(21), nil, invalid("keywords", apierror.FieldTooLong)},
		{"one character", []string{"ok", "a"}, nil, invalid("keywords[1]", apierror.FieldTooShort)},
		{"one letter with signs", []string{"C++"}, nil, invalid("keywords[0]", apierror.FieldTooShort)},
		{"one character too many", []string{strings.Repeat("ü", 51)}, nil, invalid("keywords[0]", apierror.FieldTooLong)},
		{"letters that become two characters", []string{strings.Repeat("\u0958", 25)}, []string{strings.Repeat("\u0958", 25)}, nil},
		{"one of them too many", []string{strings.Repeat("\u0958", 26)}, nil, invalid("keywords[0]", apierror.FieldTooLong)},
		{"empty", []string{"  "}, nil, invalid("keywords[0]", apierror.FieldRequired)},
		{"four words", []string{"one two three four"}, nil, invalid("keywords[0]", apierror.FieldInvalid)},
		{"four words by hyphens", []string{"state-of-the-art"}, nil, invalid("keywords[0]", apierror.FieldInvalid)},
		{"no word", []string{"?!"}, nil, invalid("keywords[0]", apierror.FieldInvalid)},
		{"a control character", []string{"in\x00voice"}, nil, invalid("keywords[0]", apierror.FieldInvalid)},
		{"several wrong ones", []string{"a", "fine", "?!"}, nil, map[string]string{
			"keywords[0]": apierror.FieldTooShort, "keywords[2]": apierror.FieldInvalid,
		}},
	} {
		list, err := keywordsFrom(tc.entries)
		if tc.wrong == nil {
			if err != nil || !slices.Equal(list.typed, tc.typed) || len(list.normalized) != len(list.typed) {
				t.Errorf("%s: %q, %v, want %q", tc.name, list.typed, err, tc.typed)
			}
			continue
		}
		var refused *apierror.Error
		if !errors.As(err, &refused) {
			t.Errorf("%s: %v, want an error", tc.name, err)
			continue
		}
		wrong := map[string]string{}
		for _, field := range refused.Fields {
			wrong[field.Field] = field.Code
		}
		if !maps.Equal(wrong, tc.wrong) {
			t.Errorf("%s: %v, want %v", tc.name, wrong, tc.wrong)
		}
	}
}

func TestTheETagOfAListNamesWhatItHolds(t *testing.T) {
	tag := func(typed ...string) string { return keywordList{typed: typed}.etag() }
	if tag() == tag("invoice") || tag("a b") == tag("a", "b") || tag("Invoice") == tag("invoice") || tag("a", "b") == tag("b", "a") {
		t.Error("two lists have one etag")
	}
	if first, second := tag("a", "b"), tag("a", "b"); first != second || !strings.HasPrefix(first, `"`) {
		t.Errorf("the etag of one list is %s and %s", first, second)
	}
}

func TestAPageOfTwoQueries(t *testing.T) {
	member := func(n byte) uuid.UUID { return uuid.UUID{15: n} }
	concerned := func(numbers ...byte) (found []candidate) {
		for _, n := range numbers {
			found = append(found, candidate{memberID: member(n), all: true})
		}
		return found
	}
	listening := func(numbers ...byte) (found []candidate) {
		for _, n := range numbers {
			found = append(found, candidate{memberID: member(n), keyword: "invoice"})
		}
		return found
	}
	for _, tc := range []struct {
		name                 string
		concerned, listeners []candidate
		want                 []byte
		both                 []byte
		full                 bool
	}{
		{"nobody", nil, nil, nil, nil, false},
		{"only the first query", concerned(1, 2), nil, []byte{1, 2}, nil, false},
		{"only the first query, full", concerned(1, 2, 3), nil, []byte{1, 2, 3}, nil, true},
		{"only the second query", nil, listening(1, 2), []byte{1, 2}, nil, false},
		{"only the second query, full", nil, listening(1, 2, 3), []byte{1, 2, 3}, nil, true},
		{"one after the other", concerned(1, 3), listening(2), []byte{1, 2, 3}, nil, false},
		{"a member both found", concerned(1, 2), listening(2, 3), []byte{1, 2, 3}, []byte{2}, false},
		{"more than a page together", concerned(1, 3), listening(2, 4), []byte{1, 2, 3}, nil, true},
		// The first query may have left out somebody after 3, whom the page must not skip.
		{"the first is full", concerned(1, 2, 3), listening(4), []byte{1, 2, 3}, nil, true},
		{"the second is full", concerned(1, 9), listening(2, 3, 4), []byte{1, 2, 3}, nil, true},
		{"both are full", concerned(1, 5, 6), listening(1, 2, 3), []byte{1, 2, 3}, []byte{1}, true},
		{"exactly a page", concerned(1), listening(2, 3), []byte{1, 2, 3}, nil, false},
	} {
		page, full := joinPages(tc.concerned, tc.listeners, 3)
		var got, both []byte
		for _, found := range page {
			got = append(got, found.memberID[15])
			if found.all && found.keyword != "" {
				both = append(both, found.memberID[15])
			}
		}
		if !slices.Equal(got, tc.want) || !slices.Equal(both, tc.both) || full != tc.full {
			t.Errorf("%s: %v, both %v, full %v, want %v, %v, %v", tc.name, got, both, full, tc.want, tc.both, tc.full)
		}
	}
}
