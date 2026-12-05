package chat

import (
	"context"
	"errors"
	"fmt"
	"math"
	"slices"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

func (s *Service) messageView(scope *tenant.Scope, message dbgen.Message, author openapi.MemberRef) openapi.Message {
	return openapi.Message{
		Id:             message.ID,
		ConversationId: message.ConversationID,
		Seq:            message.Seq,
		ClientId:       message.ClientID,
		Author:         author,
		Body:           message.Body,
		EditedAt:       message.EditedAt,
		DeletedAt:      message.DeletedAt,
		CreatedAt:      message.CreatedAt,
		Permalink:      s.public.Message(scope.Space.Slug, message.ConversationID.String(), message.ID.String()),
	}
}

// authorsOf returns the members who wrote the messages, as they are shown next to them.
func authorsOf(ctx context.Context, scope *tenant.Scope, messages []dbgen.Message) (map[uuid.UUID]openapi.MemberRef, error) {
	var ids []uuid.UUID
	for _, message := range messages {
		if !slices.Contains(ids, message.AuthorID) {
			ids = append(ids, message.AuthorID)
		}
	}
	authors := map[uuid.UUID]openapi.MemberRef{}
	if len(ids) == 0 {
		return authors, nil
	}
	rows, err := scope.Queries.ListMemberRefs(ctx, dbgen.ListMemberRefsParams{SpaceID: scope.Space.ID, Ids: ids})
	if err != nil {
		return nil, fmt.Errorf("load authors: %w", err)
	}
	for _, row := range rows {
		authors[row.ID] = memberRef(row.ID, row.Name, row.Status)
	}
	return authors, nil
}

// show turns one stored message into what the API hands out.
func (s *Service) show(ctx context.Context, scope *tenant.Scope, message dbgen.Message) (openapi.Message, error) {
	authors, err := authorsOf(ctx, scope, []dbgen.Message{message})
	if err != nil {
		return openapi.Message{}, err
	}
	return s.messageView(scope, message, authors[message.AuthorID]), nil
}

// readable is find for what is said in a conversation: that is for its members only. A public channel
// shows itself to everybody in the space, its messages after joining.
func readable(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID) (dbgen.Conversation, error) {
	conversation, own, err := find(ctx, scope, conversationID)
	if err != nil {
		return conversation, err
	}
	if own == nil {
		return conversation, apierror.Forbidden()
	}
	return conversation, nil
}

// writable is readable for a change: the conversation stays as it is until the transaction ends, so that
// nothing is written into a channel while it is being archived.
func writable(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID) (dbgen.Conversation, error) {
	conversation, own, err := lock(ctx, scope, conversationID)
	if err != nil {
		return conversation, err
	}
	if own == nil {
		return conversation, apierror.Forbidden()
	}
	return conversation, nil
}

func invalidField(field, code string) error {
	return apierror.InvalidFields([]apierror.FieldError{{Field: field, Code: code}})
}

// ListMessages returns a page of what was said in a conversation, in the order it was said: the latest
// messages, those before a sequence number or those after one. Deleted messages stand in it without text.
func (s *Service) ListMessages(ctx context.Context, accountID, spaceID, conversationID uuid.UUID, before, after *int64, limit *int) (openapi.MessageList, error) {
	list := openapi.MessageList{Items: []openapi.Message{}}
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	switch {
	case before != nil && after != nil:
		return list, invalidField("after", apierror.FieldNotAllowed)
	case before != nil && *before < 1:
		return list, invalidField("before", apierror.FieldInvalid)
	case after != nil && *after < 0:
		return list, invalidField("after", apierror.FieldInvalid)
	}
	err = s.tenants.InSpace(ctx, accountID, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, err := readable(ctx, scope, conversationID); err != nil {
			return err
		}
		var messages []dbgen.Message
		if after != nil {
			messages, err = scope.Queries.ListMessagesAfter(ctx, dbgen.ListMessagesAfterParams{
				SpaceID: spaceID, ConversationID: conversationID, After: *after, MaxRows: int32(size),
			})
		} else {
			upTo := int64(math.MaxInt64)
			if before != nil {
				upTo = *before
			}
			messages, err = scope.Queries.ListMessagesBefore(ctx, dbgen.ListMessagesBeforeParams{
				SpaceID: spaceID, ConversationID: conversationID, Before: upTo, MaxRows: int32(size),
			})
			slices.Reverse(messages)
		}
		if err != nil {
			return fmt.Errorf("list messages: %w", err)
		}
		authors, err := authorsOf(ctx, scope, messages)
		if err != nil {
			return err
		}
		for _, message := range messages {
			list.Items = append(list.Items, s.messageView(scope, message, authors[message.AuthorID]))
		}
		return nil
	})
	return list, err
}

// CreateMessage says something in a conversation. clientId names the message for the client that sends
// it: the same one arriving again returns the message there is, and created is false.
func (s *Service) CreateMessage(ctx context.Context, accountID, spaceID, conversationID uuid.UUID, body openapi.MessageCreate) (openapi.Message, bool, error) {
	fields := &validate.Fields{}
	text := fields.Text("body", body.Body, 1, MaxMessageLength)
	if body.ClientId == uuid.Nil {
		fields.Add("clientId", apierror.FieldRequired)
	}
	if err := fields.Err(); err != nil {
		return openapi.Message{}, false, err
	}
	id, err := uuid.NewV7()
	if err != nil {
		return openapi.Message{}, false, err
	}

	var result openapi.Message
	var created bool
	err = s.tenants.InSpace(ctx, accountID, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		// The lock on the conversation puts its messages in a row: each gets the next sequence number, and
		// the same message sent twice at once is stored once.
		conversation, err := writable(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		sent, err := scope.Queries.GetMessageByClientID(ctx, dbgen.GetMessageByClientIDParams{
			SpaceID: spaceID, ConversationID: conversationID, AuthorID: scope.Member.ID, ClientID: body.ClientId,
		})
		if err == nil {
			result, err = s.show(ctx, scope, sent)
			return err
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("look up message of client: %w", err)
		}
		if conversation.ArchivedAt != nil {
			return apierror.ConversationArchived()
		}
		seq, err := scope.Queries.NextMessageSeq(ctx, dbgen.NextMessageSeqParams{SpaceID: spaceID, ID: conversationID})
		if err != nil {
			return fmt.Errorf("assign sequence number: %w", err)
		}
		message, err := scope.Queries.CreateMessage(ctx, dbgen.CreateMessageParams{
			SpaceID:        spaceID,
			ID:             id,
			ConversationID: conversationID,
			Seq:            seq,
			AuthorID:       scope.Member.ID,
			ClientID:       body.ClientId,
			Body:           text,
		})
		if err != nil {
			return fmt.Errorf("store message: %w", err)
		}
		// Whoever says something has read what came before.
		err = scope.Queries.SetLastReadSeq(ctx, dbgen.SetLastReadSeqParams{
			SpaceID: spaceID, ConversationID: conversationID, MemberID: scope.Member.ID, LastReadSeq: seq,
		})
		if err != nil {
			return fmt.Errorf("set read state: %w", err)
		}
		if result, err = s.show(ctx, scope, message); err != nil {
			return err
		}
		created = true
		emitMessage(scope, openapi.MessageCreated, result)
		return nil
	})
	return result, created, err
}

func emitMessage(scope *tenant.Scope, kind openapi.MessageEventType, message openapi.Message) {
	scope.Emit(events.ToConversation(scope.Space.ID, message.ConversationId), openapi.MessageEvent{
		Type: kind, SpaceId: scope.Space.ID, ConversationId: message.ConversationId, Message: message,
	})
}

// GetMessage returns one message. A deleted one is gone: only the history still shows where it stood.
func (s *Service) GetMessage(ctx context.Context, accountID, spaceID, conversationID, messageID uuid.UUID) (openapi.Message, error) {
	var result openapi.Message
	err := s.tenants.InSpace(ctx, accountID, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, err := readable(ctx, scope, conversationID); err != nil {
			return err
		}
		message, err := scope.Queries.GetMessage(ctx, dbgen.GetMessageParams{SpaceID: spaceID, ConversationID: conversationID, ID: messageID})
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && message.DeletedAt != nil) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load message: %w", err)
		}
		result, err = s.show(ctx, scope, message)
		return err
	})
	return result, err
}

// lockMessage returns a message for a change. The caller holds the lock of its conversation.
func lockMessage(ctx context.Context, scope *tenant.Scope, conversationID, messageID uuid.UUID) (dbgen.Message, error) {
	message, err := scope.Queries.LockMessage(ctx, dbgen.LockMessageParams{SpaceID: scope.Space.ID, ConversationID: conversationID, ID: messageID})
	if errors.Is(err, pgx.ErrNoRows) {
		return message, apierror.NotFound()
	}
	if err != nil {
		return message, fmt.Errorf("lock message: %w", err)
	}
	return message, nil
}

// UpdateMessage changes the text of a message of one's own.
func (s *Service) UpdateMessage(ctx context.Context, accountID, spaceID, conversationID, messageID uuid.UUID, body openapi.MessageUpdate) (openapi.Message, error) {
	fields := &validate.Fields{}
	text := fields.Text("body", body.Body, 1, MaxMessageLength)
	if err := fields.Err(); err != nil {
		return openapi.Message{}, err
	}
	var result openapi.Message
	err := s.tenants.InSpace(ctx, accountID, spaceID, tenant.Live, func(scope *tenant.Scope) error {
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
		if !scope.Member.CanEditMessage(message.AuthorID) {
			return apierror.Forbidden()
		}
		if conversation.ArchivedAt != nil {
			return apierror.ConversationArchived()
		}
		// Saving the text as it stands is no edit: the message keeps looking untouched and nobody hears of it.
		changed := message.Body != text
		if changed {
			message, err = scope.Queries.UpdateMessageBody(ctx, dbgen.UpdateMessageBodyParams{SpaceID: spaceID, ID: messageID, Body: text})
			if err != nil {
				return fmt.Errorf("update message: %w", err)
			}
		}
		if result, err = s.show(ctx, scope, message); err != nil {
			return err
		}
		if changed {
			emitMessage(scope, openapi.MessageUpdated, result)
		}
		return nil
	})
	return result, err
}

// DeleteMessage deletes a message: one's own, or anybody's for those who manage the space. The text is
// gone at once; the row stays without it, so that the sequence of the conversation keeps no gap.
func (s *Service) DeleteMessage(ctx context.Context, accountID, spaceID, conversationID, messageID uuid.UUID) error {
	return s.tenants.InSpace(ctx, accountID, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		conversation, err := writable(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		message, err := lockMessage(ctx, scope, conversationID, messageID)
		if err != nil {
			return err
		}
		if !scope.Member.CanDeleteMessage(message.AuthorID) {
			return apierror.Forbidden()
		}
		if message.DeletedAt != nil {
			return nil
		}
		if conversation.ArchivedAt != nil {
			return apierror.ConversationArchived()
		}
		deleted, err := scope.Queries.MarkMessageDeleted(ctx, dbgen.MarkMessageDeletedParams{SpaceID: spaceID, ID: messageID})
		if err != nil {
			return fmt.Errorf("delete message: %w", err)
		}
		if message.AuthorID != scope.Member.ID {
			err := audit.Record(ctx, scope.Queries, spaceID, audit.Event{
				Action:     audit.MessageDeleted,
				Actor:      scope.Member.ID,
				TargetType: audit.TargetMessage,
				Target:     messageID,
				Data:       map[string]any{"conversation": conversationID.String(), "author": message.AuthorID.String()},
			})
			if err != nil {
				return err
			}
		}
		shown, err := s.show(ctx, scope, deleted)
		if err != nil {
			return err
		}
		emitMessage(scope, openapi.MessageUpdated, shown)
		return nil
	})
}
