package slack

import (
	"cmp"
	"net/url"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// The markup of Slack: *bold*, _italic_, ~struck~, `code`, blocks of code and quotes, and in angle brackets whom or
// what the text names: <@U1>, <#C1|general>, <!here>, <https://example.com|a link>. The characters &, < and > of the
// text itself arrive as entities.

var entities = strings.NewReplacer("&lt;", "<", "&gt;", ">", "&amp;", "&")

const fenceMark = "```"

// mrkdwn reads text in the markup of Slack.
func mrkdwn(text string) []block {
	var blocks []block
	for {
		before, rest, found := strings.Cut(text, fenceMark)
		inside, after, closed := strings.Cut(rest, fenceMark)
		if !found || !closed {
			return append(blocks, prose(text)...)
		}
		blocks = append(blocks, prose(before)...)
		blocks = append(blocks, block{kind: codeBlock, spans: verbatim(inside)})
		text = after
	}
}

// prose reads text without blocks of code: quotes, bullets and what is between them.
func prose(text string) []block {
	var blocks []block
	add := func(kind blockKind, line string) {
		if last := len(blocks) - 1; last >= 0 && blocks[last].kind == kind && kind != item {
			blocks[last].spans = append(blocks[last].spans, span{text: "\n"})
			blocks[last].spans = append(blocks[last].spans, inline(line, 0)...)
			return
		}
		blocks = append(blocks, block{kind: kind, spans: inline(line, 0)})
	}
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	for i, line := range lines {
		if rest, quoted := strings.CutPrefix(line, "&gt;&gt;&gt;"); quoted {
			// Three of them quote everything up to the end.
			for _, line := range append([]string{rest}, lines[i+1:]...) {
				add(quote, strings.TrimPrefix(line, " "))
			}
			break
		}
		if rest, quoted := strings.CutPrefix(line, "&gt;"); quoted {
			add(quote, strings.TrimPrefix(rest, " "))
			continue
		}
		if rest, bullet := strings.CutPrefix(strings.TrimLeft(line, " \t"), "• "); bullet {
			add(item, rest)
			continue
		}
		add(paragraph, line)
	}
	return blocks
}

// verbatim reads text that is code: only what stands in angle brackets has a meaning.
func verbatim(text string) []span {
	return inline(text, code)
}

// marksOfStyle are the characters that open and close a style.
var marksOfStyle = map[byte]style{'*': bold, '_': italic, '~': strike}

// inline reads one line, or what is inside emphasis or code. A style inside itself means nothing.
func inline(text string, in style) []span {
	var spans []span
	var plain strings.Builder
	flush := func() {
		if plain.Len() > 0 {
			spans = append(spans, emojiIn(entities.Replace(plain.String()), in)...)
			plain.Reset()
		}
	}
	// unclosed are the marks that have no other end in the rest of the text: nobody looks for one again.
	unclosed := map[byte]bool{}
	for i := 0; i < len(text); {
		c := text[i]
		if c == '<' {
			// What is in the brackets has no bracket itself.
			if end := strings.IndexAny(text[i+1:], "<>"); end > 0 && text[i+1+end] == '>' {
				if named, ok := bracketed(text[i+1:i+1+end], in); ok {
					flush()
					spans = append(spans, named)
					i += end + 2
					continue
				}
			}
		}
		if in&code == 0 && !unclosed[c] {
			switch s, is := marksOfStyle[c]; {
			case c == '`':
				end := strings.IndexByte(text[i+1:], '`')
				if end > 0 {
					flush()
					spans = append(spans, inline(text[i+1:i+1+end], in|code)...)
					i += end + 2
					continue
				}
				unclosed[c] = end < 0
			case is && in&s == 0 && opens(text, i):
				if end := closing(text, i); end > 0 {
					flush()
					spans = append(spans, inline(text[i+1:end], in|s)...)
					i = end + 1
					continue
				}
				unclosed[c] = true
			}
		}
		plain.WriteByte(c)
		i++
	}
	flush()
	return spans
}

// opens reports whether the mark at i can begin a style: behind no letter and in front of no space.
func opens(text string, i int) bool {
	before, _ := utf8.DecodeLastRuneInString(text[:i])
	after, _ := utf8.DecodeRuneInString(text[i+1:])
	return (i == 0 || !letter(before)) && i+1 < len(text) && !unicode.IsSpace(after) && text[i+1] != text[i]
}

// closing returns where the style that begins at i ends, 0 if nowhere: at the next mark behind no space and in front of
// no letter, outside of code and brackets.
func closing(text string, i int) int {
	for j := i + 1; j < len(text); j++ {
		switch text[j] {
		case '<':
			if end := strings.IndexAny(text[j+1:], "<>"); end > 0 && text[j+1+end] == '>' {
				j += end + 1
			}
		case '`':
			end := strings.IndexByte(text[j+1:], '`')
			if end < 0 {
				// The rest has no other either.
				return lastMark(text, i, j)
			}
			j += end + 1
		case text[i]:
			if closes(text, i, j) {
				return j
			}
		}
	}
	return 0
}

// lastMark is closing for a rest with a single backtick, which means nothing.
func lastMark(text string, i, from int) int {
	for j := from + 1; j < len(text); j++ {
		if text[j] == text[i] && closes(text, i, j) {
			return j
		}
	}
	return 0
}

func closes(text string, i, j int) bool {
	before, _ := utf8.DecodeLastRuneInString(text[:j])
	after, _ := utf8.DecodeRuneInString(text[j+1:])
	return j > i+1 && !unicode.IsSpace(before) && (j+1 == len(text) || !letter(after))
}

func letter(r rune) bool {
	return unicode.IsLetter(r) || unicode.IsNumber(r)
}

// bracketed reads what stands in angle brackets.
func bracketed(inside string, in style) (span, bool) {
	target, label, labelled := strings.Cut(inside, "|")
	if target == "" {
		return span{}, false
	}
	label = entities.Replace(label)
	switch target[0] {
	case '@', '#':
		kind := MentionPerson
		if target[0] == '#' {
			kind = MentionChannel
		}
		if !validID(target[1:]) {
			return span{}, false
		}
		return span{style: in, mention: &Mention{Kind: kind, ID: target[1:], Name: shownName(strings.TrimLeft(label, "@#"))}}, true
	case '!':
		return special(target[1:], label, in), true
	}
	address, ok := linkTo(entities.Replace(target))
	if !ok {
		return span{}, false
	}
	if !labelled || strings.TrimSpace(label) == "" {
		label = strings.TrimPrefix(entities.Replace(target), "mailto:")
	}
	if in&code != 0 {
		return span{text: label, style: in}, true
	}
	return span{text: label, style: in, link: address}, true
}

// special reads what begins with an exclamation mark: everybody, a group, a date.
func special(target, label string, in style) span {
	name, _, _ := strings.Cut(target, "^")
	switch {
	case name == "channel" || name == "everyone":
		return span{style: in, mention: &Mention{Kind: MentionEveryone}}
	case name == "here":
		return span{style: in, mention: &Mention{Kind: MentionPresent}}
	case strings.TrimSpace(label) != "":
		return span{text: label, style: in}
	case name == "subteam":
		return span{text: "@" + strings.TrimPrefix(target, "subteam^"), style: in}
	}
	return span{text: name, style: in}
}

// linkTo returns an address as it stands in a link, if it is one a message may have.
func linkTo(address string) (string, bool) {
	address = strings.TrimSpace(clean(address))
	parsed, err := url.Parse(address)
	if err != nil {
		return "", false
	}
	switch strings.ToLower(parsed.Scheme) {
	case "http", "https":
		if parsed.Host == "" {
			return "", false
		}
	case "mailto":
		if parsed.Opaque == "" {
			return "", false
		}
	default:
		return "", false
	}
	return inAddress.Replace(address), true
}

// inAddress writes what would end the address of a link.
var inAddress = strings.NewReplacer(" ", "%20", "\t", "%09", "\n", "%0A", "(", "%28", ")", "%29", "<", "%3C", ">", "%3E", `\`, "%5C")

var emojiName = regexp.MustCompile(`:[a-z0-9_+'-]+:(?::skin-tone-[2-6]:)?`)

// emojiIn puts the emoji of text in the place of their names. An emoji of the workspace stays :name:.
func emojiIn(text string, in style) []span {
	if in&code == 0 {
		text = emojiName.ReplaceAllStringFunc(text, func(name string) string {
			if emoji, ok := emojiNamed(strings.TrimSuffix(strings.TrimPrefix(name, ":"), ":")); ok {
				return emoji
			}
			return name
		})
	}
	return []span{{text: text, style: in}}
}

// plainText returns text in the markup of Slack as one without any, for a topic or a purpose. Whom it names by an ID
// alone is lost.
func plainText(text string) string {
	var out strings.Builder
	for _, s := range inline(text, 0) {
		switch {
		case s.mention != nil && s.mention.Kind == MentionChannel:
			out.WriteString("#" + cmp.Or(s.mention.Name, s.mention.ID))
		case s.mention != nil && s.mention.Kind == MentionEveryone:
			out.WriteString("@channel")
		case s.mention != nil && s.mention.Kind == MentionPresent:
			out.WriteString("@here")
		case s.mention != nil:
			out.WriteString("@" + cmp.Or(s.mention.Name, s.mention.ID))
		case s.link != "" && s.text != strings.TrimPrefix(s.link, "mailto:"):
			out.WriteString(s.text + " (" + s.link + ")")
		default:
			out.WriteString(s.text)
		}
	}
	return strings.TrimSpace(clean(out.String()))
}
