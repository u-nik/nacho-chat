package realtime

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"
	dto "github.com/prometheus/client_model/go"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
)

// clock is the time of a test; it moves when the test says so.
type clock struct {
	mu sync.Mutex
	at time.Time
}

func (c *clock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.at
}

func (c *clock) advance(by time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.at = c.at.Add(by)
}

// world is what the pods of a test share: the store, the time, and a bus each that reaches the others.
type world struct {
	t     *testing.T
	store *fakeStore
	clock *clock
	buses []*fakeBus
	space uuid.UUID
}

func newWorld(t *testing.T) *world {
	return &world{t: t, store: newFakeStore(), clock: &clock{at: time.Unix(1_800_000_000, 0)}, space: uuid.New()}
}

// pod adds a pod. Its timing is the one of production; the tests move the clock instead. Only the limit of a step in the
// store goes by the clock of the machine, and a busy one must not reach it while a test holds a step.
func (w *world) pod() (*presence, *fakeBus) {
	bus := newFakeBus()
	for _, other := range w.buses {
		other.peers = append(other.peers, bus)
		bus.peers = append(bus.peers, other)
	}
	w.buses = append(w.buses, bus)
	p := newPresence(w.store, bus, prometheus.NewCounter(prometheus.CounterOpts{Name: "test_presence_store_failures_total"}))
	p.now = w.clock.now
	p.timeout = time.Minute
	return p, bus
}

// failures is how often a pod left the store alone after it failed.
func failures(t *testing.T, p *presence) float64 {
	t.Helper()
	var metric dto.Metric
	if err := p.failures.Write(&metric); err != nil {
		t.Fatal(err)
	}
	return metric.GetCounter().GetValue()
}

// connection returns a connection of a member of the space of the test to pod p.
func (w *world) connection(p *presence, member uuid.UUID) *client {
	c := newClient(uuid.New())
	p.attach(c, []events.Member{{SpaceID: w.space, ID: member}})
	return c
}

func (w *world) status(member uuid.UUID) openapi.PresenceStatus {
	return w.store.parts(memberKey{w.space, member}.store()).status(w.clock.now())
}

func (w *world) want(member uuid.UUID, want openapi.PresenceStatus, when string) {
	w.t.Helper()
	if got := w.status(member); got != want {
		w.t.Fatalf("%s: status = %q, want %q", when, got, want)
	}
}

func step(pods ...*presence) {
	for _, p := range pods {
		p.step(context.Background())
	}
}

// handed returns the statuses of the next event a connection was handed.
func handed(t *testing.T, c *client) map[uuid.UUID]openapi.PresenceStatus {
	t.Helper()
	select {
	case event := <-c.out:
		var got openapi.PresenceEvent
		if err := json.Unmarshal(event.payload, &got); err != nil || got.Type != openapi.Presence {
			t.Fatalf("handed %q (%v), want an event about presence", event.payload, err)
		}
		statuses := map[uuid.UUID]openapi.PresenceStatus{}
		for _, member := range got.Members {
			statuses[member.MemberId] = member.Status
		}
		return statuses
	case <-time.After(5 * time.Second):
		t.Fatal("the connection was handed nothing")
		return nil
	}
}

func nothingHanded(t *testing.T, c *client, when string) {
	t.Helper()
	select {
	case event := <-c.out:
		t.Fatalf("%s: the connection was handed %q", when, event.payload)
	default:
	}
}

func TestWhatThePodsSayTogetherIsTheStatusOfAMember(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	fresh, old := now.Add(-30*time.Second).Unix(), now.Add(-events.PresenceTTL-time.Second).Unix()
	cases := map[string]struct {
		parts parts
		want  openapi.PresenceStatus
	}{
		"nobody says anything":             {parts{}, openapi.Offline},
		"connected, nobody there":          {parts{"a": {openapi.Away, fresh}}, openapi.Away},
		"somebody there on one pod":        {parts{"a": {openapi.Away, fresh}, "b": {openapi.Online, fresh}}, openapi.Online},
		"a pod that has not written since": {parts{"a": {openapi.Online, old}}, openapi.Offline},
		"only the living pods count":       {parts{"a": {openapi.Online, old}, "b": {openapi.Away, fresh}}, openapi.Away},
	}
	for name, tc := range cases {
		if got := tc.parts.status(now); got != tc.want {
			t.Errorf("%s: status = %q, want %q", name, got, tc.want)
		}
	}

	next := parts{"dead": {openapi.Online, old}, "other": {openapi.Away, fresh}, "self": {openapi.Away, fresh}}.with("self", openapi.Online, now)
	if len(next) != 2 || next["self"] != (part{openapi.Online, now.Unix()}) || next["other"].Status != openapi.Away {
		t.Errorf("with = %v, want the own part replaced, the living one kept and the dead one gone", next)
	}
	if left := next.with("self", "", now); len(left) != 1 || left["other"].Status != openapi.Away {
		t.Errorf("with an empty status = %v, want the own part gone", left)
	}
	if got := decodeParts([]byte("not json")); len(got) != 0 {
		t.Errorf("an entry nobody can read = %v, want none", got)
	}
}

func TestAMemberIsOnlineWhileSomebodyIsAtOneOfTheirBrowsers(t *testing.T) {
	w := newWorld(t)
	pod, _ := w.pod()
	member := uuid.New()

	c := w.connection(pod, member)
	step(pod)
	w.want(member, openapi.Offline, "before the browser had its moment to say whether somebody is there")
	w.clock.advance(joinDelay)
	step(pod)
	w.want(member, openapi.Away, "connected, and nobody said that somebody is there")

	pod.active(c, 0)
	step(pod)
	w.want(member, openapi.Online, "after the browser said that somebody is there")

	w.clock.advance(awayAfter - time.Second)
	step(pod)
	w.want(member, openapi.Online, "shortly before ten minutes without a sign")
	w.clock.advance(2 * time.Second)
	step(pod)
	w.want(member, openapi.Away, "after ten minutes without a sign")

	pod.active(c, 0)
	step(pod)
	w.want(member, openapi.Online, "back at the browser")

	pod.detach(c)
	step(pod)
	w.want(member, openapi.Online, "a moment after the connection ended")
	w.clock.advance(leaveGrace)
	step(pod)
	w.want(member, openapi.Offline, "once nobody came back")
	if len(pod.served) != 0 || len(pod.conns) != 0 || len(pod.due) != 0 {
		t.Errorf("the pod keeps %d members, %d connections and %d writes of somebody who is gone", len(pod.served), len(pod.conns), len(pod.due))
	}
}

// A page that is loaded again ends its connection and opens another. Without the grace for the one and the
// delay for the other, everybody who watches would see the member go and come.
func TestWhoLoadsThePageAgainIsNeitherGoneNorAwayInBetween(t *testing.T) {
	w := newWorld(t)
	pod, bus := w.pod()
	member := uuid.New()
	first := w.connection(pod, member)
	w.clock.advance(joinDelay)
	pod.active(first, 0)
	step(pod)
	w.want(member, openapi.Online, "at the browser")
	said := len(bus.published())

	pod.detach(first)
	step(pod)
	w.clock.advance(500 * time.Millisecond)
	second := w.connection(pod, member)
	step(pod)
	w.want(member, openapi.Online, "the new connection is there, its browser has not spoken yet")
	w.clock.advance(200 * time.Millisecond)
	pod.active(second, 0)
	step(pod)
	w.clock.advance(leaveGrace + joinDelay)
	step(pod)
	w.want(member, openapi.Online, "after the page is back")
	if got := len(bus.published()); got != said {
		t.Errorf("the pod announced %d changes while the page loaded again, want none", got-said)
	}
}

func TestWhoSetsThemselvesAwayIsAwayWhateverTheirBrowserSays(t *testing.T) {
	w := newWorld(t)
	pod, _ := w.pod()
	member := uuid.New()
	c := newClient(uuid.New())
	pod.attach(c, []events.Member{{SpaceID: w.space, ID: member, Away: true}})
	pod.active(c, 0)
	w.clock.advance(joinDelay)
	step(pod)
	w.want(member, openapi.Away, "set away by hand, with somebody at the browser")

	pod.attach(c, []events.Member{{SpaceID: w.space, ID: member}})
	step(pod)
	w.want(member, openapi.Online, "back by hand")

	pod.attach(c, []events.Member{{SpaceID: w.space, ID: member, Away: true}})
	step(pod)
	w.want(member, openapi.Away, "away by hand again")
}

func TestAMemberOnTwoPodsIsOnlineWhileOneOfThemSaysSo(t *testing.T) {
	w := newWorld(t)
	here, _ := w.pod()
	there, _ := w.pod()
	member := uuid.New()
	atDesk := w.connection(here, member)
	inPocket := w.connection(there, member)
	w.clock.advance(joinDelay)
	here.active(atDesk, 0)
	step(here, there)
	w.want(member, openapi.Online, "somebody at one of two browsers")
	if got := w.store.parts(memberKey{w.space, member}.store()); len(got) != 2 {
		t.Fatalf("the entry holds %d parts, want one of each pod", len(got))
	}

	here.detach(atDesk)
	w.clock.advance(leaveGrace)
	step(here, there)
	w.want(member, openapi.Away, "the browser somebody was at is gone, the other is still connected")

	there.detach(inPocket)
	w.clock.advance(leaveGrace)
	step(here, there)
	w.want(member, openapi.Offline, "both gone")
}

// Two pods change the same entry in the same moment. Whoever is second must not write over the first.
func TestTwoPodsThatWriteAtOnceBothKeepTheirPart(t *testing.T) {
	w := newWorld(t)
	here, _ := w.pod()
	there, _ := w.pod()
	member := uuid.New()
	w.connection(here, member)
	c := w.connection(there, member)
	there.active(c, 0)
	w.clock.advance(joinDelay)

	w.store.mu.Lock()
	w.store.beforePut = func() { step(there) }
	w.store.mu.Unlock()
	step(here)

	got := w.store.parts(memberKey{w.space, member}.store())
	if len(got) != 2 || got[here.pod].Status != openapi.Away || got[there.pod].Status != openapi.Online {
		t.Fatalf("the entry = %v, want the parts of both pods", got)
	}
	w.want(member, openapi.Online, "after both wrote")

	// The pod that was second knows the entry as it is now: its next write needs no second try.
	_, before := w.store.counts()
	w.clock.advance(presenceRefresh)
	step(here)
	if _, after := w.store.counts(); after != before+1 {
		t.Errorf("the next write took %d tries, want 1", after-before)
	}
}

func TestAPodThatDiedTakesNobodyWithItForLongerThanAMinute(t *testing.T) {
	w := newWorld(t)
	dead, _ := w.pod()
	alive, _ := w.pod()
	member, watcher := uuid.New(), uuid.New()
	c := w.connection(dead, member)
	dead.active(c, 0)
	w.clock.advance(joinDelay)
	step(dead)
	w.want(member, openapi.Online, "while the pod lives")

	// The pod is gone without a word: nothing takes its part out of the entry.
	w.clock.advance(events.PresenceTTL + time.Second)
	watching := w.connection(alive, watcher)
	alive.watch(context.Background(), watching, w.space, []uuid.UUID{member})
	if got := handed(t, watching); got[member] != openapi.Offline {
		t.Fatalf("a minute after the pod died its member is %q, want offline", got[member])
	}

	// Whoever writes the entry next takes the dead part out.
	again := w.connection(alive, member)
	alive.active(again, 0)
	w.clock.advance(joinDelay)
	step(alive)
	if got := w.store.parts(memberKey{w.space, member}.store()); len(got) != 1 || got[alive.pod].Status != openapi.Online {
		t.Errorf("the entry = %v, want the part of the living pod alone", got)
	}
}

func TestAPodWritesAgainBeforeItsWordGrowsOld(t *testing.T) {
	w := newWorld(t)
	pod, bus := w.pod()
	member := uuid.New()
	c := w.connection(pod, member)
	pod.active(c, 0)
	w.clock.advance(joinDelay)
	step(pod)
	_, written := w.store.counts()
	said := len(bus.published())

	w.clock.advance(presenceRefresh - time.Second)
	step(pod)
	if _, got := w.store.counts(); got != written {
		t.Fatalf("the pod wrote %d times before its word grew old", got-written)
	}
	w.clock.advance(time.Second)
	step(pod)
	if _, got := w.store.counts(); got != written+1 {
		t.Fatalf("the pod wrote %d times after %s, want once", got-written, presenceRefresh)
	}
	if got := len(bus.published()); got != said {
		t.Errorf("the pod announced %d changes for saying the same again", got-said)
	}

	// The store forgets what nobody has written for a minute; an entry that is gone is made anew.
	w.store.expire(memberKey{w.space, member}.store())
	w.clock.advance(presenceRefresh)
	step(pod)
	w.want(member, openapi.Online, "after the entry had expired")
}

func TestWhoLeavesASpaceIsOfflineThere(t *testing.T) {
	w := newWorld(t)
	pod, _ := w.pod()
	other := uuid.New()
	here, there := uuid.New(), uuid.New()
	c := newClient(uuid.New())
	pod.attach(c, []events.Member{{SpaceID: w.space, ID: here}, {SpaceID: other, ID: there}})
	pod.active(c, 0)
	w.clock.advance(joinDelay)
	step(pod)
	elsewhere := func() openapi.PresenceStatus {
		return w.store.parts(memberKey{other, there}.store()).status(w.clock.now())
	}
	if got := elsewhere(); got != openapi.Online {
		t.Fatalf("status in the second space = %q, want online", got)
	}

	// The account is told that its spaces have changed, and its connection asks who it is now.
	pod.attach(c, []events.Member{{SpaceID: w.space, ID: here}})
	w.clock.advance(leaveGrace)
	step(pod)
	if got := elsewhere(); got != openapi.Offline {
		t.Errorf("status in the space the account left = %q, want offline", got)
	}
	w.want(here, openapi.Online, "in the space the account stayed in")
}

func TestAConnectionHearsTheStatusOfWhomItWatches(t *testing.T) {
	w := newWorld(t)
	here, bus := w.pod()
	there, _ := w.pod()
	ada, grace, linus, watcher := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	atAda := w.connection(there, ada)
	there.active(atAda, 0)
	w.clock.advance(joinDelay)
	step(there)

	watching := w.connection(here, watcher)
	here.watch(context.Background(), watching, w.space, []uuid.UUID{ada, grace})
	got := handed(t, watching)
	if len(got) != 2 || got[ada] != openapi.Online || got[grace] != openapi.Offline {
		t.Fatalf("the answer = %v, want ada online and grace offline", got)
	}

	// Somebody the connection watches arrives on another pod.
	atGrace := w.connection(there, grace)
	w.clock.advance(joinDelay)
	step(there)
	if got := handed(t, watching); len(got) != 1 || got[grace] != openapi.Away {
		t.Fatalf("after grace connected: %v, want grace away", got)
	}
	there.active(atGrace, 0)
	step(there)
	if got := handed(t, watching); len(got) != 1 || got[grace] != openapi.Online {
		t.Fatalf("after grace came to her browser: %v, want grace online", got)
	}

	// Saying the same again is no change, and nobody is told about somebody they do not watch.
	w.clock.advance(presenceRefresh)
	step(there)
	atLinus := w.connection(there, linus)
	there.active(atLinus, 0)
	w.clock.advance(joinDelay)
	step(there)
	nothingHanded(t, watching, "after a member nobody watches came online")

	// What the connection watches next replaces what it watched.
	here.watch(context.Background(), watching, w.space, []uuid.UUID{linus})
	if got := handed(t, watching); len(got) != 1 || got[linus] != openapi.Online {
		t.Fatalf("the second answer = %v, want linus online", got)
	}
	there.detach(atGrace)
	w.clock.advance(leaveGrace)
	step(there)
	nothingHanded(t, watching, "after a member the connection watches no more went offline")
	there.detach(atLinus)
	w.clock.advance(leaveGrace)
	step(there)
	if got := handed(t, watching); got[linus] != openapi.Offline {
		t.Fatalf("after linus left: %v, want linus offline", got)
	}

	// The pod listens for the changes of a space for as long as one of its connections watches it.
	if now, _ := bus.listening(events.ToPresence(w.space)); !now {
		t.Fatal("the pod does not listen for the changes of a space it has a watcher for")
	}
	here.detach(watching)
	if now, _ := bus.listening(events.ToPresence(w.space)); now {
		t.Error("the pod still listens for the changes of a space nobody watches")
	}
}

// Of whom a connection did not watch yet, it hears with the answer first: a change that arrives while the pod still asks
// the store is in the answer, also where the store then fails, and no event of its own ahead of it.
func TestAChangeWhileTheStoreIsAskedIsInTheAnswer(t *testing.T) {
	for name, failure := range map[string]error{"the store answers": nil, "the store fails": errors.New("no store")} {
		w := newWorld(t)
		here, _ := w.pod()
		there, _ := w.pod()
		ada := uuid.New()
		w.connection(there, ada)
		watching := w.connection(here, uuid.New())
		w.store.beforeNextGet(func() {
			w.clock.advance(joinDelay)
			step(there)
			w.store.failing(failure)
		})
		here.watch(context.Background(), watching, w.space, []uuid.UUID{ada})
		if got := handed(t, watching); len(got) != 1 || got[ada] != openapi.Away {
			t.Errorf("%s: the answer = %v, want ada away", name, got)
		}
		here.asking.Wait()
		nothingHanded(t, watching, name+", after the answer")
	}
}

// A list takes the place of the one before with its answer: until then the connection hears the changes of that one, so
// that a slow store holds up nobody who is on the screen already.
func TestAListAppliesFromItsAnswerOn(t *testing.T) {
	w := newWorld(t)
	here, _ := w.pod()
	there, _ := w.pod()
	ada, grace := uuid.New(), uuid.New()
	watching := w.connection(here, uuid.New())
	here.watch(context.Background(), watching, w.space, []uuid.UUID{ada})
	if got := handed(t, watching); len(got) != 1 || got[ada] != openapi.Offline {
		t.Fatalf("the first answer = %v, want ada offline", got)
	}
	w.connection(there, ada)
	w.store.beforeNextGet(func() {
		w.clock.advance(joinDelay)
		step(there)
	})
	here.watch(context.Background(), watching, w.space, []uuid.UUID{grace})
	if got := handed(t, watching); len(got) != 1 || got[ada] != openapi.Away {
		t.Fatalf("while the store is asked about grace: %v, want ada away", got)
	}
	if got := handed(t, watching); len(got) != 1 || got[grace] != openapi.Offline {
		t.Fatalf("the second answer = %v, want grace offline", got)
	}
}

// Whoever leaves the space while the store is asked gets no answer about its members, and the pod goes on.
func TestWhoLeavesTheSpaceWhileTheStoreIsAskedGetsNoAnswer(t *testing.T) {
	w := newWorld(t)
	pod, _ := w.pod()
	watching := w.connection(pod, uuid.New())
	w.store.beforeNextGet(func() { pod.attach(watching, nil) })
	pod.watch(context.Background(), watching, w.space, []uuid.UUID{uuid.New()})
	pod.asking.Wait()
	nothingHanded(t, watching, "after the account left the space")
}

// A list for another space ends the one before at once, also while that one is still being answered.
func TestAListForAnotherSpaceEndsTheOneBefore(t *testing.T) {
	w := newWorld(t)
	here, bus := w.pod()
	there, _ := w.pod()
	ada, elsewhere := uuid.New(), uuid.New()
	watching := newClient(uuid.New())
	here.attach(watching, []events.Member{{SpaceID: w.space, ID: uuid.New()}, {SpaceID: elsewhere, ID: uuid.New()}})
	w.store.beforeNextGet(func() { here.watch(context.Background(), watching, elsewhere, nil) })
	here.watch(context.Background(), watching, w.space, []uuid.UUID{ada})
	here.asking.Wait()
	if now, _ := bus.listening(events.ToPresence(w.space)); now {
		t.Error("the pod still listens for the changes of the space the connection turned away from")
	}
	for range 2 {
		handed(t, watching)
	}
	w.connection(there, ada)
	w.clock.advance(joinDelay)
	step(there)
	nothingHanded(t, watching, "after a change in the space the connection turned away from")
}

// Whoever is let in again in the meantime does not watch any more what they asked for before they left.
func TestAListFromBeforeTheAccountLeftDoesNotApplyWhenItIsBack(t *testing.T) {
	w := newWorld(t)
	pod, bus := w.pod()
	watching := newClient(uuid.New())
	member := []events.Member{{SpaceID: w.space, ID: uuid.New()}}
	pod.attach(watching, member)
	w.store.beforeNextGet(func() {
		pod.attach(watching, nil)
		pod.attach(watching, member)
	})
	pod.watch(context.Background(), watching, w.space, []uuid.UUID{uuid.New()})
	pod.asking.Wait()
	if now, _ := bus.listening(events.ToPresence(w.space)); now {
		t.Error("the pod listens for the changes of a space none of its connections watches")
	}
}

// A list applies from its answer on although a later one is still being answered: lists that follow each other faster
// than the store answers hold up no change.
func TestAListAppliesWhileALaterOneIsAsked(t *testing.T) {
	w := newWorld(t)
	here, _ := w.pod()
	there, _ := w.pod()
	ada, grace := uuid.New(), uuid.New()
	watching := w.connection(here, uuid.New())
	hold := func() (asked, release chan struct{}) {
		asked, release = make(chan struct{}), make(chan struct{})
		w.store.beforeNextGet(func() {
			close(asked)
			<-release
		})
		return asked, release
	}
	askedFirst, releaseFirst := hold()
	here.watch(context.Background(), watching, w.space, []uuid.UUID{ada})
	<-askedFirst
	askedSecond, releaseSecond := hold()
	here.watch(context.Background(), watching, w.space, []uuid.UUID{ada, grace})
	<-askedSecond
	close(releaseFirst)
	if got := handed(t, watching); len(got) != 1 || got[ada] != openapi.Offline {
		t.Fatalf("the first answer = %v, want ada offline", got)
	}
	w.connection(there, ada)
	w.clock.advance(joinDelay)
	step(there)
	if got := handed(t, watching); len(got) != 1 || got[ada] != openapi.Away {
		t.Fatalf("while the second list is asked about: %v, want ada away", got)
	}
	close(releaseSecond)
	if got := handed(t, watching); len(got) != 2 || got[ada] != openapi.Away || got[grace] != openapi.Offline {
		t.Fatalf("the second answer = %v, want ada away and grace offline", got)
	}
}

// Of two lists the later one applies, also where the store answers the earlier one last.
func TestAnEarlierListAnsweredLaterDoesNotApply(t *testing.T) {
	w := newWorld(t)
	here, _ := w.pod()
	there, _ := w.pod()
	ada, grace := uuid.New(), uuid.New()
	watching := w.connection(here, uuid.New())
	asked, release := make(chan struct{}), make(chan struct{})
	w.store.beforeNextGet(func() {
		close(asked)
		<-release
	})
	here.watch(context.Background(), watching, w.space, []uuid.UUID{ada})
	<-asked
	here.watch(context.Background(), watching, w.space, []uuid.UUID{grace})
	if got := handed(t, watching); len(got) != 1 || got[grace] != openapi.Offline {
		t.Fatalf("the answer to the later list = %v, want grace offline", got)
	}
	close(release)
	if got := handed(t, watching); len(got) != 1 || got[ada] != openapi.Offline {
		t.Fatalf("the answer to the earlier list = %v, want ada offline", got)
	}
	w.connection(there, ada)
	w.connection(there, grace)
	w.clock.advance(joinDelay)
	step(there)
	if got := handed(t, watching); len(got) != 1 || got[grace] != openapi.Away {
		t.Fatalf("after both connected: %v, want grace away", got)
	}
	nothingHanded(t, watching, "after a change of the list that applies")
}

// The status of a member is what the store last said. Two changes may arrive in the wrong order.
func TestALaterWordAboutAMemberIsNotOverwrittenByAnEarlierOne(t *testing.T) {
	w := newWorld(t)
	pod, _ := w.pod()
	member := uuid.New()
	watching := w.connection(pod, uuid.New())
	pod.watch(context.Background(), watching, w.space, []uuid.UUID{member})
	handed(t, watching)

	say := func(status string, revision uint64) {
		payload, err := json.Marshal(map[string]any{"memberId": member, "status": status, "revision": revision})
		if err != nil {
			t.Fatal(err)
		}
		pod.heard(events.ToPresence(w.space), payload)
	}
	say("online", 7)
	if got := handed(t, watching); got[member] != openapi.Online {
		t.Fatalf("handed %v, want online", got)
	}
	say("away", 5)
	nothingHanded(t, watching, "after an earlier word arrived late")
	say("invisible", 9)
	nothingHanded(t, watching, "after a word that is no status")
	pod.heard("pres.not-a-space", []byte(`{}`))
	pod.heard(events.ToPresence(w.space), []byte(`not json`))
	nothingHanded(t, watching, "after what nobody can read")
	say("offline", 9)
	if got := handed(t, watching); got[member] != openapi.Offline {
		t.Fatalf("handed %v, want offline", got)
	}
}

func TestOnlyAMemberOfASpaceWatchesIt(t *testing.T) {
	w := newWorld(t)
	pod, bus := w.pod()
	member := uuid.New()
	c := w.connection(pod, member)
	pod.active(c, 0)
	w.clock.advance(joinDelay)
	step(pod)

	stranger := newClient(uuid.New())
	pod.attach(stranger, []events.Member{{SpaceID: uuid.New(), ID: uuid.New()}})
	gets, _ := w.store.counts()
	pod.watch(context.Background(), stranger, w.space, []uuid.UUID{member})
	// What a connection asks is answered next to it; a second question that is answered has waited for
	// the first.
	own := w.connection(pod, uuid.New())
	pod.watch(context.Background(), own, w.space, nil)
	handed(t, own)
	nothingHanded(t, stranger, "after watching a space of others")
	if after, _ := w.store.counts(); after != gets {
		t.Errorf("the store was asked %d times for somebody who may not know", after-gets)
	}
	pod.detach(own)
	if now, _ := bus.listening(events.ToPresence(w.space)); now {
		t.Error("the pod listens for the changes of a space on behalf of a stranger")
	}

	// Who leaves the space stops watching it.
	watching := w.connection(pod, uuid.New())
	pod.watch(context.Background(), watching, w.space, []uuid.UUID{member})
	handed(t, watching)
	pod.attach(watching, nil)
	pod.detach(c)
	w.clock.advance(leaveGrace)
	step(pod)
	nothingHanded(t, watching, "after leaving the space")
	if now, _ := bus.listening(events.ToPresence(w.space)); now {
		t.Error("the pod still listens for a connection that left the space")
	}
}

// A guest hears the status only of whom they see, as of the last time their connection learned who that is:
// what changes there narrows a watch that is already running.
func TestAGuestHearsOnlyWhomTheySee(t *testing.T) {
	w := newWorld(t)
	pod, _ := w.pod()
	ada, linus, gil := uuid.New(), uuid.New(), uuid.New()
	online := func(member uuid.UUID) *client {
		c := w.connection(pod, member)
		pod.active(c, 0)
		w.clock.advance(joinDelay)
		step(pod)
		return c
	}
	atAda, atLinus := online(ada), online(linus)

	watching := newClient(uuid.New())
	asGuest := func(contacts ...uuid.UUID) {
		pod.attach(watching, []events.Member{{SpaceID: w.space, ID: gil, Guest: true, Contacts: contacts}})
	}
	asGuest(ada)
	pod.watch(context.Background(), watching, w.space, []uuid.UUID{ada, linus})
	if got := handed(t, watching); len(got) != 1 || got[ada] != openapi.Online {
		t.Fatalf("the answer = %v, want only ada", got)
	}
	pod.detach(atLinus)
	w.clock.advance(leaveGrace)
	step(pod)
	nothingHanded(t, watching, "after somebody the guest does not see went offline")

	// The guest no longer shares a conversation with ada.
	asGuest()
	pod.detach(atAda)
	w.clock.advance(leaveGrace)
	step(pod)
	nothingHanded(t, watching, "after somebody the guest stopped seeing went offline")

	// A member who watches everybody becomes a guest who sees nobody.
	member := newClient(uuid.New())
	mo := uuid.New()
	pod.attach(member, []events.Member{{SpaceID: w.space, ID: mo}})
	atAda = online(ada)
	pod.watch(context.Background(), member, w.space, []uuid.UUID{ada})
	if got := handed(t, member); got[ada] != openapi.Online {
		t.Fatalf("the member's answer = %v, want ada online", got)
	}
	pod.attach(member, []events.Member{{SpaceID: w.space, ID: mo, Guest: true}})
	pod.detach(atAda)
	w.clock.advance(leaveGrace)
	step(pod)
	nothingHanded(t, member, "after the member who became a guest stopped seeing ada")
}

// A watch that is still asking the store when whom a guest sees shrinks answers without whoever they stopped
// seeing: the answer is what the connection may hear at the moment it is handed over.
func TestAGuestsPendingWatchLeavesOutWhomTheyStoppedSeeing(t *testing.T) {
	w := newWorld(t)
	pod, _ := w.pod()
	// Ada and Linus are online at another pod: this one knows nothing of them until it asks the store.
	other, _ := w.pod()
	ada, linus, gil := uuid.New(), uuid.New(), uuid.New()
	for _, member := range []uuid.UUID{ada, linus} {
		other.active(w.connection(other, member), 0)
	}
	w.clock.advance(joinDelay)
	step(other)

	watching := newClient(uuid.New())
	asGuest := func(contacts ...uuid.UUID) {
		pod.attach(watching, []events.Member{{SpaceID: w.space, ID: gil, Guest: true, Contacts: contacts}})
	}
	asGuest(ada, linus)
	// While the store is asked, the guest stops sharing a conversation with Linus.
	w.store.beforeNextGet(func() { asGuest(ada) })
	pod.watch(context.Background(), watching, w.space, []uuid.UUID{ada, linus})
	if got := handed(t, watching); len(got) != 1 || got[ada] != openapi.Online {
		t.Fatalf("the answer = %v, want only ada", got)
	}
}

func TestNoMoreThanTheLimitOfMembersIsWatched(t *testing.T) {
	w := newWorld(t)
	pod, _ := w.pod()
	watching := w.connection(pod, uuid.New())
	members := make([]uuid.UUID, MaxWatchedMembers+50)
	for i := range members {
		members[i] = uuid.New()
	}
	pod.watch(context.Background(), watching, w.space, members)
	got := handed(t, watching)
	if len(got) != MaxWatchedMembers {
		t.Fatalf("the answer names %d members, want %d", len(got), MaxWatchedMembers)
	}
	for _, member := range members[:MaxWatchedMembers] {
		if got[member] != openapi.Offline {
			t.Fatalf("member %s = %q, want offline", member, got[member])
		}
	}
}

// What the pod has just read or heard, it does not ask the store for again.
func TestThePodBelievesForAMomentWhatItKnows(t *testing.T) {
	w := newWorld(t)
	pod, _ := w.pod()
	member := uuid.New()
	first, second := w.connection(pod, uuid.New()), w.connection(pod, uuid.New())
	pod.watch(context.Background(), first, w.space, []uuid.UUID{member})
	handed(t, first)
	gets, _ := w.store.counts()

	w.clock.advance(statusFresh - time.Second)
	pod.watch(context.Background(), second, w.space, []uuid.UUID{member})
	handed(t, second)
	if after, _ := w.store.counts(); after != gets {
		t.Fatalf("the store was asked %d times for what the pod knew", after-gets)
	}
	w.clock.advance(2 * time.Second)
	pod.watch(context.Background(), second, w.space, []uuid.UUID{member})
	handed(t, second)
	if after, _ := w.store.counts(); after != gets+1 {
		t.Fatalf("the store was asked %d times for what the pod knew for too long, want once", after-gets)
	}

	// What nobody asked about for a while is forgotten.
	w.clock.advance(2*statusFresh + time.Second)
	step(pod)
	if _, kept := pod.known[memberKey{w.space, member}]; kept {
		t.Error("the pod remembers a member nobody asked about for a while")
	}
}

func TestWithoutTheStoreNobodyHasAStatusAndThePodAsksAgainLater(t *testing.T) {
	w := newWorld(t)
	pod, _ := w.pod()
	member := uuid.New()
	c := w.connection(pod, member)
	pod.active(c, 0)
	w.store.failing(errors.New("nats is down"))
	w.clock.advance(joinDelay)
	step(pod)
	gets, puts := w.store.counts()
	if gets+puts != 1 {
		t.Fatalf("the pod asked the store %d times, want once", gets+puts)
	}

	// While the store is left alone, nothing waits for it: neither the writes nor who asks.
	w.clock.advance(time.Second)
	step(pod)
	watching := w.connection(pod, uuid.New())
	// Whom the store does not answer for has no status: offline would be a claim nobody can make.
	pod.watch(context.Background(), watching, w.space, []uuid.UUID{member})
	if got := handed(t, watching); len(got) != 0 {
		t.Fatalf("without the store the watcher hears %v, want no status at all", got)
	}
	if after, afterPuts := w.store.counts(); after+afterPuts != 1 {
		t.Fatalf("the pod asked the store %d more times while it left it alone", after+afterPuts-1)
	}
	if got := failures(t, pod); got != 1 {
		t.Fatalf("the pod counted %v failures of the store, want one for the pause", got)
	}

	w.store.failing(nil)
	w.clock.advance(storePause)
	step(pod)
	w.want(member, openapi.Online, "once the store is back")
	if got := handed(t, watching); got[member] != openapi.Online {
		t.Fatalf("once the store is back the watcher hears %v, want online", got)
	}
}

// waitForWatches returns once the pod has answered every list of members it was asked to watch.
func waitForWatches(t *testing.T, p *presence) {
	t.Helper()
	done := make(chan struct{})
	go func() {
		p.asking.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the pod did not finish asking the store")
	}
}

// A browser that closes its tab while the pod asks the store on its behalf says nothing about the store:
// the pod goes on writing and answering for everybody else.
func TestAConnectionThatEndsWhileTheStoreIsAskedDoesNotStopThePod(t *testing.T) {
	w := newWorld(t)
	pod, _ := w.pod()
	ada := uuid.New()
	atAda := w.connection(pod, ada)
	pod.active(atAda, 0)
	w.clock.advance(joinDelay)
	step(pod)
	w.want(ada, openapi.Online, "before anybody asks")

	// The connection ends while the store is asked: the store answers like NATS, with the error of the context.
	ctx, closeTab := context.WithCancel(context.Background())
	leaving := w.connection(pod, uuid.New())
	w.store.beforeNextGet(closeTab)
	pod.watch(ctx, leaving, w.space, []uuid.UUID{uuid.New(), uuid.New()})
	waitForWatches(t, pod)
	nothingHanded(t, leaving, "after its tab closed")
	if got := failures(t, pod); got != 0 {
		t.Fatalf("the pod counted %v failures of the store for a tab that closed", got)
	}

	// Everybody else is answered from the store, and the pod writes on.
	gets, _ := w.store.counts()
	other := uuid.New()
	watching := w.connection(pod, uuid.New())
	pod.watch(context.Background(), watching, w.space, []uuid.UUID{ada, other})
	if got := handed(t, watching); got[ada] != openapi.Online || got[other] != openapi.Offline {
		t.Fatalf("the next watcher hears %v, want ada online and the other offline", got)
	}
	if after, _ := w.store.counts(); after == gets {
		t.Fatal("the store was not asked for the next watcher")
	}
	atNew := w.connection(pod, other)
	pod.active(atNew, 0)
	w.clock.advance(joinDelay)
	step(pod)
	w.want(other, openapi.Online, "somebody who connects right after")
}

// Pods that keep changing the entry of the same member do not make one of them leave the store alone.
func TestLosingAgainstOtherPodsDoesNotStopThePod(t *testing.T) {
	w := newWorld(t)
	pod, _ := w.pod()
	contested, calm := uuid.New(), uuid.New()
	atContested := w.connection(pod, contested)
	pod.active(atContested, 0)
	w.store.conflicting(writeAttempts)
	w.clock.advance(joinDelay)
	step(pod)
	w.want(contested, openapi.Offline, "after the others were faster every time")
	if got := failures(t, pod); got != 0 {
		t.Fatalf("the pod counted %v failures of the store for a lost race", got)
	}

	// Another member is written at once, the contested one a moment later.
	atCalm := w.connection(pod, calm)
	pod.active(atCalm, 0)
	w.clock.advance(joinDelay)
	step(pod)
	w.want(calm, openapi.Online, "another member right after the lost race")
	w.clock.advance(conflictPause)
	step(pod)
	w.want(contested, openapi.Online, "the contested member a moment later")
}

// What one connection makes the pod read from the store, the others who watch the same member hear too:
// the change that another pod announces afterwards carries the same revision and counts as known.
func TestWhatThePodReadsForOneWatcherTheOthersHearToo(t *testing.T) {
	w := newWorld(t)
	here, _ := w.pod()
	there, _ := w.pod()
	ada := uuid.New()
	first := w.connection(here, uuid.New())
	here.watch(context.Background(), first, w.space, []uuid.UUID{ada})
	if got := handed(t, first); got[ada] != openapi.Offline {
		t.Fatalf("the first watcher hears %v, want ada offline", got)
	}

	// Ada comes online on the other pod; its word has not reached this pod yet.
	w.buses[1].peers = nil
	atAda := w.connection(there, ada)
	there.active(atAda, 0)
	w.clock.advance(joinDelay)
	step(there)
	w.want(ada, openapi.Online, "in the store")
	nothingHanded(t, first, "before anybody asked again")

	w.clock.advance(statusFresh)
	second := w.connection(here, uuid.New())
	here.watch(context.Background(), second, w.space, []uuid.UUID{ada})
	if got := handed(t, second); got[ada] != openapi.Online {
		t.Fatalf("the second watcher hears %v, want ada online", got)
	}
	if got := handed(t, first); got[ada] != openapi.Online {
		t.Fatalf("the first watcher hears %v, want ada online as well", got)
	}
}

// A browser that connects anew says how long ago it was last used: the ten minutes count from then.
func TestABrowserThatConnectsAnewIsActiveFromWhenItWasLastUsed(t *testing.T) {
	w := newWorld(t)
	pod, _ := w.pod()
	member := uuid.New()
	c := w.connection(pod, member)
	pod.active(c, awayAfter-time.Minute)
	w.clock.advance(joinDelay)
	step(pod)
	w.want(member, openapi.Online, "used nine minutes ago")
	w.clock.advance(time.Minute)
	step(pod)
	w.want(member, openapi.Away, "ten minutes after it was last used")

	// Only the first sign of a connection tells of the past: every later one is from just now, whatever
	// it says. A browser that kept claiming "used nearly ten minutes ago" would otherwise turn its member
	// online and away with every sign.
	pod.active(c, awayAfter-time.Second)
	step(pod)
	w.want(member, openapi.Online, "after a later sign that claims to be old")
	w.clock.advance(awayAfter - time.Second)
	step(pod)
	w.want(member, openapi.Online, "shortly before ten minutes after that sign")
	pod.active(c, awayAfter*3)
	pod.active(c, -time.Hour)
	w.clock.advance(awayAfter - time.Second)
	step(pod)
	w.want(member, openapi.Online, "shortly before ten minutes after signs that say nonsense")
}

// A first sign that says nonsense counts as never used or as just now.
func TestAFirstSignThatSaysNonsenseIsNeverOrJustNow(t *testing.T) {
	w := newWorld(t)
	pod, _ := w.pod()
	never, now := uuid.New(), uuid.New()
	pod.active(w.connection(pod, never), awayAfter*3)
	pod.active(w.connection(pod, now), -time.Hour)
	w.clock.advance(joinDelay)
	step(pod)
	w.want(never, openapi.Away, "last used longer ago than matters")
	w.want(now, openapi.Online, "last used in the future")

	// What a browser sends is read before it can overflow a duration.
	for seconds, want := range map[int64]time.Duration{
		-5: 0, 0: 0, 540: 9 * time.Minute, 600: awayAfter, 9223372037: awayAfter, 1<<63 - 1: awayAfter,
	} {
		if got := idleFor(seconds); got != want {
			t.Errorf("idleFor(%d) = %v, want %v", seconds, got, want)
		}
	}
}

// A change costs the store one write. The pod notes it twice, as due and as a part that says something
// else than it should; written is it once.
func TestAChangeIsWrittenOnce(t *testing.T) {
	w := newWorld(t)
	pod, _ := w.pod()
	member := uuid.New()
	c := w.connection(pod, member)
	w.clock.advance(joinDelay)
	step(pod)
	w.want(member, openapi.Away, "connected, and nobody said that somebody is there")
	_, before := w.store.counts()

	pod.active(c, 0)
	step(pod)
	w.want(member, openapi.Online, "after the browser said that somebody is there")
	if _, puts := w.store.counts(); puts-before != 1 {
		t.Fatalf("the change was written %d times, want once", puts-before)
	}
}

// While the store is left alone, a second failure says nothing new: the pause is counted and logged once.
func TestAPauseOfTheStoreIsCountedOnce(t *testing.T) {
	w := newWorld(t)
	pod, _ := w.pod()
	down := errors.New("nats is down")
	pod.mu.Lock()
	pod.pause(context.Background(), down)
	pod.pause(context.Background(), down)
	pod.mu.Unlock()
	if got := failures(t, pod); got != 1 {
		t.Fatalf("two failures within one pause were counted %v times, want once", got)
	}
	w.clock.advance(storePause)
	pod.mu.Lock()
	pod.pause(context.Background(), down)
	pod.mu.Unlock()
	if got := failures(t, pod); got != 2 {
		t.Fatalf("after the pause a failure was counted %v times in all, want twice", got)
	}
}
