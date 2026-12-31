package searchengine

import (
	"slices"
	"strings"
	"testing"
)

// What a query means where it is searched for inside words; how it is read otherwise, a test holds against PostgreSQL
// (internal/chat).
func TestAWordIsSearchedForInsideOthersFromThreeCharactersOn(t *testing.T) {
	t.Parallel()
	for text, want := range map[string][]string{
		"board":              {"board"},
		"BOARD":              {"board"},
		"Prüfung":            {"prufung"},
		"Pru\u0308fung":      {"prufung"},
		"straße":             {"strasse"},
		"café":               {"café"},
		"ab":                 nil,
		"üb":                 nil,
		"abc":                {"abc"},
		"ß":                  nil,
		"aß":                 nil,
		"🎉🎉🎉":                nil,
		"板板板":                {"板板板"},
		"(board)":            {"board"},
		"-board":             nil,
		`"board"`:            nil,
		`"the board" plan`:   {"plan"},
		"board or board":     {"board"},
		"dash board":         {"dash", "board"},
		"foo-bar":            {"foo-bar"},
		"a.b":                {"a.b"},
		"foo\u00a0bar":       nil,
		"ada@example.com":    {"ada@example.com"},
		`c:\temp`:            {`temp`},
		"":                   nil,
		"board -dash -\"a\"": {"board"},
	} {
		if got := Parse(text).parts(); !slices.Equal(got, want) {
			t.Errorf("%q is searched for as %q, want %q", text, got, want)
		}
	}
}

func TestTheWordsAroundAPartAreNamedAsTheyStandThere(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		query, text string
		want        []string
	}{
		{"board", "The Dashboard and the BOARD, a keyboard.", []string{"Dashboard", "BOARD", "keyboard"}},
		{"board", "dashboard Dashboard DASHBOARD", []string{"dashboard"}},
		{"prufung", "Zur Rechnungsprüfung!", []string{"Rechnungsprüfung"}},
		{"strasse", "Hauptstraße 5", []string{"Hauptstraße"}},
		{"foo-bar", "a xfoo-bary b", []string{"xfoo", "bary"}},
		{"oo-ba", "a xfoo-bary b", []string{"xfoo", "bary"}},
		{"example.com/hand", "see https://example.com/handbook", []string{"example", "com", "handbook"}},
		{"dash board", "a dashboard and dashes", []string{"dashboard", "dashes"}},
		{"board -dash", "a dashboard", []string{"dashboard"}},
		{`"board"`, "a dashboard", nil},
		{"rd an", "board and", nil},
		{"board", "", nil},
	} {
		if got := Parse(tc.query).MatchedWords(tc.text, 10); !slices.Equal(got, tc.want) {
			t.Errorf("%q names %q in %q, want %q", tc.query, got, tc.text, tc.want)
		}
	}
	if got := Parse("board").MatchedWords("aboard bboard cboard", 2); len(got) != 2 {
		t.Errorf("more words than asked for: %q", got)
	}
}

func TestTheWordsOfATsvectorKeepTheirPlaces(t *testing.T) {
	t.Parallel()
	for vector, want := range map[string]string{
		"":                               "",
		"'board':2 'meet':3 'monday':5":  "board meet \x01 monday",
		"'a':3,1 'b':2":                  "a b a",
		"'it''s':1 'back\\\\slash':2":    `it's back\slash`,
		"'/handbook/intro':2 '1,2':1":    "1,2 /handbook/intro",
		"'Übung':1A 'x':2":               "x",
		"'Übung':1 'übung':2 'straße':3": "ubung ubung strasse",
		"'same':1 'place':1 'next':2":    "same next",
		"'with space':1 'b':2":           "with_space b",
	} {
		if got := placed(wordsOf(vector)); got != want {
			t.Errorf("%s is written as %q, want %q", vector, got, want)
		}
	}
	// A long gap stays one: PostgreSQL counts the places of a text up to 16383.
	if got := placed(wordsOf("'a':1 'b':16383")); strings.Count(got, gap) != 16381 {
		t.Errorf("%d places between the two words", strings.Count(got, gap))
	}
}
