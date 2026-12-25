//go:build integration

package api_test

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// askStep is a step that sends buttons with these labels; to is its destination, nil for the channel of the run, and
// extra adds to or replaces what the step says.
func askStep(key, text string, to object, labels []string, extra object) object {
	if to == nil {
		to = object{"kind": "run_channel"}
	}
	buttons := make([]object, 0, len(labels))
	for i, label := range labels {
		style := "plain"
		if i == 0 {
			style = "primary"
		}
		buttons = append(buttons, object{"label": label, "style": style})
	}
	step := object{"id": uuid.NewString(), "type": "send_buttons", "key": key, "to": to, "text": text, "buttons": buttons}
	for name, value := range extra {
		step[name] = value
	}
	return step
}

// buttonOf returns the ID of the button of a message with this label.
func buttonOf(t *testing.T, message openapi.Message, label string) uuid.UUID {
	t.Helper()
	if message.Actions == nil {
		t.Fatalf("message %q carries no buttons", message.Body)
	}
	for _, button := range message.Actions.Buttons {
		if button.Label == label {
			return button.Id
		}
	}
	t.Fatalf("message %q has no button %q", message.Body, label)
	return uuid.Nil
}

// choose chooses the button with this label of a message as who.
func (a *app) choose(t *testing.T, who *person, space openapi.Space, message openapi.Message, label string) answer {
	t.Helper()
	return a.call(t, who, http.MethodPost, messagePath(space, message.ConversationId, message.Id)+"/choices", object{"buttonId": buttonOf(t, message, label)})
}

// waiting waits until a run waits for a choice and returns it as who reads the history.
func (a *app) waiting(t *testing.T, who *person, space openapi.Space, run openapi.WorkflowRun) openapi.WorkflowRunDetail {
	t.Helper()
	var detail openapi.WorkflowRunDetail
	eventually(t, "the run waiting for a choice", func() bool {
		detail = into[openapi.WorkflowRunDetail](t, a.call(t, who, http.MethodGet, workflowPath(space, run.WorkflowId, "/runs/", run.Id.String()), nil), http.StatusOK)
		return detail.State == "waiting" || detail.EndedAt != nil
	})
	if detail.State != "waiting" {
		t.Fatalf("run = %+v, want it waiting", detail)
	}
	return detail
}

// asked waits for the message with buttons of a run in a conversation and returns it as who reads it.
func (a *app) asked(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID) openapi.Message {
	t.Helper()
	var found openapi.Message
	eventually(t, "the message with buttons", func() bool {
		for _, message := range a.history(t, who, space, conversation, "") {
			if message.Actions != nil {
				found = message
				return true
			}
		}
		return false
	})
	return found
}

// actionsOf waits until the buttons of a message are in a state and returns the message as who reads it.
func (a *app) actionsIn(t *testing.T, who *person, space openapi.Space, message openapi.Message, state openapi.MessageActionsState) openapi.Message {
	t.Helper()
	var read openapi.Message
	eventually(t, "the buttons "+string(state), func() bool {
		read = a.message(t, who, space, message.ConversationId, message.Id)
		return read.Actions != nil && read.Actions.State == state
	})
	return read
}

// A workflow posts a request with two buttons, one of the named people chooses, everybody in the channel sees who
// chose what, and the run goes on with that choice (docs/specification.md 3.7, 3.25).
func TestAWorkflowAsksAndGoesOnWithTheChoice(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	l := a.startRealtime(t)
	ada, mia, ben := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "ben")
	acme := a.space(t, ada, "acme")
	starter := a.join(t, ada, acme, mia, "member")
	approver := a.join(t, ada, acme, ben, "member")
	general := a.mainChannel(t, ada, acme)
	days := a.running(t, ada, acme, general.Id, "Days off", object{"emoji": "🌴", "steps": []object{
		askStep("approval", "{{trigger.member}} asks for two days off", nil, []string{"Approve", "Decline"}, object{
			"choosers": object{"kind": "members", "memberIds": []uuid.UUID{approver.Id}},
		}),
		sendStep("{{steps.approval.member}} chose {{steps.approval.button}} for {{trigger.member}}", nil),
	}})
	stored := a.getWorkflow(t, ada, acme, days.Id)
	if ask, err := stored.Steps[0].AsWorkflowStepSendButtons(); err != nil || ask.ExpiresInHours == nil || *ask.ExpiresInHours != 168 ||
		ask.Choosers == nil || ask.Choosers.Kind != openapi.ChoosersMembers {
		t.Errorf("stored step = %+v, %v", ask, err)
	}

	run := a.start(t, mia, acme, general.Id, days.Id)
	waiting := a.waiting(t, ada, acme, run)
	asked := a.asked(t, mia, acme, general.Id)
	if waiting.WaitingFor == nil || waiting.WaitingFor.MessageId != asked.Id || waiting.WaitingFor.ConversationId != general.Id || len(waiting.Steps) != 0 {
		t.Errorf("waiting run = %+v, want it to name the message and no executed step yet", waiting)
	}
	actions := asked.Actions
	if actions.State != openapi.ActionsOpen || actions.Choice != nil || actions.Choosers.Everyone || len(actions.Choosers.Members) != 1 ||
		actions.Choosers.Members[0].Id != approver.Id || len(actions.Buttons) != 2 || actions.Buttons[0].Label != "Approve" ||
		actions.Buttons[0].Style != openapi.ButtonPrimary || actions.Buttons[1].Style != openapi.ButtonPlain {
		t.Errorf("buttons = %+v", actions)
	}
	if left := time.Until(actions.ExpiresAt); left < 167*time.Hour || left > 169*time.Hour {
		t.Errorf("the buttons expire in %v, want seven days", left)
	}
	if asked.Author.Id != days.Bot.Id || asked.Label == nil || *asked.Label.Name != "Days off" {
		t.Errorf("message = %+v, want the bot of the workflow with its label", asked)
	}
	// A waiting run counts toward the caps on runs that have not ended.
	if n := a.count(t, "select count(*) from workflow_runs where id = $1 and ended_at is null and job_id is null and waiting_message_id = $2", run.Id, asked.Id); n != 1 {
		t.Error("the waiting run has ended, names a job or does not name its message")
	}

	// Whoever is not named may not choose.
	if got := a.choose(t, mia, acme, asked, "Approve"); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("choice of somebody not named: status %d, body %q", got.status, got.body)
	}
	// The question mentions Mia, which a job tells her: done before she listens, it is not what she hears next.
	eventually(t, "mia's notification of the question", func() bool {
		return a.count(t, "select count(*) from notifications where member_id = $1 and message_id = $2", starter.Id, asked.Id) == 1
	})
	watching := l.open(t, mia)
	chosen := a.choose(t, ben, acme, asked, "Approve")
	message := into[openapi.Message](t, chosen, http.StatusCreated)
	if location := chosen.header.Get("Location"); location != messagePath(acme, general.Id, asked.Id) {
		t.Errorf("Location = %q, want the route of the message", location)
	}
	if message.Actions == nil || message.Actions.State != openapi.ActionsDecided || message.Actions.Choice == nil ||
		message.Actions.Choice.ButtonId != buttonOf(t, asked, "Approve") || message.Actions.Choice.Member.Id != approver.Id || message.Revision <= asked.Revision {
		t.Errorf("message after the choice = %+v", message)
	}
	// Everybody in the channel hears the outcome, with the buttons as they are for everybody.
	heard := watching.hears(t, "message.updated")[0]
	if heard.Message == nil || heard.Message.Actions == nil || heard.Message.Actions.State != openapi.ActionsDecided ||
		heard.Message.Actions.Choice == nil || heard.Message.Actions.Choice.Member.Id != approver.Id {
		t.Errorf("event = %+v", heard.Message)
	}
	// The first choice decides; nobody takes it back or chooses again.
	if got := a.choose(t, ben, acme, asked, "Decline"); !got.failed(t, http.StatusConflict, "action_closed") {
		t.Errorf("second choice: status %d, body %q", got.status, got.body)
	}

	detail := a.ended(t, ada, acme, run)
	if detail.State != "succeeded" || len(detail.Steps) != 2 || detail.Steps[0].Type != "send_buttons" || detail.Steps[0].Outcome != "succeeded" ||
		detail.Steps[1].Outcome != "succeeded" || detail.WaitingFor != nil {
		t.Fatalf("ended run = %+v", detail)
	}
	last := a.last(t, mia, acme, general.Id)
	if want := "<@" + approver.Id.String() + "> chose Approve for <@" + starter.Id.String() + ">"; last.Body != want {
		t.Errorf("body = %q, want %q", last.Body, want)
	}
	// The label is a text value: it mentions nobody, and the variables went with the end of the run.
	if n := a.count(t, "select count(*) from workflow_runs where id = $1 and variables is null and waiting_message_id is null", run.Id); n != 1 {
		t.Error("the ended run keeps its variables or the message it waited for")
	}
}

// Two people choose at the same moment: one decides, the other gets action_closed, and the run goes on once.
func TestTwoChooseAtOnceAndOneDecides(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia, ben := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "ben")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	a.join(t, ada, acme, ben, "member")
	general := a.mainChannel(t, ada, acme)
	deploy := a.running(t, ada, acme, general.Id, "Deploy", object{"steps": []object{
		askStep("release", "The deployment is ready", nil, []string{"Release", "Hold"}, nil),
		sendStep("Going on with {{steps.release.button}}", nil),
	}})
	run := a.start(t, ada, acme, general.Id, deploy.Id)
	a.waiting(t, ada, acme, run)
	asked := a.asked(t, ada, acme, general.Id)

	answers := make([]answer, 2)
	var wg sync.WaitGroup
	for i, who := range []*person{mia, ben} {
		wg.Go(func() { answers[i] = a.choose(t, who, acme, asked, []string{"Release", "Hold"}[i]) })
	}
	wg.Wait()
	decided, refused := 0, 0
	for _, got := range answers {
		switch {
		case got.status == http.StatusCreated:
			decided++
		case got.failed(t, http.StatusConflict, "action_closed"):
			refused++
		default:
			t.Errorf("choice at the same moment: status %d, body %q", got.status, got.body)
		}
	}
	if decided != 1 || refused != 1 {
		t.Fatalf("%d choices decided and %d were refused, want one each", decided, refused)
	}
	detail := a.ended(t, ada, acme, run)
	if detail.State != "succeeded" || len(detail.Steps) != 2 {
		t.Fatalf("ended run = %+v", detail)
	}
	if n := a.count(t, "select count(*) from messages where conversation_id = $1 and body like 'Going on with %'", general.Id); n != 1 {
		t.Errorf("the run went on %d times", n)
	}

	if n := a.count(t, "select count(*) from river.river_job where kind = 'message_actions_settled' and max_attempts = 5 and queue = 'buttons'"); n != 1 {
		t.Error("the job that tells of the choice does not try five times in the queue of buttons")
	}
	// The job that tells of the choice, run once more, finds the run past the step.
	a.sql(t, `update river.river_job set state = 'available', scheduled_at = now(), finalized_at = null, attempt = 0
		where kind = 'message_actions_settled'`)
	eventually(t, "the job once more", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'message_actions_settled' and state = 'completed'") == 1
	})
	if n := a.count(t, "select count(*) from messages where conversation_id = $1 and body like 'Going on with %'", general.Id); n != 1 {
		t.Errorf("after the job came twice, the run went on %d times", n)
	}
	if n := a.count(t, "select count(*) from workflow_run_steps where run_id = $1", run.Id); n != 2 {
		t.Errorf("after the job came twice, the run has %d executed steps", n)
	}
}

// holdWorkflow holds a workflow for key share in a transaction of its own until release is called: the engine, which
// locks it for update to note a step, waits; a start, which holds it for share, does not. blocked reports whether the
// engine waits for it now, having held the message of its buttons already.
func (a *app) holdWorkflow(t *testing.T, workflow uuid.UUID) (release func(), blocked func() bool) {
	t.Helper()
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
	if _, err := hold.Exec(ctx, "select 1 from workflows where id = $1 for key share", workflow); err != nil {
		t.Fatal(err)
	}
	released := false
	release = func() {
		if !released {
			released = true
			if err := hold.Rollback(ctx); err != nil {
				t.Fatal(err)
			}
		}
	}
	t.Cleanup(release)
	blocked = func() bool {
		// Only a wait for this hold: other tests share the server.
		return a.count(t, "select count(*) from pg_locks where not granted and $1 = any (pg_blocking_pids(pid))", pid) > 0
	}
	return release, blocked
}

// A choice recorded before the engine has noted that the run waits is found when it notes the step, and the run goes
// on at once.
func TestAChoiceBeforeTheRunWaitsIsNotLost(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	quick := a.running(t, ada, acme, general.Id, "Quick", object{"steps": []object{
		askStep("answer", "Quick?", nil, []string{"Yes", "No"}, nil),
		sendStep("{{steps.answer.member}} said {{steps.answer.button}}", nil),
	}})
	release, blocked := a.holdWorkflow(t, quick.Id)
	run := a.start(t, ada, acme, general.Id, quick.Id)
	asked := a.asked(t, mia, acme, general.Id)
	eventually(t, "the engine waiting to note the step", blocked)
	// What a choice that committed before the engine held the message leaves behind, and its job found no run waiting.
	a.sql(t, `update message_actions set state = 'decided', button_id = $2, chosen_by = $3, chosen_at = now(), job_id = null
		where message_id = $1`, asked.Id, buttonOf(t, asked, "No"), member.Id)
	if n := a.count(t, "select count(*) from workflow_runs where id = $1 and ended_at is null and state <> 'waiting' and job_id is not null", run.Id); n != 1 {
		t.Fatal("the run waits, has ended or lost its job while the engine waits for the workflow")
	}
	release()
	detail := a.ended(t, ada, acme, run)
	if detail.State != "succeeded" || len(detail.Steps) != 2 {
		t.Fatalf("ended run = %+v", detail)
	}
	if last := a.last(t, ada, acme, general.Id); last.Body != "<@"+member.Id.String()+"> said No" {
		t.Errorf("body = %q, want the choice", last.Body)
	}
}

// Buttons past their time when the engine notes that the run waits end it as expired, as they show and as a choice
// finds them, also before the job that marks them has come.
func TestButtonsPastTheirTimeBeforeTheRunWaitsEndIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	late := a.running(t, ada, acme, general.Id, "Late", object{"steps": []object{
		askStep("answer", "Too late?", nil, []string{"Yes"}, object{"expiresInHours": 1}),
		sendStep("not reached", nil),
	}})
	release, blocked := a.holdWorkflow(t, late.Id)
	run := a.start(t, ada, acme, general.Id, late.Id)
	asked := a.asked(t, ada, acme, general.Id)
	eventually(t, "the engine waiting to note the step", blocked)
	a.sql(t, "update message_actions set expires_at = now() - interval '1 second' where message_id = $1", asked.Id)
	release()
	detail := a.ended(t, ada, acme, run)
	if detail.State != "expired" || len(detail.Steps) != 1 || detail.Steps[0].Outcome != "expired" {
		t.Fatalf("run = %+v", detail)
	}
	if n := a.count(t, "select count(*) from messages where body = 'not reached'"); n != 0 {
		t.Error("the run went on past the time of its buttons")
	}
}

// A choice in the moment the engine notes that the run waits waits for it, and its job then finds the run waiting:
// the message is held before the run.
func TestAChoiceWhileTheRunBeginsToWaitIsNotLost(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	quick := a.running(t, ada, acme, general.Id, "Quick", object{"steps": []object{
		askStep("answer", "Quick?", nil, []string{"Yes", "No"}, nil),
		sendStep("Went on with {{steps.answer.button}}", nil),
	}})
	release, blocked := a.holdWorkflow(t, quick.Id)
	run := a.start(t, ada, acme, general.Id, quick.Id)
	asked := a.asked(t, mia, acme, general.Id)
	eventually(t, "the engine waiting to note the step", blocked)
	chosen := make(chan answer, 1)
	go func() { chosen <- a.choose(t, mia, acme, asked, "Yes") }()
	select {
	case got := <-chosen:
		t.Fatalf("the choice went through while the engine held the message: status %d, body %q", got.status, got.body)
	case <-time.After(time.Second):
	}
	release()
	if got := <-chosen; got.status != http.StatusCreated {
		t.Fatalf("choice: status %d, body %q", got.status, got.body)
	}
	detail := a.ended(t, ada, acme, run)
	if detail.State != "succeeded" || len(detail.Steps) != 2 {
		t.Fatalf("ended run = %+v", detail)
	}
	if n := a.count(t, "select count(*) from messages where conversation_id = $1 and body = 'Went on with Yes'", general.Id); n != 1 {
		t.Errorf("the run went on %d times", n)
	}
}

// Of the members a step names to choose, the message shows only those in its conversation: nobody else can choose,
// and a guest there would read the name of somebody they do not see otherwise.
func TestTheMessageNamesOnlyChoosersInTheConversation(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia, ben := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "ben")
	acme := a.space(t, ada, "acme")
	inside := a.join(t, ada, acme, mia, "member")
	outside := a.join(t, ada, acme, ben, "member")
	ops := a.channel(t, ada, acme, "ops", nil)
	a.addTo(t, ada, acme, ops.Id, inside.Id)
	ask := a.running(t, ada, acme, ops.Id, "Ask", object{"steps": []object{askStep("answer", "Well?", nil, []string{"Yes"}, object{
		"choosers": object{"kind": "members", "memberIds": []uuid.UUID{outside.Id, inside.Id}},
	})}})
	a.waiting(t, ada, acme, a.start(t, ada, acme, ops.Id, ask.Id))
	asked := a.asked(t, mia, acme, ops.Id)
	if got := asked.Actions.Choosers; got.Everyone || len(got.Members) != 1 || got.Members[0].Id != inside.Id {
		t.Errorf("choosers = %+v, want only the one in the channel", got)
	}
	a.addTo(t, ada, acme, ops.Id, outside.Id)
	joined := a.message(t, mia, acme, ops.Id, asked.Id)
	if got := joined.Actions.Choosers.Members; len(got) != 2 {
		t.Errorf("choosers after joining = %+v, want both", got)
	}
	if got := a.choose(t, ben, acme, joined, "Yes"); got.status != http.StatusCreated {
		t.Errorf("choice of the named member who joined: status %d, body %q", got.status, got.body)
	}
}

// Choosing needs what reacting needs, and to be one who may choose; nobody outside the conversation or the space
// chooses, and an archived channel takes no choice.
func TestWhoMayNotChoose(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia, ben, eve := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "ben"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member")
	a.join(t, ada, acme, ben, "member")
	globex := a.space(t, eve, "globex")
	ops := a.channel(t, ada, acme, "ops", nil)
	a.addTo(t, ada, acme, ops.Id, miaMember.Id)
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	ask := a.running(t, ada, acme, ops.Id, "Ask", object{"steps": []object{askStep("answer", "Well?", nil, []string{"Yes", "No"}, nil)}})
	a.activate(t, ada, acme, ask.Id, secret.Id)

	a.waiting(t, ada, acme, a.start(t, ada, acme, ops.Id, ask.Id))
	asked := a.asked(t, ada, acme, ops.Id)
	a.waiting(t, ada, acme, a.start(t, ada, acme, secret.Id, ask.Id))
	hidden := a.asked(t, ada, acme, secret.Id)
	plain := a.say(t, ada, acme, ops.Id, "no buttons here")

	path := func(message openapi.Message) string {
		return messagePath(acme, message.ConversationId, message.Id) + "/choices"
	}
	yes := buttonOf(t, asked, "Yes")
	for name, test := range map[string]struct {
		who    *person
		path   string
		body   object
		status int
		code   string
	}{
		// Ben has not joined the public channel: as for a reaction.
		"somebody outside the channel":   {ben, path(asked), object{"buttonId": yes}, http.StatusForbidden, "forbidden"},
		"somebody outside a private one": {mia, path(hidden), object{"buttonId": buttonOf(t, hidden, "Yes")}, http.StatusNotFound, "not_found"},
		"somebody of another space":      {eve, path(asked), object{"buttonId": yes}, http.StatusNotFound, "not_found"},
		"the path of another space": {
			eve, conversationPath(globex, ops.Id, "/messages/", asked.Id.String(), "/choices"), object{"buttonId": yes}, http.StatusNotFound, "not_found",
		},
		"a message without buttons": {mia, path(plain), object{"buttonId": yes}, http.StatusNotFound, "not_found"},
		"a button of another":       {mia, path(asked), object{"buttonId": uuid.New()}, http.StatusBadRequest, "invalid_request"},
		"no button":                 {mia, path(asked), object{}, http.StatusBadRequest, "invalid_request"},
	} {
		if got := a.call(t, test.who, http.MethodPost, test.path, test.body); !got.failed(t, test.status, test.code) {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	if n := a.count(t, "select count(*) from message_actions where state <> 'open'"); n != 0 {
		t.Errorf("%d buttons were decided by a refused choice", n)
	}

	// An archived channel takes no choice.
	current := a.conversation(t, ada, acme, ops.Id)
	if got := a.patchChannel(t, ada, acme, current, object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}
	if got := a.choose(t, mia, acme, asked, "Yes"); !got.failed(t, http.StatusConflict, "conversation_archived") {
		t.Errorf("choice in an archived channel: status %d, body %q", got.status, got.body)
	}
}

// Buttons expire at their time: the run ends as expired, which is no failure, the message shows them as expired,
// and a choice a moment after is refused, also before the job has come.
func TestButtonsExpireAndTheRunEndsAsExpired(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	ask := a.running(t, ada, acme, general.Id, "Ask", object{"steps": []object{
		askStep("answer", "Within the hour?", nil, []string{"Yes"}, object{"expiresInHours": 1}),
		sendStep("not reached", nil),
	}})
	run := a.start(t, mia, acme, general.Id, ask.Id)
	a.waiting(t, ada, acme, run)
	asked := a.asked(t, mia, acme, general.Id)
	if left := time.Until(asked.Actions.ExpiresAt); left < 59*time.Minute || left > 61*time.Minute {
		t.Errorf("the buttons expire in %v, want an hour", left)
	}
	if n := a.count(t, "select count(*) from river.river_job where kind = 'message_actions_expire' and scheduled_at > now() + interval '59 minutes' and max_attempts = 5 and queue = 'buttons'"); n != 1 {
		t.Error("no job expires the buttons at their time, with five attempts")
	}

	// Past their time, before the job: refused.
	a.sql(t, "update message_actions set expires_at = now() - interval '1 second' where message_id = $1", asked.Id)
	if got := a.choose(t, mia, acme, asked, "Yes"); !got.failed(t, http.StatusConflict, "action_closed") {
		t.Errorf("choice past the time: status %d, body %q", got.status, got.body)
	}
	// They show as expired from their time on, before the job has marked them.
	if early := a.message(t, mia, acme, general.Id, asked.Id); early.Actions == nil || early.Actions.State != openapi.ActionsExpired {
		t.Errorf("buttons past their time, before the job = %+v", early.Actions)
	}
	a.sql(t, "update river.river_job set state = 'available', scheduled_at = now() where kind = 'message_actions_expire'")
	a.actionsIn(t, mia, acme, asked, openapi.ActionsExpired)
	detail := a.ended(t, ada, acme, run)
	// Read again once everything is done: a read loads the message and its buttons one after the other, and may see
	// the buttons of the moment after.
	expired := a.message(t, mia, acme, general.Id, asked.Id)
	if expired.Actions.State != openapi.ActionsExpired || expired.Actions.Choice != nil || expired.Revision <= asked.Revision {
		t.Errorf("expired message: %+v, revision %d after %d", expired.Actions, expired.Revision, asked.Revision)
	}
	if detail.State != "expired" || detail.Failure != nil || len(detail.Steps) != 1 || detail.Steps[0].Outcome != "expired" {
		t.Fatalf("ended run = %+v", detail)
	}
	if got := a.choose(t, mia, acme, asked, "Yes"); !got.failed(t, http.StatusConflict, "action_closed") {
		t.Errorf("choice after the expiry: status %d, body %q", got.status, got.body)
	}
	// Neither counts as a failure: the workflow keeps no failed run in a row.
	if n := a.count(t, "select failed_runs from workflows where id = $1", ask.Id); n != 0 {
		t.Errorf("failed runs in a row = %d", n)
	}
	if n := a.count(t, "select count(*) from messages where body = 'not reached'"); n != 0 {
		t.Error("the run went on after the buttons expired")
	}
}

// Deleting the message cancels the run that waits for it; cancelling a waiting run, or removing its workflow, closes
// its buttons.
func TestDeletingTheMessageCancelsTheRunAndCancellingClosesTheButtons(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	ops := a.channel(t, ada, acme, "ops", nil)
	ask := a.running(t, ada, acme, general.Id, "Ask", object{"steps": []object{askStep("answer", "Well?", nil, []string{"Yes"}, nil)}})
	a.activate(t, ada, acme, ask.Id, ops.Id)

	deleted := a.start(t, ada, acme, general.Id, ask.Id)
	a.waiting(t, ada, acme, deleted)
	message := a.asked(t, ada, acme, general.Id)
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, general.Id, message.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	if detail := a.ended(t, ada, acme, deleted); detail.State != "cancelled" || detail.Failure != nil || len(detail.Steps) != 0 {
		t.Errorf("run whose message was deleted = %+v", detail)
	}
	if n := a.count(t, "select count(*) from message_actions where message_id = $1", message.Id); n != 0 {
		t.Error("the deleted message keeps its buttons")
	}
	if got := a.call(t, mia, http.MethodPost, messagePath(acme, general.Id, message.Id)+"/choices", object{"buttonId": buttonOf(t, message, "Yes")}); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("choice of a deleted message: status %d, body %q", got.status, got.body)
	}

	cancelled := a.start(t, ada, acme, ops.Id, ask.Id)
	a.waiting(t, ada, acme, cancelled)
	open := a.asked(t, ada, acme, ops.Id)
	detail := into[openapi.WorkflowRunDetail](t, a.call(t, ada, http.MethodPut, workflowPath(acme, ask.Id, "/runs/", cancelled.Id.String(), "/cancellation"), nil), http.StatusOK)
	if detail.State != "cancelled" {
		t.Errorf("cancelled run = %+v", detail)
	}
	// Closed with the cancel, in its transaction: no choice comes in between, and no job was needed for it.
	if n := a.count(t, "select count(*) from river.river_job where kind = 'message_actions_close'"); n != 0 {
		t.Errorf("the cancel queued %d jobs to close the buttons", n)
	}
	closed := a.message(t, ada, acme, open.ConversationId, open.Id)
	if closed.Actions == nil || closed.Actions.State != openapi.ActionsClosed || closed.Actions.Choice != nil || closed.Revision <= open.Revision {
		t.Errorf("buttons right after the cancel = %+v", closed.Actions)
	}
	if got := a.choose(t, ada, acme, open, "Yes"); !got.failed(t, http.StatusConflict, "action_closed") {
		t.Errorf("choice of closed buttons: status %d, body %q", got.status, got.body)
	}

	// Removing the workflow cancels its waiting runs and closes their buttons.
	removed := a.start(t, mia, acme, general.Id, ask.Id)
	a.waiting(t, ada, acme, removed)
	var last openapi.Message
	eventually(t, "the second message with buttons", func() bool {
		last = a.last(t, ada, acme, general.Id)
		return last.Actions != nil
	})
	if got := a.call(t, ada, http.MethodDelete, workflowPath(acme, ask.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	a.actionsIn(t, ada, acme, last, openapi.ActionsClosed)
}

// Buttons in a direct message are for its person; a message with buttons takes replies in its thread like any other.
func TestButtonsInADirectMessageAndInAThread(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	starter := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	ask := a.running(t, ada, acme, general.Id, "Ask", object{"steps": []object{
		askStep("answer", "Just between us?", object{"kind": "variable", "variable": "trigger.member"}, []string{"Yes", "No"}, nil),
		sendStep("{{steps.answer.member}} answered {{steps.answer.button}}", nil),
	}})
	run := a.start(t, mia, acme, general.Id, ask.Id)
	waiting := a.waiting(t, ada, acme, run)
	// The direct message is the bot's with mia: the history of ada does not lead there.
	if waiting.WaitingFor != nil {
		t.Errorf("the history leads ada to a direct message of others: %+v", waiting.WaitingFor)
	}
	var direct openapi.Conversation
	eventually(t, "the direct message of the bot", func() bool {
		for _, conversation := range a.conversations(t, mia, acme) {
			if conversation.Kind == openapi.Dm {
				direct = conversation
				return true
			}
		}
		return false
	})
	asked := a.asked(t, mia, acme, direct.Id)
	if !asked.Actions.Choosers.Everyone {
		t.Errorf("choosers in a direct message = %+v, want its person", asked.Actions.Choosers)
	}
	// Replies hang on the message with buttons as on any other.
	reply := a.call(t, mia, http.MethodPost, messagePath(acme, direct.Id, asked.Id)+"/replies", object{"clientId": uuid.NewString(), "body": "a question first"})
	if reply.status != http.StatusCreated {
		t.Fatalf("reply: status %d, body %q", reply.status, reply.body)
	}
	threaded := a.message(t, mia, acme, direct.Id, asked.Id)
	if got := a.choose(t, mia, acme, threaded, "Yes"); got.status != http.StatusCreated {
		t.Fatalf("choice in the direct message: status %d, body %q", got.status, got.body)
	}
	decided := a.message(t, mia, acme, direct.Id, asked.Id)
	if decided.Thread == nil || decided.Thread.ReplyCount != 1 || decided.Actions.State != openapi.ActionsDecided {
		t.Errorf("message after the reply and the choice = %+v", decided)
	}
	if detail := a.ended(t, ada, acme, run); detail.State != "succeeded" {
		t.Fatalf("ended run = %+v", detail)
	}
	if last := a.last(t, ada, acme, general.Id); last.Body != "<@"+starter.Id.String()+"> answered Yes" {
		t.Errorf("body = %q", last.Body)
	}
}

// The export of a Space carries the buttons and their outcome, the access request the choices a person made, and a
// token reads the buttons but cannot choose.
func TestTheExportsAndATokenSeeTheButtons(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	chooser := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	ask := a.running(t, ada, acme, general.Id, "Ask", object{"steps": []object{askStep("answer", "Lunch?", nil, []string{"Pizza", "Salad"}, nil)}})
	a.waiting(t, ada, acme, a.start(t, ada, acme, general.Id, ask.Id))
	asked := a.asked(t, ada, acme, general.Id)

	secret := a.token(t, ada, acme, ask.Bot.Id, allScopes...).Secret
	read := into[openapi.Message](t, a.asBot(t, secret, http.MethodGet, messagePath(acme, general.Id, asked.Id), nil), http.StatusOK)
	if read.Actions == nil || len(read.Actions.Buttons) != 2 {
		t.Errorf("the message a token reads = %+v", read)
	}
	if got := a.asBot(t, secret, http.MethodPost, messagePath(acme, general.Id, asked.Id)+"/choices", object{"buttonId": buttonOf(t, asked, "Pizza")}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("choice with a token: status %d, body %q", got.status, got.body)
	}
	if got := a.choose(t, mia, acme, asked, "Salad"); got.status != http.StatusCreated {
		t.Fatalf("choice: status %d, body %q", got.status, got.body)
	}

	export := exported[openapi.SpaceExport](t, a, ada, spacePath(acme, "/export"), "nacho-acme")
	var found *openapi.ExportedActions
	for _, message := range export.Messages {
		if message.Id == asked.Id {
			found = message.Actions
		}
	}
	if found == nil || found.State != openapi.ActionsDecided || !found.Everyone || len(found.Buttons) != 2 || found.Choice == nil ||
		found.Choice.MemberId != chooser.Id || found.Choice.ButtonId != buttonOf(t, asked, "Salad") {
		t.Errorf("exported buttons = %+v", found)
	}
	own := exported[openapi.AccountExport](t, a, mia, "/api/v1/account/export", "nacho-account")
	if len(own.Spaces) != 1 || own.Spaces[0].Choices == nil || len(*own.Spaces[0].Choices) != 1 {
		t.Fatalf("choices in the access request = %+v", own.Spaces)
	}
	if choice := (*own.Spaces[0].Choices)[0]; choice.MessageId != asked.Id || choice.ConversationId != general.Id || choice.Label != "Salad" {
		t.Errorf("choice in the access request = %+v", choice)
	}
	theirs := exported[openapi.AccountExport](t, a, ada, "/api/v1/account/export", "nacho-account")
	if choices := theirs.Spaces[0].Choices; choices == nil || len(*choices) != 0 {
		t.Errorf("choices in the access request of somebody who chose nothing = %+v", choices)
	}
}

// Publishing checks the members a step names as those who may choose, as it checks a recipient.
func TestPublishingChecksWhoMayChoose(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	draft := a.workflow(t, ada, acme, "Ask", object{"steps": []object{askStep("answer", "Well?", nil, []string{"Yes"}, object{
		"choosers": object{"kind": "members", "memberIds": []string{uuid.NewString()}},
	})}})
	a.activate(t, ada, acme, draft.Id, general.Id)
	got := a.call(t, ada, http.MethodPut, workflowPath(acme, draft.Id, "/publication"), nil)
	if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Contains(got.fields(t), "steps[0].choosers.memberIds[0]: invalid") {
		t.Errorf("publishing with somebody who is no member: status %d, body %q", got.status, got.body)
	}
	member := a.join(t, ada, acme, mia, "member")
	a.save(t, ada, acme, draft, object{"steps": []object{askStep("answer", "Well?", nil, []string{"Yes"}, object{
		"choosers": object{"kind": "members", "memberIds": []uuid.UUID{member.Id}},
	})}})
	if published := a.publish(t, ada, acme, draft.Id); published.State != openapi.WorkflowStatePublished {
		t.Errorf("published = %+v", published)
	}
}

// Buttons are a part of the message, a reply included: a bot posts them in a thread, a person chooses there. The test
// posts through the entry point of sending (a step's reply in a thread is in workflow_triggers_integration_test.go);
// a person sends no buttons.
func TestButtonsAsAReplyInAThread(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	chooser := a.join(t, ada, acme, mia, "member")
	ops := a.channel(t, ada, acme, "ops", nil)
	a.addTo(t, ada, acme, ops.Id, chooser.Id)
	helper := a.bot(t, ada, acme, "Helper")
	a.addTo(t, ada, acme, ops.Id, helper.Id)
	root := a.say(t, ada, acme, ops.Id, "Who reviews the release notes?")

	service := a.chat(t)
	ask := chat.Post{
		ClientID: uuid.New(), Body: "Mia, will you?", ThreadRootID: &root.Id,
		Actions: &chat.Actions{Buttons: []chat.Button{{Label: "I will", Style: openapi.ButtonPrimary}, {Label: "Not now"}}, Choosers: []uuid.UUID{chooser.Id}, Hours: 2},
	}
	sent, created, err := service.Send(t.Context(), tenant.Bot(helper.Id), acme.Id, ops.Id, ask)
	if err != nil || !created {
		t.Fatalf("send buttons as a reply: created %v, %v", created, err)
	}
	if sent.ThreadRootId == nil || *sent.ThreadRootId != root.Id || sent.Actions == nil || len(sent.Actions.Buttons) != 2 ||
		sent.Actions.Buttons[1].Style != openapi.ButtonPlain || len(sent.Actions.Choosers.Members) != 1 {
		t.Fatalf("reply with buttons = %+v", sent)
	}
	replies := a.replies(t, mia, acme, ops.Id, root.Id, "")
	if len(replies) != 1 || replies[0].Actions == nil || replies[0].Actions.State != openapi.ActionsOpen {
		t.Fatalf("replies = %+v", replies)
	}
	if got := a.choose(t, ada, acme, replies[0], "I will"); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("choice of somebody not named: status %d, body %q", got.status, got.body)
	}
	chosen := into[openapi.Message](t, a.choose(t, mia, acme, replies[0], "I will"), http.StatusCreated)
	if chosen.Actions.State != openapi.ActionsDecided || chosen.Actions.Choice == nil || chosen.Actions.Choice.Member.Id != chooser.Id {
		t.Errorf("reply after the choice = %+v", chosen.Actions)
	}
	if n := a.count(t, "select count(*) from river.river_job where kind = 'message_actions_settled' and args->>'outcome' = 'decided' and coalesce((args->>'button')::int, 0) = 0 and args->>'memberId' = $1", chooser.Id); n != 1 {
		t.Errorf("%d jobs tell of the choice, want one with the first button", n)
	}

	// A person sends no buttons, and nobody two that nothing tells apart. How many there are, a workflow checks when it
	// is saved, not the message (docs/specification.md 3.25).
	_, _, err = service.Send(t.Context(), tenant.Person(ada.id), acme.Id, ops.Id, chat.Post{
		ClientID: uuid.New(), Body: "Mine", Actions: &chat.Actions{Buttons: []chat.Button{{Label: "Yes"}}, Hours: 1},
	})
	if refusal, ok := chat.Refusal(err); !ok || refusal != openapi.ScheduledMessageFailureInvalid {
		t.Errorf("buttons of a person: %v", err)
	}
	_, _, err = service.Send(t.Context(), tenant.Bot(helper.Id), acme.Id, ops.Id, chat.Post{
		ClientID: uuid.New(), Body: "The same twice", Actions: &chat.Actions{Buttons: []chat.Button{{Label: "Yes"}, {Label: "Yes "}}, Hours: 1},
	})
	if err == nil {
		t.Error("two buttons with one label were sent")
	}
}

// Deleting a message whose buttons were decided takes the choice with it, as it takes the reactions: the access
// request names it no more.
func TestDeletingADecidedMessageTakesTheChoiceWithIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	ask := a.running(t, ada, acme, general.Id, "Ask", object{"steps": []object{askStep("answer", "Lunch?", nil, []string{"Pizza", "Salad"}, nil)}})
	run := a.start(t, ada, acme, general.Id, ask.Id)
	a.waiting(t, ada, acme, run)
	asked := a.asked(t, mia, acme, general.Id)
	if got := a.choose(t, mia, acme, asked, "Salad"); got.status != http.StatusCreated {
		t.Fatalf("choice: status %d, body %q", got.status, got.body)
	}
	if detail := a.ended(t, ada, acme, run); detail.State != "succeeded" {
		t.Fatalf("ended run = %+v", detail)
	}
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, general.Id, asked.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from message_actions where message_id = $1", asked.Id); n != 0 {
		t.Error("the deleted message keeps its buttons")
	}
	own := exported[openapi.AccountExport](t, a, mia, "/api/v1/account/export", "nacho-account")
	if choices := own.Spaces[0].Choices; choices == nil || len(*choices) != 0 {
		t.Errorf("choices in the access request after the deletion = %+v", choices)
	}
}

// A run that cannot go on with what became of its buttons, however often the job tries, fails with `error` at its
// step after the last attempt instead of waiting for good.
func TestARunThatCannotGoOnFailsInsteadOfWaiting(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	ask := a.running(t, ada, acme, general.Id, "Ask", object{"steps": []object{askStep("answer", "Well?", nil, []string{"Yes"}, nil), sendStep("not reached", nil)}})
	run := a.start(t, ada, acme, general.Id, ask.Id)
	a.waiting(t, ada, acme, run)
	asked := a.asked(t, mia, acme, general.Id)
	// Variables nobody can read: every attempt to go on fails.
	a.sql(t, `update workflow_runs set variables = '"broken"' where id = $1`, run.Id)
	if got := a.choose(t, mia, acme, asked, "Yes"); got.status != http.StatusCreated {
		t.Fatalf("choice: status %d, body %q", got.status, got.body)
	}
	eventually(t, "an attempt failing", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'message_actions_settled' and state = 'retryable'") == 1
	})
	// The next attempt is the last.
	a.sql(t, `update river.river_job set max_attempts = attempt + 1, state = 'available', scheduled_at = now()
		where kind = 'message_actions_settled' and state = 'retryable'`)
	detail := a.ended(t, ada, acme, run)
	if detail.State != "failed" || detail.Failure == nil || *detail.Failure != openapi.WorkflowRunFailureError ||
		detail.FailedStepId == nil || len(detail.Steps) != 1 || detail.Steps[0].Outcome != "failed" {
		t.Errorf("run = %+v", detail)
	}
	eventually(t, "the job finishing once the run is marked", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'message_actions_settled' and state = 'completed'") == 1
	})
}

// The history leads to the message a run waits for only while it waits and the message is there: not to one deleted in
// the moment before the job that cancels the run has come, nor from a run a pod of the previous release ended without
// clearing the message.
func TestTheHistoryLeadsOnlyToAMessageARunWaitsFor(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	ask := a.running(t, ada, acme, general.Id, "Ask", object{"steps": []object{askStep("answer", "Well?", nil, []string{"Yes"}, nil)}})
	read := func(run openapi.WorkflowRun) openapi.WorkflowRunDetail {
		t.Helper()
		return into[openapi.WorkflowRunDetail](t, a.call(t, ada, http.MethodGet, workflowPath(acme, ask.Id, "/runs/", run.Id.String()), nil), http.StatusOK)
	}

	deleted := a.start(t, ada, acme, general.Id, ask.Id)
	if waiting := a.waiting(t, ada, acme, deleted); waiting.WaitingFor == nil {
		t.Fatalf("waiting run = %+v, want it to name its message", waiting)
	}
	asked := a.asked(t, ada, acme, general.Id)
	// The message is deleted, and the job that cancels the run has not come yet.
	a.sql(t, "update messages set body = '', deleted_at = now() where id = $1", asked.Id)
	if detail := read(deleted); detail.State != "waiting" || detail.WaitingFor != nil {
		t.Errorf("run whose message is deleted = %+v, want it waiting without a link", detail)
	}
	listed := into[openapi.WorkflowRunList](t, a.call(t, ada, http.MethodGet, workflowPath(acme, ask.Id, "/runs"), nil), http.StatusOK)
	found := slices.IndexFunc(listed.Items, func(run openapi.WorkflowRun) bool { return run.Id == deleted.Id })
	if found < 0 {
		t.Fatalf("the history lacks the run: %v", runIDs(listed.Items))
	}
	if run := listed.Items[found]; run.State != "waiting" || run.WaitingFor != nil {
		t.Errorf("run whose message is deleted, in the list = %+v, want it waiting without a link", run)
	}

	ended := a.start(t, ada, acme, general.Id, ask.Id)
	a.waiting(t, ada, acme, ended)
	// As a pod of the previous release cancels it: the message it waited for stays named.
	a.sql(t, "update workflow_runs set state = 'cancelled', position = null, job_id = null, ended_at = now() where id = $1", ended.Id)
	if detail := read(ended); detail.State != "cancelled" || detail.WaitingFor != nil {
		t.Errorf("run ended by a pod of the previous release = %+v, want no link", detail)
	}
}

// When the job that expires buttons fails every attempt, its last attempt still tells the run what became of them, and
// the job ends as discarded, so that the alert on discarded jobs reports it.
func TestTheLastAttemptOfAnExpiryStillEndsTheRun(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	ask := a.running(t, ada, acme, general.Id, "Ask", object{"steps": []object{
		askStep("answer", "Still there?", nil, []string{"Yes"}, object{"expiresInHours": 1}),
		sendStep("not reached", nil),
	}})
	run := a.start(t, ada, acme, general.Id, ask.Id)
	a.waiting(t, ada, acme, run)
	asked := a.asked(t, ada, acme, general.Id)
	a.sql(t, "update message_actions set expires_at = now() - interval '1 second' where message_id = $1", asked.Id)
	// Marking these buttons fails, however often the job tries.
	a.sql(t, `create function refuse_marking() returns trigger language plpgsql as $$
		begin raise exception 'marking refused by the test'; end $$`)
	a.sql(t, fmt.Sprintf(`create trigger refuse_marking before update on message_actions for each row
		when (old.message_id = '%s') execute function refuse_marking()`, asked.Id))
	t.Cleanup(func() {
		a.sql(t, "drop trigger if exists refuse_marking on message_actions")
		a.sql(t, "drop function if exists refuse_marking()")
	})
	// The next attempt is the last.
	a.sql(t, `update river.river_job set max_attempts = attempt + 1, state = 'available', scheduled_at = now()
		where kind = 'message_actions_expire'`)
	detail := a.ended(t, ada, acme, run)
	if detail.State != "expired" || len(detail.Steps) != 1 || detail.Steps[0].Outcome != "expired" {
		t.Fatalf("run = %+v", detail)
	}
	eventually(t, "the job ending as discarded", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'message_actions_expire' and state = 'discarded'") == 1
	})
	if n := a.count(t, "select count(*) from message_actions where message_id = $1 and state = 'open'", asked.Id); n != 1 {
		t.Error("the buttons were marked although marking was refused")
	}
	// They show as expired all the same.
	if read := a.message(t, ada, acme, general.Id, asked.Id); read.Actions == nil || read.Actions.State != openapi.ActionsExpired {
		t.Errorf("buttons = %+v", read.Actions)
	}
}
