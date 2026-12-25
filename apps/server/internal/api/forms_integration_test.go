//go:build integration

package api_test

import (
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
)

// formStep is a step that collects answers in a form with these fields; extra adds to or replaces what the step says,
// such as where its message goes when the form is not the first step.
func formStep(key, title string, fields []object, extra object) object {
	step := object{"id": uuid.NewString(), "type": "form", "key": key, "title": title, "fields": fields}
	for name, value := range extra {
		step[name] = value
	}
	return step
}

// formField is a field of a form; extra adds a hint, whether it is required or the options of a select.
func formField(key, kind string, extra object) object {
	field := object{"key": key, "label": strings.ToUpper(key[:1]) + key[1:], "type": kind}
	for name, value := range extra {
		field[name] = value
	}
	return field
}

// startWith asks to start a workflow by hand with the answers to the form it begins with.
func (a *app) startWith(t *testing.T, who *person, space openapi.Space, channel, workflow uuid.UUID, answers object) answer {
	t.Helper()
	return a.call(t, who, http.MethodPost, conversationPath(space, channel, "/workflow-runs"), object{
		"workflowId": workflow, "clientId": uuid.NewString(), "answers": answers,
	})
}

// openForm reads the form of a message as who.
func (a *app) openForm(t *testing.T, who *person, space openapi.Space, message openapi.Message) answer {
	t.Helper()
	return a.call(t, who, http.MethodGet, messagePath(space, message.ConversationId, message.Id)+"/form", nil)
}

// submit sends the answers to the form of a message as who.
func (a *app) submit(t *testing.T, who *person, space openapi.Space, message openapi.Message, answers object) answer {
	t.Helper()
	return a.call(t, who, http.MethodPost, messagePath(space, message.ConversationId, message.Id)+"/submissions", object{"answers": answers})
}

// A workflow that begins with a form opens it when a member starts it: the list of the channel carries the form, the
// start carries the answers, which the server checks, and every type of answer is a variable of the run from then on
// (docs/specification.md 3.25).
func TestAWorkflowStartsWithAForm(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia, ben, eve := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "ben"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	starter := a.join(t, ada, acme, mia, "member")
	companion := a.join(t, ada, acme, ben, "member")
	globex := a.space(t, eve, "globex")
	stranger := a.mainChannel(t, eve, globex)
	general := a.mainChannel(t, ada, acme)
	ops := a.channel(t, ada, acme, "ops", nil)
	a.addTo(t, ada, acme, ops.Id, starter.Id)
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	direct := into[openapi.Conversation](t, a.call(t, mia, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{companion.Id}}), http.StatusCreated)
	outsider := a.members(t, eve, globex)[0]
	trip := a.running(t, ada, acme, general.Id, "Trip", object{"steps": []object{
		formStep("trip", "Plan a trip", []object{
			formField("where", "text", object{"required": true, "hint": "A city"}),
			formField("notes", "long_text", nil),
			formField("size", "select", object{"options": []string{"Small", "Large"}}),
			formField("ok", "checkbox", nil),
			formField("day", "date", nil),
			formField("who", "member", nil),
			formField("room", "channel", nil),
		}, object{"intro": "Where to?"}),
		sendStep("{{steps.trip.member}} goes to {{steps.trip.where}} ({{steps.trip.size}}, {{steps.trip.ok}}, {{steps.trip.day}}) with {{steps.trip.who}} in {{steps.trip.room}}: {{steps.trip.notes}}", nil),
		sendStep("Pack your bags", object{"kind": "variable", "variable": "steps.trip.who"}),
		sendStep("Trip ahead", object{"kind": "variable", "variable": "steps.trip.room"}),
	}})
	// The bot of the workflow is in ops, where an answer sends it.
	a.activate(t, ada, acme, trip.Id, ops.Id)

	listed := a.channelWorkflows(t, mia, acme, general.Id)
	if len(listed) != 1 || listed[0].Form == nil {
		t.Fatalf("workflows of the channel = %+v, want the one with its form", listed)
	}
	if form := *listed[0].Form; form.Title != "Plan a trip" || form.Intro != "Where to?" || len(form.Fields) != 7 || form.Fields[0].Key != "where" ||
		form.Fields[0].Required == nil || !*form.Fields[0].Required || *form.Fields[0].Hint != "A city" || form.Fields[2].Options == nil || len(*form.Fields[2].Options) != 2 {
		t.Errorf("form of the workflow = %+v", form)
	}

	// Without answers, or with answers that do not fit, nothing starts.
	if got := a.startRun(t, mia, acme, general.Id, trip.Id); !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"answers: required"}) {
		t.Errorf("start without answers: status %d, body %q", got.status, got.body)
	}
	for name, test := range map[string]struct {
		answers object
		want    []string
	}{
		"nothing":                         {object{}, []string{"answers.where: required"}},
		"a key the form does not have":    {object{"where": "Rome", "whence": "Oslo"}, []string{"answers: invalid"}},
		"an option the select lacks":      {object{"where": "Rome", "size": "Huge"}, []string{"answers.size: invalid"}},
		"a day that does not exist":       {object{"where": "Rome", "day": "2026-02-30"}, []string{"answers.day: invalid"}},
		"a checkbox":                      {object{"where": "Rome", "ok": "maybe"}, []string{"answers.ok: invalid"}},
		"a member of another space":       {object{"where": "Rome", "who": outsider.Id}, []string{"answers.who: invalid"}},
		"a channel of another space":      {object{"where": "Rome", "room": stranger.Id}, []string{"answers.room: invalid"}},
		"a private channel mia is not in": {object{"where": "Rome", "room": secret.Id}, []string{"answers.room: invalid"}},
		"a direct message":                {object{"where": "Rome", "room": direct.Id}, []string{"answers.room: invalid"}},
	} {
		got := a.startWith(t, mia, acme, general.Id, trip.Id, test.answers)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), test.want) {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	if n := a.count(t, "select count(*) from workflow_runs where workflow_id = $1", trip.Id); n != 0 {
		t.Fatalf("%d runs started with answers that do not fit", n)
	}

	started := a.startWith(t, mia, acme, general.Id, trip.Id, object{
		"where": "Rome <@channel>", "notes": "Two weeks", "size": "Large", "ok": "yes", "day": "2026-12-24",
		"who": companion.Id, "room": ops.Id,
	})
	run := into[openapi.WorkflowRun](t, started, http.StatusCreated)
	detail := a.ended(t, ada, acme, run)
	if detail.State != "succeeded" || len(detail.Steps) != 4 || detail.Steps[0].Type != "form" || detail.Steps[0].Outcome != "succeeded" ||
		detail.Steps[0].Member == nil || detail.Steps[0].Member.Id != starter.Id || detail.Steps[1].Member != nil {
		t.Fatalf("ended run = %+v", detail)
	}
	want := "<@" + starter.Id.String() + "> goes to Rome <\\@channel> (Large, yes, 2026-12-24) with <@" + companion.Id.String() + "> in <#" + ops.Id.String() + ">: Two weeks"
	if last := a.last(t, mia, acme, general.Id); last.Body != want {
		t.Errorf("body = %q, want %q", last.Body, want)
	}
	// A text answer mentions nobody: the message mentions the members it names, not the channel.
	if n := a.count(t, "select count(*) from mentions where space_id = $1 and member_id is null", acme.Id); n != 0 {
		t.Errorf("a text answer mentioned the channel %d times", n)
	}
	if last := a.last(t, ada, acme, ops.Id); last.Body != "Trip ahead" {
		t.Errorf("into the channel of the answer: %q", last.Body)
	}
	if n := a.count(t, `select count(*) from messages m join conversations c on c.id = m.conversation_id
		where m.body = 'Pack your bags' and c.kind = 'dm' and c.space_id = $1`, acme.Id); n != 1 {
		t.Error("the member of the answer got no direct message")
	}
	// The answers went with the end of the run.
	if n := a.count(t, "select count(*) from workflow_runs where id = $1 and variables is null", run.Id); n != 1 {
		t.Error("the ended run keeps its answers")
	}

	// A workflow without a form at its start takes no answers: they come from a list read before it changed.
	plain := a.running(t, ada, acme, general.Id, "Plain", nil)
	if listed := a.channelWorkflows(t, mia, acme, general.Id); slices.ContainsFunc(listed, func(w openapi.ChannelWorkflow) bool { return w.Id == plain.Id && w.Form != nil }) {
		t.Error("a workflow without a form lists one")
	}
	if got := a.startWith(t, mia, acme, general.Id, plain.Id, object{"where": "Rome"}); !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"answers: not_allowed"}) {
		t.Errorf("start of a workflow without a form, with answers: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from workflow_runs where workflow_id = $1", plain.Id); n != 0 {
		t.Errorf("%d runs started with answers to no form", n)
	}
	if got := a.startRun(t, mia, acme, general.Id, plain.Id); got.status != http.StatusCreated {
		t.Errorf("start of a workflow without a form: status %d, body %q", got.status, got.body)
	}
}

// A form anywhere but at the start sends a message with one button that opens it. Who may fill it in reads it and
// sends it; the first form sent decides and the run goes on with the answers. The routes are closed to tokens, to
// whoever may not fill it in and to anybody outside the conversation (docs/specification.md 3.7, 3.25).
func TestAFormInAMessageIsFilledInOnce(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia, ben, eve := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "ben"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	filler := a.join(t, ada, acme, mia, "member")
	a.join(t, ada, acme, ben, "member")
	globex := a.space(t, eve, "globex")
	general := a.mainChannel(t, ada, acme)
	feedback := a.running(t, ada, acme, general.Id, "Feedback", object{"steps": []object{
		sendStep("Thanks for coming", nil),
		formStep("feedback", "How was it?", []object{
			formField("rating", "select", object{"required": true, "options": []string{"Good", "Bad"}}),
			formField("comment", "long_text", nil),
		}, object{
			"intro": "Tell us <@channel>", "to": object{"kind": "run_channel"}, "buttonLabel": "Give feedback",
			"choosers": object{"kind": "members", "memberIds": []uuid.UUID{filler.Id}},
		}),
		sendStep("{{steps.feedback.member}} found it {{steps.feedback.rating}}: {{steps.feedback.comment}}", nil),
	}})
	if listed := a.channelWorkflows(t, mia, acme, general.Id); len(listed) != 1 || listed[0].Form != nil {
		t.Errorf("workflows of the channel = %+v, want no form at the start", listed)
	}
	run := a.start(t, ada, acme, general.Id, feedback.Id)
	waiting := a.waiting(t, ada, acme, run)
	asked := a.asked(t, mia, acme, general.Id)
	if waiting.WaitingFor == nil || waiting.WaitingFor.MessageId != asked.Id {
		t.Errorf("waiting run = %+v", waiting)
	}
	actions := asked.Actions
	if actions.Kind == nil || *actions.Kind != openapi.ActionsForm || len(actions.Buttons) != 1 || actions.Buttons[0].Label != "Give feedback" ||
		actions.Buttons[0].Style != openapi.ButtonPrimary || len(actions.Choosers.Members) != 1 {
		t.Errorf("buttons = %+v", actions)
	}
	if asked.Body != "**How was it?**\n\nTell us <\\@channel>" {
		t.Errorf("body = %q", asked.Body)
	}

	form := into[openapi.Form](t, a.openForm(t, mia, acme, asked), http.StatusOK)
	if form.Title != "How was it?" || form.Intro != "Tell us <@channel>" || len(form.Fields) != 2 || form.Fields[0].Options == nil {
		t.Errorf("form = %+v", form)
	}
	secret := a.token(t, ada, acme, feedback.Bot.Id, allScopes...).Secret
	path := messagePath(acme, general.Id, asked.Id)
	plain := a.say(t, ada, acme, general.Id, "no form here")
	for name, test := range map[string]struct {
		got    answer
		status int
		code   string
	}{
		"somebody not named":          {a.openForm(t, ben, acme, asked), http.StatusForbidden, "forbidden"},
		"somebody of another space":   {a.openForm(t, eve, acme, asked), http.StatusNotFound, "not_found"},
		"the path of another space":   {a.call(t, eve, http.MethodGet, conversationPath(globex, general.Id, "/messages/", asked.Id.String(), "/form"), nil), http.StatusNotFound, "not_found"},
		"a token":                     {a.asBot(t, secret, http.MethodGet, path+"/form", nil), http.StatusForbidden, "forbidden"},
		"a message without a form":    {a.openForm(t, mia, acme, plain), http.StatusNotFound, "not_found"},
		"sent by somebody not named":  {a.submit(t, ben, acme, asked, object{"rating": "Good"}), http.StatusForbidden, "forbidden"},
		"sent by a token":             {a.asBot(t, secret, http.MethodPost, path+"/submissions", object{"answers": object{"rating": "Good"}}), http.StatusForbidden, "forbidden"},
		"sent from another space":     {a.submit(t, eve, acme, asked, object{"rating": "Good"}), http.StatusNotFound, "not_found"},
		"sent to a message without":   {a.submit(t, mia, acme, plain, object{"rating": "Good"}), http.StatusNotFound, "not_found"},
		"sent by the path of another": {a.call(t, eve, http.MethodPost, conversationPath(globex, general.Id, "/messages/", asked.Id.String(), "/submissions"), object{"answers": object{}}), http.StatusNotFound, "not_found"},
	} {
		if !test.got.failed(t, test.status, test.code) {
			t.Errorf("%s: status %d, body %q", name, test.got.status, test.got.body)
		}
	}
	// The button opens the form; choosing it does nothing.
	if got := a.choose(t, mia, acme, asked, "Give feedback"); !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"buttonId: invalid"}) {
		t.Errorf("choice of the button of a form: status %d, body %q", got.status, got.body)
	}
	if got := a.submit(t, mia, acme, asked, object{"comment": "Fine"}); !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"answers.rating: required"}) {
		t.Errorf("form without a required answer: status %d, body %q", got.status, got.body)
	}

	// Sent twice at the same moment: one decides.
	answers := make([]answer, 2)
	var wg sync.WaitGroup
	for i, rating := range []string{"Good", "Bad"} {
		wg.Go(func() {
			answers[i] = a.submit(t, mia, acme, asked, object{"rating": rating, "comment": "Nice <@channel>"})
		})
	}
	wg.Wait()
	var sent openapi.Message
	decided, refused := 0, 0
	for _, got := range answers {
		switch {
		case got.status == http.StatusCreated:
			decided++
			sent = into[openapi.Message](t, got, http.StatusCreated)
			if location := got.header.Get("Location"); location != path {
				t.Errorf("Location = %q, want the route of the message", location)
			}
		case got.failed(t, http.StatusConflict, "action_closed"):
			refused++
		default:
			t.Errorf("form sent at the same moment: status %d, body %q", got.status, got.body)
		}
	}
	if decided != 1 || refused != 1 {
		t.Fatalf("%d forms decided and %d were refused, want one each", decided, refused)
	}
	if sent.Actions == nil || sent.Actions.State != openapi.ActionsDecided || sent.Actions.Choice == nil || sent.Actions.Choice.Member.Id != filler.Id {
		t.Errorf("message after the form = %+v", sent.Actions)
	}
	if got := a.openForm(t, mia, acme, asked); !got.failed(t, http.StatusConflict, "action_closed") {
		t.Errorf("form after it was sent: status %d, body %q", got.status, got.body)
	}

	detail := a.ended(t, ada, acme, run)
	if detail.State != "succeeded" || len(detail.Steps) != 3 || detail.Steps[1].Type != "form" || detail.Steps[1].Member == nil || detail.Steps[1].Member.Id != filler.Id {
		t.Fatalf("ended run = %+v", detail)
	}
	last := a.last(t, ada, acme, general.Id)
	if last.Body != "<@"+filler.Id.String()+"> found it Good: Nice <\\@channel>" && last.Body != "<@"+filler.Id.String()+"> found it Bad: Nice <\\@channel>" {
		t.Errorf("body = %q", last.Body)
	}
	// The run took the answers from the message, and they went with its end.
	if n := a.count(t, "select count(*) from message_actions where message_id = $1 and answers is null and form is not null", asked.Id); n != 1 {
		t.Error("the message keeps the answers the run took")
	}
	if n := a.count(t, "select count(*) from workflow_runs where id = $1 and variables is null", run.Id); n != 1 {
		t.Error("the ended run keeps its answers")
	}
}

// A form expires, goes with its message and closes with its run as buttons do (docs/specification.md 3.7).
func TestAFormExpiresAndGoesWithItsMessageOrItsRun(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	filler := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	ask := a.running(t, ada, acme, general.Id, "Ask", object{"steps": []object{
		sendStep("A question follows", nil),
		formStep("q", "Question", []object{formField("answer", "text", nil)}, object{"to": object{"kind": "run_channel"}, "expiresInHours": 1}),
		sendStep("not reached", nil),
	}})

	expiring := a.start(t, mia, acme, general.Id, ask.Id)
	a.waiting(t, ada, acme, expiring)
	asked := a.asked(t, mia, acme, general.Id)
	a.sql(t, "update message_actions set expires_at = now() - interval '1 second' where message_id = $1", asked.Id)
	if got := a.openForm(t, mia, acme, asked); !got.failed(t, http.StatusConflict, "action_closed") {
		t.Errorf("form past its time: status %d, body %q", got.status, got.body)
	}
	if got := a.submit(t, mia, acme, asked, object{"answer": "late"}); !got.failed(t, http.StatusConflict, "action_closed") {
		t.Errorf("form sent past its time: status %d, body %q", got.status, got.body)
	}
	a.sql(t, "update river.river_job set state = 'available', scheduled_at = now() where kind = 'message_actions_expire'")
	if detail := a.ended(t, ada, acme, expiring); detail.State != "expired" || len(detail.Steps) != 2 || detail.Steps[1].Outcome != "expired" || detail.Steps[1].Member != nil {
		t.Errorf("run whose form expired = %+v", detail)
	}

	deleted := a.start(t, mia, acme, general.Id, ask.Id)
	a.waiting(t, ada, acme, deleted)
	var message openapi.Message
	eventually(t, "the second form", func() bool {
		message = a.last(t, mia, acme, general.Id)
		return message.Actions != nil && message.Id != asked.Id
	})
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, general.Id, message.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	if detail := a.ended(t, ada, acme, deleted); detail.State != "cancelled" {
		t.Errorf("run whose form was deleted = %+v", detail)
	}
	if got := a.openForm(t, mia, acme, message); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("form of a deleted message: status %d, body %q", got.status, got.body)
	}

	cancelled := a.start(t, mia, acme, general.Id, ask.Id)
	a.waiting(t, ada, acme, cancelled)
	var third openapi.Message
	eventually(t, "the third form", func() bool {
		third = a.last(t, mia, acme, general.Id)
		return third.Actions != nil && third.Actions.State == openapi.ActionsOpen
	})
	into[openapi.WorkflowRunDetail](t, a.call(t, ada, http.MethodPut, workflowPath(acme, ask.Id, "/runs/", cancelled.Id.String(), "/cancellation"), nil), http.StatusOK)
	if got := a.submit(t, mia, acme, third, object{"answer": "too late"}); !got.failed(t, http.StatusConflict, "action_closed") {
		t.Errorf("form of a cancelled run: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from messages where body = 'not reached'"); n != 0 {
		t.Error("a run went on without the form")
	}

	// A form sent just before its run is cancelled, its job not yet done: its answers go with the run, which never takes
	// them.
	answered := a.start(t, mia, acme, general.Id, ask.Id)
	a.waiting(t, ada, acme, answered)
	var fourth openapi.Message
	eventually(t, "the fourth form", func() bool {
		fourth = a.last(t, mia, acme, general.Id)
		return fourth.Actions != nil && fourth.Actions.State == openapi.ActionsOpen && fourth.Id != third.Id
	})
	a.sql(t, `update message_actions set state = 'decided', button_id = (buttons->0->>'id')::uuid, chosen_by = $2, chosen_at = now(),
		answers = '{"answer":"never taken"}', job_id = null where message_id = $1`, fourth.Id, filler.Id)
	into[openapi.WorkflowRunDetail](t, a.call(t, ada, http.MethodPut, workflowPath(acme, ask.Id, "/runs/", answered.Id.String(), "/cancellation"), nil), http.StatusOK)
	if n := a.count(t, "select count(*) from message_actions where message_id = $1 and answers is not null", fourth.Id); n != 0 {
		t.Error("the answers of a form whose run was cancelled stayed with its message")
	}
}

// The access request carries the answers a person gave in runs that have not ended; the history of a run shows who
// filled a form in, never what (docs/specification.md 3.1, 3.25).
func TestTheAnswersAreInTheAccessRequestAndNotInTheHistory(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	starter := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	leave := a.running(t, ada, acme, general.Id, "Leave", object{"steps": []object{
		formStep("leave", "Days off", []object{formField("reason", "text", object{"required": true}), formField("day", "date", nil)}, nil),
		askStep("approval", "{{steps.leave.member}} asks for a day off", nil, []string{"Approve"}, nil),
	}})
	run := into[openapi.WorkflowRun](t, a.startWith(t, mia, acme, general.Id, leave.Id, object{"reason": "A wedding", "day": "2031-07-14"}), http.StatusCreated)
	waiting := a.waiting(t, ada, acme, run)
	if len(waiting.Steps) != 1 || waiting.Steps[0].Member == nil || waiting.Steps[0].Member.Id != starter.Id {
		t.Errorf("history of the waiting run = %+v", waiting.Steps)
	}
	raw := a.call(t, ada, http.MethodGet, workflowPath(acme, leave.Id, "/runs/", run.Id.String()), nil)
	if strings.Contains(string(raw.body), "A wedding") || strings.Contains(string(raw.body), "2031-07-14") {
		t.Errorf("the history carries the answers: %s", raw.body)
	}

	own := exported[openapi.AccountExport](t, a, mia, "/api/v1/account/export", "nacho-account")
	if len(own.Spaces) != 1 || own.Spaces[0].FormAnswers == nil || len(*own.Spaces[0].FormAnswers) != 1 {
		t.Fatalf("answers in the access request = %+v", own.Spaces)
	}
	got := (*own.Spaces[0].FormAnswers)[0]
	if got.RunId != run.Id || got.WorkflowId != leave.Id || got.WorkflowName != "Leave" || got.Title != "Days off" || len(got.Answers) != 2 ||
		got.Answers[0] != (openapi.ExportedFormAnswer{Key: "reason", Label: "Reason", Value: "A wedding"}) || got.Answers[1].Value != "2031-07-14" {
		t.Errorf("answers in the access request = %+v", got)
	}
	theirs := exported[openapi.AccountExport](t, a, ada, "/api/v1/account/export", "nacho-account")
	if answers := theirs.Spaces[0].FormAnswers; answers == nil || len(*answers) != 0 {
		t.Errorf("answers in the access request of somebody who filled in nothing = %+v", answers)
	}
	// The button of the waiting run names who chose the same way; it is no form.
	asked := a.asked(t, ada, acme, general.Id)
	if got := a.choose(t, ada, acme, asked, "Approve"); got.status != http.StatusCreated {
		t.Fatalf("choice: status %d, body %q", got.status, got.body)
	}
	a.ended(t, ada, acme, run)
	if after := exported[openapi.AccountExport](t, a, mia, "/api/v1/account/export", "nacho-account"); after.Spaces[0].FormAnswers == nil || len(*after.Spaces[0].FormAnswers) != 0 {
		t.Errorf("answers of an ended run in the access request = %+v", after.Spaces[0].FormAnswers)
	}
	if after := exported[openapi.AccountExport](t, a, ada, "/api/v1/account/export", "nacho-account"); after.Spaces[0].FormAnswers == nil || len(*after.Spaces[0].FormAnswers) != 0 {
		t.Errorf("a choice in the access request as answers = %+v", after.Spaces[0].FormAnswers)
	}
}

// A form sent whose answers no run has taken yet: the access request carries them with the choice.
func TestAnswersWaitingForTheRunAreInTheAccessRequest(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	filler := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	ask := a.running(t, ada, acme, general.Id, "Ask", object{"steps": []object{
		sendStep("A question follows", nil),
		formStep("q", "Question", []object{formField("answer", "text", nil)}, object{"to": object{"kind": "run_channel"}}),
	}})
	run := a.start(t, mia, acme, general.Id, ask.Id)
	a.waiting(t, ada, acme, run)
	asked := a.asked(t, mia, acme, general.Id)
	// The job that would tell the run waits until the export is read.
	release, blocked := a.holdWorkflow(t, ask.Id)
	if got := a.submit(t, mia, acme, asked, object{"answer": "Soon"}); got.status != http.StatusCreated {
		t.Fatalf("form: status %d, body %q", got.status, got.body)
	}
	eventually(t, "the engine waiting to note the form", blocked)
	own := exported[openapi.AccountExport](t, a, mia, "/api/v1/account/export", "nacho-account")
	choices := own.Spaces[0].Choices
	if choices == nil || len(*choices) != 1 || (*choices)[0].Answers == nil || len(*(*choices)[0].Answers) != 1 || (*(*choices)[0].Answers)[0].Value != "Soon" {
		t.Errorf("choices in the access request = %+v", choices)
	}
	// The export of the Space says that the message carried a form and who sent it, never what.
	space, raw := exportedWithBody[openapi.SpaceExport](t, a, ada, spacePath(acme, "/export"), "nacho-acme")
	var found *openapi.ExportedActions
	for _, message := range space.Messages {
		if message.Id == asked.Id {
			found = message.Actions
		}
	}
	if found == nil || found.Kind != openapi.ActionsForm || found.State != openapi.ActionsDecided || found.Choice == nil || found.Choice.MemberId != filler.Id {
		t.Errorf("exported form = %+v", found)
	}
	if strings.Contains(string(raw), "Soon") {
		t.Error("the export of the Space carries an answer")
	}
	release()
	a.ended(t, ada, acme, run)
	after := exported[openapi.AccountExport](t, a, mia, "/api/v1/account/export", "nacho-account")
	if choices := after.Spaces[0].Choices; choices == nil || len(*choices) != 1 || (*choices)[0].Answers != nil {
		t.Errorf("choices in the access request once the run took the answers = %+v", choices)
	}
}

// What an answer names may be gone when a later step uses it: a member who left gets no direct message, and a
// channel the bot of the workflow is not in takes none of its messages.
func TestAnAnswerThatNamesWhatIsGoneFailsTheRun(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia, ben := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "ben")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	leaving := a.join(t, ada, acme, ben, "member")
	general := a.mainChannel(t, ada, acme)
	random := a.channel(t, ada, acme, "random", nil)
	fields := []object{formField("who", "member", nil), formField("room", "channel", nil)}
	direct := a.running(t, ada, acme, general.Id, "Direct", object{"steps": []object{
		formStep("pick", "Pick", fields, nil),
		askStep("go", "Go on?", nil, []string{"Go"}, nil),
		sendStep("For you", object{"kind": "variable", "variable": "steps.pick.who"}),
	}})
	run := into[openapi.WorkflowRun](t, a.startWith(t, mia, acme, general.Id, direct.Id, object{"who": leaving.Id}), http.StatusCreated)
	a.waiting(t, ada, acme, run)
	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/members/", leaving.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	if got := a.choose(t, mia, acme, a.asked(t, mia, acme, general.Id), "Go"); got.status != http.StatusCreated {
		t.Fatalf("choice: status %d, body %q", got.status, got.body)
	}
	if detail := a.ended(t, ada, acme, run); detail.State != "failed" || detail.Failure == nil || *detail.Failure != openapi.WorkflowRunFailureRecipientGone {
		t.Errorf("run to a member who left = %+v", detail)
	}
	// Who is gone is no answer at all any more.
	if got := a.startWith(t, mia, acme, general.Id, direct.Id, object{"who": leaving.Id}); !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"answers.who: invalid"}) {
		t.Errorf("start naming a member who left: status %d, body %q", got.status, got.body)
	}

	room := a.running(t, ada, acme, general.Id, "Room", object{"steps": []object{
		formStep("pick", "Pick", fields, nil),
		sendStep("Into the room", object{"kind": "variable", "variable": "steps.pick.room"}),
	}})
	run = into[openapi.WorkflowRun](t, a.startWith(t, mia, acme, general.Id, room.Id, object{"room": random.Id}), http.StatusCreated)
	if detail := a.ended(t, ada, acme, run); detail.State != "failed" || detail.Failure == nil || *detail.Failure != openapi.WorkflowRunFailureNoAccess {
		t.Errorf("run into a channel without the bot = %+v", detail)
	}
	// An optional member left empty is no recipient.
	run = into[openapi.WorkflowRun](t, a.startWith(t, mia, acme, general.Id, direct.Id, object{}), http.StatusCreated)
	a.waiting(t, ada, acme, run)
	var asked openapi.Message
	eventually(t, "the second question", func() bool {
		asked = a.last(t, mia, acme, general.Id)
		return asked.Actions != nil && asked.Actions.State == openapi.ActionsOpen
	})
	if got := a.choose(t, mia, acme, asked, "Go"); got.status != http.StatusCreated {
		t.Fatalf("choice: status %d, body %q", got.status, got.body)
	}
	if detail := a.ended(t, ada, acme, run); detail.State != "failed" || detail.Failure == nil || *detail.Failure != openapi.WorkflowRunFailureInvalid {
		t.Errorf("run to an empty answer = %+v", detail)
	}
}

// Reading and sending a form need what choosing a button needs: nobody outside the conversation, the private one
// included, fills it in, and an archived channel takes no form (docs/specification.md 3.7).
func TestWhoMayNotFillInAForm(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia, ben := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "ben")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member")
	a.join(t, ada, acme, ben, "member")
	ops := a.channel(t, ada, acme, "ops", nil)
	a.addTo(t, ada, acme, ops.Id, miaMember.Id)
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	ask := a.running(t, ada, acme, ops.Id, "Ask", object{"steps": []object{
		sendStep("Hello", nil),
		formStep("ask", "Well?", []object{formField("why", "text", nil)}, object{"to": object{"kind": "run_channel"}}),
	}})
	a.activate(t, ada, acme, ask.Id, secret.Id)

	a.waiting(t, ada, acme, a.start(t, ada, acme, ops.Id, ask.Id))
	asked := a.asked(t, ada, acme, ops.Id)
	a.waiting(t, ada, acme, a.start(t, ada, acme, secret.Id, ask.Id))
	hidden := a.asked(t, ada, acme, secret.Id)

	for name, test := range map[string]struct {
		got    answer
		status int
		code   string
	}{
		// Ben has not joined the public channel: as for a choice.
		"read by somebody outside the channel":   {a.openForm(t, ben, acme, asked), http.StatusForbidden, "forbidden"},
		"sent by somebody outside the channel":   {a.submit(t, ben, acme, asked, object{"why": "x"}), http.StatusForbidden, "forbidden"},
		"read by somebody outside a private one": {a.openForm(t, mia, acme, hidden), http.StatusNotFound, "not_found"},
		"sent by somebody outside a private one": {a.submit(t, mia, acme, hidden, object{"why": "x"}), http.StatusNotFound, "not_found"},
	} {
		if !test.got.failed(t, test.status, test.code) {
			t.Errorf("%s: status %d, body %q", name, test.got.status, test.got.body)
		}
	}
	if n := a.count(t, "select count(*) from message_actions where state <> 'open' or answers is not null"); n != 0 {
		t.Errorf("%d forms were decided by a refused request", n)
	}

	// An archived channel takes no form, and does not show it either.
	current := a.conversation(t, ada, acme, ops.Id)
	if got := a.patchChannel(t, ada, acme, current, object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}
	if got := a.openForm(t, mia, acme, asked); !got.failed(t, http.StatusConflict, "conversation_archived") {
		t.Errorf("read in an archived channel: status %d, body %q", got.status, got.body)
	}
	if got := a.submit(t, mia, acme, asked, object{"why": "x"}); !got.failed(t, http.StatusConflict, "conversation_archived") {
		t.Errorf("sent in an archived channel: status %d, body %q", got.status, got.body)
	}
}

// The largest answers a form takes fit into the request, at the start and in a message: every field a long text of
// the most characters, each four bytes in UTF-8.
func TestTheLargestAnswersFit(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	fields := make([]object, chat.MaxFormFields)
	answers := object{}
	for i := range fields {
		key := "f" + strings.Repeat("x", i)
		fields[i] = formField(key, "long_text", nil)
		answers[key] = strings.Repeat("😀", chat.MaxFormLongTextLength)
	}
	big := a.running(t, ada, acme, general.Id, "Big", object{"steps": []object{
		formStep("first", "First", fields, nil),
		formStep("second", "Second", fields, object{"to": object{"kind": "run_channel"}}),
	}})
	run := into[openapi.WorkflowRun](t, a.startWith(t, ada, acme, general.Id, big.Id, answers), http.StatusCreated)
	a.waiting(t, ada, acme, run)
	asked := a.asked(t, ada, acme, general.Id)
	if got := a.submit(t, ada, acme, asked, answers); got.status != http.StatusCreated {
		t.Errorf("the largest answers in a message: status %d, body %.200q", got.status, got.body)
	}
	if detail := a.ended(t, ada, acme, run); detail.State != "succeeded" {
		t.Errorf("run = %+v", detail)
	}
}
