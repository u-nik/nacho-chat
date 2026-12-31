package chat

import (
	"slices"
	"strings"
	"testing"
)

func TestTheLastWordOfASearch(t *testing.T) {
	for text, want := range map[string][2]string{
		"board":             {"board", "board"},
		"a board":           {"a board", "board"},
		"a board!":          {"a board", "board"},
		"board | (":         {"board", "board"},
		"board -":           {"board", "board"},
		"foo or board":      {"foo or board", "board"},
		"foo&board":         {"foo&board", "board"},
		"foo<board":         {"foo<board", "board"},
		"foo <-> board":     {"foo <-> board", "board"},
		"foo-board":         {"foo-board", "foo-board"},
		"foo- board":        {"foo- board", "board"},
		"-foo board":        {"-foo board", "board"},
		`"foo bar" board`:   {`"foo bar" board`, "board"},
		`-"foo bar" board`:  {`-"foo bar" board`, "board"},
		`"foo"board`:        {`"foo"board`, "board"},
		"Übersicht":         {"Übersicht", "Übersicht"},
		"a board?":          {"a board", "board"},
		"a board...":        {"a board", "board"},
		"'board',":          {"'board", "'board"},
		"a board* …":        {"a board", "board"},
		"-foo ?":            {},
		"board -?":          {},
		`"foo" ?`:           {},
		"? * …":             {},
		"cafe\u0301":        {"cafe\u0301", "cafe\u0301"},
		"":                  {},
		"!&|() -":           {},
		"foo -board":        {},
		"foo - board":       {},
		"foo --board":       {},
		"foo -(board":       {},
		"foo <-board":       {},
		`foo "board`:        {},
		`foo "bar board"`:   {},
		`foo"board"`:        {},
		`foo "-board" "bar`: {},
		`board ""`:          {},
	} {
		if upToWord, word := lastSearchWord(text); upToWord != want[0] || word != want[1] {
			t.Errorf("%q ends with %q, up to its end %q; want %q, %q", text, word, upToWord, want[1], want[0])
		}
	}
}

func TestWhatMayBeMissingBehindAWord(t *testing.T) {
	for _, tc := range []struct {
		language, word string
		want           []string
	}{
		{"en", "documentat", []string{"ion", "ive", "or"}},
		{"en", "Darkne", []string{"dly", "nce", "ss"}},
		{"en", "plann", []string{"ing"}},
		{"en", "even", []string{"ce"}},
		{"en", "sum", []string{"ent"}},
		{"en", "board", nil},
		{"de", "plann", nil},
		{"de", "Prüfun", []string{"g"}},
		{"de", "möglichk", []string{"eit"}},
	} {
		if got := searchCompletions(tc.language, tc.word); !slices.Equal(got, tc.want) {
			t.Errorf("behind %q (%s) may be missing %q, want %q", tc.word, tc.language, got, tc.want)
		}
	}
}

// Whatever somebody types, the mark is no part of it, and it is found behind it and nowhere else.
func TestTheMarkIsNoPartOfTheSearch(t *testing.T) {
	for _, text := range []string{"", "board", "xqx", "XQX board", "xqxqx", "axq", strings.Repeat("xq", 99) + "x"} {
		mark := searchMark(text)
		if strings.Contains(strings.ToLower(text), mark) || !strings.HasPrefix(mark, "xqx") || !strings.HasSuffix(mark, "x") {
			t.Errorf("the mark behind %q is %q", text, mark)
		}
	}
}

func TestAReadingIsSplitWhereTheMarkStands(t *testing.T) {
	for reading, want := range map[string][]string{
		"'foo' & 'boardxqx'":                       {"'foo' & 'board", ""},
		"'e-mailxqx' <-> 'e' <-> 'mailxqx'":        {"'e-mail", " <-> 'e' <-> 'mail", ""},
		"'überxqx'":                                {"'über", ""},
		"'foo' & 'board'":                          nil,
		"'foo' & 'boxqx'":                          nil,
		"'1.5' <-> 'xqx'":                          nil,
		"'dash-boxqx' <-> 'dash' <-> 'boxqx'":      nil,
		"'example.com/fooxqx' <-> '/fooxqx' & 'a'": {"'example.com/foo", " <-> '/foo", " & 'a'"},
	} {
		if got, ok := partsBeforeMark(reading, "xqx"); !slices.Equal(got, want) || ok != (want != nil) {
			t.Errorf("%s is split into %q, %t; want %q", reading, got, ok, want)
		}
	}
}

func TestABeginningFindsWhatOnlyGoesOnWhereItEnds(t *testing.T) {
	word, compound := []string{"'foo' & 'plan", ""}, []string{"'e-mai", " <-> 'e' <-> 'mai", ""}
	for _, tc := range []struct {
		reading string
		parts   []string
		want    bool
	}{
		{"'foo' & 'plan'", word, true},
		{"'foo' & 'planet'", word, true},
		{"'foo' & 'pla'", word, false},
		{"'bar' & 'plan'", word, false},
		{"'foo' & 'plan' & 'bar'", word, false},
		{"", word, false},
		{"'e-mail' <-> 'e' <-> 'mail'", compound, true},
		{"'e-mail' <-> 'e' <-> 'ma'", compound, false},
		{"'e-ma' <-> 'e' <-> 'mail'", compound, false},
		{"'e-mail'", compound, false},
	} {
		if got := begins(tc.reading, tc.parts); got != tc.want {
			t.Errorf("%s begins like %q: %t, want %t", tc.reading, tc.parts, got, tc.want)
		}
	}
}
