package customstatus

import (
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestView(t *testing.T) {
	space, id, image, name := uuid.New(), uuid.New(), uuid.New(), "party"
	now := time.Date(2027, 6, 7, 12, 0, 0, 0, time.UTC)
	later := now.Add(time.Microsecond)
	for test, given := range map[string]struct {
		row    Row
		left   bool
		emoji  string
		custom bool
		moves  bool
	}{
		"none":                                   {},
		"without an end":                         {row: Row{Emoji: "🌴", Text: "On vacation"}, emoji: "🌴"},
		"right before its end":                   {row: Row{Emoji: "🌴", Until: &later}, emoji: "🌴"},
		"at its end":                             {row: Row{Emoji: "🌴", Until: &now}},
		"of somebody who is not active":          {row: Row{Emoji: "🌴"}, left: true},
		"with an emoji of the space":             {row: Row{Emoji: DefaultEmoji, EmojiID: &id, EmojiName: &name, EmojiImage: &image}, emoji: "<:" + id.String() + ">", custom: true},
		"with one that moves":                    {row: Row{Emoji: DefaultEmoji, EmojiID: &id, EmojiName: &name, EmojiImage: &image, EmojiAnimated: true}, emoji: "<:" + id.String() + ">", custom: true, moves: true},
		"with one that the space has removed":    {row: Row{Emoji: DefaultEmoji, Text: "Celebrating"}, emoji: DefaultEmoji},
		"with an emoji of the space, at its end": {row: Row{Emoji: DefaultEmoji, EmojiID: &id, EmojiName: &name, EmojiImage: &image, Until: &now}},
	} {
		view := given.row.View(space, !given.left, now)
		if given.emoji == "" {
			if view != nil {
				t.Errorf("%s: shows %+v", test, *view)
			}
			continue
		}
		if view == nil {
			t.Errorf("%s: shows nothing", test)
			continue
		}
		if view.Emoji != given.emoji || view.Text != given.row.Text || view.ExpiresAt != given.row.Until {
			t.Errorf("%s: shows %+v", test, *view)
		}
		if (view.CustomEmoji != nil) != given.custom {
			t.Errorf("%s: emoji of the space: %+v", test, view.CustomEmoji)
		}
		if given.custom && (view.CustomEmoji.Id != id || view.CustomEmoji.Name != name || !strings.Contains(view.CustomEmoji.ImageUrl, image.String())) {
			t.Errorf("%s: emoji of the space: %+v", test, *view.CustomEmoji)
		}
		if given.custom && (view.CustomEmoji.AnimationUrl != nil) != given.moves {
			t.Errorf("%s: the address of its animation: %v", test, view.CustomEmoji.AnimationUrl)
		}
	}
}
