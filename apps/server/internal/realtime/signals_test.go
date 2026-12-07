package realtime

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
)

// say sends what a browser says over its connection.
func say(t *testing.T, conn *websocket.Conn, signal any) {
	t.Helper()
	payload, err := json.Marshal(signal)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.Write(ctx, websocket.MessageText, payload); err != nil {
		t.Fatalf("send signal: %v", err)
	}
}

type fields map[string]any

// place is a conversation in a space, with the subjects that belong to it.
type place struct {
	space, conversation uuid.UUID
}

func newPlace() place { return place{uuid.New(), uuid.New()} }

func (p place) heard() string  { return events.ToConversation(p.space, p.conversation) }
func (p place) typing() string { return events.ToTyping(p.space, p.conversation) }

func (p place) focus() fields {
	return fields{"type": "focus", "spaceId": p.space, "conversationId": p.conversation}
}

func (p place) typingSignal() fields {
	return fields{"type": "typing", "spaceId": p.space, "conversationId": p.conversation}
}

// member puts an account into the conversations given, all of one space, under a name.
func (h *harness) member(accountID uuid.UUID, name string, places ...place) events.Member {
	member := events.Member{SpaceID: places[0].space, ID: uuid.New(), Name: name}
	subjects := []string{"account-" + accountID.String()}
	for _, p := range places {
		subjects = append(subjects, p.heard())
	}
	h.audience.set(accountID, subjects...)
	h.audience.setMembers(accountID, member)
	return member
}

// listensFor waits until the pod listens to a subject, or has stopped.
func (h *harness) listensFor(t *testing.T, subject string, want bool) {
	t.Helper()
	until(t, "the pod to listen as expected to "+subject, func() bool {
		now, _ := h.bus.listening(subject)
		return now == want
	})
}

func TestTheBucketAllowsABurstAndThenAPace(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	b := newBucket(3, 2)
	for i := range 3 {
		if !b.take(now) {
			t.Fatalf("take %d of the burst was refused", i+1)
		}
	}
	if b.take(now) {
		t.Fatal("a fourth at once was allowed")
	}
	if b.take(now.Add(400 * time.Millisecond)) {
		t.Fatal("one was allowed before the pace gave it")
	}
	if !b.take(now.Add(600 * time.Millisecond)) {
		t.Fatal("one was refused after the pace gave it")
	}
	// However long nothing happens, no more than the burst collects.
	later := now.Add(time.Hour)
	for i := range 3 {
		if !b.take(later) {
			t.Fatalf("take %d after a long pause was refused", i+1)
		}
	}
	if b.take(later) {
		t.Fatal("a long pause collected more than the burst")
	}
}

func TestTypingReachesWhoHasTheConversationInFront(t *testing.T) {
	h := newHarness(t, nil)
	talk := newPlace()
	ada := h.member(h.identity.AccountID, "Ada", talk)
	grace, linus := uuid.New(), uuid.New()
	h.member(grace, "Grace", talk)
	h.member(linus, "Linus", talk)
	typist := h.connect(t)
	inFront := h.connectAs(t, "grace", grace)
	elsewhere := h.connectAs(t, "linus", linus)

	say(t, inFront, talk.focus())
	h.listensFor(t, talk.typing(), true)
	root := uuid.New()
	signal := talk.typingSignal()
	signal["threadRootId"] = root
	say(t, typist, signal)

	var got openapi.TypingEvent
	if err := json.Unmarshal([]byte(next(t, inFront)), &got); err != nil {
		t.Fatal(err)
	}
	if got.Type != openapi.TypingEventTypeTyping || got.SpaceId != talk.space || got.ConversationId != talk.conversation ||
		got.Member.Id != ada.ID || got.Member.Name != "Ada" || got.Stopped || got.ThreadRootId == nil || *got.ThreadRootId != root {
		t.Fatalf("the sign of typing = %+v", got)
	}

	signal = talk.typingSignal()
	signal["stopped"] = true
	say(t, typist, signal)
	raw := next(t, inFront)
	if !strings.Contains(raw, `"stopped":true`) || !strings.Contains(raw, `"threadRootId":null`) {
		t.Fatalf("the sign that somebody stopped = %s", raw)
	}

	// Who has the conversation elsewhere, or types themselves without looking at it, hears none of it:
	// the next thing they read is what is said in the conversation.
	h.bus.publish(talk.heard(), `{"type":"marker"}`)
	for name, conn := range map[string]*websocket.Conn{"the typist": typist, "somebody elsewhere": elsewhere, "in front": inFront} {
		if got := next(t, conn); got != `{"type":"marker"}` {
			t.Errorf("%s read %s, want what is said in the conversation", name, got)
		}
	}
}

func TestOnlyWhoHearsAConversationHearsOrSaysThatSomebodyTypesThere(t *testing.T) {
	h := newHarness(t, nil)
	private, open := newPlace(), newPlace()
	open.space = private.space
	// A member of the space, but not of the private conversation.
	h.member(h.identity.AccountID, "Mallory", open)
	insider := uuid.New()
	h.member(insider, "Ada", private, open)
	conn := h.connect(t)
	inside := h.connectAs(t, "insider", insider)
	say(t, inside, private.focus())
	h.listensFor(t, private.typing(), true)

	say(t, conn, private.focus())
	say(t, conn, private.typingSignal())
	// Signals are heeded in their order: once the last of them is answered, the others are done.
	say(t, conn, fields{"type": "presence.watch", "spaceId": open.space, "memberIds": []uuid.UUID{}})
	if got := next(t, conn); !strings.Contains(got, `"presence"`) {
		t.Fatalf("read %s, want the answer to the last signal", got)
	}

	if said := h.bus.published(); len(said) != 0 {
		t.Fatalf("the pod handed on %v for somebody who is not in the conversation", said)
	}
	h.bus.publish(private.typing(), `{"type":"typing","secret":true}`)
	if got := next(t, inside); !strings.Contains(got, "secret") {
		t.Fatalf("the member read %s, want the sign of typing", got)
	}
	h.bus.publish(open.heard(), `{"type":"marker"}`)
	if got := next(t, conn); got != `{"type":"marker"}` {
		t.Fatalf("somebody outside the conversation read %s", got)
	}
}

func TestTheSignsOfTypingFollowTheConversationInFront(t *testing.T) {
	h := newHarness(t, nil)
	first, second := newPlace(), newPlace()
	second.space = first.space
	h.member(h.identity.AccountID, "Ada", first, second)
	conn := h.connect(t)

	say(t, conn, first.focus())
	h.listensFor(t, first.typing(), true)
	say(t, conn, second.focus())
	h.listensFor(t, second.typing(), true)
	h.listensFor(t, first.typing(), false)
	// The same again changes nothing.
	say(t, conn, second.focus())
	say(t, conn, fields{"type": "focus"})
	h.listensFor(t, second.typing(), false)
	if _, times := h.bus.listening(second.typing()); times != 1 {
		t.Errorf("the pod started listening %d times for one conversation in front", times)
	}

	// What the connection hears of typing ends with the conversation: the account leaves it.
	say(t, conn, first.focus())
	h.listensFor(t, first.typing(), true)
	account := "account-" + h.identity.AccountID.String()
	h.audience.set(h.identity.AccountID, account, second.heard())
	h.bus.publish(account, `{"type":"conversations.changed"}`)
	h.listensFor(t, first.typing(), false)
	h.listensFor(t, first.heard(), false)
	if got := next(t, conn); !strings.Contains(got, "conversations.changed") {
		t.Fatalf("read %s, want the event that took the conversation away", got)
	}

	// A change that leaves the conversation where it is leaves the signs of typing as well.
	say(t, conn, second.focus())
	h.listensFor(t, second.typing(), true)
	h.bus.publish(account, `{"type":"conversations.changed"}`)
	if got := next(t, conn); !strings.Contains(got, "conversations.changed") {
		t.Fatalf("read %s, want the event", got)
	}
	if now, times := h.bus.listening(second.typing()); !now || times != 2 {
		t.Errorf("after a change elsewhere the pod listens = %v, started %d times; want it to have stayed", now, times)
	}
	// It ends with the connection.
	_ = conn.Close(websocket.StatusNormalClosure, "")
	h.listensFor(t, second.typing(), false)
}

func TestSignsOfTypingAreHandedOnAtAPace(t *testing.T) {
	h := newHarness(t, nil)
	talk := newPlace()
	h.member(h.identity.AccountID, "Ada", talk)
	conn := h.connect(t)
	// With the mark after them, no more than may wait for the loop of the connection: what does not fit
	// there is dropped before any pace counts it, and the mark could be among it.
	const signs = signalBacklog - 1
	for range signs {
		say(t, conn, talk.typingSignal())
	}
	say(t, conn, talk.focus())
	h.listensFor(t, talk.typing(), true)
	// The pace gives one more for every second the test took.
	if got := len(h.bus.published()); got < typingBurst || got > typingBurst+2 {
		t.Fatalf("the pod handed on %d of %d signs at once, want about %d", got, signs, typingBurst)
	}
}

// Every list of members to watch may cost the store a question per member. A browser that sends lists
// faster than ours ever does has the surplus dropped, whoever it names.
func TestListsOfMembersToWatchAreTakenAtAPace(t *testing.T) {
	h := newHarness(t, nil)
	talk := newPlace()
	h.member(h.identity.AccountID, "Ada", talk)
	conn := h.connect(t)
	// As above: with the mark, no more than may wait for the loop of the connection.
	const lists = signalBacklog - 1
	for range lists {
		say(t, conn, fields{"type": "presence.watch", "spaceId": talk.space, "memberIds": []uuid.UUID{uuid.New()}})
	}
	say(t, conn, talk.focus())
	h.listensFor(t, talk.typing(), true)
	waitForWatches(t, h.server.presence)
	// The pace gives one more for every second the test took.
	if gets, _ := h.store.counts(); gets < watchBurst || gets > watchBurst+2 {
		t.Fatalf("the store was asked %d times for %d lists at once, want about %d", gets, lists, watchBurst)
	}
}

// How long ago the browser was used reaches the pod under the name the API description gives it.
func TestTheSignOfActivityCarriesHowLongAgoTheBrowserWasUsed(t *testing.T) {
	h := newHarness(t, nil)
	talk := newPlace()
	h.member(h.identity.AccountID, "Ada", talk)
	conn := h.connect(t)
	say(t, conn, fields{"type": "activity", "idleSeconds": 540})
	// The mark: once the pod listens for it, it has heeded what came before.
	say(t, conn, talk.focus())
	h.listensFor(t, talk.typing(), true)

	p := h.server.presence
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.conns) != 1 {
		t.Fatalf("the pod knows %d connections, want one", len(p.conns))
	}
	for _, attached := range p.conns {
		if left := time.Until(attached.activeUntil); left <= 0 || left > time.Minute {
			t.Fatalf("used nine minutes ago, the browser counts as active for %v more, want up to a minute", left)
		}
	}
}

func TestWhatThePodDoesNotUnderstandItPassesOver(t *testing.T) {
	h := newHarness(t, nil)
	talk := newPlace()
	h.member(h.identity.AccountID, "Ada", talk)
	conn := h.connect(t)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for _, text := range []string{
		`not json`, `[1,2]`, `"typing"`, `{}`, `{"type":"from a later release","conversationId":7}`,
		`{"type":"typing","spaceId":"not an id"}`, `{"type":"presence.watch","spaceId":null,"memberIds":"all"}`,
		`{"type":"typing"}`, `{"type":"presence.watch"}`,
	} {
		if err := conn.Write(ctx, websocket.MessageText, []byte(text)); err != nil {
			t.Fatal(err)
		}
	}
	if err := conn.Write(ctx, websocket.MessageBinary, []byte{0, 1, 2}); err != nil {
		t.Fatal(err)
	}
	say(t, conn, talk.focus())
	h.listensFor(t, talk.typing(), true)
	if said := h.bus.published(); len(said) != 0 {
		t.Errorf("the pod handed on %v", said)
	}
	h.bus.publish(talk.heard(), `{"type":"marker"}`)
	if got := next(t, conn); got != `{"type":"marker"}` {
		t.Fatalf("read %s, want the connection to go on as before", got)
	}
}

func TestABrowserThatSendsMoreThanOursEverDoIsDisconnected(t *testing.T) {
	h := newHarness(t, nil)
	conn := h.connect(t)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for range 5 * signalBurst {
		// The server may have closed the connection while this side still writes.
		if err := conn.Write(ctx, websocket.MessageText, []byte(`{"type":"activity"}`)); err != nil {
			break
		}
	}
	if status := closeStatus(t, conn); status != CloseTooManySignals {
		t.Fatalf("closed with %d, want %d", status, CloseTooManySignals)
	}
}

func TestAMessageLargerThanAnySignalEndsTheConnection(t *testing.T) {
	h := newHarness(t, nil)
	conn := h.connect(t)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	// The largest signal there is fits.
	members := make([]uuid.UUID, MaxWatchedMembers)
	for i := range members {
		members[i] = uuid.New()
	}
	say(t, conn, fields{"type": "presence.watch", "spaceId": uuid.New(), "memberIds": members})
	huge := `{"type":"activity","padding":"` + strings.Repeat("x", maxSignalSize) + `"}`
	if err := conn.Write(ctx, websocket.MessageText, []byte(huge)); err != nil {
		t.Fatal(err)
	}
	if status := closeStatus(t, conn); status != websocket.StatusMessageTooBig {
		t.Fatalf("closed with %d, want %d", status, websocket.StatusMessageTooBig)
	}
}

// The whole way of a status: a browser says that somebody is there, the pod writes it, and a connection
// that watches the member hears it.
func TestTheStatusOfAMemberFollowsWhatTheirBrowserSays(t *testing.T) {
	h := newHarness(t, nil)
	h.server.SetPresenceTiming(0, 0, 5*time.Millisecond)
	stop, err := h.server.Start()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(stop)
	talk := newPlace()
	ada := h.member(h.identity.AccountID, "Ada", talk)
	grace := uuid.New()
	h.member(grace, "Grace", talk)

	watching := h.connectAs(t, "grace", grace)
	status := func(when string, want openapi.PresenceStatus) {
		t.Helper()
		var got openapi.PresenceEvent
		if err := json.Unmarshal([]byte(next(t, watching)), &got); err != nil {
			t.Fatal(err)
		}
		if got.Type != openapi.Presence || got.SpaceId != talk.space || len(got.Members) != 1 ||
			got.Members[0].MemberId != ada.ID || got.Members[0].Status != want {
			t.Fatalf("%s: read %+v, want ada %s", when, got, want)
		}
	}
	say(t, watching, fields{"type": "presence.watch", "spaceId": talk.space, "memberIds": []uuid.UUID{ada.ID}})
	status("before ada connects", openapi.Offline)

	conn := h.connect(t)
	status("once ada is connected", openapi.Away)
	say(t, conn, fields{"type": "activity"})
	status("once somebody is at her browser", openapi.Online)

	// She sets herself away: her account is told that something about its memberships has changed.
	away := ada
	away.Away = true
	h.audience.setMembers(h.identity.AccountID, away)
	h.bus.publish("account-"+h.identity.AccountID.String(), `{"type":"memberships.changed"}`)
	status("once she has set herself away", openapi.Away)

	_ = conn.Close(websocket.StatusNormalClosure, "")
	status("once her browser is gone", openapi.Offline)
}
