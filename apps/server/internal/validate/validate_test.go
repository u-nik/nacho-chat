package validate_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// code returns the code the check left for the field, or "" when it accepted the value.
func code(t *testing.T, fields *validate.Fields) string {
	t.Helper()
	err := fields.Err()
	if err == nil {
		return ""
	}
	var apiErr *apierror.Error
	if !errors.As(err, &apiErr) || apiErr.Code != apierror.CodeInvalidRequest || len(apiErr.Fields) != 1 {
		t.Fatalf("error = %v, want invalid_request with one field", err)
	}
	if apiErr.Fields[0].Field != "field" {
		t.Errorf("error names the field %q", apiErr.Fields[0].Field)
	}
	return apiErr.Fields[0].Code
}

func TestLine(t *testing.T) {
	cases := []struct {
		name, value, want, wantCode string
	}{
		{"plain", "Ada King", "Ada King", ""},
		{"space around is dropped", "  Ada  ", "Ada", ""},
		{"empty", "", "", "required"},
		{"only space", "   ", "", "required"},
		{"one character is too short", "A", "A", "too_short"},
		{"the limit counts characters, not bytes", strings.Repeat("ä", 10), strings.Repeat("ä", 10), ""},
		{"one over the limit", strings.Repeat("a", 11), strings.Repeat("a", 11), "too_long"},
		{"line break", "Ada\nKing", "Ada\nKing", "invalid"},
		{"control character", "Ada\x00", "Ada\x00", "invalid"},
		{"broken encoding", "Ada\xff", "Ada\xff", "invalid"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fields := &validate.Fields{}
			if got := fields.Line("field", tc.value, 2, 10); got != tc.want {
				t.Errorf("value = %q, want %q", got, tc.want)
			}
			if got := code(t, fields); got != tc.wantCode {
				t.Errorf("code = %q, want %q", got, tc.wantCode)
			}
		})
	}
}

func TestAnOptionalLineMayBeEmpty(t *testing.T) {
	fields := &validate.Fields{}
	if got := fields.Line("field", "  ", 0, 10); got != "" || fields.Err() != nil {
		t.Errorf("value = %q, error = %v, want an accepted empty value", got, fields.Err())
	}
}

func TestEmail(t *testing.T) {
	cases := map[string]string{
		"ada@example.com":                       "",
		"  ada@example.com ":                    "",
		"ada.lovelace+nacho@mail.example.co.uk": "",
		"ada@münchen.example":                   "",
		"":                                      "required",
		"ada":                                   "invalid",
		"ada@":                                  "invalid",
		"@example.com":                          "invalid",
		"ada@localhost":                         "invalid",
		"ada@example..com":                      "invalid",
		"ada@-example.com":                      "invalid",
		"Ada <ada@example.com>":                 "invalid",
		"ada@example.com, grace@example.com":    "invalid",
		"ada@example.com\nBcc: grace@example.com": "invalid",
		strings.Repeat("a", 250) + "@example.com": "too_long",
		"ada@exam ple.com":                        "invalid",
		"\"ada@example.com\"@example.com":         "invalid",
		"ada@[127.0.0.1]":                         "invalid",
		"ada lovelace@example.com":                "invalid",
		"ada\u200b@example.com":                   "invalid",
		"ada@" + strings.Repeat("a", 64) + ".com": "",
		"ada@example.com.":                        "invalid",
		"ada@.example.com":                        "invalid",
		"mailto:ada@example.com":                  "invalid",
		"ada@example.com?subject=x":               "invalid",
		"a@b.c":                                   "",
		"ada@example.com\r\n":                     "",
		"ada@example.com\x00":                     "invalid",
		"ada@exаmple.com":                         "",
		"<ada@example.com>":                       "invalid",
		"ada@@example.com":                        "invalid",
		"ada@example.com@example.com":             "invalid",
		"ada@example.com ":                        "",
	}
	for value, want := range cases {
		fields := &validate.Fields{}
		fields.Email("field", value)
		if got := code(t, fields); got != want {
			t.Errorf("%q: code = %q, want %q", value, got, want)
		}
	}
}

func TestEmoji(t *testing.T) {
	cases := map[string]string{
		"":         "",
		"🌮":        "",
		" 🌮 ":      "",
		"👩\u200d💻": "",
		"👍🏽":       "",
		"🇩🇪":       "",
		"🏴󠁧󠁢󠁳󠁣󠁴󠁿":  "",
		"❤️":       "",
		"A":        "invalid",
		"Acme":     "invalid",
		"🌮 Acme":   "invalid",
		"1":        "invalid",
		"<b>":      "invalid",
		"\u200d":   "invalid",
		"️":        "invalid",
		"🌮\n":      "",
		"🌮\x00":    "invalid",
		"🌮🌮🌮🌮🌮🌮🌮🌮🌮🌮🌮🌮🌮🌮🌮🌮🌮": "invalid",
	}
	for value, want := range cases {
		fields := &validate.Fields{}
		fields.Emoji("field", value)
		if got := code(t, fields); got != want {
			t.Errorf("%q: code = %q, want %q", value, got, want)
		}
	}
}

func TestEveryFieldIsReported(t *testing.T) {
	fields := &validate.Fields{}
	fields.Line("name", "", 1, 10)
	fields.Email("email", "nobody")
	var apiErr *apierror.Error
	if !errors.As(fields.Err(), &apiErr) || len(apiErr.Fields) != 2 {
		t.Fatalf("error = %v, want both fields", fields.Err())
	}
	if apiErr.Fields[0] != (apierror.FieldError{Field: "name", Code: "required"}) ||
		apiErr.Fields[1] != (apierror.FieldError{Field: "email", Code: "invalid"}) {
		t.Errorf("fields = %v", apiErr.Fields)
	}
}
