package chat

import (
	"context"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// What a custom slash command of a space needs of its conversation (docs/specification.md 3.10). The commands
// belong to internal/spaces, next to the bots they answer as; the conversation, and what they post there, are this
// package's.

// CheckWritable is not_found unless the acting member sees the conversation, forbidden unless they belong to it,
// conversation_archived for an archived channel, and posting_restricted where only others may post: whoever may not write
// there runs no custom command there.
// With threadRootID, the thread must take answers too, as sending checks: a message of the conversation that is no
// answer itself, and not deleted unless it has answers already. The system behind the command is called only once
// all of this holds.
func CheckWritable(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID, threadRootID *uuid.UUID) error {
	conversation, err := readable(ctx, scope, conversationID)
	if err != nil {
		return err
	}
	if conversation.ArchivedAt != nil {
		return apierror.ConversationArchived()
	}
	if err := checkPosting(ctx, scope, conversation, threadRootID != nil); err != nil {
		return err
	}
	if threadRootID == nil {
		return nil
	}
	root, err := rootOf(ctx, scope, conversationID, *threadRootID)
	if err != nil {
		return err
	}
	if root.DeletedAt != nil && root.ReplyCount == 0 {
		return apierror.NotFound()
	}
	return nil
}

// SendForCommand posts what a custom command answers, as its bot, in the transaction of the member who ran the
// command. The checks of sending are that member's: they must be able to write in the conversation, and
// addressing everybody at once needs their right, as if they had written the text. The author is the bot, which
// need not belong to the conversation: it posts only because somebody who may write there ran the command. A post
// with a client ID the bot already used there returns that message. The answer to the call counts as read by the
// member, who is in the conversation that moment, as their own message would; a later answer (later) does not: it
// stays unread for them, like anybody else's message.
func (s *Service) SendForCommand(ctx context.Context, scope *tenant.Scope, conversationID, botID uuid.UUID, post Post, later bool) (openapi.Message, error) {
	ready, err := preparePost(post)
	if err != nil {
		return openapi.Message{}, err
	}
	ready.author = botID
	ready.unread = later
	message, _, err := s.send(ctx, scope, conversationID, ready)
	return message, err
}

// MentionedMembers shows the members of the space whose tokens a text holds, as a message shows them: for a reply
// that only the person who ran a command sees and that is stored nowhere. A token nobody in the space answers to
// is left out.
func (s *Service) MentionedMembers(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, body string) ([]openapi.MemberRef, error) {
	refs := []openapi.MemberRef{}
	named := mentionsIn(body).members
	if len(named) == 0 {
		return refs, nil
	}
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		refs = []openapi.MemberRef{}
		found, err := MemberRefs(ctx, scope, named)
		if err != nil {
			return err
		}
		for _, id := range named {
			if ref, ok := found[id]; ok {
				refs = append(refs, ref)
			}
		}
		return nil
	})
	return refs, err
}
