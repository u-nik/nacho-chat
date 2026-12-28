package chat

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/customstatus"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

type conversationMemberCursor struct {
	Name string    `json:"n"`
	ID   uuid.UUID `json:"i"`
}

// ListConversationMembers returns a page of the members of a conversation, by name; with posters only those who may post
// in it while only certain people may (docs/specification.md 3.5), whether or not it is restricted now.
func (s *Service) ListConversationMembers(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID, cursor *string, limit *int, posters bool) (openapi.ConversationMemberList, error) {
	var list openapi.ConversationMemberList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	var position conversationMemberCursor
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	// PostgreSQL takes no text with a zero byte; a cursor the server handed out never has one.
	if strings.ContainsRune(position.Name, 0) {
		return list, page.InvalidCursor()
	}
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.ConversationMemberList{Items: []openapi.ConversationMember{}}
		if _, _, err := find(ctx, scope, conversationID); err != nil {
			return err
		}
		rows, err := scope.Queries.ListConversationMembers(ctx, dbgen.ListConversationMembersParams{
			SpaceID:           spaceID,
			ConversationID:    conversationID,
			PostersOnly:       posters,
			PostingRoles:      authz.RolesWith(authz.ManageChannels, tenant.SettingsOf(scope.Space)),
			PostingPermission: string(authz.ManageChannels),
			AfterName:         position.Name,
			AfterID:           position.ID,
			MaxRows:           int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list members of conversation: %w", err)
		}
		rows, more := page.Next(rows, size)
		for _, row := range rows {
			ref := memberRef(spaceID, row.ID, row.Kind, row.Name, row.Status, row.Role, row.AvatarID, row.ExternalSpace)
			list.Items = append(list.Items, openapi.ConversationMember{
				Member: withStatus(ref, spaceID, customstatus.Row{
					Emoji: row.CustomStatusEmoji, Text: row.CustomStatusText, Until: row.CustomStatusUntil,
					EmojiID: row.StatusEmojiID, EmojiName: row.StatusEmojiName, EmojiImage: row.StatusEmojiImage, EmojiAnimated: row.StatusEmojiAnimated,
				}),
				Role:        openapi.Role(row.Role),
				CustomRole:  customRole(scope, row.Role, row.RoleID, row.RoleName),
				JoinedAt:    row.JoinedAt,
				NamedPoster: &row.MayPost,
			})
		}
		if more {
			last := rows[len(rows)-1]
			if list.NextCursor, err = page.Encode(conversationMemberCursor{Name: last.SortName, ID: last.ID}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}

// AddConversationMember puts a member into a channel: oneself to join a public one, somebody else to add
// them. It reports whether the member was added; for somebody who belongs to the channel already it
// returns the membership there is. A guest neither joins nor adds; only whoever manages the guests adds a
// guest, and never to the main channel (docs/specification.md 3.3). What it refuses, a workflow that adds somebody
// tells apart (3.25): a channel the acting member does not belong to and may not add to from outside (Refusal:
// no_access), an archived one (archived), and somebody who is no active member (ErrMemberGone); for a request,
// each stays the error it is.
func (s *Service) AddConversationMember(ctx context.Context, who tenant.Principal, spaceID, conversationID, memberID uuid.UUID) (openapi.ConversationMember, bool, error) {
	var result openapi.ConversationMember
	var added bool
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		result, added = openapi.ConversationMember{}, false
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		conversation, own, err := lock(ctx, scope, conversationID)
		if err != nil {
			return refusedAs(openapi.ScheduledMessageFailureNoAccess, err)
		}
		if !isChannel(conversation) {
			return apierror.Forbidden()
		}
		self := memberID == scope.Member.ID
		mayAdd := func(guest bool) error {
			switch {
			case scope.Member.CanAddToChannel(own != nil, conversation.Kind == kindPublic, guest):
				return nil
			case own == nil:
				return refusedAs(openapi.ScheduledMessageFailureNoAccess, apierror.Forbidden())
			default:
				return apierror.Forbidden()
			}
		}
		if self && !scope.Member.CanJoinChannels() {
			return apierror.Forbidden()
		}
		// Whoever may add neither a member nor a guest is refused whoever it is about.
		if refused := mayAdd(false); !self && refused != nil && mayAdd(true) != nil {
			return refused
		}
		target, err := scope.Queries.GetMemberRef(ctx, dbgen.GetMemberRefParams{SpaceID: spaceID, ID: memberID})
		// Only who is in the space and not locked out of it can be put into a channel.
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && target.Status != statusActive) {
			return memberGone()
		}
		if err != nil {
			return fmt.Errorf("load member: %w", err)
		}
		guest := target.Role == string(authz.RoleGuest)
		if !self {
			if err := mayAdd(guest); err != nil {
				return err
			}
		}
		if guest && conversation.IsMain {
			return apierror.MainChannel()
		}
		result.Member = memberRef(spaceID, target.ID, target.Kind, target.Name, target.Status, target.Role, target.AvatarID, target.ExternalSpace)
		result.Member = withStatus(result.Member, spaceID, customstatus.Row{
			Emoji: target.CustomStatusEmoji, Text: target.CustomStatusText, Until: target.CustomStatusUntil,
			EmojiID: target.StatusEmojiID, EmojiName: target.StatusEmojiName, EmojiImage: target.StatusEmojiImage, EmojiAnimated: target.StatusEmojiAnimated,
		})
		result.Role = openapi.Role(target.Role)
		result.CustomRole = customRole(scope, target.Role, target.RoleID, target.RoleName)

		existing := own
		if !self {
			if existing, err = membershipOf(ctx, scope.Queries, spaceID, conversationID, memberID); err != nil {
				return err
			}
		}
		if existing != nil {
			result.JoinedAt, result.NamedPoster = existing.JoinedAt, &existing.MayPost
			return nil
		}
		if err := mayJoinShared(ctx, scope, conversationID, target); err != nil {
			return err
		}
		if conversation.ArchivedAt != nil {
			return refusedAs(openapi.ScheduledMessageFailureArchived, apierror.ConversationArchived())
		}
		// Whoever comes back follows nothing in the channel. Leaving sees to that; this covers what a
		// member left behind before leaving removed it and left_channel_cleanup has not reached.
		if err := s.forgetChannel(ctx, scope.Tx, scope.Queries, scope.Outbox, spaceID, conversationID, memberID); err != nil {
			return err
		}
		if added, err = addMember(ctx, scope.Queries, &conversation, memberID); err != nil {
			return err
		}
		if !self {
			err := recordChannel(ctx, scope, audit.ChannelMemberAdded, conversationID, map[string]any{"member": memberID.String()})
			if err != nil {
				return err
			}
		}
		joined, err := membershipOf(ctx, scope.Queries, spaceID, conversationID, memberID)
		if err != nil {
			return err
		}
		if joined == nil {
			return errors.New("member is missing from the conversation it was added to")
		}
		result.JoinedAt, result.NamedPoster = joined.JoinedAt, &joined.MayPost
		if err := s.sharedMembersChanged(ctx, scope.Tx, scope.Queries, spaceID, conversationID); err != nil {
			return err
		}
		if added {
			membersMoved(scope.Outbox, spaceID, conversationID, scope.Member.ID, tenant.MemberJoined, memberID)
		}
		conversationMembersChanged(scope.Outbox, conversation)
		guests, err := guestsOf(ctx, scope.Queries, conversation)
		if err != nil {
			return err
		}
		TellGuests(scope.Outbox, spaceID, guests)
		if target.CustomStatusEmoji != "" {
			// What the member wrote here before shows guests their status again.
			showGuests(scope.Outbox, spaceID, guests, memberID)
		}
		conversationsChanged(scope.Outbox, spaceID, memberID)
		return nil
	})
	return result, added, err
}

// RemoveConversationMember takes a member out of a channel: oneself to leave it, somebody else to remove
// them. A private channel that nobody belongs to any more could never be entered again; it is deleted.
// With the membership goes what only the member saw of the channel (forgetChannel).
func (s *Service) RemoveConversationMember(ctx context.Context, who tenant.Principal, spaceID, conversationID, memberID uuid.UUID) error {
	return s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := lockDiscarding(ctx, scope.Queries, spaceID, []uuid.UUID{conversationID}, true); err != nil {
			return err
		}
		conversation, own, err := lock(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		if !isChannel(conversation) {
			return apierror.Forbidden()
		}
		self := memberID == scope.Member.ID
		if !self && !scope.Member.Can(authz.ManageChannels) {
			return apierror.Forbidden()
		}
		existing := own
		if !self {
			if existing, err = membershipOf(ctx, scope.Queries, spaceID, conversationID, memberID); err != nil {
				return err
			}
		}
		if existing == nil {
			return apierror.NotFound()
		}
		// The people of another space come and go with its own copy of the channel (docs/specification.md 3.27).
		target, err := scope.Queries.GetMemberRef(ctx, dbgen.GetMemberRefParams{SpaceID: spaceID, ID: memberID})
		if err != nil {
			return fmt.Errorf("load member: %w", err)
		}
		if target.Kind == memberKindExternal {
			return apierror.Forbidden()
		}
		if conversation.IsMain {
			// Everybody belongs to the main channel, except a bot: it is there only where somebody added it,
			// and it can leave again (docs/specification.md 3.22).
			bot, err := isBot(ctx, scope, memberID)
			if err != nil {
				return err
			}
			if !bot {
				return apierror.MainChannel()
			}
		}
		// The guests as they are before, the one who goes among them if they are a guest.
		guests, err := guestsOf(ctx, scope.Queries, conversation)
		if err != nil {
			return err
		}
		if err := s.forgetChannel(ctx, scope.Tx, scope.Queries, scope.Outbox, spaceID, conversationID, memberID); err != nil {
			return err
		}
		_, err = scope.Queries.RemoveConversationMember(ctx, dbgen.RemoveConversationMemberParams{
			SpaceID: spaceID, ConversationID: conversationID, MemberID: memberID,
		})
		if err != nil {
			return fmt.Errorf("remove member from conversation: %w", err)
		}
		// Whoever leaves a conversation leaves its call (docs/specification.md 3.29).
		if err := s.leaveCalls(ctx, scope.Tx, scope.Queries, spaceID, &conversationID, memberID); err != nil {
			return err
		}
		if err := countMembers(ctx, scope.Queries, &conversation, -1); err != nil {
			return err
		}
		if !self {
			err := recordChannel(ctx, scope, audit.ChannelMemberRemoved, conversationID, map[string]any{"member": memberID.String()})
			if err != nil {
				return err
			}
		}
		if err := s.sharedMembersChanged(ctx, scope.Tx, scope.Queries, spaceID, conversationID); err != nil {
			return err
		}
		empty, err := abandoned(ctx, scope.Queries, spaceID, conversationID, conversation.Kind, conversation.MemberCount)
		if err != nil {
			return err
		}
		if empty {
			if err := s.discard(ctx, scope.Tx, scope.Queries, scope.Outbox, spaceID, conversationID); err != nil {
				return err
			}
			if err := recordChannel(ctx, scope, audit.ChannelDeleted, conversationID, map[string]any{"reason": "empty"}); err != nil {
				return err
			}
		}
		membersMoved(scope.Outbox, spaceID, conversationID, scope.Member.ID, tenant.MemberLeft, memberID)
		// First what takes the connections of the one who goes off the channel, then what the others hear.
		conversationsChanged(scope.Outbox, spaceID, memberID)
		conversationMembersChanged(scope.Outbox, conversation)
		TellGuests(scope.Outbox, spaceID, guests)
		if target.CustomStatusEmoji != "" {
			// A guest who no longer sees them does not hear when their status ends: it goes from their messages now.
			showGuests(scope.Outbox, spaceID, guests, memberID)
		}
		return nil
	})
}

// forgetChannel removes what only the member saw of a channel: the threads they followed there, the messages
// they saved from it with their reminders, and their notifications from it. Whoever leaves loses all of it,
// and whoever comes back starts afresh, as after leaving the space (ForgetMember). The caller holds the lock
// of the conversation, behind the one of the space: everything that makes somebody follow a thread, saves a
// message for them or notifies them about one takes that lock or holds the conversation against it
// (HoldConversation), so nothing of the member's is written next to this and left behind.
func (s *Service) forgetChannel(ctx context.Context, tx pgx.Tx, queries *dbgen.Queries, outbox *tenant.Outbox, spaceID, conversationID, memberID uuid.UUID) error {
	err := queries.DeleteThreadSubscriptionsOfMemberIn(ctx, dbgen.DeleteThreadSubscriptionsOfMemberInParams{
		SpaceID: spaceID, ConversationID: conversationID, MemberID: memberID,
	})
	if err != nil {
		return fmt.Errorf("forget threads of member in channel: %w", err)
	}
	saved, err := queries.DeleteSavedMessagesOfMemberIn(ctx, dbgen.DeleteSavedMessagesOfMemberInParams{
		SpaceID: spaceID, MemberID: memberID, ConversationID: conversationID,
	})
	if err != nil {
		return fmt.Errorf("forget saved messages of member in channel: %w", err)
	}
	if err := s.savedGone(ctx, tx, outbox, spaceID, saved); err != nil {
		return err
	}
	err = queries.DeleteNotificationsOfMemberIn(ctx, dbgen.DeleteNotificationsOfMemberInParams{
		SpaceID: spaceID, ConversationID: conversationID, MemberID: memberID,
	})
	if err != nil {
		return fmt.Errorf("forget notifications of member in channel: %w", err)
	}
	return nil
}

// forgetLeftBehind is forgetChannel for everybody who is not in the channel: what they still had there from
// before leaving removed it goes before all members of the space are put into the channel at once. The
// caller holds the lock of the conversation.
func forgetLeftBehind(ctx context.Context, queries *dbgen.Queries, spaceID, conversationID uuid.UUID) error {
	err := queries.DeleteThreadSubscriptionsLeftIn(ctx, dbgen.DeleteThreadSubscriptionsLeftInParams{SpaceID: spaceID, ConversationID: conversationID})
	if err != nil {
		return fmt.Errorf("forget threads left behind in channel: %w", err)
	}
	err = queries.DeleteNotificationsLeftIn(ctx, dbgen.DeleteNotificationsLeftInParams{SpaceID: spaceID, ConversationID: conversationID})
	if err != nil {
		return fmt.Errorf("forget notifications left behind in channel: %w", err)
	}
	return nil
}

// AddGroupToChannel puts the active members of a group who do not belong to a channel yet into it, once:
// the channel keeps no link to the group (docs/specification.md 3.21). Whoever may add others to the channel
// may do this. It returns how many members joined.
func (s *Service) AddGroupToChannel(ctx context.Context, who tenant.Principal, spaceID, conversationID, groupID uuid.UUID) (int, error) {
	var added int
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		// Behind the lock of the space, the group and the status of its members stay as they are.
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		conversation, own, err := lock(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		if !isChannel(conversation) || !scope.Member.CanAddToChannel(own != nil, conversation.Kind == kindPublic, false) {
			return apierror.Forbidden()
		}
		// In the copy of a channel another space shared, whoever shares channels chooses the people one by one: each of
		// them may take part through the other space instead (docs/specification.md 3.27).
		if link, err := activeLink(ctx, scope.Queries, spaceID, conversationID); err != nil {
			return err
		} else if link != nil && !link.Origin {
			return apierror.Forbidden()
		}
		if _, err := scope.Queries.GetGroup(ctx, dbgen.GetGroupParams{SpaceID: spaceID, ID: groupID, MemberID: scope.Member.ID}); errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound()
		} else if err != nil {
			return fmt.Errorf("load group: %w", err)
		}
		if conversation.ArchivedAt != nil {
			return apierror.ConversationArchived()
		}
		joined, err := scope.Queries.AddGroupToConversation(ctx, dbgen.AddGroupToConversationParams{
			SpaceID: spaceID, ConversationID: conversationID, GroupID: groupID, LastReadSeq: conversation.LastSeq,
		})
		if err != nil {
			return fmt.Errorf("add members of group to channel: %w", err)
		}
		added = len(joined)
		if added == 0 {
			return nil
		}
		if err := countMembers(ctx, scope.Queries, &conversation, int32(added)); err != nil {
			return err
		}
		if err := s.sharedMembersChanged(ctx, scope.Tx, scope.Queries, spaceID, conversationID); err != nil {
			return err
		}
		// Nobody asked to be put there: who did it is on record, as for a single member.
		err = recordChannel(ctx, scope, audit.ChannelMemberAdded, conversationID, map[string]any{"group": groupID.String(), "count": added})
		if err != nil {
			return err
		}
		membersMoved(scope.Outbox, spaceID, conversationID, scope.Member.ID, tenant.MemberJoined, joined...)
		conversationMembersChanged(scope.Outbox, conversation)
		// The guests of the channel see whoever came from now on, as when somebody is added alone.
		if err := guestsSeeOthers(ctx, scope.Queries, scope.Outbox, conversation); err != nil {
			return err
		}
		// Last: each connection listens to the channel before its browser asks (docs/specification.md 5.8).
		for _, memberID := range joined {
			conversationsChanged(scope.Outbox, spaceID, memberID)
		}
		return nil
	})
	return added, err
}

// isBot reports whether the member of the space is a bot.
func isBot(ctx context.Context, scope *tenant.Scope, memberID uuid.UUID) (bool, error) {
	if memberID == scope.Member.ID {
		return scope.Member.Bot, nil
	}
	member, err := scope.Queries.GetMemberRef(ctx, dbgen.GetMemberRefParams{SpaceID: scope.Space.ID, ID: memberID})
	if isNoRows(err) {
		return false, apierror.NotFound()
	}
	if err != nil {
		return false, fmt.Errorf("load member: %w", err)
	}
	return member.Kind == memberKindBot, nil
}

// mayJoinShared checks who may come into a shared channel (docs/specification.md 3.27). Nobody puts an external member
// anywhere: they come and go with the other space's copy. Into the copy a space created by accepting an invitation,
// only whoever shares channels puts people, as when they accept it: no guest, and nobody who is an active member of the
// other space as well: they take part there.
func mayJoinShared(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID, target dbgen.GetMemberRefRow) error {
	if target.Kind == memberKindExternal {
		return apierror.Forbidden()
	}
	link, err := activeLink(ctx, scope.Queries, scope.Space.ID, conversationID)
	if err != nil || link == nil || link.Origin {
		return err
	}
	if !scope.Member.Can(authz.ShareChannels) || target.Role == string(authz.RoleGuest) {
		return apierror.Forbidden()
	}
	member, err := scope.Queries.GetMember(ctx, dbgen.GetMemberParams{SpaceID: scope.Space.ID, ID: target.ID})
	if err != nil {
		return fmt.Errorf("load member: %w", err)
	}
	if member.AccountID == nil {
		return nil
	}
	elsewhere, err := inOtherSpace(ctx, scope.Queries, link.PeerSpaceID, []uuid.UUID{*member.AccountID})
	if err != nil {
		return err
	}
	if len(elsewhere) > 0 {
		return apierror.MemberOfOtherSpace()
	}
	return nil
}
