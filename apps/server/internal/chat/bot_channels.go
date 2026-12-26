package chat

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// What a bot that acts for somebody needs of a channel: the bot of an incoming webhook (docs/specification.md
// 3.23) and the bot of a workflow (3.25). The webhooks belong to internal/spaces, next to the bots they post as,
// the workflows to internal/workflows; their channels, and what they post there through Send, are this package's.

// BotChannel is a channel a bot is let into for an incoming webhook or a workflow, locked in the transaction of
// whoever sets that up (LockBotChannel).
type BotChannel struct {
	conversation dbgen.Conversation
}

// ID is the channel's.
func (c BotChannel) ID() uuid.UUID {
	return c.conversation.ID
}

// Open is conversation_archived for an archived channel: it takes no new webhook and no new workflow.
func (c BotChannel) Open() error {
	if c.conversation.ArchivedAt != nil {
		return apierror.ConversationArchived()
	}
	return nil
}

// LockBotChannel locks the channel a webhook is created for or a workflow is switched on in, and checks that
// whoever does it may let the bot in: a channel they see and may add others to. A direct message takes neither.
// The caller holds the lock of the space and locks the bot after this, as a member comes after its conversation.
func LockBotChannel(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID) (BotChannel, error) {
	conversation, own, err := lock(ctx, scope, conversationID)
	if err != nil {
		return BotChannel{}, err
	}
	if !isChannel(conversation) || !scope.Member.CanAddToChannel(own != nil, conversation.Kind == kindPublic, false) {
		return BotChannel{}, apierror.Forbidden()
	}
	return BotChannel{conversation: conversation}, nil
}

// ErrNoSuchChannel means that a step of a workflow names no channel its bot could post into for whoever saves it
// (AdmitBot), or no channel a condition could compare with (CheckChannel).
var ErrNoSuchChannel = errors.New("chat: no such channel")

// AdmitBot locks a channel that a step of a workflow names, and makes sure that the workflow's bot may belong to it. A
// channel the bot is in already needs nothing: whoever manages bots reaches what a bot belongs to
// (docs/specification.md 3.22). Into any other the acting member lets it, under the rule of LockBotChannel:
// forbidden without the right to add others, conversation_archived for an archived channel. ErrNoSuchChannel is a
// channel that does not exist, a direct message, and one the bot is not in and the acting member does not see. The
// caller holds the lock of the space and admits into several channels in the order of their ID. The bot joins with
// LetBotIn, once the workflow is locked as well.
func AdmitBot(ctx context.Context, scope *tenant.Scope, conversationID, botID uuid.UUID) (BotChannel, error) {
	conversation, err := scope.Queries.LockConversation(ctx, dbgen.LockConversationParams{SpaceID: scope.Space.ID, ID: conversationID})
	if isNoRows(err) {
		return BotChannel{}, ErrNoSuchChannel
	}
	if err != nil {
		return BotChannel{}, fmt.Errorf("lock conversation: %w", err)
	}
	if !isChannel(conversation) {
		return BotChannel{}, ErrNoSuchChannel
	}
	channel := BotChannel{conversation: conversation}
	inside, err := membershipOf(ctx, scope.Queries, scope.Space.ID, conversationID, botID)
	if err != nil || inside != nil {
		return channel, err
	}
	own, err := membershipOf(ctx, scope.Queries, scope.Space.ID, conversationID, scope.Member.ID)
	if err != nil {
		return BotChannel{}, err
	}
	if !SeesConversation(scope.Member, conversation.Kind, own != nil) {
		return BotChannel{}, ErrNoSuchChannel
	}
	if !scope.Member.CanAddToChannel(own != nil, conversation.Kind == kindPublic, false) {
		return BotChannel{}, apierror.Forbidden()
	}
	return channel, channel.Open()
}

// CheckChannel makes sure a channel a condition of a workflow compares with is a channel the acting member sees.
// ErrNoSuchChannel is one that does not exist, one they do not see, and a direct message, also one of their own: a
// run's channel is never one (docs/specification.md 3.25). It locks nothing, and the bot joins nothing.
func CheckChannel(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID) error {
	conversation, _, err := find(ctx, scope, conversationID)
	if isNotFound(err) {
		return ErrNoSuchChannel
	}
	if err != nil {
		return err
	}
	if !isChannel(conversation) {
		return ErrNoSuchChannel
	}
	return nil
}

// ChannelNames returns the names of those of these channels the acting member sees, by ID, as the notifications name
// the channels of a message (channelNames), for the file of a workflow, which names the channels of its steps
// (docs/specification.md 3.25). A direct message, a channel they do not see and one that is gone are missing.
func ChannelNames(ctx context.Context, scope *tenant.Scope, ids []uuid.UUID) (map[uuid.UUID]string, error) {
	names := make(map[uuid.UUID]string, len(ids))
	if len(ids) == 0 {
		return names, nil
	}
	rows, err := scope.Queries.ListVisibleChannelNames(ctx, dbgen.ListVisibleChannelNamesParams{
		SpaceID: scope.Space.ID, Ids: ids, MemberID: scope.Member.ID, SeesPublic: scope.Member.SeesWholeSpace(),
	})
	if err != nil {
		return nil, fmt.Errorf("load names of channels: %w", err)
	}
	for _, row := range rows {
		if row.Name != nil {
			names[row.ID] = *row.Name
		}
	}
	return names, nil
}

// Readable returns a conversation the acting member belongs to, as reading what is said in it asks: not_found for
// one they do not see, forbidden for a public channel they have not joined. channel says whether it is a channel
// and no direct message, open whether it takes messages, which an archived channel does not.
func Readable(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID) (channel, open bool, err error) {
	conversation, err := readable(ctx, scope, conversationID)
	if err != nil {
		return false, false, err
	}
	return isChannel(conversation), conversation.ArchivedAt == nil, nil
}

// LetBotIn puts the bot of a new webhook or of a workflow into a channel, as adding it by hand does, unless it is
// there already.
func (s *Service) LetBotIn(ctx context.Context, scope *tenant.Scope, channel BotChannel, botID uuid.UUID) error {
	conversation := channel.conversation
	existing, err := membershipOf(ctx, scope.Queries, scope.Space.ID, conversation.ID, botID)
	if err != nil || existing != nil {
		return err
	}
	if err := s.forgetChannel(ctx, scope.Tx, scope.Queries, scope.Outbox, scope.Space.ID, conversation.ID, botID); err != nil {
		return err
	}
	added, err := addMember(ctx, scope.Queries, &conversation, botID)
	if err != nil || !added {
		return err
	}
	if err := recordChannel(ctx, scope, audit.ChannelMemberAdded, conversation.ID, map[string]any{"member": botID.String()}); err != nil {
		return err
	}
	// In a shared channel, the other space's copy shows the bot as well (docs/specification.md 3.27).
	if err := s.sharedMembersChanged(ctx, scope.Tx, scope.Queries, scope.Space.ID, conversation.ID); err != nil {
		return err
	}
	membersMoved(scope.Outbox, scope.Space.ID, conversation.ID, scope.Member.ID, tenant.MemberJoined, botID)
	conversationMembersChanged(scope.Outbox, conversation)
	// The guests of the channel see the bot from now on, as they see a person who is added.
	if err := guestsSeeOthers(ctx, scope.Queries, scope.Outbox, conversation); err != nil {
		return err
	}
	conversationsChanged(scope.Outbox, scope.Space.ID, botID)
	return nil
}

// MemberRefs shows members of the space as a message shows its author: by name and picture, as a person or a bot,
// and whether they are still there. An id nobody answers to is missing from the result.
func MemberRefs(ctx context.Context, scope *tenant.Scope, ids []uuid.UUID) (map[uuid.UUID]openapi.MemberRef, error) {
	refs := make(map[uuid.UUID]openapi.MemberRef, len(ids))
	if len(ids) == 0 {
		return refs, nil
	}
	rows, err := scope.Queries.ListMemberRefs(ctx, dbgen.ListMemberRefsParams{SpaceID: scope.Space.ID, Ids: ids})
	if err != nil {
		return nil, fmt.Errorf("load members: %w", err)
	}
	for _, row := range rows {
		refs[row.ID] = memberRef(scope.Space.ID, row.ID, row.Kind, row.Name, row.Status, row.Role, row.AvatarID, row.ExternalSpace)
	}
	return refs, nil
}

// Quote returns the text of a message as the acting member reads it, for a workflow that quotes the message that
// started its run (docs/specification.md 3.25): as it stands now, and empty once it is deleted or gone, as a
// deleted message loses its text everywhere (3.7). Of a message that forwards another one without a comment it is what
// that one said (3.32). A conversation the member does not belong to is refused like
// sending into it (Refusal: no_access), and a member who is no longer one of the space is not_found.
func (s *Service) Quote(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID) (string, error) {
	var text string
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		text = ""
		if _, err := readable(ctx, scope, conversationID); err != nil {
			return refusedAs(openapi.ScheduledMessageFailureNoAccess, err)
		}
		message, err := scope.Queries.GetMessage(ctx, dbgen.GetMessageParams{SpaceID: spaceID, ConversationID: conversationID, ID: messageID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("load quoted message: %w", err)
		}
		if message.DeletedAt != nil {
			return nil
		}
		if text = message.Body; text != "" {
			return nil
		}
		forwards, err := forwardsIn(ctx, scope, []dbgen.Message{message})
		if err != nil {
			return err
		}
		text = forwards[messageID].MessageForward.Body
		return nil
	})
	return text, err
}

// Permalink is the address of a message, as "copy link" hands it out (Message.permalink).
func (s *Service) Permalink(slug string, conversationID, messageID uuid.UUID) string {
	return s.public.Message(slug, conversationID.String(), messageID.String())
}

// SentBefore returns the message the acting member sent with this client ID: into the conversation given, or, given
// none, into its direct message with recipient, which it does not open. A step of a workflow asks it when an attempt
// after the one that sent its message can no longer write the text, as the message it quotes is gone since
// (docs/specification.md 3.25).
func (s *Service) SentBefore(ctx context.Context, who tenant.Principal, spaceID, conversationID, recipient, clientID uuid.UUID) (uuid.UUID, bool, error) {
	var found uuid.UUID
	var sent bool
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		found, sent = uuid.Nil, false
		target := conversationID
		if target == uuid.Nil {
			key := directKey([]uuid.UUID{scope.Member.ID, recipient})
			conversation, err := scope.Queries.GetConversationByDMKey(ctx, dbgen.GetConversationByDMKeyParams{SpaceID: spaceID, DmKey: &key})
			if isNoRows(err) {
				return nil
			}
			if err != nil {
				return fmt.Errorf("look up direct conversation: %w", err)
			}
			target = conversation.ID
		}
		message, err := scope.Queries.GetMessageByClientID(ctx, dbgen.GetMessageByClientIDParams{
			SpaceID: spaceID, ConversationID: target, AuthorID: scope.Member.ID, ClientID: clientID,
		})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("look up message of client: %w", err)
		}
		found, sent = message.ID, true
		return nil
	})
	return found, sent, err
}
