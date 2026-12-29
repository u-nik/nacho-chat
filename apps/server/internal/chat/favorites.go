package chat

import (
	"context"
	"fmt"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// SetFavorite marks a conversation as a favorite of the member, or takes the star back (docs/specification.md 3.24).
// It is part of their membership in the conversation, like the notification level: nobody else sees it, and only their
// own tabs hear of it. The same state again changes nothing, and nobody hears of it.
func (s *Service) SetFavorite(ctx context.Context, accountID, spaceID, conversationID uuid.UUID, favorite bool) error {
	return s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		// Whoever is being removed from the space loses their stars (MemberLeft), one of this moment included.
		if err := lockOwnMember(ctx, scope); err != nil {
			return err
		}
		_, own, err := find(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		if own == nil {
			return apierror.Forbidden()
		}
		if own.Favorite == favorite {
			return nil
		}
		changed, err := scope.Queries.SetFavorite(ctx, dbgen.SetFavoriteParams{
			SpaceID: spaceID, ConversationID: conversationID, MemberID: scope.Member.ID, Favorite: favorite,
		})
		if err != nil {
			return fmt.Errorf("set favorite: %w", err)
		}
		if changed == 0 {
			// Left the conversation between the two statements: there is nothing of theirs to mark.
			return apierror.NotFound()
		}
		scope.Emit(events.ToMember(spaceID, scope.Member.ID), openapi.ConversationChangedEvent{
			Type: openapi.ConversationChanged, SpaceId: spaceID, ConversationId: conversationID,
		})
		return nil
	})
}
