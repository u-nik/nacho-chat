package chat

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// A pin keeps a message of a conversation one click away for all its members (docs/specification.md 3.18).
// Pinning locks the conversation, under which the limit is counted as sending counts the sequence number,
// and then the message. It posts nothing and notifies nobody: the conversation hears the message changed.

// pinChange returns what the conversation hears about a pin that changed: who changed it, which way, and how
// many pins the conversation has now. The caller holds the conversation.
func pinChange(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID, added bool) (*openapi.PinChange, error) {
	count, err := scope.Queries.CountPins(ctx, dbgen.CountPinsParams{SpaceID: scope.Space.ID, ConversationID: conversationID})
	if err != nil {
		return nil, fmt.Errorf("count pins: %w", err)
	}
	return &openapi.PinChange{MemberId: scope.Member.ID, Added: added, PinCount: int(count)}, nil
}

// pin runs change on a message the acting member may pin or unpin and tells the conversation if it changed
// something. added says which way the change goes.
func (s *Service) pin(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID, added bool,
	change func(scope *tenant.Scope) (changed bool, err error)) (openapi.Message, error) {
	var result openapi.Message
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		conversation, err := writable(ctx, scope, conversationID)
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
		if err := checkPosting(ctx, scope, conversation, false); err != nil {
			return err
		}
		if err := notSelfDeleting(ctx, scope, message); err != nil {
			return err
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
			pin, err := pinChange(ctx, scope, conversationID, added)
			if err != nil {
				return err
			}
			return s.emitMessage(ctx, scope, openapi.MessageUpdated, result, messageChange{pin: pin})
		}
		return nil
	})
	return result, err
}

// PinMessage pins a message or a reply for everybody in its conversation. A message that is pinned already
// comes back as it is, with whoever pinned it first.
func (s *Service) PinMessage(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID) (openapi.Message, error) {
	return s.pin(ctx, who, spaceID, conversationID, messageID, true, func(scope *tenant.Scope) (bool, error) {
		pinned, err := scope.Queries.IsMessagePinned(ctx, dbgen.IsMessagePinnedParams{SpaceID: spaceID, MessageID: messageID})
		if err != nil {
			return false, fmt.Errorf("look up pin: %w", err)
		}
		if pinned {
			return false, nil
		}
		count, err := scope.Queries.CountPins(ctx, dbgen.CountPinsParams{SpaceID: spaceID, ConversationID: conversationID})
		if err != nil {
			return false, fmt.Errorf("count pins: %w", err)
		}
		if count >= MaxPinsPerConversation {
			return false, apierror.LimitReached("a conversation takes no more pins")
		}
		rows, err := scope.Queries.PinMessage(ctx, dbgen.PinMessageParams{
			SpaceID: spaceID, ConversationID: conversationID, MessageID: messageID, PinnedBy: scope.Member.ID,
		})
		if err != nil {
			return false, fmt.Errorf("store pin: %w", err)
		}
		return rows > 0, nil
	})
}

// UnpinMessage takes the pin off a message, whoever set it.
func (s *Service) UnpinMessage(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID) error {
	_, err := s.pin(ctx, who, spaceID, conversationID, messageID, false, func(scope *tenant.Scope) (bool, error) {
		rows, err := scope.Queries.UnpinMessage(ctx, dbgen.UnpinMessageParams{SpaceID: spaceID, MessageID: messageID})
		if err != nil {
			return false, fmt.Errorf("remove pin: %w", err)
		}
		return rows > 0, nil
	})
	return err
}

// unpinDeleted removes the pin of a message that is being deleted and returns what the conversation hears
// about it; nil if the message was not pinned. The caller holds the conversation.
func unpinDeleted(ctx context.Context, scope *tenant.Scope, message dbgen.Message) (*openapi.PinChange, error) {
	rows, err := scope.Queries.UnpinMessage(ctx, dbgen.UnpinMessageParams{SpaceID: message.SpaceID, MessageID: message.ID})
	if err != nil {
		return nil, fmt.Errorf("remove pin: %w", err)
	}
	if rows == 0 {
		return nil, nil
	}
	return pinChange(ctx, scope, message.ConversationID, false)
}

// pinCounts returns how many messages each of the conversations has pinned. A conversation without a pin
// is not in the result.
func pinCounts(ctx context.Context, queries *dbgen.Queries, spaceID uuid.UUID, conversationIDs []uuid.UUID) (map[uuid.UUID]int64, error) {
	counts := map[uuid.UUID]int64{}
	if len(conversationIDs) == 0 {
		return counts, nil
	}
	rows, err := queries.CountPinsOfConversations(ctx, dbgen.CountPinsOfConversationsParams{SpaceID: spaceID, ConversationIds: conversationIDs})
	if err != nil {
		return nil, fmt.Errorf("count pins: %w", err)
	}
	for _, row := range rows {
		counts[row.ConversationID] = row.Pins
	}
	return counts, nil
}

type pinCursor struct {
	At time.Time `json:"t"`
	ID uuid.UUID `json:"i"`
}

// ListPins returns a page of the pinned messages and replies of a conversation, the newest pin first, each
// as the history shows it.
func (s *Service) ListPins(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID, cursor *string, limit *int) (openapi.PinList, error) {
	var list openapi.PinList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	// Before everything: later than any pin, behind any id.
	position := pinCursor{At: time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC), ID: uuid.Max}
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	// PostgreSQL takes no year beyond its range; a cursor the server handed out never has one.
	if year := position.At.Year(); year < 1 || year > 9999 {
		return list, page.InvalidCursor()
	}
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.PinList{Items: []openapi.Message{}}
		if _, err := readable(ctx, scope, conversationID); err != nil {
			return err
		}
		rows, err := scope.Queries.ListPinnedMessages(ctx, dbgen.ListPinnedMessagesParams{
			SpaceID: spaceID, ConversationID: conversationID, BeforeAt: position.At, BeforeID: position.ID, MaxRows: int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list pins: %w", err)
		}
		rows, more := page.Next(rows, size)
		messages := make([]dbgen.Message, 0, len(rows))
		for _, row := range rows {
			messages = append(messages, row.Message)
		}
		if list.Items, err = s.present(ctx, scope, messages); err != nil {
			return err
		}
		if more {
			last := rows[len(rows)-1]
			if list.NextCursor, err = page.Encode(pinCursor{At: last.PinnedAt, ID: last.Message.ID}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}
