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
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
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
	// MaxChannelsPerSpace counts every channel that is not deleted, archived ones too.
	MaxChannelsPerSpace = 1000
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

const statusActive = "active"

// Jobs is the part of the job client the service needs.
type Jobs interface {
	InsertTx(ctx context.Context, tx pgx.Tx, args river.JobArgs, opts *river.InsertOpts) (*rivertype.JobInsertResult, error)
	InsertManyTx(ctx context.Context, tx pgx.Tx, params []river.InsertManyParams) ([]*rivertype.JobInsertResult, error)
	// JobDeleteTx takes back a job that is no longer needed: the one of a scheduled message that got a new time
	// or was deleted.
	JobDeleteTx(ctx context.Context, tx pgx.Tx, id int64) (*rivertype.JobRow, error)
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

// memberKindBot is how the database marks a bot among the members of a space (docs/specification.md 3.22).
const memberKindBot = "bot"

// memberRef shows a member next to a message or in a list. kind says whether it is a person or a bot. avatar
// is the picture they show in the space, their own there or that of their account, nil without one.
func memberRef(spaceID, id uuid.UUID, kind, name, status string, avatar *uuid.UUID) openapi.MemberRef {
	ref := openapi.MemberRef{Id: id, Kind: openapi.MemberKind(kind), Name: name, Status: openapi.MemberStatus(status)}
	if avatar != nil {
		address := urls.MemberAvatar(spaceID.String(), id.String(), avatar.String())
		ref.AvatarUrl = &address
	}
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

// conversationView shows a conversation to one member: own is their membership in it, nil without one,
// mentions in how many of the messages they have not read they are mentioned, pins how many of its messages
// are pinned. Only members see the last two.
func conversationView(conversation dbgen.Conversation, own *dbgen.GetConversationMemberRow, participants []openapi.MemberRef, mentions, pins int64) openapi.Conversation {
	view := openapi.Conversation{
		Id:           conversation.ID,
		Etag:         etag.Of(conversation.Version),
		Kind:         openapi.ConversationKind(conversation.Kind),
		Topic:        conversation.Topic,
		Description:  conversation.Description,
		IsDefault:    conversation.IsDefault,
		IsMain:       conversation.IsMain,
		ArchivedAt:   conversation.ArchivedAt,
		CreatedBy:    conversation.CreatedBy,
		MemberCount:  int(conversation.MemberCount),
		Participants: []openapi.MemberRef{},
		LastSeq:      conversation.LastSeq,
		CreatedAt:    conversation.CreatedAt,
	}
	if conversation.Name != nil {
		view.Name = *conversation.Name
	}
	if participants != nil {
		view.Participants = participants
	}
	if own != nil {
		pinCount := int(pins)
		view.Membership = &openapi.ConversationMembership{
			PinCount:          &pinCount,
			JoinedAt:          own.JoinedAt,
			LastReadSeq:       own.LastReadSeq,
			UnreadCount:       unread(conversation.LastSeq, own.LastReadSeq),
			MentionCount:      mentions,
			NotificationLevel: notificationLevel(conversation, own.NotificationLevel),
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

// SeesConversation reports whether a member sees a conversation of this kind: every public channel, any
// other only as one of its members. A private channel or a direct message of others is as good as not
// there (docs/specification.md 3.3). The space export follows the same rule.
func SeesConversation(kind string, member bool) bool {
	return member || kind == kindPublic
}

// visible finishes loading a conversation for the acting member: it returns their membership, or
// not_found for what they must not know about (SeesConversation). Whoever does not browse channels (a bot,
// authz.Member.BrowsesChannels) sees only the conversations they belong to, a public channel as well:
// somebody lets them in, they do not look around or join by themselves
// (docs/specification.md 3.22).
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
	if !SeesConversation(conversation.Kind, own != nil) || (own == nil && !scope.Member.BrowsesChannels()) {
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
		found[row.ConversationID] = append(found[row.ConversationID], memberRef(spaceID, row.ID, row.Kind, row.Name, row.Status, row.AvatarID))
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
	return conversationView(conversation, own, participants[conversation.ID], mentions[conversation.ID], pins[conversation.ID]), nil
}

// conversationChanged tells everybody who can see the conversation to load it again: the whole space for
// a public channel, and for one that was public until this change, its members otherwise.
func conversationChanged(outbox *tenant.Outbox, conversation dbgen.Conversation, wasPublic bool) {
	subject := events.ToConversation(conversation.SpaceID, conversation.ID)
	if conversation.Kind == kindPublic || wasPublic {
		subject = events.ToSpace(conversation.SpaceID)
	}
	outbox.Emit(subject, openapi.ConversationChangedEvent{
		Type: openapi.ConversationChanged, SpaceId: conversation.SpaceID, ConversationId: conversation.ID,
	})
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
// (docs/specification.md 3.25). actor is who did it: whoever joins or leaves on their own did it themselves.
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

// everyonesConversationsChanged tells all members of a space at once, after all of them were added to a
// channel: one event instead of one per member.
func everyonesConversationsChanged(outbox *tenant.Outbox, spaceID uuid.UUID) {
	outbox.Emit(events.ToSpace(spaceID), openapi.ConversationsChangedEvent{
		Type: openapi.ConversationsChanged, SpaceId: spaceID,
	})
}
