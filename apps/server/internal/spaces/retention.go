package spaces

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
	"github.com/u-nik/nacho-chat/apps/server/internal/retention"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// How long a space keeps its messages (docs/specification.md 3.35): its owners set it, for the channels, for the direct
// messages and for single channels. A period that deletes sooner waits for a week, and every owner hears of it. The
// deleting itself is a matter of internal/chat.

func periodView(period retention.Period, now time.Time) openapi.RetentionPeriod {
	view := openapi.RetentionPeriod{Days: period.InEffect(now)}
	if period.Pending(now) {
		view.Next = &openapi.RetentionChange{Days: period.Days, From: *period.From}
	}
	return view
}

func retentionView(space dbgen.Space, now time.Time) *openapi.SpaceRetention {
	return &openapi.SpaceRetention{
		Channels:       periodView(retention.ChannelsOf(space), now),
		DirectMessages: periodView(retention.DirectMessagesOf(space), now),
	}
}

// PutRetention sets the periods of the space, based on the state the caller has read.
func (s *Service) PutRetention(ctx context.Context, actor Actor, spaceID uuid.UUID, ifMatch *string, body openapi.SpaceRetentionUpdate) (openapi.Space, error) {
	fields := &validate.Fields{}
	if !retention.Valid(body.Channels) {
		fields.Add("channels", apierror.FieldInvalid)
	}
	if !retention.Valid(body.DirectMessages) {
		fields.Add("directMessages", apierror.FieldInvalid)
	}
	if err := fields.Err(); err != nil {
		return openapi.Space{}, err
	}
	version, err := etag.Version(ifMatch)
	if err != nil {
		return openapi.Space{}, err
	}
	var view openapi.Space
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if !scope.Member.Can(authz.SetRetention, scope.Settings()) {
			return apierror.Forbidden()
		}
		if scope.Space.Version != version {
			return apierror.PreconditionFailed()
		}
		now := s.now()
		channelsBefore, directBefore := retention.ChannelsOf(scope.Space), retention.DirectMessagesOf(scope.Space)
		channels, channelsChanged := channelsBefore.Set(body.Channels, now)
		direct, directChanged := directBefore.Set(body.DirectMessages, now)
		if !channelsChanged && !directChanged {
			view = scopeView(scope)
			return nil
		}
		space, err := scope.Queries.SetSpaceRetention(ctx, dbgen.SetSpaceRetentionParams{
			ID: spaceID, Version: version,
			ChannelDays: channels.Days, ChannelBeforeDays: channels.Before, ChannelFrom: channels.From,
			DirectDays: direct.Days, DirectBeforeDays: direct.Before, DirectFrom: direct.From,
		})
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.PreconditionFailed()
		}
		if err != nil {
			return fmt.Errorf("set periods of space: %w", err)
		}
		if channelsChanged {
			if err := s.periodChanged(ctx, scope, "channels", NoticeChannelRetention, channelsBefore, channels, now, actor); err != nil {
				return err
			}
		}
		if directChanged {
			if err := s.periodChanged(ctx, scope, "directMessages", NoticeDirectRetention, directBefore, direct, now, actor); err != nil {
				return err
			}
		}
		spaceChanged(scope.Outbox, spaceID)
		view = spaceView(space, scope.Member)
		return nil
	})
	return view, err
}

// periodChanged records a new period of the space, and tells the owners of one that deletes sooner.
func (s *Service) periodChanged(ctx context.Context, scope *tenant.Scope, of, notice string, before, next retention.Period, now time.Time, actor Actor) error {
	data := map[string]any{"of": of, "days": next.Days, "daysBefore": before.InEffect(now)}
	if next.From != nil {
		data["from"] = next.From.UTC().Format(time.RFC3339)
	}
	err := audit.Record(ctx, scope.Queries, scope.Space.ID, audit.Event{
		Action: audit.SpaceRetentionChanged, Actor: scope.Member.ID, TargetType: audit.TargetSpace, Target: scope.Space.ID, Data: data,
	})
	if err != nil || next.From == nil {
		return err
	}
	return s.queueNotices(ctx, scope, OwnerNoticeArgs{Notice: notice, From: next.From}, nil, actor)
}

// noticedRetention completes a notice about a period that waits, with what is set now. It reports false for one that was
// taken back or set anew since: the notice of the later change says the rest, and a period in effect is no news.
func noticedRetention(ctx context.Context, scope *tenant.Scope, args OwnerNoticeArgs, data *ownerNoticeData) (bool, error) {
	var from *time.Time
	switch args.Notice {
	case NoticeChannelRetention:
		data.Days, from = scope.Space.ChannelRetentionDays, scope.Space.ChannelRetentionFrom
	case NoticeDirectRetention:
		data.Days, from = scope.Space.DirectRetentionDays, scope.Space.DirectRetentionFrom
	default:
		channel, err := scope.Queries.GetConversation(ctx, dbgen.GetConversationParams{SpaceID: scope.Space.ID, ID: args.Channel})
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		if err != nil {
			return false, fmt.Errorf("load channel: %w", err)
		}
		if channel.Name != nil {
			data.Channel = *channel.Name
		}
		data.Days, data.SpaceDays, from = channel.RetentionDays, !channel.RetentionOwn, channel.RetentionFrom
	}
	data.From = *args.From
	return from != nil && from.Equal(*args.From) && from.After(time.Now()), nil
}

// PutChannelRetention gives a channel a period of its own, or has it follow the space again. The owner need not belong
// to it, and learns nothing about it but the period.
func (s *Service) PutChannelRetention(ctx context.Context, actor Actor, spaceID, conversationID uuid.UUID, ifMatch *string, body openapi.ConversationRetentionUpdate) (openapi.ConversationRetentionState, error) {
	var state openapi.ConversationRetentionState
	fields := &validate.Fields{}
	switch {
	case !body.Own && body.Days != nil:
		fields.Add("days", apierror.FieldNotAllowed)
	case !retention.Valid(body.Days):
		fields.Add("days", apierror.FieldInvalid)
	}
	if err := fields.Err(); err != nil {
		return state, err
	}
	version, err := etag.Version(ifMatch)
	if err != nil {
		return state, err
	}
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		// The period of the space decides whether the change waits, so it stays as it is meanwhile.
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		change, err := s.channels.SetRetention(ctx, scope, conversationID, version, body.Own, body.Days)
		if err != nil {
			return err
		}
		state = change.State
		if change.From == nil {
			return nil
		}
		return s.queueNotices(ctx, scope, OwnerNoticeArgs{Notice: NoticeRetentionOfChannel, Channel: conversationID, From: change.From}, nil, actor)
	})
	return state, err
}

// CountRetention says how many messages a period would delete at once, in the channels or the direct messages of the
// space, or in one channel.
func (s *Service) CountRetention(ctx context.Context, actor Actor, spaceID uuid.UUID, conversationID *uuid.UUID, channels bool, days int32) (openapi.RetentionCount, error) {
	var count openapi.RetentionCount
	if !retention.Valid(&days) {
		return count, apierror.InvalidFields([]apierror.FieldError{{Field: "days", Code: apierror.FieldInvalid}})
	}
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		var err error
		count, err = s.channels.CountRetention(ctx, scope, conversationID, channels, days)
		return err
	})
	return count, err
}
