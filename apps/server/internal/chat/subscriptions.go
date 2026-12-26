package chat

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// What a call of an event subscription needs of a conversation (docs/specification.md 3.26). The subscriptions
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
// conversation or the message is not in it. It goes to an address outside the space, and the status its author gave
// themselves stays within (docs/specification.md 3.13).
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
	shown, err := s.show(ctx, scope, message)
	if err != nil {
		return openapi.Message{}, err
	}
	shown.Author.CustomStatus = nil
	return shown, nil
}
