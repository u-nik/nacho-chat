package locale_test

import (
	"strings"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
)

// Klingon (tlh) stands for a language that the server will never have.
func TestFromAcceptLanguage(t *testing.T) {
	cases := map[string]string{
		"":                                       "en",
		"de":                                     "de",
		"de-DE,de;q=0.9,en;q=0.8":                "de",
		"en-US,en;q=0.9,de;q=0.8":                "en",
		"tlh-KX,tlh;q=0.9,de;q=0.5,en;q=0.4":     "de",
		"tlh,en;q=0.3,de;q=0.7":                  "de",
		"tlh,x-other":                            "en",
		"DE-at":                                  "de",
		"de;q=0,en;q=0.1":                        "en",
		"de;q=abc,en;q=0.2":                      "en",
		"de;q=7":                                 "en",
		"de;q=-1":                                "en",
		"de;q=NaN":                               "en",
		" de ; q=0.5 , en ; q=0.4 ":              "de",
		"fr-CA,fr;q=0.9,en-CA;q=0.8":             "fr",
		"nl-BE,fr-BE;q=0.8,en;q=0.5":             "fr",
		"*":                                      "en",
		"*,de;q=0.5":                             "de",
		strings.Repeat("tlh,", 16) + "de":        "en",
		strings.Repeat("tlh,", 15) + "de":        "de",
		"de" + strings.Repeat(",tlh", 99):        "de",
		"de;q=0.1" + strings.Repeat(",en", 99):   "en",
		strings.Repeat("de-", 100) + "de,en":     "en",
		"de-" + strings.Repeat("a", 10_000):      "en",
		"en;q=0.5,de;q=0.5":                      "en",
		"\x00\xff,de":                            "de",
		"de" + strings.Repeat(";q=0.1", 1000):    "en",
		strings.Repeat(",", 100_000) + "de":      "en",
		"de-x-" + strings.Repeat("a", 8) + ",en": "de",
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
		{"auto", "tlh", "en"},
		{"tlh", "tlh", "en"},
		// While a release that knows a further language is rolled out, a pod of the one before reads it from an account.
		{"tlh", "de", "de"},
		{"tlh", "", "en"},
	}
	for _, tc := range cases {
		if got := locale.Resolve(tc.setting, tc.hint); got != tc.want {
			t.Errorf("Resolve(%q, %q) = %q, want %q", tc.setting, tc.hint, got, tc.want)
		}
	}
}

// Only what the server writes itself can be chosen, in exactly this spelling: the web client looks for it in a list.
func TestAnAccountChoosesAmongTheLanguagesOfTheServer(t *testing.T) {
	for value, want := range map[string]bool{
		"auto": true, "de": true, "en": true, "fr": true, "": false, "DE": false, "de-AT": false, "tlh": false, "Auto": false,
	} {
		if got := locale.IsSetting(value); got != want {
			t.Errorf("IsSetting(%q) = %t, want %t", value, got, want)
		}
	}
}
