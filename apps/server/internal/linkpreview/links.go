// Package linkpreview reads what a link preview needs: the links of a message (outside of code) and what
// a page says about itself (docs/specification.md 3.20). It calls nothing itself; internal/outbound does
// that. The same reading says what a message says besides its code and its addresses (Text), for the keywords of
// members (docs/specification.md 3.14).
package linkpreview

import (
	"net/url"
	"regexp"
	"strings"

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
	listItem    = regexp.MustCompile(`^ {0,3}([-+*]|\d{1,9}[.)])( |\t|$)`)
)

// indentation counts the columns of leading white space, a tab to the next multiple of four.
func indentation(line string) int {
	columns := 0
	for _, r := range line {
		switch r {
		case ' ':
			columns++
		case '\t':
			columns += 4 - columns%4
		default:
			return columns
		}
	}
	return columns
}

// unquoted is a line without the markers of the quotes it stands in.
func unquoted(line string) string {
	for {
		marker := quoteMarker.FindString(line)
		if marker == "" {
			return line
		}
		line = line[len(marker):]
	}
}

// prose returns the paragraphs of a text that are not code blocks, each as the lines it is made of. Inline
// code is still in them.
func prose(text string) []string {
	var blocks []string
	var paragraph []string
	flush := func() {
		if len(paragraph) > 0 {
			blocks = append(blocks, strings.Join(paragraph, "\n"))
			paragraph = nil
		}
	}
	var open string // the fence of the code block the line is in, empty outside of one
	afterBlank := true
	lastWasList := false
	for _, raw := range strings.Split(text, "\n") {
		line := unquoted(raw)
		if open != "" {
			marker := fence.FindStringSubmatch(line)
			if marker != nil && marker[1][0] == open[0] && len(marker[1]) >= len(open) && strings.TrimSpace(line[len(marker[0]):]) == "" {
				open = ""
				afterBlank = true
			}
			continue
		}
		if marker := fence.FindStringSubmatch(line); marker != nil {
			// A fence of backticks has none in its info string.
			if marker[1][0] != '`' || !strings.Contains(line[len(marker[0]):], "`") {
				flush()
				open = marker[1]
				continue
			}
		}
		if strings.TrimSpace(line) == "" {
			flush()
			afterBlank = true
			continue
		}
		// Indented by four columns after a blank line, and not the continuation of a list item: an indented
		// code block.
		if indentation(line) >= 4 && afterBlank && !lastWasList {
			flush()
			continue
		}
		lastWasList = listItem.MatchString(line) || (lastWasList && !afterBlank) || (lastWasList && indentation(line) >= 2)
		afterBlank = false
		paragraph = append(paragraph, line)
	}
	flush()
	return blocks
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
	for _, match := range literal.FindAllIndex(text, -1) {
		if match[0] > 0 && !mayPrecede(text[match[0]-1], text[match[0]]) {
			continue
		}
		links = append(links, link{match[0], trimLiteral(string(text[match[0]:match[1]]))})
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

// mayPrecede reports whether a link without markup may follow the character before, as in GitHub's
// Markdown: one with a scheme after anything but a letter, one with www. only after white space and markup.
func mayPrecede(before, start byte) bool {
	if start == 'w' || start == 'W' {
		return strings.IndexByte(" \t\n*_~([]", before) >= 0
	}
	return (before < 'a' || before > 'z') && (before < 'A' || before > 'Z')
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
