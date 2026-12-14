package spaces

import (
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// What a subscription of a bot is told of what happened (docs/specification.md 3.25): nothing it did itself except
// that it was added or removed, nothing of a conversation it does not belong to except that it was removed from it,
// and that it was mentioned besides the message itself.
func TestABotIsToldWhatHappenedWhereItBelongs(t *testing.T) {
	bot, person, other := uuid.New(), uuid.New(), uuid.New()
	mentioning := []uuid.UUID{other, bot}
	cases := []struct {
		name string
		o    tenant.Occurrence
		in   bool
		want []openapi.EventType
	}{
		{"a message of somebody else", tenant.Occurrence{Kind: tenant.MessageCreated, Actor: person}, true, []openapi.EventType{openapi.EventMessageCreated}},
		{"a message that names the bot", tenant.Occurrence{Kind: tenant.MessageCreated, Actor: person, Mentioned: mentioning}, true,
			[]openapi.EventType{openapi.EventMessageCreated, openapi.EventBotMentioned}},
		{"an edit that names the bot anew", tenant.Occurrence{Kind: tenant.MessageChanged, Actor: person, Mentioned: mentioning}, true,
			[]openapi.EventType{openapi.EventMessageChanged, openapi.EventBotMentioned}},
		{"a deleted message", tenant.Occurrence{Kind: tenant.MessageDeleted, Actor: person}, true, []openapi.EventType{openapi.EventMessageDeleted}},
		{"a reaction", tenant.Occurrence{Kind: tenant.ReactionAdded, Actor: person, MemberID: person}, true, []openapi.EventType{openapi.EventReactionAdded}},
		{"a reaction taken back", tenant.Occurrence{Kind: tenant.ReactionRemoved, Actor: person, MemberID: person}, true, []openapi.EventType{openapi.EventReactionRemoved}},
		{"the bot's own message", tenant.Occurrence{Kind: tenant.MessageCreated, Actor: bot, Mentioned: mentioning}, true, nil},
		{"the bot's own reaction", tenant.Occurrence{Kind: tenant.ReactionAdded, Actor: bot, MemberID: bot}, true, nil},
		{"a message where the bot is not", tenant.Occurrence{Kind: tenant.MessageCreated, Actor: person, Mentioned: mentioning}, false, nil},
		{"the bot added", tenant.Occurrence{Kind: tenant.MemberJoined, Actor: person, MemberID: bot}, true, []openapi.EventType{openapi.EventBotAdded}},
		{"the bot removed", tenant.Occurrence{Kind: tenant.MemberLeft, Actor: person, MemberID: bot}, false, []openapi.EventType{openapi.EventBotRemoved}},
		{"the bot leaving by itself", tenant.Occurrence{Kind: tenant.MemberLeft, Actor: bot, MemberID: bot}, false, []openapi.EventType{openapi.EventBotRemoved}},
		{"a member joining", tenant.Occurrence{Kind: tenant.MemberJoined, Actor: person, MemberID: person}, true, []openapi.EventType{openapi.EventMemberJoined}},
		{"a member leaving", tenant.Occurrence{Kind: tenant.MemberLeft, Actor: person, MemberID: other}, true, []openapi.EventType{openapi.EventMemberLeft}},
		{"a member the bot added", tenant.Occurrence{Kind: tenant.MemberJoined, Actor: bot, MemberID: other}, true, nil},
		{"a member joining where the bot is not", tenant.Occurrence{Kind: tenant.MemberJoined, Actor: person, MemberID: other}, false, nil},
	}
	for _, c := range cases {
		if got := callTypes(c.o, bot, c.in); !slices.Equal(got, c.want) {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

// A call that fails waits a quarter of a minute, then twice as long each time, but never more than an hour: within
// the day it is retried about thirty times.
func TestAFailedCallWaitsLongerEachTime(t *testing.T) {
	want := []time.Duration{15 * time.Second, 30 * time.Second, time.Minute, 2 * time.Minute}
	for i, wait := range want {
		if got := retryPause(i + 1); got != wait {
			t.Errorf("after attempt %d: %s, want %s", i+1, got, wait)
		}
	}
	if got := retryPause(30); got != time.Hour {
		t.Errorf("after attempt 30: %s, want an hour", got)
	}
	attempts, elapsed := 0, time.Duration(0)
	for elapsed < EventDeliveryRetry {
		attempts++
		elapsed += retryPause(attempts)
	}
	if attempts > eventDeliveryAttempts {
		t.Errorf("a day takes %d attempts, but River gives a call only %d", attempts, eventDeliveryAttempts)
	}
}

// The chosen types are stored in the order of the description, each once; an unknown one or none is refused.
func TestTheChosenTypesAreStoredInOrder(t *testing.T) {
	fields := &validate.Fields{}
	got := eventTypes(fields, []openapi.EventType{openapi.EventBotMentioned, openapi.EventMessageCreated, openapi.EventBotMentioned})
	if err := fields.Err(); err != nil || !slices.Equal(got, []string{"message.created", "bot.mentioned"}) {
		t.Errorf("stored %v (%v)", got, err)
	}
	for _, chosen := range [][]openapi.EventType{nil, {"message.updated"}} {
		fields := &validate.Fields{}
		eventTypes(fields, chosen)
		var refused *apierror.Error
		if err := fields.Err(); err == nil {
			t.Errorf("%v is taken", chosen)
		} else if !errors.As(err, &refused) || refused.Code != apierror.CodeInvalidRequest {
			t.Errorf("%v: %v, want invalid_request", chosen, err)
		}
	}
	for _, kind := range eventTypeOrder {
		if !kind.Valid() || !openapi.EventCallType(kind).Valid() {
			t.Errorf("%s is no type of the description", kind)
		}
	}
}
