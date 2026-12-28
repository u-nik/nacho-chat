package chat

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/customstatus"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// Who may post in a channel in which only certain people may (docs/specification.md 3.5). The rule itself is
// authz.Member.CanPost and CanReply; everything that writes into a conversation asks for it through this file: sending, and
// with it replies, commands, forwarded and scheduled messages, bots and connected applications (send), files, calls, pins
// and links (checkPosting), and what posts later in the name of nobody who acts then, webhooks and workflows, when somebody
// sets it up or starts it (CheckPosting). What needs no right to post is reading, reacting, following threads, choosing a
// button, filling in a form, saving a draft, and editing or deleting what one has written; only a bot edits nothing where
// it may not post (checkEditing). An import asks for nothing either: it writes into channels of its own that nobody sees yet
// (StoreImported).

// postingOf is what a conversation says about who may post in it, for a member it names or not.
func postingOf(conversation dbgen.Conversation, named bool) authz.Posting {
	return authz.Posting{Restricted: conversation.PostingRestricted, RepliesRestricted: conversation.RepliesRestricted, Named: named}
}

// checkPosting is posting_restricted unless the acting member, who belongs to the conversation, may post in it; with reply,
// unless they may reply in its threads.
func checkPosting(ctx context.Context, scope *tenant.Scope, conversation dbgen.Conversation, reply bool) error {
	if !conversation.PostingRestricted {
		return nil
	}
	own, err := membershipOf(ctx, scope.Queries, scope.Space.ID, conversation.ID, scope.Member.ID)
	if err != nil {
		return err
	}
	may := scope.Member.CanPost
	if reply {
		may = scope.Member.CanReply
	}
	if !may(postingOf(conversation, own != nil && own.MayPost)) {
		return apierror.PostingRestricted()
	}
	return nil
}

// checkEditing is posting_restricted for a bot that edits a message of its own where it may not post. A person goes on
// editing what they wrote; whoever holds a bot's token would put their own words into what its webhook or a workflow posted.
func checkEditing(ctx context.Context, scope *tenant.Scope, conversation dbgen.Conversation, message dbgen.Message) error {
	if !scope.Member.Bot {
		return nil
	}
	return checkPosting(ctx, scope, conversation, message.ThreadRootID != nil && message.ConversationSeq == nil)
}

// CheckPosting is posting_restricted unless the acting member may post in every one of the channels: for whoever lets
// something post there from now on, an incoming webhook (docs/specification.md 3.23) or a workflow (3.25), or starts a
// workflow there. What it posts is not checked again (Post.Admitted). The caller holds the lock of the space or of the
// channel, behind both of which a channel is restricted and somebody is named.
func CheckPosting(ctx context.Context, scope *tenant.Scope, conversationIDs ...uuid.UUID) error {
	if len(conversationIDs) == 0 {
		return nil
	}
	named, err := scope.Queries.ListPostingRestrictedAmong(ctx, dbgen.ListPostingRestrictedAmongParams{
		SpaceID: scope.Space.ID, MemberID: scope.Member.ID, Ids: conversationIDs,
	})
	if err != nil {
		return fmt.Errorf("check who may post in channels: %w", err)
	}
	for _, mayPost := range named {
		if !scope.Member.CanPost(authz.Posting{Restricted: true, Named: mayPost}) {
			return apierror.PostingRestricted()
		}
	}
	return nil
}

// AddChannelPoster names a member of a channel among those who may post there while only certain people may. Naming
// somebody who is named already changes nothing.
func (s *Service) AddChannelPoster(ctx context.Context, who tenant.Principal, spaceID, conversationID, memberID uuid.UUID) (openapi.ConversationMember, error) {
	return s.namePoster(ctx, who, spaceID, conversationID, memberID, true)
}

// RemoveChannelPoster takes that name back. Whoever has none stays as they are.
func (s *Service) RemoveChannelPoster(ctx context.Context, who tenant.Principal, spaceID, conversationID, memberID uuid.UUID) error {
	_, err := s.namePoster(ctx, who, spaceID, conversationID, memberID, false)
	return err
}

func (s *Service) namePoster(ctx context.Context, who tenant.Principal, spaceID, conversationID, memberID uuid.UUID, named bool) (openapi.ConversationMember, error) {
	var result openapi.ConversationMember
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		result = openapi.ConversationMember{}
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		conversation, own, err := lock(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		if !isChannel(conversation) || !scope.Member.CanRestrictChannel(conversation.CreatedBy, own != nil) {
			return apierror.Forbidden()
		}
		existing := own
		if memberID != scope.Member.ID {
			if existing, err = membershipOf(ctx, scope.Queries, spaceID, conversationID, memberID); err != nil {
				return err
			}
		}
		if existing == nil {
			return apierror.NotFound()
		}
		target, err := scope.Queries.GetMemberRef(ctx, dbgen.GetMemberRefParams{SpaceID: spaceID, ID: memberID})
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load member: %w", err)
		}
		// Somebody of another space writes in their own copy of a shared channel, which is never restricted (3.27).
		if target.Kind == memberKindExternal {
			return apierror.Forbidden()
		}
		if conversation.ArchivedAt != nil {
			return apierror.ConversationArchived()
		}
		ref := memberRef(spaceID, target.ID, target.Kind, target.Name, target.Status, target.Role, target.AvatarID, target.ExternalSpace)
		result = openapi.ConversationMember{
			Member: withStatus(ref, spaceID, customstatus.Row{
				Emoji: target.CustomStatusEmoji, Text: target.CustomStatusText, Until: target.CustomStatusUntil,
				EmojiID: target.StatusEmojiID, EmojiName: target.StatusEmojiName, EmojiImage: target.StatusEmojiImage, EmojiAnimated: target.StatusEmojiAnimated,
			}),
			Role:        openapi.Role(target.Role),
			CustomRole:  customRole(scope, target.Role, target.RoleID, target.RoleName),
			JoinedAt:    existing.JoinedAt,
			NamedPoster: &named,
		}
		changed, err := scope.Queries.SetMayPost(ctx, dbgen.SetMayPostParams{
			SpaceID: spaceID, ConversationID: conversationID, MemberID: memberID, MayPost: named,
		})
		if err != nil {
			return fmt.Errorf("name who may post in channel: %w", err)
		}
		if changed == 0 {
			return nil
		}
		action := audit.ChannelPosterAdded
		if !named {
			action = audit.ChannelPosterRemoved
		}
		if err := recordChannel(ctx, scope, action, conversationID, map[string]any{"member": memberID.String()}); err != nil {
			return err
		}
		conversationMembersChanged(scope.Outbox, conversation)
		return nil
	})
	return result, err
}
