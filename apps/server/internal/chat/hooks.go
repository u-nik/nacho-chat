package chat

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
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
	// Actor is the member whose doing the change is, for the audit log.
	Actor uuid.UUID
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

// MemberJoining locks the default channels before anything else of somebody who enters the space is
// locked: conversations come before members and invitations (AGENTS.md), and MemberJoined finds the
// channels as they are here.
func (s *Service) MemberJoining(ctx context.Context, change Change) error {
	if _, err := change.Queries.ListDefaultConversations(ctx, change.SpaceID); err != nil {
		return fmt.Errorf("lock default channels: %w", err)
	}
	return nil
}

// MemberJoined puts somebody who enters the space, for the first time or again, into its default
// channels. Nobody is told channel by channel: the space hears that its members have changed, and a
// channel everybody is in would tell it the same once more.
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
		// The bots of a channel hear of each who comes, though the browsers do not (docs/specification.md 3.26).
		if added {
			membersMoved(change.Outbox, change.SpaceID, channel.ID, change.Actor, tenant.MemberJoined, memberID)
		}
	}
	return nil
}

// MemberLeaving locks the channels of somebody who is about to leave the space or to be removed from it,
// before the member is locked: conversations come before members (AGENTS.md). Whoever writes in one of
// them right now is done first, instead of the two waiting for each other.
func (s *Service) MemberLeaving(ctx context.Context, change Change, memberID uuid.UUID) error {
	_, err := change.Queries.LockChannelsOfMember(ctx, dbgen.LockChannelsOfMemberParams{SpaceID: change.SpaceID, MemberID: memberID})
	if err != nil {
		return fmt.Errorf("lock channels of member: %w", err)
	}
	return nil
}

// MemberLeft takes somebody who leaves the space or is removed from it out of its channels; MemberLeaving
// has locked them. Direct conversations keep their participants: what was said between people stays
// between them, and whoever comes back finds it. A private channel that is empty now is deleted
// (RemoveConversationMember), unless it already is and waits for its purge: it goes once, with whoever
// deleted it on record. Nobody is told channel by channel, as in MemberJoined. Threads the member
// followed and their notifications go (ForgetMember).
func (s *Service) MemberLeft(ctx context.Context, change Change, memberID uuid.UUID) error {
	if err := s.ForgetMember(ctx, change, memberID); err != nil {
		return err
	}
	left, err := change.Queries.RemoveMemberFromChannels(ctx, dbgen.RemoveMemberFromChannelsParams{SpaceID: change.SpaceID, MemberID: memberID})
	if err != nil {
		return fmt.Errorf("remove member from channels: %w", err)
	}
	if len(left) == 0 {
		return nil
	}
	for _, conversationID := range left {
		membersMoved(change.Outbox, change.SpaceID, conversationID, change.Actor, tenant.MemberLeft, memberID)
	}
	channels, err := change.Queries.DecrementConversationMemberCounts(ctx, dbgen.DecrementConversationMemberCountsParams{SpaceID: change.SpaceID, Ids: left})
	if err != nil {
		return fmt.Errorf("count members of channels: %w", err)
	}
	for _, channel := range channels {
		if channel.Kind != kindPrivate || channel.MemberCount > 0 || channel.DeletedAt != nil {
			continue
		}
		if err := s.discard(ctx, change.Tx, change.Queries, change.Outbox, change.SpaceID, channel.ID); err != nil {
			return err
		}
		err := audit.Record(ctx, change.Queries, change.SpaceID, audit.Event{
			Action:     audit.ChannelDeleted,
			Actor:      change.Actor,
			TargetType: audit.TargetConversation,
			Target:     channel.ID,
			Data:       map[string]any{"reason": "empty"},
		})
		if err != nil {
			return err
		}
	}
	return nil
}

// ForgetMember removes what only the member saw of the space: the threads they followed, their
// notifications, their scheduled messages with the files of those, their channel groups and their collapsed
// sections of the sidebar. Whoever leaves a single channel loses the threads and notifications there
// (forgetChannel) and the channel's place in a group, and keeps the scheduled messages; whoever leaves the space
// has nothing to come back to, a new membership starts afresh, and nothing is sent in their name any more.
func (s *Service) ForgetMember(ctx context.Context, change Change, memberID uuid.UUID) error {
	// The scheduled messages before the threads: sending one of them as a reply locks it first and then the
	// author's thread.
	if err := forgetScheduled(ctx, change.Queries, change.SpaceID, memberID); err != nil {
		return err
	}
	err := change.Queries.DeleteThreadSubscriptionsOfMember(ctx, dbgen.DeleteThreadSubscriptionsOfMemberParams{SpaceID: change.SpaceID, MemberID: memberID})
	if err != nil {
		return fmt.Errorf("forget threads of member: %w", err)
	}
	err = change.Queries.DeleteNotificationsOfMember(ctx, dbgen.DeleteNotificationsOfMemberParams{SpaceID: change.SpaceID, MemberID: memberID})
	if err != nil {
		return fmt.Errorf("forget notifications of member: %w", err)
	}
	return forgetChannelGroups(ctx, change.Queries, change.SpaceID, memberID)
}
