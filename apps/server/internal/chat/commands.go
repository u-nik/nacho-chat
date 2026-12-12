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
// and conversation_archived for an archived channel: whoever may not write there runs no custom command there.
func CheckWritable(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID) error {
	conversation, err := readable(ctx, scope, conversationID)
	if err != nil {
		return err
	}
	if conversation.ArchivedAt != nil {
		return apierror.ConversationArchived()
	}
	return nil
}

// SendForCommand posts what a custom command answers, as its bot, in the transaction of the member who ran the
// command. The checks of sending are that member's: they must be able to write in the conversation, and
// addressing everybody at once needs their right, as if they had written the text. The author is the bot, which
// need not belong to the conversation: it posts only because somebody who may write there ran the command. A post
// with a client ID the bot already used there returns that message.
func (s *Service) SendForCommand(ctx context.Context, scope *tenant.Scope, conversationID, botID uuid.UUID, post Post) (openapi.Message, error) {
	ready, err := preparePost(post)
	if err != nil {
		return openapi.Message{}, err
	}
	ready.author = botID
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
