//go:build integration

package api_test

import (
	"context"
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
	"github.com/u-nik/nacho-chat/apps/server/internal/workflows"
)

// The steps that wait, go on only if, react and add somebody to a channel (docs/specification.md 3.25). Time does not
// pass in a test: the job queued for the end of a wait is moved to now, as the clock of the queue would.

// delayStep is a step that waits amount of unit.
func delayStep(amount int, unit string) object {
	return object{"id": uuid.NewString(), "type": "delay", "amount": amount, "unit": unit}
}

// conditionStep is a step that goes on only if every comparison holds.
func conditionStep(comparisons ...object) object {
	return object{"id": uuid.NewString(), "type": "condition", "conditions": comparisons}
}

// reactStep is a step that reacts with emoji to the message of the trigger.
func reactStep(emoji string) object {
	return object{"id": uuid.NewString(), "type": "add_reaction", "emoji": emoji}
}

// addStep is a step that adds who to into.
func addStep(who, into object) object {
	return object{"id": uuid.NewString(), "type": "add_to_channel", "member": who, "channel": into}
}

// delayed waits until a run waits at a delay and returns it as who reads the history, with the job queued for the end
// of the wait.
func (a *app) delayed(t *testing.T, who *person, space openapi.Space, run openapi.WorkflowRun) (openapi.WorkflowRunDetail, int64) {
	t.Helper()
	var detail openapi.WorkflowRunDetail
	eventually(t, "the run waiting for the end of its delay", func() bool {
		detail = into[openapi.WorkflowRunDetail](t, a.call(t, who, http.MethodGet, workflowPath(space, run.WorkflowId, "/runs/", run.Id.String()), nil), http.StatusOK)
		return detail.WaitingUntil != nil || detail.EndedAt != nil
	})
	if detail.State != "waiting" || detail.WaitingUntil == nil || detail.WaitingFor != nil {
		t.Fatalf("run = %+v, want it waiting for the end of its delay", detail)
	}
	return detail, int64(a.count(t, "select job_id from workflow_runs where id = $1", run.Id))
}

// timeIsUp lets the job queued for the end of a wait run now.
func (a *app) timeIsUp(t *testing.T, job int64) {
	t.Helper()
	a.sql(t, "update river.river_job set state = 'available', scheduled_at = now() where id = $1", job)
}

// queueRun queues a job for a run besides the one the run names, as a repetition would.
func (a *app) queueRun(t *testing.T, space openapi.Space, run uuid.UUID) int64 {
	t.Helper()
	jobs, err := worker.NewInserter(a.database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	queued, err := jobs.Insert(context.Background(), workflows.RunArgs{SpaceID: space.Id, RunID: run}, nil)
	if err != nil {
		t.Fatal(err)
	}
	return queued.Job.ID
}

// texts returns the column of the rows a statement reads, as the owner of the tables.
func (a *app) texts(t *testing.T, statement string, args ...any) []string {
	t.Helper()
	rows, err := a.Owner(t).Query(context.Background(), statement, args...)
	if err != nil {
		t.Fatalf("%s: %v", statement, err)
	}
	found, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatalf("%s: %v", statement, err)
	}
	return found
}

// text returns the one value a statement reads, as the owner of the tables.
func (a *app) text(t *testing.T, statement string, args ...any) string {
	t.Helper()
	found := a.texts(t, statement, args...)
	if len(found) != 1 {
		t.Fatalf("%s: %d rows, want one", statement, len(found))
	}
	return found[0]
}

// jobDone waits until a job has completed.
func (a *app) jobDone(t *testing.T, job int64) {
	t.Helper()
	eventually(t, "the job to complete", func() bool {
		return a.count(t, "select count(*) from river.river_job where id = $1 and state = 'completed'", job) == 1
	})
}

// A delay makes the run wait, says until when, counts toward the caps, and goes on at its time with the job queued
// for it; a job that is not the one the run names does nothing, and the one it names, run twice, goes on once.
func TestADelayWaitsAndGoesOnAtItsTime(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	later := a.running(t, ada, acme, general.Id, "Later", object{"steps": []object{
		sendStep("before the wait", nil), delayStep(1, "days"), sendStep("after the wait", nil),
	}})
	run := a.start(t, mia, acme, general.Id, later.Id)
	waiting, job := a.delayed(t, ada, acme, run)
	if left := time.Until(*waiting.WaitingUntil); left < 23*time.Hour || left > 25*time.Hour {
		t.Errorf("the run waits %v, want a day", left)
	}
	// The job is in the queue of the runs, due when the wait ends, and the history names the same moment.
	if n := a.count(t, `select count(*) from river.river_job where id = $1 and kind = 'workflow_run' and queue = 'workflows'
		and state = 'scheduled' and scheduled_at = $2`, job, *waiting.WaitingUntil); n != 1 {
		t.Error("no job of the runs is queued for the end of the wait")
	}
	if len(waiting.Steps) != 1 || waiting.Steps[0].Outcome != "succeeded" {
		t.Errorf("steps while waiting = %+v, want the one before the delay", waiting.Steps)
	}
	listed := into[openapi.WorkflowRunList](t, a.call(t, ada, http.MethodGet, workflowPath(acme, later.Id, "/runs?state=waiting"), nil), http.StatusOK)
	if len(listed.Items) != 1 || listed.Items[0].WaitingUntil == nil || !listed.Items[0].WaitingUntil.Equal(*waiting.WaitingUntil) {
		t.Errorf("history of waiting runs = %+v", listed.Items)
	}
	// A waiting run has not ended: it counts toward the caps.
	a.plant(t, acme, later.Id, general.Id, workflows.MaxUnfinishedRunsPerWorkflow-1)
	if got := a.startRun(t, mia, acme, general.Id, later.Id); !got.failed(t, http.StatusTooManyRequests, "rate_limited") {
		t.Errorf("start beyond the cap with a waiting run: status %d, body %q", got.status, got.body)
	}
	a.sql(t, "delete from workflow_runs where workflow_id = $1 and id <> $2", later.Id, run.Id)

	// A job the run does not name goes on with nothing.
	other := a.queueRun(t, acme, run.Id)
	a.jobDone(t, other)
	if still := into[openapi.WorkflowRunDetail](t, a.call(t, ada, http.MethodGet, workflowPath(acme, later.Id, "/runs/", run.Id.String()), nil), http.StatusOK); still.State != "waiting" {
		t.Errorf("a job the run does not name moved it on: %+v", still)
	}

	a.timeIsUp(t, job)
	done := a.ended(t, ada, acme, run)
	if done.State != "succeeded" || done.WaitingUntil != nil || len(done.Steps) != 3 {
		t.Fatalf("run after the wait = %+v", done)
	}
	if done.Steps[1].Type != "delay" || done.Steps[1].Outcome != "succeeded" || done.Steps[1].At.Before(waiting.Steps[0].At) {
		t.Errorf("the delay in the history = %+v", done.Steps[1])
	}
	if got := a.last(t, mia, acme, general.Id); got.Body != "after the wait" {
		t.Errorf("after the wait the channel got %q", got.Body)
	}
	// The job it named comes again: the run is past the delay, and nothing is sent twice.
	a.sql(t, "update river.river_job set state = 'available', scheduled_at = now(), finalized_at = null where id = $1", job)
	a.jobDone(t, job)
	if n := a.count(t, "select count(*) from messages where body = 'after the wait'"); n != 1 {
		t.Errorf("%d messages after the wait, want one", n)
	}
	if n := a.count(t, "select count(*) from workflow_run_steps where run_id = $1", run.Id); n != 3 {
		t.Errorf("%d steps noted, want three", n)
	}
}

// Cancelling a waiting run, and removing its workflow, take back the job queued for the end of its wait.
func TestCancellingAWaitingRunTakesBackItsJob(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	later := a.running(t, ada, acme, general.Id, "Later", object{"steps": []object{delayStep(30, "days"), sendStep("never", nil)}})

	cancelled := a.start(t, ada, acme, general.Id, later.Id)
	_, job := a.delayed(t, ada, acme, cancelled)
	detail := into[openapi.WorkflowRunDetail](t, a.call(t, ada, http.MethodPut, workflowPath(acme, later.Id, "/runs/", cancelled.Id.String(), "/cancellation"), nil), http.StatusOK)
	if detail.State != "cancelled" || detail.WaitingUntil != nil {
		t.Errorf("cancelled run = %+v", detail)
	}
	if n := a.count(t, "select count(*) from river.river_job where id = $1", job); n != 0 {
		t.Error("cancelling left the job of the wait in the queue")
	}

	removed := a.start(t, ada, acme, general.Id, later.Id)
	_, job = a.delayed(t, ada, acme, removed)
	if got := a.call(t, ada, http.MethodDelete, workflowPath(acme, later.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from river.river_job where id = $1", job); n != 0 {
		t.Error("removing the workflow left the job of the wait in the queue")
	}
	if n := a.count(t, "select count(*) from workflow_runs where id = $1 and state = 'cancelled' and waiting_until is null", removed.Id); n != 1 {
		t.Error("removing the workflow did not cancel the waiting run")
	}
	if n := a.count(t, "select count(*) from messages where body = 'never'"); n != 0 {
		t.Error("a cancelled run went on")
	}
}

// What applies after the wait is what stands then: an archived channel and a bot taken out of it fail the run as they
// would at once.
func TestAfterTheWaitWhatStandsThenApplies(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	closing := a.channel(t, ada, acme, "closing", nil)
	leaving := a.channel(t, ada, acme, "leaving", nil)
	steps := object{"steps": []object{delayStep(1, "hours"), sendStep("after the wait", nil)}}
	archived := a.running(t, ada, acme, closing.Id, "Archived", steps)
	outside := a.running(t, ada, acme, leaving.Id, "Outside", object{"steps": []object{delayStep(1, "hours"), sendStep("after the wait", nil)}})
	first := a.start(t, ada, acme, closing.Id, archived.Id)
	second := a.start(t, ada, acme, leaving.Id, outside.Id)
	_, firstJob := a.delayed(t, ada, acme, first)
	_, secondJob := a.delayed(t, ada, acme, second)

	if got := a.patchChannel(t, ada, acme, a.conversation(t, ada, acme, closing.Id), object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, conversationMemberPath(acme, leaving.Id, outside.Bot.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("take the bot out: status %d, body %q", got.status, got.body)
	}
	a.timeIsUp(t, firstJob)
	a.timeIsUp(t, secondJob)
	for _, test := range []struct {
		run  openapi.WorkflowRun
		want openapi.WorkflowRunFailure
	}{{first, openapi.WorkflowRunFailureArchived}, {second, openapi.WorkflowRunFailureNoAccess}} {
		done := a.ended(t, ada, acme, test.run)
		if done.State != "failed" || done.Failure == nil || *done.Failure != test.want || len(done.Steps) != 2 || done.Steps[1].Outcome != "failed" {
			t.Errorf("run after the wait = %+v, want failed at its second step with %s", done, test.want)
		}
	}
	if n := a.count(t, "select count(*) from messages where body = 'after the wait'"); n != 0 {
		t.Errorf("%d messages went out after the wait", n)
	}
}

// A condition goes on only if all of its comparisons hold; one that does not hold stops the run, which is no failure
// and counts for nothing.
func TestAConditionStopsARunThatDoesNotMeetIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	lead := a.mainMember(t, ada, acme)
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	check := conditionStep(
		object{"variable": "trigger.member", "operator": "is", "memberId": lead},
		object{"variable": "trigger.channel", "operator": "is", "conversationId": general.Id},
		object{"variable": "workflow.name", "operator": "starts_with", "value": "ONLY"},
	)
	only := a.running(t, ada, acme, general.Id, "Only the lead", object{"steps": []object{check, sendStep("the lead asked", nil)}})
	a.sql(t, "update workflows set failed_runs = 7 where id = $1", only.Id)

	stopped := a.ended(t, ada, acme, a.start(t, mia, acme, general.Id, only.Id))
	if stopped.State != "stopped" || stopped.Failure != nil || stopped.FailedStepId != nil || stopped.StoppedStepId == nil ||
		stopped.StoppedStepId.String() != check["id"] {
		t.Fatalf("run of somebody else = %+v", stopped)
	}
	if len(stopped.Steps) != 1 || stopped.Steps[0].Outcome != "stopped" || stopped.Steps[0].Type != "condition" || stopped.Steps[0].Failure != nil {
		t.Errorf("steps of the stopped run = %+v", stopped.Steps)
	}
	if n := a.count(t, "select failed_runs from workflows where id = $1", only.Id); n != 7 {
		t.Errorf("failed runs in a row = %d after a stopped run, want them unchanged", n)
	}
	listed := into[openapi.WorkflowRunList](t, a.call(t, ada, http.MethodGet, workflowPath(acme, only.Id, "/runs?state=stopped"), nil), http.StatusOK)
	if len(listed.Items) != 1 || listed.Items[0].StoppedStepId == nil {
		t.Errorf("history of stopped runs = %+v", listed.Items)
	}

	done := a.ended(t, ada, acme, a.start(t, ada, acme, general.Id, only.Id))
	if done.State != "succeeded" || done.StoppedStepId != nil || len(done.Steps) != 2 {
		t.Errorf("run of the lead = %+v", done)
	}
	if n := a.count(t, "select count(*) from messages where body = 'the lead asked'"); n != 1 {
		t.Errorf("%d messages of the lead's run, want one", n)
	}
}

// The text of a message is compared without regard to case as it stands when the step runs: once the message is
// deleted it is empty.
func TestAConditionReadsTheTextOfTheMessageWhenItRuns(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	urgent := a.running(t, ada, acme, general.Id, "Urgent", object{
		"trigger": keywords(false, "request"),
		"steps": []object{
			conditionStep(object{"variable": "trigger.message.text", "operator": "contains", "value": "URGENT"}),
			sendStep("on it", object{"kind": "thread"}),
		},
	})
	gone := a.running(t, ada, acme, general.Id, "Gone", object{
		"trigger": keywords(false, "withdrawn"),
		"steps": []object{
			delayStep(1, "minutes"),
			conditionStep(object{"variable": "trigger.message.text", "operator": "is_empty"}),
			sendStep("the request was withdrawn", nil),
		},
	})

	a.say(t, mia, acme, general.Id, "a request, urgent please")
	a.say(t, mia, acme, general.Id, "a request for later")
	withdrawn := a.say(t, mia, acme, general.Id, "withdrawn soon")
	var run uuid.UUID
	eventually(t, "the run of the withdrawn message", func() bool {
		return a.count(t, "select count(*) from workflow_runs where workflow_id = $1 and state = 'waiting'", gone.Id) == 1
	})
	run = uuid.MustParse(a.text(t, "select id::text from workflow_runs where workflow_id = $1", gone.Id))
	if got := a.call(t, mia, http.MethodDelete, messagePath(acme, general.Id, withdrawn.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	a.timeIsUp(t, int64(a.count(t, "select job_id from workflow_runs where id = $1", run)))
	// Until every job is done: the events of the first two messages may still be starting their runs.
	a.workflowsDone(t)
	states := map[string]int{}
	for _, state := range a.texts(t, "select state from workflow_runs where workflow_id = $1", urgent.Id) {
		states[state]++
	}
	if states["succeeded"] != 1 || states["stopped"] != 1 {
		t.Errorf("runs of the condition on the text = %v, want one succeeded and one stopped", states)
	}
	if n := a.count(t, "select count(*) from workflow_runs where workflow_id = $1 and state = 'succeeded'", gone.Id); n != 1 {
		t.Error("the text of a deleted message is not empty for a condition")
	}
}

// The bot reacts to the message that started the run, also twice with the same emoji; its reaction starts no
// workflow. A message deleted by then fails the run with message_gone.
func TestAWorkflowReactsToTheMessageThatStartedIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	seen := a.running(t, ada, acme, general.Id, "Seen", object{
		"trigger": keywords(false, "ticket"),
		"steps":   []object{reactStep("👀"), reactStep("👀"), sendStep("noted", object{"kind": "thread"})},
	})
	// A workflow that starts on that emoji: a reaction of a bot starts nothing.
	echo := a.running(t, ada, acme, general.Id, "Echo", object{"trigger": object{"kind": "reaction_added", "emoji": "👀"}})
	slow := a.running(t, ada, acme, general.Id, "Slow", object{
		"trigger": keywords(false, "takes long"),
		"steps":   []object{delayStep(5, "minutes"), reactStep("✅")},
	})

	said := a.say(t, mia, acme, general.Id, "a new ticket for the printer")
	eventually(t, "the run that reacts", func() bool {
		return a.count(t, "select count(*) from workflow_runs where workflow_id = $1 and state = 'succeeded'", seen.Id) == 1
	})
	if n := a.count(t, "select count(*) from reactions where message_id = $1 and member_id = $2 and emoji = '👀'", said.Id, seen.Bot.Id); n != 1 {
		t.Errorf("the bot reacted %d times, want once", n)
	}
	if steps := a.texts(t, "select outcome from workflow_run_steps s join workflow_runs r on r.id = s.run_id where r.workflow_id = $1 order by ordinal", seen.Id); !slices.Equal(steps, []string{"succeeded", "succeeded", "succeeded"}) {
		t.Errorf("steps of the run = %v", steps)
	}
	a.workflowsDone(t)
	if n := a.runsOf(t, echo.Id); n != 0 {
		t.Errorf("the reaction of the bot started %d runs", n)
	}

	late := a.say(t, mia, acme, general.Id, "this takes long")
	eventually(t, "the run that waits before it reacts", func() bool {
		return a.count(t, "select count(*) from workflow_runs where workflow_id = $1 and state = 'waiting'", slow.Id) == 1
	})
	if got := a.call(t, mia, http.MethodDelete, messagePath(acme, general.Id, late.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	a.timeIsUp(t, int64(a.count(t, "select job_id from workflow_runs where workflow_id = $1", slow.Id)))
	eventually(t, "the run to fail", func() bool {
		return a.count(t, "select count(*) from workflow_runs where workflow_id = $1 and state = 'failed' and failure = 'message_gone'", slow.Id) == 1
	})
	if n := a.count(t, "select failed_runs from workflows where id = $1", slow.Id); n != 1 {
		t.Errorf("failed runs in a row = %d, want the one", n)
	}
}

// Publishing a step that reacts needs a trigger with a message; a draft may have it under any trigger.
func TestAStepThatReactsNeedsATriggerWithAMessage(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	for _, trigger := range []object{{"kind": "manual"}, {"kind": "member_joined"}} {
		draft := a.workflow(t, ada, acme, "React "+trigger["kind"].(string), object{"trigger": trigger, "steps": []object{reactStep("👀")}})
		got := a.call(t, ada, http.MethodPut, workflowPath(acme, draft.Id, "/publication"), nil)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"steps[0].type: invalid"}) {
			t.Errorf("publishing a reaction under %s: status %d, body %q", trigger["kind"], got.status, got.body)
		}
	}
}

// The bot adds whoever a variable holds or a member it names to the run's channel or another one; somebody in it
// already is no error, somebody who left the Space fails the run.
func TestAWorkflowAddsSomebodyToAChannel(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia, ben, cy := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "ben"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	bens := a.join(t, ada, acme, ben, "member")
	cys := a.join(t, ada, acme, cy, "member")
	desk := a.channel(t, ada, acme, "desk", nil)
	requests := a.channel(t, ada, acme, "requests", object{"private": true})
	if requests.Kind != openapi.Private {
		t.Fatalf("the channel to add to is %s, want private", requests.Kind)
	}
	bring := a.running(t, ada, acme, desk.Id, "Bring", object{"steps": []object{
		addStep(object{"kind": "variable", "variable": "trigger.member"}, object{"kind": "channel", "conversationId": requests.Id}),
		addStep(object{"kind": "member", "memberId": bens.Id}, object{"kind": "run_channel"}),
	}})
	if !a.inChannel(t, requests.Id, bring.Bot.Id) {
		t.Fatal("publishing did not let the bot into the channel it adds to")
	}
	a.joinChannel(t, mia, acme, desk.Id, a.mainMember(t, mia, acme))
	first := a.ended(t, ada, acme, a.start(t, mia, acme, desk.Id, bring.Id))
	if first.State != "succeeded" || len(first.Steps) != 2 {
		t.Fatalf("run = %+v", first)
	}
	if !a.inChannel(t, requests.Id, a.mainMember(t, mia, acme)) || !a.inChannel(t, desk.Id, bens.Id) {
		t.Error("the run did not add the two")
	}
	// Somebody who is in the channel already is no error.
	if again := a.ended(t, ada, acme, a.start(t, mia, acme, desk.Id, bring.Id)); again.State != "succeeded" {
		t.Errorf("run with both in the channels already = %+v", again)
	}

	// Somebody who left the Space fails the run with recipient_gone.
	leaver := a.running(t, ada, acme, desk.Id, "Leaver", object{"botId": bring.Bot.Id, "steps": []object{
		addStep(object{"kind": "member", "memberId": cys.Id}, object{"kind": "channel", "conversationId": requests.Id}),
	}})
	run := a.start(t, ada, acme, desk.Id, leaver.Id)
	if done := a.ended(t, ada, acme, run); done.State != "succeeded" {
		t.Fatalf("run while the member is there = %+v", done)
	}
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, cys.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	failed := a.ended(t, ada, acme, a.start(t, ada, acme, desk.Id, leaver.Id))
	if failed.State != "failed" || failed.Failure == nil || *failed.Failure != openapi.WorkflowRunFailureRecipientGone {
		t.Errorf("adding somebody who left = %+v", failed)
	}
}

// Whoever publishes lets the bot into the channel a step adds to, under the rule of every other channel in a step: a
// member who may not add others there may not publish, and a channel of another Space is none.
func TestPublishingAStepThatAddsChecksTheChannel(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, uma := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "uma")
	acme := a.space(t, ada, "acme")
	mias := a.join(t, ada, acme, mia, "member")
	a.spaceSettings(t, ada, acme, object{"membersMayManageBots": true})
	general := a.mainChannel(t, ada, acme)
	news := a.channel(t, ada, acme, "news", nil)
	globex := a.space(t, uma, "globex")
	theirs := a.channel(t, uma, globex, "theirs", nil)
	stranger := a.mainMember(t, uma, globex)

	add := a.workflow(t, mia, acme, "Add", object{"steps": []object{
		addStep(object{"kind": "variable", "variable": "trigger.member"}, object{"kind": "channel", "conversationId": news.Id}),
	}})
	if got := a.call(t, mia, http.MethodPut, workflowPath(acme, add.Id, "/publication"), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("publishing by a member who may not add others to the channel: status %d, body %q", got.status, got.body)
	}
	if a.inChannel(t, news.Id, add.Bot.Id) {
		t.Error("a refused publication let the bot in")
	}
	a.publish(t, ada, acme, add.Id)

	elsewhere := a.workflow(t, ada, acme, "Elsewhere", object{"steps": []object{
		addStep(object{"kind": "member", "memberId": stranger}, object{"kind": "channel", "conversationId": theirs.Id}),
		conditionStep(
			object{"variable": "trigger.member", "operator": "is", "memberId": stranger},
			object{"variable": "trigger.channel", "operator": "is", "conversationId": theirs.Id},
		),
	}})
	got := a.call(t, ada, http.MethodPut, workflowPath(acme, elsewhere.Id, "/publication"), nil)
	want := []string{"steps[0].member.memberId: invalid", "steps[0].channel.conversationId: invalid", "steps[1].conditions[0].memberId: invalid", "steps[1].conditions[1].conversationId: invalid"}
	if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), want) {
		t.Errorf("publishing with a channel and a member of another Space: status %d, body %q", got.status, got.body)
	}
	// A direct message is no channel to compare with, also one whoever publishes belongs to.
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{mias.Id}}), http.StatusCreated)
	private := a.workflow(t, ada, acme, "Private", object{"steps": []object{
		conditionStep(object{"variable": "trigger.channel", "operator": "is", "conversationId": direct.Id}),
	}})
	got = a.call(t, ada, http.MethodPut, workflowPath(acme, private.Id, "/publication"), nil)
	if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"steps[0].conditions[0].conversationId: invalid"}) {
		t.Errorf("publishing a comparison with a direct message: status %d, body %q", got.status, got.body)
	}
	// A condition only compares with a channel: the bot joins none it names.
	compare := a.running(t, ada, acme, general.Id, "Compare", object{"steps": []object{
		conditionStep(object{"variable": "trigger.channel", "operator": "is_not", "conversationId": news.Id}),
	}})
	if a.inChannel(t, news.Id, compare.Bot.Id) {
		t.Error("a channel a condition compares with let the bot in")
	}
}

// A workflow that adds whoever joins A to B, and one in B that adds whoever joins to A, each run once: somebody who
// is in a channel already does not join it again.
func TestWorkflowsThatAddEachOtherEndByThemselves(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, ben := a.person(t, "ada"), a.person(t, "ben")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, ben, "member")
	first := a.channel(t, ada, acme, "first", nil)
	second := a.channel(t, ada, acme, "second", nil)
	joins := object{"kind": "member_joined"}
	whoever := object{"kind": "variable", "variable": "trigger.member"}
	toSecond := a.running(t, ada, acme, first.Id, "To second", object{"trigger": joins, "steps": []object{
		addStep(whoever, object{"kind": "channel", "conversationId": second.Id}),
	}})
	toFirst := a.running(t, ada, acme, second.Id, "To first", object{"trigger": joins, "steps": []object{
		addStep(whoever, object{"kind": "channel", "conversationId": first.Id}),
	}})
	bens := a.mainMember(t, ben, acme)
	a.joinChannel(t, ben, acme, first.Id, bens)
	eventually(t, "both workflows to have run", func() bool {
		return a.count(t, "select count(*) from workflow_runs where state = 'succeeded'") == 2
	})
	a.workflowsDone(t)
	if a.runsOf(t, toSecond.Id) != 1 || a.runsOf(t, toFirst.Id) != 1 {
		t.Errorf("runs: %d to second, %d to first, want one each", a.runsOf(t, toSecond.Id), a.runsOf(t, toFirst.Id))
	}
	if !a.inChannel(t, second.Id, bens) {
		t.Error("the first workflow did not add the person to the second channel")
	}
}

// A bot adds no guest and not itself: only whoever manages the Space adds a guest (docs/specification.md 3.3), and the
// bot joins a channel only when somebody lets it in. Publishing refuses either as the member a step names, and a run
// whose variable holds one fails with invalid and adds nobody (3.25).
func TestAWorkflowAddsNoGuestAndNotItsOwnBot(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, gus := a.person(t, "ada"), a.person(t, "gus")
	acme := a.space(t, ada, "acme")
	desk := a.channel(t, ada, acme, "desk", nil)
	requests := a.channel(t, ada, acme, "requests", nil)
	whoever := object{"kind": "variable", "variable": "trigger.member"}
	toRequests := object{"kind": "channel", "conversationId": requests.Id}
	welcome := a.running(t, ada, acme, desk.Id, "Welcome", object{
		"trigger": object{"kind": "member_joined"}, "steps": []object{addStep(whoever, toRequests)},
	})

	// A guest joins the channel of the invitation: the run that would add them elsewhere fails, and they stay out.
	guest := a.guest(t, ada, acme, gus, desk.Id)
	eventually(t, "the run for the guest to end", func() bool {
		return a.count(t, "select count(*) from workflow_runs where workflow_id = $1 and ended_at is not null", welcome.Id) == 1
	})
	failed := a.text(t, "select state || '/' || coalesce(failure, '') from workflow_runs where workflow_id = $1", welcome.Id)
	if failed != "failed/invalid" {
		t.Errorf("the run that adds a guest ended %s, want failed/invalid", failed)
	}
	if a.inChannel(t, requests.Id, guest.Id) {
		t.Error("the workflow added a guest to a channel")
	}

	// Publishing refuses a guest and the workflow's own bot as the member a step names.
	for name, member := range map[string]uuid.UUID{"a guest": guest.Id, "its own bot": welcome.Bot.Id} {
		named := a.workflow(t, ada, acme, "Named "+name, object{"botId": welcome.Bot.Id, "steps": []object{
			addStep(object{"kind": "member", "memberId": member}, toRequests),
		}})
		got := a.call(t, ada, http.MethodPut, workflowPath(acme, named.Id, "/publication"), nil)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"steps[0].member.memberId: invalid"}) {
			t.Errorf("publishing with %s as the member to add: status %d, body %q", name, got.status, got.body)
		}
	}

	// A variable that holds the bot itself: somebody reacts to a message of the bot, whose author is the bot.
	echo := a.running(t, ada, acme, desk.Id, "Echo", object{
		"botId":   welcome.Bot.Id,
		"trigger": object{"kind": "reaction_added", "emoji": "🎫"},
		"steps":   []object{addStep(object{"kind": "variable", "variable": "trigger.message.author"}, toRequests)},
	})
	say := a.running(t, ada, acme, desk.Id, "Say", object{"botId": welcome.Bot.Id, "steps": []object{sendStep("a ticket of the bot", nil)}})
	a.ended(t, ada, acme, a.start(t, ada, acme, desk.Id, say.Id))
	said := a.last(t, ada, acme, desk.Id)
	if said.Author.Id != welcome.Bot.Id {
		t.Fatalf("the last message is by %v, want the bot", said.Author.Id)
	}
	if got := a.call(t, ada, http.MethodPut, reactionPath(acme, desk.Id, said.Id, "🎫"), nil); got.status >= 300 {
		t.Fatalf("react: status %d, body %q", got.status, got.body)
	}
	eventually(t, "the run that would add the bot to end", func() bool {
		return a.count(t, "select count(*) from workflow_runs where workflow_id = $1 and ended_at is not null", echo.Id) == 1
	})
	// The bot is in #requests since publishing: without the refusal the run would succeed, adding nothing.
	if got := a.text(t, "select state || '/' || coalesce(failure, '') from workflow_runs where workflow_id = $1", echo.Id); got != "failed/invalid" {
		t.Errorf("the run that adds the bot itself ended %s, want failed/invalid", got)
	}
}

// What the issue is done with: a workflow marks a request with a reaction, brings its author into a second channel and
// goes on only if a certain person sent it (#106, docs/specification.md 3.25).
func TestARequestIsMarkedItsAuthorBroughtInAndOnlyTheLeadGoesOn(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	lead := a.mainMember(t, ada, acme)
	mias := a.mainMember(t, mia, acme)
	general := a.mainChannel(t, ada, acme)
	requests := a.channel(t, ada, acme, "requests", object{"private": true})
	triage := a.running(t, ada, acme, general.Id, "Triage", object{
		"trigger": keywords(false, "request"),
		"steps": []object{
			reactStep("👀"),
			addStep(object{"kind": "variable", "variable": "trigger.member"}, object{"kind": "channel", "conversationId": requests.Id}),
			conditionStep(object{"variable": "trigger.member", "operator": "is", "memberId": lead}),
			sendStep("the lead asked, on it", object{"kind": "thread"}),
		},
	})

	asked := a.say(t, mia, acme, general.Id, "a request: a new laptop")
	eventually(t, "the run of the request to end", func() bool {
		return a.count(t, "select count(*) from workflow_runs where workflow_id = $1 and ended_at is not null", triage.Id) == 1
	})
	if got := a.text(t, "select state from workflow_runs where workflow_id = $1", triage.Id); got != "stopped" {
		t.Errorf("the run of somebody else's request ended %s, want stopped", got)
	}
	if n := a.count(t, "select count(*) from reactions where message_id = $1 and member_id = $2 and emoji = '👀'", asked.Id, triage.Bot.Id); n != 1 {
		t.Error("the request is not marked with the bot's reaction")
	}
	if !a.inChannel(t, requests.Id, mias) {
		t.Error("the author of the request was not brought into the second channel")
	}
	if n := a.count(t, "select count(*) from messages where body = 'the lead asked, on it'"); n != 0 {
		t.Error("the run went on for somebody else's request")
	}

	a.say(t, ada, acme, general.Id, "another request, from the lead")
	eventually(t, "the run of the lead's request to end", func() bool {
		return a.count(t, "select count(*) from workflow_runs where workflow_id = $1 and state = 'succeeded'", triage.Id) == 1
	})
	if n := a.count(t, "select count(*) from messages where body = 'the lead asked, on it'"); n != 1 {
		t.Errorf("%d answers to the lead's request, want one", n)
	}
}
