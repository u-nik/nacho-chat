package chat

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// A reaction is one emoji of one member on a message (docs/specification.md 3.9). Reacting locks the
// message alone, not its conversation: a channel in which many react at once keeps taking messages.

// react runs change on a message the acting member may react to and tells the conversation if it changed
// something. added says which way the change goes.
func (s *Service) react(ctx context.Context, accountID, spaceID, conversationID, messageID uuid.UUID, emoji string, added bool,
	change func(scope *tenant.Scope) (changed bool, err error)) (openapi.Message, error) {
	if !validate.IsEmoji(emoji) {
		return openapi.Message{}, invalidField("emoji", apierror.FieldInvalid)
	}
	var result openapi.Message
	err := s.tenants.InSpace(ctx, accountID, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		conversation, err := readable(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		message, err := lockMessage(ctx, scope, conversationID, messageID)
		if err != nil {
			return err
		}
		if message.DeletedAt != nil {
			return apierror.NotFound()
		}
		if conversation.ArchivedAt != nil {
			return apierror.ConversationArchived()
		}
		changed, err := change(scope)
		if err != nil {
			return err
		}
		if changed {
			if message, err = scope.Queries.TouchMessage(ctx, dbgen.TouchMessageParams{SpaceID: spaceID, ID: messageID}); err != nil {
				return fmt.Errorf("count change of message: %w", err)
			}
		}
		if result, err = s.show(ctx, scope, message); err != nil {
			return err
		}
		if changed {
			if err := emitMessage(ctx, scope, openapi.MessageUpdated, result, &openapi.ReactionChange{Emoji: emoji, MemberId: scope.Member.ID, Added: added}); err != nil {
				return err
			}
		}
		return nil
	})
	return result, err
}

// AddReaction puts an emoji of the acting member on a message. Whoever has reacted that way already gets
// the message as it is.
func (s *Service) AddReaction(ctx context.Context, accountID, spaceID, conversationID, messageID uuid.UUID, emoji string) (openapi.Message, error) {
	return s.react(ctx, accountID, spaceID, conversationID, messageID, emoji, true, func(scope *tenant.Scope) (bool, error) {
		known, err := scope.Queries.HasReactionEmoji(ctx, dbgen.HasReactionEmojiParams{SpaceID: spaceID, MessageID: messageID, Emoji: emoji})
		if err != nil {
			return false, fmt.Errorf("look up emoji on message: %w", err)
		}
		if !known {
			distinct, err := scope.Queries.CountReactionEmoji(ctx, dbgen.CountReactionEmojiParams{SpaceID: spaceID, MessageID: messageID})
			if err != nil {
				return false, fmt.Errorf("count emoji on message: %w", err)
			}
			if distinct >= MaxReactionsPerMessage {
				return false, apierror.LimitReached("a message takes no more different emoji")
			}
		}
		rows, err := scope.Queries.AddReaction(ctx, dbgen.AddReactionParams{
			SpaceID: spaceID, MessageID: messageID, Emoji: emoji, MemberID: scope.Member.ID,
		})
		if err != nil {
			return false, fmt.Errorf("store reaction: %w", err)
		}
		return rows > 0, nil
	})
}

// RemoveReaction takes an emoji of the acting member off a message.
func (s *Service) RemoveReaction(ctx context.Context, accountID, spaceID, conversationID, messageID uuid.UUID, emoji string) error {
	_, err := s.react(ctx, accountID, spaceID, conversationID, messageID, emoji, false, func(scope *tenant.Scope) (bool, error) {
		rows, err := scope.Queries.RemoveReaction(ctx, dbgen.RemoveReactionParams{
			SpaceID: spaceID, MessageID: messageID, Emoji: emoji, MemberID: scope.Member.ID,
		})
		if err != nil {
			return false, fmt.Errorf("remove reaction: %w", err)
		}
		return rows > 0, nil
	})
	return err
}

type reactionCursor struct {
	At     time.Time `json:"t"`
	Member uuid.UUID `json:"m"`
	Emoji  string    `json:"e"`
}

// ListReactions returns a page of who reacted to a message and how, in the order they did.
func (s *Service) ListReactions(ctx context.Context, accountID, spaceID, conversationID, messageID uuid.UUID, cursor *string, limit *int) (openapi.ReactionList, error) {
	list := openapi.ReactionList{Items: []openapi.MemberReaction{}}
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	var position reactionCursor
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	// PostgreSQL takes neither text with a zero byte nor a year beyond its range; a cursor the server
	// handed out has neither.
	if year := position.At.Year(); strings.ContainsRune(position.Emoji, 0) || year < 1 || year > 9999 {
		return list, page.InvalidCursor()
	}
	err = s.tenants.InSpace(ctx, accountID, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, err := readable(ctx, scope, conversationID); err != nil {
			return err
		}
		message, err := scope.Queries.GetMessage(ctx, dbgen.GetMessageParams{SpaceID: spaceID, ConversationID: conversationID, ID: messageID})
		if isNoRows(err) || (err == nil && message.DeletedAt != nil) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load message: %w", err)
		}
		rows, err := scope.Queries.ListReactions(ctx, dbgen.ListReactionsParams{
			SpaceID: spaceID, MessageID: messageID,
			AfterAt: position.At, AfterMember: position.Member, AfterEmoji: position.Emoji,
			MaxRows: int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list reactions: %w", err)
		}
		rows, more := page.Next(rows, size)
		reactors := make([]uuid.UUID, 0, len(rows))
		for _, row := range rows {
			reactors = append(reactors, row.ID)
		}
		seen, err := seenMembers(ctx, scope, reactors)
		if err != nil {
			return err
		}
		for _, row := range rows {
			avatar := row.AvatarID
			if !seen[row.ID] {
				// As in the history: a guest gets no picture of a member they do not see.
				avatar = nil
			}
			list.Items = append(list.Items, openapi.MemberReaction{
				Emoji: row.Emoji, Member: memberRef(spaceID, row.ID, row.Name, row.Status, row.Role, avatar), CreatedAt: row.CreatedAt,
			})
		}
		if more {
			last := rows[len(rows)-1]
			if list.NextCursor, err = page.Encode(reactionCursor{At: last.CreatedAt, Member: last.ID, Emoji: last.Emoji}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}
