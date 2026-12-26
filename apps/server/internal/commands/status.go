package commands

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"unicode"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// clearStatus is what /status takes instead of a status to clear the one there is, in every language.
const clearStatus = "clear"

var (
	clearStatusLabel = texts("Status löschen", "Clear your status")

	// typedEmoji is an emoji of the space as the input shows it.
	typedEmoji = regexp.MustCompile(`^:([a-z0-9_-]+):$`)
)

// readStatus reads what follows /status: an emoji, a text or both (docs/specification.md 3.13). emojiNamed is the name
// of an emoji of the space at the start, as it is typed; whoever calls puts its ID in its place.
func readStatus(args string) (update openapi.CustomStatusUpdate, emojiNamed string, err error) {
	if args == "" {
		return update, "", invalidText(apierror.FieldRequired)
	}
	first, rest := args, ""
	if end := strings.IndexFunc(args, unicode.IsSpace); end >= 0 {
		first, rest = args[:end], strings.TrimSpace(args[end:])
	}
	if named := typedEmoji.FindStringSubmatch(first); named != nil {
		return openapi.CustomStatusUpdate{Text: &rest}, named[1], nil
	}
	if _, token := chat.CustomEmojiOf(first); token || validate.IsEmoji(first) {
		return openapi.CustomStatusUpdate{Emoji: &first, Text: &rest}, "", nil
	}
	return openapi.CustomStatusUpdate{Text: &args}, "", nil
}

// runStatus sets a status without an end, or clears the one there is.
func runStatus(ctx context.Context, s *Service, c call) (openapi.CommandResult, error) {
	if strings.EqualFold(c.args, clearStatus) {
		_, err := s.spaces.ClearCustomStatus(ctx, c.actor, c.spaceID)
		return openapi.CommandResult{}, err
	}
	update, emojiNamed, err := readStatus(c.args)
	if err != nil {
		return openapi.CommandResult{}, err
	}
	if emojiNamed != "" {
		id, err := s.spaces.CustomEmojiByName(ctx, c.actor, c.spaceID, emojiNamed)
		var refusal *apierror.Error
		if errors.As(err, &refusal) && refusal.Code == apierror.CodeNotFound {
			// A name that no emoji of the space has. The input puts emoji of Unicode in as such, not by a name.
			return openapi.CommandResult{}, invalidText(apierror.FieldInvalid)
		}
		if err != nil {
			return openapi.CommandResult{}, err
		}
		token := "<:" + id.String() + ">"
		update.Emoji = &token
	}
	_, err = s.spaces.SetCustomStatus(ctx, c.actor, c.spaceID, update)
	return openapi.CommandResult{}, asText(err)
}
