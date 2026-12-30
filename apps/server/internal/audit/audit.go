// Package audit records who changed what in a space (docs/specification.md 3.15). An entry is written in
// the transaction of the change it describes, so there is either both or neither. The application can add
// and read entries, never alter them.
package audit

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
)

// Actions as they are stored. An entry names the members and objects involved by id only; names and
// addresses stay where they live. The one exception is the name of a file removed from a message, which
// lives nowhere once the file is gone.
const (
	SpaceCreated  = "space.created"
	SpaceUpdated  = "space.updated"
	SpaceDeleted  = "space.deleted"
	SpaceRestored = "space.restored"
	SpaceExported = "space.exported"
	// A platform admin suspended the space or lifted that (docs/specification.md 3.37); the entry names nobody and says
	// ByOperator, as that of a deletion by a platform admin does.
	SpaceSuspended   = "space.suspended"
	SpaceUnsuspended = "space.unsuspended"
	// The periods after which messages are deleted (docs/specification.md 3.35): of the space, for its channels or for
	// its direct messages, and of one channel. Data says what applied before, what applies next and from when.
	SpaceRetentionChanged   = "space.retention_changed"
	ChannelRetentionChanged = "channel.retention_changed"
	MemberJoined            = "member.joined"
	MemberRoleChanged       = "member.role_changed"
	MemberDeactivated       = "member.deactivated"
	MemberReactivated       = "member.reactivated"
	MemberRemoved           = "member.removed"
	MemberLeft              = "member.left"
	InvitationCreated       = "invitation.created"
	InvitationRenewed       = "invitation.renewed"
	InvitationRevoked       = "invitation.revoked"
	ChannelCreated          = "channel.created"
	ChannelUpdated          = "channel.updated"
	ChannelDeleted          = "channel.deleted"
	// A member was added to a channel or taken out of it by somebody else; joining and leaving on one's own
	// leaves no entry.
	ChannelMemberAdded   = "channel.member_added"
	ChannelMemberRemoved = "channel.member_removed"
	// A member was named among those who may post in a channel while only certain people may, or the name was taken
	// back (docs/specification.md 3.5). A name that goes because the member leaves has no entry of its own.
	ChannelPosterAdded   = "channel.poster_added"
	ChannelPosterRemoved = "channel.poster_removed"
	// Roles the space makes for itself (docs/specification.md 3.3). Data names a role by its name at the time, with what it
	// allows, or what was added and removed: the role may be gone when somebody reads the log.
	RoleCreated = "role.created"
	RoleUpdated = "role.updated"
	RoleDeleted = "role.deleted"
	// User groups: created, changed (data names the fields), deleted, and a member added or taken out by
	// somebody. Leaving the space leaves its groups without an entry of their own: member.left says it.
	GroupCreated       = "group.created"
	GroupUpdated       = "group.updated"
	GroupDeleted       = "group.deleted"
	GroupMemberAdded   = "group.member_added"
	GroupMemberRemoved = "group.member_removed"
	// A message was deleted by somebody other than its author.
	MessageDeleted = "message.deleted"
	// A file was removed from a sent message by somebody other than its author. Data names the file by its name
	// as well: the file itself goes 30 days later, the entry stays.
	MessageFileRemoved = "message.file_removed"
	// The scan found malware in an uploaded file; the system blocked it. Data names what was found.
	FileBlocked = "file.blocked"
	// Bots and their tokens (docs/specification.md 3.22). The target of a token's entry is the token; data
	// names its bot and, when it was created, its scopes. No entry holds a token's secret.
	BotCreated   = "bot.created"
	BotUpdated   = "bot.updated"
	BotRemoved   = "bot.removed"
	TokenCreated = "token.created"
	TokenRevoked = "token.revoked"
	// Incoming webhooks (docs/specification.md 3.23): created, given a new address, revoked. The target is the
	// channel; data names the webhook and its bot. No entry holds an address.
	WebhookCreated  = "webhook.created"
	WebhookReissued = "webhook.reissued"
	WebhookRevoked  = "webhook.revoked"
	// Custom slash commands (docs/specification.md 3.10). The target is the bot a command answers as; data names the
	// command by its ID and its name at the time, never its address or secret.
	CommandCreated = "command.created"
	CommandUpdated = "command.updated"
	CommandRemoved = "command.removed"
	// Workflows (docs/specification.md 3.25): created, changed (data names the fields, never their content),
	// published (data names the hosts its web request steps call, never a path, a query or the secret),
	// unpublished, switched off by the system (data names the reason), given a new secret and removed, with the
	// workflow as the target; switched on and off in a channel, and given a new address there for the trigger
	// webhook, with the channel as the target and the workflow in data. No entry holds an address.
	WorkflowCreated         = "workflow.created"
	WorkflowUpdated         = "workflow.updated"
	WorkflowPublished       = "workflow.published"
	WorkflowUnpublished     = "workflow.unpublished"
	WorkflowDisabled        = "workflow.disabled"
	WorkflowRemoved         = "workflow.removed"
	WorkflowActivated       = "workflow.activated"
	WorkflowDeactivated     = "workflow.deactivated"
	WorkflowReissued        = "workflow.reissued"
	WorkflowAddressReissued = "workflow.address_reissued"
	// Event subscriptions of bots (docs/specification.md 3.26). The target is the bot; data names the subscription
	// by its ID and never holds its address or its secret.
	SubscriptionCreated  = "subscription.created"
	SubscriptionUpdated  = "subscription.updated"
	SubscriptionEnabled  = "subscription.enabled"
	SubscriptionReissued = "subscription.reissued"
	SubscriptionRemoved  = "subscription.removed"
	// A channel and another Space (docs/specification.md 3.27): an invitation of another Space into a channel is
	// created or revoked, the connection begins or ends. Each Space records what happens to its own channel; the
	// data names the other Space by its name only.
	ChannelShareInvited = "channel.share_invited"
	ChannelShareRevoked = "channel.share_revoked"
	ChannelShared       = "channel.shared"
	ChannelUnshared     = "channel.unshared"
	// The emoji of a Space (docs/specification.md 3.28): added and removed. The target is the emoji; data names it by
	// its name at the time, which outlives the emoji once nothing refers to it any more.
	EmojiCreated = "emoji.created"
	EmojiRemoved = "emoji.removed"
	// Connected applications (docs/specification.md 3.30): a member let one into the space, and it has access no more.
	// The target is the connection; data names the member, the application by its name and the host its identity comes
	// from, which live nowhere once the connection has ended, whether it may write, and why it ended. The schema writes
	// the entry of an end (nacho_end_connections), in the statement that ends the connection. No entry holds a token.
	ConnectionCreated = "connection.created"
	ConnectionEnded   = "connection.ended"
	// The import of a Slack workspace (docs/specification.md 3.34): its channels were chosen, all of them are there, or
	// what was written of them is gone again, because an owner cancelled it or the system could not go on. The target is
	// the space; data names the import by its ID and holds numbers, never a name out of the workspace.
	ImportStarted   = "import.started"
	ImportFinished  = "import.finished"
	ImportCancelled = "import.cancelled"
	ImportFailed    = "import.failed"
	// Domains whose addresses may join the space (docs/specification.md 3.36): added, proven, lapsed because the record
	// had been missing for too long, which nobody does, and removed. The target is the domain; data names it, as it lives
	// nowhere once it is removed.
	DomainAdded   = "domain.added"
	DomainProven  = "domain.proven"
	DomainLapsed  = "domain.lapsed"
	DomainRemoved = "domain.removed"
)

// Actions are all the actions the application records. The API description names them as well, so that
// clients have a text for each (docs/specification.md 3.15); a test holds both lists together.
var Actions = []string{
	SpaceCreated, SpaceUpdated, SpaceDeleted, SpaceRestored, SpaceExported, SpaceSuspended, SpaceUnsuspended,
	SpaceRetentionChanged,
	MemberJoined, MemberRoleChanged, MemberDeactivated, MemberReactivated, MemberRemoved, MemberLeft,
	InvitationCreated, InvitationRenewed, InvitationRevoked,
	ChannelCreated, ChannelUpdated, ChannelDeleted, ChannelMemberAdded, ChannelMemberRemoved,
	ChannelPosterAdded, ChannelPosterRemoved,
	ChannelRetentionChanged,
	RoleCreated, RoleUpdated, RoleDeleted,
	GroupCreated, GroupUpdated, GroupDeleted, GroupMemberAdded, GroupMemberRemoved,
	MessageDeleted, MessageFileRemoved,
	FileBlocked,
	BotCreated, BotUpdated, BotRemoved, TokenCreated, TokenRevoked,
	WebhookCreated, WebhookReissued, WebhookRevoked,
	CommandCreated, CommandUpdated, CommandRemoved,
	WorkflowCreated, WorkflowUpdated, WorkflowPublished, WorkflowUnpublished, WorkflowDisabled, WorkflowRemoved,
	WorkflowActivated, WorkflowDeactivated, WorkflowReissued, WorkflowAddressReissued,
	SubscriptionCreated, SubscriptionUpdated, SubscriptionEnabled, SubscriptionReissued, SubscriptionRemoved,
	ChannelShareInvited, ChannelShareRevoked, ChannelShared, ChannelUnshared,
	EmojiCreated, EmojiRemoved,
	ConnectionCreated, ConnectionEnded,
	ImportStarted, ImportFinished, ImportCancelled, ImportFailed,
	DomainAdded, DomainProven, DomainLapsed, DomainRemoved,
}

// Why a connected application lost its access, as an entry of ConnectionEnded tells it under reason. The schema adds
// expired, for a connection that ran out (nacho_remove_expired_connections).
const (
	// ConnectionDisconnected: the person ended it in their settings.
	ConnectionDisconnected = "disconnected"
	// ConnectionRevoked: the application gave its access back.
	ConnectionRevoked = "revoked"
	// ConnectionReused: a code or a refresh token came a second time, so somebody else has it.
	ConnectionReused = "reused"
	// ConnectionSecured: the password changed, a provider was unlinked, or whoever runs the installation ended the
	// sessions of the account.
	ConnectionSecured = "security"
	// ConnectionAccountDeleted: the person deleted their account.
	ConnectionAccountDeleted = "account_deleted"
)

// Reference is a key under which Data names a member or an object by id, with the kind of object.
type Reference struct {
	Key  string
	Kind string
}

// References are all such keys, in the order a reader of the log gets them.
var References = []Reference{
	{Key: "member", Kind: TargetMember},
	{Key: "author", Kind: TargetMember},
	{Key: "conversation", Kind: TargetConversation},
	{Key: "invitation", Kind: TargetInvitation},
	{Key: "bot", Kind: TargetMember},
	{Key: "workflow", Kind: TargetWorkflow},
}

// Kinds of objects an entry can point at.
const (
	TargetSpace        = "space"
	TargetMember       = "member"
	TargetInvitation   = "invitation"
	TargetConversation = "conversation"
	TargetMessage      = "message"
	TargetFile         = "file"
	TargetToken        = "token"
	TargetGroup        = "group"
	TargetRole         = "role"
	TargetWorkflow     = "workflow"
	TargetEmoji        = "emoji"
	TargetConnection   = "connection"
	TargetDomain       = "domain"
)

type Event struct {
	Action string
	// Actor is the member who acted; uuid.Nil when the system did.
	Actor      uuid.UUID
	TargetType string
	Target     uuid.UUID
	// Data holds what the action changed, without personal data.
	Data map[string]any
}

func (e Event) encodedData() ([]byte, error) {
	if len(e.Data) == 0 {
		return []byte("{}"), nil
	}
	data, err := json.Marshal(e.Data)
	if err != nil {
		return nil, fmt.Errorf("encode audit event: %w", err)
	}
	return data, nil
}

// Record writes event for the space the transaction of queries is bound to.
func Record(ctx context.Context, queries *dbgen.Queries, spaceID uuid.UUID, event Event) error {
	id, err := uuid.NewV7()
	if err != nil {
		return err
	}
	data, err := event.encodedData()
	if err != nil {
		return err
	}
	params := dbgen.InsertAuditEventParams{
		SpaceID:    spaceID,
		ID:         id,
		Action:     event.Action,
		TargetType: event.TargetType,
		Data:       data,
	}
	if event.Actor != uuid.Nil {
		params.ActorID = &event.Actor
	}
	if event.Target != uuid.Nil {
		params.TargetID = &event.Target
	}
	if err := queries.InsertAuditEvent(ctx, params); err != nil {
		return fmt.Errorf("record audit event %s: %w", event.Action, err)
	}
	return nil
}

// RecordEach writes event once for each of targets, which take the place of its Target, in one statement: what a
// member does to many objects at once is on record like each of them alone.
func RecordEach(ctx context.Context, queries *dbgen.Queries, spaceID uuid.UUID, event Event, targets []uuid.UUID) error {
	if len(targets) == 0 {
		return nil
	}
	data, err := event.encodedData()
	if err != nil {
		return err
	}
	ids := make([]uuid.UUID, len(targets))
	for i := range ids {
		if ids[i], err = uuid.NewV7(); err != nil {
			return err
		}
	}
	params := dbgen.InsertAuditEventsParams{
		SpaceID:    spaceID,
		Ids:        ids,
		Action:     event.Action,
		TargetType: event.TargetType,
		TargetIds:  targets,
		Data:       data,
	}
	if event.Actor != uuid.Nil {
		params.ActorID = &event.Actor
	}
	if err := queries.InsertAuditEvents(ctx, params); err != nil {
		return fmt.Errorf("record audit events %s: %w", event.Action, err)
	}
	return nil
}
