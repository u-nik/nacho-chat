//go:build integration

package api_test

import (
	"encoding/json"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/workflows"
)

// Workflows another release stored: one with higher limits, and a later one with kinds this version does not know
// (docs/specification.md 3.25).

// rewrite puts another trigger and other steps into the row of a workflow, past every check, as another release would
// have stored them. nil leaves what is there.
func (a *app) rewrite(t *testing.T, workflow uuid.UUID, trigger object, steps []object) {
	t.Helper()
	encode := func(value any) string {
		raw, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		return string(raw)
	}
	if trigger != nil {
		a.sql(t, "update workflows set trigger = $2::text::jsonb where id = $1", workflow, encode(trigger))
	}
	if steps != nil {
		a.sql(t, "update workflows set steps = $2::text::jsonb where id = $1", workflow, encode(steps))
	}
}

// rowOf is everything the database holds of a workflow, to see that nothing changed it.
func (a *app) rowOf(t *testing.T, workflow uuid.UUID) string {
	t.Helper()
	return a.text(t, "select to_jsonb(workflows)::text from workflows where id = $1", workflow)
}

// several makes one thing more than a limit allows.
func several[T any](limit int, of func(i int) T) []T {
	made := make([]T, limit+1)
	for i := range made {
		made[i] = of(i)
	}
	return made
}

// inBranches puts a step into the first branch of as many step branches as levels says, one in the other.
func inBranches(levels int, step object) object {
	for range levels {
		step = branchStep(nil, branchOf("A", always, step), branchOf("B", always))
	}
	return step
}

// tooLong is a text one character longer than a limit allows.
func tooLong(limit int) string { return strings.Repeat("a", limit+1) }

// A release lowers a limit. A workflow published before it that is above the limit by now runs on, to its end or until
// it waits, as every other; the API shows all of it, and saving it anew says what has to change and changes nothing.
func TestAWorkflowAboveALimitOfTodayRunsOn(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	lead := a.mainMember(t, ada, acme)
	receiver := a.requestReceiver(t)
	lastOutput := "o" + strconv.Itoa(workflows.MaxWebRequestOutputs)
	receiver.answers(http.StatusOK, `{"`+lastOutput+`":"the last"}`)
	bot := a.bot(t, ada, acme, "Older")
	goesOn := func(int) object { return object{"id": uuid.NewString(), "type": "condition", "conditions": always} }
	fields := func(count int) []object {
		return several(count, func(i int) object { return formField("f"+strconv.Itoa(i), "text", nil) })
	}
	elsewhere := object{"to": object{"kind": "run_channel"}}
	// Opened here, the connection past the checks outlives the first subtest.
	a.Owner(t)

	for name, test := range map[string]struct {
		steps []object
		// refused is what saving the workflow anew names, answers what a start hands over, state how the run goes, and
		// says what the bot posted last, if it says anything.
		refused string
		answers object
		state   string
		says    string
	}{
		"steps": {
			steps:   append(several(workflows.MaxStepsPerWorkflow, goesOn), sendStep("After all steps", nil)),
			refused: "steps: too_long", state: "succeeded", says: "After all steps",
		},
		"web request steps": {
			steps: append(several(workflows.MaxWebRequestStepsPerWorkflow, func(i int) object {
				return requestStep(receiver.url, object{"key": "call" + strconv.Itoa(i)})
			}), sendStep("After all calls", nil)),
			refused: "steps: too_long", state: "succeeded", says: "After all calls",
		},
		"levels of branches": {
			steps:   []object{inBranches(workflows.MaxBranchLevels+1, sendStep("Deep down", nil))},
			refused: "steps[0]" + strings.Repeat(".branches[0].steps[0]", workflows.MaxBranchLevels) + ".type: invalid", state: "succeeded", says: "Deep down",
		},
		"branches": {
			steps: []object{branchStep([]object{sendStep("None of them", nil)}, several(workflows.MaxBranchesPerStep, func(i int) object {
				return branchOf("B"+strconv.Itoa(i), is("trigger.member", bot.Id))
			})...)},
			refused: "steps[0].branches: too_long", state: "succeeded", says: "None of them",
		},
		"comparisons": {
			steps: []object{{"id": uuid.NewString(), "type": "condition", "conditions": several(workflows.MaxConditionsPerStep, func(int) object {
				return always[0]
			})}, sendStep("All of them hold", nil)},
			refused: "steps[0].conditions: too_long", state: "succeeded", says: "All of them hold",
		},
		"a value to compare with": {
			steps: []object{{"id": uuid.NewString(), "type": "condition", "conditions": []object{
				{"variable": "workflow.name", "operator": "not_equals", "value": tooLong(workflows.MaxComparisonValueLength)},
			}}, sendStep("Not equal", nil)},
			refused: "steps[0].conditions[0].value: too_long", state: "succeeded", says: "Not equal",
		},
		"a wait": {
			steps:   []object{{"id": uuid.NewString(), "type": "delay", "amount": workflows.MaxDelayDays + 1, "unit": "days"}},
			refused: "steps[0].amount: invalid", state: "waiting",
		},
		"buttons": {
			steps:   []object{askStep("ask", "Which one?", nil, several(chat.MaxButtonsPerMessage, func(i int) string { return "B" + strconv.Itoa(i) }), nil)},
			refused: "steps[0].buttons: too_long", state: "waiting", says: "Which one?",
		},
		"the length of a button": {
			steps:   []object{askStep("ask", "Long?", nil, []string{tooLong(chat.MaxButtonLabelLength)}, nil)},
			refused: "steps[0].buttons[0].label: too_long", state: "waiting", says: "Long?",
		},
		"the hours of buttons": {
			steps:   []object{askStep("ask", "Until when?", nil, []string{"Yes"}, object{"expiresInHours": chat.ButtonsMaxHours + 1})},
			refused: "steps[0].expiresInHours: invalid", state: "waiting", says: "Until when?",
		},
		"who may choose": {
			steps: []object{askStep("ask", "Who?", nil, []string{"Yes"}, object{"choosers": object{
				"kind": "members", "memberIds": append(several(chat.MaxChoosersPerMessage-1, func(int) uuid.UUID { return uuid.New() }), lead),
			}})},
			refused: "steps[0].choosers.memberIds: too_long", state: "waiting", says: "Who?",
		},
		"the key of a step": {
			steps:   []object{askStep(tooLong(workflows.MaxStepKeyLength), "Key?", nil, []string{"Yes"}, nil), sendStep("{{steps."+tooLong(workflows.MaxStepKeyLength)+".button}}", nil)},
			refused: "steps[0].key: too_long", state: "waiting", says: "Key?",
		},
		"fields of a form at the start": {
			steps:   []object{formStep("form", "Many", fields(chat.MaxFormFields), nil), sendStep("{{steps.form.f"+strconv.Itoa(chat.MaxFormFields)+"}}", nil)},
			refused: "steps[0].fields: too_long", answers: object{"f" + strconv.Itoa(chat.MaxFormFields): "The last field"},
			state: "succeeded", says: "The last field",
		},
		"options of a field at the start": {
			steps: []object{formStep("form", "Many", []object{formField("one", "select", object{
				"options": several(chat.MaxFormOptions, func(i int) string { return "o" + strconv.Itoa(i) }),
			})}, nil), sendStep("{{steps.form.one}}", nil)},
			refused: "steps[0].fields[0].options: too_long", answers: object{"one": "o" + strconv.Itoa(chat.MaxFormOptions)},
			state: "succeeded", says: "o" + strconv.Itoa(chat.MaxFormOptions),
		},
		"fields of a form in a message": {
			steps:   []object{sendStep("First", nil), formStep("form", "Many", fields(chat.MaxFormFields), elsewhere)},
			refused: "steps[1].fields: too_long", state: "waiting",
		},
		"the texts of a form in a message": {
			steps: []object{sendStep("First", nil), formStep("form", tooLong(chat.MaxFormTitleLength), []object{
				formField("one", "text", object{"label": tooLong(chat.MaxFormLabelLength), "hint": tooLong(chat.MaxFormHintLength)}),
			}, object{"to": object{"kind": "run_channel"}, "intro": tooLong(chat.MaxFormIntroLength), "buttonLabel": tooLong(chat.MaxButtonLabelLength)})},
			refused: "steps[1].title: too_long", state: "waiting",
		},
		"the fields and answers of a call": {
			steps: []object{requestStep(receiver.url, object{
				"key":     "call",
				"data":    several(workflows.MaxWebRequestDataKeys, func(i int) object { return object{"key": "k" + strconv.Itoa(i), "text": "v"} }),
				"outputs": several(workflows.MaxWebRequestOutputs, func(i int) string { return "o" + strconv.Itoa(i) }),
			}), sendStep("It says {{steps.call."+lastOutput+"}}", nil)},
			refused: "steps[0].data: too_long", state: "succeeded", says: "It says the last",
		},
	} {
		t.Run(name, func(t *testing.T) {
			channel := a.channel(t, ada, acme, "c"+uuid.NewString()[:8], nil)
			// Saved with a call within the limits, so that it has the secret a call is signed with.
			workflow := a.running(t, ada, acme, channel.Id, "Older: "+name, object{"botId": bot.Id, "steps": []object{requestStep(receiver.url, nil)}})
			a.rewrite(t, workflow.Id, nil, test.steps)
			before := a.rowOf(t, workflow.Id)

			read := a.getWorkflow(t, ada, acme, workflow.Id)
			if read.State != openapi.WorkflowStatePublished || read.InactiveReason != nil || !sameSteps(t, read.Steps, test.steps) {
				t.Errorf("the workflow is %s, inactive for %q, with %d steps, want it published with everything it has", read.State, reasonOf(read.InactiveReason), len(read.Steps))
			}
			if listed := a.channelWorkflows(t, ada, acme, channel.Id); len(listed) != 1 || !listed[0].Startable {
				t.Errorf("in the channel: %+v, want it to start", listed)
			}
			// Whoever edits it is told what has to change, and nothing of it is lost meanwhile.
			refused := a.call(t, ada, http.MethodPut, workflowPath(acme, workflow.Id), saved(read, object{"name": "Changed"}), ifMatch(read.Etag))
			if !refused.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Contains(refused.fields(t), test.refused) {
				t.Errorf("saved anew: status %d, fields %v, want %q among them", refused.status, refused.fields(t), test.refused)
			}
			if again := a.call(t, ada, http.MethodPut, workflowPath(acme, workflow.Id, "/publication"), nil); !again.failed(t, http.StatusBadRequest, "invalid_request") ||
				!slices.Contains(again.fields(t), test.refused) {
				t.Errorf("published anew: status %d, fields %v, want %q among them", again.status, again.fields(t), test.refused)
			}
			if after := a.rowOf(t, workflow.Id); after != before {
				t.Errorf("after refused saves the row is\n%.500s\nwas\n%.500s", after, before)
			}

			started := a.startRun(t, ada, acme, channel.Id, workflow.Id)
			if test.answers != nil {
				if !started.failed(t, http.StatusBadRequest, "invalid_request") {
					t.Errorf("started without answers: status %d, body %q", started.status, started.body)
				}
				started = a.startWith(t, ada, acme, channel.Id, workflow.Id, test.answers)
			}
			run := into[openapi.WorkflowRun](t, started, http.StatusCreated)
			var detail openapi.WorkflowRunDetail
			eventually(t, "the run to end or to wait", func() bool {
				detail = into[openapi.WorkflowRunDetail](t, a.call(t, ada, http.MethodGet, workflowPath(acme, workflow.Id, "/runs/", run.Id.String()), nil), http.StatusOK)
				return detail.EndedAt != nil || detail.State == "waiting"
			})
			if detail.State != test.state {
				t.Fatalf("the run is %s with %q, want %s", detail.State, failure(detail), test.state)
			}
			if posted := a.byBot(t, ada, acme, channel.Id, bot.Id); test.says != "" && (len(posted) == 0 || posted[len(posted)-1].Body != test.says) {
				t.Errorf("the bot posted %d messages, want the last to say %q", len(posted), test.says)
			}
			switch name {
			case "a wait":
				if want := time.Duration(workflows.MaxDelayDays+1) * 24 * time.Hour; detail.WaitingUntil == nil || time.Until(*detail.WaitingUntil) < want-time.Hour {
					t.Errorf("waiting until %v, want in %v", detail.WaitingUntil, want)
				}
			case "buttons", "who may choose", "the key of a step":
				message := a.asked(t, ada, acme, channel.Id)
				label := message.Actions.Buttons[len(message.Actions.Buttons)-1].Label
				if chosen := a.choose(t, ada, acme, message, label); chosen.status != http.StatusCreated {
					t.Fatalf("choosing %s: status %d, body %q", label, chosen.status, chosen.body)
				}
				if done := a.ended(t, ada, acme, run); done.State != "succeeded" {
					t.Errorf("after the choice the run is %s with %q", done.State, failure(done))
				}
			case "fields of a form in a message":
				message := a.asked(t, ada, acme, channel.Id)
				if got := a.submit(t, ada, acme, message, object{"f" + strconv.Itoa(chat.MaxFormFields): "x"}); got.status != http.StatusCreated {
					t.Fatalf("filling in the form: status %d, body %q", got.status, got.body)
				}
				if done := a.ended(t, ada, acme, run); done.State != "succeeded" {
					t.Errorf("after the form the run is %s with %q", done.State, failure(done))
				}
			}
		})
	}
	if calls := len(receiver.received()); calls != workflows.MaxWebRequestStepsPerWorkflow+2 {
		t.Errorf("%d calls arrived, want %d", calls, workflows.MaxWebRequestStepsPerWorkflow+2)
	}

	// The same for what starts one: more keywords, and more variables a call hands over.
	posted := a.running(t, ada, acme, general.Id, "Older words", object{"botId": bot.Id, "trigger": keywords(false, "one")})
	a.rewrite(t, posted.Id, keywords(false, several(workflows.MaxTriggerKeywords, func(i int) string { return "word" + strconv.Itoa(i) })...), nil)
	a.say(t, ada, acme, general.Id, "This has word"+strconv.Itoa(workflows.MaxTriggerKeywords)+" in it")
	eventually(t, "the run of the last keyword", func() bool { return a.runsOf(t, posted.Id) == 1 })

	last := "v" + strconv.Itoa(workflows.MaxTriggerVariables)
	called, address := a.hooked(t, ada, acme, general.Id, "Older call", object{"botId": bot.Id, "trigger": fromHook(variable("v0", "text", false))})
	a.rewrite(t, called.Id, fromHook(several(workflows.MaxTriggerVariables, func(i int) object { return variable("v"+strconv.Itoa(i), "text", false) })...),
		[]object{sendStep("Called with {{trigger.data."+last+"}}", nil)})
	if done := a.hookRun(t, ada, acme, called.Id, a.callHook(t, address, object{last: "the last one"})); done.State != "succeeded" {
		t.Errorf("the run of the call is %s with %q", done.State, failure(done))
	}
	if got := a.bodies(t, ada, acme, general.Id); !slices.Contains(got, "Called with the last one") {
		t.Errorf("the channel holds %q", got)
	}
}

// sameSteps reports whether the API shows the steps the row holds, value by value.
func sameSteps(t *testing.T, shown []openapi.WorkflowStep, stored []object) bool {
	t.Helper()
	normal := func(value any) string {
		raw, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		var read any
		if err := json.Unmarshal(raw, &read); err != nil {
			t.Fatal(err)
		}
		if raw, err = json.Marshal(read); err != nil {
			t.Fatal(err)
		}
		return string(raw)
	}
	return normal(shown) == normal(stored)
}

// What protects the running system holds while a workflow runs, whatever a release let somebody save: a run that could
// go beyond it fails before its first step does anything, and says so.
func TestARunBeyondWhatOneMayTakeFails(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	receiver := a.requestReceiver(t)
	bot := a.bot(t, ada, acme, "Older")
	// The limits of a run (maxRunSteps, maxRunRequests, maxRunLevels) are 100, 10 and 4.
	for name, steps := range map[string][]object{
		"steps":              manySteps(101),
		"web request steps":  several(10, func(i int) object { return requestStep(receiver.url, object{"key": "call" + strconv.Itoa(i)}) }),
		"levels of branches": {sendStep("Before", nil), inBranches(5, sendStep("Deep down", nil))},
	} {
		workflow := a.running(t, ada, acme, general.Id, "Too much: "+name, object{"botId": bot.Id})
		a.rewrite(t, workflow.Id, nil, steps)
		done := a.ended(t, ada, acme, a.start(t, ada, acme, general.Id, workflow.Id))
		if done.State != "failed" || failure(done) != string(openapi.WorkflowRunFailureLimitExceeded) || done.FailedStepId == nil || done.FailedStepId.String() != steps[0]["id"] {
			t.Errorf("%s: the run is %s with %q at %v, want it failed at its first step with limit_exceeded", name, done.State, failure(done), done.FailedStepId)
		}
	}
	if posted, calls := a.byBot(t, ada, acme, general.Id, bot.Id), receiver.received(); len(posted) != 0 || len(calls) != 0 {
		t.Errorf("runs that may not run sent %d messages and %d calls", len(posted), len(calls))
	}
}

// A kind of trigger or step only a later release knows, met during a rollout or after going back to this one: the
// workflow shows that it needs a newer version, starts nothing whatever happens, and stays as it is. Once a version
// that knows it reads it, it goes on by itself.
func TestAWorkflowOfALaterReleaseWaitsForItsVersion(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	clock, _, _ := away(time.UTC, 12)
	later := []object{sendStep("Before the loop", nil), {"id": uuid.NewString(), "type": "loop", "times": 3, "steps": manySteps(2)}}

	byHand := a.running(t, ada, acme, general.Id, "By hand", nil)
	onWord := a.running(t, ada, acme, general.Id, "On a word", object{"trigger": keywords(false, "deploy")})
	planned := a.running(t, ada, acme, general.Id, "Planned", object{"trigger": object{"kind": "schedule", "repeat": "daily", "time": clock}})
	outside := a.channel(t, ada, acme, "outside", nil)
	called, address := a.hooked(t, ada, acme, outside.Id, "Called", object{"trigger": fromHook()})
	unknown := a.running(t, ada, acme, general.Id, "Another trigger", nil)
	draft := a.workflow(t, ada, acme, "Draft", nil)
	fine := a.running(t, ada, acme, general.Id, "Fine", object{"trigger": keywords(false, "deploy")})
	known := map[uuid.UUID][]object{}
	all := []openapi.Workflow{byHand, onWord, planned, called, draft}
	for _, workflow := range all {
		var steps []object
		raw, err := json.Marshal(workflow.Steps)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(raw, &steps); err != nil {
			t.Fatal(err)
		}
		known[workflow.Id] = steps
		a.rewrite(t, workflow.Id, nil, later)
	}
	a.rewrite(t, unknown.Id, object{"kind": "form_submitted", "formId": uuid.NewString()}, nil)
	all = append(all, unknown)
	before := map[uuid.UUID]string{}
	for _, workflow := range all {
		before[workflow.Id] = a.rowOf(t, workflow.Id)
	}

	// Everybody who manages it sees why it does not run, with everything it holds.
	listed := into[openapi.WorkflowList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/workflows"), nil), http.StatusOK)
	reasons := map[uuid.UUID]string{}
	for _, workflow := range listed.Items {
		reasons[workflow.Id] = reasonOf(workflow.InactiveReason)
	}
	for _, workflow := range all {
		read := a.getWorkflow(t, ada, acme, workflow.Id)
		if reasons[workflow.Id] != "newer_version" || reasonOf(read.InactiveReason) != "newer_version" || read.State != workflow.State || read.NextRunAt != nil {
			t.Errorf("%s: listed as inactive for %q, read as %+v", workflow.Name, reasons[workflow.Id], read)
		}
		if workflow.Id != unknown.Id && !sameSteps(t, read.Steps, later) {
			t.Errorf("%s does not show the step this version does not know: %+v", workflow.Name, read.Steps)
		}
		if refused := a.call(t, ada, http.MethodPut, workflowPath(acme, workflow.Id), saved(read, object{"name": "Changed"}), ifMatch(read.Etag)); !refused.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s saved: status %d, body %q", workflow.Name, refused.status, refused.body)
		}
	}
	if reasons[fine.Id] != "" {
		t.Errorf("the workflow beside them is inactive for %q", reasons[fine.Id])
	}
	for _, activation := range a.workflowChannels(t, ada, acme, byHand.Id).Items {
		if reasonOf(activation.InactiveReason) != "newer_version" {
			t.Errorf("activation = %+v, want it inactive for newer_version", activation)
		}
	}
	for _, workflow := range a.channelWorkflows(t, ada, acme, general.Id) {
		if workflow.Startable {
			t.Errorf("in the channel %+v, want none to start", workflow)
		}
	}

	// Nothing starts it.
	if got := a.startRun(t, ada, acme, general.Id, byHand.Id); !got.failed(t, http.StatusConflict, "workflow_newer_version") {
		t.Errorf("started by hand: status %d, body %q", got.status, got.body)
	}
	if got := a.hook(t, address, object{}, nil); !got.failed(t, http.StatusServiceUnavailable, "temporarily_unavailable") || got.header.Get("Retry-After") != "300" {
		t.Errorf("called: status %d, Retry-After %q, body %q", got.status, got.header.Get("Retry-After"), got.body)
	}
	// Whatever else keeps it from running comes first: one the system switched off does not promise its caller that
	// another try will do.
	for _, workflow := range []openapi.Workflow{byHand, called} {
		a.sql(t, "update workflows set state = 'disabled', state_reason = 'failing' where id = $1", workflow.Id)
	}
	if got := a.startRun(t, ada, acme, general.Id, byHand.Id); !got.failed(t, http.StatusConflict, "workflow_failing") {
		t.Errorf("switched off and started by hand: status %d, body %q", got.status, got.body)
	}
	if got := a.hook(t, address, object{}, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("switched off and called: status %d, body %q", got.status, got.body)
	}
	for _, workflow := range []openapi.Workflow{byHand, called} {
		a.sql(t, "update workflows set state = 'published', state_reason = null where id = $1", workflow.Id)
	}
	a.sql(t, "update conversations set archived_at = now() where id = $1", outside.Id)
	if got := a.hook(t, address, object{}, nil); !got.failed(t, http.StatusConflict, "conversation_archived") {
		t.Errorf("called in an archived channel: status %d, body %q", got.status, got.body)
	}
	a.sql(t, "update conversations set archived_at = null where id = $1", outside.Id)
	a.say(t, ada, acme, general.Id, "deploy now")
	eventually(t, "the workflow beside them", func() bool { return a.runsOf(t, fine.Id) == 1 })
	a.workflowsDone(t)
	due := a.dueJob(t, planned.Id)
	a.sql(t, "update river.river_job set state = 'available', scheduled_at = now(), attempt = 0 where id = $1", due.id)
	snoozed := func(job int64) bool {
		return a.count(t, `select count(*) from river.river_job where id = $1 and state = 'scheduled' and attempt = 0
			and scheduled_at > now() + interval '4 minutes' and metadata ? 'snoozes'`, job) == 1
	}
	eventually(t, "the job of the schedule to come again", func() bool { return snoozed(due.id) })
	for _, workflow := range all {
		if n := a.runsOf(t, workflow.Id); n != 0 {
			t.Errorf("%s started %d runs", workflow.Name, n)
		}
		if after := a.rowOf(t, workflow.Id); after != before[workflow.Id] {
			t.Errorf("%s: the row is\n%s\nwas\n%s", workflow.Name, after, before[workflow.Id])
		}
	}

	// A version that knows the steps, here the steps this one knows, starts them again without anybody doing anything.
	for id, steps := range known {
		a.rewrite(t, id, nil, steps)
	}
	a.sql(t, "update river.river_job set state = 'available', scheduled_at = now() where id = $1 and state = 'scheduled'", due.id)
	eventually(t, "the run of the schedule", func() bool { return a.runsOf(t, planned.Id) == 1 })
	if done := a.hookRun(t, ada, acme, called.Id, a.callHook(t, address, object{})); done.State != "succeeded" {
		t.Errorf("called again: the run is %s with %q", done.State, failure(done))
	}
	// A call that comes again gets its first run, also when a later release has written the workflow in between.
	key := map[string]string{"Idempotency-Key": "once"}
	first := into[openapi.WorkflowHookStarted](t, a.hook(t, address, object{}, key), http.StatusAccepted)
	a.rewrite(t, called.Id, nil, later)
	if again := into[openapi.WorkflowHookStarted](t, a.hook(t, address, object{}, key), http.StatusAccepted); again.RunId != first.RunId {
		t.Errorf("called again with the same key: run %s, want %s", again.RunId, first.RunId)
	}
	if got := a.hook(t, address, object{}, map[string]string{"Idempotency-Key": "twice"}); !got.failed(t, http.StatusServiceUnavailable, "temporarily_unavailable") {
		t.Errorf("called with another key: status %d, body %q", got.status, got.body)
	}
	if done := a.ended(t, ada, acme, a.start(t, ada, acme, general.Id, byHand.Id)); done.State != "succeeded" {
		t.Errorf("started again: the run is %s with %q", done.State, failure(done))
	}
	if got := a.getWorkflow(t, ada, acme, draft.Id); reasonOf(got.InactiveReason) != "draft" {
		t.Errorf("the draft is inactive for %q", reasonOf(got.InactiveReason))
	}
}

// A run under way that a later release started stays where it is on a pod of this one: its job comes again later, and
// nothing of the run changes or is sent until a version that knows its steps takes it.
func TestARunOfALaterReleaseStaysWhereItIs(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	workflow := a.running(t, ada, acme, general.Id, "Later", object{"steps": []object{sendStep("First", nil), sendStep("Second", nil)}})
	run := a.start(t, ada, acme, general.Id, workflow.Id)
	steps := a.text(t, "select steps::text from workflow_runs where id = $1", run.Id)
	a.sql(t, `update workflow_runs set steps = steps || '[{"id": "0198f0a0-0000-7000-8000-000000000001", "type": "loop"}]' where id = $1`, run.Id)
	held := a.text(t, "select to_jsonb(workflow_runs)::text from workflow_runs where id = $1", run.Id)
	job := int64(a.count(t, "select job_id from workflow_runs where id = $1", run.Id))
	a.startWorker(t)

	eventually(t, "the job of the run to come again", func() bool {
		return a.count(t, `select count(*) from river.river_job where id = $1 and state = 'scheduled' and attempt = 0
			and scheduled_at > now() + interval '4 minutes' and metadata ? 'snoozes'`, job) == 1
	})
	if now := a.text(t, "select to_jsonb(workflow_runs)::text from workflow_runs where id = $1", run.Id); now != held {
		t.Errorf("the run is\n%s\nwas\n%s", now, held)
	}
	if posted := a.byBot(t, ada, acme, general.Id, workflow.Bot.Id); len(posted) != 0 {
		t.Errorf("the run posted %d messages", len(posted))
	}
	a.sql(t, "update workflow_runs set steps = $2::text::jsonb where id = $1", run.Id, steps)
	a.sql(t, "update river.river_job set state = 'available', scheduled_at = now() where id = $1 and state = 'scheduled'", job)
	if done := a.ended(t, ada, acme, run); done.State != "succeeded" || len(done.Steps) != 2 {
		t.Errorf("the run is %s with %q after %d steps, want it succeeded after both", done.State, failure(done), len(done.Steps))
	}
}
