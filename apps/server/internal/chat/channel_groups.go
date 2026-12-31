package chat

import (
	"context"
	"errors"
	"fmt"
	"slices"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Channel groups of one's own (docs/specification.md 3.24): a member sorts the channels and direct messages they belong
// to into groups in the sidebar. A group belongs to the membership: only the member reads and changes it, nobody else
// hears of it. Positions are kept as 0 to n-1 and rewritten whole on every change: a member has few groups, and a group
// few conversations. Leaving a channel takes it out of its group through the schema and can leave a gap; the order is
// what counts, and the next change of the group closes it.

// Limits of channel groups. Clients read them from x-limits of openapi/openapi.yaml; a test keeps both in step.
const (
	MaxChannelGroupsPerMember = 50
	MaxChannelGroupNameLength = 80
)

// channelGroupsChanged tells the member's tabs that their groups in the space are different now; the event carries
// nothing, the browser loads the list (docs/specification.md 5.8).
func channelGroupsChanged(scope *tenant.Scope) {
	scope.Emit(events.ToMember(scope.Space.ID, scope.Member.ID), openapi.ChannelGroupsChangedEvent{
		Type: openapi.ChannelGroupsChanged, SpaceId: scope.Space.ID,
	})
}

// ownGroups refuses whoever asks for the groups of another membership, an owner as well: they are nobody else's
// business.
func ownGroups(scope *tenant.Scope, memberID uuid.UUID) error {
	if memberID != scope.Member.ID {
		return apierror.Forbidden()
	}
	return nil
}

// lockOwnMember puts every change to what only the member sees, their groups and their keywords, behind the lock of their
// membership, so that two tabs take turns: a change reads the order of the groups and their entries, or the list of
// keywords, and writes it back whole. Saving a draft and giving a star hold it as well, so that nobody who is being
// removed leaves one behind. The member comes after the conversation that a change puts into a group or a draft is in
// (ARCHITECTURE.md), and with for no key update, which holds up nobody who only refers to the member. Whoever left the space
// or was deactivated while waiting changes nothing, as with the lock of the space (tenant.Scope.Lock).
func lockOwnMember(ctx context.Context, scope *tenant.Scope) error {
	member, err := scope.Queries.LockMember(ctx, dbgen.LockMemberParams{SpaceID: scope.Space.ID, ID: scope.Member.ID})
	if isNoRows(err) || (err == nil && member.Status != statusActive) {
		return apierror.NotFound()
	}
	if err != nil {
		return fmt.Errorf("lock member: %w", err)
	}
	return nil
}

// ownGroup returns one of the member's groups; those of others are not there.
func ownGroup(ctx context.Context, scope *tenant.Scope, groupID uuid.UUID) (dbgen.ChannelGroup, error) {
	group, err := scope.Queries.GetChannelGroup(ctx, dbgen.GetChannelGroupParams{SpaceID: scope.Space.ID, ID: groupID, MemberID: scope.Member.ID})
	if isNoRows(err) {
		return group, apierror.NotFound()
	}
	if err != nil {
		return group, fmt.Errorf("load channel group: %w", err)
	}
	return group, nil
}

// heldChannel returns a conversation the acting member sees, with their membership in it, and holds it until the
// transaction ends (for key share, as a notification does): leaving or purging the channel locks it first, so the
// membership that an entry refers to stays meanwhile. The conversation comes before the member (AGENTS.md).
func heldChannel(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID) (dbgen.Conversation, *dbgen.GetConversationMemberRow, error) {
	if _, err := scope.Queries.HoldConversation(ctx, dbgen.HoldConversationParams{SpaceID: scope.Space.ID, ID: conversationID}); isNoRows(err) {
		return dbgen.Conversation{}, nil, apierror.NotFound()
	} else if err != nil {
		return dbgen.Conversation{}, nil, fmt.Errorf("hold conversation: %w", err)
	}
	return find(ctx, scope, conversationID)
}

// groupable refuses what has no place in a group of the member: a public channel they do not belong to. A private
// channel or a direct message of others is not there for them at all (heldChannel).
func groupable(own *dbgen.GetConversationMemberRow) error {
	if own == nil {
		return apierror.NotFound()
	}
	return nil
}

// leftMeanwhile reports whether err refuses an entry whose membership in the conversation is gone. Holding the
// conversation (heldChannel) keeps that from happening; should a path ever miss it, the member learns that it is not
// theirs instead of an internal error.
func leftMeanwhile(err error) bool {
	return refersToNothing(err)
}

// refersToNothing reports whether err refuses a row because what it refers to is gone.
func refersToNothing(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23503"
}

// placed returns ids with id at the place at, counted as ids are without it; without a place, or beyond the end, it
// goes last. ids stays as it is.
func placed(ids []uuid.UUID, id uuid.UUID, at *int) []uuid.UUID {
	next := without(ids, []uuid.UUID{id})
	index := len(next)
	if at != nil && *at >= 0 && *at < index {
		index = *at
	}
	return slices.Insert(next, index, id)
}

func channelGroupView(group dbgen.ChannelGroup, conversations []uuid.UUID) openapi.ChannelGroup {
	if conversations == nil {
		conversations = []uuid.UUID{}
	}
	return openapi.ChannelGroup{Id: group.ID, Name: group.Name, Collapsed: group.Collapsed, ConversationIds: conversations}
}

// entriesIn returns the conversations in one of the member's groups in their order.
func entriesIn(ctx context.Context, scope *tenant.Scope, groupID uuid.UUID) ([]uuid.UUID, error) {
	conversations, err := scope.Queries.ListChannelGroupEntries(ctx, dbgen.ListChannelGroupEntriesParams{
		SpaceID: scope.Space.ID, MemberID: scope.Member.ID, GroupID: groupID,
	})
	if err != nil {
		return nil, fmt.Errorf("list entries of group: %w", err)
	}
	return conversations, nil
}

func showChannelGroup(ctx context.Context, scope *tenant.Scope, groupID uuid.UUID) (openapi.ChannelGroup, error) {
	group, err := ownGroup(ctx, scope, groupID)
	if err != nil {
		return openapi.ChannelGroup{}, err
	}
	conversations, err := entriesIn(ctx, scope, groupID)
	if err != nil {
		return openapi.ChannelGroup{}, err
	}
	return channelGroupView(group, conversations), nil
}

// OwnChannelGroups returns the acting member's groups in their order, each with its entries in theirs: for the
// list and for the information an account is owed (docs/specification.md 4.3).
func OwnChannelGroups(ctx context.Context, scope *tenant.Scope) ([]openapi.ChannelGroup, error) {
	groups, err := scope.Queries.ListChannelGroupsOfMember(ctx, dbgen.ListChannelGroupsOfMemberParams{SpaceID: scope.Space.ID, MemberID: scope.Member.ID})
	if err != nil {
		return nil, fmt.Errorf("list channel groups: %w", err)
	}
	entries, err := scope.Queries.ListChannelGroupEntriesOfMember(ctx, dbgen.ListChannelGroupEntriesOfMemberParams{
		SpaceID: scope.Space.ID, MemberID: scope.Member.ID,
	})
	if err != nil {
		return nil, fmt.Errorf("list entries of groups: %w", err)
	}
	conversations := map[uuid.UUID][]uuid.UUID{}
	for _, entry := range entries {
		conversations[entry.GroupID] = append(conversations[entry.GroupID], entry.ConversationID)
	}
	views := make([]openapi.ChannelGroup, 0, len(groups))
	for _, group := range groups {
		views = append(views, channelGroupView(group, conversations[group.ID]))
	}
	return views, nil
}

// orderGroups numbers the member's groups in the order of ids.
func orderGroups(ctx context.Context, scope *tenant.Scope, ids []uuid.UUID) error {
	err := scope.Queries.OrderChannelGroups(ctx, dbgen.OrderChannelGroupsParams{SpaceID: scope.Space.ID, MemberID: scope.Member.ID, Ids: ids})
	if err != nil {
		return fmt.Errorf("order channel groups: %w", err)
	}
	return nil
}

// orderEntries numbers the entries of one of the member's groups in the order of conversations.
func orderEntries(ctx context.Context, scope *tenant.Scope, groupID uuid.UUID, conversations []uuid.UUID) error {
	err := scope.Queries.OrderChannelGroupEntries(ctx, dbgen.OrderChannelGroupEntriesParams{
		SpaceID: scope.Space.ID, MemberID: scope.Member.ID, GroupID: groupID, ConversationIds: conversations,
	})
	if err != nil {
		return fmt.Errorf("order entries of group: %w", err)
	}
	return nil
}

// putEntry puts a conversation into one of the member's groups at the place at, out of any other group of theirs, and
// reports whether that changed anything. The caller has checked and holds the conversation (heldChannel, groupable), and
// holds the member (lockOwnMember).
func putEntry(ctx context.Context, scope *tenant.Scope, groupID, conversationID uuid.UUID, at *int) (bool, error) {
	spaceID, memberID := scope.Space.ID, scope.Member.ID
	from, err := scope.Queries.GetChannelGroupEntry(ctx, dbgen.GetChannelGroupEntryParams{SpaceID: spaceID, MemberID: memberID, ConversationID: conversationID})
	grouped := err == nil
	if err != nil && !isNoRows(err) {
		return false, fmt.Errorf("load entry of conversation: %w", err)
	}
	moving := grouped && from != groupID
	entries, err := entriesIn(ctx, scope, groupID)
	if err != nil {
		return false, err
	}
	next := placed(entries, conversationID, at)
	if grouped && !moving && slices.Equal(next, entries) {
		return false, nil
	}
	var left []uuid.UUID
	if moving {
		if left, err = entriesIn(ctx, scope, from); err != nil {
			return false, err
		}
	}
	err = scope.Queries.PutChannelGroupEntry(ctx, dbgen.PutChannelGroupEntryParams{
		SpaceID: spaceID, MemberID: memberID, ConversationID: conversationID, GroupID: groupID,
		Position: int32(slices.Index(next, conversationID)),
	})
	if leftMeanwhile(err) {
		return false, apierror.NotFound()
	}
	if err != nil {
		return false, fmt.Errorf("put conversation into group: %w", err)
	}
	if err := orderEntries(ctx, scope, groupID, next); err != nil {
		return false, err
	}
	if moving {
		return true, orderEntries(ctx, scope, from, without(left, []uuid.UUID{conversationID}))
	}
	return true, nil
}

// sidebarSections are the sections of the sidebar besides the groups, in the order the sidebar shows them: the
// favorites above the groups, the other two below.
var sidebarSections = []openapi.SidebarSectionName{openapi.Favorites, openapi.Channels, openapi.Directs}

// OwnSidebarSections returns whether the acting member's sidebar shows each of its sections collapsed, all of them
// in the sidebar's order: for the list of groups and for the information an account is owed. A section without a
// row is expanded.
func OwnSidebarSections(ctx context.Context, scope *tenant.Scope) ([]openapi.SidebarSection, error) {
	rows, err := scope.Queries.ListSidebarSectionsOfMember(ctx, dbgen.ListSidebarSectionsOfMemberParams{SpaceID: scope.Space.ID, MemberID: scope.Member.ID})
	if err != nil {
		return nil, fmt.Errorf("list sidebar sections: %w", err)
	}
	views := make([]openapi.SidebarSection, 0, len(sidebarSections))
	for _, section := range sidebarSections {
		view := openapi.SidebarSection{Section: section}
		for _, row := range rows {
			if row.Section == string(section) {
				view.Collapsed = row.Collapsed
			}
		}
		views = append(views, view)
	}
	return views, nil
}

// ListChannelGroups returns the member's groups in their order, and whether the sections besides them are collapsed.
// At most MaxChannelGroupsPerMember: no pages.
func (s *Service) ListChannelGroups(ctx context.Context, accountID, spaceID, memberID uuid.UUID) (openapi.ChannelGroupList, error) {
	list := openapi.ChannelGroupList{Items: []openapi.ChannelGroup{}}
	err := s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := ownGroups(scope, memberID); err != nil {
			return err
		}
		groups, err := OwnChannelGroups(ctx, scope)
		if err != nil {
			return err
		}
		sections, err := OwnSidebarSections(ctx, scope)
		if err != nil {
			return err
		}
		list.Items, list.Sections = groups, &sections
		return nil
	})
	return list, err
}

// PutSidebarSection collapses or expands a section of the member's sidebar besides their groups, as UpdateChannelGroup
// does a group, behind the same lock and with the same event. The same state again is no change, and nobody hears of
// it.
func (s *Service) PutSidebarSection(ctx context.Context, accountID, spaceID, memberID uuid.UUID, section openapi.SidebarSectionName, body openapi.SidebarSectionUpdate) (openapi.SidebarSection, error) {
	if !section.Valid() {
		return openapi.SidebarSection{}, apierror.InvalidRequest("a section of the sidebar is favorites, channels or directs")
	}
	if body.Collapsed == nil {
		return openapi.SidebarSection{}, apierror.InvalidRequest("collapsed is true or false")
	}
	view := openapi.SidebarSection{Section: section, Collapsed: *body.Collapsed}
	err := s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := ownGroups(scope, memberID); err != nil {
			return err
		}
		if err := lockOwnMember(ctx, scope); err != nil {
			return err
		}
		sections, err := OwnSidebarSections(ctx, scope)
		if err != nil {
			return err
		}
		if !slices.Contains(sections, view) {
			err := scope.Queries.PutSidebarSection(ctx, dbgen.PutSidebarSectionParams{
				SpaceID: spaceID, MemberID: scope.Member.ID, Section: string(section), Collapsed: view.Collapsed,
			})
			if err != nil {
				return fmt.Errorf("put sidebar section: %w", err)
			}
			channelGroupsChanged(scope)
		}
		return nil
	})
	return view, err
}

// GetChannelGroup returns one of the member's groups.
func (s *Service) GetChannelGroup(ctx context.Context, accountID, spaceID, memberID, groupID uuid.UUID) (openapi.ChannelGroup, error) {
	var view openapi.ChannelGroup
	err := s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := ownGroups(scope, memberID); err != nil {
			return err
		}
		var err error
		view, err = showChannelGroup(ctx, scope, groupID)
		return err
	})
	return view, err
}

// CreateChannelGroup makes a group after the member's others, expanded; with conversationId, the conversation goes into
// it at once, out of any group it was in.
func (s *Service) CreateChannelGroup(ctx context.Context, accountID, spaceID, memberID uuid.UUID, body openapi.ChannelGroupCreate) (openapi.ChannelGroup, error) {
	fields := &validate.Fields{}
	name := fields.Line("name", body.Name, 1, MaxChannelGroupNameLength)
	if err := fields.Err(); err != nil {
		return openapi.ChannelGroup{}, err
	}
	id, err := uuid.NewV7()
	if err != nil {
		return openapi.ChannelGroup{}, err
	}
	var view openapi.ChannelGroup
	err = s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := ownGroups(scope, memberID); err != nil {
			return err
		}
		if body.ConversationId != nil {
			_, own, err := heldChannel(ctx, scope, *body.ConversationId)
			if err != nil {
				return err
			}
			if err := groupable(own); err != nil {
				return err
			}
		}
		if err := lockOwnMember(ctx, scope); err != nil {
			return err
		}
		// Behind the lock the count cannot change underneath.
		groups, err := scope.Queries.ListChannelGroupsOfMember(ctx, dbgen.ListChannelGroupsOfMemberParams{SpaceID: spaceID, MemberID: scope.Member.ID})
		if err != nil {
			return fmt.Errorf("list channel groups: %w", err)
		}
		if len(groups) >= MaxChannelGroupsPerMember {
			return apierror.LimitReached(fmt.Sprintf("a member has at most %d channel groups in a space", MaxChannelGroupsPerMember))
		}
		position := int32(0)
		if len(groups) > 0 {
			position = groups[len(groups)-1].Position + 1
		}
		_, err = scope.Queries.CreateChannelGroup(ctx, dbgen.CreateChannelGroupParams{
			SpaceID: spaceID, ID: id, MemberID: scope.Member.ID, Name: name, Position: position,
		})
		if err != nil {
			return fmt.Errorf("create channel group: %w", err)
		}
		if body.ConversationId != nil {
			if _, err := putEntry(ctx, scope, id, *body.ConversationId, nil); err != nil {
				return err
			}
		}
		channelGroupsChanged(scope)
		view, err = showChannelGroup(ctx, scope, id)
		return err
	})
	return view, err
}

// UpdateChannelGroup renames, collapses or expands a group, or moves it among the member's groups; what the body
// does not name stays. Nothing different is no change, and nobody hears of it.
func (s *Service) UpdateChannelGroup(ctx context.Context, accountID, spaceID, memberID, groupID uuid.UUID, body openapi.ChannelGroupUpdate) (openapi.ChannelGroup, error) {
	fields := &validate.Fields{}
	var name string
	if body.Name != nil {
		name = fields.Line("name", *body.Name, 1, MaxChannelGroupNameLength)
	}
	if body.Position != nil && *body.Position < 0 {
		fields.Add("position", apierror.FieldInvalid)
	}
	if err := fields.Err(); err != nil {
		return openapi.ChannelGroup{}, err
	}
	var view openapi.ChannelGroup
	err := s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := ownGroups(scope, memberID); err != nil {
			return err
		}
		if err := lockOwnMember(ctx, scope); err != nil {
			return err
		}
		group, err := ownGroup(ctx, scope, groupID)
		if err != nil {
			return err
		}
		next := dbgen.UpdateChannelGroupParams{
			SpaceID: spaceID, ID: groupID, MemberID: scope.Member.ID, Name: group.Name, Collapsed: group.Collapsed,
		}
		if body.Name != nil {
			next.Name = name
		}
		if body.Collapsed != nil {
			next.Collapsed = *body.Collapsed
		}
		changed := next.Name != group.Name || next.Collapsed != group.Collapsed
		if changed {
			if err := scope.Queries.UpdateChannelGroup(ctx, next); err != nil {
				return fmt.Errorf("update channel group: %w", err)
			}
		}
		if body.Position != nil {
			groups, err := scope.Queries.ListChannelGroupsOfMember(ctx, dbgen.ListChannelGroupsOfMemberParams{SpaceID: spaceID, MemberID: scope.Member.ID})
			if err != nil {
				return fmt.Errorf("list channel groups: %w", err)
			}
			ids := make([]uuid.UUID, 0, len(groups))
			for _, other := range groups {
				ids = append(ids, other.ID)
			}
			if order := placed(ids, groupID, body.Position); !slices.Equal(order, ids) {
				if err := orderGroups(ctx, scope, order); err != nil {
					return err
				}
				changed = true
			}
		}
		if changed {
			channelGroupsChanged(scope)
		}
		view, err = showChannelGroup(ctx, scope, groupID)
		return err
	})
	return view, err
}

// DeleteChannelGroup deletes one of the member's groups; its conversations are in no group then, and the member stays
// in them.
func (s *Service) DeleteChannelGroup(ctx context.Context, accountID, spaceID, memberID, groupID uuid.UUID) error {
	return s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := ownGroups(scope, memberID); err != nil {
			return err
		}
		if err := lockOwnMember(ctx, scope); err != nil {
			return err
		}
		deleted, err := scope.Queries.DeleteChannelGroup(ctx, dbgen.DeleteChannelGroupParams{SpaceID: spaceID, ID: groupID, MemberID: scope.Member.ID})
		if err != nil {
			return fmt.Errorf("delete channel group: %w", err)
		}
		if deleted == 0 {
			return apierror.NotFound()
		}
		groups, err := scope.Queries.ListChannelGroupsOfMember(ctx, dbgen.ListChannelGroupsOfMemberParams{SpaceID: spaceID, MemberID: scope.Member.ID})
		if err != nil {
			return fmt.Errorf("list channel groups: %w", err)
		}
		ids := make([]uuid.UUID, 0, len(groups))
		for _, group := range groups {
			ids = append(ids, group.ID)
		}
		if err := orderGroups(ctx, scope, ids); err != nil {
			return err
		}
		channelGroupsChanged(scope)
		return nil
	})
}

// PutChannelGroupChannel puts a conversation the member belongs to, a channel or a direct message, into one of their
// groups, at position or at its end, and out of any other group of theirs; within its own group it moves. The
// conversation is looked at before the membership of the route: one the member does not see is not there for them,
// whoever's groups they name.
func (s *Service) PutChannelGroupChannel(ctx context.Context, accountID, spaceID, memberID, groupID, conversationID uuid.UUID, body openapi.ChannelGroupEntry) (openapi.ChannelGroup, error) {
	if body.Position != nil && *body.Position < 0 {
		return openapi.ChannelGroup{}, invalidField("position", apierror.FieldInvalid)
	}
	var view openapi.ChannelGroup
	err := s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		_, own, err := heldChannel(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		if err := ownGroups(scope, memberID); err != nil {
			return err
		}
		if err := groupable(own); err != nil {
			return err
		}
		if err := lockOwnMember(ctx, scope); err != nil {
			return err
		}
		if _, err := ownGroup(ctx, scope, groupID); err != nil {
			return err
		}
		changed, err := putEntry(ctx, scope, groupID, conversationID, body.Position)
		if err != nil {
			return err
		}
		if changed {
			channelGroupsChanged(scope)
		}
		view, err = showChannelGroup(ctx, scope, groupID)
		return err
	})
	return view, err
}

// DeleteChannelGroupChannel takes a conversation out of one of the member's groups; they stay in it. One that is not in
// the group changes nothing, and nobody hears of it. The conversation comes first, as for PutChannelGroupChannel.
func (s *Service) DeleteChannelGroupChannel(ctx context.Context, accountID, spaceID, memberID, groupID, conversationID uuid.UUID) error {
	return s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, _, err := find(ctx, scope, conversationID); err != nil {
			return err
		}
		if err := ownGroups(scope, memberID); err != nil {
			return err
		}
		if err := lockOwnMember(ctx, scope); err != nil {
			return err
		}
		if _, err := ownGroup(ctx, scope, groupID); err != nil {
			return err
		}
		removed, err := scope.Queries.DeleteChannelGroupEntry(ctx, dbgen.DeleteChannelGroupEntryParams{
			SpaceID: spaceID, MemberID: scope.Member.ID, GroupID: groupID, ConversationID: conversationID,
		})
		if err != nil {
			return fmt.Errorf("take conversation out of group: %w", err)
		}
		if removed == 0 {
			return nil
		}
		entries, err := entriesIn(ctx, scope, groupID)
		if err != nil {
			return err
		}
		if err := orderEntries(ctx, scope, groupID, entries); err != nil {
			return err
		}
		channelGroupsChanged(scope)
		return nil
	})
}

// forgetChannelGroups deletes the groups of a member who leaves the space, with their entries, and the state of the
// sections besides them: they belong to the membership, like its colors, and a new membership starts without them.
// Deactivating keeps them.
func forgetChannelGroups(ctx context.Context, queries *dbgen.Queries, spaceID, memberID uuid.UUID) error {
	if err := queries.DeleteChannelGroupsOfMember(ctx, dbgen.DeleteChannelGroupsOfMemberParams{SpaceID: spaceID, MemberID: memberID}); err != nil {
		return fmt.Errorf("delete channel groups of member: %w", err)
	}
	if err := queries.DeleteSidebarSectionsOfMember(ctx, dbgen.DeleteSidebarSectionsOfMemberParams{SpaceID: spaceID, MemberID: memberID}); err != nil {
		return fmt.Errorf("delete sidebar sections of member: %w", err)
	}
	return nil
}
