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
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

type conversationMemberCursor struct {
	Name string    `json:"n"`
	ID   uuid.UUID `json:"i"`
}

// ListConversationMembers returns a page of the members of a conversation, by name.
func (s *Service) ListConversationMembers(ctx context.Context, accountID, spaceID, conversationID uuid.UUID, cursor *string, limit *int) (openapi.ConversationMemberList, error) {
	list := openapi.ConversationMemberList{Items: []openapi.ConversationMember{}}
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
	err = s.tenants.InSpace(ctx, accountID, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, _, err := find(ctx, scope, conversationID); err != nil {
			return err
		}
		rows, err := scope.Queries.ListConversationMembers(ctx, dbgen.ListConversationMembersParams{
			SpaceID:        spaceID,
			ConversationID: conversationID,
			AfterName:      position.Name,
			AfterID:        position.ID,
			MaxRows:        int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list members of conversation: %w", err)
		}
		rows, more := page.Next(rows, size)
		for _, row := range rows {
			list.Items = append(list.Items, openapi.ConversationMember{
				Member:   memberRef(spaceID, row.ID, row.Name, row.Status, row.Role, row.AvatarID),
				Role:     openapi.Role(row.Role),
				JoinedAt: row.JoinedAt,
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
// returns the membership there is. A guest neither joins nor adds; only whoever manages the space adds a
// guest, and never to the main channel (docs/specification.md 3.3).
func (s *Service) AddConversationMember(ctx context.Context, accountID, spaceID, conversationID, memberID uuid.UUID) (openapi.ConversationMember, bool, error) {
	var result openapi.ConversationMember
	var added bool
	err := s.tenants.InSpace(ctx, accountID, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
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
		public := conversation.Kind == kindPublic
		switch {
		case self && !scope.Member.CanJoinChannels():
			return apierror.Forbidden()
		case !self && !scope.Member.CanAddToChannel(own != nil, public, false):
			return apierror.Forbidden()
		}
		target, err := scope.Queries.GetMemberRef(ctx, dbgen.GetMemberRefParams{SpaceID: spaceID, ID: memberID})
		// Only who is in the space and not locked out of it can be put into a channel.
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && target.Status != statusActive) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load member: %w", err)
		}
		if guest := target.Role == string(authz.RoleGuest); guest {
			if !scope.Member.CanAddToChannel(own != nil, public, true) {
				return apierror.Forbidden()
			}
			if conversation.IsMain {
				return apierror.MainChannel()
			}
		}
		result.Member = memberRef(spaceID, target.ID, target.Name, target.Status, target.Role, target.AvatarID)
		result.Role = openapi.Role(target.Role)

		existing := own
		if !self {
			if existing, err = membershipOf(ctx, scope.Queries, spaceID, conversationID, memberID); err != nil {
				return err
			}
		}
		if existing != nil {
			result.JoinedAt = existing.JoinedAt
			return nil
		}
		if conversation.ArchivedAt != nil {
			return apierror.ConversationArchived()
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
		result.JoinedAt = joined.JoinedAt
		conversationMembersChanged(scope.Outbox, conversation)
		guests, err := guestsOf(ctx, scope.Queries, conversation)
		if err != nil {
			return err
		}
		tellGuestsOf(scope.Outbox, conversation, guests, memberID)
		conversationsChanged(scope.Outbox, spaceID, memberID)
		return nil
	})
	return result, added, err
}

// RemoveConversationMember takes a member out of a channel: oneself to leave it, somebody else to remove
// them. A private channel that nobody belongs to any more could never be entered again; it is deleted.
func (s *Service) RemoveConversationMember(ctx context.Context, accountID, spaceID, conversationID, memberID uuid.UUID) error {
	return s.tenants.InSpace(ctx, accountID, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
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
		if !self && !scope.Member.Can(authz.ManageChannels, scope.Settings()) {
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
		if conversation.IsMain {
			return apierror.MainChannel()
		}
		// The guests as they are before, the one who goes among them if they are a guest.
		guests, err := guestsOf(ctx, scope.Queries, conversation)
		if err != nil {
			return err
		}
		_, err = scope.Queries.RemoveConversationMember(ctx, dbgen.RemoveConversationMemberParams{
			SpaceID: spaceID, ConversationID: conversationID, MemberID: memberID,
		})
		if err != nil {
			return fmt.Errorf("remove member from conversation: %w", err)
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
		if conversation.Kind == kindPrivate && conversation.MemberCount == 0 {
			if err := s.discard(ctx, scope.Tx, scope.Queries, spaceID, conversationID); err != nil {
				return err
			}
			if err := recordChannel(ctx, scope, audit.ChannelDeleted, conversationID, map[string]any{"reason": "empty"}); err != nil {
				return err
			}
		}
		// First what takes the connections of the one who goes off the channel, then what the others hear.
		conversationsChanged(scope.Outbox, spaceID, memberID)
		conversationMembersChanged(scope.Outbox, conversation)
		tellGuestsOf(scope.Outbox, conversation, guests, memberID)
		return nil
	})
}
