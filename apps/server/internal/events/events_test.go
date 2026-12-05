package events

import (
	"testing"

	"github.com/google/uuid"
)

func TestSessionEndedSubject(t *testing.T) {
	id := uuid.MustParse("0193a5b0-7c1e-7000-8000-000000000001")

	subject := SessionEnded(id)
	if subject != "sess.0193a5b0-7c1e-7000-8000-000000000001.ended" {
		t.Fatalf("SessionEnded = %q", subject)
	}
	got, ok := SessionOfEnded(subject)
	if !ok || got != id {
		t.Fatalf("SessionOfEnded(%q) = %v, %v", subject, got, ok)
	}
}

func TestSessionOfEndedRejectsOtherSubjects(t *testing.T) {
	for _, subject := range []string{
		"", "sess..ended", "sess.not-a-uuid.ended", "sess.0193a5b0-7c1e-7000-8000-000000000001.started",
		"space.0193a5b0-7c1e-7000-8000-000000000001.ended", SessionEndedAll,
	} {
		if _, ok := SessionOfEnded(subject); ok {
			t.Errorf("SessionOfEnded(%q) accepted the subject", subject)
		}
	}
}

func TestEventSubjectsNameWhoHears(t *testing.T) {
	space := uuid.MustParse("0193a5b0-7c1e-7000-8000-000000000001")
	other := uuid.MustParse("0193a5b0-7c1e-7000-8000-000000000002")
	for got, want := range map[string]string{
		ToConversation(space, other): "evt.0193a5b0-7c1e-7000-8000-000000000001.conv.0193a5b0-7c1e-7000-8000-000000000002",
		ToMember(space, other):       "evt.0193a5b0-7c1e-7000-8000-000000000001.member.0193a5b0-7c1e-7000-8000-000000000002",
		ToSpace(space):               "evt.0193a5b0-7c1e-7000-8000-000000000001.space",
		ToAccount(other):             "acct.0193a5b0-7c1e-7000-8000-000000000002",
	} {
		if got != want {
			t.Errorf("subject = %q, want %q", got, want)
		}
	}
	// realtime reads no event of a conversation; it must tell them from the others by the subject alone.
	for subject, want := range map[string]bool{
		ToConversation(space, other): true,
		ToMember(space, other):       false,
		ToSpace(space):               false,
		ToAccount(other):             false,
		SessionEnded(space):          false,
		"":                           false,
	} {
		if got := IsConversation(subject); got != want {
			t.Errorf("IsConversation(%q) = %t, want %t", subject, got, want)
		}
	}
}
