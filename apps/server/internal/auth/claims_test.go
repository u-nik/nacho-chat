package auth

import (
	"strings"
	"testing"
)

func TestClaimedNameIsOneLineOfLimitedLength(t *testing.T) {
	for name, tc := range map[string]struct{ claim, want string }{
		"plain":            {"Ada Lovelace", "Ada Lovelace"},
		"space around":     {"  Ada  ", "Ada"},
		"other scripts":    {"山田 太郎", "山田 太郎"},
		"none":             {"", ""},
		"line break":       {"Ada\nLovelace", ""},
		"control":          {"Ada\x00", ""},
		"escape sequence":  {"Ada\x1b[31m", ""},
		"invalid encoding": {"Ada\xff", ""},
		"at the limit":     {strings.Repeat("ä", 80), strings.Repeat("ä", 80)},
		"over the limit":   {strings.Repeat("ä", 81) + "x", strings.Repeat("ä", 80)},
	} {
		if got := claimedName(tc.claim); got != tc.want {
			t.Errorf("%s: claimedName(%q) = %q, want %q", name, tc.claim, got, tc.want)
		}
	}
}

// The alias of an identity provider and the id of a session end up in the database and in look-ups; they
// are taken only if they look like what Keycloak hands out.
func TestClaimedIdentifierLooksLikeOne(t *testing.T) {
	for name, tc := range map[string]struct{ claim, want string }{
		"alias":           {"google", "google"},
		"session id":      {"0b6f7f0e-4c1c-4b47-9a2e-3d1b9f6c2a11", "0b6f7f0e-4c1c-4b47-9a2e-3d1b9f6c2a11"},
		"with separators": {"saml.corp_idp:1", "saml.corp_idp:1"},
		"none":            {"", ""},
		"space":           {"my idp", ""},
		"line break":      {"google\n", ""},
		"markup":          {"<google>", ""},
		"other letters":   {"gööglé", ""},
		"at the limit":    {strings.Repeat("a", 128), strings.Repeat("a", 128)},
		"over the limit":  {strings.Repeat("a", 129), ""},
	} {
		if got := claimedIdentifier(tc.claim); got != tc.want {
			t.Errorf("%s: claimedIdentifier(%q) = %q, want %q", name, tc.claim, got, tc.want)
		}
	}
}
