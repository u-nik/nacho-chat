package spaces

import (
	"errors"
	"strings"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

func TestSlugIsADNSLabelAndNoReservedName(t *testing.T) {
	cases := map[string]string{
		"acme":                   "",
		"acme-corp":              "",
		"a1":                     "",
		"42":                     "",
		strings.Repeat("a", 63):  "",
		"":                       "required",
		"a":                      "too_short",
		strings.Repeat("a", 64):  "too_long",
		"Acme":                   "invalid",
		"acme corp":              "invalid",
		"acme_corp":              "invalid",
		"acme.corp":              "invalid",
		"-acme":                  "invalid",
		"acme-":                  "invalid",
		"münchen":                "invalid",
		"xn--mnchen-3ya":         "invalid",
		"ab--cd":                 "invalid",
		"acme/../admin":          "invalid",
		"app":                    "reserved",
		"auth":                   "reserved",
		"api":                    "reserved",
		"www":                    "reserved",
		"admin":                  "reserved",
		"files":                  "reserved",
		"mail":                   "reserved",
		"status":                 "reserved",
		"nacho":                  "reserved",
		"a--b":                   "",
		"administrators-of-acme": "",
	}
	for slug, want := range cases {
		fields := &validate.Fields{}
		checkSlug(fields, "slug", slug)
		got := ""
		if err := fields.Err(); err != nil {
			var apiErr *apierror.Error
			if !errors.As(err, &apiErr) || len(apiErr.Fields) != 1 || apiErr.Fields[0].Field != "slug" {
				t.Fatalf("%q: error = %v", slug, err)
			}
			got = apiErr.Fields[0].Code
		}
		if got != want {
			t.Errorf("%q: code = %q, want %q", slug, got, want)
		}
	}
}

// Every name the specification reserves by name (3.2) is in the list.
func TestReservedNamesOfTheSpecification(t *testing.T) {
	for _, name := range []string{"app", "auth", "api", "www", "admin", "files", "mail", "status"} {
		if !reservedSlugs[name] {
			t.Errorf("%q is not reserved", name)
		}
	}
	for name := range reservedSlugs {
		if !slugPattern.MatchString(name) {
			t.Errorf("reserved name %q could never be a slug; the list has a typo", name)
		}
	}
}
