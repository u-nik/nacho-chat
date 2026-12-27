package chat

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
	"github.com/u-nik/nacho-chat/apps/server/internal/retention"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// A space deletes messages after a period its owners set, and a channel can have one of its own (docs/specification.md
// 3.35). This file holds what a channel has set; retention_jobs.go deletes. An owner sets it for every channel, also for
// a private one they do not belong to, of which they learn nothing by it but that number.

// RetentionCountLimit is up to how many messages a preview of a period counts.
const RetentionCountLimit = 100_000

// RetentionView shows what a channel has set for itself, nil if it just follows its space.
func RetentionView(kept retention.Exception, now time.Time) *openapi.ConversationRetention {
	switch {
	case kept.Pending(now):
		return &openapi.ConversationRetention{Own: kept.BeforeOwn, Days: kept.Before, Next: &openapi.ConversationRetentionChange{Own: kept.Own, Days: kept.Days, From: *kept.From}}
	case kept.Own:
		return &openapi.ConversationRetention{Own: true, Days: kept.Days}
	default:
		return nil
	}
}

// RetentionChange is what became of a change of the period of a channel.
type RetentionChange struct {
	State openapi.ConversationRetentionState
	// From is set if the change deletes sooner and waits until then: all owners are told.
	From *time.Time
}

// SetRetention gives a channel a period of its own, or has it follow the space again. The caller, internal/spaces, holds
// the space, whose own period decides whether the change waits, and tells the owners.
func (s *Service) SetRetention(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID, version int32, own bool, days *int32) (RetentionChange, error) {
	var change RetentionChange
	// The right comes before the channel is looked for: whoever lacks it learns nothing about it.
	if !scope.Member.Can(authz.SetRetention, scope.Settings()) {
		return change, apierror.Forbidden()
	}
	spaceID := scope.Space.ID
	channel, err := scope.Queries.LockChannelForRetention(ctx, dbgen.LockChannelForRetentionParams{SpaceID: spaceID, ID: conversationID})
	if isNoRows(err) {
		return change, apierror.NotFound()
	}
	if err != nil {
		return change, fmt.Errorf("lock channel: %w", err)
	}
	if channel.Version != version {
		return change, apierror.PreconditionFailed()
	}
	now, space := s.now(), retention.ChannelsOf(scope.Space)
	before := retention.Exception{
		Own: channel.RetentionOwn, Days: channel.RetentionDays,
		BeforeOwn: channel.RetentionBeforeOwn, Before: channel.RetentionBeforeDays, From: channel.RetentionFrom,
	}
	next, changed := before.Set(own, days, space, now)
	if !changed {
		change.State = openapi.ConversationRetentionState{Etag: etag.Of(channel.Version), Retention: RetentionView(before, now)}
		return change, nil
	}
	set, err := scope.Queries.SetConversationRetention(ctx, dbgen.SetConversationRetentionParams{
		SpaceID: spaceID, ID: conversationID, Own: next.Own, Days: next.Days, BeforeOwn: next.BeforeOwn, BeforeDays: next.Before, StartsAt: next.From,
	})
	if err != nil {
		return change, fmt.Errorf("set period of channel: %w", err)
	}
	data := map[string]any{"own": next.Own, "daysBefore": before.InEffect(space, now)}
	if next.Own {
		data["days"] = next.Days
	}
	if next.From != nil {
		data["from"] = next.From.UTC().Format(time.RFC3339)
	}
	if err := recordChannel(ctx, scope, audit.ChannelRetentionChanged, conversationID, data); err != nil {
		return change, err
	}
	change.State = openapi.ConversationRetentionState{Etag: etag.Of(set.Version), Retention: RetentionView(next, now)}
	change.From = next.From
	return change, conversationChanged(ctx, scope.Queries, scope.Outbox, dbgen.Conversation{SpaceID: spaceID, ID: conversationID, Kind: set.Kind}, false)
}

// CountRetention says how many messages a period would delete at once: in the channels or the direct messages that follow
// the space, or in one channel (conversationID).
func (s *Service) CountRetention(ctx context.Context, scope *tenant.Scope, conversationID *uuid.UUID, channels bool, days int32) (openapi.RetentionCount, error) {
	var count openapi.RetentionCount
	if !scope.Member.Can(authz.SetRetention, scope.Settings()) {
		return count, apierror.Forbidden()
	}
	spaceID, until := scope.Space.ID, s.now().Add(-time.Duration(days)*24*time.Hour)
	if conversationID == nil {
		found, err := scope.Queries.CountMessagesOfSpaceBefore(ctx, dbgen.CountMessagesOfSpaceBeforeParams{
			SpaceID: spaceID, Channels: channels, SaidUntil: until, MaxRows: RetentionCountLimit + 1,
		})
		if err != nil {
			return count, fmt.Errorf("count messages of the space: %w", err)
		}
		return retentionCount(found), nil
	}
	known, err := scope.Queries.ChannelExists(ctx, dbgen.ChannelExistsParams{SpaceID: spaceID, ID: *conversationID})
	if err != nil {
		return count, fmt.Errorf("look for channel: %w", err)
	}
	if !known {
		return count, apierror.NotFound()
	}
	found, err := scope.Queries.CountMessagesOfConversationBefore(ctx, dbgen.CountMessagesOfConversationBeforeParams{
		SpaceID: spaceID, ConversationID: *conversationID, SaidUntil: until, MaxRows: RetentionCountLimit + 1,
	})
	if err != nil {
		return count, fmt.Errorf("count messages of channel: %w", err)
	}
	return retentionCount(found), nil
}

func retentionCount(found int64) openapi.RetentionCount {
	return openapi.RetentionCount{Messages: min(found, RetentionCountLimit), More: found > RetentionCountLimit}
}
