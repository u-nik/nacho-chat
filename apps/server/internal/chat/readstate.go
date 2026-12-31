package chat

import (
	"context"
	"fmt"
	"slices"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// SetReadState says up to which message the member has read a conversation. A smaller number than before
// marks what follows as unread again. The state belongs to the member, not to a device: the other tabs
// hear of it. If the messages were in view, those who wrote them in a direct message learn that they were seen, and
// what another device has read beyond them stays read.
func (s *Service) SetReadState(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID, body openapi.ReadStateUpdate) (openapi.ReadState, error) {
	if body.LastReadSeq < 0 {
		return openapi.ReadState{}, invalidField("lastReadSeq", apierror.FieldInvalid)
	}
	var result openapi.ReadState
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		result = openapi.ReadState{}
		conversation, own, err := find(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		if own == nil {
			return apierror.Forbidden()
		}
		if body.LastReadSeq > conversation.LastSeq {
			return invalidField("lastReadSeq", apierror.FieldInvalid)
		}
		inView := body.InView != nil && *body.InView
		lastReadSeq, changed := body.LastReadSeq, own.LastReadSeq != body.LastReadSeq
		switch {
		case inView && own.LastReadSeq >= body.LastReadSeq:
			lastReadSeq, changed = own.LastReadSeq, false
		case inView:
			lastReadSeq, err = scope.Queries.AdvanceLastReadSeq(ctx, dbgen.AdvanceLastReadSeqParams{
				SpaceID: spaceID, ConversationID: conversationID, MemberID: scope.Member.ID, LastReadSeq: body.LastReadSeq,
			})
			if isNoRows(err) {
				// Left the conversation between the two statements.
				return apierror.NotFound()
			}
		case changed:
			err = scope.Queries.SetLastReadSeq(ctx, dbgen.SetLastReadSeqParams{
				SpaceID: spaceID, ConversationID: conversationID, MemberID: scope.Member.ID, LastReadSeq: body.LastReadSeq,
			})
		}
		if err != nil {
			return fmt.Errorf("set read state: %w", err)
		}
		readSeq := readUpTo(lastReadSeq, conversation.ExpiredSeq)
		result = openapi.ReadState{LastReadSeq: readSeq, UnreadCount: unread(conversation.LastSeq, readSeq)}
		// Counted after the change: what the new state leaves unread.
		mentions, err := mentionCounts(ctx, scope.Queries, spaceID, scope.Member.ID, []uuid.UUID{conversationID})
		if err != nil {
			return err
		}
		result.MentionCount = mentions[conversationID]
		if changed {
			scope.Emit(events.ToMember(spaceID, scope.Member.ID), openapi.ReadStateEvent{
				Type: openapi.ReadUpdated, SpaceId: spaceID, ConversationId: conversationID,
				LastReadSeq: readSeq, MentionCount: &result.MentionCount,
			})
		}
		if inView {
			return noteSeen(ctx, scope, conversation, body.LastReadSeq)
		}
		return nil
	})
	return result, err
}

// MarkAllRead marks everything in a space as read for the acting member, up to the last message at the moment of the
// call: every conversation they belong to, every thread they follow and what notified them in the others; with a list,
// only these conversations and what is in them. A read state that is already further stays.
//
// The moment is where the positions are read, before the transaction waits for anything: what arrives while it waits
// for a row stays unread. Their conversations are not locked for that, so that nobody waits to send.
func (s *Service) MarkAllRead(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, body openapi.ReadAll) error {
	everything := body.ConversationIds == nil
	var only []uuid.UUID
	if !everything {
		// The length counts as sent: one named twice counts twice.
		switch n := len(*body.ConversationIds); {
		case n == 0:
			return invalidField("conversationIds", apierror.FieldRequired)
		case n > MaxReadAllConversations:
			return invalidField("conversationIds", apierror.FieldTooLong)
		}
		only = slices.Clone(*body.ConversationIds)
		slices.SortFunc(only, func(a, b uuid.UUID) int { return slices.Compare(a[:], b[:]) })
		only = slices.Compact(only)
	}
	return s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		memberID := scope.Member.ID
		positions, err := scope.Queries.ListReadPositions(ctx, dbgen.ListReadPositionsParams{
			SpaceID: spaceID, MemberID: memberID, Everything: everything, ConversationIds: only,
		})
		if err != nil {
			return fmt.Errorf("list read states: %w", err)
		}
		if !everything && len(positions) != len(only) {
			return apierror.NotFound()
		}
		threads, err := scope.Queries.ListUnreadThreadPositions(ctx, dbgen.ListUnreadThreadPositionsParams{
			SpaceID: spaceID, MemberID: memberID, Everything: everything, ConversationIds: only,
		})
		if err != nil {
			return fmt.Errorf("list unread threads: %w", err)
		}
		notices, err := scope.Queries.ListThreadNoticesOfMember(ctx, dbgen.ListThreadNoticesOfMemberParams{
			SpaceID: spaceID, MemberID: memberID, Everything: everything, ConversationIds: only,
		})
		if err != nil {
			return fmt.Errorf("list notices of threads: %w", err)
		}

		// In the order in which every transaction locks these rows (internal/lockorder).
		if len(threads) > 0 {
			read := dbgen.ReadThreadsParams{SpaceID: spaceID, MemberID: memberID}
			for _, thread := range threads {
				read.RootIds = append(read.RootIds, thread.RootID)
				read.LastReplySeqs = append(read.LastReplySeqs, thread.LastReplySeq)
			}
			if err := scope.Queries.ReadThreads(ctx, read); err != nil {
				return fmt.Errorf("mark threads read: %w", err)
			}
		}
		if len(notices) > 0 {
			if err := scope.Queries.SettleNotices(ctx, dbgen.SettleNoticesParams{SpaceID: spaceID, MemberID: memberID, MessageIds: notices}); err != nil {
				return fmt.Errorf("mark notices of threads read: %w", err)
			}
		}
		read := dbgen.ReadConversationsParams{SpaceID: spaceID, MemberID: memberID}
		for _, position := range positions {
			if position.LastReadSeq < position.LastSeq {
				read.ConversationIds = append(read.ConversationIds, position.ID)
				read.LastSeqs = append(read.LastSeqs, position.LastSeq)
			}
		}
		if len(read.ConversationIds) > 0 {
			if err := scope.Queries.ReadConversations(ctx, read); err != nil {
				return fmt.Errorf("mark conversations read: %w", err)
			}
		}

		if len(threads)+len(notices)+len(read.ConversationIds) == 0 {
			return nil
		}
		// One of each instead of one event per conversation and thread: the devices load their lists once.
		to := events.ToMember(spaceID, memberID)
		scope.Emit(to, openapi.ConversationsChangedEvent{Type: openapi.ConversationsChanged, SpaceId: spaceID})
		scope.Emit(to, openapi.ThreadsChangedEvent{Type: openapi.ThreadsChanged, SpaceId: spaceID})
		return nil
	})
}

// Unread returns, for every space the person is an active member of, how much they have not read there; through an
// application, for those its connection reaches.
func (s *Service) Unread(ctx context.Context, who tenant.Principal) (openapi.UnreadCounts, error) {
	var counts openapi.UnreadCounts
	err := s.tenants.AsAccount(ctx, who.AccountID, func(work *tenant.Account) error {
		counts = openapi.UnreadCounts{Spaces: []openapi.UnreadCount{}}
		reaches, err := work.Reaches(ctx, who)
		if err != nil {
			return err
		}
		rows, err := work.Queries.ListUnreadBySpace(ctx)
		if err != nil {
			return fmt.Errorf("count unread messages: %w", err)
		}
		for _, row := range rows {
			if !reaches(row.SpaceID) {
				continue
			}
			counts.Spaces = append(counts.Spaces, openapi.UnreadCount{
				SpaceId: row.SpaceID, UnreadCount: row.Unread, MentionCount: row.Mentions, ThreadCount: row.Threads,
				MutedCount: row.Muted,
			})
		}
		return nil
	})
	return counts, err
}
