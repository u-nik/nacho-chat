package chat

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// What an incoming webhook needs of its channel (docs/specification.md 3.23). The webhooks belong to
// internal/spaces, next to the bots they post as; their channel, and what they post there through Send, are this
// package's.

// WebhookChannel is a channel an incoming webhook is being created for, locked in the transaction of whoever
// creates it (LockWebhookChannel).
type WebhookChannel struct {
	conversation dbgen.Conversation
}

// ID is the channel's.
func (c WebhookChannel) ID() uuid.UUID {
	return c.conversation.ID
}

// Open is conversation_archived for an archived channel: it takes no new webhook.
func (c WebhookChannel) Open() error {
	if c.conversation.ArchivedAt != nil {
		return apierror.ConversationArchived()
	}
	return nil
}

// LockWebhookChannel locks the channel a webhook is created for and checks that whoever creates it may let the
// webhook's bot in: a channel they see and may add others to. A direct message takes no webhook. The caller holds
// the lock of the space and locks the bot after this, as a member comes after its conversation.
func LockWebhookChannel(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID) (WebhookChannel, error) {
	conversation, own, err := lock(ctx, scope, conversationID)
	if err != nil {
		return WebhookChannel{}, err
	}
	if !isChannel(conversation) || !scope.Member.CanAddToChannel(own != nil, conversation.Kind == kindPublic) {
		return WebhookChannel{}, apierror.Forbidden()
	}
	return WebhookChannel{conversation: conversation}, nil
}

// LetBotIn puts the bot of a new webhook into its channel, as adding it by hand does, unless it is there already.
func LetBotIn(ctx context.Context, scope *tenant.Scope, channel WebhookChannel, botID uuid.UUID) error {
	conversation := channel.conversation
	existing, err := membershipOf(ctx, scope.Queries, scope.Space.ID, conversation.ID, botID)
	if err != nil || existing != nil {
		return err
	}
	if err := forgetChannel(ctx, scope.Queries, scope.Space.ID, conversation.ID, botID); err != nil {
		return err
	}
	added, err := addMember(ctx, scope.Queries, &conversation, botID)
	if err != nil || !added {
		return err
	}
	if err := recordChannel(ctx, scope, audit.ChannelMemberAdded, conversation.ID, map[string]any{"member": botID.String()}); err != nil {
		return err
	}
	membersMoved(scope.Outbox, scope.Space.ID, conversation.ID, scope.Member.ID, tenant.MemberJoined, botID)
	conversationMembersChanged(scope.Outbox, conversation)
	conversationsChanged(scope.Outbox, scope.Space.ID, botID)
	return nil
}

// MemberRefs shows members of the space as a message shows its author: by name and picture, as a person or a bot,
// and whether they are still there. An id nobody answers to is missing from the result.
func MemberRefs(ctx context.Context, scope *tenant.Scope, ids []uuid.UUID) (map[uuid.UUID]openapi.MemberRef, error) {
	refs := make(map[uuid.UUID]openapi.MemberRef, len(ids))
	if len(ids) == 0 {
		return refs, nil
	}
	rows, err := scope.Queries.ListMemberRefs(ctx, dbgen.ListMemberRefsParams{SpaceID: scope.Space.ID, Ids: ids})
	if err != nil {
		return nil, fmt.Errorf("load members: %w", err)
	}
	for _, row := range rows {
		refs[row.ID] = memberRef(scope.Space.ID, row.ID, row.Kind, row.Name, row.Status, row.AvatarID)
	}
	return refs, nil
}

// What a call of an event subscription needs of a conversation (docs/specification.md 3.25). The subscriptions
// belong to internal/spaces, next to the bots they tell; whether a bot may read what a call is about, and the
// message as it reads it, are this package's. Both take the bot's own transaction (InSpace as the bot): the check is
// made when the call is made, not when it was queued.

// BelongsTo reports whether the acting member belongs to the conversation, and it is not deleted.
func BelongsTo(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID) (bool, error) {
	_, err := readable(ctx, scope, conversationID)
	var refused *apierror.Error
	if errors.As(err, &refused) {
		return false, nil
	}
	return err == nil, err
}

// EventMessage returns a message of a conversation the acting member belongs to, as the API shows it to them; a
// deleted one as the history shows it, without its text. not_found if the member does not belong to the
// conversation or the message is not in it.
func (s *Service) EventMessage(ctx context.Context, scope *tenant.Scope, conversationID, messageID uuid.UUID) (openapi.Message, error) {
	belongs, err := BelongsTo(ctx, scope, conversationID)
	if err != nil {
		return openapi.Message{}, err
	}
	if !belongs {
		return openapi.Message{}, apierror.NotFound()
	}
	message, err := scope.Queries.GetMessage(ctx, dbgen.GetMessageParams{SpaceID: scope.Space.ID, ConversationID: conversationID, ID: messageID})
	if errors.Is(err, pgx.ErrNoRows) {
		return openapi.Message{}, apierror.NotFound()
	}
	if err != nil {
		return openapi.Message{}, fmt.Errorf("load message: %w", err)
	}
	return s.show(ctx, scope, message)
}
