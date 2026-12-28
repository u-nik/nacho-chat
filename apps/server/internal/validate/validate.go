// Package validate checks what arrives at the HTTP boundary for format, length and range, and collects
// what is wrong field by field (AGENTS.md, Reifegrad).
package validate

import (
	"net/mail"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"golang.org/x/net/idna"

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

// Errors returns what was added, in its order.
func (f *Fields) Errors() []apierror.FieldError {
	return slices.Clone(f.errors)
}

// Within adds what other collected, each field behind prefix, as a document inside a request names its fields
// (source.file and steps[2].text make source.file.steps[2].text). It reports whether other collected anything.
func (f *Fields) Within(prefix string, other *Fields) bool {
	for _, refused := range other.errors {
		field := refused.Field
		if prefix != "" {
			field = prefix + "." + field
		}
		f.Add(field, refused.Code)
	}
	return len(other.errors) > 0
}

const (
	zeroWidthJoiner    = 0x200d
	zeroWidthNonJoiner = 0x200c
	variationSelector  = 0xfe0f
	// textSelector asks for the plain form of a character that also has a picture.
	textSelector    = 0xfe0e
	enclosingKeycap = 0x20e3
	// The tag characters spell out the region of flags such as the one of Scotland: behind the black flag,
	// digits and lowercase letters, closed by the cancel tag.
	firstTag  = 0xe0020
	lastTag   = 0xe007f
	cancelTag = 0xe007f
	blackFlag = 0x1f3f4
	// maxRegionTags is the longest a region gets: a country of two letters or three digits and up to four
	// more for the part of it (CLDR, unicode_subdivision_id).
	maxRegionTags = 7
	// Two regional indicators are the flag of a country.
	firstRegional = 0x1f1e6
	lastRegional  = 0x1f1ff
	// The skin tones follow the person they colour.
	firstSkinTone = 0x1f3fb
	lastSkinTone  = 0x1f3ff
	brailleBlank  = 0x2800
)

func tag(r rune) bool {
	return r >= firstTag && r <= lastTag
}

// flagTags reports whether every tag in value is part of the region of a flag. Tags are invisible; anywhere
// else, in any other form and at any greater length, they are text that nobody sees.
func flagTags(value string) bool {
	const (
		none   = iota
		flag   // the black flag: tags may begin
		region // within the tags of a region, not closed yet
	)
	state, tags := none, 0
	for _, r := range value {
		switch {
		case !tag(r):
			if state == region {
				return false
			}
			state = none
			if r == blackFlag {
				state, tags = flag, 0
			}
		case state == none:
			return false
		case r == cancelTag:
			if state != region {
				return false
			}
			state = none
		case (r >= 0xe0030 && r <= 0xe0039) || (r >= 0xe0061 && r <= 0xe007a):
			if tags++; tags > maxRegionTags {
				return false
			}
			state = region
		default:
			return false
		}
	}
	return state != region
}

// unseen matches what takes no room on screen: format characters such as the zero-width space and the
// marks that turn the direction of text, the separators of lines and paragraphs, what Unicode tells
// renderers to leave out (the Hangul fillers, the combining grapheme joiner and their like), and the empty
// braille pattern. Two names that look the same must not differ in them, and a name must not rearrange or
// break up the text around it. The joiners stay, because emoji and several scripts are written with them;
// tags are judged by where they stand (Displayable). Variation selectors stay as well: they choose how the
// character before them looks.
func unseen(r rune) bool {
	switch {
	case r == zeroWidthJoiner, r == zeroWidthNonJoiner, tag(r):
		return false
	case unicode.Is(unicode.Cf, r), unicode.Is(unicode.Zl, r), unicode.Is(unicode.Zp, r):
		return true
	case unicode.Is(unicode.Other_Default_Ignorable_Code_Point, r):
		return true
	}
	return r == brailleBlank
}

// seen matches what somebody reading the text gets to see: letters, digits, punctuation and symbols.
func seen(r rune) bool {
	return unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.IsPunct(r) || unicode.IsSymbol(r)
}

// Storable reports whether PostgreSQL can hold the moment, such as a limit of a period; nil is no moment and
// fits.
func Storable(at *time.Time) bool {
	return at == nil || (at.Year() >= 1 && at.Year() <= 9999)
}

// Displayable reports whether value can stand where a name is shown: valid text on one line, without
// control characters and without the characters nobody sees that unseen knows, and with something to see
// unless it is empty. Tags are fine where they spell out the region of a flag. This keeps a name from
// breaking or rearranging the text around it; it does not make names that look alike the same.
func Displayable(value string) bool {
	if !utf8.ValidString(value) || !flagTags(value) {
		return false
	}
	shown := false
	for _, r := range value {
		if unicode.IsControl(r) || unseen(r) {
			return false
		}
		shown = shown || seen(r)
	}
	return shown || value == ""
}

// Shown returns what of value may stand where a name is shown (Displayable): without control characters,
// without the characters nobody sees, without tags that spell out no flag and without the space around it.
// If nothing is left to see, nothing is left. It is for names that come from elsewhere and are better shown
// in part than refused, such as the name of a file on the disk of whoever uploads it.
func Shown(value string) string {
	value = strings.ToValidUTF8(value, "")
	value = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, value)
	value = strings.TrimSpace(WithoutUnseen(value))
	if !Displayable(value) {
		return ""
	}
	return value
}

// WithoutUnseen returns value without the characters nobody sees that Displayable refuses, and without
// tags that spell out no flag. Control characters stay for the check that follows, and so does text that
// is not valid. It is for text that may carry such characters without meaning them, such as what was
// copied out of a message to search for it.
func WithoutUnseen(value string) string {
	if !utf8.ValidString(value) {
		return value
	}
	value = strings.Map(func(r rune) rune {
		if unseen(r) {
			return -1
		}
		return r
	}, value)
	if !flagTags(value) {
		value = strings.Map(func(r rune) rune {
			if tag(r) {
				return -1
			}
			return r
		}, value)
	}
	return value
}

// Line checks a single line of text meant for display, such as a name, and returns it without surrounding
// space (Displayable). Lengths count characters, not bytes.
func (f *Fields) Line(field, value string, minLen, maxLen int) string {
	value = strings.TrimSpace(value)
	length := utf8.RuneCountInString(value)
	switch {
	case !Displayable(value):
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

// Text checks text of several lines, such as a message, and returns it the way it is stored: line ends
// as a single line feed, without blank lines in front and without space behind. The indentation of the
// first line stays, because Markdown reads it. Control characters other than line feed and tab are out;
// characters nobody sees are not, since scripts written from right to left and emoji need them, and a
// message is shown in a block of its own that they cannot reach beyond. Lengths count characters.
func (f *Fields) Text(field, value string, minLen, maxLen int) string {
	if !utf8.ValidString(value) {
		f.Add(field, apierror.FieldInvalid)
		return value
	}
	value = strings.ReplaceAll(value, "\r\n", "\n")
	value = strings.ReplaceAll(value, "\r", "\n")
	value = strings.TrimRightFunc(value, unicode.IsSpace)
	for {
		end := strings.IndexByte(value, '\n')
		if end < 0 || strings.TrimSpace(value[:end]) != "" {
			break
		}
		value = value[end+1:]
	}
	length := utf8.RuneCountInString(value)
	switch {
	case strings.ContainsFunc(value, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' }):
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

// HasInvisible reports whether a text holds a character that cannot be seen in an address (invisible): a control
// character such as NUL, a space, a format character or a variation selector. A form check that lets such a value
// through hands the database a NUL it refuses.
func HasInvisible(text string) bool {
	return strings.ContainsFunc(text, invisible)
}

// invisible matches what cannot be seen in an address, joiners, tags and variation selectors included: an
// address is no place for emoji, and one that looks like another must not be a different one because of
// them.
func invisible(r rune) bool {
	return unicode.IsControl(r) || unicode.IsSpace(r) || unicode.Is(unicode.Cf, r) ||
		unicode.Is(unicode.Variation_Selector, r) || unseen(r)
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

// MaxNameLength is the longest name of an account, of a space and of a member in one, counted in
// characters. Lists sorted by name carry it in their cursor, so the three share one limit; maxLength of
// the API description says the same.
const MaxNameLength = 80

// MaxEmojiRunes is the longest an icon gets; maxLength of the API description says the same.
const MaxEmojiRunes = 16

// pictograph matches what an emoji shows. Go has no table of emoji, so the check goes by category: emoji
// are "other symbols", with a handful of exceptions that Unicode files under punctuation, mathematics and
// letters, and the skin tones. The empty braille pattern is a symbol that shows nothing.
func pictograph(r rune) bool {
	switch {
	case r == brailleBlank:
		return false
	case unicode.Is(unicode.So, r):
		return true
	case skinTone(r):
		return true
	case r >= 0x25fb && r <= 0x25fe:
		return true
	}
	switch r {
	case 0x203c, 0x2049, 0x2139, 0x2194, 0x2934, 0x2935, 0x3030, 0x303d:
		return true
	}
	return false
}

// keycap reports whether value is one of the twelve keys: a digit, # or *, in an enclosing key.
func keycap(value string) bool {
	runes := []rune(value)
	if len(runes) == 3 && runes[1] == variationSelector {
		runes = []rune{runes[0], runes[2]}
	}
	return len(runes) == 2 && strings.ContainsRune("0123456789#*", runes[0]) && runes[1] == enclosingKeycap
}

func skinTone(r rune) bool {
	return r >= firstSkinTone && r <= lastSkinTone
}

func regional(r rune) bool {
	return r >= firstRegional && r <= lastRegional
}

// oneEmoji reports whether runes are built the way Unicode builds a single emoji (UTS #51): the flag of a
// country from two regional indicators, or pictographs with the joiner between them, each followed by at
// most a skin tone, a variation selector and, behind the black flag, the tags of a region. Whether the
// tags are a region is for flagTags. Which of the joined sequences fonts draw as one picture no rule
// tells; whoever shows an icon gives it the room of one and no more.
func oneEmoji(runes []rune) bool {
	if len(runes) == 2 && regional(runes[0]) && regional(runes[1]) {
		return true
	}
	for i := 0; ; i++ {
		if i == len(runes) || !pictograph(runes[i]) {
			return false
		}
		base := runes[i]
		if i+1 < len(runes) && skinTone(runes[i+1]) {
			i++
		}
		if i+1 < len(runes) && runes[i+1] == variationSelector {
			i++
		}
		for base == blackFlag && i+1 < len(runes) && tag(runes[i+1]) {
			i++
		}
		if i+1 == len(runes) {
			return true
		}
		if i++; runes[i] != zeroWidthJoiner {
			return false
		}
	}
}

// IsEmoji reports whether value is exactly one emoji, built as Emoji demands of an icon: what a reaction is.
func IsEmoji(value string) bool {
	if value == "" || value != strings.TrimSpace(value) {
		return false
	}
	return keycap(value) ||
		(utf8.ValidString(value) && utf8.RuneCountInString(value) <= MaxEmojiRunes && flagTags(value) && oneEmoji([]rune(value)))
}

// EmojiKey returns what the spellings of one emoji share: the emoji without its variation selectors. "❤" and
// "❤️" are the same picture, and whoever compares emoji compares their keys (docs/specification.md 3.9). A skin
// tone stays: it makes another emoji. The key drops both selectors, although oneEmoji lets only the one for the
// picture through: it would stay the same if the plain form were ever let in. The function nacho_emoji_key of
// the schema does the same for rows that carry no key yet.
func EmojiKey(emoji string) string {
	return strings.Map(func(r rune) rune {
		if r == variationSelector || r == textSelector {
			return -1
		}
		return r
	}, emoji)
}

// EmojiWithoutSkinTone returns the key of an emoji (EmojiKey) without its skin tones: what every skin tone of one
// emoji shares, for a trigger of a workflow that matches a reaction in any of them (docs/specification.md 3.25).
// A skin tone on its own, which is an emoji too, stays as it is. Unicode writes a few emoji of two people with two
// different tones as two people joined, where the emoji without a tone is one character: those become that one.
func EmojiWithoutSkinTone(emoji string) string {
	key := EmojiKey(emoji)
	without := strings.Map(func(r rune) rune {
		if skinTone(r) {
			return -1
		}
		return r
	}, key)
	if without == "" {
		return key
	}
	if single, ok := joinedPeople[without]; ok {
		return single
	}
	return without
}

// joinedPeople are the emoji of two people that Unicode joins only when their tones differ, without the tones and the
// variation selectors, by the one character they are without a tone.
var joinedPeople = map[string]string{
	"\U0001FAF1\u200D\U0001FAF2":                             "\U0001F91D", // rightwards and leftwards hand: handshake
	"\U0001F9D1\u200D\u2764\u200D\U0001F48B\u200D\U0001F9D1": "\U0001F48F", // two people, heart, kiss: kiss
	"\U0001F9D1\u200D\u2764\u200D\U0001F9D1":                 "\U0001F491", // two people with a heart: couple with heart
	"\U0001F469\u200D\U0001F91D\u200D\U0001F468":             "\U0001F46B", // woman and man holding hands
	"\U0001F468\u200D\U0001F91D\u200D\U0001F468":             "\U0001F46C", // men holding hands
	"\U0001F469\u200D\U0001F91D\u200D\U0001F469":             "\U0001F46D", // women holding hands
}

// Emoji checks an icon: empty or one emoji (oneEmoji), or one of the twelve keys. Letters, digits, spaces
// and punctuation are out, which keeps plain text from standing in for an icon, and so is a second emoji
// behind the first. The check goes by how an emoji is built, not by a list of them: symbols that are no
// emoji pass, alone or joined, and whoever shows an icon clips it to the room of one.
func (f *Fields) Emoji(field, value string) string {
	value = strings.TrimSpace(value)
	if value == "" || keycap(value) {
		return value
	}
	if !utf8.ValidString(value) || utf8.RuneCountInString(value) > MaxEmojiRunes || !flagTags(value) || !oneEmoji([]rune(value)) {
		f.Add(field, apierror.FieldInvalid)
	}
	return value
}

// Color checks a color of one's own (docs/specification.md 3.16): `#rrggbb` in upper or lower case. It returns
// the color in lower case, as it is stored.
func (f *Fields) Color(field, value string) string {
	if len(value) != 7 || value[0] != '#' || strings.IndexFunc(value[1:], notHexDigit) >= 0 {
		f.Add(field, apierror.FieldInvalid)
		return value
	}
	return strings.ToLower(value)
}

func notHexDigit(r rune) bool {
	return (r < '0' || r > '9') && (r < 'a' || r > 'f') && (r < 'A' || r > 'F')
}

// MaxIdempotencyKeyLength bounds the header Idempotency-Key of a call of an incoming webhook and of the address of a
// workflow that starts from a webhook (docs/specification.md 3.23, 3.25).
const MaxIdempotencyKeyLength = 255

// IdempotencyKey checks the header Idempotency-Key: 1 to MaxIdempotencyKeyLength visible ASCII characters.
func IdempotencyKey(key string) bool {
	if key == "" || len(key) > MaxIdempotencyKeyLength {
		return false
	}
	for i := range len(key) {
		if key[i] < '!' || key[i] > '~' {
			return false
		}
	}
	return true
}

// domains reads a domain as a browser and a mail server do: letters in lower case, and those outside ASCII in Punycode.
var domains = idna.New(
	idna.MapForLookup(), idna.BidiRule(), idna.Transitional(false), idna.StrictDomainName(true), idna.VerifyDNSLength(true),
)

// Domain checks a domain with at least two labels, such as example.com, and returns it the way the DNS knows it, in lower
// case and Punycode, and the way people read it. maxLength bounds the former. An IP address is none, and neither is an
// address of a page or of a person.
func (f *Fields) Domain(field, value string, maxLength int) (domain, display string) {
	value = strings.TrimSpace(value)
	if value == "" {
		f.Add(field, apierror.FieldRequired)
		return "", ""
	}
	domain, err := domains.ToASCII(value)
	if err != nil || !validDomain(domain) {
		f.Add(field, apierror.FieldInvalid)
		return "", ""
	}
	if len(domain) > maxLength {
		f.Add(field, apierror.FieldTooLong)
		return "", ""
	}
	// No top-level domain is a number; what ends in one is an IP address.
	if top := domain[strings.LastIndexByte(domain, '.')+1:]; strings.Trim(top, "0123456789") == "" {
		f.Add(field, apierror.FieldInvalid)
		return "", ""
	}
	if display, err = domains.ToUnicode(domain); err != nil {
		f.Add(field, apierror.FieldInvalid)
		return "", ""
	}
	return domain, display
}

// Folded returns a text with every character as the least of those it equals without regard to case, by Unicode's
// simple case folding: "Σ", "σ" and "ς" become one, and so do "Μ", "μ" and the micro sign "µ". What folds only into
// several characters stays apart: "ß" does not match "ss" (docs/specification.md 3.14, 3.25).
func Folded(text string) string {
	return strings.Map(func(r rune) rune {
		least := r
		for other := unicode.SimpleFold(r); other != r; other = unicode.SimpleFold(other) {
			least = min(least, other)
		}
		return least
	}, text)
}
