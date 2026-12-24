//go:build integration

package api_test

import (
	"net/http"
	"slices"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/workflows"
)

// The step that takes one of several ways (docs/specification.md 3.25).

// branchStep is a step that takes the first of the branches whose comparisons hold, otherwise the steps of otherwise.
func branchStep(otherwise []object, branches ...object) object {
	if otherwise == nil {
		otherwise = []object{}
	}
	return object{"id": uuid.NewString(), "type": "branch", "branches": branches, "otherwise": otherwise}
}

// branchOf is a branch with its name, its comparisons and its steps.
func branchOf(name string, comparisons []object, steps ...object) object {
	if steps == nil {
		steps = []object{}
	}
	return object{"name": name, "conditions": comparisons, "steps": steps}
}

// is is a comparison that holds while a variable names this member or channel.
func is(variable string, id uuid.UUID) []object {
	field := "memberId"
	if variable == "trigger.channel" {
		field = "conversationId"
	}
	return []object{{"variable": variable, "operator": "is", field: id}}
}

// always is a comparison that holds in every run of a workflow with a name.
var always = []object{{"variable": "workflow.name", "operator": "is_not_empty"}}

// bodies returns the texts of the messages of a conversation, oldest first, as who reads them.
func (a *app) bodies(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID) []string {
	t.Helper()
	var found []string
	for _, message := range a.history(t, who, space, conversation, "") {
		found = append(found, message.Body)
	}
	return found
}

// wayOf returns the way the step with this ID took in a run, and whether the history names one.
func wayOf(detail openapi.WorkflowRunDetail, stepID any) (*openapi.WorkflowRunBranch, bool) {
	for _, executed := range detail.Steps {
		if executed.StepId.String() == stepID {
			return executed.Branch, executed.Branch != nil
		}
	}
	return nil, false
}

// The first branch whose comparisons hold runs, in their order, and a later one that holds as well does not; if none
// holds, otherwise runs. Either way the run goes on with the step after the branch step, and the history says which
// way it took, also for otherwise, and for no other step.
func TestTheFirstBranchThatHoldsRunsAndOtherwiseWhenNoneDoes(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia, ben := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "ben")
	acme := a.space(t, ada, "acme")
	lead := a.mainMember(t, ada, acme)
	a.join(t, ada, acme, mia, "member")
	outsider := a.join(t, ada, acme, ben, "member")
	general := a.mainChannel(t, ada, acme)
	ways := branchStep([]object{sendStep("otherwise", nil)},
		branchOf("Ada", is("trigger.member", lead), sendStep("the way of Ada", nil)),
		branchOf("Not Ben", []object{{"variable": "trigger.member", "operator": "is_not", "memberId": outsider.Id}}, sendStep("the way of all but Ben", nil)),
	)
	routes := a.running(t, ada, acme, general.Id, "Routes", object{"steps": []object{ways, sendStep("after", nil)}})

	for _, test := range []struct {
		who   *person
		sent  []string
		index *int
		name  string
	}{
		{ada, []string{"the way of Ada", "after"}, new(0), "Ada"},
		{mia, []string{"the way of all but Ben", "after"}, new(1), "Not Ben"},
		{ben, []string{"otherwise", "after"}, nil, ""},
	} {
		before := len(a.history(t, ada, acme, general.Id, ""))
		done := a.ended(t, ada, acme, a.start(t, test.who, acme, general.Id, routes.Id))
		if done.State != "succeeded" || len(done.Steps) != 3 {
			t.Fatalf("run of %s = %+v", test.who.name, done)
		}
		if got := a.bodies(t, ada, acme, general.Id)[before:]; !slices.Equal(got, test.sent) {
			t.Errorf("run of %s sent %q, want %q", test.who.name, got, test.sent)
		}
		taken, ok := wayOf(done, ways["id"])
		switch {
		case !ok || done.Steps[0].Type != "branch" || done.Steps[0].Outcome != "succeeded":
			t.Errorf("run of %s: the branch step in the history = %+v", test.who.name, done.Steps[0])
		case test.index == nil && (taken.Kind != openapi.RunBranchOtherwise || taken.Index != nil || taken.Name != nil):
			t.Errorf("run of %s took %+v, want otherwise", test.who.name, taken)
		case test.index != nil && (taken.Kind != openapi.RunBranchTaken || taken.Index == nil || *taken.Index != *test.index || taken.Name == nil || *taken.Name != test.name):
			t.Errorf("run of %s took %+v, want branch %d, %q", test.who.name, taken, *test.index, test.name)
		}
		for _, executed := range done.Steps[1:] {
			if executed.Branch != nil {
				t.Errorf("run of %s: step %s names a way", test.who.name, executed.Type)
			}
		}
	}
	// The run copied its steps: a branch renamed since keeps its name in the history of the runs before.
	ways["branches"] = []object{
		branchOf("Renamed", is("trigger.member", lead), sendStep("the way of Ada", nil)),
		branchOf("Not Ben", always),
	}
	a.save(t, ada, acme, routes, object{"steps": []object{ways, sendStep("after", nil)}})
	listed := into[openapi.WorkflowRunList](t, a.call(t, ada, http.MethodGet, workflowPath(acme, routes.Id, "/runs"), nil), http.StatusOK)
	first := listed.Items[len(listed.Items)-1]
	detail := into[openapi.WorkflowRunDetail](t, a.call(t, ada, http.MethodGet, workflowPath(acme, routes.Id, "/runs/", first.Id.String()), nil), http.StatusOK)
	if taken, ok := wayOf(detail, ways["id"]); !ok || taken.Name == nil || *taken.Name != "Ada" {
		t.Errorf("after renaming, the first run took %+v, want the name it had then", taken)
	}
}

// The branches compare the text of the message that started the run as it stands when the step runs, read once for
// all of them.
func TestTheBranchesReadTheTextOfTheMessage(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	contains := func(text string) []object {
		return []object{{"variable": "trigger.message.text", "operator": "contains", "value": text}}
	}
	a.running(t, ada, acme, general.Id, "Triage", object{
		"trigger": keywords(false, "request"),
		"steps": []object{branchStep([]object{sendStep("some other day", nil)},
			branchOf("Urgent", contains("URGENT"), sendStep("right away", nil)),
			branchOf("Later", contains("later"), sendStep("next week", nil)),
		)},
	})

	for _, test := range []struct{ said, answer string }{
		{"a request, urgent please", "right away"},
		{"a request for later", "next week"},
		{"a request", "some other day"},
	} {
		before := len(a.history(t, ada, acme, general.Id, ""))
		a.say(t, mia, acme, general.Id, test.said)
		a.workflowsDone(t)
		if got := a.bodies(t, ada, acme, general.Id)[before:]; !slices.Equal(got, []string{test.said, test.answer}) {
			t.Errorf("after %q the channel got %q, want the answer %q", test.said, got, test.answer)
		}
	}
}

// The run goes on after the branch step also from an empty otherwise, and a branch step at the end of a workflow ends
// the run there.
func TestTheRunGoesOnAfterAnEmptyWay(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	nobody := []object{{"variable": "workflow.name", "operator": "is_empty"}}
	middle := a.running(t, ada, acme, general.Id, "Middle", object{"steps": []object{
		branchStep(nil, branchOf("Never", nobody, sendStep("never", nil)), branchOf("Never either", nobody)),
		sendStep("after an empty otherwise", nil),
	}})
	if done := a.ended(t, ada, acme, a.start(t, ada, acme, general.Id, middle.Id)); done.State != "succeeded" || len(done.Steps) != 2 {
		t.Fatalf("run = %+v", done)
	}
	end := a.running(t, ada, acme, general.Id, "End", object{"steps": []object{
		sendStep("before", nil), branchStep([]object{sendStep("never", nil)}, branchOf("Empty", always), branchOf("Never", nobody)),
	}})
	if done := a.ended(t, ada, acme, a.start(t, ada, acme, general.Id, end.Id)); done.State != "succeeded" || len(done.Steps) != 2 {
		t.Fatalf("run = %+v", done)
	}
	if got, want := a.bodies(t, ada, acme, general.Id), []string{"after an empty otherwise", "before"}; !slices.Equal(got, want) {
		t.Errorf("the channel got %q, want %q", got, want)
	}
}

// A branch may hold one more branch step, and a run goes into it and out of both; a third level is refused, also in
// a draft. The 50 steps of a workflow count every step in every list.
func TestABranchInABranchAndTheLimits(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	inner := branchStep(nil, branchOf("Inner", always, sendStep("inside both", nil)), branchOf("Other", always))
	outer := branchStep(nil, branchOf("Outer", always, inner, sendStep("after the inner one", nil)), branchOf("Other", always))
	nested := a.running(t, ada, acme, general.Id, "Nested", object{"steps": []object{outer, sendStep("after both", nil)}})
	done := a.ended(t, ada, acme, a.start(t, ada, acme, general.Id, nested.Id))
	if done.State != "succeeded" || len(done.Steps) != 5 {
		t.Fatalf("run = %+v", done)
	}
	if got, want := a.bodies(t, ada, acme, general.Id), []string{"inside both", "after the inner one", "after both"}; !slices.Equal(got, want) {
		t.Errorf("the channel got %q, want %q", got, want)
	}
	if taken, ok := wayOf(done, inner["id"]); !ok || taken.Name == nil || *taken.Name != "Inner" {
		t.Errorf("the inner branch step took %+v", taken)
	}

	draft := a.workflow(t, ada, acme, "Limits", object{"steps": []object{}})
	third := branchStep(nil, branchOf("Third", nil))
	deep := branchStep(nil, branchOf("Outer", nil, branchStep(nil, branchOf("Inner", nil, third))))
	got := a.call(t, ada, http.MethodPut, workflowPath(acme, draft.Id), saved(draft, object{"steps": []object{deep}}), ifMatch(draft.Etag))
	if want := []string{"steps[0].branches[0].steps[0].branches[0].steps[0].type: invalid"}; !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), want) {
		t.Errorf("a third level: status %d, fields %v, want %v", got.status, got.fields(t), want)
	}
	// 50 steps across the lists, the branch step itself included, and one more.
	steps := manySteps(workflows.MaxStepsPerWorkflow - 1)
	spread := branchStep(steps[30:], branchOf("Many", nil, steps[:30]...))
	draft = a.save(t, ada, acme, draft, object{"steps": []object{spread}})
	spread = branchStep(append(steps[30:], sendStep("one too many", nil)), branchOf("Many", nil, steps[:30]...))
	got = a.call(t, ada, http.MethodPut, workflowPath(acme, draft.Id), saved(draft, object{"steps": []object{spread}}), ifMatch(draft.Etag))
	if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"steps: too_long"}) {
		t.Errorf("the 51st step: status %d, fields %v", got.status, got.fields(t))
	}
}

// Publishing checks a branch step: two branches at least, each with a name and comparisons, the members and channels
// they compare with, and the rule for variables: what a step inside a branch provides is not available after it.
func TestPublishingChecksABranch(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, eve := a.person(t, "ada"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	other := a.space(t, eve, "other")
	stranger := a.mainMember(t, eve, other)
	elsewhere := a.mainChannel(t, eve, other)
	draft := a.workflow(t, ada, acme, "Checked", object{"steps": []object{}})
	ask := askStep("inner", "Pick one", nil, []string{"A", "B"}, nil)
	for _, gap := range []struct {
		name   string
		steps  []object
		fields []string
	}{
		{"one branch", []object{branchStep(nil, branchOf("Only", always))}, []string{"steps[0].branches: too_short"}},
		{
			"a branch without a name or comparisons", []object{branchStep(nil, branchOf("", nil), branchOf("Other", always))},
			[]string{"steps[0].branches[0].name: required", "steps[0].branches[0].conditions: required"},
		},
		{
			"a variable from inside a branch after it",
			[]object{branchStep(nil, branchOf("Ask", always, ask), branchOf("Other", always)), sendStep("{{steps.inner.button}}", nil)},
			[]string{"steps[1].text: invalid"},
		},
		{
			"a member and a channel of another Space",
			[]object{branchStep(nil, branchOf("A", always), branchOf("B", append(is("trigger.member", stranger), is("trigger.channel", elsewhere.Id)...)))},
			[]string{"steps[0].branches[1].conditions[0].memberId: invalid", "steps[0].branches[1].conditions[1].conversationId: invalid"},
		},
	} {
		draft = a.save(t, ada, acme, draft, object{"steps": gap.steps})
		got := a.call(t, ada, http.MethodPut, workflowPath(acme, draft.Id, "/publication"), nil)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), gap.fields) {
			t.Errorf("publishing %s: status %d, fields %v, want %v", gap.name, got.status, got.fields(t), gap.fields)
		}
	}
	// Inside the branch, after the step that provides it, the variable is there.
	draft = a.save(t, ada, acme, draft, object{"steps": []object{
		branchStep(nil, branchOf("Ask", always, ask, sendStep("{{steps.inner.button}}", nil)), branchOf("Other", always)),
	}})
	if published := a.publish(t, ada, acme, draft.Id); published.State != openapi.WorkflowStatePublished {
		t.Errorf("published = %+v", published)
	}
}

// A delay and buttons inside a branch: the run waits and goes on in the same branch, also after an attempt of its job
// died; a condition inside a branch stops the whole run.
func TestStepsThatWaitOrStopInsideABranch(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	nobody := []object{{"variable": "workflow.name", "operator": "is_empty"}}

	later := a.running(t, ada, acme, general.Id, "Later", object{"steps": []object{
		branchStep([]object{sendStep("otherwise", nil)},
			branchOf("Never", nobody, sendStep("never", nil)),
			branchOf("Wait", always, delayStep(1, "hours"), sendStep("after the wait in the branch", nil)),
		),
		sendStep("after the branch", nil),
	}})
	run := a.start(t, ada, acme, general.Id, later.Id)
	_, job := a.delayed(t, ada, acme, run)
	// The next attempt dies once while it notes the end of the wait.
	a.sql(t, "create sequence attempts")
	a.sql(t, "grant usage on sequence attempts to nacho_app")
	a.sql(t, `create function die_once() returns trigger language plpgsql as $$
		begin
			if nextval('attempts') = 1 then raise exception 'the attempt dies here'; end if;
			return new;
		end $$`)
	a.sql(t, "create trigger die_once before insert on workflow_run_steps for each row execute function die_once()")
	a.timeIsUp(t, job)
	done := a.ended(t, ada, acme, run)
	a.sql(t, "drop trigger die_once on workflow_run_steps")
	if done.State != "succeeded" || len(done.Steps) != 4 {
		t.Fatalf("run after the wait = %+v", done)
	}
	if n := a.count(t, "select count(*) from river.river_job where id = $1 and attempt = 2 and cardinality(errors) = 1", job); n != 1 {
		t.Error("the job at the end of the wait did not fail once and then go through")
	}
	if got, want := a.bodies(t, ada, acme, general.Id), []string{"after the wait in the branch", "after the branch"}; !slices.Equal(got, want) {
		t.Errorf("after the wait the channel got %q, want %q", got, want)
	}

	asking := a.running(t, ada, acme, general.Id, "Asking", object{"steps": []object{
		branchStep(nil,
			branchOf("Ask", always, askStep("pick", "Pick one", nil, []string{"Approve", "Decline"}, nil), sendStep("picked {{steps.pick.button}}", nil)),
			branchOf("Other", always, sendStep("never", nil)),
		),
		sendStep("asked", nil),
	}})
	run = a.start(t, mia, acme, general.Id, asking.Id)
	a.waiting(t, ada, acme, run)
	asked := a.asked(t, mia, acme, general.Id)
	into[openapi.Message](t, a.choose(t, mia, acme, asked, "Approve"), http.StatusCreated)
	if done := a.ended(t, ada, acme, run); done.State != "succeeded" || len(done.Steps) != 4 {
		t.Fatalf("run after the choice = %+v", done)
	}
	if got := a.bodies(t, ada, acme, general.Id); !slices.Equal(got[len(got)-2:], []string{"picked Approve", "asked"}) {
		t.Errorf("after the choice the channel got %q", got)
	}

	check := conditionStep(nobody...)
	stopping := a.running(t, ada, acme, general.Id, "Stopping", object{"steps": []object{
		branchStep(nil, branchOf("Check", always, check, sendStep("never", nil)), branchOf("Other", always)),
		sendStep("never after", nil),
	}})
	stopped := a.ended(t, ada, acme, a.start(t, ada, acme, general.Id, stopping.Id))
	if stopped.State != "stopped" || stopped.StoppedStepId == nil || stopped.StoppedStepId.String() != check["id"] || len(stopped.Steps) != 2 {
		t.Errorf("run with a condition inside a branch = %+v", stopped)
	}
	if n := a.count(t, "select count(*) from messages where body in ('never', 'never after')"); n != 0 {
		t.Errorf("%d messages after a stop or of a way not taken", n)
	}
}

// Done when (issue #110): a request with "Approve" and "Decline" ends in two different messages, depending on the
// button, and the history says which way each run went.
func TestARequestEndsInTheMessageOfTheButtonChosen(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	chose := func(label string) []object {
		return []object{{"variable": "steps.approval.button", "operator": "equals", "value": label}}
	}
	ways := branchStep(nil,
		branchOf("Approved", chose("Approve"), sendStep("{{trigger.member}}, your request is approved", nil)),
		branchOf("Declined", chose("Decline"), sendStep("{{trigger.member}}, your request is declined", nil)),
	)
	request := a.running(t, ada, acme, general.Id, "Request", object{"steps": []object{
		askStep("approval", "{{trigger.member}} asks for a day off", nil, []string{"Approve", "Decline"}, nil), ways,
	}})
	for _, test := range []struct {
		label, name, ending string
	}{{"Approve", "Approved", "approved"}, {"Decline", "Declined", "declined"}} {
		run := a.start(t, mia, acme, general.Id, request.Id)
		a.waiting(t, ada, acme, run)
		var asked openapi.Message
		eventually(t, "the request of this run", func() bool {
			asked = a.last(t, ada, acme, general.Id)
			return asked.Actions != nil && asked.Actions.State == openapi.ActionsOpen
		})
		into[openapi.Message](t, a.choose(t, ada, acme, asked, test.label), http.StatusCreated)
		done := a.ended(t, ada, acme, run)
		if done.State != "succeeded" || len(done.Steps) != 3 {
			t.Fatalf("run with %s = %+v", test.label, done)
		}
		if got := a.last(t, mia, acme, general.Id); got.Body != "<@"+done.StartedBy.Id.String()+">, your request is "+test.ending {
			t.Errorf("after %s the channel got %q", test.label, got.Body)
		}
		if taken, ok := wayOf(done, ways["id"]); !ok || taken.Name == nil || *taken.Name != test.name {
			t.Errorf("after %s the history names %+v, want %q", test.label, taken, test.name)
		}
	}
}

// A web request step works inside a branch as outside: the run waits for its call, goes on in that branch with what
// the system answered and then after the branch step, and the history notes the way and the status of the call.
func TestAWebRequestRunsInsideABranch(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	lead := a.mainMember(t, ada, acme)
	general := a.mainChannel(t, ada, acme)
	receiver := a.requestReceiver(t)
	receiver.answers(http.StatusOK, `{"id": 7}`)
	ways := branchStep(nil,
		branchOf("Ada", is("trigger.member", lead),
			requestStep(receiver.url, object{"key": "ticket", "outputs": []string{"id"}}),
			sendStep("Ticket {{steps.ticket.id}}", nil),
		),
		branchOf("Anybody", always),
	)
	created, _ := a.withSecret(t, ada, acme, "Tickets", object{"steps": []object{ways, sendStep("after", nil)}})
	a.activate(t, ada, acme, created.Id, general.Id)
	a.publish(t, ada, acme, created.Id)

	before := len(a.history(t, ada, acme, general.Id, ""))
	done := a.ended(t, ada, acme, a.start(t, ada, acme, general.Id, created.Id))
	if done.State != "succeeded" || len(done.Steps) != 4 {
		t.Fatalf("run = %+v", done)
	}
	if got := a.bodies(t, ada, acme, general.Id)[before:]; !slices.Equal(got, []string{"Ticket 7", "after"}) {
		t.Errorf("the run sent %q, want the answer inside the branch, then the step after it", got)
	}
	if n := len(receiver.received()); n != 1 {
		t.Errorf("%d calls, want one", n)
	}
	if taken, ok := wayOf(done, ways["id"]); !ok || taken.Kind != openapi.RunBranchTaken || taken.Name == nil || *taken.Name != "Ada" {
		t.Errorf("the run took %+v, want the branch Ada", taken)
	}
	if call := done.Steps[1]; call.Type != "web_request" || call.Status == nil || *call.Status != http.StatusOK || call.Branch != nil {
		t.Errorf("the call in the history = %+v", call)
	}
}
