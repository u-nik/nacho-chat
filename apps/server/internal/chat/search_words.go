package chat

import (
	"context"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
)

// MinSearchBeginning is how many characters the last word of a search needs to be the beginning of others as well.
// Fewer begin too much: the words that match would be read from the index only to be thrown away. Clients read it from
// x-limits of the API description (searchBeginningLength).
const MinSearchBeginning = 3

// searchWords is what somebody searches for, as PostgreSQL reads it (tsquery).
type searchWords struct {
	// any finds the words of the search, and those that begin with its last one.
	any string
	// whole finds the words alone, in every form. It is the same as any if the last one is no beginning.
	whole string
}

// searchEndings are the endings the stemmer of a search language cuts off a word: "documentation" stands in the index as
// "document", which does not begin with "documentat". One more ending belongs here only if it leaves another stem than
// these do for a beginning that reaches into it. They were chosen from the 45,000 most frequent words of each language:
// all but one in a thousand of their beginnings lead to the word (docs/specification.md 5.11).
var searchEndings = map[openapi.SearchLanguage][]string{
	openapi.SearchLanguageEn: {
		"ability", "ance", "ation", "ative", "ator", "edly", "ence", "ful", "ibility", "ies", "ing", "ingly", "ion",
		"ional", "ism", "ity", "ive", "ize", "ly", "ment", "ness", "ous",
	},
	openapi.SearchLanguageDe: {"enheit", "erinnen", "heit", "isch", "keit", "lich", "lichkeit", "sse", "st", "ung"},
}

// readSearch has PostgreSQL read what somebody searches for, in the search language of the space, once for all queries of
// the search. websearch_to_tsquery reads it: it accepts any text, but knows no beginnings of words. So it also reads the
// text up to the last word with a mark behind it, and where the mark comes back is where that word ends: there the
// beginning goes. That way, no rule of reading a search stands here a second time, and nothing somebody types can be a
// syntax error (docs/specification.md 5.11).
func readSearch(ctx context.Context, queries *dbgen.Queries, language, text string) (searchWords, error) {
	texts := []string{text}
	upToWord, word := lastSearchWord(text)
	mark := searchMark(text)
	if utf8.RuneCountInString(word) >= MinSearchBeginning {
		texts = append(texts, word, upToWord+mark)
		for _, rest := range searchCompletions(language, word) {
			texts = append(texts, upToWord+rest)
		}
	}
	readings, err := queries.ReadSearch(ctx, dbgen.ReadSearchParams{SearchLanguage: language, Texts: texts})
	if err != nil {
		return searchWords{}, err
	}
	words := searchWords{any: readings[0], whole: readings[0]}
	// Of a stop word nothing is left, and what it begins was not asked for.
	if len(texts) == 1 || readings[1] == "" {
		return words, nil
	}
	parts, ok := partsBeforeMark(readings[2], mark)
	if !ok {
		return words, nil
	}
	// A completed word may be a stop word, as "doing" is behind "doi". PostgreSQL leaves it out, and what remains would find
	// every message without regard to the last word, or be no query at all. Where it reads several words out of the last
	// one, one of them is enough: of "read-only" it leaves out "only", but not the whole.
	least := strings.Count(readings[2], "'") - 2*(len(parts)-2)
	completed := slices.DeleteFunc(readings[3:], func(reading string) bool { return strings.Count(reading, "'") < least })
	alternatives := []string{strings.Join(parts, "':*")}
	for _, reading := range append(readings[:1:1], completed...) {
		if !begins(reading, parts) && !slices.Contains(alternatives, reading) {
			alternatives = append(alternatives, reading)
		}
	}
	// In the text of a query, "|" binds the least: nothing needs parentheses.
	words.any = strings.Join(alternatives, " | ")
	return words, nil
}

// partsBeforeMark splits a reading at the mark behind its last word, and at the quotation mark that ends the word there.
// PostgreSQL may read several words out of the last one, as out of "e-mail", and each that ends with the mark is a
// beginning. It returns false if one of them is too short for that, or empty, because PostgreSQL parts the mark from what
// was typed, such as "1.5".
func partsBeforeMark(reading, mark string) ([]string, bool) {
	parts := strings.Split(reading, mark+"'")
	if len(parts) == 1 {
		return nil, false
	}
	for _, part := range parts[:len(parts)-1] {
		if utf8.RuneCountInString(part[strings.LastIndexByte(part, '\'')+1:]) < MinSearchBeginning {
			return nil, false
		}
	}
	return parts, true
}

// begins says whether a reading differs from the one that was split into parts only in that its words go on where the
// beginnings end: those find everything it does.
func begins(reading string, parts []string) bool {
	for _, part := range parts[:len(parts)-1] {
		rest, ok := strings.CutPrefix(reading, part)
		if !ok {
			return false
		}
		_, reading, _ = strings.Cut(rest, "'")
	}
	return reading == parts[len(parts)-1]
}

// searchMark returns a word that text does not contain, to be put behind its last one. The stemmers of the search
// languages cut nothing off a word that ends with an x.
func searchMark(text string) string {
	mark := "xqx"
	for text = strings.ToLower(text); strings.Contains(text, mark); {
		mark += "qx"
	}
	return mark
}

// searchCompletions returns what may be missing behind a word that ends within an ending the stemmer cuts off, each once.
func searchCompletions(language, word string) []string {
	word = strings.ToLower(word)
	var completions []string
	add := func(rest string) {
		if !slices.Contains(completions, rest) {
			completions = append(completions, rest)
		}
	}
	for _, ending := range searchEndings[openapi.SearchLanguage(language)] {
		for typed := 1; typed < len(ending); typed++ {
			// Too many words end with an "n" to take it for the start of "ness": "even" would find "Eve".
			if strings.HasSuffix(word, ending[:typed]) && ending[:typed] != "n" {
				add(ending[typed:])
			}
		}
	}
	// "planning" stands in the index as "plan", which does not begin with "plann" either.
	if last := len(word) - 1; openapi.SearchLanguage(language) == openapi.SearchLanguageEn && last > 0 && word[last] == word[last-1] {
		add("ing")
	}
	return completions
}

// lastSearchWord returns the last word of a search and the text up to its end, or nothing if the search ends with a phrase
// or with something a minus excludes. It parts the text where websearch_to_tsquery does. What stands behind the last
// letter or digit of a word, as in "docu?" or "docu ...", does not belong to it: PostgreSQL would part the mark from it.
func lastSearchWord(text string) (upToWord, word string) {
	const parting = " \t\n\v\f\r\"!&|()<"
	excluded := false
	for at := 0; at < len(text); {
		switch {
		case text[at] == '"':
			upToWord, word, excluded = "", "", false
			end := strings.IndexByte(text[at+1:], '"')
			if end < 0 {
				return "", ""
			}
			at += end + 2
		case text[at] == '-':
			excluded = true
			at++
		case strings.IndexByte(parting, text[at]) >= 0:
			at++
		default:
			end := len(text)
			if next := strings.IndexAny(text[at:], parting); next >= 0 {
				end = at + next
			}
			typed := strings.TrimRightFunc(text[at:end], func(r rune) bool {
				return !unicode.IsLetter(r) && !unicode.IsMark(r) && !unicode.IsDigit(r)
			})
			switch {
			case excluded:
				upToWord, word = "", ""
			case typed != "":
				upToWord, word = text[:at+len(typed)], typed
			}
			excluded = false
			at = end
		}
	}
	return upToWord, word
}
