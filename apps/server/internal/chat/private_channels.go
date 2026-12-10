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

// A private channel stays invisible to everybody who does not belong to it, owners included
// (docs/specification.md 3.3). Without a way past that, a channel whose only member is deactivated would
// stay for good, with its name taken. Owners therefore see these channels as a list with what it takes to
// judge them, and nothing of what was said there, and they delete those that have no active member left
// (3.5). These are the only entry points that read a conversation for somebody who does not belong to it.

// ListPrivateChannels returns a page of the private channels of the space that the owner does not belong
// to, by name.
func (s *Service) ListPrivateChannels(ctx context.Context, accountID, spaceID uuid.UUID, cursor *string, limit *int) (openapi.PrivateChannelList, error) {
	list := openapi.PrivateChannelList{Items: []openapi.PrivateChannel{}}
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	var position channelCursor
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	// PostgreSQL takes no text with a zero byte; a cursor the server handed out never has one.
	if strings.ContainsRune(position.Name, 0) {
		return list, page.InvalidCursor()
	}
	err = s.tenants.InSpace(ctx, accountID, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if !scope.Member.Can(authz.CleanUpPrivateChannels, scope.Settings()) {
			return apierror.Forbidden()
		}
		rows, err := scope.Queries.ListPrivateChannelsOutside(ctx, dbgen.ListPrivateChannelsOutsideParams{
			SpaceID:   spaceID,
			MemberID:  scope.Member.ID,
			AfterName: position.Name,
			AfterID:   position.ID,
			MaxRows:   int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list private channels: %w", err)
		}
		rows, more := page.Next(rows, size)
		for _, row := range rows {
			list.Items = append(list.Items, openapi.PrivateChannel{
				Id:                row.ID,
				Name:              row.Name,
				CreatedAt:         row.CreatedAt,
				MemberCount:       int(row.MemberCount),
				ActiveMemberCount: int(row.ActiveMemberCount),
				LastMessageAt:     row.LastMessageAt,
			})
		}
		if more {
			last := rows[len(rows)-1]
			if list.NextCursor, err = page.Encode(channelCursor{Name: last.Name, ID: last.ID}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}

// DeletePrivateChannel deletes a private channel the owner does not belong to, as long as none of its
// members is active in the space: a channel with an active member is managed by its members. It goes as
// any deleted channel goes (DeleteConversation), and the audit log says that it was orphaned.
func (s *Service) DeletePrivateChannel(ctx context.Context, accountID, spaceID, conversationID uuid.UUID) error {
	return s.tenants.InSpace(ctx, accountID, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		// Who belongs to the channel and who is active in the space only change behind this lock: what is
		// counted below holds until the channel is gone.
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		// The right comes before the channel is looked for: whoever lacks it learns nothing about it.
		if !scope.Member.Can(authz.CleanUpPrivateChannels, scope.Settings()) {
			return apierror.Forbidden()
		}
		channel, err := scope.Queries.LockPrivateChannelOutside(ctx, dbgen.LockPrivateChannelOutsideParams{
			SpaceID: spaceID, ID: conversationID, MemberID: scope.Member.ID,
		})
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("lock private channel: %w", err)
		}
		if channel.ActiveMemberCount > 0 {
			return apierror.ChannelHasMembers()
		}
		if err := s.discard(ctx, scope.Tx, scope.Queries, spaceID, channel.ID); err != nil {
			return err
		}
		if err := recordChannel(ctx, scope, audit.ChannelDeleted, channel.ID, map[string]any{"reason": "orphaned"}); err != nil {
			return err
		}
		// Its members are deactivated and hear nothing now; whoever is let back in loads their conversations
		// anew and no longer finds it.
		conversationChanged(scope.Outbox, dbgen.Conversation{SpaceID: spaceID, ID: channel.ID, Kind: kindPrivate}, false)
		return nil
	})
}

// PrivateChannelsLeftBehind says how many private channels the member is the only one in, and how many
// they are the only active member of: what removing them deletes, and what deactivating them leaves
// without an active member. The caller has checked that the acting member may know (authz).
func PrivateChannelsLeftBehind(ctx context.Context, queries *dbgen.Queries, spaceID, memberID uuid.UUID) (onlyMember, onlyActiveMember int, err error) {
	counts, err := queries.CountPrivateChannelsLeftBehind(ctx, dbgen.CountPrivateChannelsLeftBehindParams{SpaceID: spaceID, MemberID: memberID})
	if err != nil {
		return 0, 0, fmt.Errorf("count private channels left behind: %w", err)
	}
	return int(counts.OnlyMember), int(counts.OnlyActiveMember), nil
}
