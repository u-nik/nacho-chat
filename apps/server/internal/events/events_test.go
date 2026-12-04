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
