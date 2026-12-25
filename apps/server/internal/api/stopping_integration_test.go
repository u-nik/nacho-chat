//go:build integration

package api_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail"
	"github.com/u-nik/nacho-chat/apps/server/internal/outbound"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
	"github.com/u-nik/nacho-chat/apps/server/internal/workflows"
)

// What a job does when its pod stops in the middle of it (docs/specification.md 5.9). The tests run the jobs by hand,
// each at its last attempt: the stop must not cost it, and nobody may hear of a failure.

// lastAttemptOf reads the newest job of a kind that waits in the queue, as the last attempt at it.
func lastAttemptOf[T river.JobArgs](t *testing.T, a *app) *river.Job[T] {
	t.Helper()
	var (
		args    T
		encoded []byte
	)
	row := &rivertype.JobRow{Kind: args.Kind()}
	err := a.Owner(t).QueryRow(t.Context(), `
		select id, args, max_attempts, max_attempts, created_at from river.river_job
		where kind = $1 and state in ('available', 'scheduled') order by id desc limit 1`, row.Kind).
		Scan(&row.ID, &encoded, &row.Attempt, &row.MaxAttempts, &row.CreatedAt)
	if err != nil {
		t.Fatalf("no %s waits: %v", row.Kind, err)
	}
	if err := json.Unmarshal(encoded, &args); err != nil {
		t.Fatal(err)
	}
	return &river.Job[T]{JobRow: row, Args: args}
}

// stoppingCalls makes calls while the pod stops: before the call goes out, or after its answer has come.
type stoppingCalls struct {
	spaces.EventCaller
	before, after func()
}

func (c stoppingCalls) Post(ctx context.Context, request outbound.PostRequest) (outbound.Answer, error) {
	if c.before != nil {
		c.before()
	}
	answer, err := c.EventCaller.Post(ctx, request)
	if c.after != nil {
		c.after()
	}
	return answer, err
}

// stoppingMail is a mail server that takes a message while the pod stops.
type stoppingMail struct {
	mail.Sender
	stop func()
}

func (m stoppingMail) Send(ctx context.Context, message mail.Message) error {
	defer m.stop()
	return m.Sender.Send(ctx, message)
}

// servicesCalling are the services of worker, calling through caller.
func (a *app) servicesCalling(t *testing.T, caller spaces.EventCaller) (*spaces.Service, *workflows.Service) {
	t.Helper()
	jobs, err := worker.NewInserter(a.database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	tenants := tenant.New(a.database.Pool, events.NewPublisher(a.bus, prometheus.NewRegistry()))
	inSpaces := spaces.NewService(tenants, jobs, a.box, a.public, a.chat(t), a.installation)
	inSpaces.EventSubscriptions(caller, true)
	runs := workflows.NewService(tenants, jobs, a.chat(t), a.public)
	runs.WebRequests(caller, a.box, true)
	return inSpaces, runs
}

func TestACallOfASubscriptionStandsTheStopOfItsPod(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Watcher")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	receiver := a.eventReceiver(t)
	subscription := a.subscribe(t, ada, acme, bot.Id, object{"url": receiver.url, "eventTypes": []string{"message.created"}}).Subscription
	a.say(t, ada, acme, general.Id, "hello")
	job := lastAttemptOf[spaces.EventDeliveryArgs](t, a)
	work := func(ctx context.Context, caller spaces.EventCaller) error {
		service, _ := a.servicesCalling(t, caller)
		return spaces.NewEventDeliveryWorker(service, 1, spaces.NewEventDeliveryMetric(), spaces.NewEventDeliveryWaitMetric()).Work(ctx, job)
	}

	// Cut off: the address is not to blame, and the call still waits.
	ctx, stop := context.WithCancel(t.Context())
	if err := work(ctx, stoppingCalls{EventCaller: a.commands, before: stop}); !errors.Is(err, context.Canceled) {
		t.Errorf("a call that was cut off: %v", err)
	}
	if got := a.deliveries(t, ada, acme, bot.Id, subscription.Id); len(got) != 1 || got[0].State != openapi.DeliveryPending || got[0].Attempts != 0 {
		t.Fatalf("after the stop: %+v", got)
	}

	// Answered: noted, so that no other pod makes the call again.
	ctx, stop = context.WithCancel(t.Context())
	if err := work(ctx, stoppingCalls{EventCaller: a.commands, after: stop}); err != nil {
		t.Errorf("a call that was answered while the pod stopped: %v", err)
	}
	if got := a.deliveries(t, ada, acme, bot.Id, subscription.Id); len(got) != 1 || got[0].State != openapi.DeliveryDelivered || got[0].Attempts != 1 {
		t.Errorf("after the answer: %+v", got)
	}
	if err := work(t.Context(), a.commands); err != nil {
		t.Errorf("the job once more: %v", err)
	}
	if n := len(receiver.of(openapi.CallMessageCreated)); n != 1 {
		t.Errorf("the address was called %d times, want once", n)
	}
}

func TestAWebRequestStepStandsTheStopOfItsPod(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	receiver := a.requestReceiver(t)
	calling := a.running(t, ada, acme, general.Id, "Calling", object{"steps": []object{requestStep(receiver.url, nil)}})
	run := a.start(t, ada, acme, general.Id, calling.Id)
	stopped, stop := context.WithCancel(t.Context())
	stop()

	// The run itself, before its step was handed over.
	executing := lastAttemptOf[workflows.RunArgs](t, a)
	_, service := a.servicesCalling(t, a.commands)
	if err := workflows.NewRunWorker(service).Work(stopped, executing); !errors.Is(err, context.Canceled) {
		t.Errorf("a run whose pod stopped: %v", err)
	}
	if state := a.runState(t, run); state != "queued" {
		t.Fatalf("the run is %s after the stop", state)
	}
	if err := workflows.NewRunWorker(service).Work(t.Context(), executing); err != nil {
		t.Fatal(err)
	}

	job := lastAttemptOf[workflows.RequestArgs](t, a)
	work := func(ctx context.Context, caller spaces.EventCaller) error {
		_, service := a.servicesCalling(t, caller)
		return workflows.NewRequestWorker(service).Work(ctx, job)
	}
	if err := work(stopped, a.commands); !errors.Is(err, context.Canceled) {
		t.Errorf("a call that did not begin: %v", err)
	}
	ctx, stop := context.WithCancel(t.Context())
	if err := work(ctx, stoppingCalls{EventCaller: a.commands, before: stop}); !errors.Is(err, context.Canceled) {
		t.Errorf("a call that was cut off: %v", err)
	}
	if state := a.runState(t, run); state != "running" {
		t.Fatalf("the run is %s after its call was cut off", state)
	}
	ctx, stop = context.WithCancel(t.Context())
	if err := work(ctx, stoppingCalls{EventCaller: a.commands, after: stop}); err != nil {
		t.Errorf("a call that was answered while the pod stopped: %v", err)
	}
	if err := work(t.Context(), a.commands); err != nil {
		t.Errorf("the job once more: %v", err)
	}
	if state := a.runState(t, run); state != "succeeded" {
		t.Errorf("the run is %s after the answer", state)
	}
	if n := len(receiver.received()); n != 1 {
		t.Errorf("the system was called %d times, want once", n)
	}
}

// The mail server took the e-mail while the pod stopped: the next attempt finds nothing left to say.
func TestAnEmailAboutUnreadMessagesGoesOutOnceAlsoWhenItsPodStops(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	said := a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" hello")
	a.notify(t, acme, said.Id, 500)
	a.age(t, acme, "16 minutes")

	job := &river.Job[chat.DigestArgs]{JobRow: &rivertype.JobRow{ID: 1}, Args: chat.DigestArgs{SpaceID: acme.Id, MemberID: bobMember.Id}}
	ctx, stop := context.WithCancel(t.Context())
	if err := chat.NewDigestWorker(a.chat(t), a.presence, stoppingMail{Sender: a.outbox, stop: stop}).Work(ctx, job); err != nil {
		t.Errorf("an e-mail that went out while the pod stopped: %v", err)
	}
	if err := a.digest(t, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	a.mails(t, bob.email, 1)
}

// Jobs that note at their last attempt that they failed do not when only their pod stopped.
func TestTheStopOfAPodIsNoFailureOfItsJobs(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	stopped, stop := context.WithCancel(t.Context())
	stop()
	chats := a.chat(t)
	_, runs := a.servicesCalling(t, a.commands)

	a.schedule(t, ada, acme, general.Id, object{"body": "later"})
	sending := lastAttemptOf[chat.ScheduledSendArgs](t, a)
	if err := chat.NewScheduledSendWorker(chats).Work(stopped, sending); !errors.Is(err, context.Canceled) {
		t.Errorf("a scheduled message: %v", err)
	}
	if got := a.scheduledOf(t, ada, acme); len(got) != 1 || got[0].State != openapi.Pending {
		t.Errorf("the scheduled message after the stop: %+v", got)
	}

	clock, _, _ := away(time.UTC, 12)
	planned := a.running(t, ada, acme, general.Id, "Daily", object{"trigger": object{"kind": "schedule", "repeat": "daily", "time": clock}})
	firing := lastAttemptOf[workflows.ScheduleArgs](t, a)
	if err := workflows.NewScheduleWorker(runs).Work(stopped, firing); !errors.Is(err, context.Canceled) {
		t.Errorf("a schedule: %v", err)
	}
	if n := a.count(t, "select count(*) from workflows where id = $1 and schedule_job_id = $2", planned.Id, firing.ID); n != 1 {
		t.Error("the schedule ended with the pod")
	}

	// Buttons: without the stop, the last attempt would tell whatever waits for them that they are gone.
	last := &rivertype.JobRow{ID: 1, Attempt: 5, MaxAttempts: 5}
	expire := &river.Job[chat.ActionsExpireArgs]{JobRow: last, Args: chat.ActionsExpireArgs{SpaceID: acme.Id, MessageID: uuid.New()}}
	if err := chat.NewActionsExpireWorker(chats).Work(stopped, expire); !errors.Is(err, context.Canceled) {
		t.Errorf("buttons that expire: %v", err)
	}
	settled := &river.Job[chat.ActionsSettledArgs]{JobRow: last, Args: chat.ActionsSettledArgs{SpaceID: acme.Id, MessageID: uuid.New(), Outcome: chat.OutcomeExpired}}
	if err := workflows.NewActionsSettledWorker(runs).Work(stopped, settled); !errors.Is(err, context.Canceled) {
		t.Errorf("buttons that were settled: %v", err)
	}
	if got := a.jobs(t, "message_actions_settled"); len(got) != 0 {
		t.Errorf("%d runs heard of buttons that did not expire", len(got))
	}
}
