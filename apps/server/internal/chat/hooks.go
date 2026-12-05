package chat

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// Change is a change to the members of a space that its conversations follow: it happens in the
// transaction of that change, which is bound to the space and, except for a space that is being created,
// holds its lock.
type Change struct {
	Tx      pgx.Tx
	Queries *dbgen.Queries
	Outbox  *tenant.Outbox
	SpaceID uuid.UUID
}

// mainChannelName is what the first channel of a space is called, in the language of whoever creates it.
func mainChannelName(language string) string {
	if language == locale.German {
		return "allgemein"
	}
	return "general"
}

// SpaceCreated gives a new space its main channel, with the first owner in it.
func (s *Service) SpaceCreated(ctx context.Context, change Change, ownerID uuid.UUID, language string) error {
	id, err := uuid.NewV7()
	if err != nil {
		return err
	}
	name := mainChannelName(language)
	conversation, err := change.Queries.CreateConversation(ctx, dbgen.CreateConversationParams{
		SpaceID:   change.SpaceID,
		ID:        id,
		Kind:      kindPublic,
		Name:      &name,
		IsDefault: true,
		IsMain:    true,
		CreatedBy: &ownerID,
	})
	if err != nil {
		return fmt.Errorf("create main channel: %w", err)
	}
	_, err = addMember(ctx, change.Queries, &conversation, ownerID)
	return err
}

// MemberJoined puts somebody who enters the space, for the first time or again, into its default
// channels.
func (s *Service) MemberJoined(ctx context.Context, change Change, memberID uuid.UUID) error {
	defaults, err := change.Queries.ListDefaultConversations(ctx, change.SpaceID)
	if err != nil {
		return fmt.Errorf("list default channels: %w", err)
	}
	for _, channel := range defaults {
		conversation := dbgen.Conversation{SpaceID: change.SpaceID, ID: channel.ID, Kind: kindPublic, LastSeq: channel.LastSeq}
		added, err := addMember(ctx, change.Queries, &conversation, memberID)
		if err != nil {
			return err
		}
		if added {
			conversationChanged(change.Outbox, conversation, false)
		}
	}
	return nil
}

// MemberLeft takes somebody who leaves the space or is removed from it out of its channels. Direct
// conversations keep their participants: what was said between people stays between them, and whoever
// comes back finds it. A private channel that is empty now is deleted (RemoveConversationMember).
func (s *Service) MemberLeft(ctx context.Context, change Change, memberID uuid.UUID) error {
	left, err := change.Queries.RemoveMemberFromChannels(ctx, dbgen.RemoveMemberFromChannelsParams{SpaceID: change.SpaceID, MemberID: memberID})
	if err != nil {
		return fmt.Errorf("remove member from channels: %w", err)
	}
	if len(left) == 0 {
		return nil
	}
	channels, err := change.Queries.DecrementConversationMemberCounts(ctx, dbgen.DecrementConversationMemberCountsParams{SpaceID: change.SpaceID, Ids: left})
	if err != nil {
		return fmt.Errorf("count members of channels: %w", err)
	}
	for _, channel := range channels {
		if channel.Kind == kindPrivate && channel.MemberCount == 0 {
			if err := s.discard(ctx, change.Tx, change.Queries, change.SpaceID, channel.ID); err != nil {
				return err
			}
		}
		conversationChanged(change.Outbox, dbgen.Conversation{SpaceID: change.SpaceID, ID: channel.ID, Kind: channel.Kind}, false)
	}
	return nil
}
