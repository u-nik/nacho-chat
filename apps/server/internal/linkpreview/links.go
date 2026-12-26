// Package linkpreview reads what a link preview needs: the links of a message (outside of code) and what
// a page says about itself (docs/specification.md 3.20). It calls nothing itself; internal/outbound does
// that. The same reading tells what a message says besides its code and its addresses (Text), for the keywords of
// members (docs/specification.md 3.14): a change to it changes whom they notify.
package linkpreview

import (
	"net/url"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/u-nik/nacho-chat/apps/server/internal/outbound"
)

// MaxURLLength is how long a link may be to get a preview, in bytes.
const MaxURLLength = 2000

// Links returns the first max different links of a text that may get a preview, in the order they stand:
// http and https, without credentials, and not to a host for which own is true.
// Nothing in code counts: neither a code block (fenced or indented) nor inline code. The server does not
// otherwise interpret Markdown (docs/specification.md 3.7); this reads only as much of it as the
// difference between a link and code needs, close to what the client renders as a link.
func Links(text string, own func(host string) bool, max int) []string {
	var found []string
	for _, block := range prose(text) {
		for _, candidate := range linksIn(block) {
			address, ok := previewable(candidate, own)
			if !ok || contains(found, address) {
				continue
			}
			found = append(found, address)
			if len(found) == max {
				return found
			}
		}
	}
	return found
}

func contains(list []string, value string) bool {
	for _, entry := range list {
		if entry == value {
			return true
		}
	}
	return false
}

// previewable returns the address a link stands for, if it may get a preview.
func previewable(raw string, own func(host string) bool) (string, bool) {
	if strings.HasPrefix(strings.ToLower(raw), "www.") {
		raw = "http://" + raw
	}
	if len(raw) > MaxURLLength {
		return "", false
	}
	address, err := url.Parse(raw)
	if err != nil || (address.Scheme != "http" && address.Scheme != "https") || address.User != nil || address.Opaque != "" {
		return "", false
	}
	// The host as net/http connects to it: a name in full-width letters is the same host as in ASCII.
	host, ok := outbound.ASCIIHost(address.Hostname())
	host = strings.TrimSuffix(strings.ToLower(host), ".")
	if !ok || host == "" || (own != nil && own(host)) {
		return "", false
	}
	// The same page in other case is the same link: fetched once, and taken over for the day. Only in ASCII:
	// lower case outside it is IDNA's to say.
	if ascii, _ := outbound.ASCIIHost(address.Host); ascii == address.Host {
		address.Host = strings.ToLower(address.Host)
	}
	// Ports and the rest are the guard's to judge when the page is fetched (internal/outbound): such a link
	// is a link all the same, and it shows nothing. What is stored is the link as an address, with what it
	// escapes: it is that which must fit.
	stored := address.String()
	if len(stored) > MaxURLLength {
		return "", false
	}
	return stored, true
}

var (
	fence       = regexp.MustCompile("^ {0,3}(`{3,}|~{3,})")
	quoteMarker = regexp.MustCompile(`^ {0,3}> ?`)
	listMarker  = regexp.MustCompile(`^ {0,3}(?:[-+*]|(\d{1,9})[.)])(?: |$)`)
)

// quote is a container of prose: a quote. Any other is an item of a list, by the columns its content is indented.
const quote = 0

// prose returns the paragraphs of a text that are not code blocks, each as the lines it is made of, without the markers
// of the quotes and lists they stand in. Inline code is still in them. Headings and lines across the text are none: the
// client does not render them (docs/specification.md 3.7).
func prose(text string) []string {
	var blocks, paragraph []string
	flush := func() {
		if len(paragraph) > 0 {
			blocks = append(blocks, strings.Join(paragraph, "\n"))
			paragraph = nil
		}
	}
	var around []int // the containers the line before stands in, the outermost first
	var code string  // the fence of the code block the line is in, empty outside of one
	for _, raw := range strings.Split(text, "\n") {
		line, within := inside(withoutTabs(raw), around)
		if code != "" && within == len(around) {
			marker := fence.FindStringSubmatch(line)
			if marker != nil && marker[1][0] == code[0] && len(marker[1]) >= len(code) && blank(line[len(marker[0]):]) {
				code = ""
			}
			continue
		}
		// A block of code ends with the quote or the item it is in, closed or not.
		code = ""
		if within < len(around) {
			if len(paragraph) > 0 && continues(line) {
				// The paragraph goes on without the markers it began with.
				paragraph = append(paragraph, line)
				continue
			}
			flush()
			around = around[:within]
		}
		for {
			if marker := quoteMarker.FindString(line); marker != "" {
				flush()
				around, line = append(around, quote), line[len(marker):]
				continue
			}
			marker := listMarker.FindStringSubmatch(line)
			if marker == nil || (len(paragraph) > 0 && !interrupts(marker, line)) {
				break
			}
			flush()
			// The content begins after up to four spaces; behind more of them, it is an indented code block.
			columns := len(strings.TrimSuffix(marker[0], " ")) + 1
			line = line[len(marker[0]):]
			if more := indentation(line); more < 4 && !blank(line) {
				columns, line = columns+more, line[more:]
			}
			around = append(around, columns)
		}
		switch opening := opensCode(line); {
		case blank(line):
			flush()
		case opening != "":
			flush()
			code = opening
		case len(paragraph) == 0 && indentation(line) >= 4:
			// Indented by four columns, and not the continuation of a paragraph: an indented code block.
		default:
			paragraph = append(paragraph, line)
		}
	}
	flush()
	return blocks
}

// withoutTabs is a line with its tabs as the spaces up to the next column that is a multiple of four.
func withoutTabs(line string) string {
	if !strings.Contains(line, "\t") {
		return line
	}
	var spaced strings.Builder
	column := 0
	for _, r := range line {
		if r != '\t' {
			spaced.WriteRune(r)
			column++
			continue
		}
		width := 4 - column%4
		spaced.WriteString(strings.Repeat(" ", width))
		column += width
	}
	return spaced.String()
}

func indentation(line string) int {
	return len(line) - len(strings.TrimLeft(line, " "))
}

// blank reports whether a line without tabs has nothing in it. Any other white space than spaces is text.
func blank(line string) bool {
	return strings.Trim(line, " ") == ""
}

// opensCode returns the fence with which a line opens a block of code, empty if it opens none. A fence of backticks has
// none in what follows it: that is inline code.
func opensCode(line string) string {
	marker := fence.FindStringSubmatch(line)
	if marker == nil || (marker[1][0] == '`' && strings.Contains(line[len(marker[0]):], "`")) {
		return ""
	}
	return marker[1]
}

// inside takes the markers and the indentation of the containers off a line, as far as it still stands in them, and
// says in how many of them it does.
func inside(line string, around []int) (string, int) {
	for i, columns := range around {
		if columns == quote {
			marker := quoteMarker.FindString(line)
			if marker == "" {
				return line, i
			}
			line = line[len(marker):]
			continue
		}
		// A blank line ends no item of a list.
		if indentation(line) < columns && !blank(line) {
			return line, i
		}
		line = line[min(columns, len(line)):]
	}
	return line, len(around)
}

// continues reports whether a line that has left the containers of a paragraph still belongs to it: unless it begins
// something of its own.
func continues(line string) bool {
	return !blank(line) && opensCode(line) == "" && !quoteMarker.MatchString(line) && !listMarker.MatchString(line)
}

// interrupts reports whether the item of a list that a line opens may follow a paragraph without a blank line: a line
// of text may begin with a number and a period.
func interrupts(marker []string, line string) bool {
	return (marker[1] == "" || marker[1] == "1") && !blank(line[len(marker[0]):])
}

var (
	// autolink is a link in angle brackets.
	autolink = regexp.MustCompile(`<((?i:https?)://[^\s<>]*)>`)
	// inlineLink is the target of [text](target), with or without angle brackets.
	inlineLink = regexp.MustCompile(`\]\(\s*(?:<([^<>\n]*)>|([^\s()<>]*(?:\([^\s()<>]*\)[^\s()<>]*)*))`)
	// literal is a link without markup as GitHub's Markdown recognizes it: a scheme or www. and a domain.
	literal = regexp.MustCompile(`(?i:https?://|www\.)[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*[^\s<]*`)
)

// linksIn returns the links of a paragraph in the order they stand, without those in inline code. A link
// with markup covers what it stands on: no link is found inside another.
func linksIn(paragraph string) []string {
	text := []byte(blankInlineCode(paragraph, ' '))
	type link struct {
		at      int
		address string
	}
	var links []link
	cover := func(start, end int) {
		for i := start; i < end; i++ {
			text[i] = ' '
		}
	}
	for _, match := range autolink.FindAllSubmatchIndex(text, -1) {
		links = append(links, link{match[0], string(text[match[2]:match[3]])})
	}
	for _, match := range autolink.FindAllIndex(text, -1) {
		cover(match[0], match[1])
	}
	for _, match := range inlineLink.FindAllSubmatchIndex(text, -1) {
		start, end := match[2], match[3]
		if start < 0 {
			start, end = match[4], match[5]
		}
		// The text of the link may be a link itself; it leads to the target all the same.
		opening := strings.LastIndexByte(string(text[:match[0]]), '[')
		if opening < 0 {
			continue
		}
		links = append(links, link{opening, string(text[start:end])})
		cover(opening, match[1])
	}
	rest := string(text)
	for _, match := range literal.FindAllStringIndex(rest, -1) {
		if !startsLink(rest[:match[0]], rest[match[0]]) {
			continue
		}
		links = append(links, link{match[0], trimLiteral(rest[match[0]:match[1]])})
	}
	// In the order they stand.
	for i := 1; i < len(links); i++ {
		for j := i; j > 0 && links[j].at < links[j-1].at; j-- {
			links[j], links[j-1] = links[j-1], links[j]
		}
	}
	addresses := make([]string, 0, len(links))
	for _, entry := range links {
		addresses = append(addresses, entry.address)
	}
	return addresses
}

// startsLink reports whether a link without markup may follow the text before it, as in GitHub's Markdown: one with a
// scheme after anything but a letter, one with www. only after white space, punctuation and signs.
func startsLink(before string, first byte) bool {
	if before == "" || strings.HasSuffix(before, Gap) {
		return true
	}
	last, _ := utf8.DecodeLastRuneInString(before)
	if first == 'w' || first == 'W' {
		return unicode.IsSpace(last) || unicode.IsPunct(last) || unicode.IsSymbol(last)
	}
	return (last < 'a' || last > 'z') && (last < 'A' || last > 'Z')
}

var entityAtEnd = regexp.MustCompile(`&[a-zA-Z0-9]+;$`)

// trimLiteral drops from the end of a link without markup what GitHub's Markdown leaves out of it:
// punctuation, a closing parenthesis without its opening one and a character reference.
func trimLiteral(address string) string {
	for {
		trimmed := strings.TrimRight(address, "?!.,:*_~'\"")
		if entity := entityAtEnd.FindString(trimmed); entity != "" {
			trimmed = strings.TrimSuffix(trimmed, entity)
		}
		if strings.HasSuffix(trimmed, ")") && strings.Count(trimmed, ")") > strings.Count(trimmed, "(") {
			trimmed = strings.TrimSuffix(trimmed, ")")
		}
		if trimmed == address {
			return address
		}
		address = trimmed
	}
}

// blankInlineCode returns a paragraph with its inline code replaced by the byte with, of the same length: a
// run of backticks opens code up to the next run of exactly as many.
func blankInlineCode(paragraph string, with byte) string {
	text := []byte(paragraph)
	for i := 0; i < len(text); {
		if text[i] != '`' || (i > 0 && text[i-1] == '\\') {
			i++
			continue
		}
		run := 1
		for i+run < len(text) && text[i+run] == '`' {
			run++
		}
		end := closingRun(text, i+run, run)
		if end < 0 {
			i += run
			continue
		}
		for j := i; j < end; j++ {
			if text[j] != '\n' {
				text[j] = with
			}
		}
		i = end
	}
	return string(text)
}

// closingRun returns where the run of exactly n backticks that closes inline code ends, -1 if none does.
func closingRun(text []byte, from, n int) int {
	for i := from; i < len(text); {
		if text[i] != '`' {
			i++
			continue
		}
		run := 1
		for i+run < len(text) && text[i+run] == '`' {
			run++
		}
		if run == n {
			return i + run
		}
		i += run
	}
	return -1
}
