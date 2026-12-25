//go:build integration

package api_test

import (
	"context"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
)

// watched is a bot in the main channel of a space with subscriptions to its messages, all to one receiver.
type watched struct {
	space         openapi.Space
	channel       uuid.UUID
	bot           uuid.UUID
	subscriptions []uuid.UUID
	receiver      *eventReceiver
}

func (a *app) watched(t *testing.T, who *person, slug string, subscriptions int) watched {
	t.Helper()
	space := a.space(t, who, slug)
	general, bot := a.mainChannel(t, who, space), a.bot(t, who, space, "Watcher")
	a.addTo(t, who, space, general.Id, bot.Id)
	w := watched{space: space, channel: general.Id, bot: bot.Id, receiver: a.eventReceiver(t)}
	for range subscriptions {
		created := a.subscribe(t, who, space, bot.Id, object{"url": w.receiver.url, "eventTypes": []string{"message.created"}})
		w.subscriptions = append(w.subscriptions, created.Subscription.Id)
	}
	return w
}

// messages sends so many messages to the channel of a watched space: one call each per subscription.
func (a *app) messages(t *testing.T, who *person, w watched, n int) {
	t.Helper()
	for i := range n {
		a.say(t, who, w.space, w.channel, fmt.Sprintf("message %d", i))
	}
}

// callJobs counts the jobs of the calls of a space in a state of the queue.
func (a *app) callJobs(t *testing.T, w watched, state string) int {
	t.Helper()
	return a.count(t, "select count(*) from river.river_job where kind = 'event_delivery' and state = $1::text::river.river_job_state and args->>'spaceId' = $2",
		state, w.space.Id.String())
}

// callsDue makes the calls of a space that wait come now.
func (a *app) callsDue(t *testing.T, w watched) {
	t.Helper()
	a.sql(t, `update river.river_job set state = 'available', scheduled_at = now()
		where kind = 'event_delivery' and state in ('available', 'retryable', 'scheduled') and args->>'spaceId' = $1`, w.space.Id.String())
}

// A space whose addresses never answer, with far more calls waiting than a pod has slots, does not hold up the calls of
// another: they arrive within seconds, as its own take a quarter of the slots.
func TestASpaceWithSlowAddressesHoldsUpNoOther(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	slow, fast := a.watched(t, ada, "slow", 5), a.watched(t, ada, "fast", 1)
	slow.receiver.neverAnswers()
	// 200 calls: ten rounds of all slots of a pod, five seconds each.
	a.messages(t, ada, slow, 40)
	a.startWorker(t)
	eventually(t, "the slow space to take its slots", func() bool {
		underWay, _ := slow.receiver.held()
		return underWay == 5
	})

	sent := time.Now()
	a.messages(t, ada, fast, 1)
	fast.receiver.awaitOne(t, openapi.CallMessageCreated)
	if took := time.Since(sent); took > 4*time.Second {
		t.Errorf("the call of the fast space arrived after %s", took)
	}
	if _, most := slow.receiver.held(); most != 5 {
		t.Errorf("%d calls of the slow space ran at once, want 5", most)
	}
}

// The calls of a space take their share of the slots of each pod, and its budget is one for all pods. What goes beyond
// it waits for the next minute, without using up an attempt, and holds up no other space.
func TestTheLimitsOfASpaceHoldAcrossPods(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme, globex := a.watched(t, ada, "acme", 5), a.watched(t, ada, "globex", 1)
	acme.receiver.neverAnswers()
	a.messages(t, ada, acme, 8)
	a.startWorker(t)
	a.startWorker(t)
	eventually(t, "the calls to take their share of both pods", func() bool {
		underWay, _ := acme.receiver.held()
		return underWay == 10
	})
	// Time for every other call to come back and find the slots taken.
	time.Sleep(time.Second)
	if _, most := acme.receiver.held(); most != 10 {
		t.Errorf("%d calls ran at once on two pods, want 5 each", most)
	}
	acme.receiver.answerAll()
	eventually(t, "the calls that waited", func() bool { return len(acme.receiver.of(openapi.CallMessageCreated)) == 40 })
	eventually(t, "the calls noted", func() bool { return a.callJobs(t, acme, "completed") == 40 })
	if n := a.count(t, "select used from event_delivery_budgets where space_id = $1", acme.space.Id); n != 40 {
		t.Errorf("the minute counts %d calls, want the 40 that went out", n)
	}

	// Four calls are left in the minute, and ten come.
	a.sql(t, "update event_delivery_budgets set window_start = now(), used = $2 where space_id = $1", acme.space.Id, spaces.MaxEventDeliveriesPerMinute-4)
	a.messages(t, ada, acme, 2)
	a.messages(t, ada, globex, 1)
	globex.receiver.awaitOne(t, openapi.CallMessageCreated)
	eventually(t, "the calls beyond the budget waiting", func() bool {
		return a.callJobs(t, acme, "scheduled") == 6 && a.callJobs(t, acme, "completed") == 44
	})
	if n := len(acme.receiver.of(openapi.CallMessageCreated)); n != 44 {
		t.Errorf("%d calls arrived, want the 40 of before and the 4 left in the minute", n)
	}
	if n := a.count(t, "select used from event_delivery_budgets where space_id = $1", acme.space.Id); n != spaces.MaxEventDeliveriesPerMinute {
		t.Errorf("the minute counts %d calls, want %d", n, spaces.MaxEventDeliveriesPerMinute)
	}
	if n := a.count(t, `select count(*) from river.river_job where kind = 'event_delivery' and state = 'scheduled' and attempt = 0
		and scheduled_at between now() + interval '30 seconds' and now() + interval '62 seconds'`); n != 6 {
		t.Errorf("%d calls wait for the next minute with all their attempts, want 6", n)
	}

	// The next minute.
	a.sql(t, "update event_delivery_budgets set window_start = now() - interval '1 minute' where space_id = $1", acme.space.Id)
	a.callsDue(t, acme)
	eventually(t, "the calls of the next minute", func() bool { return a.callJobs(t, acme, "completed") == 50 })
	if n := a.count(t, "select used from event_delivery_budgets where space_id = $1", acme.space.Id); n != 6 {
		t.Errorf("the new minute counts %d calls, want 6", n)
	}
}

// An address that times out five times in a row is left alone for a while: its calls wait without a slot, and after
// that one of them tries it again, alone. Another timeout makes the next wait longer, an answer ends it.
func TestAnAddressThatKeepsTimingOutLosesItsPlace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.watched(t, ada, "acme", 1)
	subscription := acme.subscriptions[0]
	acme.receiver.neverAnswers()
	a.messages(t, ada, acme, 5)
	a.startWorker(t)
	arrived := func() int { return len(acme.receiver.of(openapi.CallMessageCreated)) }
	// held waits until the calls wait after so many timeouts in a row, for about as long as given.
	held := func(timeouts int, pause time.Duration) {
		t.Helper()
		eventually(t, fmt.Sprintf("the hold after %d timeouts", timeouts), func() bool {
			return a.count(t, `select count(*) from event_subscriptions where id = $1 and timeouts = $2
				and held_until between now() + $3 * interval '1 second' - interval '5 seconds' and now() + $3 * interval '1 second'`,
				subscription, timeouts, int(pause.Seconds())) == 1
		})
	}
	held(5, 30*time.Second)
	a.messages(t, ada, acme, 2)
	eventually(t, "the next calls waiting", func() bool { return a.callJobs(t, acme, "scheduled") >= 2 })
	if n := arrived(); n != 5 {
		t.Errorf("%d calls arrived, want the 5 that timed out", n)
	}
	if got := a.subscription(t, ada, acme.space, acme.bot, subscription); got.State != openapi.EventSubscriptionStateActive || got.FailingSince == nil {
		t.Errorf("while its calls wait: %+v", got)
	}

	// over ends the hold and makes every call come at once.
	over := func() {
		t.Helper()
		eventually(t, "every call waiting", func() bool { return a.callJobs(t, acme, "scheduled")+a.callJobs(t, acme, "retryable") == 7 })
		a.sql(t, "update event_subscriptions set held_until = now() where id = $1", subscription)
		a.callsDue(t, acme)
	}
	over()
	eventually(t, "one call trying the address", func() bool { return a.callJobs(t, acme, "running") == 1 && a.callJobs(t, acme, "scheduled") == 6 })
	held(6, time.Minute)
	if n := arrived(); n != 6 {
		t.Errorf("%d calls arrived, want one more than the 5 that timed out", n)
	}

	acme.receiver.answerAll()
	over()
	eventually(t, "the call that tried the address delivered", func() bool {
		return a.count(t, "select count(*) from event_subscriptions where id = $1 and timeouts = 0 and held_until is null and failing_since is null", subscription) == 1
	})
	eventually(t, "the others to have waited for it", func() bool { return a.callJobs(t, acme, "running") == 0 })
	a.callsDue(t, acme)
	eventually(t, "every call delivered", func() bool { return a.callJobs(t, acme, "completed") == 7 })
}

// A call that comes to try an address while an answer ends the hold is not kept waiting as if another call tried it: it
// comes back at once.
func TestACallWhoseHoldEndsMeanwhileComesBackAtOnce(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.watched(t, ada, "acme", 1)
	subscription := acme.subscriptions[0]
	a.messages(t, ada, acme, 1)
	a.sql(t, "update event_subscriptions set timeouts = 5, held_until = now() where id = $1", subscription)

	// Whoever notes the answer has the subscription locked; the call that is to try the address waits behind it.
	noting := a.database.Owner(t)
	answered, err := noting.Begin(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := answered.Exec(context.Background(), "update event_subscriptions set timeouts = 0, held_until = null where id = $1", subscription); err != nil {
		t.Fatal(err)
	}
	a.startWorker(t)
	eventually(t, "the call waiting for the subscription", func() bool {
		return a.count(t, "select count(*) from pg_stat_activity where $1 = any(pg_blocking_pids(pid))", noting.PgConn().PID()) > 0
	})
	if err := answered.Commit(context.Background()); err != nil {
		t.Fatal(err)
	}
	ended := time.Now()
	eventually(t, "the call delivered", func() bool { return a.callJobs(t, acme, "completed") == 1 })
	// Behind a call that tries the address, it would have waited ten seconds.
	if took := time.Since(ended); took > 6*time.Second {
		t.Errorf("the call came %s after the hold had ended, want at once", took)
	}
}

// A call whose day is over is given up also while its address is left alone after timeouts, and counts toward
// disabling: the address has failed until its last try, whichever call that was. Enabling the subscription again, a new
// address and a new secret start without the timeouts of before.
func TestAnAddressThatOnlyTimesOutIsDisabledAfterADay(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.watched(t, ada, "acme", 1)
	subscription := acme.subscriptions[0]
	acme.receiver.answer(http.StatusServiceUnavailable)
	a.messages(t, ada, acme, 1)
	a.startWorker(t)
	eventually(t, "the call waiting for its retry", func() bool { return a.callJobs(t, acme, "retryable") == 1 })
	timeOut := func() {
		t.Helper()
		a.sql(t, "update event_subscriptions set timeouts = 9, held_until = now() + interval '5 minutes' where id = $1", subscription)
	}
	startsAfresh := func(what string) {
		t.Helper()
		if n := a.count(t, "select count(*) from event_subscriptions where id = $1 and timeouts = 0 and held_until is null", subscription); n != 1 {
			t.Errorf("%s keeps the timeouts of before", what)
		}
	}

	// Its own last attempt is hours ago: others tried the address since.
	timeOut()
	a.sql(t, "update event_subscriptions set failing_since = now() - interval '25 hours' where id = $1", subscription)
	a.sql(t, "update event_deliveries set attempted_at = now() - interval '3 hours' where subscription_id = $1", subscription)
	a.sql(t, "update river.river_job set created_at = now() - interval '25 hours' where kind = 'event_delivery'")
	a.callsDue(t, acme)
	eventually(t, "the subscription disabled", func() bool {
		return a.subscription(t, ada, acme.space, acme.bot, subscription).State == openapi.EventSubscriptionStateDisabled
	})
	acme.receiver.answer(http.StatusOK)
	into[openapi.EventSubscription](t, a.call(t, ada, http.MethodPut, subscriptionPath(acme.space, acme.bot, subscription, "/activation"), nil), http.StatusOK)
	startsAfresh("enabling")

	timeOut()
	into[openapi.CreatedEventSubscription](t, a.call(t, ada, http.MethodPost, subscriptionPath(acme.space, acme.bot, subscription, "/secrets"), nil), http.StatusOK)
	startsAfresh("a new secret")

	timeOut()
	current := a.subscription(t, ada, acme.space, acme.bot, subscription)
	moved := a.call(t, ada, http.MethodPatch, subscriptionPath(acme.space, acme.bot, subscription), object{"url": a.eventReceiver(t).url}, map[string]string{"If-Match": current.Etag})
	into[openapi.EventSubscription](t, moved, http.StatusOK)
	startsAfresh("a new address")
}

// The more calls of a space wait, the later its next ones come: those of a space with few waiting pass them.
func TestCallsOfASpaceThatHasFallenBehindComeLater(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.watched(t, ada, "acme", 2)
	priorities := func(waiting, first, second int) {
		t.Helper()
		a.sql(t, "delete from event_deliveries")
		a.sql(t, "delete from river.river_job where kind = 'event_delivery'")
		// Half of them for each subscription, as neither may have more than a thousand waiting.
		for _, subscription := range acme.subscriptions {
			a.sql(t, `insert into event_deliveries (space_id, id, subscription_id, event_type)
				select $1, gen_random_uuid(), $2, 'message.created' from generate_series(1, $3::integer / 2)`, acme.space.Id, subscription, waiting+1)
		}
		a.sql(t, "delete from event_deliveries where id in (select id from event_deliveries limit $1)", (waiting+1)/2*2-waiting)
		a.messages(t, ada, acme, 1)
		if n := a.count(t, "select count(*) from river.river_job where kind = 'event_delivery'"); n != 2 {
			t.Fatalf("%d calls of a message, want 2", n)
		}
		lowest := a.count(t, "select min(priority) from river.river_job where kind = 'event_delivery'")
		highest := a.count(t, "select max(priority) from river.river_job where kind = 'event_delivery'")
		if lowest != first || highest != second {
			t.Errorf("behind %d calls, the priorities are %d and %d, want %d and %d", waiting, lowest, highest, first, second)
		}
	}
	priorities(0, 1, 1)
	priorities(99, 1, 2)
	priorities(999, 2, 3)
	priorities(1500, 3, 3)
}
