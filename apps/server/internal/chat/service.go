// Package chat holds the conversations of a space and what is said in them: channels with their default
// and main channel, direct messages, messages with their files and the read state. Every entry point checks the right of
// the acting member itself (docs/specification.md 3.5 to 3.7, 3.13).
//
// Locks are taken in the order space, then conversation. Whatever changes who belongs to a conversation
// or what kind of channel it is waits behind the lock of the space (Scope.Lock), like every change to the
// members of the space; sending and editing only lock the conversation, so that a busy channel does not
// hold up the rest of the space.
package chat

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/customstatus"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/retention"
	"github.com/u-nik/nacho-chat/apps/server/internal/searchengine"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// Limits. Clients read them from x-limits of openapi/openapi.yaml; a test keeps both in step.
const (
	MaxChannelNameLength         = 80
	MaxChannelTopicLength        = 250
	MaxChannelDescriptionLength  = 1000
	MaxDirectConversationMembers = 8
	MaxMessageLength             = 10000
	MaxMentionsPerMessage        = 50
	MaxReactionsPerMessage       = 20
	MaxPinsPerConversation       = 100
	// MaxVersionsPerMessage is how many earlier texts of a message are kept, the first one among them.
	MaxVersionsPerMessage   = 50
	MaxLinksPerConversation = 25
	MaxLinkTitleLength      = 80
	MaxLinkURLLength        = 2000
	// MaxChannelsPerSpace counts every channel that is not deleted, archived ones too.
	MaxChannelsPerSpace = 1000
	// MaxReadAllConversations bounds the list of MarkAllRead; without a list, it is the whole space.
	MaxReadAllConversations = 1000
	// MaxGroupMentionsPerMessage is how many groups a text may mention; they do not count toward
	// MaxMentionsPerMessage. A group with more active members than GroupMentionFreeMembers is a broadcast:
	// mentioning it in a channel needs the right of @channel (docs/specification.md 3.21).
	MaxGroupMentionsPerMessage = 5
	GroupMentionFreeMembers    = 50
	// MaxMembersPerGroup bounds a user group; internal/spaces enforces it.
	MaxMembersPerGroup = 1000
)

// Kinds of a conversation as the database stores them.
const (
	kindPublic  = "public"
	kindPrivate = "private"
	kindDM      = "dm"
	kindGroupDM = "group_dm"
)

const (
	statusActive  = "active"
	statusRemoved = "removed"
)

// Jobs is the part of the job client the service needs.
type Jobs interface {
	InsertTx(ctx context.Context, tx pgx.Tx, args river.JobArgs, opts *river.InsertOpts) (*rivertype.JobInsertResult, error)
	InsertManyTx(ctx context.Context, tx pgx.Tx, params []river.InsertManyParams) ([]*rivertype.JobInsertResult, error)
	// JobDeleteTx takes back a job that is no longer needed: the one of a scheduled message that got a new time
	// or was deleted.
	JobDeleteTx(ctx context.Context, tx pgx.Tx, id int64) (*rivertype.JobRow, error)
	// JobDeleteManyTx takes back the reminders of saved messages that go with the access to them; it passes over a job
	// that is running or that somebody else holds.
	JobDeleteManyTx(ctx context.Context, tx pgx.Tx, params *river.JobDeleteManyParams) (*river.JobDeleteManyResult, error)
	// JobListTx says which of those reminders still wait for their job.
	JobListTx(ctx context.Context, tx pgx.Tx, params *river.JobListParams) (*river.JobListResult, error)
}

type Service struct {
	tenants *tenant.Tenants
	jobs    Jobs
	public  *urls.Public
	store   Store
	now     func() time.Time
	// previews is the switch of the installation for link previews; fetcher calls their pages, in worker
	// only (LinkPreviews).
	previews bool
	fetcher  Fetcher
	// media is the media server of calls, nil where the installation has none; maxCallPeople is how many people may
	// be in one call at once (UseMedia).
	media         Media
	maxCallPeople int
	// engine is the search engine beside PostgreSQL, nil where the installation has none (UseSearchEngine).
	engine *searchengine.Engine
}

func NewService(tenants *tenant.Tenants, jobs Jobs, public *urls.Public, store Store) *Service {
	return &Service{tenants: tenants, jobs: jobs, public: public, store: store, now: time.Now}
}

func isNoRows(err error) bool {
	return errors.Is(err, pgx.ErrNoRows)
}

func isChannel(conversation dbgen.Conversation) bool {
	return conversation.Kind == kindPublic || conversation.Kind == kindPrivate
}

// nameTaken reports whether err is the refusal of a name another channel of the space already has.
func nameTaken(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "conversations_name_key"
}

func unread(lastSeq, lastReadSeq int64) int64 {
	return max(lastSeq-lastReadSeq, 0)
}

// readUpTo is up to where a member has read a conversation or a thread: what retention has removed, up to expiredSeq, is
// behind everybody (docs/specification.md 3.35).
func readUpTo(lastReadSeq, expiredSeq int64) int64 {
	return max(lastReadSeq, expiredSeq)
}

// How the database marks the kinds of members of a space: a person with an account, a bot (docs/specification.md
// 3.22), and the stand-in of somebody of another space in what the two share (3.27).
const (
	memberKindPerson   = "person"
	memberKindBot      = "bot"
	memberKindExternal = "external"
)

// memberRef shows a member next to a message or in a list. kind says whether it is a person or a bot, role
// what they are in the space: everybody sees who is a guest. avatar is the picture they show in the space,
// their own there or that of their account, nil without one. The status they gave themselves is missing: withStatus
// adds it.
func memberRef(spaceID, id uuid.UUID, kind, name, status, role string, avatar *uuid.UUID, externalSpace *string) openapi.MemberRef {
	ref := openapi.MemberRef{
		Id: id, Kind: openapi.MemberKind(kind), Name: name, Status: openapi.MemberStatus(status),
		Guest: role == string(authz.RoleGuest),
	}
	if kind == memberKindExternal {
		ref.ExternalSpace = externalSpace
	}
	if avatar != nil {
		address := urls.MemberAvatar(spaceID.String(), id.String(), avatar.String())
		ref.AvatarUrl = &address
	}
	return ref
}

// CustomRole names the role of the space somebody has, nil for whoever has a built-in one.
func CustomRole(held authz.Held) *openapi.CustomRole {
	if held.Own == nil {
		return nil
	}
	return &openapi.CustomRole{Id: held.Own.ID, Name: held.Own.Name}
}

// customRole is CustomRole for a member of a conversation: a guest who reads the list learns of no role the space made
// (docs/specification.md 3.3).
func customRole(scope *tenant.Scope, role string, id *uuid.UUID, name *string) *openapi.CustomRole {
	if !scope.Member.SeesWholeSpace() {
		return nil
	}
	return CustomRole(authz.Stored(role, id, name, nil))
}

// withStatus adds the status the member gave themselves (docs/specification.md 3.13), only where it is shown: at the
// author of a message, the people of a direct message and the members of a conversation. Everywhere else a member goes
// without it, so that it reaches nobody by the way: a guest who does not see the member, or an address outside.
func withStatus(ref openapi.MemberRef, spaceID uuid.UUID, own customstatus.Row) openapi.MemberRef {
	ref.CustomStatus = own.View(spaceID, ref.Status == openapi.MemberStatus(statusActive), time.Now())
	return ref
}

// mentionCounts returns in how many unread messages of each of the conversations the member is mentioned.
// A conversation without such a message is not in the result.
func mentionCounts(ctx context.Context, queries *dbgen.Queries, spaceID, memberID uuid.UUID, conversationIDs []uuid.UUID) (map[uuid.UUID]int64, error) {
	counts := map[uuid.UUID]int64{}
	if len(conversationIDs) == 0 {
		return counts, nil
	}
	rows, err := queries.CountUnreadMentions(ctx, dbgen.CountUnreadMentionsParams{
		SpaceID: spaceID, MemberID: memberID, ConversationIds: conversationIDs,
	})
	if err != nil {
		return nil, fmt.Errorf("count mentions: %w", err)
	}
	for _, row := range rows {
		counts[row.ConversationID] = row.Mentions
	}
	return counts, nil
}

// guestCounts returns how many guests belong to each of the conversations; one without any is missing.
func guestCounts(ctx context.Context, queries *dbgen.Queries, spaceID uuid.UUID, conversationIDs []uuid.UUID) (map[uuid.UUID]int, error) {
	counts := map[uuid.UUID]int{}
	if len(conversationIDs) == 0 {
		return counts, nil
	}
	rows, err := queries.CountGuestsIn(ctx, dbgen.CountGuestsInParams{SpaceID: spaceID, ConversationIds: conversationIDs})
	if err != nil {
		return nil, fmt.Errorf("count guests: %w", err)
	}
	for _, row := range rows {
		counts[row.ConversationID] = int(row.Guests)
	}
	return counts, nil
}

// conversationView shows a conversation to one member, viewer: own is their membership in it, nil without one,
// mentions in how many of the messages they have not read they are mentioned, pins how many of its messages
// are pinned. Only members see the last two. guests is how many guests belong to it.
func conversationView(viewer authz.Member, conversation dbgen.Conversation, own *dbgen.GetConversationMemberRow, participants []openapi.MemberRef, mentions, pins int64, guests int) openapi.Conversation {
	view := openapi.Conversation{
		Id:                conversation.ID,
		Etag:              etag.Of(conversation.Version),
		Kind:              openapi.ConversationKind(conversation.Kind),
		Topic:             conversation.Topic,
		Description:       conversation.Description,
		IsDefault:         conversation.IsDefault,
		IsMain:            conversation.IsMain,
		ArchivedAt:        conversation.ArchivedAt,
		PostingRestricted: &conversation.PostingRestricted,
		RepliesRestricted: &conversation.RepliesRestricted,
		CreatedBy:         conversation.CreatedBy,
		MemberCount:       int(conversation.MemberCount),
		GuestCount:        guests,
		Participants:      []openapi.MemberRef{},
		LastSeq:           conversation.LastSeq,
		ExpiredSeq:        &conversation.ExpiredSeq,
		Retention:         RetentionView(retention.ExceptionOf(conversation), time.Now()),
		CreatedAt:         conversation.CreatedAt,
	}
	if conversation.Name != nil {
		view.Name = *conversation.Name
	}
	if participants != nil {
		view.Participants = participants
	}
	if own != nil {
		pinCount := int(pins)
		posting := postingOf(conversation, own.MayPost)
		canPost, canReply := viewer.CanPost(posting), viewer.CanReply(posting)
		readSeq := readUpTo(own.LastReadSeq, conversation.ExpiredSeq)
		view.Membership = &openapi.ConversationMembership{
			PinCount:          &pinCount,
			CanPost:           &canPost,
			CanReply:          &canReply,
			JoinedAt:          own.JoinedAt,
			LastReadSeq:       readSeq,
			UnreadCount:       unread(conversation.LastSeq, readSeq),
			MentionCount:      mentions,
			NotificationLevel: notificationLevel(conversation, own.NotificationLevel),
			Favorite:          &own.Favorite,
		}
	}
	return view
}

// membershipOf returns what the conversation is to the member, nil if they do not belong to it.
func membershipOf(ctx context.Context, queries *dbgen.Queries, spaceID, conversationID, memberID uuid.UUID) (*dbgen.GetConversationMemberRow, error) {
	row, err := queries.GetConversationMember(ctx, dbgen.GetConversationMemberParams{
		SpaceID: spaceID, ConversationID: conversationID, MemberID: memberID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("load membership in conversation: %w", err)
	}
	return &row, nil
}

// SeesConversation reports whether viewer sees a conversation of this kind: every public channel if they
// browse channels (authz.Member.BrowsesChannels), any other only as one of its members. A private channel or
// a direct message of others is as good as not there, and so is every conversation a guest or a bot does not
// belong to, a public channel as well: somebody lets them in, they do not look around or join by themselves
// (docs/specification.md 3.3, 3.22). The space export follows the same rule.
func SeesConversation(viewer authz.Member, kind string, member bool) bool {
	return member || (kind == kindPublic && viewer.BrowsesChannels())
}

// visible finishes loading a conversation for the acting member: it returns their membership, or
// not_found for what they must not know about (SeesConversation).
func visible(ctx context.Context, scope *tenant.Scope, conversation dbgen.Conversation, err error) (*dbgen.GetConversationMemberRow, error) {
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.NotFound()
	}
	if err != nil {
		return nil, fmt.Errorf("load conversation: %w", err)
	}
	own, err := membershipOf(ctx, scope.Queries, scope.Space.ID, conversation.ID, scope.Member.ID)
	if err != nil {
		return nil, err
	}
	if !SeesConversation(scope.Member, conversation.Kind, own != nil) {
		return nil, apierror.NotFound()
	}
	return own, nil
}

// CheckVisible is not_found unless the acting member may see the conversation, as for every route of it.
func CheckVisible(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID) error {
	_, _, err := find(ctx, scope, conversationID)
	return err
}

// find returns a conversation the acting member can see, and their membership in it.
func find(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID) (dbgen.Conversation, *dbgen.GetConversationMemberRow, error) {
	conversation, err := scope.Queries.GetConversation(ctx, dbgen.GetConversationParams{SpaceID: scope.Space.ID, ID: conversationID})
	own, err := visible(ctx, scope, conversation, err)
	return conversation, own, err
}

// lock is find for a change: the conversation stays as it is until the transaction ends.
func lock(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID) (dbgen.Conversation, *dbgen.GetConversationMemberRow, error) {
	conversation, err := scope.Queries.LockConversation(ctx, dbgen.LockConversationParams{SpaceID: scope.Space.ID, ID: conversationID})
	own, err := visible(ctx, scope, conversation, err)
	return conversation, own, err
}

// participantsOf returns the people in the given direct messages. Channels have none: their members are
// a list of its own.
func participantsOf(ctx context.Context, queries *dbgen.Queries, spaceID uuid.UUID, conversations []dbgen.Conversation) (map[uuid.UUID][]openapi.MemberRef, error) {
	var ids []uuid.UUID
	for _, conversation := range conversations {
		if !isChannel(conversation) {
			ids = append(ids, conversation.ID)
		}
	}
	found := map[uuid.UUID][]openapi.MemberRef{}
	if len(ids) == 0 {
		return found, nil
	}
	rows, err := queries.ListParticipants(ctx, dbgen.ListParticipantsParams{SpaceID: spaceID, ConversationIds: ids})
	if err != nil {
		return nil, fmt.Errorf("list participants: %w", err)
	}
	for _, row := range rows {
		ref := memberRef(spaceID, row.ID, row.Kind, row.Name, row.Status, row.Role, row.AvatarID, row.ExternalSpace)
		found[row.ConversationID] = append(found[row.ConversationID], withStatus(ref, spaceID, customstatus.Row{
			Emoji: row.CustomStatusEmoji, Text: row.CustomStatusText, Until: row.CustomStatusUntil,
			EmojiID: row.StatusEmojiID, EmojiName: row.StatusEmojiName, EmojiImage: row.StatusEmojiImage, EmojiAnimated: row.StatusEmojiAnimated,
		}))
	}
	return found, nil
}

// view shows one conversation to the acting member.
func view(ctx context.Context, scope *tenant.Scope, conversation dbgen.Conversation, own *dbgen.GetConversationMemberRow) (openapi.Conversation, error) {
	participants, err := participantsOf(ctx, scope.Queries, scope.Space.ID, []dbgen.Conversation{conversation})
	if err != nil {
		return openapi.Conversation{}, err
	}
	var mentions, pins map[uuid.UUID]int64
	if own != nil {
		mentions, err = mentionCounts(ctx, scope.Queries, scope.Space.ID, scope.Member.ID, []uuid.UUID{conversation.ID})
		if err != nil {
			return openapi.Conversation{}, err
		}
		if pins, err = pinCounts(ctx, scope.Queries, scope.Space.ID, []uuid.UUID{conversation.ID}); err != nil {
			return openapi.Conversation{}, err
		}
	}
	guests, err := guestCounts(ctx, scope.Queries, scope.Space.ID, []uuid.UUID{conversation.ID})
	if err != nil {
		return openapi.Conversation{}, err
	}
	views := []openapi.Conversation{conversationView(scope.Member, conversation, own, participants[conversation.ID], mentions[conversation.ID], pins[conversation.ID], guests[conversation.ID])}
	if err := annotateShared(ctx, scope.Queries, scope.Space.ID, views); err != nil {
		return openapi.Conversation{}, err
	}
	if err := annotateCalls(ctx, scope.Queries, scope.Space.ID, views); err != nil {
		return openapi.Conversation{}, err
	}
	if err := annotateSeen(ctx, scope, views); err != nil {
		return openapi.Conversation{}, err
	}
	return views[0], nil
}

// maxNotifiedGuests bounds how many guests one change tells on their own subject. Nobody comes close; whoever
// is beyond it learns of the change when their browser loads again.
const maxNotifiedGuests = 1000

// SeesMember reports whether the acting member sees the member other: everybody does, except a guest, who
// sees themselves and whoever shares a conversation with them (docs/specification.md 3.3), and except an external
// member, whom only who sees a conversation they belong to sees (3.27). It is the one rule for lists, searches,
// suggestions, profiles, pictures, mentions and presence.
func SeesMember(ctx context.Context, scope *tenant.Scope, other uuid.UUID) (bool, error) {
	if other == scope.Member.ID {
		return true, nil
	}
	if scope.Member.SeesWholeSpace() {
		// Except an external member, whom only who sees a conversation they belong to sees (docs/specification.md
		// 3.27). Somebody who does not exist is left to the caller.
		visible, err := scope.Queries.ExternalMemberVisible(ctx, dbgen.ExternalMemberVisibleParams{SpaceID: scope.Space.ID, MemberID: other, ViewerID: scope.Member.ID})
		if isNoRows(err) {
			return true, nil
		}
		if err != nil {
			return false, fmt.Errorf("check external member: %w", err)
		}
		return visible, nil
	}
	shares, err := scope.Queries.SharesConversation(ctx, dbgen.SharesConversationParams{
		SpaceID: scope.Space.ID, MemberID: scope.Member.ID, OtherID: other,
	})
	if err != nil {
		return false, fmt.Errorf("check shared conversation: %w", err)
	}
	return shares, nil
}

// seenMembers returns which of ids the acting member sees (SeesMember).
func seenMembers(ctx context.Context, scope *tenant.Scope, ids []uuid.UUID) (map[uuid.UUID]bool, error) {
	seen := make(map[uuid.UUID]bool, len(ids))
	if scope.Member.SeesWholeSpace() {
		for _, id := range ids {
			seen[id] = true
		}
		return seen, nil
	}
	if len(ids) == 0 {
		return seen, nil
	}
	rows, err := scope.Queries.ListVisibleMemberIDs(ctx, dbgen.ListVisibleMemberIDsParams{
		SpaceID: scope.Space.ID, Ids: ids, GuestID: scope.Member.ID,
	})
	if err != nil {
		return nil, fmt.Errorf("check shared conversations: %w", err)
	}
	for _, id := range rows {
		seen[id] = true
	}
	return seen, nil
}

// conversationChanged tells everybody who can see the conversation to load it again: the whole space for
// a public channel, and for one that was public until this change, its members otherwise. The guests of
// such a channel do not listen to the whole space; they hear it on their own subject.
func conversationChanged(ctx context.Context, queries *dbgen.Queries, outbox *tenant.Outbox, conversation dbgen.Conversation, wasPublic bool) error {
	event := openapi.ConversationChangedEvent{
		Type: openapi.ConversationChanged, SpaceId: conversation.SpaceID, ConversationId: conversation.ID,
	}
	if conversation.Kind != kindPublic && !wasPublic {
		outbox.Emit(events.ToConversation(conversation.SpaceID, conversation.ID), event)
		return nil
	}
	outbox.Emit(events.ToSpace(conversation.SpaceID), event)
	guests, err := guestsOf(ctx, queries, conversation)
	if err != nil {
		return err
	}
	for _, guest := range guests {
		outbox.Emit(events.ToMember(conversation.SpaceID, guest), event)
	}
	return nil
}

// conversationMembersChanged tells the members of a conversation that somebody came or went. The rest of
// the space does not hear of it, public channel or not: a channel with much coming and going would have
// every browser of the space load it again each time.
func conversationMembersChanged(outbox *tenant.Outbox, conversation dbgen.Conversation) {
	outbox.Emit(events.ToConversation(conversation.SpaceID, conversation.ID), openapi.ConversationChangedEvent{
		Type: openapi.ConversationChanged, SpaceId: conversation.SpaceID, ConversationId: conversation.ID,
	})
}

// membersMoved tells the bots that subscribed to a conversation that members joined or left it
// (docs/specification.md 3.26). actor is who did it: whoever joins or leaves on their own did it themselves.
func membersMoved(outbox *tenant.Outbox, spaceID, conversationID, actor uuid.UUID, kind tenant.OccurrenceKind, members ...uuid.UUID) {
	for _, member := range members {
		outbox.Occur(tenant.Occurrence{Kind: kind, SpaceID: spaceID, ConversationID: conversationID, MemberID: member, Actor: actor})
	}
}

// conversationsChanged tells one member that they belong to other conversations than before. It makes
// their connections listen elsewhere. Where it adds a conversation it goes out after the other events of
// the change, so that the browser asks once the connection follows; where it takes one away it goes out
// before them, so that nothing the leaving causes reaches the one who left (docs/specification.md 5.8).
func conversationsChanged(outbox *tenant.Outbox, spaceID, memberID uuid.UUID) {
	outbox.Emit(events.ToMember(spaceID, memberID), openapi.ConversationsChangedEvent{
		Type: openapi.ConversationsChanged, SpaceId: spaceID,
	})
}

// TellGuests tells each of the guests, on their own devices, that whom they see has changed: their browsers
// reload what shows members, and their connections learn anew whose status they may hear. It is the
// members.changed that the rest of the space hears on the subject of the space, which a guest does not
// listen to (docs/specification.md 5.8).
func TellGuests(outbox *tenant.Outbox, spaceID uuid.UUID, guests []uuid.UUID) {
	for _, guest := range guests {
		outbox.Emit(events.ToMember(spaceID, guest), openapi.SpaceChangedEvent{Type: openapi.MembersChanged, SpaceId: spaceID})
	}
}

// GuestsSharingWith returns the active guests who share a conversation with one of the members, each once
// and none of the members themselves.
func GuestsSharingWith(ctx context.Context, queries *dbgen.Queries, spaceID uuid.UUID, members ...uuid.UUID) ([]uuid.UUID, error) {
	guests, err := queries.ListGuestsSharingWith(ctx, dbgen.ListGuestsSharingWithParams{SpaceID: spaceID, MemberIds: members, MaxRows: maxNotifiedGuests})
	if err != nil {
		return nil, fmt.Errorf("list guests who share a conversation: %w", err)
	}
	if len(guests) == maxNotifiedGuests {
		slog.WarnContext(ctx, "more guests share a conversation with a member than hear of a change", "spaceId", spaceID)
	}
	return guests, nil
}

// TellGuestsAbout tells the guests who share a conversation with one of the members that something about
// them has changed: their role or status, or that they have come or left. The caller asks after the change
// where it adds what guests share, and before it where it takes it away.
func TellGuestsAbout(ctx context.Context, queries *dbgen.Queries, outbox *tenant.Outbox, spaceID uuid.UUID, members ...uuid.UUID) error {
	guests, err := GuestsSharingWith(ctx, queries, spaceID, members...)
	if err != nil {
		return err
	}
	TellGuests(outbox, spaceID, guests)
	return nil
}

// ShowGuestsMember tells the guests who share a conversation with the member that the member goes by another
// name or picture: member.updated, as the rest of the space hears it on the subject of the space. A member
// who is a guest themselves (guest) hears it there as well, for their other devices.
func ShowGuestsMember(ctx context.Context, queries *dbgen.Queries, outbox *tenant.Outbox, spaceID, member uuid.UUID, guest bool) error {
	guests, err := GuestsSharingWith(ctx, queries, spaceID, member)
	if err != nil {
		return err
	}
	if guest {
		guests = append(guests, member)
	}
	showGuests(outbox, spaceID, guests, member)
	return nil
}

// showGuests tells each of the guests to load the member anew.
func showGuests(outbox *tenant.Outbox, spaceID uuid.UUID, guests []uuid.UUID, member uuid.UUID) {
	for _, guest := range guests {
		outbox.Emit(events.ToMember(spaceID, guest), openapi.MemberUpdatedEvent{Type: openapi.MemberUpdated, SpaceId: spaceID, MemberId: member})
	}
}

// guestsOf returns the active guests of a conversation, whom an event for it reaches on their own subject.
func guestsOf(ctx context.Context, queries *dbgen.Queries, conversation dbgen.Conversation) ([]uuid.UUID, error) {
	guests, err := queries.ListGuestsOfConversation(ctx, dbgen.ListGuestsOfConversationParams{
		SpaceID: conversation.SpaceID, ConversationID: conversation.ID, MaxRows: maxNotifiedGuests,
	})
	if err != nil {
		return nil, fmt.Errorf("list guests of conversation: %w", err)
	}
	if len(guests) == maxNotifiedGuests {
		slog.WarnContext(ctx, "conversation has more guests than hear of a change", "spaceId", conversation.SpaceID, "conversationId", conversation.ID)
	}
	return guests, nil
}

// guestsSeeOthers tells the guests of a conversation that whom they see has changed: somebody came or went
// there, everybody was put into the channel, it is gone, or a direct conversation was opened with them. A
// guest who came or went hears it next to conversations.changed. Where somebody goes, the caller lists the
// guests before (guestsOf) and tells them itself, so that the one who went is among them.
func guestsSeeOthers(ctx context.Context, queries *dbgen.Queries, outbox *tenant.Outbox, conversation dbgen.Conversation) error {
	guests, err := guestsOf(ctx, queries, conversation)
	if err != nil {
		return err
	}
	TellGuests(outbox, conversation.SpaceID, guests)
	return nil
}

// everyonesConversationsChanged tells all members of a space at once, after all of them were added to a
// channel: one event instead of one per member.
func everyonesConversationsChanged(outbox *tenant.Outbox, spaceID uuid.UUID) {
	outbox.Emit(events.ToSpace(spaceID), openapi.ConversationsChangedEvent{
		Type: openapi.ConversationsChanged, SpaceId: spaceID,
	})
}
