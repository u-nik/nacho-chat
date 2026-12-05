// Package validate checks what arrives at the HTTP boundary for format, length and range, and collects
// what is wrong field by field (AGENTS.md, Reifegrad).
package validate

import (
	"net/mail"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
)

// Fields collects the errors of one request body.
type Fields struct {
	errors []apierror.FieldError
}

func (f *Fields) Add(field, code string) {
	f.errors = append(f.errors, apierror.FieldError{Field: field, Code: code})
}

// Err returns nil when nothing was added, the error for the response otherwise.
func (f *Fields) Err() error {
	if len(f.errors) == 0 {
		return nil
	}
	return apierror.InvalidFields(f.errors)
}

// Line checks a single line of text meant for display, such as a name, and returns it without surrounding
// space. Line breaks and other control characters have no place in it. Lengths count characters, not bytes.
func (f *Fields) Line(field, value string, minLen, maxLen int) string {
	value = strings.TrimSpace(value)
	length := utf8.RuneCountInString(value)
	switch {
	case !utf8.ValidString(value) || strings.ContainsFunc(value, unicode.IsControl):
		f.Add(field, apierror.FieldInvalid)
	case length == 0 && minLen > 0:
		f.Add(field, apierror.FieldRequired)
	case length < minLen:
		f.Add(field, apierror.FieldTooShort)
	case length > maxLen:
		f.Add(field, apierror.FieldTooLong)
	}
	return value
}

const maxEmailLength = 255

// Email checks an address as somebody types it into a form and returns it trimmed: one address, nothing
// around it, with a domain that has at least one dot.
func (f *Fields) Email(field, value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		f.Add(field, apierror.FieldRequired)
		return value
	}
	if len(value) > maxEmailLength {
		f.Add(field, apierror.FieldTooLong)
		return value
	}
	parsed, err := mail.ParseAddress(value)
	at := strings.LastIndexByte(value, '@')
	// ParseAddress also accepts "Name <a@b>"; only the bare address is one.
	if err != nil || parsed.Address != value || at < 1 || !validDomain(value[at+1:]) || strings.ContainsFunc(value, invisible) {
		f.Add(field, apierror.FieldInvalid)
	}
	return value
}

// invisible matches what cannot be seen in an address: two addresses that look the same must be the same.
func invisible(r rune) bool {
	return unicode.IsControl(r) || unicode.IsSpace(r) || unicode.Is(unicode.Cf, r)
}

func validDomain(domain string) bool {
	labels := strings.Split(domain, ".")
	if len(labels) < 2 {
		return false
	}
	for _, label := range labels {
		if label == "" || strings.HasPrefix(label, "-") || strings.HasSuffix(label, "-") {
			return false
		}
		for _, r := range label {
			if r != '-' && !unicode.IsLetter(r) && !unicode.IsDigit(r) {
				return false
			}
		}
	}
	return true
}

const maxEmojiRunes = 16

// Emoji checks an icon: empty or one emoji. Go has no table of emoji, so the check goes by what an emoji
// is made of: symbols, the joiner between them, variation selectors and the tag characters of flags.
// Letters, digits, spaces and punctuation are out, which is what keeps text from standing in for an icon.
func (f *Fields) Emoji(field, value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return value
	}
	if !utf8.ValidString(value) || utf8.RuneCountInString(value) > maxEmojiRunes {
		f.Add(field, apierror.FieldInvalid)
		return value
	}
	symbols := 0
	for _, r := range value {
		switch {
		case unicode.Is(unicode.So, r) || unicode.Is(unicode.Sk, r):
			symbols++
		case r == '‍' || r == '️' || (r >= 0xe0020 && r <= 0xe007f):
		default:
			f.Add(field, apierror.FieldInvalid)
			return value
		}
	}
	if symbols == 0 {
		f.Add(field, apierror.FieldInvalid)
	}
	return value
}
