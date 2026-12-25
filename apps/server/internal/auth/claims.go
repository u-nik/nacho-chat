package auth

import (
	"strings"
	"unicode/utf8"

	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// What a token says about a person comes from an identity provider, such as Google or Microsoft. It is
// taken over only in a form the application would also accept from a form of its own.

const (
	maxIdentifierLength = 128
	// maxIdentityLength is the longest name of an identity a page shows, in characters.
	maxIdentityLength = 255
)

// claimedName returns the name of a token as the profile takes it: at most as long as a name typed in may
// be, and made of what such a name may contain (validate.Displayable). Anything else is dropped, and the
// application asks for the name itself. A name that is too long is dropped as well and not cut: a cut can
// fall between the parts of one character.
func claimedName(name string) string {
	name = strings.TrimSpace(name)
	if utf8.RuneCountInString(name) > validate.MaxNameLength || !validate.Displayable(name) {
		return ""
	}
	return name
}

// claimedIdentity returns what the page of a link calls the identity the link stands for (docs/specification.md 5.3):
// the provider's name for it, else the address it reported, else its subject. Whoever has the identity may have chosen
// the name, so what could rearrange the page or cannot be seen is left out, and a long one is cut.
func claimedIdentity(tokens Tokens) string {
	for _, value := range []string{tokens.Username, tokens.Email, tokens.Subject} {
		if runes := []rune(validate.Shown(value)); len(runes) > maxIdentityLength {
			return string(runes[:maxIdentityLength-1]) + "…"
		} else if len(runes) > 0 {
			return string(runes)
		}
	}
	return tokens.Subject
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
