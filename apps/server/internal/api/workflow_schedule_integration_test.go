//go:build integration

package api_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
)

// away returns a time of day as HH:MM some hours from now in a zone, with its hour and minute. A test's schedule set to
// it does not come due by itself while the test runs: its jobs run when the test lets them (fire). Not between 02:00
// and 04:00, which a change of the clocks may skip.
func away(zone *time.Location, hours int) (clock string, hour, minute int) {
	at := time.Now().In(zone).Add(time.Duration(hours) * time.Hour)
	if at.Hour() == 2 || at.Hour() == 3 {
		at = at.Add(2 * time.Hour)
	}
	return at.Format("15:04"), at.Hour(), at.Minute()
}

// daysAhead returns the weekday some days from now in a zone, as a weekly schedule names it.
func daysAhead(zone *time.Location, days int) (string, time.Weekday) {
	day := time.Now().In(zone).AddDate(0, 0, days).Weekday()
	return strings.ToLower(day.String()), day
}

// weekly is the trigger of a workflow that runs on weekdays at a time.
func weekly(clock string, days ...string) object {
	return object{"kind": "schedule", "repeat": "weekly", "time": clock, "weekdays": days}
}

// scheduleJob is a job of the schedule of a workflow, as the queue holds it.
type scheduleJob struct {
	id    int64
	state string
	// at is the time the job is planned for, as it carries it; space the space it names.
	at    time.Time
	space uuid.UUID
}

// scheduleJobs returns the jobs of the schedule of a workflow, oldest first.
func (a *app) scheduleJobs(t *testing.T, workflow uuid.UUID) []scheduleJob {
	t.Helper()
	rows, err := a.Owner(t).Query(context.Background(),
		"select id, state, args from river.river_job where kind = 'workflow_schedule' and args->>'workflowId' = $1 order by id", workflow.String())
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var found []scheduleJob
	for rows.Next() {
		var job scheduleJob
		var raw []byte
		if err := rows.Scan(&job.id, &job.state, &raw); err != nil {
			t.Fatal(err)
		}
		var args struct {
			SpaceID uuid.UUID `json:"spaceId"`
			At      time.Time `json:"at"`
		}
		if err := json.Unmarshal(raw, &args); err != nil {
			t.Fatal(err)
		}
		job.at, job.space = args.At, args.SpaceID
		found = append(found, job)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return found
}

// dueJob returns the one job of a workflow's schedule that waits for its time, and fails if there is not exactly one.
func (a *app) dueJob(t *testing.T, workflow uuid.UUID) scheduleJob {
	t.Helper()
	var found []scheduleJob
	for _, job := range a.scheduleJobs(t, workflow) {
		if job.state == "scheduled" {
			found = append(found, job)
		}
	}
	if len(found) != 1 {
		t.Fatalf("jobs of the schedule waiting: %+v, want one", found)
	}
	return found[0]
}

// fire lets a job of a schedule run now, also one that ran before: the clock of the test says that its time has come.
// It runs with the time it carries.
func (a *app) fire(t *testing.T, job int64) {
	t.Helper()
	a.sql(t, `update river.river_job set state = 'available', scheduled_at = now(), finalized_at = null, attempt = 0
		where id = $1`, job)
	eventually(t, "the job of the schedule", func() bool {
		return a.count(t, "select count(*) from river.river_job where id = $1 and state = 'completed'", job) == 1
	})
	eventually(t, "the runs of the schedule", func() bool {
		return a.count(t, `select count(*) from river.river_job
			where kind = 'workflow_run' and state not in ('completed', 'discarded', 'cancelled')`) == 0
	})
}

// A workflow set to a weekday at 09:00 in Europe/Berlin, three days ahead so that it does not come due by itself, has
// the job of that day once it is published, shows
// that time, and at that time posts in each channel it runs in, with the time it was planned for; an archived channel
// and one its bot left get none. The job run again starts nothing twice, and a job that names another space finds no
// workflow there (docs/specification.md 3.25).
func TestAScheduleStartsARunInEachOfItsChannelsAtItsTime(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	team := a.channel(t, ada, acme, "team", nil)
	ops := a.channel(t, ada, acme, "ops", nil)
	old := a.channel(t, ada, acme, "old", nil)
	quiet := a.channel(t, ada, acme, "quiet", nil)
	berlin, err := time.LoadLocation("Europe/Berlin")
	if err != nil {
		t.Fatal(err)
	}

	weekday, wanted := daysAhead(berlin, 3)
	plans := a.workflow(t, ada, acme, "Weekly plans", object{
		"timeZone": "Europe/Berlin", "trigger": weekly("09:00", weekday),
		"steps": []object{sendStep("Plans for the week? {{trigger.time}} in {{trigger.channel}} by {{workflow.name}}", nil)},
	})
	if plans.NextRunAt != nil || len(a.scheduleJobs(t, plans.Id)) != 0 {
		t.Fatalf("a draft has a next time: %v", plans.NextRunAt)
	}
	for _, channel := range []uuid.UUID{team.Id, ops.Id, old.Id, quiet.Id} {
		a.activate(t, ada, acme, plans.Id, channel)
	}
	before := time.Now()
	plans = a.publish(t, ada, acme, plans.Id)
	published := time.Now()
	job := a.dueJob(t, plans.Id)
	next := job.at.In(berlin)
	// The first such day at 09:00 in Berlin after the moment the server planned, which lies between the two samples; a
	// week counted in Berlin, which may be an hour more or less than 168 hours.
	onDay := func(after time.Time) time.Time {
		day := after.In(berlin)
		for i := 0; ; i++ {
			at := time.Date(day.Year(), day.Month(), day.Day()+i, 9, 0, 0, 0, berlin)
			if at.Weekday() == wanted && at.After(after) {
				return at
			}
		}
	}
	if !next.Equal(onDay(before)) && !next.Equal(onDay(published)) {
		t.Fatalf("the job of the schedule is planned for %v, want the next %s at 09:00 in Berlin, %v", next, wanted, onDay(published))
	}
	if plans.NextRunAt == nil || !plans.NextRunAt.Equal(job.at) || plans.LastScheduledAt != nil {
		t.Errorf("published: nextRunAt %v, lastScheduledAt %v, want %v and none", plans.NextRunAt, plans.LastScheduledAt, job.at)
	}
	listed := into[openapi.WorkflowList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/workflows"), nil), http.StatusOK)
	if len(listed.Items) != 1 || listed.Items[0].NextRunAt == nil || !listed.Items[0].NextRunAt.Equal(job.at) {
		t.Errorf("the list shows %+v", listed.Items)
	}
	if got := a.channelWorkflows(t, ada, acme, team.Id); len(got) != 1 || got[0].Startable {
		t.Errorf("a schedule is started by nobody in its channel: %+v", got)
	}

	// The channel archived, the bot out of another one.
	if got := a.patchChannel(t, ada, acme, a.conversation(t, ada, acme, old.Id), object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, conversationMemberPath(acme, quiet.Id, plans.Bot.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("take the bot out: status %d, body %q", got.status, got.body)
	}
	// Another space, whose workflow runs at the same time, gets nothing from acme's job.
	globex := a.space(t, bob, "globex")
	lab := a.channel(t, bob, globex, "lab", nil)
	theirs := a.running(t, bob, globex, lab.Id, "Their plans", object{"timeZone": "Europe/Berlin", "trigger": weekly("09:00", weekday)})

	a.fire(t, job.id)
	if n := a.runsOf(t, plans.Id); n != 2 {
		t.Fatalf("%d runs at the time, want one in each of the two channels it runs in", n)
	}
	when := next.Format("2006-01-02 15:04 MST")
	for _, channel := range []uuid.UUID{team.Id, ops.Id} {
		said := a.byBot(t, ada, acme, channel, plans.Bot.Id)
		want := "Plans for the week? " + when + " in <#" + channel.String() + "> by Weekly plans"
		if len(said) != 1 || said[0].Body != want {
			t.Errorf("the bot said in %s: %+v, want %q", channel, said, want)
		}
	}
	for _, channel := range []uuid.UUID{old.Id, quiet.Id} {
		if said := a.byBot(t, ada, acme, channel, plans.Bot.Id); len(said) != 0 {
			t.Errorf("the bot said in a channel it does not run in: %+v", said)
		}
	}
	runs := into[openapi.WorkflowRunList](t, a.call(t, ada, http.MethodGet, workflowPath(acme, plans.Id, "/runs"), nil), http.StatusOK)
	for _, run := range runs.Items {
		if run.StartedBy != nil || run.State != "succeeded" {
			t.Errorf("a run of the schedule: %+v, want one nobody started that succeeded", run)
		}
	}
	// The same day a week later is planned, from the time it was due.
	after := a.dueJob(t, plans.Id)
	if want := next.AddDate(0, 0, 7); !after.at.Equal(want) {
		t.Errorf("the next job is planned for %v, want %v", after.at.In(berlin), want)
	}
	plans = a.getWorkflow(t, ada, acme, plans.Id)
	if plans.NextRunAt == nil || !plans.NextRunAt.Equal(after.at) || plans.LastScheduledAt == nil || !plans.LastScheduledAt.Equal(job.at) {
		t.Errorf("after the run: nextRunAt %v, lastScheduledAt %v", plans.NextRunAt, plans.LastScheduledAt)
	}
	if n := a.runsOf(t, theirs.Id); n != 0 {
		t.Errorf("acme's job started %d runs of another space", n)
	}

	// The job comes again, as after an attempt that died after its commit: it starts nothing twice.
	a.sql(t, "update workflows set schedule_job_id = $1 where id = $2", job.id, plans.Id)
	a.fire(t, job.id)
	if n := a.runsOf(t, plans.Id); n != 2 {
		t.Errorf("%d runs after the job came again, want still 2", n)
	}
	if said := a.byBot(t, ada, acme, team.Id, plans.Bot.Id); len(said) != 1 {
		t.Errorf("the bot said %d messages in team after the job came again, want 1", len(said))
	}
	// A job that is no longer named does nothing: the one planned before the repetition.
	a.fire(t, after.id)
	if n := a.runsOf(t, plans.Id); n != 2 {
		t.Errorf("%d runs after a job that is not named, want still 2", n)
	}

	// A job that names another space finds no workflow of acme there.
	named := a.dueJob(t, plans.Id)
	a.sql(t, `update river.river_job set args = jsonb_set(args, '{spaceId}', to_jsonb($1::text)) where id = $2`, globex.Id.String(), named.id)
	a.fire(t, named.id)
	if n := a.runsOf(t, plans.Id) + a.runsOf(t, theirs.Id); n != 2 {
		t.Errorf("a job naming another space started runs: %d in all, want the 2 from before", n)
	}
	if got := a.getWorkflow(t, ada, acme, plans.Id); got.NextRunAt == nil || !got.NextRunAt.Equal(named.at) {
		t.Errorf("a job naming another space changed acme's schedule: %v", got.NextRunAt)
	}
}

// The job follows its workflow: another time or time zone replaces it, unpublishing and removing delete it,
// publishing enqueues it again, "once" plans nothing after it ran and is refused once its time has passed, and the
// system switching a failing workflow off ends its schedule (docs/specification.md 3.25).
func TestAScheduleFollowsItsWorkflow(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	team := a.channel(t, ada, acme, "team", nil)
	berlin, err := time.LoadLocation("Europe/Berlin")
	if err != nil {
		t.Fatal(err)
	}
	clock, hour, minute := away(berlin, 12)
	daily := object{"kind": "schedule", "repeat": "daily", "time": clock}
	standup := a.running(t, ada, acme, team.Id, "Standup", object{"timeZone": "Europe/Berlin", "trigger": daily})
	first := a.dueJob(t, standup.Id)
	if at := first.at.In(berlin); at.Hour() != hour || at.Minute() != minute {
		t.Fatalf("planned for %v, want %s in Berlin", at, clock)
	}

	// Another time replaces the job; so does another time zone, and the time moves with it.
	other, otherHour, otherMinute := away(berlin, 15)
	standup = a.save(t, ada, acme, standup, object{"trigger": object{"kind": "schedule", "repeat": "daily", "time": other}})
	moved := a.dueJob(t, standup.Id)
	if at := moved.at.In(berlin); moved.id == first.id || at.Hour() != otherHour || at.Minute() != otherMinute || !standup.NextRunAt.Equal(moved.at) {
		t.Errorf("after another time: job %+v, nextRunAt %v", moved, standup.NextRunAt)
	}
	if n := a.count(t, "select count(*) from river.river_job where id = $1", first.id); n != 0 {
		t.Errorf("the job of the old time is still there")
	}
	standup = a.save(t, ada, acme, standup, object{"timeZone": "America/New_York"})
	york, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	zoned := a.dueJob(t, standup.Id)
	if at := zoned.at.In(york); zoned.id == moved.id || at.Hour() != otherHour || at.Minute() != otherMinute || !standup.NextRunAt.Equal(zoned.at) {
		t.Errorf("after another time zone: job %+v (%v), nextRunAt %v", zoned, zoned.at.In(york), standup.NextRunAt)
	}
	// A change that is neither keeps the job.
	standup = a.save(t, ada, acme, standup, object{"description": "Every morning"})
	if kept := a.dueJob(t, standup.Id); kept.id != zoned.id {
		t.Errorf("a new description replaced the job")
	}

	// Unpublishing deletes it, publishing enqueues it again, removing deletes it.
	if got := a.call(t, ada, http.MethodDelete, workflowPath(acme, standup.Id, "/publication"), nil); got.status != http.StatusNoContent {
		t.Fatalf("unpublish: status %d, body %q", got.status, got.body)
	}
	if jobs := a.scheduleJobs(t, standup.Id); len(jobs) != 0 {
		t.Errorf("jobs after unpublishing: %+v", jobs)
	}
	if got := a.getWorkflow(t, ada, acme, standup.Id); got.NextRunAt != nil {
		t.Errorf("a draft has a next time: %v", got.NextRunAt)
	}
	standup = a.publish(t, ada, acme, standup.Id)
	if again := a.dueJob(t, standup.Id); standup.NextRunAt == nil || !standup.NextRunAt.Equal(again.at) {
		t.Errorf("published again: nextRunAt %v, job %+v", standup.NextRunAt, again)
	}
	if got := a.call(t, ada, http.MethodDelete, workflowPath(acme, standup.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	if jobs := a.scheduleJobs(t, standup.Id); len(jobs) != 0 {
		t.Errorf("jobs after removing: %+v", jobs)
	}

	// Once runs at its time and plans nothing after it; the workflow stays published and says when it ran.
	tomorrow := time.Now().UTC().AddDate(0, 0, 1).Format(time.DateOnly)
	once := a.running(t, ada, acme, team.Id, "Invoices", object{
		"trigger": object{"kind": "schedule", "repeat": "once", "time": "09:00", "date": tomorrow},
	})
	due := a.dueJob(t, once.Id)
	if want, _ := time.Parse(time.DateOnly+" 15:04", tomorrow+" 09:00"); !due.at.Equal(want) {
		t.Errorf("once is planned for %v, want %v", due.at, want)
	}
	a.fire(t, due.id)
	once = a.getWorkflow(t, ada, acme, once.Id)
	if n := a.runsOf(t, once.Id); n != 1 || once.NextRunAt != nil || once.LastScheduledAt == nil || !once.LastScheduledAt.Equal(due.at) || once.State != openapi.WorkflowStatePublished {
		t.Errorf("once after its time: %d runs, nextRunAt %v, lastScheduledAt %v, state %s", n, once.NextRunAt, once.LastScheduledAt, once.State)
	}
	if jobs := a.scheduleJobs(t, once.Id); len(jobs) != 1 {
		t.Errorf("once planned another job: %+v", jobs)
	}
	// Saving it otherwise keeps it so; another date that has passed is refused, as is publishing one.
	once = a.save(t, ada, acme, once, object{"name": "Invoices, done"})
	yesterday := time.Now().UTC().AddDate(0, 0, -1).Format(time.DateOnly)
	past := object{"trigger": object{"kind": "schedule", "repeat": "once", "time": "09:00", "date": yesterday}}
	if got := a.call(t, ada, http.MethodPut, workflowPath(acme, once.Id), saved(once, past), ifMatch(once.Etag)); !got.failed(t, http.StatusBadRequest, "invalid_request") ||
		!slices.Equal(got.fields(t), []string{"trigger.date: invalid"}) {
		t.Errorf("a published once moved into the past: status %d, body %q", got.status, got.body)
	}
	late := a.workflow(t, ada, acme, "Too late", past)
	if got := a.call(t, ada, http.MethodPut, workflowPath(acme, late.Id, "/publication"), nil); !got.failed(t, http.StatusBadRequest, "invalid_request") ||
		!slices.Equal(got.fields(t), []string{"trigger.date: invalid"}) {
		t.Errorf("publishing a once that has passed: status %d, body %q", got.status, got.body)
	}
	// Another date to come plans it anew, without the time the one before came: the page shows the next run of the
	// new one, not "its time was" of the old one, and "stopped" should the new one's job give up.
	later := time.Now().UTC().AddDate(0, 0, 2).Format(time.DateOnly)
	once = a.save(t, ada, acme, once, object{"trigger": object{"kind": "schedule", "repeat": "once", "time": "09:00", "date": later}})
	if replaced := a.dueJob(t, once.Id); once.LastScheduledAt != nil || once.NextRunAt == nil || !once.NextRunAt.Equal(replaced.at) {
		t.Errorf("a once replaced by another date: lastScheduledAt %v, nextRunAt %v, want none and %v", once.LastScheduledAt, once.NextRunAt, replaced.at)
	}

	// A workflow that keeps failing is switched off, and its schedule with it.
	failing := a.running(t, ada, acme, team.Id, "Shouting", object{
		"trigger": daily, "steps": []object{sendStep("<@channel> wake up", nil)},
	})
	a.sql(t, "update workflows set failed_runs = $1 where id = $2", 19, failing.Id)
	a.fire(t, a.dueJob(t, failing.Id).id)
	eventually(t, "the workflow to be switched off", func() bool {
		return a.getWorkflow(t, ada, acme, failing.Id).State == openapi.WorkflowStateDisabled
	})
	if got := a.getWorkflow(t, ada, acme, failing.Id); got.NextRunAt != nil {
		t.Errorf("a workflow switched off has a next time: %v", got.NextRunAt)
	}
	for _, job := range a.scheduleJobs(t, failing.Id) {
		if job.state == "scheduled" {
			t.Errorf("a workflow switched off keeps its job: %+v", job)
		}
	}
}

// A job that runs late, because worker was down at the time, starts the runs once, with the time they were planned
// for, and plans the next time from then on: the times that passed meanwhile are not made up for
// (docs/specification.md 3.25).
func TestALateScheduleRunsOnceAndPlansFromThen(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	team := a.channel(t, ada, acme, "team", nil)
	clock, hour, minute := away(time.UTC, 12)
	nine := object{"kind": "schedule", "repeat": "daily", "time": clock}
	standup := a.running(t, ada, acme, team.Id, "Standup", object{
		"trigger": nine, "steps": []object{sendStep("Standup of {{trigger.time}}", nil)},
	})
	job := a.dueJob(t, standup.Id)
	// Days late: the job carries the time it was planned for then. The workflow was switched on in team before that
	// time, and in ops only now, while the job is late: ops takes part from the next time on.
	planned := job.at.AddDate(0, 0, -4)
	a.sql(t, `update river.river_job set args = jsonb_set(args, '{at}', to_jsonb($1::text)) where id = $2`, planned.Format(time.RFC3339Nano), job.id)
	a.sql(t, "update workflow_channels set activated_at = $1 where workflow_id = $2", planned.Add(-time.Hour), standup.Id)
	ops := a.channel(t, ada, acme, "ops", nil)
	a.activate(t, ada, acme, standup.Id, ops.Id)
	before := time.Now()
	a.fire(t, job.id)
	fired := time.Now()
	said := a.byBot(t, ada, acme, team.Id, standup.Bot.Id)
	if want := "Standup of " + planned.Format("2006-01-02 15:04 MST"); a.runsOf(t, standup.Id) != 1 || len(said) != 1 || said[0].Body != want {
		t.Fatalf("a late job: %d runs, said %+v, want one run saying %q", a.runsOf(t, standup.Id), said, want)
	}
	if said := a.byBot(t, ada, acme, ops.Id, standup.Bot.Id); len(said) != 0 {
		t.Errorf("a channel switched on after the time it was planned for got a run: %+v", said)
	}
	// The first time of the schedule in UTC after the moment the worker planned, which lies between the two samples.
	nineAfter := func(after time.Time) time.Time {
		day := after.UTC()
		at := time.Date(day.Year(), day.Month(), day.Day(), hour, minute, 0, 0, time.UTC)
		if !at.After(after) {
			at = at.AddDate(0, 0, 1)
		}
		return at
	}
	next := a.dueJob(t, standup.Id)
	if !next.at.Equal(nineAfter(before)) && !next.at.Equal(nineAfter(fired)) {
		t.Errorf("the next time is %v, want the first %s UTC after the late run, %v", next.at, clock, nineAfter(fired))
	}
	if got := a.getWorkflow(t, ada, acme, standup.Id); got.LastScheduledAt == nil || !got.LastScheduledAt.Equal(planned) || !got.NextRunAt.Equal(next.at) {
		t.Errorf("after the late run: lastScheduledAt %v, nextRunAt %v", got.LastScheduledAt, got.NextRunAt)
	}
	// The next time, ops takes part.
	a.fire(t, next.id)
	if n := a.runsOf(t, standup.Id); n != 3 {
		t.Errorf("%d runs after the next time, want 3: one late in team, then one each in team and ops", n)
	}
	if said := a.byBot(t, ada, acme, ops.Id, standup.Bot.Id); len(said) != 1 {
		t.Errorf("ops at the next time: %+v, want one message", said)
	}
}

// A job that waits its turn behind another start while the space is restored decides by the space as it is when its
// turn comes, not as it was when the job began: it starts the run (docs/specification.md 3.25, 5.5).
func TestAScheduleDecidesByTheSpaceAsItIsWhenItsTurnComes(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	team := a.channel(t, ada, acme, "team", nil)
	clock, _, _ := away(time.UTC, 12)
	standup := a.running(t, ada, acme, team.Id, "Standup", object{"trigger": object{"kind": "schedule", "repeat": "daily", "time": clock}})
	due := a.dueJob(t, standup.Id)
	a.sql(t, "update spaces set deleted_at = now(), purge_at = now() + interval '30 days' where id = $1", acme.Id)

	// Another start holds the line of the space's starts while the job begins.
	ctx := context.Background()
	holder := a.database.Owner(t)
	var pid int32
	if err := holder.QueryRow(ctx, "select pg_backend_pid()").Scan(&pid); err != nil {
		t.Fatal(err)
	}
	hold, err := holder.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = hold.Rollback(ctx) })
	if _, err := hold.Exec(ctx, "select pg_advisory_xact_lock(hashtextextended('nacho.workflow_runs:' || $1::text, 0))", acme.Id.String()); err != nil {
		t.Fatal(err)
	}
	a.sql(t, "update river.river_job set state = 'available', scheduled_at = now() where id = $1", due.id)
	eventually(t, "the job to wait its turn", func() bool {
		// Only a wait for this hold: other tests share the server.
		return a.count(t, "select count(*) from pg_locks where not granted and $1 = any (pg_blocking_pids(pid))", pid) > 0
	})
	a.sql(t, "update spaces set deleted_at = null, purge_at = null where id = $1", acme.Id)
	if err := hold.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the job of the schedule", func() bool {
		return a.count(t, "select count(*) from river.river_job where id = $1 and state = 'completed'", due.id) == 1
	})
	if n := a.runsOf(t, standup.Id); n != 1 {
		t.Errorf("%d runs in the space restored while the job waited its turn, want 1", n)
	}
}

// Where a schedule cannot run: a workflow whose bot was removed starts nothing and plans no further time; one a pod
// of the previous release unpublished without taking its job back ends its schedule when the job comes; one whose job
// gave up shows no next time until it is published again; in a deleted space the job starts nothing but plans on, so
// that the space, restored, runs its schedule on (docs/specification.md 3.25).
func TestAScheduleEndsOrWaitsWhereItCannotRun(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	team := a.channel(t, ada, acme, "team", nil)
	clock, _, _ := away(time.UTC, 12)
	daily := object{"kind": "schedule", "repeat": "daily", "time": clock}
	ended := func(workflow uuid.UUID) bool {
		return a.count(t, "select count(*) from workflows where id = $1 and schedule_job_id is null and next_run_at is null", workflow) == 1
	}

	// The bot removed from the space: nothing starts, nothing is planned.
	orphaned := a.running(t, ada, acme, team.Id, "Orphaned", object{"trigger": daily})
	if got := a.call(t, ada, http.MethodDelete, botPath(acme, orphaned.Bot.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove the bot: status %d, body %q", got.status, got.body)
	}
	if got := a.getWorkflow(t, ada, acme, orphaned.Id); got.NextRunAt != nil {
		t.Errorf("a workflow whose bot is gone shows a next time: %v", got.NextRunAt)
	}
	due := a.dueJob(t, orphaned.Id)
	a.fire(t, due.id)
	if n := a.runsOf(t, orphaned.Id); n != 0 || !ended(orphaned.Id) {
		t.Errorf("with its bot gone: %d runs, schedule ended %v", n, ended(orphaned.Id))
	}
	if got := a.getWorkflow(t, ada, acme, orphaned.Id); got.LastScheduledAt == nil || !got.LastScheduledAt.Equal(due.at) {
		t.Errorf("with its bot gone: lastScheduledAt %v, want %v", got.LastScheduledAt, due.at)
	}

	// Unpublished as a pod of the previous release does it, which leaves the job: the job ends the schedule.
	left := a.running(t, ada, acme, team.Id, "Left behind", object{"trigger": daily})
	a.sql(t, "update workflows set state = 'draft' where id = $1", left.Id)
	a.fire(t, a.dueJob(t, left.Id).id)
	if n := a.runsOf(t, left.Id); n != 0 || !ended(left.Id) || len(a.scheduleJobs(t, left.Id)) != 1 {
		t.Errorf("unpublished by an older pod: %d runs, schedule ended %v, jobs %+v", n, ended(left.Id), a.scheduleJobs(t, left.Id))
	}

	// A job that fails its last attempt is given up: the workflow stays published but no longer shows a next time, and
	// publishing it again plans it anew.
	broken := a.running(t, ada, acme, team.Id, "Broken", object{"trigger": daily})
	last := a.dueJob(t, broken.Id)
	a.sql(t, "update workflows set time_zone = 'Nowhere/Never' where id = $1", broken.Id)
	// Ending the schedule fails as well at first: the job is not discarded while the workflow shows its time, but
	// comes again at its last attempt.
	a.sql(t, `create function refuse_ending() returns trigger language plpgsql as $$
		begin raise exception 'ending refused by the test'; end $$`)
	a.sql(t, fmt.Sprintf(`create trigger refuse_ending before update on workflows for each row
		when (old.id = '%s' and new.schedule_job_id is null) execute function refuse_ending()`, broken.Id))
	t.Cleanup(func() {
		a.sql(t, "drop trigger if exists refuse_ending on workflows")
		a.sql(t, "drop function if exists refuse_ending()")
	})
	a.sql(t, `update river.river_job set state = 'available', scheduled_at = now(), attempt = 0, max_attempts = 1
		where id = $1`, last.id)
	eventually(t, "the job to come again", func() bool {
		return a.count(t, `select count(*) from river.river_job where id = $1 and state = 'scheduled' and attempt = 0
			and scheduled_at > now() and metadata ? 'snoozes'`, last.id) == 1
	})
	if ended(broken.Id) {
		t.Errorf("the schedule ended although ending it was refused")
	}
	a.sql(t, "drop trigger refuse_ending on workflows")
	a.sql(t, "update river.river_job set state = 'available', scheduled_at = now() where id = $1 and state = 'scheduled'", last.id)
	eventually(t, "the job to be given up", func() bool {
		return a.count(t, "select count(*) from river.river_job where id = $1 and state = 'discarded'", last.id) == 1 && ended(broken.Id)
	})
	if got := a.getWorkflow(t, ada, acme, broken.Id); got.NextRunAt != nil || got.State != openapi.WorkflowStatePublished {
		t.Errorf("after its job gave up: nextRunAt %v, state %s, want none and published", got.NextRunAt, got.State)
	}
	a.sql(t, "update workflows set time_zone = 'UTC' where id = $1", broken.Id)
	if got := a.call(t, ada, http.MethodDelete, workflowPath(acme, broken.Id, "/publication"), nil); got.status != http.StatusNoContent {
		t.Fatalf("unpublish: status %d, body %q", got.status, got.body)
	}
	if again := a.publish(t, ada, acme, broken.Id); again.NextRunAt == nil || !again.NextRunAt.Equal(a.dueJob(t, broken.Id).at) {
		t.Errorf("published again after its job gave up: nextRunAt %v", again.NextRunAt)
	}

	// In a deleted space nothing starts, and the next time is planned; restored, the space runs it.
	standup := a.running(t, ada, acme, team.Id, "Standup", object{"trigger": daily})
	first := a.dueJob(t, standup.Id)
	a.sql(t, "update spaces set deleted_at = now(), purge_at = now() + interval '30 days' where id = $1", acme.Id)
	a.fire(t, first.id)
	if n := a.runsOf(t, standup.Id); n != 0 {
		t.Errorf("%d runs in a deleted space", n)
	}
	second := a.dueJob(t, standup.Id)
	if !second.at.Equal(first.at.AddDate(0, 0, 1)) {
		t.Errorf("in a deleted space the next time is %v, want %v", second.at, first.at.AddDate(0, 0, 1))
	}
	a.sql(t, "update spaces set deleted_at = null, purge_at = null where id = $1", acme.Id)
	a.fire(t, second.id)
	if n := a.runsOf(t, standup.Id); n != 1 {
		t.Errorf("%d runs once the space is restored, want 1", n)
	}
	// The same while it is suspended. A run that was under way has ended there.
	third := a.dueJob(t, standup.Id)
	a.sql(t, suspendInTheDatabase, acme.Id)
	a.fire(t, third.id)
	if n := a.runsOf(t, standup.Id); n != 1 {
		t.Errorf("%d runs in all after a time in a suspended space, want still 1", n)
	}
	fourth := a.dueJob(t, standup.Id)
	a.sql(t, openInTheDatabase, acme.Id)
	a.fire(t, fourth.id)
	if n := a.runsOf(t, standup.Id); n != 2 {
		t.Errorf("%d runs once the space is open again, want 2", n)
	}
}

// Where the installation switched outbound integrations off, a published schedule with a web request step runs
// nowhere: its job starts nothing and the workflow shows no next run, but the job plans the next time, so that the
// schedule runs on once integrations are on again (docs/specification.md 3.25).
func TestAScheduleWaitsWhereIntegrationsAreOff(t *testing.T) {
	t.Parallel()
	a := newAppFrom(t, installation.Settings{
		Registration:  installation.Registration{Mode: installation.RegistrationOpen},
		SpaceCreation: installation.SpaceCreationEveryone,
	}, false)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	team := a.channel(t, ada, acme, "team", nil)
	clock, _, _ := away(time.UTC, 12)
	daily := object{"kind": "schedule", "repeat": "daily", "time": clock}
	standup := a.running(t, ada, acme, team.Id, "Standup", object{"trigger": daily, "steps": []object{sendStep("Morning", nil)}})
	first := a.dueJob(t, standup.Id)

	// Published before the installation switched them off: it got its web request step then. A draft may hold
	// one, and lends its steps as they are stored.
	calls, _ := a.withSecret(t, ada, acme, "Calls", object{"steps": []object{sendStep("Morning", nil), requestStep("https://hooks.example.com/hook", nil)}})
	a.sql(t, "update workflows set steps = (select steps from workflows where id = $1) where id = $2", calls.Id, standup.Id)
	got := a.getWorkflow(t, ada, acme, standup.Id)
	if reasonOf(got.InactiveReason) != "integrations_off" || got.NextRunAt != nil {
		t.Errorf("published with a call where integrations are off: inactiveReason %q, nextRunAt %v, want integrations_off and none",
			reasonOf(got.InactiveReason), got.NextRunAt)
	}

	a.fire(t, first.id)
	if n := a.runsOf(t, standup.Id); n != 0 {
		t.Errorf("%d runs where integrations are off, want none", n)
	}
	if said := a.byBot(t, ada, acme, team.Id, standup.Bot.Id); len(said) != 0 {
		t.Errorf("the bot said %+v where integrations are off", said)
	}
	// Planned on, from the time it was due, and still not shown.
	if next := a.dueJob(t, standup.Id); !next.at.Equal(first.at.AddDate(0, 0, 1)) {
		t.Errorf("the next time is %v, want %v", next.at, first.at.AddDate(0, 0, 1))
	}
	if got := a.getWorkflow(t, ada, acme, standup.Id); got.NextRunAt != nil || got.LastScheduledAt == nil || !got.LastScheduledAt.Equal(first.at) {
		t.Errorf("after its time: nextRunAt %v, lastScheduledAt %v, want none and %v", got.NextRunAt, got.LastScheduledAt, first.at)
	}
}
