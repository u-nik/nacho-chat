package commands

import (
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
)

func TestAStatusIsAnEmojiATextOrBoth(t *testing.T) {
	const token = "<:0190a5e4-7e1f-7c3a-9d5b-1f2e3d4c5b6a>"
	for typed, want := range map[string]struct {
		emoji, text, named string
	}{
		"🌴 On vacation":            {emoji: "🌴", text: "On vacation"},
		"🌴":                        {emoji: "🌴"},
		"👩🏽‍💻\n  deep in a review": {emoji: "👩🏽‍💻", text: "deep in a review"},
		"On vacation 🌴":            {text: "On vacation 🌴"},
		":party: Celebrating":      {named: "party", text: "Celebrating"},
		":party:":                  {named: "party"},
		token + " Celebrating":     {emoji: token, text: "Celebrating"},
		// No name between colons, and no emoji on its own.
		":-) all good": {text: ":-) all good"},
		"🌴🌴 twice":     {text: "🌴🌴 twice"},
		"clear skies":  {text: "clear skies"},
	} {
		update, named, err := readStatus(typed)
		if err != nil {
			t.Errorf("/status %s: %v", typed, err)
			continue
		}
		emoji := ""
		if update.Emoji != nil {
			emoji = *update.Emoji
		}
		if emoji != want.emoji || named != want.named || update.Text == nil || *update.Text != want.text || update.ExpiresAt != nil || update.PauseNotifications != nil {
			t.Errorf("/status %s is %q with the emoji %q (%q)", typed, *update.Text, emoji, named)
		}
	}
	if _, _, err := readStatus(""); err == nil || fieldCode(t, err) != apierror.FieldRequired {
		t.Errorf("/status without a status: %v", err)
	}
	status, _ := find("status")
	for _, language := range []string{locale.German, locale.English} {
		if choices := status.offers(language); choices == nil || len(*choices) != 1 || (*choices)[0].Value != clearStatus || (*choices)[0].Label == "" {
			t.Errorf("/status offers %v in %q", choices, language)
		}
	}
}
