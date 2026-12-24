package spaces

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// Which call of an event subscription is made when, so that one space holds up only its own (docs/specification.md
// 3.26, 5.9). A space makes MaxEventDeliveriesPerMinute calls a minute, and of the slots of a pod its calls take only
// a share at once (callGate). An address that keeps timing out is left alone for a while (holdPause). Whatever has to
// wait goes back into the queue and occupies no slot there; only while calls of a space keep ending do a few stay for
// their turn, half a second at most. What a space with many waiting calls queues comes after the calls of spaces with
// few (callPriority).

const (
	// MaxEventDeliveriesPerMinute is how many calls a Space makes in a minute; what goes beyond waits for its next
	// minute. A pod manages about 11,000 where the addresses answer at once (docs/specification.md 5.9).
	MaxEventDeliveriesPerMinute = 600

	// eventTurn is the distance between two calls of a line (waitingLine) that come back from waiting, on one pod: twice
	// as many as the budget lets go, so that the turns are not what holds a space back, and few enough for a pod, which
	// takes up to 200 jobs of a queue a second. A space with many holds has as many lines; their priority keeps them
	// behind the calls of others (callPriority).
	eventTurn = 50 * time.Millisecond
	// eventSlotWait is how long a call stays for a slot of its space's share, as long as calls of the space end within
	// that time: the queue is asked for due jobs once a second, and with nobody staying only as many calls as the share
	// holds would go out each time. eventLimitPause is how long one that got none is away at least.
	eventSlotWait   = 500 * time.Millisecond
	eventLimitPause = 500 * time.Millisecond

	// eventTimeoutsHeld is how many calls of a subscription in a row time out before the next ones wait: for
	// eventHoldFirst, and twice as long after each further timeout, up to eventHoldLongest.
	eventTimeoutsHeld = 5
	eventHoldFirst    = 30 * time.Second
	eventHoldLongest  = 10 * time.Minute
	// eventTryTimeout is how long the one call that tries such an address again keeps the others waiting: as long as
	// it takes at most, and as long again for what comes before and after.
	eventTryTimeout = 2 * EventDeliveryTimeout

	// eventFewWaiting and eventManyWaiting divide the calls of a space by how many of it wait already (callPriority).
	eventFewWaiting  = 100
	eventManyWaiting = 1000
)

// Reasons for which a call waits, as the metric counts them: the calls of its space took their share of the slots of
// the pod, its space made as many as a minute allows, or its address keeps timing out.
const (
	waitsForSlot   = "limit"
	waitsForBudget = "budget"
	waitsForHold   = "timeouts"
)

// NewEventDeliveryWaitMetric is the counter of how often calls of event subscriptions were put off, by reason, for the
// role that makes them.
func NewEventDeliveryWaitMetric() *prometheus.CounterVec {
	counter := prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "nacho_event_deliveries_deferred_total",
		Help: "How often a call of an event subscription was put off instead of made, by reason: limit (calls of its space at once), budget (calls of its space a minute) or timeouts (its address keeps timing out).",
	}, []string{"reason"})
	for _, reason := range []string{waitsForSlot, waitsForBudget, waitsForHold} {
		counter.WithLabelValues(reason)
	}
	return counter
}

// errCallWaits puts a call off until the given time at the earliest, behind the calls of its line. It counts no
// attempt.
type errCallWaits struct {
	line  waitingLine
	until time.Time
}

func (e *errCallWaits) Error() string {
	return "call of event subscription waits: " + e.line.reason
}

// callPriority is the priority of the job of a call whose space has so many calls waiting before it: 1, which River
// takes first, for the first few, and less the more there are. So a call of a space with few waiting passes those of a
// space that has fallen behind, however many these are.
func callPriority(waiting int) int {
	switch {
	case waiting < eventFewWaiting:
		return 1
	case waiting < eventManyWaiting:
		return 2
	}
	return 3
}

// holdPause is how long the calls of a subscription wait after so many timeouts in a row; nothing while they are few.
func holdPause(timeouts int32) time.Duration {
	if timeouts < eventTimeoutsHeld {
		return 0
	}
	pause := eventHoldFirst
	for range timeouts - eventTimeoutsHeld {
		pause *= 2
		if pause >= eventHoldLongest {
			return eventHoldLongest
		}
	}
	return pause
}

// waitingLine is what the calls form that wait for the same: those of a space for its slots or its budget, and those of
// a subscription for the end of its hold. Every hold has a line of its own, by when it ends: one that follows a new
// address is not to wait for the end of the one that was forgotten with the old.
type waitingLine struct {
	of     uuid.UUID
	reason string
	ends   int64
}

// waitsForEndOfHold puts a call off until the hold of its subscription ends.
func waitsForEndOfHold(args EventDeliveryArgs, until time.Time) *errCallWaits {
	return &errCallWaits{line: waitingLine{of: args.SubscriptionID, reason: waitsForHold, ends: until.UnixMicro()}, until: until}
}

// spaceCalls are the calls of one space on a pod: how many run, how many stay for a slot, and when the last one ended,
// or the first began. freed is closed when the next one ends.
type spaceCalls struct {
	running int
	staying int
	moved   time.Time
	freed   chan struct{}
}

// callGate knows, in the memory of a pod, which calls of each space run there and when the next one that has to wait
// comes back. Every pod has its own: a space gets its share of the slots of each, and a pod that dies leaves nothing
// behind that others would count.
type callGate struct {
	limit int
	now   func() time.Time

	mu     sync.Mutex
	spaces map[uuid.UUID]*spaceCalls
	// lines says when the last call of a line comes back; lines whose time is over mean nothing and go once a minute
	// (swept).
	lines map[waitingLine]time.Time
	swept time.Time
}

func newCallGate(limit int, now func() time.Time) *callGate {
	return &callGate{limit: limit, now: now, spaces: map[uuid.UUID]*spaceCalls{}, lines: map[waitingLine]time.Time{}}
}

// enter takes a slot for a call of the space and reports whether it got one; whoever did calls leave. Where the calls of
// the space have taken their share, it stays for the next one that ends, as long as they move on (eventSlotWait) and no
// more calls stay than may run. A space whose addresses do not answer so gets no more than its share: once none of its
// calls has ended for that long, nobody stays.
func (g *callGate) enter(ctx context.Context, space uuid.UUID) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	calls := g.spaces[space]
	if calls == nil {
		calls = &spaceCalls{moved: g.now(), freed: make(chan struct{})}
		g.spaces[space] = calls
	}
	if calls.running >= g.limit && calls.staying < g.limit {
		calls.staying++
		g.stay(ctx, calls)
		calls.staying--
	}
	if calls.running >= g.limit {
		return false
	}
	calls.running++
	return true
}

// stay waits until a slot is free or it is no use to wait any longer. The caller holds the lock, which it lets go of
// while it waits.
func (g *callGate) stay(ctx context.Context, calls *spaceCalls) {
	since := g.now()
	for calls.running >= g.limit && ctx.Err() == nil {
		last := since
		if calls.moved.Before(last) {
			last = calls.moved
		}
		left := last.Add(eventSlotWait).Sub(g.now())
		if left <= 0 {
			return
		}
		freed := calls.freed
		g.mu.Unlock()
		select {
		case <-freed:
		case <-time.After(left):
		case <-ctx.Done():
		}
		g.mu.Lock()
	}
}

func (g *callGate) leave(space uuid.UUID) {
	g.mu.Lock()
	defer g.mu.Unlock()
	calls := g.spaces[space]
	calls.running--
	calls.moved = g.now()
	close(calls.freed)
	calls.freed = make(chan struct{})
	if calls.running == 0 && calls.staying == 0 {
		delete(g.spaces, space)
	}
}

// turn says how long a call waits: until the time given, or for its turn behind the last call of its line, whichever
// is later. All of them back at once would only find the budget spent, or the slots taken, again.
func (g *callGate) turn(waits *errCallWaits) time.Duration {
	now := g.now()
	g.mu.Lock()
	defer g.mu.Unlock()
	if now.Sub(g.swept) >= time.Minute {
		maps.DeleteFunc(g.lines, func(_ waitingLine, last time.Time) bool { return last.Before(now) })
		g.swept = now
	}
	back := waits.until
	if last, waiting := g.lines[waits.line]; waiting && last.Add(eventTurn).After(back) {
		back = last.Add(eventTurn)
	}
	if back.Before(now) {
		back = now
	}
	g.lines[waits.line] = back
	return back.Sub(now)
}

// admit lets a call go that nothing else keeps from it, or says with errCallWaits why it waits; the transaction is
// rolled back then and takes back what this wrote. heldUntil is the hold of its subscription when the call was read,
// over by now: the first call after it tries the address, alone. The subscription comes before the budget, whose row
// every call of the space writes: nothing is locked after that.
func (s *Service) admit(ctx context.Context, scope *tenant.Scope, args EventDeliveryArgs, heldUntil *time.Time) error {
	now := s.now()
	if heldUntil != nil {
		tries, err := scope.Queries.TryHeldEventSubscription(ctx, dbgen.TryHeldEventSubscriptionParams{
			SpaceID: args.SpaceID, ID: args.SubscriptionID, Now: now, TryingUntil: now.Add(eventTryTimeout),
		})
		if err != nil {
			return fmt.Errorf("try held subscription: %w", err)
		}
		if tries == 0 {
			// Another call tries the address, and this one waits for it. Or the hold ended meanwhile, by an answer or a
			// change of the subscription: then this one comes back at once and reads the subscription anew.
			until, err := scope.Queries.GetEventSubscriptionHold(ctx, dbgen.GetEventSubscriptionHoldParams{SpaceID: args.SpaceID, ID: args.SubscriptionID})
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return fmt.Errorf("read hold of subscription: %w", err)
			}
			if until == nil {
				until = &now
			}
			return waitsForEndOfHold(args, *until)
		}
	}
	budget, err := scope.Queries.SpendEventDeliveryBudget(ctx, dbgen.SpendEventDeliveryBudgetParams{
		SpaceID: args.SpaceID, Now: now, MinuteAgo: now.Add(-time.Minute),
	})
	if err != nil {
		return fmt.Errorf("count call: %w", err)
	}
	if budget.Used > MaxEventDeliveriesPerMinute {
		return &errCallWaits{line: waitingLine{of: args.SpaceID, reason: waitsForBudget}, until: budget.WindowStart.Add(time.Minute)}
	}
	return nil
}

// noteTimeouts counts the timeouts of a subscription in a row, whose lock the caller holds: one more where a call timed
// out, none where it failed otherwise, as its address answers then. From eventTimeoutsHeld on, its calls wait. A call
// that began before the hold says nothing new, however it times out: only the one that tried the address after it makes
// the next hold longer.
func (s *Service) noteTimeouts(ctx context.Context, scope *tenant.Scope, subscriptionID uuid.UUID, current dbgen.LockEventSubscriptionOfCallRow, timedOut, tried bool) error {
	next := dbgen.SetEventSubscriptionTimeoutsParams{SpaceID: scope.Space.ID, ID: subscriptionID}
	switch {
	case !timedOut && current.Timeouts == 0, timedOut && current.HeldUntil != nil && !tried:
		return nil
	case timedOut:
		next.Timeouts = current.Timeouts + 1
		if pause := holdPause(next.Timeouts); pause > 0 {
			until := s.now().Add(pause)
			next.HeldUntil = &until
		}
	}
	if err := scope.Queries.SetEventSubscriptionTimeouts(ctx, next); err != nil {
		return fmt.Errorf("note timeouts of subscription: %w", err)
	}
	return nil
}
