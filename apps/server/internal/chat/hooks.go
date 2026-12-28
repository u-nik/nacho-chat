package chat

import (
	"context"
	"fmt"
	"slices"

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

// SpaceCreated gives a new space its main channel, with the first owner in it, and the owner their own conversation
// (openOwnChat).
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
	if _, err = addMember(ctx, change.Queries, &conversation, ownerID); err != nil {
		return err
	}
	return openOwnChat(ctx, change.Queries, change.SpaceID, ownerID)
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
// channels and gives them their own conversation (openOwnChat). Nobody is told channel by channel: the space hears
// that its members have changed, and a channel everybody is in would tell it the same once more.
func (s *Service) MemberJoined(ctx context.Context, change Change, memberID uuid.UUID) error {
	if err := openOwnChat(ctx, change.Queries, change.SpaceID, memberID); err != nil {
		return err
	}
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
		// A default channel that is shared shows the newcomer in the other space's copy as well.
		if err := s.sharedMembersChanged(ctx, change.Tx, change.Queries, change.SpaceID, channel.ID); err != nil {
			return err
		}
		// The bots of a channel hear of each who comes, though the browsers do not (docs/specification.md 3.26).
		if added {
			membersMoved(change.Outbox, change.SpaceID, channel.ID, change.Actor, tenant.MemberJoined, memberID)
		}
	}
	return nil
}

// GuestChannels are the channels an invitation puts a guest into, as InvitedJoining has locked them.
type GuestChannels []dbgen.LockChannelsOfNewcomerRow

// InvitedJoining locks the channels of whoever enters the space through an invitation, as MemberJoining does: the
// default channels, which a member is put into (MemberJoined), and those of the invitation, which a guest is
// (GuestJoined). It returns the latter; deleted and archived channels and the main channel are left out, nobody joins
// them as a guest. The caller holds the lock of the space, under which neither of them changes.
func (s *Service) InvitedJoining(ctx context.Context, change Change, invitationID uuid.UUID) (GuestChannels, error) {
	channels, err := change.Queries.LockChannelsOfNewcomer(ctx, dbgen.LockChannelsOfNewcomerParams{SpaceID: change.SpaceID, InvitationID: invitationID})
	if err != nil {
		return nil, fmt.Errorf("lock channels of newcomer: %w", err)
	}
	return slices.DeleteFunc(channels, func(channel dbgen.LockChannelsOfNewcomerRow) bool { return !channel.Invited }), nil
}

// GuestJoined puts a guest who enters the space into the channels of their invitation, and into nothing
// else but their own conversation (openOwnChat). As in MemberJoined, nobody is told channel by channel: the
// space hears that its members have changed, and the guests who now share a channel with the newcomer hear
// it on their own subject. The bots of a channel hear of each who comes (docs/specification.md 3.26).
func (s *Service) GuestJoined(ctx context.Context, change Change, memberID uuid.UUID, channels GuestChannels) error {
	if err := openOwnChat(ctx, change.Queries, change.SpaceID, memberID); err != nil {
		return err
	}
	for _, channel := range channels {
		conversation := dbgen.Conversation{SpaceID: change.SpaceID, ID: channel.ID, Kind: channel.Kind, LastSeq: channel.LastSeq}
		added, err := addMember(ctx, change.Queries, &conversation, memberID)
		if err != nil {
			return err
		}
		if err := s.sharedMembersChanged(ctx, change.Tx, change.Queries, change.SpaceID, channel.ID); err != nil {
			return err
		}
		if added {
			membersMoved(change.Outbox, change.SpaceID, channel.ID, change.Actor, tenant.MemberJoined, memberID)
		}
	}
	return nil
}

// BecomingGuest locks the main channel before the member who is about to become a guest is locked:
// conversations come before members (AGENTS.md).
func (s *Service) BecomingGuest(ctx context.Context, change Change) error {
	if _, err := change.Queries.GetMainConversation(ctx, change.SpaceID); err != nil && !isNoRows(err) {
		return fmt.Errorf("lock main channel: %w", err)
	}
	return nil
}

// BecameGuest takes a member who has become a guest out of the main channel, which has no guests
// (docs/specification.md 3.5); BecomingGuest has locked it. Every other conversation stays theirs. Their
// connections stop listening to the main channel first, then its members hear that one has gone, its bots
// as well (3.26).
func (s *Service) BecameGuest(ctx context.Context, change Change, memberID uuid.UUID) error {
	main, err := change.Queries.GetMainConversation(ctx, change.SpaceID)
	if isNoRows(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("load main channel: %w", err)
	}
	// As for whoever leaves a channel: the threads they followed there and their notifications from it go, so
	// that a guest who becomes a member again starts afresh in it (forgetChannel).
	if err := s.forgetChannel(ctx, change.Tx, change.Queries, change.Outbox, change.SpaceID, main.ID, memberID); err != nil {
		return err
	}
	removed, err := change.Queries.RemoveConversationMember(ctx, dbgen.RemoveConversationMemberParams{
		SpaceID: change.SpaceID, ConversationID: main.ID, MemberID: memberID,
	})
	if err != nil {
		return fmt.Errorf("take guest out of main channel: %w", err)
	}
	conversationsChanged(change.Outbox, change.SpaceID, memberID)
	if removed == 0 {
		return nil
	}
	if err := countMembers(ctx, change.Queries, &main, -1); err != nil {
		return err
	}
	conversationMembersChanged(change.Outbox, main)
	membersMoved(change.Outbox, change.SpaceID, main.ID, change.Actor, tenant.MemberLeft, memberID)
	return nil
}

// BecameMember puts a guest who has become a member into the default channels, as if they had just
// joined the space (MemberJoined); MemberJoining has locked them. Their connections hear it last.
func (s *Service) BecameMember(ctx context.Context, change Change, memberID uuid.UUID) error {
	if err := s.MemberJoined(ctx, change, memberID); err != nil {
		return err
	}
	conversationsChanged(change.Outbox, change.SpaceID, memberID)
	return nil
}

// MemberLeaving locks the channels of somebody who is about to leave the space or to be removed from it,
// before the member is locked: conversations come before members (AGENTS.md). Whoever writes in one of
// them right now is done first, instead of the two waiting for each other. A private channel that goes with
// its last member may end what is shared with another space, so the direct messages that end with it are
// locked as well, and the call that runs in it (lockDiscarding).
func (s *Service) MemberLeaving(ctx context.Context, change Change, memberID uuid.UUID) error {
	channelIDs, err := change.Queries.ListChannelsOfMember(ctx, dbgen.ListChannelsOfMemberParams{SpaceID: change.SpaceID, MemberID: memberID})
	if err != nil {
		return fmt.Errorf("list channels of member: %w", err)
	}
	return lockDiscarding(ctx, change.Queries, change.SpaceID, channelIDs, true)
}

// MemberLeft takes somebody who leaves the space or is removed from it out of its channels; MemberLeaving
// has locked them. Direct conversations keep their participants: what was said between people stays
// between them, and whoever comes back finds it, but not the star they gave it. A private channel that is
// empty now is deleted (RemoveConversationMember), unless it already is and waits for its purge: it goes
// once, with whoever deleted it on record. Nobody is told channel by channel, as in MemberJoined. Threads
// the member followed and their notifications go (ForgetMember).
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
	// Whoever leaves the space leaves the other spaces' copies of its shared channels as well, and the bots of each
	// channel hear of it (docs/specification.md 3.26).
	for _, conversationID := range left {
		membersMoved(change.Outbox, change.SpaceID, conversationID, change.Actor, tenant.MemberLeft, memberID)
		if err := s.sharedMembersChanged(ctx, change.Tx, change.Queries, change.SpaceID, conversationID); err != nil {
			return err
		}
	}
	channels, err := change.Queries.DecrementConversationMemberCounts(ctx, dbgen.DecrementConversationMemberCountsParams{SpaceID: change.SpaceID, Ids: left})
	if err != nil {
		return fmt.Errorf("count members of channels: %w", err)
	}
	for _, channel := range channels {
		if channel.DeletedAt != nil {
			continue
		}
		empty, err := abandoned(ctx, change.Queries, change.SpaceID, channel.ID, channel.Kind, channel.MemberCount)
		if err != nil {
			return err
		}
		if !empty {
			continue
		}
		if err := s.discard(ctx, change.Tx, change.Queries, change.Outbox, change.SpaceID, channel.ID); err != nil {
			return err
		}
		err = audit.Record(ctx, change.Queries, change.SpaceID, audit.Event{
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

// ForgetMember removes what only the member saw of the space: the threads they followed, the messages they
// saved with their reminders, their notifications and keywords, up to where they had seen their activity, their
// scheduled messages with the files of those, their drafts, their channel groups and their collapsed sections
// of the sidebar; and it takes them out of its calls. Whoever leaves a single channel loses the threads, saved
// messages and notifications there (forgetChannel), their drafts there and the channel's place in a group, and
// keeps the scheduled messages; whoever leaves the space has nothing to come back to, a new membership starts
// afresh, and nothing is sent in their name any more.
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
	// Nobody is left to hear that the entries are gone.
	saved, err := change.Queries.DeleteSavedMessagesOfMember(ctx, dbgen.DeleteSavedMessagesOfMemberParams{SpaceID: change.SpaceID, MemberID: memberID})
	if err != nil {
		return fmt.Errorf("forget saved messages of member: %w", err)
	}
	if err := s.dropReminders(ctx, change.Tx, saved); err != nil {
		return err
	}
	err = change.Queries.DeleteNotificationsOfMember(ctx, dbgen.DeleteNotificationsOfMemberParams{SpaceID: change.SpaceID, MemberID: memberID})
	if err != nil {
		return fmt.Errorf("forget notifications of member: %w", err)
	}
	if err := change.Queries.DeleteDraftsOfMember(ctx, dbgen.DeleteDraftsOfMemberParams{SpaceID: change.SpaceID, MemberID: memberID}); err != nil {
		return fmt.Errorf("forget drafts of member: %w", err)
	}
	if err := change.Queries.ForgetActivityVisited(ctx, dbgen.ForgetActivityVisitedParams{SpaceID: change.SpaceID, ID: memberID}); err != nil {
		return fmt.Errorf("forget visit of activity: %w", err)
	}
	// Nor are they in a call of the space any more (docs/specification.md 3.29).
	if err := s.LeaveCalls(ctx, change, memberID); err != nil {
		return err
	}
	if err := forgetKeywords(ctx, change.Queries, change.SpaceID, memberID); err != nil {
		return err
	}
	return forgetChannelGroups(ctx, change.Queries, change.SpaceID, memberID)
}
