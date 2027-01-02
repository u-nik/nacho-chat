package slack

import (
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// The text of a message arrives in one of two notations: as a tree (richtext.go) or in the markup people typed before
// there was one, which applications still use (mrkdwn.go). Both become the same blocks, and this file writes those in
// the Markdown of a message (docs/specification.md 3.7), escaping what would mean something there and did not in Slack.

// MentionKind says what a mention names.
type MentionKind int

const (
	MentionPerson MentionKind = iota
	MentionChannel
	// MentionEveryone and MentionPresent address everybody in the channel, and whoever of them is there. Here they are
	// words like any other: nobody hears of an imported message, and whoever edits theirs later need not have the right to
	// address everybody.
	MentionEveryone
	MentionPresent
)

// Mention is somebody or something a text names.
type Mention struct {
	Kind MentionKind
	// ID is that of the person or the channel in Slack.
	ID string
	// Name is what the text itself says about it, empty if nothing.
	Name string
}

// Piece is a part of a text: Markdown, or a mention.
type Piece struct {
	Markdown string
	Mention  *Mention
	// Verbatim says that the mention stands in a block of code, where only a name can stand.
	Verbatim bool
}

// Text is the text of a message. Whom it mentions becomes a token or a name only when it is written into a Space.
type Text []Piece

// tooLong reports whether the text was not written to its end (maxText).
func (t Text) tooLong() bool {
	size := 0
	for _, piece := range t {
		size += len(piece.Markdown)
	}
	return size > maxText
}

// Mentions returns the people and channels a text names, in the order they stand.
func (t Text) Mentions() []Mention {
	var mentions []Mention
	for _, piece := range t {
		if piece.Mention != nil && piece.Mention.ID != "" {
			mentions = append(mentions, *piece.Mention)
		}
	}
	return mentions
}

// Render returns the text as it is stored. resolve returns the token of a mention, empty if it has none, and the name
// to show instead. A mention of a few characters can become a long name, so the text ends once it has more than most
// bytes: it is too long then, and nobody needs the rest to know that.
func (t Text) Render(most int, resolve func(Mention) (token, name string)) string {
	var out strings.Builder
	for _, piece := range t {
		if out.Len() > most {
			break
		}
		if piece.Mention == nil {
			out.WriteString(piece.Markdown)
			continue
		}
		var token, name string
		sign := "@"
		switch piece.Mention.Kind {
		case MentionEveryone:
			name = "channel"
		case MentionPresent:
			name = "here"
		case MentionChannel:
			sign = "#"
			fallthrough
		default:
			token, name = resolve(*piece.Mention)
		}
		switch {
		case piece.Verbatim:
			// Neither the end of the code around it nor a token can be made of a name.
			out.WriteString(sign + inCode.Replace(name))
		case token != "":
			out.WriteString(token)
		default:
			out.WriteString(sign + escape(name, everything))
		}
	}
	return out.String()
}

// inCode takes what a name in code cannot have.
var inCode = strings.NewReplacer("`", "", "<", "")

type style uint8

const (
	bold style = 1 << iota
	italic
	strike
	code
)

// span is a part of a line that looks the same throughout.
type span struct {
	text    string
	style   style
	link    string
	mention *Mention
}

type blockKind int

const (
	paragraph blockKind = iota
	quote
	codeBlock
	item
)

type block struct {
	kind  blockKind
	spans []span
	// depth and number are those of an item of a list; number is 0 for a bullet.
	depth, number int
}

// maxDepth is how deep a list goes; Slack ends at nine. Below it, items stay where they are.
const maxDepth = 9

type writer struct {
	text Text
	out  strings.Builder
	// written is how many bytes of the text are not in out any more.
	written int
}

// maxText is how many bytes a text may have as Markdown, more than anybody can store of one. What is written around the
// lines of an entry can be many times as long as the entry.
const maxText = 10 << 20

// full reports whether the text is already longer than one may be. What is left of it does not matter then.
func (w *writer) full() bool {
	return w.written+w.out.Len() > maxText
}

// write writes the blocks as Markdown.
func write(blocks []block) Text {
	w := &writer{}
	kept := blocks[:0:0]
	for _, b := range blocks {
		if b.spans = trimmed(b); len(b.spans) == 0 {
			continue
		}
		if last := len(kept) - 1; last >= 0 && b.kind == paragraph && kept[last].kind == paragraph {
			// Lines that follow each other are one paragraph for Markdown.
			kept[last].spans = append(append(kept[last].spans, span{text: "\n"}), b.spans...)
			continue
		}
		kept = append(kept, b)
	}
	// widths are how far the text of an item of each depth is indented.
	var widths []int
	for i, b := range kept {
		if w.full() {
			break
		}
		if b.kind != item {
			widths = nil
		}
		if i > 0 {
			w.out.WriteString(between(kept[i-1], b, len(widths)))
		}
		switch b.kind {
		case codeBlock:
			w.fence(b.spans)
		case quote:
			w.lines(b.spans, "> ", "> ")
		case item:
			depth := min(b.depth, len(widths), maxDepth)
			indent := 0
			for _, width := range widths[:depth] {
				indent += width
			}
			mark := "- "
			if b.number > 0 {
				mark = strconv.Itoa(b.number) + ". "
			}
			widths = append(widths[:depth:depth], len(mark))
			margin := strings.Repeat(" ", indent)
			w.lines(b.spans, margin+mark, margin+strings.Repeat(" ", len(mark)))
		default:
			w.lines(b.spans, "", "")
		}
	}
	w.flush()
	return w.text
}

// between returns what separates two blocks. A paragraph right behind a quote or a list would be read as part of it. open
// is how deep the list goes that before belongs to.
func between(before, after block, open int) string {
	switch {
	case before.kind == quote && after.kind != codeBlock, before.kind == item && after.kind == paragraph,
		// Below a text, a list may only begin with 1.
		after.kind == item && after.number > 1 && after.depth >= open && before.kind != codeBlock:
		return "\n\n"
	}
	return "\n"
}

// trimmed returns the spans of a block without the characters no text may have, without the space at its end and
// without blank lines at its beginning. Nothing is left of a block that shows nothing.
func trimmed(b block) []span {
	var spans []span
	for i := 0; i < len(b.spans); {
		s := b.spans[i]
		if i++; s.mention != nil {
			spans = append(spans, s)
			continue
		}
		// Code has no other look, and leads nowhere.
		if b.kind == codeBlock {
			s.style, s.link = 0, ""
		}
		// What looks the same is one span.
		text := []string{s.text}
		for ; i < len(b.spans) && b.spans[i].mention == nil && (b.kind == codeBlock || b.spans[i].style == s.style && b.spans[i].link == s.link); i++ {
			text = append(text, b.spans[i].text)
		}
		s.text = clean(strings.Join(text, ""))
		if s.link != "" {
			spans = append(spans, inOneLine(s)...)
		} else if s.text != "" {
			spans = append(spans, s)
		}
	}
	for len(spans) > 0 && spans[0].mention == nil {
		text := spans[0].text
		if b.kind == codeBlock {
			// The indentation of the first line is part of the code.
			for {
				line, rest, more := strings.Cut(text, "\n")
				if !more || strings.TrimSpace(line) != "" {
					break
				}
				text = rest
			}
			if strings.TrimSpace(text) == "" && len(spans) == 1 {
				text = ""
			}
		} else {
			text = strings.TrimLeftFunc(text, unicode.IsSpace)
		}
		if spans[0].text = text; text != "" {
			break
		}
		spans = spans[1:]
	}
	for last := len(spans) - 1; last >= 0 && spans[last].mention == nil; last-- {
		if spans[last].text = strings.TrimRightFunc(spans[last].text, unicode.IsSpace); spans[last].text != "" {
			break
		}
		spans = spans[:last]
	}
	return spans
}

// maxBackticks is how many of them stay of a row. The marks around code are longer than any row in it, and take room in
// every part of a long message (Split).
const maxBackticks = 20

var longBackticks = regexp.MustCompile("`{" + strconv.Itoa(maxBackticks+1) + ",}")

// clean returns text with one kind of line end and without control characters.
func clean(text string) string {
	text = strings.ToValidUTF8(text, "")
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.Map(func(r rune) rune {
		switch {
		case r == '\r' || r == '\v' || r == '\f' || r == '\u2028' || r == '\u2029':
			return '\n'
		case unicode.IsControl(r) && r != '\n' && r != '\t':
			return -1
		}
		return r
	}, text)
	// Last: what stood between two rows may be gone now.
	return longBackticks.ReplaceAllString(text, strings.Repeat("`", maxBackticks))
}

// inOneLine returns a link with a name of one line: each further one would have to repeat the address. A line that ends
// in front of the name or behind it is none of its own.
func inOneLine(link span) []span {
	name := strings.Trim(link.text, "\n")
	before, after, _ := strings.Cut(link.text, name)
	link.text = strings.ReplaceAll(name, "\n", " ")
	return slices.DeleteFunc([]span{{text: before}, link, {text: after}}, func(s span) bool { return s.text == "" })
}

func (w *writer) flush() {
	if w.out.Len() > 0 {
		w.text = append(w.text, Piece{Markdown: w.out.String()})
		w.written += w.out.Len()
		w.out.Reset()
	}
}

func (w *writer) mention(mention *Mention, verbatim bool) {
	w.flush()
	w.text = append(w.text, Piece{Mention: mention, Verbatim: verbatim})
}

var backticks = regexp.MustCompile("`+")

// longestRun returns the length of the longest run of backticks in the spans.
func longestRun(spans []span) int {
	longest := 0
	for _, s := range spans {
		for _, run := range backticks.FindAllString(s.text, -1) {
			longest = max(longest, len(run))
		}
	}
	return longest
}

// fence writes a block of code.
func (w *writer) fence(spans []span) {
	mark := strings.Repeat("`", max(3, longestRun(spans)+1))
	w.out.WriteString(mark + "\n")
	for _, s := range spans {
		if s.mention != nil {
			w.mention(s.mention, true)
			continue
		}
		w.out.WriteString(s.text)
	}
	w.out.WriteString("\n" + mark)
}

// lines writes spans line by line, first in front of the first line and rest in front of all others.
func (w *writer) lines(spans []span, first, rest string) {
	marks := marksOf(spans)
	line, prefix := []span{}, first
	blank := false
	end := func() {
		if blank = blankLine(line); blank {
			w.out.WriteString(strings.TrimRight(prefix, " "))
		} else {
			w.out.WriteString(prefix)
			w.line(line, marks)
		}
		line, prefix = line[:0], rest
	}
	for _, s := range spans {
		if s.mention != nil {
			line = append(line, s)
			continue
		}
		for i, part := range strings.Split(s.text, "\n") {
			if i > 0 {
				end()
				w.out.WriteString("\n")
			}
			if w.full() {
				return
			}
			// Behind a blank line, an indentation of four spaces would make the line code.
			if len(line) == 0 && blank {
				part = strings.TrimLeft(part, " \t")
			}
			if part != "" {
				s.text = part
				line = append(line, s)
			}
		}
	}
	end()
}

func blankLine(line []span) bool {
	return !slices.ContainsFunc(line, func(s span) bool { return s.mention != nil || strings.TrimSpace(s.text) != "" })
}

// marks are the characters that stand for emphasis, code and formulas somewhere in a block. One alone means nothing in
// Markdown, and is left as it is.
type marks struct{ asterisk, underscore, tilde, backtick, dollar bool }

var everything = marks{true, true, true, true, true}

func marksOf(spans []span) marks {
	count := map[rune]int{}
	var styles style
	var before rune
	pair := false
	for _, s := range spans {
		styles |= s.style
		if s.style&code != 0 {
			continue
		}
		for _, r := range s.text {
			if strings.ContainsRune("*_~`", r) {
				count[r]++
			}
			pair = pair || r == '$' && before == '$'
			before = r
		}
	}
	return marks{
		asterisk:   count['*'] > 1 || styles&(bold|italic) != 0,
		underscore: count['_'] > 1,
		tilde:      count['~'] > 1 || styles&strike != 0,
		backtick:   count['`'] > 1 || styles&code != 0,
		// The price of something has one; two next to each other begin a formula.
		dollar: pair,
	}
}

// line writes one line. A mark of emphasis is only one where it touches the word it belongs to, so the space at the
// edges of a span stays outside, and where a mark would mean nothing (between a letter and a punctuation mark) the
// text goes without.
func (w *writer) line(spans []span, marks marks) {
	parts := split(spans)
	delimiters := delimiterRow(parts)
	var open []style
	start := true
	for i, part := range parts {
		want := part.style &^ code
		for len(open) > 0 && slices.ContainsFunc(open, func(s style) bool { return want&s == 0 }) {
			w.out.WriteString(markOf(open[len(open)-1]))
			open = open[:len(open)-1]
		}
		for _, s := range emphasis {
			if want&s != 0 && !slices.Contains(open, s) {
				w.out.WriteString(markOf(s))
				open = append(open, s)
			}
		}
		blank := part.mention == nil && strings.TrimSpace(part.text) == ""
		if start && !blank && delimiters && len(open) == 0 {
			w.out.WriteString(`\`)
			start = false
		}
		w.part(parts, i, marks, start && len(open) == 0)
		start = start && blank
	}
	for i := len(open) - 1; i >= 0; i-- {
		w.out.WriteString(markOf(open[i]))
	}
}

// emphasis are the styles with marks around a text, the outermost first.
var emphasis = []style{bold, italic, strike}

func markOf(s style) string {
	switch s {
	case bold:
		return "**"
	case italic:
		return "*"
	}
	return "~~"
}

// touching reports whether two pieces of code follow each other without a space. The marks of both would be read as one
// that is longer.
func touching(a, b span) bool {
	if a.mention != nil || b.mention != nil || a.style&b.style&code == 0 || a.link != b.link {
		return false
	}
	last, _ := utf8.DecodeLastRuneInString(a.text)
	first, _ := utf8.DecodeRuneInString(b.text)
	return !unicode.IsSpace(last) && !unicode.IsSpace(first)
}

// joined makes one span of the pieces of code that touch each other.
func joined(spans []span) []span {
	var out []span
	for i := 0; i < len(spans); {
		s := spans[i]
		text := []string{s.text}
		for i++; i < len(spans) && touching(spans[i-1], spans[i]); i++ {
			text = append(text, spans[i].text)
			s.style &= spans[i].style
		}
		s.text = strings.Join(text, "")
		out = append(out, s)
	}
	return out
}

// split separates the space at the edges of the spans from them, and takes the emphasis from those that cannot have it.
func split(spans []span) []span {
	var parts []span
	for _, s := range joined(spans) {
		if s.mention != nil {
			parts = append(parts, s)
			continue
		}
		text := strings.TrimLeftFunc(s.text, unicode.IsSpace)
		if lead := s.text[:len(s.text)-len(text)]; lead != "" {
			parts = append(parts, span{text: lead})
		}
		core := strings.TrimRightFunc(text, unicode.IsSpace)
		if core != "" {
			s.text = core
			parts = append(parts, s)
		}
		if tail := text[len(core):]; tail != "" {
			parts = append(parts, span{text: tail})
		}
	}
	for i := range parts {
		if parts[i].style&^code == 0 {
			continue
		}
		before, after := outside(parts, i, -1), outside(parts, i, 1)
		first, last := edges(parts[i])
		if (touches(before) && !word(first)) || (touches(after) && !word(last)) {
			parts[i].style &= code
			continue
		}
		if (touches(before) || touches(after)) && parts[i].style&strike != 0 && parts[i].style&(bold|italic) != 0 {
			parts[i].style &^= strike
		}
	}
	// Where two spans touch, the marks of both are one row, which Markdown reads as it likes. The second one keeps what
	// can be told apart: what goes on of the first, and what is added to all of it.
	for i := 1; i < len(parts); i++ {
		before, own := parts[i-1].style&^code, parts[i].style&^code
		if before == 0 || before&own == before {
			continue
		}
		var goesOn style
		for _, s := range emphasis {
			if before&s == 0 {
				continue
			}
			if own&s == 0 {
				break
			}
			goesOn |= s
		}
		parts[i].style = goesOn | parts[i].style&code
	}
	// Space between two spans of one emphasis belongs to it, so that it does not end and begin again.
	for i := 1; i+1 < len(parts); i++ {
		if parts[i].mention == nil && parts[i].style == 0 && parts[i].link == "" && strings.TrimSpace(parts[i].text) == "" && parts[i-1].style&^code == parts[i+1].style&^code {
			parts[i].style = parts[i-1].style &^ code
		}
	}
	return parts
}

// outside returns the character next to a part, a space at the end of the line.
func outside(parts []span, i, step int) rune {
	if i += step; i < 0 || i >= len(parts) {
		return ' '
	}
	first, last := edges(parts[i])
	if step < 0 {
		return last
	}
	return first
}

// edges returns the first and the last character a part is written with.
func edges(s span) (first, last rune) {
	switch {
	case s.mention != nil:
		return '<', '>'
	case s.style&code != 0:
		return '`', '`'
	case s.link != "":
		return '[', ')'
	}
	first, _ = utf8.DecodeRuneInString(s.text)
	last, _ = utf8.DecodeLastRuneInString(s.text)
	return first, last
}

// word reports whether r is part of a word. What is no letter for some and one for others, such as an emoji, is none
// here and still counts where it touches a mark from outside.
func word(r rune) bool {
	return letter(r) || unicode.IsMark(r)
}

func touches(r rune) bool {
	return !unicode.IsSpace(r) && !unicode.IsPunct(r) && !strings.ContainsRune(punctuation, r)
}

// part writes the part at i. start says that nothing of the line stands before it.
func (w *writer) part(parts []span, i int, marks marks, start bool) {
	s := parts[i]
	switch {
	case s.mention != nil:
		w.mention(s.mention, false)
	case s.link != "" && standsAlone(s, outside(parts, i, -1), outside(parts, i, 1)):
		w.out.WriteString(s.link)
	case s.link != "" && s.style&code != 0:
		// Code goes before brackets.
		w.out.WriteString("[" + w.escaped(s, marks, start) + "](" + s.link + ")")
	case s.link != "":
		w.out.WriteString("[" + inLabel.Replace(w.escaped(s, marks, start)) + "](" + s.link + ")")
	default:
		w.out.WriteString(w.escaped(s, marks, start))
	}
}

func (w *writer) escaped(s span, marks marks, start bool) string {
	if s.style&code != 0 {
		mark := strings.Repeat("`", longestRun([]span{s})+1)
		if strings.HasPrefix(s.text, "`") || strings.HasSuffix(s.text, "`") {
			return mark + " " + s.text + " " + mark
		}
		return mark + s.text + mark
	}
	text := escape(s.text, marks)
	if start {
		return escapeStart(text)
	}
	if strings.HasPrefix(text, "(") && strings.HasSuffix(w.out.String(), "]") {
		// A link would begin there.
		return `\` + text
	}
	return text
}

// inLabel keeps the brackets of a name of a link from ending it.
var inLabel = strings.NewReplacer("[", `\[`, "]", `\]`)

var plainAddress = regexp.MustCompile(`^https?://[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?:[/?#][^\s<>]*)?$`)

// standsAlone reports whether a link can be written as its address: it is its own name, and what stands around it is
// not taken for a part of it.
func standsAlone(s span, before, after rune) bool {
	return s.style&code == 0 && s.text == s.link && plainAddress.MatchString(s.link) &&
		!strings.ContainsRune("?!.,:*_~)", rune(s.link[len(s.link)-1])) &&
		(unicode.IsSpace(before) || before == '(') && unicode.IsSpace(after)
}

const punctuation = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~"

// maxEntity is the length of the longest text that entity finds. More than that need not be searched for each &.
const maxEntity = 34

var entity = regexp.MustCompile(`^&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});`)

// escape returns text so that Markdown reads it as text. A token of ours that somebody typed is broken in the same way
// (chat.Tokens): it would name a member of the Space.
func escape(text string, marks marks) string {
	if !strings.ContainsAny(text, "\\`*_~$]<&") {
		return text
	}
	var out strings.Builder
	var before rune
	for at, r := range text {
		rest := text[at+utf8.RuneLen(r):]
		after, _ := utf8.DecodeRuneInString(rest)
		if rest == "" {
			after = ' '
		}
		if at == 0 {
			before = ' '
		}
		escaped := false
		switch r {
		case '\\':
			escaped = rest == "" || strings.ContainsRune(punctuation, after)
		case '`':
			escaped = marks.backtick
		case '*':
			escaped = marks.asterisk && (at == 0 || rest == "" || !unicode.IsSpace(before) || !unicode.IsSpace(after))
		case '~':
			escaped = marks.tilde
		case '$':
			escaped = marks.dollar && (at == 0 || rest == "" || before == '$' || after == '$')
		case '_':
			// Between two letters it is a part of the word.
			escaped = marks.underscore && (at == 0 || rest == "" || !word(before) || !word(after))
		case ']':
			if after == '(' {
				out.WriteString(`]\`)
				before = r
				continue
			}
		case '<':
			if after == '@' || after == '#' || after == ':' {
				out.WriteString(`<\`)
				before = r
				continue
			}
			escaped = unicode.IsLetter(after)
		case '&':
			escaped = entity.MatchString(text[at:min(len(text), at+maxEntity)])
		}
		if escaped {
			out.WriteByte('\\')
		}
		out.WriteRune(r)
		before = r
	}
	return out.String()
}

var (
	startMark   = regexp.MustCompile(`^(\s*)([-+*](?:\s|$)|#{1,6}(?:\s|$)|>)`)
	startNumber = regexp.MustCompile(`^(\s*[0-9]{1,9})([.)](?:\s|$))`)
	delimiters  = regexp.MustCompile(`^\s*(?:\|\s*)?:?-+:?\s*(?:\|\s*:?-+:?\s*)*(?:\|\s*)?$`)
)

// delimiterRow reports whether a line, in the parts it is written in, would make a table of the one above it.
func delimiterRow(line []span) bool {
	var text strings.Builder
	for _, s := range line {
		if s.mention != nil || s.link != "" || s.style&code != 0 {
			return false
		}
		text.WriteString(s.text)
	}
	row := text.String()
	return strings.ContainsAny(row, "|:") && delimiters.MatchString(row)
}

// escapeStart keeps the beginning of a line from beginning a heading, a quote or a list.
func escapeStart(text string) string {
	text = startMark.ReplaceAllString(text, `$1\$2`)
	return startNumber.ReplaceAllString(text, `$1\$2`)
}
