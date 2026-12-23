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
		// What a name typed in may not contain does not come in through a provider either.
		"zero-width space":   {"Ada\u200bKing", ""},
		"direction override": {"Ada\u202egniK", ""},
		"line separator":     {"Ada\u2028King", ""},
		"nothing to see":     {"\u3164", ""},
		"blank symbols":      {"\u2800\u2800", ""},
		"emoji":              {"Ada 👩\u200d💻", "Ada 👩\u200d💻"},
		"at the limit":       {strings.Repeat("ä", 80), strings.Repeat("ä", 80)},
		// A name that is too long is not cut: the cut can fall between the parts of one character, and what
		// is left would be a name nobody chose.
		"over the limit":               {strings.Repeat("ä", 81), ""},
		"a second word over the limit": {strings.Repeat("ä", 79) + " Lovelace", ""},
		"emoji across the limit":       {strings.Repeat("ä", 78) + "👩\u200d💻", ""},
		"accent across the limit":      {strings.Repeat("ä", 79) + "e\u0301", ""},
		"flag across the limit":        {strings.Repeat("ä", 78) + "🏴\U000e0067\U000e0062\U000e007f", ""},
		"space around does not count":  {" " + strings.Repeat("ä", 80) + " ", strings.Repeat("ä", 80)},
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

// What the page of a link calls an identity: the provider's name for it, then what else tells it apart, in a form that
// cannot rearrange the page and that the database takes.
func TestClaimedIdentityNamesTheIdentity(t *testing.T) {
	for name, tc := range map[string]struct {
		tokens Tokens
		want   string
	}{
		"the name there":          {Tokens{Subject: "42", Email: "ada@example.com", Username: "ada.l"}, "ada.l"},
		"no name":                 {Tokens{Subject: "42", Email: "ada@example.com"}, "ada@example.com"},
		"only the subject":        {Tokens{Subject: "42"}, "42"},
		"nothing to see":          {Tokens{Subject: "42", Username: "\u3164"}, "42"},
		"a direction override":    {Tokens{Subject: "42", Username: "ada\u202emoc"}, "adamoc"},
		"at the limit":            {Tokens{Subject: "42", Username: strings.Repeat("ä", 255)}, strings.Repeat("ä", 255)},
		"over the limit":          {Tokens{Subject: "42", Username: strings.Repeat("ä", 256)}, strings.Repeat("ä", 254) + "…"},
		"a subject of any length": {Tokens{Subject: strings.Repeat("s", 300)}, strings.Repeat("s", 254) + "…"},
	} {
		if got := claimedIdentity(tc.tokens); got != tc.want {
			t.Errorf("%s: %q, want %q", name, got, tc.want)
		}
	}
}
