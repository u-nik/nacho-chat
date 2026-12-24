package spaces

import (
	"context"
	"errors"
	"testing"
	"testing/synctest"
	"time"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
)

// The first calls of a space come first, and those of one that has fallen behind later, in three steps.
func TestTheFurtherASpaceIsBehindTheLaterItsCallsCome(t *testing.T) {
	for waiting, want := range map[int]int{0: 1, 99: 1, 100: 2, 999: 2, 1000: 3, 250_000: 3} {
		if got := callPriority(waiting); got != want {
			t.Errorf("behind %d calls: priority %d, want %d", waiting, got, want)
		}
	}
}

// Five timeouts in a row make the calls of a subscription wait, each further one twice as long, ten minutes at most:
// less than what a failure may be old to count toward disabling, so that there is always a recent one.
func TestTheHoldGrowsWithTheTimeouts(t *testing.T) {
	for timeouts, want := range map[int32]time.Duration{
		0: 0, 4: 0, 5: 30 * time.Second, 6: time.Minute, 7: 2 * time.Minute, 9: 8 * time.Minute, 10: 10 * time.Minute, 500: 10 * time.Minute,
	} {
		if got := holdPause(timeouts); got != want {
			t.Errorf("after %d timeouts: %s, want %s", timeouts, got, want)
		}
	}
	if eventHoldLongest >= expiredFailureRecent {
		t.Errorf("a hold of %s outlives what counts as recent, %s", eventHoldLongest, expiredFailureRecent)
	}
}

// A space gets its share of the slots and no more; another one has its own.
func TestASpaceTakesItsShareOfTheSlots(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		gate, slow, other := newCallGate(5, time.Now), uuid.New(), uuid.New()
		for n := range 5 {
			if !gate.enter(t.Context(), slow) {
				t.Fatalf("call %d of 5 got no slot", n+1)
			}
		}
		// Nothing of the space ends: the next one stays half a second, and once nothing has ended for that long, none.
		began := time.Now()
		if gate.enter(t.Context(), slow) || time.Since(began) != eventSlotWait {
			t.Errorf("a sixth call got a slot, or was sent away after %s instead of %s", time.Since(began), eventSlotWait)
		}
		began = time.Now()
		if gate.enter(t.Context(), slow) || time.Since(began) != 0 {
			t.Errorf("a call of a space that does not move on stayed for %s", time.Since(began))
		}
		if !gate.enter(t.Context(), other) || time.Since(began) != 0 {
			t.Error("the call of another space got no slot at once")
		}
		gate.leave(slow)
		if !gate.enter(t.Context(), slow) {
			t.Error("a slot that was given back is not free")
		}
		// Nothing is kept of a space without calls.
		for range 5 {
			gate.leave(slow)
		}
		gate.leave(other)
		if len(gate.spaces) != 0 {
			t.Errorf("%d spaces kept without a call", len(gate.spaces))
		}
	})
}

// Where the calls of a space end quickly, those beyond its share stay and follow them, but never more than may run.
func TestCallsStayForASlotWhileTheirSpaceMovesOn(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		gate, space := newCallGate(5, time.Now), uuid.New()
		entered := make(chan bool, 20)
		now := func() spaceCalls {
			gate.mu.Lock()
			defer gate.mu.Unlock()
			return *gate.spaces[space]
		}
		for range 20 {
			go func() {
				ok := gate.enter(t.Context(), space)
				entered <- ok
				if ok {
					time.Sleep(100 * time.Millisecond)
					gate.leave(space)
				}
			}()
		}
		synctest.Wait()
		if got := now(); got.running != 5 || got.staying != 5 || len(entered) != 15 {
			t.Errorf("%d run, %d stay, %d of 20 decided; want 5, 5 and 15", got.running, got.staying, len(entered))
		}
		time.Sleep(100 * time.Millisecond)
		synctest.Wait()
		if got := now(); got.running != 5 || got.staying != 0 {
			t.Errorf("after the first round %d run and %d stay, want 5 and none", got.running, got.staying)
		}
		time.Sleep(time.Second)
		synctest.Wait()
		in := 0
		for range 20 {
			if <-entered {
				in++
			}
		}
		if in != 10 || len(gate.spaces) != 0 {
			t.Errorf("%d of 20 calls got a slot, want 10; %d spaces kept", in, len(gate.spaces))
		}
	})
}

// A pod that stops ends the stay.
func TestAStayEndsWithItsJob(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		gate, space := newCallGate(1, time.Now), uuid.New()
		gate.enter(t.Context(), space)
		ctx, cancel := context.WithTimeout(t.Context(), 10*time.Millisecond)
		defer cancel()
		began := time.Now()
		if gate.enter(ctx, space) || time.Since(began) != 10*time.Millisecond {
			t.Errorf("the call stayed for %s after its job was cancelled", time.Since(began))
		}
	})
}

// Calls of a line come back one after the other, however far apart they were put off, and those of another line without
// regard to them; nobody waits behind calls whose turn has passed.
func TestCallsThatWaitComeBackInTurn(t *testing.T) {
	now := time.Now()
	gate, space := newCallGate(5, func() time.Time { return now }), uuid.New()
	held := func() EventDeliveryArgs { return EventDeliveryArgs{SpaceID: space, SubscriptionID: uuid.New()} }
	minute := now.Add(20 * time.Second)
	budget := &errCallWaits{line: waitingLine{of: space, reason: waitsForBudget}, until: minute}
	// Put off all at once, then one every 100 milliseconds: none comes back at the same time as another.
	for n := range 150 {
		if got, want := now.Add(gate.turn(budget)), minute.Add(time.Duration(n)*eventTurn); !got.Equal(want) {
			t.Fatalf("call %d comes back at %s, want %s", n, got, want)
		}
		if n >= 50 {
			now = now.Add(100 * time.Millisecond)
		}
	}
	// A hold of ten minutes is one of its subscription alone, whose calls come one after the other as well.
	long, first := now.Add(10*time.Minute), held()
	for n := range 3 {
		if got, want := gate.turn(waitsForEndOfHold(first, long)), 10*time.Minute+time.Duration(n)*eventTurn; got != want {
			t.Errorf("call %d that waits for the end of a hold waits %s, want %s", n, got, want)
		}
	}
	if got := gate.turn(waitsForEndOfHold(held(), long)); got != 10*time.Minute {
		t.Errorf("a call of another subscription of the space waits %s, want ten minutes", got)
	}
	// A new address forgot the hold; the next one is short again and does not wait for the end of the first.
	if got := gate.turn(waitsForEndOfHold(first, now.Add(eventHoldFirst))); got != eventHoldFirst {
		t.Errorf("a call that waits for the hold after a forgotten one waits %s, want %s", got, eventHoldFirst)
	}
	if got := gate.turn(&errCallWaits{line: waitingLine{of: uuid.New(), reason: waitsForBudget}, until: minute}); got != minute.Sub(now) {
		t.Errorf("a call of another space waits %s, want %s", got, minute.Sub(now))
	}
	now = now.Add(5 * time.Minute)
	if got := gate.turn(budget); got != 0 {
		t.Errorf("a call that may go already, with nobody before it, waits %s", got)
	}
	if len(gate.lines) != 3 {
		t.Errorf("%d lines kept, want the one in use and the two holds that last", len(gate.lines))
	}
}

// A call put off goes back into the queue and is counted by its reason alone; every reason is there from the start.
func TestACallPutOffIsCountedByReason(t *testing.T) {
	registry, waits := prometheus.NewRegistry(), NewEventDeliveryWaitMetric()
	registry.MustRegister(waits)
	// No slot at all: every call finds the share of its space taken.
	worker := NewEventDeliveryWorker(&Service{now: time.Now}, 0, NewEventDeliveryMetric(), waits)
	err := worker.Work(t.Context(), &river.Job[EventDeliveryArgs]{JobRow: &rivertype.JobRow{}, Args: EventDeliveryArgs{SpaceID: uuid.New()}})
	var snoozed *river.JobSnoozeError
	if !errors.As(err, &snoozed) || snoozed.Duration <= 0 || snoozed.Duration > eventLimitPause {
		t.Errorf("a call without a slot: %v, want to come back within %s", err, eventLimitPause)
	}
	families, err := registry.Gather()
	if err != nil || len(families) != 1 || families[0].GetName() != "nacho_event_deliveries_deferred_total" {
		t.Fatalf("metrics = %v (%v)", families, err)
	}
	got := map[string]float64{}
	for _, metric := range families[0].GetMetric() {
		if labels := metric.GetLabel(); len(labels) != 1 || labels[0].GetName() != "reason" {
			t.Fatalf("labels = %v, want only the reason", labels)
		}
		got[metric.GetLabel()[0].GetValue()] = metric.GetCounter().GetValue()
	}
	if len(got) != 3 || got["limit"] != 1 || got["budget"] != 0 || got["timeouts"] != 0 {
		t.Errorf("put off = %v, want limit 1, budget 0, timeouts 0", got)
	}
}
