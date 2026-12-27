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
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/retention"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// A private channel stays invisible to everybody who does not belong to it, owners included
// (docs/specification.md 3.3). Without a way past that, a channel whose only member is deactivated would
// stay for good, with its name taken. Owners therefore see these channels as a list with what it takes to
// judge them, and nothing of what was said there, delete those that have no active member left (3.5), and
// set how long they keep their messages (3.35, retention.go). The queries of this cleanup read a conversation for somebody who does not belong to it; a test in
// internal/tenant pins who calls them.

// ListPrivateChannels returns a page of the private channels of the space that the owner does not belong
// to, by name.
func (s *Service) ListPrivateChannels(ctx context.Context, accountID, spaceID uuid.UUID, cursor *string, limit *int) (openapi.PrivateChannelList, error) {
	var list openapi.PrivateChannelList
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
	err = s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.PrivateChannelList{Items: []openapi.PrivateChannel{}}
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
			version := etag.Of(row.Version)
			kept := retention.Exception{Own: row.RetentionOwn, Days: row.RetentionDays, Before: row.RetentionBeforeDays, From: row.RetentionFrom}
			list.Items = append(list.Items, openapi.PrivateChannel{
				Id:                row.ID,
				Name:              row.Name,
				CreatedAt:         row.CreatedAt,
				MemberCount:       int(row.MemberCount),
				ActiveMemberCount: int(row.ActiveMemberCount),
				LastMessageAt:     row.LastMessageAt,
				Etag:              &version,
				Retention:         RetentionView(kept, s.now()),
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

// DeletePrivateChannel deletes a private channel the owner does not belong to, as long as none of the people
// among its members is active in the space: a channel with an active person is managed by its members, and
// a bot alone keeps none in use (docs/specification.md 3.22). It goes as
// any deleted channel goes (DeleteConversation), and the audit log says that it was orphaned.
func (s *Service) DeletePrivateChannel(ctx context.Context, accountID, spaceID, conversationID uuid.UUID) error {
	return s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		// Who belongs to the channel and who is active in the space only change behind this lock: what is
		// counted below holds until the channel is gone.
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		// The right comes before the channel is looked for: whoever lacks it learns nothing about it.
		if !scope.Member.Can(authz.CleanUpPrivateChannels, scope.Settings()) {
			return apierror.Forbidden()
		}
		if err := lockDiscarding(ctx, scope.Queries, spaceID, []uuid.UUID{conversationID}, false); err != nil {
			return err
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
		if err := s.discard(ctx, scope.Tx, scope.Queries, scope.Outbox, spaceID, channel.ID); err != nil {
			return err
		}
		if err := recordChannel(ctx, scope, audit.ChannelDeleted, channel.ID, map[string]any{"reason": "orphaned"}); err != nil {
			return err
		}
		// Its people are deactivated and hear nothing now; whoever is let back in loads their conversations
		// anew and no longer finds it. A bot still in it hears this and finds it gone.
		return conversationChanged(ctx, scope.Queries, scope.Outbox, dbgen.Conversation{SpaceID: spaceID, ID: channel.ID, Kind: kindPrivate}, false)
	})
}

// PrivateChannelsLeftBehind says, for whoever may remove the member (and so also for the member before
// leaving), how many private channels the member is the only one in, and how many they are the only active
// member of: what removing them deletes, and what deactivating them leaves without an active member. Numbers
// without names. For anybody else, and for a member who is gone already, both are nil.
func PrivateChannelsLeftBehind(ctx context.Context, scope *tenant.Scope, member openapi.Member) (onlyMember, onlyActiveMember *int, err error) {
	if member.Status == openapi.MemberStatusRemoved || !scope.Member.CanRemove(member.Id, authz.Role(member.Role)) {
		return nil, nil, nil
	}
	counts, err := scope.Queries.CountPrivateChannelsLeftBehind(ctx, dbgen.CountPrivateChannelsLeftBehindParams{SpaceID: scope.Space.ID, MemberID: member.Id})
	if err != nil {
		return nil, nil, fmt.Errorf("count private channels left behind: %w", err)
	}
	only, onlyActive := int(counts.OnlyMember), int(counts.OnlyActiveMember)
	return &only, &onlyActive, nil
}
