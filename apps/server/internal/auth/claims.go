package auth

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// What a token says about a person comes from Keycloak, and behind it from Google or Microsoft. It is
// taken over only in a form the application would also accept from a form of its own.

const (
	maxNameLength       = 80
	maxIdentifierLength = 128
)

// claimedName returns the name of a token as the profile takes it: one line, at most as long as a name
// typed in may be. Anything else is dropped, and the application asks for the name itself.
func claimedName(name string) string {
	name = strings.TrimSpace(name)
	if !utf8.ValidString(name) || strings.ContainsFunc(name, unicode.IsControl) {
		return ""
	}
	if utf8.RuneCountInString(name) > maxNameLength {
		return string([]rune(name)[:maxNameLength])
	}
	return name
}

// claimedIdentifier returns a technical name from a token, such as the alias of an identity provider or
// the id of a session, if it looks like one; otherwise nothing.
func claimedIdentifier(value string) string {
	if value == "" || len(value) > maxIdentifierLength {
		return ""
	}
	for _, r := range value {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '-', r == '_', r == '.', r == ':':
		default:
			return ""
		}
	}
	return value
}
