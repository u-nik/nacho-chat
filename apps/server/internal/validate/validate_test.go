package validate_test

import (
	"errors"
	"strings"
	"testing"
	"time"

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
		// What nobody sees has no place in a name: two names that look alike would differ in it.
		{"zero-width space", "Ada\u200bKing", "Ada\u200bKing", "invalid"},
		{"byte order mark in front", "\ufeffAda", "\ufeffAda", "invalid"},
		{"word joiner", "Ada\u2060King", "Ada\u2060King", "invalid"},
		{"soft hyphen", "Ada\u00adKing", "Ada\u00adKing", "invalid"},
		{"blank letter", "Ada\u3164", "Ada\u3164", "invalid"},
		{"empty braille pattern", "Ada\u2800", "Ada\u2800", "invalid"},
		{"combining grapheme joiner", "Ada\u034fKing", "Ada\u034fKing", "invalid"},
		// What Unicode tells renderers to leave out, beyond the format characters.
		{"khmer inherent vowel", "Ada\u17b4", "Ada\u17b4", "invalid"},
		{"reserved ignorable", "Ada\u2065", "Ada\u2065", "invalid"},
		{"ignorable special", "Ada\ufff0", "Ada\ufff0", "invalid"},
		// Unicode has line breaks of its own, which are no control characters.
		{"line separator", "Ada\u2028King", "Ada\u2028King", "invalid"},
		{"paragraph separator", "Ada\u2029King", "Ada\u2029King", "invalid"},
		// Marks that turn the direction of text would rearrange what stands around the name.
		{"right-to-left override", "Ada\u202egniK", "Ada\u202egniK", "invalid"},
		{"left-to-right mark", "Ada\u200e", "Ada\u200e", "invalid"},
		{"isolate", "\u2067Ada\u2069", "\u2067Ada\u2069", "invalid"},
		{"arabic letter mark", "Ada\u061c", "Ada\u061c", "invalid"},
		{"nothing but joiners", "\u200d\u200d", "\u200d\u200d", "invalid"},
		{"nothing but a variation selector", "\ufe0f\ufe0f", "\ufe0f\ufe0f", "invalid"},
		// Joiners are how emoji and several scripts are written, tags are what some flags are made of.
		{"emoji with a joiner", "Ada 👩\u200d💻", "Ada 👩\u200d💻", ""},
		{"persian with a non-joiner", "می\u200cخواهم", "می\u200cخواهم", ""},
		{"flag made of tags", "🏴\U000e0067\U000e0062\U000e0073\U000e0063\U000e0074\U000e007f", "🏴\U000e0067\U000e0062\U000e0073\U000e0063\U000e0074\U000e007f", ""},
		{"other scripts", "安藤 さくら", "安藤 さくら", ""},
		// Away from a flag, tags are letters nobody sees.
		{"tags behind a name", "Ada\U000e0061\U000e0062", "Ada\U000e0061\U000e0062", "invalid"},
		{"tags behind another emoji", "🚀\U000e0061", "🚀\U000e0061", "invalid"},
		// Behind the flag, tags are a region and nothing else: closed, and made of digits and lowercase letters.
		{"flag with a region left open", "Ada 🏴\U000e0067\U000e0062", "Ada 🏴\U000e0067\U000e0062", "invalid"},
		{"flag closed without a region", "Ada 🏴\U000e007f", "Ada 🏴\U000e007f", "invalid"},
		{"flag with other tags", "Ada 🏴\U000e0041\U000e007f", "Ada 🏴\U000e0041\U000e007f", "invalid"},
		{"tags after the region is closed", "🏴\U000e0067\U000e007f\U000e0061", "🏴\U000e0067\U000e007f\U000e0061", "invalid"},
		{"the black flag alone", "Ada 🏴", "Ada 🏴", ""},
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

// Shown keeps what a name may show and leaves out the rest, instead of refusing the whole.
func TestShown(t *testing.T) {
	flag := "🏴\U000e0067\U000e0062\U000e0073\U000e0063\U000e0074\U000e007f"
	cases := []struct{ name, value, want string }{
		{"plain", "Bericht März.pdf", "Bericht März.pdf"},
		{"space around", "  a.txt \t", "a.txt"},
		// The override turns what follows it around: "Rechnung‮fdp.exe" reads as "Rechnungexe.pdf".
		{"right-to-left override", "Rechnung\u202efdp.exe", "Rechnungfdp.exe"},
		{"isolates and marks", "\u2067a\u2069\u200e.txt\u061c", "a.txt"},
		{"control characters of C0 and C1", "a\x00b\x1bc\u0085d\u009b.txt", "abcd.txt"},
		{"line breaks of every kind", "a\nb\u2028c\u2029d", "abcd"},
		{"zero-width space and soft hyphen", "Quar\u200btals\u00adbericht", "Quartalsbericht"},
		{"what renderers leave out", "a\u3164\u034f\u17b4\u2065\ufff0b", "ab"},
		{"broken encoding", "a\xffb", "ab"},
		{"space that an invisible mark held inside", "\u200e a.txt", "a.txt"},
		{"joiners and variation selectors stay", "👩\u200d💻 می\u200cخواهم ❤\ufe0f", "👩\u200d💻 می\u200cخواهم ❤\ufe0f"},
		{"a flag stays", "Urlaub " + flag + ".jpg", "Urlaub " + flag + ".jpg"},
		{"tags away from a flag go", "a\U000e0061\U000e0062.txt", "a.txt"},
		{"nothing to see", "\u200b\u202e\u0301", ""},
		{"only joiners", "\u200d\ufe0f", ""},
		{"empty", "", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := validate.Shown(tc.value)
			if got != tc.want {
				t.Errorf("Shown(%q) = %q, want %q", tc.value, got, tc.want)
			}
			if !validate.Displayable(got) {
				t.Errorf("Shown(%q) = %q, which may not be shown", tc.value, got)
			}
		})
	}
}

// WithoutUnseen leaves out what nobody sees and leaves every other check to what follows.
func TestWithoutUnseen(t *testing.T) {
	flag := "🏴\U000e0067\U000e0062\U000e0073\U000e0063\U000e0074\U000e007f"
	cases := []struct{ name, value, want string }{
		{"plain", "the plan", "the plan"},
		{"soft hyphen", "Quar\u00adtals\u00adbericht", "Quartalsbericht"},
		{"marks of direction", "\u200eplan\u202e\u2067", "plan"},
		{"zero-width space", "pl\u200ban", "plan"},
		{"tags away from a flag", "plan\U000e0061", "plan"},
		{"a flag stays", "plan " + flag, "plan " + flag},
		{"joiners stay", "👩\u200d💻", "👩\u200d💻"},
		{"control characters stay for the check", "plan\x00\n", "plan\x00\n"},
		{"broken encoding stays for the check", "plan\xff\u200e", "plan\xff\u200e"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := validate.WithoutUnseen(tc.value); got != tc.want {
				t.Errorf("WithoutUnseen(%q) = %q, want %q", tc.value, got, tc.want)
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

func TestText(t *testing.T) {
	cases := []struct {
		name, value, want, wantCode string
	}{
		{"plain", "hello", "hello", ""},
		{"several lines", "one\ntwo\n\nfour", "one\ntwo\n\nfour", ""},
		{"line ends of other systems", "one\r\ntwo\rthree", "one\ntwo\nthree", ""},
		{"space behind is dropped", "hello \t\n\n ", "hello", ""},
		{"blank lines in front are dropped", "\n  \n\t\nhello", "hello", ""},
		// Markdown reads the indentation of the first line: four spaces are code.
		{"the indentation of the first line stays", "\n    code\nmore", "    code\nmore", ""},
		{"space inside a line stays", "a  b\tc", "a  b\tc", ""},
		{"space at the end of a line inside stays", "one  \ntwo", "one  \ntwo", ""},
		{"empty", "", "", "required"},
		{"only space and line breaks", " \r\n\t\n ", "", "required"},
		{"one character is too short", "a", "a", "too_short"},
		{"the limit counts characters, not bytes", strings.Repeat("🎉", 20), strings.Repeat("🎉", 20), ""},
		{"one over the limit", strings.Repeat("a", 21), strings.Repeat("a", 21), "too_long"},
		{"the limit counts what is stored", strings.Repeat("a", 20) + "  \n\n", strings.Repeat("a", 20), ""},
		{"line breaks count", "a" + strings.Repeat("\n", 19) + "b", "a" + strings.Repeat("\n", 19) + "b", "too_long"},
		{"a line end of two characters counts once", strings.Repeat("a", 9) + "\r\n" + strings.Repeat("b", 10), strings.Repeat("a", 9) + "\n" + strings.Repeat("b", 10), ""},
		// PostgreSQL stores no NUL, and no terminal or log should meet the others.
		{"NUL", "a\x00b", "a\x00b", "invalid"},
		{"escape", "a\x1bb", "a\x1bb", "invalid"},
		{"backspace", "a\bb", "a\bb", "invalid"},
		{"form feed", "a\fb", "a\fb", "invalid"},
		{"delete", "a\x7fb", "a\x7fb", "invalid"},
		{"a control character of the second set", "a\u0085b", "a\u0085b", "invalid"},
		{"broken encoding", "a\xffb", "a\xffb", "invalid"},
		{"half a surrogate pair", "a\xed\xa0\x80", "a\xed\xa0\x80", "invalid"},
		// Unlike a name, a text keeps what nobody sees: scripts and emoji need it, and a message stands in
		// a block of its own that it cannot reach beyond.
		{"zero-width joiner", "👩\u200d💻", "👩\u200d💻", ""},
		{"right-to-left mark", "a\u200fb", "a\u200fb", ""},
		{"line separator", "a\u2028b", "a\u2028b", ""},
		{"markup", "<b>&amp;</b>", "<b>&amp;</b>", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fields := &validate.Fields{}
			if got := fields.Text("field", tc.value, 2, 20); got != tc.want {
				t.Errorf("value = %q, want %q", got, tc.want)
			}
			if got := code(t, fields); got != tc.wantCode {
				t.Errorf("code = %q, want %q", got, tc.wantCode)
			}
		})
	}
}

func TestAnOptionalTextMayBeEmpty(t *testing.T) {
	fields := &validate.Fields{}
	if got := fields.Text("field", " \n ", 0, 10); got != "" || fields.Err() != nil {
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
		"ada\u3164@example.com":                   "invalid",
		"ada\u034f@example.com":                   "invalid",
		"ada\u2800@example.com":                   "invalid",
		"ada\u200d@example.com":                   "invalid",
		"ada\ufe0f@example.com":                   "invalid",
		"ada\u2065@example.com":                   "invalid",
		"ada\u17b4@example.com":                   "invalid",
		"ada\U000e0002@example.com":               "invalid",
		"ada\U000e0100@example.com":               "invalid",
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
		// One emoji, not several: a second one is out, joined ones are one.
		strings.Repeat("🌮", validate.MaxEmojiRunes): "invalid",
		"🌮🚀":                     "invalid",
		"🇩🇪🇫🇷":                   "invalid",
		"ⓃⒶⒸⒽⓄ":                  "invalid",
		"👍🏽🏽":                    "invalid",
		"🌮\ufe0f\ufe0f":          "invalid",
		"🌮\u200d":                "invalid",
		"\u200d🌮":                "invalid",
		"🌮\u200d\u200d🚀":         "invalid",
		"👨\u200d👩\u200d👧\u200d👦": "",
		"🧑🏻\u200d❤\ufe0f\u200d💋\u200d🧑🏽": "",
		"🏳\ufe0f\u200d🌈":                 "",
		"🏳\ufe0f\u200d⚧\ufe0f":           "",
		"🏴\u200d☠\ufe0f":                 "",
		"🕵🏽\u200d♂\ufe0f":                "",
		// A symbol that shows nothing is no picture.
		"\u2800": "invalid",
		// Tags spell out the region of a flag and nothing longer.
		"🏴\U000e0075\U000e0073\U000e0063\U000e0061\U000e007f":                                         "",
		"🏴\U000e0069\U000e0067\U000e006e\U000e006f\U000e0072\U000e0065\U000e0061\U000e006c\U000e007f": "invalid",
		"🌮\U000e0067\U000e0062\U000e007f":                                                             "invalid",
		// The keys of a phone are emoji made of a digit, which nothing else may be.
		"1\ufe0f\u20e3":  "",
		"#\u20e3":        "",
		"*\ufe0f\u20e3":  "",
		"1\ufe0f":        "invalid",
		"12\u20e3":       "invalid",
		"a\u20e3":        "invalid",
		"\u20e3":         "invalid",
		"1\ufe0f\u20e3🌮": "invalid",
		// Emoji that Unicode files under punctuation, mathematics and letters.
		"\u203c\ufe0f": "",
		"\u2139\ufe0f": "",
		"\u2194\ufe0f": "",
		"\u25fe":       "",
		"\u3030":       "",
		// Signs that are symbols to Unicode, but not pictures.
		"^": "invalid",
		"`": "invalid",
		"+": "invalid",
		"=": "invalid",
		"!": "invalid",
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

// A reaction is exactly one emoji: what an icon may be, but never nothing and never with room around it.
func TestIsEmoji(t *testing.T) {
	for value, want := range map[string]bool{
		"👍":       true,
		"👍🏽":      true,
		"❤️":      true,
		"🇩🇪":      true,
		"👨‍👩‍👧":   true,
		"1️⃣":     true,
		"":        false,
		" ":       false,
		"👍 ":      false,
		" 👍":      false,
		"👍👍":      false,
		"ok":      false,
		"1":       false,
		"<b>":     false,
		"\xff":    false,
		"👍\u200d": false,
		// The selector for the plain form is no part of a reaction; EmojiKey drops it all the same.
		"❤\ufe0e":       false,
		"1\ufe0e\u20e3": false,
	} {
		if got := validate.IsEmoji(value); got != want {
			t.Errorf("IsEmoji(%q) = %t, want %t", value, got, want)
		}
	}
}

// Two spellings of an emoji share their key; another skin tone, another person or another flag does not.
func TestEmojiKey(t *testing.T) {
	for value, want := range map[string]string{
		// An emoji whose base is text by default: the picture needs the selector, the key drops it.
		"❤️": "❤",
		"❤":  "❤",
		"❤︎": "❤",
		// One that is a picture on its own carries none.
		"👍": "👍",
		// Keycaps: the selector sits between the key and what encloses it.
		"1️⃣": "1⃣",
		"1⃣":  "1⃣",
		"#️⃣": "#⃣",
		// Flags of two regional indicators and of tags carry none.
		"🇩🇪": "🇩🇪",
		"🏴\U000e0067\U000e0062\U000e0073\U000e0063\U000e0074\U000e007f": "🏴\U000e0067\U000e0062\U000e0073\U000e0063\U000e0074\U000e007f",
		// Joined sequences: every selector goes, the joiners stay.
		"🏳️‍🌈":   "🏳‍🌈",
		"🏳‍🌈":    "🏳‍🌈",
		"🏳️‍⚧️":  "🏳‍⚧",
		"👨‍❤️‍👨": "👨‍❤‍👨",
		"👨‍👩‍👧":  "👨‍👩‍👧",
		"🕵️‍♂️":  "🕵‍♂",
		"🕵🏽‍♂️":  "🕵🏽‍♂",
		// A skin tone is part of the key.
		"👍🏽": "👍🏽",
		"☝️": "☝",
		"☝🏽": "☝🏽",
		"":   "",
	} {
		if got := validate.EmojiKey(value); got != want {
			t.Errorf("EmojiKey(%q) = %q, want %q", value, got, want)
		}
	}
	// What differs in more than the selector stays apart.
	for _, pair := range [][2]string{{"👍", "👍🏽"}, {"👍🏻", "👍🏽"}, {"❤️", "💙"}, {"1️⃣", "2️⃣"}, {"🇩🇪", "🇫🇷"}, {"🏳️‍🌈", "🏳️"}} {
		if validate.EmojiKey(pair[0]) == validate.EmojiKey(pair[1]) {
			t.Errorf("%q and %q share the key %q", pair[0], pair[1], validate.EmojiKey(pair[0]))
		}
	}
}

// A trigger of a workflow matches a reaction in every skin tone and spelling of its emoji.
func TestEmojiWithoutSkinTone(t *testing.T) {
	for value, want := range map[string]string{
		"👍":   "👍",
		"👍🏽":  "👍",
		"👍🏿":  "👍",
		"❤️":  "❤",
		"☝🏻️": "☝",
		// Every person of a joined sequence loses the tone, the joiners and the rest stay.
		"🕵🏽‍♂️":   "🕵‍♂",
		"🧑🏻‍🤝‍🧑🏿": "🧑‍🤝‍🧑",
		// Two people in two tones are joined; without a tone they are one character.
		"\U0001FAF1\U0001F3FB\u200D\U0001FAF2\U0001F3FF":                                   "\U0001F91D",
		"\U0001F91D\U0001F3FD":                                                             "\U0001F91D",
		"\U0001F469\U0001F3FB\u200D\U0001F91D\u200D\U0001F468\U0001F3FF":                   "\U0001F46B",
		"\U0001F46B\U0001F3FC":                                                             "\U0001F46B",
		"\U0001F468\U0001F3FB\u200D\U0001F91D\u200D\U0001F468\U0001F3FF":                   "\U0001F46C",
		"\U0001F469\U0001F3FB\u200D\U0001F91D\u200D\U0001F469\U0001F3FF":                   "\U0001F46D",
		"\U0001F9D1\U0001F3FB\u200D\u2764\uFE0F\u200D\U0001F48B\u200D\U0001F9D1\U0001F3FF": "\U0001F48F",
		"\U0001F9D1\U0001F3FB\u200D\u2764\uFE0F\u200D\U0001F9D1\U0001F3FF":                 "\U0001F491",
		// A tone on its own is an emoji of its own.
		"🏽":  "🏽",
		"🇩🇪": "🇩🇪",
	} {
		if got := validate.EmojiWithoutSkinTone(value); got != want {
			t.Errorf("EmojiWithoutSkinTone(%q) = %q, want %q", value, got, want)
		}
	}
}

func TestStorable(t *testing.T) {
	at := func(year int) *time.Time {
		moment := time.Date(year, time.June, 1, 0, 0, 0, 0, time.UTC)
		return &moment
	}
	for _, tc := range []struct {
		at   *time.Time
		want bool
	}{
		{nil, true},
		{at(1), true},
		{at(2026), true},
		{at(9999), true},
		{at(0), false},
		{at(10000), false},
	} {
		if got := validate.Storable(tc.at); got != tc.want {
			t.Errorf("Storable(%v) = %v, want %v", tc.at, got, tc.want)
		}
	}
}

func TestColor(t *testing.T) {
	for _, value := range []string{"#1a0f2d", "#1A0F2D", "#000000", "#ffffff"} {
		fields := &validate.Fields{}
		if got := fields.Color("field", value); got != strings.ToLower(value) || code(t, fields) != "" {
			t.Errorf("Color(%q) = %q, code %q", value, got, code(t, fields))
		}
	}
	for _, value := range []string{"", "#fff", "1a0f2d", "#1a0f2", "#1a0f2dd", "#1a0f2g", " #1a0f2d", "#1a0f2d ", "#１a0f2d"} {
		fields := &validate.Fields{}
		fields.Color("field", value)
		if got := code(t, fields); got != apierror.FieldInvalid {
			t.Errorf("Color(%q): code %q, want %q", value, got, apierror.FieldInvalid)
		}
	}
}

func TestIdempotencyKey(t *testing.T) {
	for _, tc := range []struct {
		key  string
		want bool
	}{
		{"build-1", true},
		{"!~", true},
		{strings.Repeat("k", validate.MaxIdempotencyKeyLength), true},
		{"", false},
		{strings.Repeat("k", validate.MaxIdempotencyKeyLength+1), false},
		{"build 1", false},
		{"build\t1", false},
		{"bäu", false},
	} {
		if got := validate.IdempotencyKey(tc.key); got != tc.want {
			t.Errorf("IdempotencyKey(%q) = %v, want %v", tc.key, got, tc.want)
		}
	}
}

// What a form check of an address must refuse: a character nobody sees, which PostgreSQL refuses (NUL) or which makes
// one address look like another.
func TestHasInvisible(t *testing.T) {
	for text, want := range map[string]bool{
		"ada@example.com":         false,
		"ädä@exämple.com":         false,
		"a\x00@example.com":       true,
		"a\a@example.com":         true,
		"a b@example.com":         true,
		"a\u200b@example.com":     true,
		"a\ufe0f@example.com":     true,
		"a\u00ad@example.com":     true,
		"a\U000e0041@example.com": true,
	} {
		if got := validate.HasInvisible(text); got != want {
			t.Errorf("HasInvisible(%q) = %v, want %v", text, got, want)
		}
	}
}

func TestDomain(t *testing.T) {
	const longest = 40
	for value, want := range map[string]struct{ domain, display, code string }{
		"example.com":                   {"example.com", "example.com", ""},
		"  Example.COM ":                {"example.com", "example.com", ""},
		"mail.example.co.uk":            {"mail.example.co.uk", "mail.example.co.uk", ""},
		"m\u00fcnchen.example":          {"xn--mnchen-3ya.example", "m\u00fcnchen.example", ""},
		"M\u00dcNCHEN.example":          {"xn--mnchen-3ya.example", "m\u00fcnchen.example", ""},
		"mu\u0308nchen.example":         {"xn--mnchen-3ya.example", "m\u00fcnchen.example", ""},
		"xn--mnchen-3ya.example":        {"xn--mnchen-3ya.example", "m\u00fcnchen.example", ""},
		"stra\u00dfe.example":           {"xn--strae-oqa.example", "stra\u00dfe.example", ""},
		"4you.example":                  {"4you.example", "4you.example", ""},
		"":                              {"", "", "required"},
		"localhost":                     {"", "", "invalid"},
		"example.com.":                  {"", "", "invalid"},
		".example.com":                  {"", "", "invalid"},
		"example..com":                  {"", "", "invalid"},
		"-example.com":                  {"", "", "invalid"},
		"exa_mple.com":                  {"", "", "invalid"},
		"*.example.com":                 {"", "", "invalid"},
		"example.com/path":              {"", "", "invalid"},
		"https://example.com":           {"", "", "invalid"},
		"example.com:443":               {"", "", "invalid"},
		"ada@example.com":               {"", "", "invalid"},
		"@example.com":                  {"", "", "invalid"},
		"127.0.0.1":                     {"", "", "invalid"},
		"[::1]":                         {"", "", "invalid"},
		"example.com, example.org":      {"", "", "invalid"},
		"example.com\nexample.org":      {"", "", "invalid"},
		"xn--a.example":                 {"", "", "invalid"},
		strings.Repeat("a", 64) + ".de": {"", "", "invalid"},
		strings.Repeat("a", 38) + ".de": {"", "", "too_long"},
		strings.Repeat("a", 37) + ".de": {strings.Repeat("a", 37) + ".de", strings.Repeat("a", 37) + ".de", ""},
	} {
		fields := &validate.Fields{}
		domain, display := fields.Domain("domain", value, longest)
		code := ""
		if errors := fields.Errors(); len(errors) > 0 {
			code = errors[0].Code
		}
		if domain != want.domain || display != want.display || code != want.code {
			t.Errorf("Domain(%q) = %q, %q, %q, want %q, %q, %q", value, domain, display, code, want.domain, want.display, want.code)
		}
	}
}
