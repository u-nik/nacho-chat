package linkpreview

import (
	"html"
	"regexp"
	"strings"
)

// Gap stands in what Text returns for what it left out: what is on its two sides does not belong together. PostgreSQL
// stores no text with this character, so no message has one of its own.
const Gap = "\x00"

var (
	// mailLink is an e-mail address in angle brackets, mailAddress one without: the client makes both a link.
	mailLink    = regexp.MustCompile(`<[^\s<>@]+@[^\s<>@]+>`)
	mailAddress = regexp.MustCompile(`[\p{L}\p{N}._%+-]+@[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)+`)
	// wholeTarget is the target of a link with everything that belongs to it: a title nobody sees until they point at
	// the link, and the parenthesis at its end.
	wholeTarget = regexp.MustCompile(`\]\(\s*(?:<[^<>\n]*>|[^\s()<>]*(?:\([^\s()<>]*\)[^\s()<>]*)*)` +
		`(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\)`)
	// escaped is a bracket that is only text, and a backslash that is, so that a bracket after it stays one.
	escaped = regexp.MustCompile(`\\[\\\[\]]`)
	// reference is a character reference: a rich-text composer writes some characters that way.
	reference = regexp.MustCompile(`&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});`)
)

// Text returns what a message says to its readers, paragraph by paragraph: without the targets of links with markup, and
// with Gap in place of code and of every address that stands in the text. Like Links, it reads no more Markdown than
// that takes; other markup stays as it was typed.
func Text(text string, formulas bool) []string {
	blocks := prose(text, formulas)
	for i, block := range blocks {
		block = blankInlineCode(block, formulas, Gap[0])
		block = autolink.ReplaceAllString(block, Gap)
		block = mailLink.ReplaceAllString(block, Gap)
		block = withoutTargets(block)
		block = withoutLiterals(block)
		block = mailAddress.ReplaceAllString(block, Gap)
		blocks[i] = reference.ReplaceAllStringFunc(block, referred)
	}
	return blocks
}

// referred is the character a reference stands for. HTML reads some without their semicolon, which Markdown does not:
// "&nothing;" is no "¬" with letters behind it.
func referred(reference string) string {
	if character := html.UnescapeString(reference); reference == "&semi;" || !strings.HasSuffix(character, ";") {
		return character
	}
	return reference
}

// withoutTargets takes the targets out of links with markup and leaves their text, which reads on after the link: the
// bracket that closes it stays and a space, for a word and an address end there.
func withoutTargets(paragraph string) string {
	var kept strings.Builder
	end := 0
	// The same length, with a space for every character of an escape.
	brackets := escaped.ReplaceAllString(paragraph, "  ")
	for _, match := range wholeTarget.FindAllStringIndex(paragraph, -1) {
		// Without an opening bracket, or with an escaped one, it is no link, and what stands there is text.
		if !strings.Contains(brackets[end:match[0]], "[") || brackets[match[0]] != ']' {
			continue
		}
		kept.WriteString(paragraph[end:match[0]] + "] ")
		end = match[1]
	}
	kept.WriteString(paragraph[end:])
	return kept.String()
}

// withoutLiterals takes out the links that stand there without markup, as far as the client makes them a link.
func withoutLiterals(paragraph string) string {
	var kept strings.Builder
	end := 0
	for _, match := range literal.FindAllStringIndex(paragraph, -1) {
		if !startsLink(paragraph[:match[0]], paragraph[match[0]]) {
			continue
		}
		kept.WriteString(paragraph[end:match[0]])
		kept.WriteString(Gap)
		end = match[0] + len(trimLiteral(paragraph[match[0]:match[1]]))
	}
	kept.WriteString(paragraph[end:])
	return kept.String()
}
