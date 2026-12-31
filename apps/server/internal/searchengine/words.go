package searchengine

import (
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// MinPart is how many characters a word of a query needs to be found inside other words as well. The index knows the
// text in runs of three characters; a shorter word is found only where it stands by itself.
const MinPart = 3

// Query is what somebody searches for. One of its groups has to match, and of a group every operand.
type Query struct {
	Groups [][]Operand
}

// Operand is a word of a query, or a phrase between quotes.
type Operand struct {
	Text   string
	Phrase bool
	// Excluded is an operand behind a minus: it must not occur.
	Excluded bool
	// Words are what the language of the space leaves of Text (Query.Analyze).
	Words []Word
}

// Word is a word as PostgreSQL searches for it, reduced to its stem, and its place in the text it comes from: a stop
// word leaves a gap.
type Word struct {
	Text  string
	Place int
}

// Parse reads a query as websearch_to_tsquery of PostgreSQL does, so that both searches understand it alike: all words
// have to occur, text between quotes is a phrase, "or" between two operands lets one of them do, and a minus excludes
// what follows. "or" binds least. A test holds it to what PostgreSQL makes of the same text.
func Parse(text string) Query {
	var query Query
	var group []Operand
	excluded := false
	// expected is whether an operand comes next; between two operands without anything both have to occur.
	expected := true
	for text != "" {
		first, size := utf8.DecodeRuneInString(text)
		switch {
		case !expected && first != '"' && isOr(text):
			query.Groups = append(query.Groups, group)
			group, expected, text = nil, true, text[len("or"):]
		case isSpace(first) || isDelimiter(first):
			text = text[size:]
		case !expected:
			expected = true
		case first == '-':
			excluded = !excluded
			text = text[size:]
		case first == '"':
			phrase, rest, _ := strings.Cut(text[size:], `"`)
			group = append(group, Operand{Text: phrase, Phrase: true, Excluded: excluded})
			excluded, expected, text = false, false, rest
		default:
			end := wordEnd(text)
			group = append(group, Operand{Text: text[:end], Excluded: excluded})
			excluded, expected, text = false, false, text[end:]
		}
	}
	query.Groups = append(query.Groups, group)
	return query
}

// isSpace is what separates words for PostgreSQL. The database of the chart has the locale C, in which only the spaces of
// ASCII are any.
func isSpace(r rune) bool { return r == ' ' || (r >= '\t' && r <= '\r') }

// isDelimiter is a character that means something in other queries of PostgreSQL and here only ends a word.
func isDelimiter(r rune) bool { return strings.ContainsRune("!&|()<", r) }

func wordEnd(text string) int {
	for i, r := range text {
		if i > 0 && (isSpace(r) || isDelimiter(r) || r == '"' || r == ':') {
			return i
		}
	}
	return len(text)
}

// isOr reports whether text starts with the operator "or": as a word of its own, and with something behind it.
func isOr(text string) bool {
	if len(text) <= len("or") || !strings.EqualFold(text[:len("or")], "or") {
		return false
	}
	next, size := utf8.DecodeRuneInString(text[len("or"):])
	if next == '-' || next == '_' || unicode.IsLetter(next) || unicode.IsDigit(next) {
		return false
	}
	return strings.TrimLeftFunc(text[len("or")+size:], isSpace) != ""
}

// Texts are the texts of all operands, for what the language leaves of them (Analyze).
func (q Query) Texts() []string {
	var texts []string
	for _, group := range q.Groups {
		for _, operand := range group {
			texts = append(texts, operand.Text)
		}
	}
	return texts
}

// Analyze returns the query with the words the language leaves of each operand; words holds them in the order of Texts.
// An operand of which nothing is left, such as a stop word, says nothing and goes, and so does a group without any.
func (q Query) Analyze(words [][]Word) Query {
	var analyzed Query
	for _, group := range q.Groups {
		var kept []Operand
		for _, operand := range group {
			operand.Words, words = words[0], words[1:]
			if len(operand.Words) > 0 {
				kept = append(kept, operand)
			}
		}
		if len(kept) > 0 {
			analyzed.Groups = append(analyzed.Groups, kept)
		}
	}
	return analyzed
}

// Empty reports whether nothing is left to search for.
func (q Query) Empty() bool { return len(q.Groups) == 0 }

// part is the text an operand is searched for inside words, empty where it is not: a phrase stays one of whole words,
// a minus excludes no more than the word itself, and a word needs three characters. The punctuation around it, as in
// "(board)", is no part of it.
func (o Operand) part() string {
	if o.Phrase || o.Excluded {
		return ""
	}
	text := strings.TrimFunc(o.Text, func(r rune) bool { return !inWord(r) })
	if strings.ContainsFunc(text, unicode.IsSpace) || utf8.RuneCountInString(norm.NFC.String(text)) < MinPart {
		return ""
	}
	if text = Fold(text); utf8.RuneCountInString(text) < MinPart {
		return ""
	}
	return text
}

// parts are the texts the query searches for inside words, each once.
func (q Query) parts() []string {
	var parts []string
	for _, group := range q.Groups {
		for _, operand := range group {
			if part := operand.part(); part != "" && !slices.Contains(parts, part) {
				parts = append(parts, part)
			}
		}
	}
	return parts
}

// inWord is what words consist of: letters, digits and the marks that belong to a letter. The client marks matches
// between two characters that are none (apps/web/src/lib/search.ts).
func inWord(r rune) bool { return unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.IsMark(r) }

// Fold writes text the way parts of words are compared: in lower case, an umlaut as the vowel below it, ß as ss.
func Fold(text string) string {
	text = norm.NFD.String(strings.ToLower(text))
	text = strings.Map(func(r rune) rune {
		if r == '\u0308' {
			return -1
		}
		return r
	}, text)
	return strings.ReplaceAll(norm.NFC.String(text), "ß", "ss")
}

// MatchedWords returns the words of text in which the query finds one of its words as a part, each once, as they stand
// there, at most as many as most. What it finds as a whole word is among them.
func (q Query) MatchedWords(text string, most int) []string {
	var wanted [][]string
	parts := q.parts()
	for _, part := range parts {
		wanted = append(wanted, strings.FieldsFunc(part, func(r rune) bool { return !inWord(r) }))
	}
	var matched []string
	seen := map[string]bool{}
	for run := range strings.FieldsFuncSeq(text, unicode.IsSpace) {
		folded := Fold(run)
		var words, foldedWords []string
		for i, part := range parts {
			if !strings.Contains(folded, part) {
				continue
			}
			if words == nil {
				words = strings.FieldsFunc(run, func(r rune) bool { return !inWord(r) })
				for _, word := range words {
					foldedWords = append(foldedWords, Fold(word))
				}
			}
			for _, word := range covering(words, foldedWords, wanted[i]) {
				if len(matched) == most {
					return matched
				}
				if key := strings.ToLower(word); !seen[key] {
					seen[key] = true
					matched = append(matched, word)
				}
			}
		}
	}
	return matched
}

// covering returns the words, next to each other in one run of characters, that hold a part of words: the word around
// it, or, for one with punctuation such as "foo-bar", the words it goes through.
func covering(words, folded, part []string) []string {
	var found []string
	for start := range words {
		if start+len(part) > len(words) {
			break
		}
		fits := true
		for i, piece := range part {
			word := folded[start+i]
			switch {
			case len(part) == 1:
				fits = strings.Contains(word, piece)
			case i == 0:
				fits = strings.HasSuffix(word, piece)
			case i == len(part)-1:
				fits = strings.HasPrefix(word, piece)
			default:
				fits = word == piece
			}
			if !fits {
				break
			}
		}
		if fits {
			found = append(found, words[start:start+len(part)]...)
		}
	}
	return found
}

// gap stands in the index for a word that is left out, so that the others keep their places. No message holds the
// character (validate.Text).
const gap = "\x01"

// placed writes words so that the index gives each the place it has in its text: separated by spaces, with a gap for
// every place without a word. A database with the locale C leaves a capital umlaut as it is, so "Übung" is another word
// than "übung" there; here they are the same.
func placed(words []Word) string {
	var out strings.Builder
	next := 1
	if len(words) > 0 {
		next = words[0].Place
	}
	for i, word := range words {
		// Of several words in one place, the first one has it.
		if i > 0 && word.Place < next {
			continue
		}
		for ; next < word.Place; next++ {
			out.WriteString(gap)
			out.WriteByte(' ')
		}
		out.WriteString(strings.Map(func(r rune) rune {
			// PostgreSQL knows no word with a space in it; one with a character that only the index takes for a space
			// would be two.
			if unicode.IsSpace(r) {
				return '_'
			}
			return r
		}, Fold(word.Text)))
		out.WriteByte(' ')
		next = word.Place + 1
	}
	return strings.TrimSuffix(out.String(), " ")
}

// wordsOf reads the words of a tsvector in the way PostgreSQL writes it, 'word':1,3 'other':2, in the order of their
// places.
func wordsOf(vector string) []Word {
	var words []Word
	for vector != "" {
		_, rest, found := strings.Cut(vector, "'")
		if !found {
			break
		}
		var word strings.Builder
		i := 0
		for i < len(rest) {
			if c := rest[i]; c == '\'' || c == '\\' {
				// Both stand twice within a word; a single quote ends it.
				if i+1 >= len(rest) || rest[i+1] != c {
					break
				}
				i++
			}
			word.WriteByte(rest[i])
			i++
		}
		rest = strings.TrimPrefix(rest[min(i+1, len(rest)):], ":")
		places, after, _ := strings.Cut(rest, " ")
		for place := range strings.SplitSeq(places, ",") {
			if number, err := strconv.Atoi(place); err == nil {
				words = append(words, Word{Text: word.String(), Place: number})
			}
		}
		vector = after
	}
	slices.SortStableFunc(words, func(a, b Word) int { return a.Place - b.Place })
	return words
}
