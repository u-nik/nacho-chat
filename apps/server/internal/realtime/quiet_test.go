package realtime

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/quiet"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// rulebook stands in for the database: by which rules the notifications of members are paused.
type rulebook struct {
	mu    sync.Mutex
	rules map[uuid.UUID]events.Quiet
	fail  error
	// asked are the questions, as whom and about how many members.
	asked []question
}

type question struct {
	who     tenant.Principal
	members int
}

func (b *rulebook) read(_ context.Context, who tenant.Principal, _ uuid.UUID, memberIDs []uuid.UUID) (map[uuid.UUID]events.Quiet, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.asked = append(b.asked, question{who, len(memberIDs)})
	if b.fail != nil {
		return nil, b.fail
	}
	found := map[uuid.UUID]events.Quiet{}
	for _, id := range memberIDs {
		if rules, ok := b.rules[id]; ok {
			found[id] = rules
		}
	}
	return found, nil
}

func (b *rulebook) questions() []question {
	b.mu.Lock()
	defer b.mu.Unlock()
	return append([]question(nil), b.asked...)
}

func pausedUntil(until time.Time, version int32) events.Quiet {
	return events.Quiet{Rules: quiet.Rules{}.PauseUntil(until), Version: version}
}

// marked returns what the next event a connection was handed says about paused notifications: "paused", "not", or
// "unknown" where it says nothing.
func marked(t *testing.T, c *client) map[uuid.UUID]string {
	t.Helper()
	select {
	case event := <-c.out:
		var got openapi.PresenceEvent
		if err := json.Unmarshal(event.payload, &got); err != nil || got.Type != openapi.Presence {
			t.Fatalf("handed %q (%v), want an event about presence", event.payload, err)
		}
		marks := map[uuid.UUID]string{}
		for _, member := range got.Members {
			switch paused := member.NotificationsPaused; {
			case paused == nil:
				marks[member.MemberId] = "unknown"
			case *paused:
				marks[member.MemberId] = "paused"
			default:
				marks[member.MemberId] = "not"
			}
		}
		saysNoMore(t, event.payload)
		return marks
	case <-time.After(5 * time.Second):
		t.Fatal("the connection was handed nothing")
		return nil
	}
}

// saysNoMore checks that an event about presence has no field but these: the end of a pause and its reason are nobody
// else's business, whatever the event is made from.
func saysNoMore(t *testing.T, payload []byte) {
	t.Helper()
	var event map[string]json.RawMessage
	var members []map[string]json.RawMessage
	if err := errors.Join(json.Unmarshal(payload, &event), json.Unmarshal(event["members"], &members)); err != nil {
		t.Fatal(err)
	}
	fields := map[string]bool{}
	for _, object := range append(members, event) {
		for field := range object {
			fields[field] = true
		}
	}
	for _, known := range []string{"type", "spaceId", "members", "memberId", "status", "notificationsPaused"} {
		delete(fields, known)
	}
	if len(fields) > 0 {
		t.Errorf("the event says more than that notifications are paused: %s", payload)
	}
}

func TestAWatchSaysWhoseNotificationsArePaused(t *testing.T) {
	w := newWorld(t)
	pod, _ := w.pod()
	offline, other, bot := uuid.New(), uuid.New(), uuid.New()
	book := &rulebook{rules: map[uuid.UUID]events.Quiet{
		offline: pausedUntil(w.clock.now().Add(10*time.Minute), 3),
		other:   {Version: 1},
	}}
	pod.quietOf = book.read
	watching := w.connection(pod, uuid.New())
	list := []uuid.UUID{offline, other, bot}
	pod.watch(context.Background(), watching, w.space, list)
	if got := marked(t, watching); got[offline] != "paused" || got[other] != "not" || got[bot] != "not" {
		t.Fatalf("answered %v, want only the offline member paused", got)
	}
	if asked := book.questions(); len(asked) != 1 || asked[0] != (question{tenant.Person(watching.accountID), 3}) {
		t.Errorf("asked %v, want one question about three members, as the person who watches", asked)
	}

	// The end of the pause comes without anybody saying so.
	w.clock.advance(9 * time.Minute)
	pod.watch(context.Background(), watching, w.space, list)
	marked(t, watching)
	step(pod)
	nothingHanded(t, watching, "before the end of the pause")
	w.clock.advance(time.Minute)
	step(pod)
	if got := marked(t, watching); len(got) != 1 || got[offline] != "not" {
		t.Errorf("at the end of the pause: %v, want the member no longer paused", got)
	}
	step(pod)
	nothingHanded(t, watching, "once the end was told")
}

func TestTheRulesOfMembersAreReadOnceInAWhile(t *testing.T) {
	w := newWorld(t)
	pod, _ := w.pod()
	member := uuid.New()
	book := &rulebook{rules: map[uuid.UUID]events.Quiet{member: {Version: 1}}}
	pod.quietOf = book.read
	watching := w.connection(pod, uuid.New())
	watch := func() map[uuid.UUID]string {
		pod.watch(context.Background(), watching, w.space, []uuid.UUID{member})
		return marked(t, watching)
	}
	watch()
	w.clock.advance(marksFresh - time.Second)
	watch()
	if asked := len(book.questions()); asked != 1 {
		t.Errorf("asked %d times within %s, want once", asked, marksFresh)
	}
	// Somebody pauses without a connection, or the word of their pod got lost.
	book.rules[member] = pausedUntil(w.clock.now().Add(time.Hour), 2)
	w.clock.advance(time.Second)
	// Those who watch already hear the difference before the answer.
	if got := watch(); got[member] != "paused" {
		t.Errorf("read again: %v, want paused", got)
	}
	w.clock.advance(2*marksFresh + time.Second)
	step(pod)
	if len(pod.marks) != 0 {
		t.Errorf("the pod keeps the rules of members nobody watches: %v", pod.marks)
	}
}

// A database that does not answer keeps nobody from hearing who is online.
func TestAWatchIsAnsweredWithoutTheDatabase(t *testing.T) {
	w := newWorld(t)
	pod, _ := w.pod()
	member := uuid.New()
	book := &rulebook{fail: errors.New("database is down")}
	pod.quietOf = book.read
	watching := w.connection(pod, uuid.New())
	pod.watch(context.Background(), watching, w.space, []uuid.UUID{member})
	if got := marked(t, watching); got[member] != "unknown" {
		t.Errorf("answered %v, want the status without a word about notifications", got)
	}
	book.mu.Lock()
	book.fail, book.rules = nil, map[uuid.UUID]events.Quiet{member: pausedUntil(w.clock.now().Add(time.Hour), 1)}
	book.mu.Unlock()
	pod.watch(context.Background(), watching, w.space, []uuid.UUID{member})
	if got := marked(t, watching); got[member] != "paused" {
		t.Errorf("answered %v, want paused once the database answers", got)
	}
}

// Whoever pauses is told of on every pod at once; the earlier of two words changes nothing.
func TestAPauseReachesWhoeverWatchesOnEveryPod(t *testing.T) {
	w := newWorld(t)
	here, _ := w.pod()
	there, bus := w.pod()
	ada := uuid.New()
	tab := newClient(uuid.New())
	member := events.Member{SpaceID: w.space, ID: ada, Quiet: events.Quiet{Version: 1}}
	here.attach(tab, []events.Member{member})
	step(here)

	watching := w.connection(there, uuid.New())
	there.watch(context.Background(), watching, w.space, []uuid.UUID{ada})
	if got := marked(t, watching); got[ada] != "unknown" {
		t.Fatalf("answered %v", got)
	}
	member.Quiet = pausedUntil(w.clock.now().Add(time.Hour), 2)
	here.attach(tab, []events.Member{member})
	step(here)
	if got := marked(t, watching); got[ada] != "paused" {
		t.Fatalf("after the pause: %v, want paused", got)
	}
	// Another tab of the account that learned the same later says nothing new.
	here.attach(tab, []events.Member{member})
	step(here)
	nothingHanded(t, watching, "after the same rules again")

	member.Quiet = events.Quiet{Version: 3}
	here.attach(tab, []events.Member{member})
	step(here)
	if got := marked(t, watching); got[ada] != "not" {
		t.Fatalf("after resuming: %v, want not paused", got)
	}
	late, err := json.Marshal(change{MemberID: ada, Quiet: &events.Quiet{Rules: quiet.Rules{}.PauseUntil(w.clock.now().Add(time.Hour)), Version: 2}})
	if err != nil {
		t.Fatal(err)
	}
	bus.publish(events.ToPresence(w.space), string(late))
	nothingHanded(t, watching, "after an earlier word arrived late")
}

// Whoever connects with rules of their own says so: another pod may know older ones.
func TestAConnectionSaysTheRulesOfItsMember(t *testing.T) {
	w := newWorld(t)
	pod, bus := w.pod()
	paused, plain := uuid.New(), uuid.New()
	pod.attach(newClient(uuid.New()), []events.Member{{SpaceID: w.space, ID: paused, Quiet: pausedUntil(w.clock.now().Add(time.Hour), 4)}})
	pod.attach(newClient(uuid.New()), []events.Member{{SpaceID: w.space, ID: plain, Quiet: events.Quiet{Version: 9}}})
	step(pod)
	var told []uuid.UUID
	for _, one := range bus.published() {
		var said change
		if err := json.Unmarshal([]byte(one.payload), &said); err != nil {
			t.Fatal(err)
		}
		if said.Quiet != nil {
			told = append(told, said.MemberID)
		}
	}
	if len(told) != 1 || told[0] != paused {
		t.Errorf("told the rules of %v, want only those of who has set some", told)
	}
}

// At the end of the day many become quiet at once: each connection hears its own members in one event.
func TestManyWhoBecomeQuietComeInOneEvent(t *testing.T) {
	w := newWorld(t)
	pod, _ := w.pod()
	until := w.clock.now().Add(time.Minute)
	book := &rulebook{rules: map[uuid.UUID]events.Quiet{}}
	pod.quietOf = book.read
	members := make([]uuid.UUID, 20)
	for i := range members {
		members[i] = uuid.New()
		book.rules[members[i]] = pausedUntil(until, 1)
	}
	all, some := w.connection(pod, uuid.New()), w.connection(pod, uuid.New())
	some.bot = &auth.Token{}
	pod.watch(context.Background(), all, w.space, members)
	marked(t, all)
	pod.watch(context.Background(), some, w.space, members[:2])
	marked(t, some)
	w.clock.advance(time.Minute)
	step(pod)
	if got := marked(t, all); len(got) != 20 {
		t.Errorf("one event about %d members, want 20", len(got))
	}
	if got := marked(t, some); len(got) != 2 || got[members[0]] != "not" {
		t.Errorf("a connection that watches two heard %v", got)
	}
	nothingHanded(t, all, "after the one event")
}
