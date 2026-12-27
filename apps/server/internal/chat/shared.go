package chat

import (
	"context"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Shared channels between spaces (docs/specification.md 3.27, 5.14). Two spaces share a channel by each keeping a
// channel of its own: the one that was shared (its origin) and the copy the other space created by accepting the
// invitation. The two are linked (shared_conversations), and jobs copy what is said in one into the other
// (shared_sync.go). Everything here runs in one space at a time; what reaches the other space goes by a job.

const (
	// ChannelInvitationDays is how long an invitation of another space into a channel stays open.
	ChannelInvitationDays = 7
	// MaxSharedChannelPeople is how many people of a space one acceptance puts into its copy at once.
	MaxSharedChannelPeople = 100
	// maxSharedChannels is as many shared channels as a space can have: each of its channels at most once. The list
	// of them is complete without pages.
	maxSharedChannels = MaxChannelsPerSpace
	// maxChannelInvitations is as many open invitations as a space can have: a channel has at most one.
	maxChannelInvitations = MaxChannelsPerSpace
)

const channelInvitationValidity = ChannelInvitationDays * 24 * time.Hour

// Who ended a connection, as the audit log of each space records it.
const (
	endedHere  = "here"
	endedThere = "there"
)

// activeLink returns the link of a conversation while it is shared, nil otherwise.
func activeLink(ctx context.Context, queries *dbgen.Queries, spaceID, conversationID uuid.UUID) (*dbgen.SharedConversation, error) {
	link, err := queries.GetSharedConversation(ctx, dbgen.GetSharedConversationParams{SpaceID: spaceID, ConversationID: conversationID})
	if isNoRows(err) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("load link of conversation: %w", err)
	}
	if link.EndedAt != nil {
		return nil, nil
	}
	return &link, nil
}

// annotateShared fills in which of the conversations are shared with another space now.
func annotateShared(ctx context.Context, queries *dbgen.Queries, spaceID uuid.UUID, views []openapi.Conversation) error {
	if len(views) == 0 {
		return nil
	}
	ids := make([]uuid.UUID, 0, len(views))
	for _, view := range views {
		ids = append(ids, view.Id)
	}
	rows, err := queries.ListSharedConversationsAmong(ctx, dbgen.ListSharedConversationsAmongParams{SpaceID: spaceID, ConversationIds: ids})
	if err != nil {
		return fmt.Errorf("load links of conversations: %w", err)
	}
	if len(rows) == 0 {
		return nil
	}
	shared := make([]uuid.UUID, 0, len(rows))
	for _, row := range rows {
		shared = append(shared, row.ConversationID)
	}
	counts, err := queries.CountOwnMembersAmong(ctx, dbgen.CountOwnMembersAmongParams{SpaceID: spaceID, ConversationIds: shared})
	if err != nil {
		return fmt.Errorf("count the space's own members of shared conversations: %w", err)
	}
	own := make(map[uuid.UUID]int, len(counts))
	for _, count := range counts {
		own[count.ConversationID] = int(count.Members)
	}
	for _, row := range rows {
		for i := range views {
			if views[i].Id == row.ConversationID {
				members := own[row.ConversationID]
				views[i].Shared = &openapi.ConversationShare{SpaceName: row.PeerSpaceName, Origin: row.Origin, Since: row.CreatedAt, OwnMembers: &members}
			}
		}
	}
	return nil
}

func channelInvitationView(id, conversationID, createdBy uuid.UUID, channelName string, createdAt, expiresAt time.Time) openapi.ChannelInvitation {
	return openapi.ChannelInvitation{
		Id: id, ConversationId: conversationID, ChannelName: channelName, CreatedBy: createdBy, CreatedAt: createdAt, ExpiresAt: expiresAt,
	}
}

// CreateChannelInvitation invites another space into a channel: a link for one use, which an owner or admin of
// another space accepts for a channel of their own (AcceptChannelInvitation). An open invitation of the channel is
// revoked by it.
func (s *Service) CreateChannelInvitation(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID) (openapi.ChannelInvitation, error) {
	token, hash := secret.NewToken()
	id, err := uuid.NewV7()
	if err != nil {
		return openapi.ChannelInvitation{}, err
	}
	var result openapi.ChannelInvitation
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		// Like every change to the invitations of a space: behind its lock, with the role as it is then (AGENTS.md).
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if !scope.Member.Can(authz.ShareChannels, scope.Settings()) {
			return apierror.Forbidden()
		}
		conversation, _, err := lock(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		switch {
		case !isChannel(conversation):
			return apierror.NotFound()
		case conversation.IsMain:
			return apierror.MainChannel()
		case conversation.ArchivedAt != nil:
			return apierror.ConversationArchived()
		}
		link, err := activeLink(ctx, scope.Queries, spaceID, conversation.ID)
		if err != nil {
			return err
		}
		// Nor one in which only certain people may post: the other space decides who of it writes there (3.5).
		if link != nil || conversation.PostingRestricted {
			return apierror.ChannelShared()
		}
		if _, err := scope.Queries.RevokeOpenChannelInvitations(ctx, dbgen.RevokeOpenChannelInvitationsParams{SpaceID: spaceID, ConversationID: conversation.ID}); err != nil {
			return fmt.Errorf("revoke open invitations of channel: %w", err)
		}
		invitation, err := scope.Queries.CreateChannelInvitation(ctx, dbgen.CreateChannelInvitationParams{
			SpaceID: spaceID, ID: id, ConversationID: conversation.ID, TokenHash: hash, CreatedBy: scope.Member.ID,
			ExpiresAt: s.now().Add(channelInvitationValidity),
		})
		if err != nil {
			return fmt.Errorf("create channel invitation: %w", err)
		}
		if err := recordChannel(ctx, scope, audit.ChannelShareInvited, conversation.ID, nil); err != nil {
			return err
		}
		result = channelInvitationView(invitation.ID, conversation.ID, invitation.CreatedBy, *conversation.Name, invitation.CreatedAt, invitation.ExpiresAt)
		address := s.public.ChannelInvitation(token)
		result.Url = &address
		return nil
	})
	return result, err
}

// openChannelInvitations returns the open invitations of the space the acting member sees, of one channel or one
// invitation if asked: a private channel only for its members, as everywhere (SeesConversation).
func openChannelInvitations(ctx context.Context, scope *tenant.Scope, conversationID, invitationID *uuid.UUID) ([]openapi.ChannelInvitation, error) {
	rows, err := scope.Queries.ListOpenChannelInvitations(ctx, dbgen.ListOpenChannelInvitationsParams{
		SpaceID: scope.Space.ID, ReaderID: scope.Member.ID, ConversationID: conversationID, InvitationID: invitationID,
		MaxRows: maxChannelInvitations,
	})
	if err != nil {
		return nil, fmt.Errorf("list channel invitations: %w", err)
	}
	items := []openapi.ChannelInvitation{}
	for _, row := range rows {
		if SeesConversation(scope.Member, row.Kind, row.Joined) {
			items = append(items, channelInvitationView(row.ID, row.ConversationID, row.CreatedBy, row.ChannelName, row.CreatedAt, row.ExpiresAt))
		}
	}
	return items, nil
}

// ListChannelInvitations returns the open invitations of other spaces into channels of this one, or into one channel,
// which is not_found for whoever does not see it.
func (s *Service) ListChannelInvitations(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, conversationID *uuid.UUID) (openapi.ChannelInvitationList, error) {
	list := openapi.ChannelInvitationList{Items: []openapi.ChannelInvitation{}}
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if !scope.Member.Can(authz.ShareChannels, scope.Settings()) {
			return apierror.Forbidden()
		}
		if conversationID != nil {
			if err := CheckVisible(ctx, scope, *conversationID); err != nil {
				return err
			}
		}
		items, err := openChannelInvitations(ctx, scope, conversationID, nil)
		list.Items = items
		return err
	})
	return list, err
}

// GetChannelInvitation returns one open invitation, without its address.
func (s *Service) GetChannelInvitation(ctx context.Context, who tenant.Principal, spaceID, invitationID uuid.UUID) (openapi.ChannelInvitation, error) {
	var result openapi.ChannelInvitation
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if !scope.Member.Can(authz.ShareChannels, scope.Settings()) {
			return apierror.Forbidden()
		}
		items, err := openChannelInvitations(ctx, scope, nil, &invitationID)
		if err != nil {
			return err
		}
		if len(items) == 0 {
			return apierror.NotFound()
		}
		result = items[0]
		return nil
	})
	return result, err
}

// RevokeChannelInvitation takes an open invitation back.
func (s *Service) RevokeChannelInvitation(ctx context.Context, who tenant.Principal, spaceID, invitationID uuid.UUID) error {
	return s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if !scope.Member.Can(authz.ShareChannels, scope.Settings()) {
			return apierror.Forbidden()
		}
		items, err := openChannelInvitations(ctx, scope, nil, &invitationID)
		if err != nil {
			return err
		}
		if len(items) == 0 {
			return apierror.NotFound()
		}
		revoked, err := scope.Queries.RevokeChannelInvitation(ctx, dbgen.RevokeChannelInvitationParams{SpaceID: spaceID, ID: invitationID})
		if isNoRows(err) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("revoke channel invitation: %w", err)
		}
		return recordChannel(ctx, scope, audit.ChannelShareRevoked, revoked.ConversationID, nil)
	})
}

// PreviewChannelInvitation shows a signed-in account where an invitation link leads: the inviting space and the
// channel, while the invitation is open. Every other token answers the same as one that has run out.
func (s *Service) PreviewChannelInvitation(ctx context.Context, accountID uuid.UUID, token string) (openapi.ChannelInvitationPreview, error) {
	var result openapi.ChannelInvitationPreview
	hash, ok := secret.HashToken(token)
	if !ok {
		return result, apierror.InvitationGone()
	}
	err := s.tenants.AsAccount(ctx, accountID, func(work *tenant.Account) error {
		row, err := work.Queries.PreviewChannelInvitation(ctx, hash)
		if isNoRows(err) {
			return apierror.InvitationGone()
		}
		if err != nil {
			return fmt.Errorf("look at channel invitation: %w", err)
		}
		result = openapi.ChannelInvitationPreview{SpaceName: row.SpaceName, SpaceIcon: row.SpaceIcon, ChannelName: row.ChannelName, ExpiresAt: row.ExpiresAt}
		return nil
	})
	return result, err
}

// joinable checks the people an owner or admin puts into the copy of a shared channel: active people of the space,
// no guests, no bots, nobody external. It returns their accounts.
func joinable(ctx context.Context, scope *tenant.Scope, memberIDs []uuid.UUID) (map[uuid.UUID]uuid.UUID, error) {
	accounts := make(map[uuid.UUID]uuid.UUID, len(memberIDs))
	for _, memberID := range memberIDs {
		member, err := scope.Queries.GetMember(ctx, dbgen.GetMemberParams{SpaceID: scope.Space.ID, ID: memberID})
		if isNoRows(err) {
			return nil, invalidField("memberIds", apierror.FieldInvalid)
		}
		if err != nil {
			return nil, fmt.Errorf("load member: %w", err)
		}
		if member.Kind != memberKindPerson || member.Status != statusActive || member.Role == string(authz.RoleGuest) || member.AccountID == nil {
			return nil, invalidField("memberIds", apierror.FieldInvalid)
		}
		accounts[memberID] = *member.AccountID
	}
	return accounts, nil
}

// inOtherSpace returns which of the accounts are active members of the other space of a link: they take part
// there, not in this space's copy (docs/specification.md 3.27).
func inOtherSpace(ctx context.Context, queries *dbgen.Queries, peerSpaceID uuid.UUID, accounts []uuid.UUID) ([]uuid.UUID, error) {
	if len(accounts) == 0 {
		return nil, nil
	}
	found, err := queries.AccountsInPeer(ctx, dbgen.AccountsInPeerParams{PeerSpaceID: peerSpaceID, AccountIds: accounts})
	if err != nil {
		return nil, fmt.Errorf("look for members of the other space: %w", err)
	}
	return found, nil
}

// AcceptChannelInvitation connects a new private channel of this space to the channel an invitation of another
// space names. Whoever accepts and the people they name join it, except those who are active members of the
// other space and take part there. The other space links its channel by a job (SharedStartWorker).
func (s *Service) AcceptChannelInvitation(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, body openapi.SharedChannelCreate) (openapi.SharedChannelCreated, error) {
	var result openapi.SharedChannelCreated
	fields := &validate.Fields{}
	name := checkChannelName(fields, "name", body.Name)
	hash, ok := secret.HashToken(body.Token)
	if !ok {
		fields.Add("token", apierror.FieldInvalid)
	}
	if len(body.MemberIds) > MaxSharedChannelPeople {
		fields.Add("memberIds", apierror.FieldTooLong)
	}
	if err := fields.Err(); err != nil {
		return result, err
	}
	people := slices.Clone(body.MemberIds)
	slices.SortFunc(people, func(a, b uuid.UUID) int { return slices.Compare(a[:], b[:]) })
	people = slices.Compact(people)
	id, err := uuid.NewV7()
	if err != nil {
		return result, err
	}
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		result = openapi.SharedChannelCreated{}
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if !scope.Member.Can(authz.ShareChannels, scope.Settings()) {
			return apierror.Forbidden()
		}
		people := slices.Clone(people)
		if !slices.Contains(people, scope.Member.ID) {
			people = append(people, scope.Member.ID)
		}
		accounts, err := joinable(ctx, scope, people)
		if err != nil {
			return err
		}
		channels, err := scope.Queries.CountChannels(ctx, spaceID)
		if err != nil {
			return fmt.Errorf("count channels: %w", err)
		}
		if channels >= MaxChannelsPerSpace {
			return apierror.LimitReached("a space can have at most 1000 channels")
		}
		origin, err := scope.Queries.AcceptChannelInvitation(ctx, hash)
		if isNoRows(err) {
			return apierror.InvitationGone()
		}
		if err != nil {
			return fmt.Errorf("accept channel invitation: %w", err)
		}
		conversation, err := scope.Queries.CreateConversation(ctx, dbgen.CreateConversationParams{
			SpaceID: spaceID, ID: id, Kind: kindPrivate, Name: &name, CreatedBy: &scope.Member.ID,
		})
		if nameTaken(err) {
			return apierror.ChannelNameTaken()
		}
		if err != nil {
			return fmt.Errorf("create shared channel: %w", err)
		}
		link, err := scope.Queries.StartSharedConversation(ctx, dbgen.StartSharedConversationParams{
			SpaceID: spaceID, ConversationID: id, PeerSpaceID: origin.SpaceID, PeerConversationID: origin.ConversationID,
			PeerSpaceName: origin.SpaceName, Origin: false,
		})
		if err != nil {
			return fmt.Errorf("link shared channel: %w", err)
		}
		accountIDs := make([]uuid.UUID, 0, len(accounts))
		for _, accountID := range accounts {
			accountIDs = append(accountIDs, accountID)
		}
		elsewhere, err := inOtherSpace(ctx, scope.Queries, origin.SpaceID, accountIDs)
		if err != nil {
			return err
		}
		result.SkippedMemberIds = []uuid.UUID{}
		joining := make([]uuid.UUID, 0, len(people))
		for _, memberID := range people {
			if slices.Contains(elsewhere, accounts[memberID]) {
				result.SkippedMemberIds = append(result.SkippedMemberIds, memberID)
			} else {
				joining = append(joining, memberID)
			}
		}
		// A copy without anybody of this space would be a private channel nobody here sees: the invitation stays
		// unused, since the transaction ends here.
		if len(joining) == 0 {
			return apierror.MemberOfOtherSpace()
		}
		for _, memberID := range joining {
			if _, err := addMember(ctx, scope.Queries, &conversation, memberID); err != nil {
				return err
			}
			conversationsChanged(scope.Outbox, spaceID, memberID)
		}
		if err := recordChannel(ctx, scope, audit.ChannelCreated, id, map[string]any{"kind": kindPrivate}); err != nil {
			return err
		}
		if err := recordChannel(ctx, scope, audit.ChannelShared, id, map[string]any{"space": origin.SpaceName}); err != nil {
			return err
		}
		if err := s.sharedMembersChanged(ctx, scope.Tx, scope.Queries, spaceID, id); err != nil {
			return err
		}
		start := SharedStartArgs{
			SpaceID: origin.SpaceID, ConversationID: origin.ConversationID,
			PeerSpaceID: spaceID, PeerConversationID: id, PeerSpaceName: scope.Space.Name,
		}
		if _, err := s.jobs.InsertTx(ctx, scope.Tx, start, nil); err != nil {
			return fmt.Errorf("queue the link of the other space: %w", err)
		}
		own, err := membershipOf(ctx, scope.Queries, spaceID, id, scope.Member.ID)
		if err != nil {
			return err
		}
		if result.Conversation, err = view(ctx, scope, conversation, own); err != nil {
			return err
		}
		result.SharedChannel = sharedChannelView(link, name, kindPrivate, conversation.MemberCount)
		return nil
	})
	return result, err
}

func sharedChannelView(link dbgen.SharedConversation, name, kind string, members int32) openapi.SharedChannel {
	return openapi.SharedChannel{
		ConversationId: link.ConversationID, Name: name, Kind: openapi.ConversationKind(kind), SpaceName: link.PeerSpaceName,
		Origin: link.Origin, Since: link.CreatedAt, MemberCount: int(members),
	}
}

// ListSharedChannels returns the channels the space shares with other spaces now, for its owners and admins: those
// they see, as everywhere (SeesConversation).
func (s *Service) ListSharedChannels(ctx context.Context, who tenant.Principal, spaceID uuid.UUID) (openapi.SharedChannelList, error) {
	var list openapi.SharedChannelList
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.SharedChannelList{Items: []openapi.SharedChannel{}}
		if !scope.Member.Can(authz.ShareChannels, scope.Settings()) {
			return apierror.Forbidden()
		}
		rows, err := scope.Queries.ListSharedChannels(ctx, dbgen.ListSharedChannelsParams{SpaceID: spaceID, ReaderID: scope.Member.ID, MaxRows: maxSharedChannels})
		if err != nil {
			return fmt.Errorf("list shared channels: %w", err)
		}
		for _, row := range rows {
			if !SeesConversation(scope.Member, row.Kind, row.Joined) {
				continue
			}
			list.Items = append(list.Items, openapi.SharedChannel{
				ConversationId: row.ConversationID, Name: row.Name, Kind: openapi.ConversationKind(row.Kind), SpaceName: row.PeerSpaceName,
				Origin: row.Origin, Since: row.CreatedAt, MemberCount: int(row.MemberCount),
			})
		}
		return nil
	})
	return list, err
}

// sharedChannel returns the link of a shared channel of the space and the channel, not_found for anything else.
// reader, if set, is who asks: a channel they do not see is not there for them (SeesConversation).
func sharedChannel(ctx context.Context, queries *dbgen.Queries, spaceID, conversationID uuid.UUID, locked bool, reader *authz.Member) (dbgen.SharedConversation, dbgen.Conversation, error) {
	var link dbgen.SharedConversation
	var conversation dbgen.Conversation
	var err error
	if locked {
		conversation, err = queries.LockConversation(ctx, dbgen.LockConversationParams{SpaceID: spaceID, ID: conversationID})
	} else {
		conversation, err = queries.GetConversation(ctx, dbgen.GetConversationParams{SpaceID: spaceID, ID: conversationID})
	}
	if isNoRows(err) {
		return link, conversation, apierror.NotFound()
	}
	if err != nil {
		return link, conversation, fmt.Errorf("load channel: %w", err)
	}
	if reader != nil {
		own, err := membershipOf(ctx, queries, spaceID, conversationID, reader.ID)
		if err != nil {
			return link, conversation, err
		}
		if !SeesConversation(*reader, conversation.Kind, own != nil) {
			return link, conversation, apierror.NotFound()
		}
	}
	found, err := activeLink(ctx, queries, spaceID, conversationID)
	if err != nil {
		return link, conversation, err
	}
	if found == nil || !isChannel(conversation) {
		return link, conversation, apierror.NotFound()
	}
	return *found, conversation, nil
}

// GetSharedChannel returns the connection of a shared channel.
func (s *Service) GetSharedChannel(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID) (openapi.SharedChannel, error) {
	var result openapi.SharedChannel
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if !scope.Member.Can(authz.ShareChannels, scope.Settings()) {
			return apierror.Forbidden()
		}
		link, conversation, err := sharedChannel(ctx, scope.Queries, spaceID, conversationID, false, &scope.Member)
		if err != nil {
			return err
		}
		result = sharedChannelView(link, *conversation.Name, conversation.Kind, conversation.MemberCount)
		return nil
	})
	return result, err
}

// EndSharedChannel ends the connection of a shared channel from this side; the other space ends its side by a job.
func (s *Service) EndSharedChannel(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID) error {
	return s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if !scope.Member.Can(authz.ShareChannels, scope.Settings()) {
			return apierror.Forbidden()
		}
		if err := lockEnding(ctx, scope.Queries, spaceID, []uuid.UUID{conversationID}, false); err != nil {
			return err
		}
		link, conversation, err := sharedChannel(ctx, scope.Queries, spaceID, conversationID, true, &scope.Member)
		if err != nil {
			return err
		}
		return s.unshare(ctx, scope.Tx, scope.Queries, scope.Outbox, conversation, link, scope.Member.ID)
	})
}

// lockEnding locks channels whose sharing may end in this transaction, together with the direct messages that end with
// it if it was the last shared with the other space (endDirectLinks): all of them in the order of their IDs, and before
// a member or anything else that comes after a conversation (internal/lockorder). With leaving, somebody leaves these
// channels, and only a private one can go with that. The caller holds the lock of the space, under which every link
// starts: what is locked here is all that can end.
func lockEnding(ctx context.Context, queries *dbgen.Queries, spaceID uuid.UUID, channelIDs []uuid.UUID, leaving bool) error {
	direct, err := queries.ListDirectMessagesSharedAlong(ctx, dbgen.ListDirectMessagesSharedAlongParams{SpaceID: spaceID, ChannelIds: channelIDs, PrivateOnly: leaving})
	if err != nil {
		return fmt.Errorf("list direct messages shared along with channels: %w", err)
	}
	if err := queries.LockConversations(ctx, dbgen.LockConversationsParams{SpaceID: spaceID, Ids: slices.Concat(channelIDs, direct)}); err != nil {
		return fmt.Errorf("lock channels with the direct messages shared along: %w", err)
	}
	return nil
}

// lockDiscarding locks what goes with channels that may be taken out of use (discard): what may end with their sharing
// (lockEnding), and then the calls that run in them with the sessions that joined them, which come before members too.
// leaving is as there.
func lockDiscarding(ctx context.Context, queries *dbgen.Queries, spaceID uuid.UUID, channelIDs []uuid.UUID, leaving bool) error {
	if err := lockEnding(ctx, queries, spaceID, channelIDs, leaving); err != nil {
		return err
	}
	err := queries.LockCallsOfChannels(ctx, dbgen.LockCallsOfChannelsParams{SpaceID: spaceID, ChannelIds: channelIDs, PrivateOnly: leaving})
	if err != nil {
		return fmt.Errorf("lock the calls of channels: %w", err)
	}
	err = queries.LockJoinsOfChannels(ctx, dbgen.LockJoinsOfChannelsParams{SpaceID: spaceID, ChannelIds: channelIDs, PrivateOnly: leaving})
	if err != nil {
		return fmt.Errorf("lock who joined the calls of channels: %w", err)
	}
	return nil
}

// unshare ends the link of a conversation from this side, as whoever acts or the system (actor uuid.Nil), and tells
// the other space to end its side. The caller holds the lock of the space and has locked the conversation with
// lockEnding.
func (s *Service) unshare(ctx context.Context, tx pgx.Tx, queries *dbgen.Queries, outbox *tenant.Outbox, conversation dbgen.Conversation, link dbgen.SharedConversation, actor uuid.UUID) error {
	if err := s.endLink(ctx, tx, queries, outbox, conversation, link, actor, endedHere); err != nil {
		return err
	}
	end := SharedEndArgs{
		SpaceID: link.PeerSpaceID, ConversationID: link.PeerConversationID, PeerSpaceID: link.SpaceID, PeerConversationID: link.ConversationID,
	}
	if _, err := s.jobs.InsertTx(ctx, tx, end, nil); err != nil {
		return fmt.Errorf("queue the end of the other side: %w", err)
	}
	return nil
}

// endLink ends the link of a conversation in this space: nothing is copied any more. The external members of the
// other space leave a channel but stay the authors of what they wrote, and the participant of a direct message stays
// in it; whoever belongs to no conversation shared with that space any more counts as removed. With the last channel
// the two spaces share, their direct messages end as well. The caller holds the lock of the space and has locked the
// conversation with lockEnding.
func (s *Service) endLink(ctx context.Context, tx pgx.Tx, queries *dbgen.Queries, outbox *tenant.Outbox, conversation dbgen.Conversation, link dbgen.SharedConversation, actor uuid.UUID, by string) error {
	spaceID := conversation.SpaceID
	if _, err := queries.EndSharedConversation(ctx, dbgen.EndSharedConversationParams{SpaceID: spaceID, ConversationID: conversation.ID}); err != nil {
		if isNoRows(err) {
			return nil
		}
		return fmt.Errorf("end link of conversation: %w", err)
	}
	if isChannel(conversation) {
		removed, err := queries.RemoveExternalMembersOfPeer(ctx, dbgen.RemoveExternalMembersOfPeerParams{
			SpaceID: spaceID, ConversationID: conversation.ID, PeerSpaceID: link.PeerSpaceID,
		})
		if err != nil {
			return fmt.Errorf("take the other space's people out of the channel: %w", err)
		}
		if len(removed) > 0 {
			// The bots of the channel are not told of each of them, as nobody is told of everybody who joins a channel
			// at once (3.26): a busy channel would pause their subscriptions.
			if err := countMembers(ctx, queries, &conversation, -int32(len(removed))); err != nil {
				return err
			}
		}
		if _, err := queries.RevokeOpenChannelInvitations(ctx, dbgen.RevokeOpenChannelInvitationsParams{SpaceID: spaceID, ConversationID: conversation.ID}); err != nil {
			return fmt.Errorf("revoke open invitations of channel: %w", err)
		}
		if err := s.endDirectLinks(ctx, tx, queries, outbox, spaceID, link.PeerSpaceID); err != nil {
			return err
		}
	}
	if err := queries.RemoveUnsharedExternalMembers(ctx, dbgen.RemoveUnsharedExternalMembersParams{SpaceID: spaceID, PeerSpaceID: link.PeerSpaceID}); err != nil {
		return fmt.Errorf("mark the other space's people as gone: %w", err)
	}
	err := audit.Record(ctx, queries, spaceID, audit.Event{
		Action: audit.ChannelUnshared, Actor: actor, TargetType: audit.TargetConversation, Target: conversation.ID,
		Data: map[string]any{"space": link.PeerSpaceName, "by": by},
	})
	if err != nil {
		return err
	}
	if err := conversationChanged(ctx, queries, outbox, conversation, false); err != nil {
		return err
	}
	conversationMembersChanged(outbox, conversation)
	return nil
}

// endDirectLinks ends the links of the direct messages with the people of another space once this space shares no
// channel with it any more. The other space does the same when its side of the last channel ends. The caller has locked
// these direct messages along with the channel (lockEnding), before any member: a job that notifies about a message in
// one of them holds the conversation and then waits for its members, and holds no lock of the space. What is locked
// here is therefore held already, and is read again.
func (s *Service) endDirectLinks(ctx context.Context, tx pgx.Tx, queries *dbgen.Queries, outbox *tenant.Outbox, spaceID, peerSpaceID uuid.UUID) error {
	remaining, err := queries.ListSharedConversationsWithPeer(ctx, dbgen.ListSharedConversationsWithPeerParams{SpaceID: spaceID, PeerSpaceID: peerSpaceID})
	if err != nil {
		return fmt.Errorf("list conversations shared with the other space: %w", err)
	}
	var direct []dbgen.Conversation
	for _, conversationID := range remaining {
		conversation, err := queries.GetConversation(ctx, dbgen.GetConversationParams{SpaceID: spaceID, ID: conversationID})
		if isNoRows(err) {
			continue
		}
		if err != nil {
			return fmt.Errorf("load shared conversation: %w", err)
		}
		if isChannel(conversation) {
			return nil
		}
		direct = append(direct, conversation)
	}
	slices.SortFunc(direct, func(a, b dbgen.Conversation) int { return slices.Compare(a.ID[:], b.ID[:]) })
	for _, conversation := range direct {
		locked, err := queries.LockConversation(ctx, dbgen.LockConversationParams{SpaceID: spaceID, ID: conversation.ID})
		if isNoRows(err) {
			continue
		}
		if err != nil {
			return fmt.Errorf("lock shared direct message: %w", err)
		}
		link, err := activeLink(ctx, queries, spaceID, locked.ID)
		if err != nil {
			return err
		}
		if link == nil {
			continue
		}
		if err := s.endLink(ctx, tx, queries, outbox, locked, *link, uuid.Nil, endedHere); err != nil {
			return err
		}
	}
	return nil
}

// endSharingOf ends the link of a conversation that is going away (discard), if it has one. The caller has locked the
// conversation with lockEnding.
func (s *Service) endSharingOf(ctx context.Context, tx pgx.Tx, queries *dbgen.Queries, outbox *tenant.Outbox, spaceID, conversationID uuid.UUID) error {
	link, err := activeLink(ctx, queries, spaceID, conversationID)
	if err != nil || link == nil {
		return err
	}
	conversation, err := queries.GetConversation(ctx, dbgen.GetConversationParams{SpaceID: spaceID, ID: conversationID})
	if isNoRows(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("load conversation: %w", err)
	}
	return s.unshare(ctx, tx, queries, outbox, conversation, *link, uuid.Nil)
}

// SpaceDeleting ends every connection of a space that is being deleted, as if it ended them itself, and revokes its
// open channel invitations (docs/specification.md 3.27): restoring the space does not bring them back. The caller holds the lock of the space.
// The list holds every shared channel of the space (maxSharedChannels).
func (s *Service) SpaceDeleting(ctx context.Context, change Change) error {
	rows, err := change.Queries.ListSharedChannels(ctx, dbgen.ListSharedChannelsParams{SpaceID: change.SpaceID, ReaderID: change.Actor, MaxRows: maxSharedChannels})
	if err != nil {
		return fmt.Errorf("list shared channels: %w", err)
	}
	channelIDs := make([]uuid.UUID, 0, len(rows))
	for _, row := range rows {
		channelIDs = append(channelIDs, row.ConversationID)
	}
	if err := lockEnding(ctx, change.Queries, change.SpaceID, channelIDs, false); err != nil {
		return err
	}
	for _, row := range rows {
		link, conversation, err := sharedChannel(ctx, change.Queries, change.SpaceID, row.ConversationID, true, nil)
		if isNotFound(err) {
			continue
		}
		if err != nil {
			return err
		}
		if err := s.unshare(ctx, change.Tx, change.Queries, change.Outbox, conversation, link, change.Actor); err != nil {
			return err
		}
	}
	// What is still open goes too: restoring the space within the week would make its links valid again.
	if _, err := change.Queries.RevokeOpenChannelInvitationsOfSpace(ctx, change.SpaceID); err != nil {
		return fmt.Errorf("revoke open channel invitations: %w", err)
	}
	return nil
}

// sharedMembersChanged notes that who belongs to a conversation has changed and, if the conversation is shared,
// has the other space's copy follow (SharedMembersWorker). The caller holds the lock of the space.
func (s *Service) sharedMembersChanged(ctx context.Context, tx pgx.Tx, queries *dbgen.Queries, spaceID, conversationID uuid.UUID) error {
	seq, err := queries.CountMembersChange(ctx, dbgen.CountMembersChangeParams{SpaceID: spaceID, ConversationID: conversationID})
	if isNoRows(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("count change of shared conversation: %w", err)
	}
	if _, err := s.jobs.InsertTx(ctx, tx, SharedMembersArgs{SpaceID: spaceID, ConversationID: conversationID, Seq: seq}, nil); err != nil {
		return fmt.Errorf("queue copy of members: %w", err)
	}
	return nil
}

// SharedMemberShown has the copies of every conversation a member belongs to show the member's new name or picture.
func (s *Service) SharedMemberShown(ctx context.Context, tx pgx.Tx, queries *dbgen.Queries, spaceID, memberID uuid.UUID) error {
	conversations, err := queries.ListSharedConversationsOfMember(ctx, dbgen.ListSharedConversationsOfMemberParams{SpaceID: spaceID, MemberID: memberID})
	if err != nil {
		return fmt.Errorf("list shared conversations of member: %w", err)
	}
	for _, conversationID := range conversations {
		if err := s.sharedMembersChanged(ctx, tx, queries, spaceID, conversationID); err != nil {
			return err
		}
	}
	return nil
}

// StandInsOf returns the external members that stand for the account in the space, through memberships the account
// has in other spaces, the oldest first: an account that joins the space becomes the oldest (StandInJoined), and the
// others make way for its membership (StandInReturned), as all of them do for one who comes back.
func StandInsOf(ctx context.Context, queries *dbgen.Queries, spaceID, accountID uuid.UUID) ([]dbgen.ListAccountStandInsRow, error) {
	rows, err := queries.ListAccountStandIns(ctx, dbgen.ListAccountStandInsParams{SpaceID: spaceID, AccountID: &accountID})
	if err != nil {
		return nil, fmt.Errorf("look for the account's stand-ins: %w", err)
	}
	return rows, nil
}

// StandInJoined settles what follows when an account that had a stand-in in the space joins it itself and the stand-in
// has become its membership (docs/specification.md 3.27): somebody in both spaces takes part in a shared channel
// through the conversation of the space that shared it. Where this space shared the channel, the person leaves the other
// space's copy; where this space holds the copy, they leave it here. Both happen by a job, which locks the conversation
// in its turn; the caller holds the lock of the space and has the stand-in's row as it was.
func (s *Service) StandInJoined(ctx context.Context, change Change, standIn dbgen.ListAccountStandInsRow) error {
	conversations, err := change.Queries.ListSharedConversationsOfMember(ctx, dbgen.ListSharedConversationsOfMemberParams{SpaceID: change.SpaceID, MemberID: standIn.MemberID})
	if err != nil {
		return fmt.Errorf("list shared conversations of the stand-in: %w", err)
	}
	if err := change.Queries.DeleteExternalMember(ctx, dbgen.DeleteExternalMemberParams{SpaceID: change.SpaceID, MemberID: standIn.MemberID}); err != nil {
		return fmt.Errorf("forget whom the stand-in stood for: %w", err)
	}
	if err := change.Queries.DeleteMemberAvatar(ctx, dbgen.DeleteMemberAvatarParams{SpaceID: change.SpaceID, MemberID: standIn.MemberID}); err != nil {
		return fmt.Errorf("remove the stand-in's picture: %w", err)
	}
	for _, conversationID := range conversations {
		link, err := activeLink(ctx, change.Queries, change.SpaceID, conversationID)
		if err != nil {
			return err
		}
		if link == nil || link.PeerSpaceID != standIn.PeerSpaceID {
			continue
		}
		leave := SharedLeaveArgs{SpaceID: change.SpaceID, ConversationID: conversationID, MemberID: standIn.MemberID}
		if link.Origin {
			leave = SharedLeaveArgs{SpaceID: link.PeerSpaceID, ConversationID: link.PeerConversationID, MemberID: standIn.PeerMemberID}
			// The person is one of this side's own now: the other side shows them as a stand-in of this space.
			if err := s.sharedMembersChanged(ctx, change.Tx, change.Queries, change.SpaceID, conversationID); err != nil {
				return err
			}
		}
		if _, err := s.jobs.InsertTx(ctx, change.Tx, leave, nil); err != nil {
			return fmt.Errorf("queue leaving the other side: %w", err)
		}
	}
	return nil
}

// StandInReturned settles what follows when an account that has a stand-in in the space is a member of it itself under
// another member ID: one who was removed and comes back, or the account of a second stand-in (docs/specification.md
// 3.27). Somebody in both spaces takes part through the conversation of the space that shared it: in a channel this
// space shared with the stand-in's space, the member takes the stand-in's place and leaves that space's copy. In a
// copy here the stand-in stays, as the person who takes part through the other space. A job does it (SharedReturnArgs),
// which locks the conversations in its turn: the caller holds the invitation and the member already, which come after
// conversations in the order of locks (AGENTS.md).
func (s *Service) StandInReturned(ctx context.Context, change Change, standIn dbgen.ListAccountStandInsRow, memberID uuid.UUID) error {
	args := SharedReturnArgs{SpaceID: change.SpaceID, StandInID: standIn.MemberID, MemberID: memberID}
	if _, err := s.jobs.InsertTx(ctx, change.Tx, args, nil); err != nil {
		return fmt.Errorf("queue taking the stand-in's place: %w", err)
	}
	return nil
}

// takeStandInsPlace puts a member of this space into a channel it shared, in place of the stand-in standIn (uuid.Nil for
// none) of the same person, and has the other space's copy let go of them (peerMemberID): somebody in both spaces takes
// part through the space that shared the channel (docs/specification.md 3.27). The caller holds the lock of the space.
func (s *Service) takeStandInsPlace(ctx context.Context, tx pgx.Tx, queries *dbgen.Queries, outbox *tenant.Outbox, link dbgen.SharedConversation, standIn, memberID, peerMemberID uuid.UUID) error {
	spaceID := link.SpaceID
	conversation, err := queries.LockConversation(ctx, dbgen.LockConversationParams{SpaceID: spaceID, ID: link.ConversationID})
	if isNoRows(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("lock shared channel: %w", err)
	}
	if standIn != uuid.Nil {
		if err := s.forgetChannel(ctx, tx, queries, outbox, spaceID, conversation.ID, standIn); err != nil {
			return err
		}
		removed, err := queries.RemoveConversationMember(ctx, dbgen.RemoveConversationMemberParams{SpaceID: spaceID, ConversationID: conversation.ID, MemberID: standIn})
		if err != nil {
			return fmt.Errorf("take stand-in out of shared channel: %w", err)
		}
		if removed > 0 {
			if err := countMembers(ctx, queries, &conversation, -1); err != nil {
				return err
			}
			membersMoved(outbox, spaceID, conversation.ID, memberID, tenant.MemberLeft, standIn)
		}
	}
	added, err := addMember(ctx, queries, &conversation, memberID)
	if err != nil {
		return err
	}
	if added {
		membersMoved(outbox, spaceID, conversation.ID, memberID, tenant.MemberJoined, memberID)
	}
	leave := SharedLeaveArgs{SpaceID: link.PeerSpaceID, ConversationID: link.PeerConversationID, MemberID: peerMemberID}
	if _, err := s.jobs.InsertTx(ctx, tx, leave, nil); err != nil {
		return fmt.Errorf("queue leaving the other side: %w", err)
	}
	// The other side shows the person as one of this space's people now.
	if err := s.sharedMembersChanged(ctx, tx, queries, spaceID, conversation.ID); err != nil {
		return err
	}
	conversationsChanged(outbox, spaceID, memberID)
	conversationMembersChanged(outbox, conversation)
	return nil
}

// ForgetAccount has every space that holds a stand-in of an account that is being deleted forget it (docs/specification.md
// 3.1, 3.27): it shows no name and no picture any more, and the account's ID goes. So does its name in what a shared
// channel brought there of it as a forwarded message (3.32). It looks for the stand-ins themselves,
// across spaces, not for the links of the spaces the account was a member of: those may be gone with a copy or a space
// that was removed meanwhile. A copy that read the person before the deletion began does not name them after it
// either (markGone). queries belong to a transaction without a space (tenant.Unbound).
func (s *Service) ForgetAccount(ctx context.Context, tx pgx.Tx, queries *dbgen.Queries, accountID uuid.UUID) error {
	spaces, err := queries.SpacesWithStandInsOf(ctx, accountID)
	if err != nil {
		return fmt.Errorf("list spaces with stand-ins of account: %w", err)
	}
	for _, spaceID := range spaces {
		if _, err := s.jobs.InsertTx(ctx, tx, SharedForgetArgs{SpaceID: spaceID, AccountID: accountID}, nil); err != nil {
			return fmt.Errorf("queue forgetting the stand-ins: %w", err)
		}
	}
	return nil
}

// abandoned reports whether a private channel that lost a member is left without anybody of its own space: then
// nobody could ever enter it again, and it is deleted. Members of another space it is shared with do not count: they
// see their own space's copy, not this channel (docs/specification.md 3.5, 3.27).
func abandoned(ctx context.Context, queries *dbgen.Queries, spaceID, conversationID uuid.UUID, kind string, members int32) (bool, error) {
	if kind != kindPrivate {
		return false, nil
	}
	if members == 0 {
		return true, nil
	}
	// The same count as the warnings before leaving and removing show (Conversation.shared.ownMembers).
	counts, err := queries.CountOwnMembersAmong(ctx, dbgen.CountOwnMembersAmongParams{SpaceID: spaceID, ConversationIds: []uuid.UUID{conversationID}})
	if err != nil {
		return false, fmt.Errorf("count members of the space in channel: %w", err)
	}
	return len(counts) == 0 || counts[0].Members == 0, nil
}
