package chat

import (
	"context"
	"fmt"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// SetReadState says up to which message the member has read a conversation. A smaller number than before
// marks what follows as unread again. The state belongs to the member, not to a device: the other tabs
// hear of it.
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
		readSeq := readUpTo(body.LastReadSeq, conversation.ExpiredSeq)
		result = openapi.ReadState{LastReadSeq: readSeq, UnreadCount: unread(conversation.LastSeq, readSeq)}
		changed := own.LastReadSeq != body.LastReadSeq
		if changed {
			err = scope.Queries.SetLastReadSeq(ctx, dbgen.SetLastReadSeqParams{
				SpaceID: spaceID, ConversationID: conversationID, MemberID: scope.Member.ID, LastReadSeq: body.LastReadSeq,
			})
			if err != nil {
				return fmt.Errorf("set read state: %w", err)
			}
		}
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
		return nil
	})
	return result, err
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
