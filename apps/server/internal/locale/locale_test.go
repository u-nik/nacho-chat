package locale_test

import (
	"strings"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
)

func TestFromAcceptLanguage(t *testing.T) {
	cases := map[string]string{
		"":                                    "en",
		"de":                                  "de",
		"de-DE,de;q=0.9,en;q=0.8":             "de",
		"en-US,en;q=0.9,de;q=0.8":             "en",
		"fr-FR,fr;q=0.9,de;q=0.5,en;q=0.4":    "de",
		"fr,en;q=0.3,de;q=0.7":                "de",
		"fr,es":                               "en",
		"DE-at":                               "de",
		"de;q=0,en;q=0.1":                     "en",
		"de;q=abc,en;q=0.2":                   "en",
		"de;q=7":                              "en",
		" de ; q=0.5 , en ; q=0.4 ":           "de",
		"*":                                   "en",
		strings.Repeat("fr,", 16) + "de":      "en",
		strings.Repeat("fr,", 15) + "de":      "de",
		"en;q=0.5,de;q=0.5":                   "en",
		"\x00\xff,de":                         "de",
		"de" + strings.Repeat(";q=0.1", 1000): "en",
	}
	for header, want := range cases {
		if got := locale.FromAcceptLanguage(header); got != want {
			t.Errorf("FromAcceptLanguage(%.40q) = %q, want %q", header, got, want)
		}
	}
}

func TestResolvePrefersTheSettingOfTheAccount(t *testing.T) {
	cases := []struct{ setting, hint, want string }{
		{"de", "en", "de"},
		{"en", "de", "en"},
		{"auto", "de", "de"},
		{"auto", "en", "en"},
		{"auto", "", "en"},
		{"", "de", "de"},
		{"auto", "fr", "en"},
		{"xx", "xx", "en"},
	}
	for _, tc := range cases {
		if got := locale.Resolve(tc.setting, tc.hint); got != tc.want {
			t.Errorf("Resolve(%q, %q) = %q, want %q", tc.setting, tc.hint, got, tc.want)
		}
	}
}
