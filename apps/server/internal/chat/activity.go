package chat

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

const (
	// activityKinds is how many kinds the list may be filtered by: there are no more.
	activityKinds = 5
	// activityReactors is how many of those who reacted to a message its entry names.
	activityReactors = 3
	// maxActivityMentions is up to where the counter counts; clients show more than 99 as "99+".
	maxActivityMentions = 100
)

// activityCursor is the position in the activity of a member: the last entry of a page and the time of the very first
// one of the walk. Reactions after that time stay out of the pages that follow: they would move an entry the reader has
// not come to yet to the front, where they have already been.
type activityCursor struct {
	At     time.Time `json:"t"`
	ID     uuid.UUID `json:"i"`
	Newest time.Time `json:"n"`
}

// activitySince is the beginning of the span the activity covers. Notifications are not kept for longer, and reactions
// are read for as long.
func (s *Service) activitySince() time.Time {
	return s.now().Add(-NotificationRetention)
}

// ListActivity returns a page of what concerned the member in a space in the last 30 days, the latest first: what they
// were notified about, and the messages of theirs others reacted to (docs/specification.md 3.14). With kinds, only
// entries of these kinds; with unread, only those whose message they have not read.
func (s *Service) ListActivity(ctx context.Context, accountID, spaceID uuid.UUID, kinds *[]openapi.ActivityKind, unread *bool, cursor *string, limit *int) (openapi.ActivityList, error) {
	var list openapi.ActivityList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	// Empty, not nil: the query takes no array as all kinds.
	only := []string{}
	if kinds != nil {
		if len(*kinds) > activityKinds {
			return list, invalidField("kind", apierror.FieldInvalid)
		}
		for _, kind := range *kinds {
			if !kind.Valid() {
				return list, invalidField("kind", apierror.FieldInvalid)
			}
			only = append(only, string(kind))
		}
	}
	// Before everything: later than any entry, behind any id.
	end := time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC)
	position := activityCursor{At: end, ID: uuid.Max, Newest: end}
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	// PostgreSQL takes no year beyond its range; a cursor the server handed out never has one.
	for _, at := range []time.Time{position.At, position.Newest} {
		if year := at.Year(); year < 1 || year > 9999 {
			return list, page.InvalidCursor()
		}
	}
	since := s.activitySince()
	err = s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		visitedAt, err := scope.Queries.GetActivityVisited(ctx, dbgen.GetActivityVisitedParams{SpaceID: spaceID, ID: scope.Member.ID})
		if err != nil {
			return fmt.Errorf("load visit of activity: %w", err)
		}
		list = openapi.ActivityList{Items: []openapi.ActivityEntry{}, VisitedAt: visitedAt}
		rows, err := scope.Queries.ListActivity(ctx, dbgen.ListActivityParams{
			SpaceID: spaceID, MemberID: scope.Member.ID, Since: since, Until: position.Newest,
			BeforeAt: position.At, BeforeID: position.ID,
			Kinds: only, UnreadOnly: unread != nil && *unread, MaxRows: int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list activity: %w", err)
		}
		rows, more := page.Next(rows, size)
		// The first page ends the span for the whole walk: what comes while it is being read is not in it either.
		newest := position.Newest
		if newest.Equal(end) && len(rows) > 0 {
			newest = rows[0].At
		}
		messages := make([]dbgen.Message, 0, len(rows))
		var reacted []uuid.UUID
		for _, row := range rows {
			messages = append(messages, row.Message)
			if row.Kind == string(openapi.ActivityReaction) {
				reacted = append(reacted, row.Message.ID)
			}
		}
		shown, err := s.present(ctx, scope, messages)
		if err != nil {
			return err
		}
		reactions, err := reactionsToOwn(ctx, scope, reacted, since, newest)
		if err != nil {
			return err
		}
		for i, row := range rows {
			entry := openapi.ActivityEntry{Kind: openapi.ActivityKind(row.Kind), At: row.At, Unread: row.Unread, Message: shown[i]}
			if entry.Kind == openapi.ActivityReaction {
				if entry.Reactions = reactions[row.Message.ID]; entry.Reactions == nil {
					// Withdrawn since the list was read.
					continue
				}
			}
			list.Items = append(list.Items, entry)
		}
		if more {
			last := rows[len(rows)-1]
			if list.NextCursor, err = page.Encode(activityCursor{At: last.At, ID: last.Message.ID, Newest: newest}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}

// reactionsToOwn returns who else reacted to messages of the acting member in a span of time, and with what, by message.
func reactionsToOwn(ctx context.Context, scope *tenant.Scope, messageIDs []uuid.UUID, since, until time.Time) (map[uuid.UUID]*openapi.ActivityReactions, error) {
	byMessage := make(map[uuid.UUID]*openapi.ActivityReactions, len(messageIDs))
	if len(messageIDs) == 0 {
		return byMessage, nil
	}
	rows, err := scope.Queries.ListReactorsOfOwnMessages(ctx, dbgen.ListReactorsOfOwnMessagesParams{
		SpaceID: scope.Space.ID, MessageIds: messageIDs, MemberID: scope.Member.ID, Since: since, Until: until, MaxMembers: activityReactors,
	})
	if err != nil {
		return nil, fmt.Errorf("list who reacted to own messages: %w", err)
	}
	reactors := make([]uuid.UUID, 0, len(rows))
	for _, row := range rows {
		reactors = append(reactors, row.ID)
	}
	seen, err := seenMembers(ctx, scope, reactors)
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		reactions := byMessage[row.MessageID]
		if reactions == nil {
			reactions = &openapi.ActivityReactions{Emoji: []string{}, Members: []openapi.MemberRef{}, MemberCount: row.Members}
			byMessage[row.MessageID] = reactions
		}
		avatar := row.AvatarID
		if !seen[row.ID] {
			// As in the history: a guest gets no picture of a member they do not see.
			avatar = nil
		}
		reactions.Members = append(reactions.Members,
			memberRef(scope.Space.ID, row.ID, row.Kind, row.Name, row.Status, row.Role, avatar, row.ExternalSpace))
	}
	emoji, err := scope.Queries.ListEmojiOnOwnMessages(ctx, dbgen.ListEmojiOnOwnMessagesParams{
		SpaceID: scope.Space.ID, MessageIds: messageIDs, MemberID: scope.Member.ID, Since: since, Until: until,
	})
	if err != nil {
		return nil, fmt.Errorf("list emoji on own messages: %w", err)
	}
	for _, row := range emoji {
		if reactions := byMessage[row.MessageID]; reactions != nil {
			reactions.Emoji = append(reactions.Emoji, row.Emoji)
		}
	}
	return byMessage, nil
}

// ActivityUnread counts the mentions in the activity of the member that they have not read, up to maxActivityMentions.
func (s *Service) ActivityUnread(ctx context.Context, accountID, spaceID uuid.UUID) (openapi.ActivityUnread, error) {
	var result openapi.ActivityUnread
	err := s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		count, err := scope.Queries.CountUnreadMentionsInActivity(ctx, dbgen.CountUnreadMentionsInActivityParams{
			SpaceID: spaceID, MemberID: scope.Member.ID, Since: s.activitySince(), MaxRows: maxActivityMentions,
		})
		if err != nil {
			return fmt.Errorf("count unread mentions: %w", err)
		}
		result = openapi.ActivityUnread{MentionCount: count}
		return nil
	})
	return result, err
}

// VisitActivity keeps up to where the member has seen their activity: never back and not into the future. What applies
// afterwards is the answer. Nobody hears of it: another device learns it with its next list.
func (s *Service) VisitActivity(ctx context.Context, accountID, spaceID uuid.UUID, visit openapi.ActivityVisit) (openapi.ActivityVisit, error) {
	var result openapi.ActivityVisit
	// PostgreSQL takes no year beyond its range.
	if year := visit.VisitedAt.Year(); year < 1 || year > 9999 {
		return result, invalidField("visitedAt", apierror.FieldInvalid)
	}
	err := s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		at, err := scope.Queries.SetActivityVisited(ctx, dbgen.SetActivityVisitedParams{
			VisitedAt: visit.VisitedAt, SpaceID: spaceID, ID: scope.Member.ID,
		})
		if isNoRows(err) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("keep visit of activity: %w", err)
		}
		result = openapi.ActivityVisit{VisitedAt: *at}
		return nil
	})
	return result, err
}
