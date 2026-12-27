package chat

import (
	"context"
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// An emoji of the space stands in the text of a message, and as a reaction, as a token like a mention: <:emoji id>
// (docs/specification.md 3.28). Its name may change and its row may go; the id stays, and a token with no emoji of
// the space behind it stays text. internal/spaces adds and removes the emoji; this file reads them for messages.
var customEmojiToken = regexp.MustCompile(`<:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>`)

// customEmojiOf returns the emoji a reaction names if it is the token of one and nothing else.
func customEmojiOf(emoji string) (uuid.UUID, bool) {
	match := customEmojiToken.FindStringSubmatch(emoji)
	if match == nil || match[0] != emoji {
		return uuid.Nil, false
	}
	id, err := uuid.Parse(match[1])
	return id, err == nil
}

// CustomEmojiOf is customEmojiOf for the status of a member, which names an emoji of the space the same way.
func CustomEmojiOf(emoji string) (uuid.UUID, bool) {
	return customEmojiOf(emoji)
}

// HasToken reports whether a text names a member, a group, a channel, everybody or an emoji of the space, as a message
// does. A text that is shown as it is, such as the status of a member, takes none.
func HasToken(text string) bool {
	return anyToken.MatchString(text) || customEmojiToken.MatchString(text)
}

// recordEmojiUses notes that a message uses the emoji its text names, as far as the space has them and has not
// removed them: such an emoji stays with the message after it is removed (docs/specification.md 3.28). A row is only
// ever added, so an edit that drops the token keeps it; emoji_cleanup looks at the text again before it deletes.
func recordEmojiUses(ctx context.Context, scope *tenant.Scope, message dbgen.Message) error {
	ids := tokenIDs(customEmojiToken, message.Body)
	if len(ids) == 0 {
		return nil
	}
	err := scope.Queries.AddCustomEmojiUses(ctx, dbgen.AddCustomEmojiUsesParams{SpaceID: scope.Space.ID, MessageID: message.ID, Ids: ids})
	if err != nil {
		return fmt.Errorf("note emoji of message: %w", err)
	}
	return nil
}

// customEmojiRefs returns, per message, the emoji of the space behind the tokens of its text and its reactions, in
// that order and each once. A removed emoji counts only for a message that used it while it was there; a token
// without an emoji behind it is left out and stays text.
func customEmojiRefs(ctx context.Context, scope *tenant.Scope, messages []dbgen.Message, reactions map[uuid.UUID][]openapi.Reaction) (map[uuid.UUID][]openapi.CustomEmojiRef, error) {
	named := make(map[uuid.UUID][]uuid.UUID, len(messages))
	var ids, messageIDs []uuid.UUID
	for _, message := range messages {
		own := tokenIDs(customEmojiToken, message.Body)
		for _, reaction := range reactions[message.ID] {
			if id, ok := customEmojiOf(reaction.Emoji); ok && !slices.Contains(own, id) {
				own = append(own, id)
			}
		}
		if len(own) == 0 {
			continue
		}
		named[message.ID] = own
		messageIDs = append(messageIDs, message.ID)
		for _, id := range own {
			if !slices.Contains(ids, id) {
				ids = append(ids, id)
			}
		}
	}
	refs := map[uuid.UUID][]openapi.CustomEmojiRef{}
	if len(ids) == 0 {
		return refs, nil
	}
	rows, err := scope.Queries.ListCustomEmojiRefs(ctx, dbgen.ListCustomEmojiRefsParams{SpaceID: scope.Space.ID, Ids: ids, MessageIds: messageIDs})
	if err != nil {
		return nil, fmt.Errorf("load emoji of messages: %w", err)
	}
	found := make(map[uuid.UUID]dbgen.ListCustomEmojiRefsRow, len(rows))
	for _, row := range rows {
		found[row.ID] = row
	}
	for messageID, own := range named {
		for _, id := range own {
			row, ok := found[id]
			if !ok || (row.Removed && !slices.Contains(row.UsedBy, messageID)) {
				continue
			}
			refs[messageID] = append(refs[messageID], openapi.CustomEmojiRef{
				Id: row.ID, Name: row.Name, ImageUrl: urls.CustomEmojiImage(scope.Space.ID.String(), row.ID.String(), row.ImageID.String()),
				AnimationUrl: urls.CustomEmojiAnimation(scope.Space.ID.String(), row.ID.String(), row.ImageID.String(), row.Animated),
			})
		}
	}
	return refs, nil
}

// withEmojiNames writes the emoji of a message as :name: in a text the server writes itself, such as a notification:
// a service worker and a mail program show no pictures. A token without an emoji behind it stays as it is.
func withEmojiNames(text string, emoji []openapi.CustomEmojiRef) string {
	if len(emoji) == 0 || !strings.Contains(text, "<:") {
		return text
	}
	return customEmojiToken.ReplaceAllStringFunc(text, func(token string) string {
		for _, ref := range emoji {
			if ref.Id.String() == token[2:len(token)-1] {
				return ":" + ref.Name + ":"
			}
		}
		return token
	})
}
