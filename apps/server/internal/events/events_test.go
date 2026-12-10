package events

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/testutil"
)

// During a break the events of the first moments wait for NATS to be back; an outage must not end with
// everything that was said in it.
func TestWhatIsPublishedDuringABreakIsKeptUpToALimitAndCountedBeyondIt(t *testing.T) {
	// Nobody listens on port 1: the connection keeps trying, as it does during an outage.
	conn, err := Connect("nats://127.0.0.1:1", "nacho-test-down", prometheus.NewRegistry())
	if err != nil {
		t.Fatalf("Connect without NATS: %v", err)
	}
	t.Cleanup(conn.Close)
	publisher := NewPublisher(conn, prometheus.NewRegistry())
	event := Event{Subject: "test.down", Payload: map[string]string{"body": strings.Repeat("x", 1024)}}

	publisher.Publish(context.Background(), []Event{event})
	if got := testutil.ToFloat64(publisher.failed); got != 0 {
		t.Fatalf("%v events failed at the start of the break, want them kept", got)
	}
	batch := make([]Event, 2*reconnectBuffer/1024)
	for i := range batch {
		batch[i] = event
	}
	publisher.Publish(context.Background(), batch)
	failed := testutil.ToFloat64(publisher.failed)
	if failed < float64(len(batch))/4 || failed >= float64(len(batch)) {
		t.Errorf("%v of %d events failed, want what does not fit into %d bytes", failed, len(batch), reconnectBuffer)
	}
}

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

// A token that ends has a subject of its own, apart from sessions: an ended session never closes a bot's
// connection, nor the other way round.
func TestTokenEndedSubject(t *testing.T) {
	id := uuid.MustParse("0193a5b0-7c1e-7000-8000-000000000001")

	subject := TokenEnded(id)
	if subject != "tok.0193a5b0-7c1e-7000-8000-000000000001.ended" {
		t.Fatalf("TokenEnded = %q", subject)
	}
	got, ok := TokenOfEnded(subject)
	if !ok || got != id {
		t.Fatalf("TokenOfEnded(%q) = %v, %v", subject, got, ok)
	}
	for _, other := range []string{"", "tok..ended", "tok.not-a-uuid.ended", SessionEnded(id), TokenEndedAll} {
		if _, ok := TokenOfEnded(other); ok {
			t.Errorf("TokenOfEnded(%q) accepted the subject", other)
		}
	}
	if _, ok := SessionOfEnded(subject); ok {
		t.Errorf("SessionOfEnded(%q) takes the subject of a token", subject)
	}
}

// What is fleeting has subjects of its own: a pod tells a sign of typing from an event without reading it,
// and nothing that listens to the events of a space or a conversation hears who is typing or online.
func TestTheSubjectsOfWhatIsFleetingAreApartFromTheEvents(t *testing.T) {
	space := uuid.MustParse("0193a5b0-7c1e-7000-8000-000000000001")
	conversation := uuid.MustParse("0193a5b0-7c1e-7000-8000-000000000002")
	typing, presence := ToTyping(space, conversation), ToPresence(space)
	if typing != "typ.0193a5b0-7c1e-7000-8000-000000000001.conv.0193a5b0-7c1e-7000-8000-000000000002" {
		t.Errorf("ToTyping = %q", typing)
	}
	if presence != "pres.0193a5b0-7c1e-7000-8000-000000000001" {
		t.Errorf("ToPresence = %q", presence)
	}
	if !IsTyping(typing) || IsConversation(typing) || IsSpace(typing) {
		t.Errorf("%q is typing %v, a conversation %v, a space %v", typing, IsTyping(typing), IsConversation(typing), IsSpace(typing))
	}
	for _, subject := range []string{presence, ToConversation(space, conversation), ToSpace(space), ToMember(space, conversation), ToAccount(space)} {
		if IsTyping(subject) {
			t.Errorf("IsTyping(%q) = true", subject)
		}
	}
	if IsConversation(presence) || IsSpace(presence) {
		t.Errorf("%q counts as an event of a conversation or a space", presence)
	}
	if got, ok := SpaceOfPresence(presence); !ok || got != space {
		t.Errorf("SpaceOfPresence(%q) = %v, %v", presence, got, ok)
	}
	for _, subject := range []string{"", "pres.", "pres.not-a-uuid", typing, ToSpace(space), presence + ".more"} {
		if _, ok := SpaceOfPresence(subject); ok {
			t.Errorf("SpaceOfPresence(%q) accepted the subject", subject)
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
