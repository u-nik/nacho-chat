package slack

import (
	_ "embed"
	"strings"
	"sync"

	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// emojiList is written by apps/web/scripts/slack-emoji.mjs from the names emojibase-data has for Slack. An asterisk
// marks an emoji that takes a skin tone behind its first character.
//
//go:embed emoji.txt
var emojiList string

type namedEmoji struct {
	emoji string
	tones bool
}

var emojiNames = sync.OnceValue(func() map[string]namedEmoji {
	names := map[string]namedEmoji{}
	for line := range strings.Lines(emojiList) {
		if fields := strings.Fields(line); len(fields) >= 2 {
			names[fields[0]] = namedEmoji{emoji: fields[1], tones: len(fields) > 2}
		}
	}
	// What a smile was called before the names followed Unicode.
	names["simple_smile"] = names["slightly_smiling_face"]
	return names
})

const (
	toneMark = "::skin-tone-"
	// Slack counts the skin tones from 2 to 6.
	firstTone, lastTone = '2', '6'
	lightest            = 0x1f3fb
)

// emojiNamed returns the emoji of a name, with its skin tone if the name has one ("+1::skin-tone-3"). A name it does
// not know is that of an emoji of the workspace.
func emojiNamed(name string) (string, bool) {
	name, tone, _ := strings.Cut(name, toneMark)
	found, ok := emojiNames()[name]
	if !ok || !validate.IsEmoji(found.emoji) {
		return "", false
	}
	if !found.tones || len(tone) != 1 || tone[0] < firstTone || tone[0] > lastTone {
		return found.emoji, true
	}
	runes := []rune(found.emoji)
	rest := strings.TrimPrefix(string(runes[1:]), "\ufe0f")
	return string(runes[0]) + string(rune(lightest+int(tone[0]-firstTone))) + rest, true
}
