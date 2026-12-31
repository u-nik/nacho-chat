package chat

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/media"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

func TestTheRoomOfACallNamesSpaceConversationAndCall(t *testing.T) {
	space, conversation, call := uuid.New(), uuid.New(), uuid.New()
	name := roomOf(space, conversation, call)
	gotSpace, gotConversation, gotCall, ok := parseRoom(name)
	if !ok || gotSpace != space || gotConversation != conversation || gotCall != call {
		t.Errorf("parseRoom(%q) = %v %v %v %v", name, gotSpace, gotConversation, gotCall, ok)
	}
	for _, other := range []string{
		"", "room-1", space.String() + "." + conversation.String(),
		name + "." + uuid.NewString(),
		strings.ToUpper(name),
		space.String() + "." + conversation.String() + ".not-a-uuid",
	} {
		if _, _, _, ok := parseRoom(other); ok {
			t.Errorf("parseRoom(%q) took it for the room of a call", other)
		}
	}
}

func TestMemberOfAParticipant(t *testing.T) {
	id := uuid.New()
	if got, ok := memberOf(media.Participant{Identity: id.String()}); !ok || got != id {
		t.Errorf("memberOf = %v, %v", got, ok)
	}
	if _, ok := memberOf(media.Participant{Identity: "agent"}); ok {
		t.Error("an identity that is no member counts as one")
	}
}

func TestANotificationAboutACallSaysWhatItIs(t *testing.T) {
	ended := time.Now()
	running := openapi.Message{Kind: openapi.CallEntry, Author: openapi.MemberRef{Name: "Ada"}, Call: &openapi.Call{}}
	over := running
	over.Call = &openapi.Call{EndedAt: &ended}
	voice, screen := openapi.Voice, openapi.Screen
	talk, share, shared := running, running, running
	talk.Call = &openapi.Call{StartedWith: &voice}
	share.Call = &openapi.Call{StartedWith: &screen}
	shared.Call = &openapi.Call{StartedWith: &screen, EndedAt: &ended}
	for _, tc := range []struct {
		language string
		message  openapi.Message
		want     string
	}{
		{"de", running, "Ruft an …"},
		{"en", running, "Calling …"},
		{"de", over, "Anruf beendet"},
		{"en", over, "Call ended"},
		{"en", talk, "Calling …"},
		{"de", share, "Teilt den Bildschirm"},
		{"en", share, "Is sharing their screen"},
		{"de", shared, "Bildschirm nicht mehr geteilt"},
		{"en", shared, "Screen sharing ended"},
	} {
		if got := notificationBody(tc.language, tc.message, nil); got != tc.want {
			t.Errorf("notificationBody(%s, %+v) = %q, want %q", tc.language, tc.message.Call, got, tc.want)
		}
	}
}

// Where the installation has no media server, nothing about a call reaches the database.
func TestWithoutAMediaServerThereAreNoCalls(t *testing.T) {
	s := &Service{}
	var who tenant.Principal
	_, _, err := s.StartCall(context.Background(), who, uuid.New(), uuid.New(), openapi.NewCall{})
	var refused *apierror.Error
	if !errors.As(err, &refused) || refused.Code != apierror.CodeCallsOff {
		t.Errorf("start: %v", err)
	}
	_, err = s.JoinCall(context.Background(), who, uuid.New(), uuid.New(), uuid.New(), uuid.New())
	if !errors.As(err, &refused) || refused.Code != apierror.CodeCallsOff {
		t.Errorf("join: %v", err)
	}
}
