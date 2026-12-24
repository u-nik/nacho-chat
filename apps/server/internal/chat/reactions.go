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
//
// Two spellings of an emoji, with and without a variation selector, are one reaction: they share a key
// (validate.EmojiKey), and the message carries the emoji under the spelling that arrived first for it, until
// the last reaction with the key is gone.

// react runs change on a message the acting member may react to and tells the conversation if it changed
// something. change gets the key of the emoji and returns the spelling the message carries it under; added
// says which way the change goes. What it refuses, a workflow that reacts tells apart (docs/specification.md 3.25):
// a conversation the member does not belong to (Refusal: no_access), an archived one (archived), and a message
// that does not exist or is deleted (ErrMessageGone); for a request, each stays the error it is.
func (s *Service) react(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID, emoji string, added bool,
	change func(scope *tenant.Scope, key string) (spelling string, changed bool, err error)) (openapi.Message, error) {
	if _, custom := customEmojiOf(emoji); !custom && !validate.IsEmoji(emoji) {
		return openapi.Message{}, invalidField("emoji", apierror.FieldInvalid)
	}
	var result openapi.Message
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		result = openapi.Message{}
		conversation, err := readable(ctx, scope, conversationID)
		if err != nil {
			return refusedAs(openapi.ScheduledMessageFailureNoAccess, err)
		}
		message, err := lockMessage(ctx, scope, conversationID, messageID)
		if isNotFound(err) || (err == nil && message.DeletedAt != nil) {
			return messageGone()
		}
		if err != nil {
			return err
		}
		if conversation.ArchivedAt != nil {
			return refusedAs(openapi.ScheduledMessageFailureArchived, apierror.ConversationArchived())
		}
		// Reactions from before the key, or from a pod of the release before, are merged first, as the job
		// reaction_keys would: what follows then leaves the same rows whether or not the job has been here.
		// Without that, taking back the reaction that set the spelling would hand the spelling on to
		// whoever is left only after the job.
		unkeyed, err := scope.Queries.HasUnkeyedReactions(ctx, dbgen.HasUnkeyedReactionsParams{SpaceID: spaceID, MessageID: messageID})
		if err != nil {
			return fmt.Errorf("look for reactions without a key: %w", err)
		}
		if unkeyed {
			if err := mergeReactions(ctx, scope.Queries, spaceID, []uuid.UUID{messageID}); err != nil {
				return err
			}
		}
		spelling, changed, err := change(scope, validate.EmojiKey(emoji))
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
			occurred := tenant.ReactionRemoved
			if added {
				occurred = tenant.ReactionAdded
			}
			if err := s.emitMessage(ctx, scope, openapi.MessageUpdated, result, messageChange{
				reaction: &openapi.ReactionChange{Emoji: spelling, MemberId: scope.Member.ID, Added: added}, occurred: occurred,
			}); err != nil {
				return err
			}
		}
		return nil
	})
	return result, err
}

// spellingOf returns the spelling under which the locked message carries the emoji with this key, and
// whether it carries it at all.
func spellingOf(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID, key string) (string, bool, error) {
	spelling, err := scope.Queries.GetReactionSpelling(ctx, dbgen.GetReactionSpellingParams{SpaceID: scope.Space.ID, MessageID: messageID, EmojiKey: key})
	if isNoRows(err) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("look up emoji on message: %w", err)
	}
	return spelling, true, nil
}

// AddReaction puts an emoji of the acting member on a message. Whoever has reacted that way already, under
// whichever spelling, gets the message as it is. An emoji of the space is a reaction only while the space has it:
// the token of a removed emoji, or of an emoji of another space, is refused like anything that is no emoji.
func (s *Service) AddReaction(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID, emoji string) (openapi.Message, error) {
	return s.react(ctx, who, spaceID, conversationID, messageID, emoji, true, func(scope *tenant.Scope, key string) (string, bool, error) {
		if custom, ok := customEmojiOf(emoji); ok {
			live, err := scope.Queries.IsLiveCustomEmoji(ctx, dbgen.IsLiveCustomEmojiParams{SpaceID: spaceID, ID: custom})
			if err != nil {
				return "", false, fmt.Errorf("look up emoji of the space: %w", err)
			}
			if !live {
				return "", false, invalidField("emoji", apierror.FieldInvalid)
			}
			// A removal that commits between the check and here does not take the reaction back: the use is noted all the
			// same, so that the reaction keeps showing the emoji and emoji_cleanup keeps it.
			err = scope.Queries.AddCustomEmojiUse(ctx, dbgen.AddCustomEmojiUseParams{SpaceID: spaceID, EmojiID: custom, MessageID: messageID})
			if err != nil {
				return "", false, fmt.Errorf("note emoji of reaction: %w", err)
			}
		}
		spelling, known, err := spellingOf(ctx, scope, messageID, key)
		if err != nil {
			return "", false, err
		}
		if !known {
			distinct, err := scope.Queries.CountReactionEmoji(ctx, dbgen.CountReactionEmojiParams{SpaceID: spaceID, MessageID: messageID})
			if err != nil {
				return "", false, fmt.Errorf("count emoji on message: %w", err)
			}
			if distinct >= MaxReactionsPerMessage {
				return "", false, apierror.LimitReached("a message takes no more different emoji")
			}
			spelling = emoji
		}
		rows, err := scope.Queries.AddReaction(ctx, dbgen.AddReactionParams{
			SpaceID: spaceID, MessageID: messageID, Emoji: spelling, EmojiKey: key, MemberID: scope.Member.ID,
		})
		if err != nil {
			return "", false, fmt.Errorf("store reaction: %w", err)
		}
		return spelling, rows > 0, nil
	})
}

// RemoveReaction takes an emoji of the acting member off a message, whichever spelling it names.
func (s *Service) RemoveReaction(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID, emoji string) error {
	_, err := s.react(ctx, who, spaceID, conversationID, messageID, emoji, false, func(scope *tenant.Scope, key string) (string, bool, error) {
		// Read before the row goes: the last reaction with an emoji takes its spelling with it.
		spelling, known, err := spellingOf(ctx, scope, messageID, key)
		if err != nil || !known {
			return "", false, err
		}
		rows, err := scope.Queries.RemoveReaction(ctx, dbgen.RemoveReactionParams{
			SpaceID: spaceID, MessageID: messageID, EmojiKey: key, MemberID: scope.Member.ID,
		})
		if err != nil {
			return "", false, fmt.Errorf("remove reaction: %w", err)
		}
		return spelling, rows > 0, nil
	})
	return err
}

// reactionCursor goes by the key of the emoji, not by its spelling: the spelling a message shows can change
// between two pages, the key cannot.
type reactionCursor struct {
	At     time.Time `json:"t"`
	Member uuid.UUID `json:"m"`
	Key    string    `json:"e"`
}

// ListReactions returns a page of who reacted to a message and how, in the order they did.
func (s *Service) ListReactions(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID, cursor *string, limit *int) (openapi.ReactionList, error) {
	var list openapi.ReactionList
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
	if year := position.At.Year(); strings.ContainsRune(position.Key, 0) || year < 1 || year > 9999 {
		return list, page.InvalidCursor()
	}
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.ReactionList{Items: []openapi.MemberReaction{}}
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
			AfterAt: position.At, AfterMember: position.Member, AfterKey: position.Key,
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
				Emoji: row.Emoji, Member: memberRef(spaceID, row.ID, row.Kind, row.Name, row.Status, row.Role, avatar, row.ExternalSpace), CreatedAt: row.CreatedAt,
			})
		}
		if more {
			last := rows[len(rows)-1]
			if list.NextCursor, err = page.Encode(reactionCursor{At: last.CreatedAt, Member: last.ID, Key: last.EmojiKey}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}
