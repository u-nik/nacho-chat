//go:build integration

package api_test

import (
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
	"github.com/u-nik/nacho-chat/apps/server/internal/workflows"
)

func workflowPath(space openapi.Space, workflow uuid.UUID, rest ...string) string {
	return spacePath(space, "/workflows/", workflow.String()) + strings.Join(rest, "")
}

// sendStep is a step that sends text; to is its destination, nil for the channel of the run.
func sendStep(text string, to object) object {
	if to == nil {
		to = object{"kind": "run_channel"}
	}
	return object{"id": uuid.NewString(), "type": "send_message", "to": to, "text": text}
}

// workflow creates a workflow as a draft; body may add to or replace what is sent. Without a bot of its own in body,
// it acts as a bot created with it.
func (a *app) workflow(t *testing.T, who *person, space openapi.Space, name string, body object) openapi.Workflow {
	t.Helper()
	request := object{"name": name, "trigger": object{"kind": "manual"}, "steps": []object{sendStep("Hello from "+name, nil)}}
	for key, value := range body {
		request[key] = value
	}
	if request["botId"] == nil && request["bot"] == nil {
		request["bot"] = object{"name": name + " bot"}
	}
	return savedWorkflow(t, a.call(t, who, http.MethodPost, spacePath(space, "/workflows"), request), http.StatusCreated)
}

// savedWorkflow reads the answer of a save without the secret it may carry (savedWithSecret).
func savedWorkflow(t *testing.T, got answer, status int) openapi.Workflow {
	t.Helper()
	workflow, _ := savedWithSecret(t, got, status)
	return workflow
}

// savedWithSecret reads the answer of a save: the workflow, and the secret if the save created one. The answer of a
// creation also lists the places that still need a choice (created).
func savedWithSecret(t *testing.T, got answer, status int) (openapi.Workflow, *string) {
	t.Helper()
	var secret *string
	var raw []byte
	var err error
	if status == http.StatusCreated {
		saved := into[openapi.CreatedWorkflow](t, got, status)
		secret = saved.Secret
		raw, err = json.Marshal(saved)
	} else {
		saved := into[openapi.SavedWorkflow](t, got, status)
		secret = saved.Secret
		raw, err = json.Marshal(saved)
	}
	if err != nil {
		t.Fatal(err)
	}
	var workflow map[string]any
	if err := json.Unmarshal(raw, &workflow); err != nil {
		t.Fatal(err)
	}
	delete(workflow, "secret")
	delete(workflow, "gaps")
	if raw, err = json.Marshal(workflow); err != nil {
		t.Fatal(err)
	}
	var read openapi.Workflow
	if err := json.Unmarshal(raw, &read); err != nil {
		t.Fatal(err)
	}
	return read, secret
}

// publish publishes a workflow as who.
func (a *app) publish(t *testing.T, who *person, space openapi.Space, workflow uuid.UUID) openapi.Workflow {
	t.Helper()
	return into[openapi.Workflow](t, a.call(t, who, http.MethodPut, workflowPath(space, workflow, "/publication"), nil), http.StatusOK)
}

// activate switches a workflow on in a channel as who.
func (a *app) activate(t *testing.T, who *person, space openapi.Space, workflow, channel uuid.UUID) openapi.WorkflowChannel {
	t.Helper()
	switched := a.call(t, who, http.MethodPut, workflowPath(space, workflow, "/channels/", channel.String()), nil)
	return into[openapi.WorkflowChannel](t, switched, http.StatusOK)
}

// running creates a workflow, publishes it and switches it on in a channel.
func (a *app) running(t *testing.T, who *person, space openapi.Space, channel uuid.UUID, name string, body object) openapi.Workflow {
	t.Helper()
	created := a.workflow(t, who, space, name, body)
	a.activate(t, who, space, created.Id, channel)
	return a.publish(t, who, space, created.Id)
}

// startRun asks to start a workflow by hand in a channel, with a client ID of its own unless one is given.
func (a *app) startRun(t *testing.T, who *person, space openapi.Space, channel, workflow uuid.UUID, clientID ...string) answer {
	t.Helper()
	id := uuid.NewString()
	if len(clientID) > 0 {
		id = clientID[0]
	}
	return a.call(t, who, http.MethodPost, conversationPath(space, channel, "/workflow-runs"), object{"workflowId": workflow, "clientId": id})
}

// start starts a workflow by hand in a channel.
func (a *app) start(t *testing.T, who *person, space openapi.Space, channel, workflow uuid.UUID) openapi.WorkflowRun {
	t.Helper()
	return into[openapi.WorkflowRun](t, a.startRun(t, who, space, channel, workflow), http.StatusCreated)
}

// ended waits until a run has ended and returns it with its steps, as who reads the history.
func (a *app) ended(t *testing.T, who *person, space openapi.Space, run openapi.WorkflowRun) openapi.WorkflowRunDetail {
	t.Helper()
	var detail openapi.WorkflowRunDetail
	eventually(t, "the end of the run", func() bool {
		detail = into[openapi.WorkflowRunDetail](t, a.call(t, who, http.MethodGet, workflowPath(space, run.WorkflowId, "/runs/", run.Id.String()), nil), http.StatusOK)
		return detail.EndedAt != nil
	})
	return detail
}

// last returns the newest message of a conversation as who reads it.
func (a *app) last(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID) openapi.Message {
	t.Helper()
	history := a.history(t, who, space, conversation, "")
	if len(history) == 0 {
		t.Fatal("the conversation is empty")
	}
	return history[len(history)-1]
}

// Through the API, somebody who manages bots creates a workflow, publishes it and switches it on in a channel, and a
// member of that channel starts it and sees the message of the bot there, labeled with the workflow
// (docs/specification.md 3.25).
func TestAMemberStartsAWorkflowAndSeesTheMessageOfItsBot(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)

	created := a.call(t, ada, http.MethodPost, spacePath(acme, "/workflows"), object{
		"name": "Welcome", "emoji": "👋", "description": "Greets whoever asks", "timeZone": "Europe/Berlin",
		"bot": object{"name": "Greeter"}, "trigger": object{"kind": "manual"},
		"steps": []object{sendStep("Welcome {{trigger.member}} to {{trigger.channel}}, says {{workflow.name}} at {{trigger.time}}", nil)},
	})
	welcome := savedWorkflow(t, created, http.StatusCreated)
	if location := created.header.Get("Location"); location != workflowPath(acme, welcome.Id) {
		t.Errorf("Location = %q, want the route of the workflow", location)
	}
	if created.header.Get("ETag") != welcome.Etag || welcome.State != openapi.WorkflowStateDraft || welcome.Bot.Name != "Greeter" ||
		welcome.InactiveReason == nil || *welcome.InactiveReason != openapi.WorkflowInactiveReasonDraft || welcome.TimeZone != "Europe/Berlin" {
		t.Errorf("created workflow = %+v, ETag %q", welcome, created.header.Get("ETag"))
	}
	// A draft never runs, switched on or not.
	a.activate(t, ada, acme, welcome.Id, general.Id)
	if got := a.startRun(t, mia, acme, general.Id, welcome.Id); !got.failed(t, http.StatusConflict, "workflow_draft") {
		t.Errorf("start of a draft: status %d, body %q", got.status, got.body)
	}
	listed := into[openapi.ChannelWorkflowList](t, a.call(t, mia, http.MethodGet, conversationPath(acme, general.Id, "/workflows"), nil), http.StatusOK)
	if len(listed.Items) != 0 {
		t.Errorf("the channel lists the draft: %+v", listed.Items)
	}

	published := a.publish(t, ada, acme, welcome.Id)
	if published.State != openapi.WorkflowStatePublished || published.InactiveReason != nil || published.ChannelCount != 1 {
		t.Errorf("published workflow = %+v", published)
	}
	listed = into[openapi.ChannelWorkflowList](t, a.call(t, mia, http.MethodGet, conversationPath(acme, general.Id, "/workflows"), nil), http.StatusOK)
	if len(listed.Items) != 1 || listed.Items[0].Id != welcome.Id || listed.Items[0].Name != "Welcome" || listed.Items[0].Emoji != "👋" ||
		listed.Items[0].Description != "Greets whoever asks" || !listed.Items[0].Startable {
		t.Fatalf("workflows of the channel = %+v", listed.Items)
	}

	started := a.startRun(t, mia, acme, general.Id, welcome.Id)
	run := into[openapi.WorkflowRun](t, started, http.StatusCreated)
	if location := started.header.Get("Location"); location != workflowPath(acme, welcome.Id, "/runs/", run.Id.String()) {
		t.Errorf("Location = %q, want the route of the run", location)
	}
	if run.WorkflowId != welcome.Id || run.ConversationId == nil || *run.ConversationId != general.Id || run.StartedBy == nil || run.StartedBy.Id != member.Id {
		t.Errorf("started run = %+v", run)
	}
	detail := a.ended(t, ada, acme, run)
	if detail.State != "succeeded" || detail.Failure != nil || len(detail.Steps) != 1 || detail.Steps[0].Outcome != "succeeded" ||
		detail.Steps[0].Type != "send_message" {
		t.Fatalf("ended run = %+v", detail)
	}

	message := a.last(t, mia, acme, general.Id)
	if message.Author.Id != welcome.Bot.Id || message.Author.Kind != openapi.MemberKindBot {
		t.Errorf("author = %+v, want the bot of the workflow", message.Author)
	}
	if message.Label == nil || message.Label.Name == nil || *message.Label.Name != "Welcome" || message.Label.Emoji == nil || *message.Label.Emoji != "👋" {
		t.Errorf("label = %+v, want the name and the emoji of the workflow", message.Label)
	}
	want := "Welcome <@" + member.Id.String() + "> to <#" + general.Id.String() + ">, says Welcome at "
	if !strings.HasPrefix(message.Body, want) || (!strings.HasSuffix(message.Body, " CET") && !strings.HasSuffix(message.Body, " CEST")) {
		t.Errorf("body = %q, want it to start with %q and to end with the time in the zone of the workflow", message.Body, want)
	}
	// A member is inserted as a mention, and so notifies the person.
	if len(message.Mentions) != 1 || message.Mentions[0].Id != member.Id {
		t.Errorf("mentions = %+v, want who started the run", message.Mentions)
	}
	// The history holds no content: the variables of the run and its copy of the steps went when it ended.
	if n := a.count(t, "select count(*) from workflow_runs where id = $1 and variables is null and steps = '[]' and position is null and job_id is null", run.Id); n != 1 {
		t.Error("the ended run keeps its variables, its steps, its position or its job")
	}

	// Only whoever manages bots reads the history.
	if got := a.call(t, mia, http.MethodGet, workflowPath(acme, welcome.Id, "/runs"), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("history for a member: status %d, body %q", got.status, got.body)
	}
	runs := into[openapi.WorkflowRunList](t, a.call(t, ada, http.MethodGet, workflowPath(acme, welcome.Id, "/runs"), nil), http.StatusOK)
	if ids := runIDs(runs.Items); !slices.Equal(ids, []uuid.UUID{run.Id}) {
		t.Errorf("history = %v, want the one run", ids)
	}
}

func runIDs(runs []openapi.WorkflowRun) []uuid.UUID {
	ids := make([]uuid.UUID, 0, len(runs))
	for _, run := range runs {
		ids = append(ids, run.Id)
	}
	return ids
}

// saved is the whole record of a workflow as its form sends it; changes replaces fields.
func saved(workflow openapi.Workflow, changes object) object {
	body := object{
		"name": workflow.Name, "description": workflow.Description, "emoji": workflow.Emoji, "timeZone": workflow.TimeZone,
		"trigger": workflow.Trigger, "steps": workflow.Steps, "mentionChannel": workflow.MentionChannel,
	}
	for key, value := range changes {
		body[key] = value
	}
	return body
}

// save saves a workflow with the version that was read.
func (a *app) save(t *testing.T, who *person, space openapi.Space, workflow openapi.Workflow, changes object) openapi.Workflow {
	t.Helper()
	got := a.call(t, who, http.MethodPut, workflowPath(space, workflow.Id), saved(workflow, changes), ifMatch(workflow.Etag))
	return savedWorkflow(t, got, http.StatusOK)
}

func (a *app) getWorkflow(t *testing.T, who *person, space openapi.Space, workflow uuid.UUID) openapi.Workflow {
	t.Helper()
	return into[openapi.Workflow](t, a.call(t, who, http.MethodGet, workflowPath(space, workflow), nil), http.StatusOK)
}

func (a *app) channelWorkflows(t *testing.T, who *person, space openapi.Space, channel uuid.UUID) []openapi.ChannelWorkflow {
	t.Helper()
	return into[openapi.ChannelWorkflowList](t, a.call(t, who, http.MethodGet, conversationPath(space, channel, "/workflows"), nil), http.StatusOK).Items
}

func (a *app) workflowChannels(t *testing.T, who *person, space openapi.Space, workflow uuid.UUID) openapi.WorkflowChannelList {
	t.Helper()
	return into[openapi.WorkflowChannelList](t, a.call(t, who, http.MethodGet, workflowPath(space, workflow, "/channels"), nil), http.StatusOK)
}

func reasonOf(reason *openapi.WorkflowInactiveReason) string {
	if reason == nil {
		return ""
	}
	return string(*reason)
}

// A workflow is saved as a whole, based on the version that was read; a save that changes nothing changes nothing.
// The audit log names the fields that changed, never their content.
func TestAWorkflowIsSavedWithTheVersionThatWasRead(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	draft := a.workflow(t, ada, acme, "Standup", nil)

	read := a.call(t, ada, http.MethodGet, workflowPath(acme, draft.Id), nil)
	if got := into[openapi.Workflow](t, read, http.StatusOK); read.header.Get("ETag") != draft.Etag || got.Etag != draft.Etag {
		t.Errorf("read: ETag %q, body %q, want %q", read.header.Get("ETag"), got.Etag, draft.Etag)
	}
	path := workflowPath(acme, draft.Id)
	body := saved(draft, object{"name": "Daily standup"})
	if got := a.call(t, ada, http.MethodPut, path, body); !got.failed(t, http.StatusPreconditionRequired, "precondition_required") {
		t.Errorf("without If-Match: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPut, path, body, ifMatch(`"7"`)); !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
		t.Errorf("an outdated version: status %d, body %q", got.status, got.body)
	}
	if got := a.getWorkflow(t, ada, acme, draft.Id); got.Name != "Standup" || got.Etag != draft.Etag {
		t.Errorf("after refused saves: %+v", got)
	}

	secret := "What did you do yesterday, {{trigger.member}}?"
	changed := a.save(t, ada, acme, draft, object{
		"name": "Daily standup", "description": "Asks for the plans\r\nof the day", "emoji": "☀️", "timeZone": "America/New_York",
		"steps": []object{sendStep(secret, nil), sendStep("", object{"kind": "variable", "variable": "trigger.member"})},
	})
	if changed.Etag == draft.Etag || changed.Name != "Daily standup" || changed.Description != "Asks for the plans\nof the day" ||
		changed.Emoji != "☀️" || changed.TimeZone != "America/New_York" || len(changed.Steps) != 2 || !changed.UpdatedAt.After(draft.UpdatedAt) {
		t.Errorf("saved workflow = %+v", changed)
	}
	// The version that was read before no longer saves.
	if got := a.call(t, ada, http.MethodPut, path, body, ifMatch(draft.Etag)); !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
		t.Errorf("the version before the save: status %d, body %q", got.status, got.body)
	}
	// The same once more changes nothing: no new version, no entry in the log.
	if again := a.save(t, ada, acme, changed, nil); again.Etag != changed.Etag {
		t.Errorf("a save that changes nothing gave the version %s, was %s", again.Etag, changed.Etag)
	}
	log := a.allAuditEvents(t, ada, acme, "?action=workflow.updated", 100)
	if len(log) != 1 {
		t.Fatalf("%d entries workflow.updated, want 1", len(log))
	}
	if got, _ := log[0].Data["changed"].([]any); !slices.Equal(got, []any{"name", "description", "emoji", "timeZone", "steps"}) {
		t.Errorf("changed = %v", log[0].Data["changed"])
	}
	if log[0].Target == nil || log[0].Target.Type != "workflow" || named(log[0].Target) != "Daily standup" {
		t.Errorf("target = %+v, want the workflow by its name", log[0].Target)
	}
	if n := a.count(t, "select count(*) from audit_events where data::text like '%yesterday%'"); n != 0 {
		t.Error("the audit log keeps the text of a step")
	}

	// What no workflow may be, a draft may not be either.
	for name, test := range map[string]struct {
		changes object
		fields  []string
	}{
		"no name":             {object{"name": " "}, []string{"name: required"}},
		"a name too long":     {object{"name": strings.Repeat("n", workflows.MaxWorkflowNameLength+1)}, []string{"name: too_long"}},
		"a long description":  {object{"description": strings.Repeat("d", workflows.MaxWorkflowDescriptionLength+1)}, []string{"description: too_long"}},
		"text as an emoji":    {object{"emoji": "sun"}, []string{"emoji: invalid"}},
		"an unknown zone":     {object{"timeZone": "Mars/Olympus"}, []string{"timeZone: invalid"}},
		"an unknown trigger":  {object{"trigger": object{"kind": "form_submitted"}}, []string{"trigger.kind: invalid"}},
		"an unknown step":     {object{"steps": []object{{"id": uuid.NewString(), "type": "loop"}}}, []string{"steps[0].type: invalid"}},
		"too many steps":      {object{"steps": manySteps(workflows.MaxStepsPerWorkflow + 1)}, []string{"steps: too_long"}},
		"a text too long":     {object{"steps": []object{sendStep(strings.Repeat("t", 10001), nil)}}, []string{"steps[0].text: too_long"}},
		"a field of no kind":  {object{"steps": []object{sendStep("Hi", object{"kind": "run_channel", "memberId": uuid.NewString()})}}, []string{"steps[0].to.memberId: not_allowed"}},
		"the same step twice": {object{"steps": twice(sendStep("Hi", nil))}, []string{"steps[1].id: invalid"}},
	} {
		got := a.call(t, ada, http.MethodPut, path, saved(changed, test.changes), ifMatch(changed.Etag))
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), test.fields) {
			t.Errorf("%s: status %d, fields %v, want %v", name, got.status, got.fields(t), test.fields)
		}
	}
	// The longest of everything is taken.
	longest := a.save(t, ada, acme, changed, object{
		"name": strings.Repeat("n", workflows.MaxWorkflowNameLength), "description": strings.Repeat("d", workflows.MaxWorkflowDescriptionLength),
		"steps": manySteps(workflows.MaxStepsPerWorkflow),
	})
	if len(longest.Steps) != workflows.MaxStepsPerWorkflow {
		t.Errorf("%d steps saved, want %d", len(longest.Steps), workflows.MaxStepsPerWorkflow)
	}
}

func manySteps(n int) []object {
	steps := make([]object, n)
	for i := range steps {
		steps[i] = sendStep("Step "+strconv.Itoa(i), nil)
	}
	return steps
}

func twice(step object) []object {
	return []object{step, step}
}

// Publishing checks everything a workflow needs to run, each gap by its field; a draft may have every one of them.
// A published workflow is saved under the same checks. Unpublishing makes it a draft again.
func TestPublishingChecksEverythingAndADraftNothing(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, bob := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	former := a.join(t, ada, acme, bob, "member")
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, former.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	general := a.mainChannel(t, ada, acme)
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{member.Id}}), http.StatusCreated)
	// A private channel of others does not exist for whoever publishes.
	hidden := a.channel(t, mia, acme, "hidden", object{"private": true})
	a.spaceSettings(t, ada, acme, object{"membersMayCreateChannels": true})
	deploy := a.bot(t, ada, acme, "Deploy")
	draft := a.workflow(t, ada, acme, "Gaps", object{"botId": deploy.Id, "steps": []object{}})

	to := func(kind, field string, id any) object { return object{"kind": kind, field: id} }
	gaps := []struct {
		name   string
		steps  []object
		fields []string
	}{
		{"no step", []object{}, []string{"steps: required"}},
		{"a step without anything", []object{{"id": uuid.NewString(), "type": "send_message"}}, []string{"steps[0].text: required", "steps[0].to: required"}},
		{"an empty text", []object{sendStep("  ", nil)}, []string{"steps[0].text: required"}},
		{"a variable nobody provides", []object{sendStep("Hi {{trigger.message}}", nil)}, []string{"steps[0].text: invalid"}},
		{"a channel without its ID", []object{sendStep("Hi", object{"kind": "channel"})}, []string{"steps[0].to.conversationId: required"}},
		{"a channel that is not there", []object{sendStep("Hi", to("channel", "conversationId", uuid.NewString()))}, []string{"steps[0].to.conversationId: invalid"}},
		{"a direct message as a channel", []object{sendStep("Hi", to("channel", "conversationId", direct.Id))}, []string{"steps[0].to.conversationId: invalid"}},
		{"a private channel of others", []object{sendStep("Hi", to("channel", "conversationId", hidden.Id))}, []string{"steps[0].to.conversationId: invalid"}},
		{"a member who is not there", []object{sendStep("Hi", to("member", "memberId", uuid.NewString()))}, []string{"steps[0].to.memberId: invalid"}},
		{"a member who was removed", []object{sendStep("Hi", to("member", "memberId", former.Id))}, []string{"steps[0].to.memberId: invalid"}},
		{"the bot itself", []object{sendStep("Hi", to("member", "memberId", deploy.Id))}, []string{"steps[0].to.memberId: invalid"}},
		{"a variable that is neither a member nor a channel", []object{sendStep("Hi", to("variable", "variable", "workflow.name"))}, []string{"steps[0].to.variable: invalid"}},
		{"the second step", []object{sendStep("Hi", nil), sendStep("Hi", to("member", "memberId", former.Id))}, []string{"steps[1].to.memberId: invalid"}},
	}
	for _, gap := range gaps {
		// A draft takes it.
		draft = a.save(t, ada, acme, draft, object{"steps": gap.steps})
		got := a.call(t, ada, http.MethodPut, workflowPath(acme, draft.Id, "/publication"), nil)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), gap.fields) {
			t.Errorf("publishing with %s: status %d, fields %v, want %v", gap.name, got.status, got.fields(t), gap.fields)
		}
	}
	if got := a.getWorkflow(t, ada, acme, draft.Id); got.State != openapi.WorkflowStateDraft {
		t.Fatalf("after refused publishing the workflow is %s", got.State)
	}

	// Complete: a channel, a member by name and one from a variable.
	draft = a.save(t, ada, acme, draft, object{"steps": []object{
		sendStep("Hi {{trigger.member}}", nil), sendStep("Hi", to("member", "memberId", member.Id)),
		sendStep("Hi", to("variable", "variable", "trigger.member")), sendStep(`Write \{{anything}}`, to("channel", "conversationId", general.Id)),
	}})
	published := a.publish(t, ada, acme, draft.Id)
	if published.State != openapi.WorkflowStatePublished || published.Etag == draft.Etag {
		t.Fatalf("published = %+v", published)
	}
	// Publishing let the bot into the channel a step names.
	if n := a.count(t, "select count(*) from conversation_members where conversation_id = $1 and member_id = $2", general.Id, deploy.Id); n != 1 {
		t.Errorf("the bot is %d times in the channel its step names", n)
	}
	// Publishing what is published changes nothing.
	if again := a.publish(t, ada, acme, draft.Id); again.Etag != published.Etag {
		t.Errorf("publishing twice gave the version %s, was %s", again.Etag, published.Etag)
	}
	if got := a.auditActions(t, ada, acme, "?action=workflow.published"); len(got) != 1 {
		t.Errorf("%d entries workflow.published, want 1", len(got))
	}

	// A published workflow is saved under the checks of publishing, and stays as it was when they refuse.
	for _, gap := range gaps {
		got := a.call(t, ada, http.MethodPut, workflowPath(acme, draft.Id), saved(published, object{"steps": gap.steps}), ifMatch(published.Etag))
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), gap.fields) {
			t.Errorf("saving a published workflow with %s: status %d, fields %v, want %v", gap.name, got.status, got.fields(t), gap.fields)
		}
	}
	if got := a.getWorkflow(t, ada, acme, draft.Id); got.Etag != published.Etag || len(got.Steps) != 4 {
		t.Errorf("after refused saves: %+v", got)
	}
	renamed := a.save(t, ada, acme, published, object{"name": "No gaps"})
	if renamed.State != openapi.WorkflowStatePublished || renamed.Name != "No gaps" {
		t.Errorf("a published workflow, saved = %+v", renamed)
	}

	// Unpublishing makes it a draft again, once.
	for range 2 {
		if got := a.call(t, ada, http.MethodDelete, workflowPath(acme, draft.Id, "/publication"), nil); got.status != http.StatusNoContent {
			t.Fatalf("unpublish: status %d, body %q", got.status, got.body)
		}
	}
	if got := a.getWorkflow(t, ada, acme, draft.Id); got.State != openapi.WorkflowStateDraft || reasonOf(got.InactiveReason) != "draft" {
		t.Errorf("unpublished = %+v", got)
	}
	if got := a.auditActions(t, ada, acme, "?action=workflow.unpublished"); len(got) != 1 {
		t.Errorf("%d entries workflow.unpublished, want 1", len(got))
	}
}

func (a *app) inChannel(t *testing.T, channel, member uuid.UUID) bool {
	t.Helper()
	return a.count(t, "select count(*) from conversation_members where conversation_id = $1 and member_id = $2", channel, member) == 1
}

// Whoever may manage bots switches a workflow on in a channel they see and may add others to: its bot joins the
// channel. A direct message takes no workflow, an archived channel no new one, and a private channel of others is
// not there (docs/specification.md 3.25).
func TestAWorkflowIsSwitchedOnInTheChannelsWhereItRuns(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, sam, mia, bob := a.person(t, "ada"), a.person(t, "sam"), a.person(t, "mia"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, sam, "admin")
	member := a.join(t, ada, acme, mia, "member")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	news := a.channel(t, ada, acme, "news", nil)
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	old := a.channel(t, ada, acme, "old", nil)
	if got := a.patchChannel(t, ada, acme, old, object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{member.Id}}), http.StatusCreated)
	welcome := a.workflow(t, ada, acme, "Welcome", nil)
	welcome = a.publish(t, ada, acme, welcome.Id)
	channelPath := func(channel uuid.UUID) string { return workflowPath(acme, welcome.Id, "/channels/", channel.String()) }

	// A member manages no workflows until the space lets members manage bots.
	for name, got := range map[string]answer{
		"list":      a.call(t, mia, http.MethodGet, spacePath(acme, "/workflows"), nil),
		"create":    a.call(t, mia, http.MethodPost, spacePath(acme, "/workflows"), object{"name": "Mine", "bot": object{"name": "Mine"}, "trigger": object{"kind": "manual"}}),
		"read":      a.call(t, mia, http.MethodGet, workflowPath(acme, welcome.Id), nil),
		"save":      a.call(t, mia, http.MethodPut, workflowPath(acme, welcome.Id), saved(welcome, object{"name": "Mine"}), ifMatch(welcome.Etag)),
		"publish":   a.call(t, mia, http.MethodPut, workflowPath(acme, welcome.Id, "/publication"), nil),
		"unpublish": a.call(t, mia, http.MethodDelete, workflowPath(acme, welcome.Id, "/publication"), nil),
		"channels":  a.call(t, mia, http.MethodGet, workflowPath(acme, welcome.Id, "/channels"), nil),
		"switch on": a.call(t, mia, http.MethodPut, channelPath(general.Id), nil),
		// Also for what is not there: the refusal says nothing about which workflows and channels there are.
		"switch on in nothing": a.call(t, mia, http.MethodPut, channelPath(uuid.New()), nil),
		"switch off":           a.call(t, mia, http.MethodDelete, channelPath(general.Id), nil),
		"runs":                 a.call(t, mia, http.MethodGet, workflowPath(acme, welcome.Id, "/runs"), nil),
		"a run":                a.call(t, mia, http.MethodGet, workflowPath(acme, welcome.Id, "/runs/", uuid.NewString()), nil),
		"cancel":               a.call(t, mia, http.MethodPut, workflowPath(acme, welcome.Id, "/runs/", uuid.NewString(), "/cancellation"), nil),
		"remove":               a.call(t, mia, http.MethodDelete, workflowPath(acme, welcome.Id), nil),
		"read nothing":         a.call(t, mia, http.MethodGet, workflowPath(acme, uuid.New()), nil),
	} {
		if !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s by a member who manages no bots: status %d, body %q", name, got.status, got.body)
		}
	}
	a.spaceSettings(t, ada, acme, object{"membersMayManageBots": true})

	// In the main channel, by its owner: the bot joins.
	if a.inChannel(t, general.Id, welcome.Bot.Id) {
		t.Fatal("the bot of a new workflow is in a channel already")
	}
	on := a.activate(t, ada, acme, welcome.Id, general.Id)
	if on.ConversationId != general.Id || on.ActivatedBy.Name != "Ada" || on.InactiveReason != nil || !a.inChannel(t, general.Id, welcome.Bot.Id) {
		t.Errorf("activation = %+v, bot in the channel: %v", on, a.inChannel(t, general.Id, welcome.Bot.Id))
	}
	// Again changes nothing.
	if again := a.activate(t, ada, acme, welcome.Id, general.Id); again.Id != on.Id || !again.ActivatedAt.Equal(on.ActivatedAt) {
		t.Errorf("switched on twice = %+v, want %+v", again, on)
	}
	log := a.allAuditEvents(t, ada, acme, "?action=workflow.activated", 100)
	if len(log) != 1 || log[0].Target == nil || log[0].Target.Type != "conversation" || log[0].Target.Id != general.Id ||
		len(log[0].Related) != 1 || log[0].Related[0].Type != "workflow" || named(&log[0].Related[0]) != "Welcome" {
		t.Errorf("entries workflow.activated = %+v, want one with the channel as its target and the workflow by its name", log)
	}

	// A public channel one has not joined: whoever manages the space may add others there, a member may not.
	if got := a.call(t, mia, http.MethodPut, channelPath(news.Id), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member in a public channel they have not joined: status %d, body %q", got.status, got.body)
	}
	if a.inChannel(t, news.Id, welcome.Bot.Id) {
		t.Error("a refused activation let the bot into the channel")
	}
	a.addTo(t, ada, acme, news.Id, member.Id)
	a.activate(t, mia, acme, welcome.Id, news.Id)
	// A private channel: for its members only.
	if got := a.call(t, sam, http.MethodPut, channelPath(secret.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("an admin in a private channel of others: status %d, body %q", got.status, got.body)
	}
	a.activate(t, ada, acme, welcome.Id, secret.Id)
	// An archived channel takes no new workflow, a direct message none at all.
	if got := a.call(t, ada, http.MethodPut, channelPath(old.Id), nil); !got.failed(t, http.StatusConflict, "conversation_archived") {
		t.Errorf("in an archived channel: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPut, channelPath(direct.Id), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("in a direct message: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPut, workflowPath(acme, uuid.New(), "/channels/", general.Id.String()), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a workflow that is not there: status %d, body %q", got.status, got.body)
	}

	// Whoever belongs to the private channel sees all three; an admin who does not sees two and a number.
	all := a.workflowChannels(t, ada, acme, welcome.Id)
	if got := channelIDs(all.Items); !slices.Equal(got, []uuid.UUID{general.Id, news.Id, secret.Id}) || all.HiddenCount != 0 {
		t.Errorf("channels for a member of all = %v and %d hidden", got, all.HiddenCount)
	}
	some := a.workflowChannels(t, sam, acme, welcome.Id)
	if got := channelIDs(some.Items); !slices.Equal(got, []uuid.UUID{general.Id, news.Id}) || some.HiddenCount != 1 {
		t.Errorf("channels for an admin outside the private one = %v and %d hidden", got, some.HiddenCount)
	}
	if got := a.getWorkflow(t, sam, acme, welcome.Id); got.ChannelCount != 3 {
		t.Errorf("channelCount = %d, want 3", got.ChannelCount)
	}
	// The admin edits the workflow all the same, and switches it off only where they see the channel.
	if got := a.call(t, sam, http.MethodDelete, channelPath(secret.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("an admin switches off in a private channel of others: status %d, body %q", got.status, got.body)
	}
	welcome = a.save(t, sam, acme, a.getWorkflow(t, sam, acme, welcome.Id), object{"description": "Says hello"})

	// Why it does not run in a channel: the channel archived, the bot out of it.
	if got := a.patchChannel(t, ada, acme, a.conversation(t, ada, acme, news.Id), object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, conversationMemberPath(acme, general.Id, welcome.Bot.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("take the bot out: status %d, body %q", got.status, got.body)
	}
	reasons := map[uuid.UUID]string{}
	for _, channel := range a.workflowChannels(t, ada, acme, welcome.Id).Items {
		reasons[channel.ConversationId] = reasonOf(channel.InactiveReason)
	}
	if reasons[news.Id] != "archived" || reasons[general.Id] != "no_access" || reasons[secret.Id] != "" {
		t.Errorf("reasons = %v", reasons)
	}
	// Everybody in the channel sees it there, and that it cannot be started now.
	if got := a.channelWorkflows(t, bob, acme, general.Id); len(got) != 1 || got[0].Id != welcome.Id || got[0].Startable {
		t.Errorf("workflows of the channel without the bot = %+v", got)
	}
	if got := a.channelWorkflows(t, ada, acme, secret.Id); len(got) != 1 || !got[0].Startable {
		t.Errorf("workflows of the private channel = %+v", got)
	}
	// Nobody outside a conversation asks what is switched on in it, and a direct message has nothing.
	if got := a.call(t, bob, http.MethodGet, conversationPath(acme, news.Id, "/workflows"), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("workflows of a public channel one has not joined: status %d, body %q", got.status, got.body)
	}
	if got := a.channelWorkflows(t, mia, acme, direct.Id); len(got) != 0 {
		t.Errorf("workflows of a direct message = %+v", got)
	}

	// Switching off leaves the bot in the channel; again is no error.
	for range 2 {
		if got := a.call(t, ada, http.MethodDelete, channelPath(secret.Id), nil); got.status != http.StatusNoContent {
			t.Fatalf("switch off: status %d, body %q", got.status, got.body)
		}
	}
	if !a.inChannel(t, secret.Id, welcome.Bot.Id) || len(a.channelWorkflows(t, ada, acme, secret.Id)) != 0 {
		t.Error("switching off took the bot out of the channel, or the channel still lists the workflow")
	}
	if got := a.auditActions(t, ada, acme, "?action=workflow.deactivated"); len(got) != 1 {
		t.Errorf("%d entries workflow.deactivated, want 1", len(got))
	}
}

func channelIDs(channels []openapi.WorkflowChannel) []uuid.UUID {
	ids := make([]uuid.UUID, 0, len(channels))
	for _, channel := range channels {
		ids = append(ids, channel.ConversationId)
	}
	return ids
}

// Only somebody who may use @channel lets a workflow use it, and a workflow without the permission fails a run that
// tries. A bot of the workflow's own stays an ordinary bot, and so does an existing one a workflow acts as.
func TestAWorkflowActsAsABotWithItsOwnPermissionToMentionEverybody(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	a.spaceSettings(t, ada, acme, object{"membersMayManageBots": true, "membersMayMentionChannel": false})
	deploy := a.bot(t, ada, acme, "Deploy")

	body := func(changes object) object {
		request := object{"name": "Alarm", "botId": deploy.Id, "trigger": object{"kind": "manual"}, "steps": []object{sendStep("<@channel> wake up", nil)}}
		for key, value := range changes {
			request[key] = value
		}
		return request
	}
	for name, test := range map[string]struct {
		changes object
		fields  []string
	}{
		"a bot and a new one":    {object{"bot": object{"name": "Another"}}, []string{"bot: not_allowed"}},
		"no bot":                 {object{"botId": nil}, []string{"botId: required"}},
		"a bot that is not one":  {object{"botId": member.Id}, []string{"botId: invalid"}},
		"a bot that is nothing":  {object{"botId": uuid.NewString()}, []string{"botId: invalid"}},
		"a new bot without name": {object{"botId": nil, "bot": object{"name": " "}}, []string{"bot.name: required"}},
		"no trigger":             {object{"trigger": object{}}, []string{"trigger.kind: required"}},
	} {
		got := a.call(t, ada, http.MethodPost, spacePath(acme, "/workflows"), body(test.changes))
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), test.fields) {
			t.Errorf("create with %s: status %d, fields %v, want %v", name, got.status, got.fields(t), test.fields)
		}
	}
	// A member who may not use @channel does not give it to a workflow.
	if got := a.call(t, mia, http.MethodPost, spacePath(acme, "/workflows"), body(object{"mentionChannel": true})); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("mentionChannel by a member who may not mention everybody: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from workflows"); n != 0 {
		t.Fatalf("%d workflows after refused requests", n)
	}
	alarm := savedWorkflow(t, a.call(t, mia, http.MethodPost, spacePath(acme, "/workflows"), body(nil)), http.StatusCreated)
	if alarm.Bot.Id != deploy.Id || alarm.MentionChannel || alarm.CreatedBy.Id != member.Id {
		t.Errorf("workflow = %+v", alarm)
	}
	a.activate(t, ada, acme, alarm.Id, general.Id)
	alarm = a.publish(t, mia, acme, alarm.Id)

	failed := a.ended(t, ada, acme, a.start(t, mia, acme, general.Id, alarm.Id))
	if failed.State != "failed" || failed.Failure == nil || *failed.Failure != openapi.WorkflowRunFailureMentionNotAllowed ||
		failed.FailedStepId == nil || len(failed.Steps) != 1 || failed.Steps[0].StepId != *failed.FailedStepId ||
		failed.Steps[0].Outcome != "failed" || failed.Steps[0].Failure == nil {
		t.Fatalf("run of a workflow that may not mention everybody = %+v", failed)
	}
	if n := a.count(t, "select count(*) from messages where conversation_id = $1", general.Id); n != 0 {
		t.Errorf("%d messages in the channel after the refused step", n)
	}
	// The member cannot set it later either; the owner can, and then the member may leave it set.
	if got := a.call(t, mia, http.MethodPut, workflowPath(acme, alarm.Id), saved(alarm, object{"mentionChannel": true}), ifMatch(alarm.Etag)); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("mentionChannel set by a member who may not mention everybody: status %d, body %q", got.status, got.body)
	}
	alarm = a.save(t, ada, acme, alarm, object{"mentionChannel": true})
	alarm = a.save(t, mia, acme, alarm, object{"description": "Wakes everybody"})
	if !alarm.MentionChannel {
		t.Fatal("a save by a member took the permission away")
	}
	if done := a.ended(t, ada, acme, a.start(t, mia, acme, general.Id, alarm.Id)); done.State != "succeeded" {
		t.Fatalf("run with the permission = %+v", done)
	}
	if message := a.last(t, mia, acme, general.Id); !message.MentionsAll || message.Author.Id != deploy.Id {
		t.Errorf("message = %+v, want one of the bot that mentions everybody", message)
	}

	// Removing the workflow leaves its bot and what it wrote.
	if got := a.call(t, ada, http.MethodDelete, workflowPath(acme, alarm.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	bots := into[openapi.BotList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/bots"), nil), http.StatusOK)
	if names := botNames(bots.Items); !slices.Equal(names, []string{"Deploy"}) || !a.inChannel(t, general.Id, deploy.Id) {
		t.Errorf("bots after the workflow went = %v, in the channel: %v", names, a.inChannel(t, general.Id, deploy.Id))
	}
	if n := a.count(t, "select count(*) from messages where conversation_id = $1", general.Id); n != 1 {
		t.Errorf("%d messages after the workflow went, want the one it sent", n)
	}
}

// The start by hand refuses at once what it can check, and the same client ID starts one run.
func TestTheStartByHandRefusesWhatItCanCheck(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, bob := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	news := a.channel(t, ada, acme, "news", nil)
	old := a.channel(t, ada, acme, "old", nil)
	quiet := a.channel(t, ada, acme, "quiet", nil)
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{member.Id}}), http.StatusCreated)
	welcome := a.running(t, ada, acme, general.Id, "Welcome", nil)
	a.activate(t, ada, acme, welcome.Id, news.Id)
	a.activate(t, ada, acme, welcome.Id, old.Id)
	if got := a.patchChannel(t, ada, acme, old, object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}
	gone := a.running(t, ada, acme, general.Id, "Gone", nil)
	if got := a.call(t, ada, http.MethodDelete, botPath(acme, gone.Bot.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove the bot: status %d, body %q", got.status, got.body)
	}

	// The same client ID again returns the run of the first call.
	client := uuid.NewString()
	first := a.startRun(t, mia, acme, general.Id, welcome.Id, client)
	run := into[openapi.WorkflowRun](t, first, http.StatusCreated)
	if run.State != "queued" || run.EndedAt != nil {
		t.Errorf("started run = %+v", run)
	}
	second := a.startRun(t, mia, acme, general.Id, welcome.Id, client)
	if again := into[openapi.WorkflowRun](t, second, http.StatusOK); again.Id != run.Id || second.header.Get("Location") != "" {
		t.Errorf("the same client ID again: run %s, Location %q, want the run %s", again.Id, second.header.Get("Location"), run.Id)
	}
	// Somebody else's same ID is another run, and so is the same ID for another channel.
	into[openapi.WorkflowRun](t, a.startRun(t, ada, acme, general.Id, welcome.Id, client), http.StatusCreated)
	a.addTo(t, ada, acme, news.Id, member.Id)
	into[openapi.WorkflowRun](t, a.startRun(t, mia, acme, news.Id, welcome.Id, client), http.StatusCreated)
	if n := a.count(t, "select count(*) from workflow_runs"); n != 3 {
		t.Errorf("%d runs, want 3", n)
	}
	if got := a.jobs(t, "workflow_run"); !slices.Equal(got, []string{"available", "available", "available"}) {
		t.Errorf("jobs = %v, want one per run", got)
	}

	// A workflow whose bot was removed runs nowhere: nobody publishes it, saves it as published or switches it on.
	for name, got := range map[string]answer{
		"publish":   a.call(t, ada, http.MethodPut, workflowPath(acme, gone.Id, "/publication"), nil),
		"save":      a.call(t, ada, http.MethodPut, workflowPath(acme, gone.Id), saved(gone, object{"name": "Still gone"}), ifMatch(gone.Etag)),
		"switch on": a.call(t, ada, http.MethodPut, workflowPath(acme, gone.Id, "/channels/", quiet.Id.String()), nil),
	} {
		if !got.failed(t, http.StatusConflict, "workflow_bot_gone") {
			t.Errorf("%s of a workflow whose bot was removed: status %d, body %q", name, got.status, got.body)
		}
	}
	if a.inChannel(t, quiet.Id, gone.Bot.Id) || a.inChannel(t, general.Id, gone.Bot.Id) {
		t.Error("a removed bot is in a channel")
	}

	for name, test := range map[string]struct {
		got    answer
		status int
		code   string
	}{
		"a workflow that is not switched on there": {a.startRun(t, ada, acme, quiet.Id, welcome.Id), 404, "not_found"},
		"a workflow that is not there":             {a.startRun(t, mia, acme, general.Id, uuid.New()), 404, "not_found"},
		"a channel that is not there":              {a.startRun(t, mia, acme, uuid.New(), welcome.Id), 404, "not_found"},
		"a direct message":                         {a.startRun(t, mia, acme, direct.Id, welcome.Id), 404, "not_found"},
		"a public channel one has not joined":      {a.startRun(t, bob, acme, news.Id, welcome.Id), 403, "forbidden"},
		"an archived channel":                      {a.startRun(t, ada, acme, old.Id, welcome.Id), 409, "conversation_archived"},
		"a workflow whose bot was removed":         {a.startRun(t, mia, acme, general.Id, gone.Id), 409, "workflow_bot_gone"},
		"no workflow":                              {a.call(t, mia, http.MethodPost, conversationPath(acme, general.Id, "/workflow-runs"), object{"clientId": uuid.NewString()}), 400, "invalid_request"},
		"no client ID":                             {a.call(t, mia, http.MethodPost, conversationPath(acme, general.Id, "/workflow-runs"), object{"workflowId": welcome.Id}), 400, "invalid_request"},
	} {
		if !test.got.failed(t, test.status, test.code) {
			t.Errorf("start of %s: status %d, body %q, want %d %s", name, test.got.status, test.got.body, test.status, test.code)
		}
	}
	// Its bot out of the channel: the workflow does not run there until somebody adds the bot again.
	if got := a.call(t, ada, http.MethodDelete, conversationMemberPath(acme, general.Id, welcome.Bot.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("take the bot out: status %d, body %q", got.status, got.body)
	}
	if got := a.startRun(t, mia, acme, general.Id, welcome.Id); !got.failed(t, http.StatusConflict, "workflow_no_access") {
		t.Errorf("start without the bot in the channel: status %d, body %q", got.status, got.body)
	}
	a.addTo(t, ada, acme, general.Id, welcome.Bot.Id)
	a.start(t, mia, acme, general.Id, welcome.Id)
	if n := a.count(t, "select count(*) from workflow_runs"); n != 4 {
		t.Errorf("%d runs after the refused starts, want 4", n)
	}
	// A removed workflow is nowhere any more; its runs that had not ended are cancelled, and their jobs are gone.
	if got := a.call(t, ada, http.MethodDelete, workflowPath(acme, welcome.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from workflow_runs where state = 'cancelled' and ended_at is not null and variables is null and job_id is null"); n != 4 {
		t.Errorf("%d runs cancelled with the workflow, want 4", n)
	}
	if got := a.jobs(t, "workflow_run"); len(got) != 0 {
		t.Errorf("jobs after the workflow went = %v", got)
	}
	for name, got := range map[string]answer{
		"read":      a.call(t, ada, http.MethodGet, workflowPath(acme, welcome.Id), nil),
		"save":      a.call(t, ada, http.MethodPut, workflowPath(acme, welcome.Id), saved(welcome, nil), ifMatch(welcome.Etag)),
		"publish":   a.call(t, ada, http.MethodPut, workflowPath(acme, welcome.Id, "/publication"), nil),
		"unpublish": a.call(t, ada, http.MethodDelete, workflowPath(acme, welcome.Id, "/publication"), nil),
		"channels":  a.call(t, ada, http.MethodGet, workflowPath(acme, welcome.Id, "/channels"), nil),
		"switch on": a.call(t, ada, http.MethodPut, workflowPath(acme, welcome.Id, "/channels/", quiet.Id.String()), nil),
		"runs":      a.call(t, ada, http.MethodGet, workflowPath(acme, welcome.Id, "/runs"), nil),
		"a run":     a.call(t, ada, http.MethodGet, workflowPath(acme, welcome.Id, "/runs/", run.Id.String()), nil),
		"cancel":    a.call(t, ada, http.MethodPut, workflowPath(acme, welcome.Id, "/runs/", run.Id.String(), "/cancellation"), nil),
		"start":     a.startRun(t, mia, acme, general.Id, welcome.Id),
		"remove":    a.call(t, ada, http.MethodDelete, workflowPath(acme, welcome.Id), nil),
	} {
		if !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s of a removed workflow: status %d, body %q", name, got.status, got.body)
		}
	}
	// The channel no longer lists the removed one; the one whose bot is gone stays, and cannot be started.
	if got := a.channelWorkflows(t, mia, acme, general.Id); len(got) != 1 || got[0].Id != gone.Id || got[0].Startable {
		t.Errorf("the channel lists %+v, want only the workflow whose bot is gone, not to be started", got)
	}
	if got := into[openapi.WorkflowList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/workflows"), nil), http.StatusOK); len(got.Items) != 1 || reasonOf(got.Items[0].InactiveReason) != "bot_gone" {
		t.Errorf("workflows of the space = %+v, want the one whose bot is gone", got.Items)
	}
	if n := a.count(t, "select count(*) from workflow_channels where workflow_id = $1", welcome.Id); n != 0 {
		t.Errorf("%d activations of the removed workflow", n)
	}
}

// A step sends where it says: into another channel, or as a direct message to a member, one it names or one a
// variable holds. Publishing let the bot into the other channel.
func TestAStepSendsIntoAnotherChannelOrToAMember(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	news := a.channel(t, ada, acme, "news", nil)
	old := a.channel(t, ada, acme, "old", nil)
	if got := a.patchChannel(t, ada, acme, old, object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}
	a.spaceSettings(t, ada, acme, object{"membersMayManageBots": true})

	relay := a.workflow(t, ada, acme, "Relay", object{"steps": []object{
		sendStep("to the channel of the run", nil),
		sendStep("to news", object{"kind": "channel", "conversationId": news.Id}),
		sendStep("to a member by name", object{"kind": "member", "memberId": member.Id}),
		sendStep("to whoever started it", object{"kind": "variable", "variable": "trigger.member"}),
	}})
	a.activate(t, ada, acme, relay.Id, general.Id)
	// Whoever publishes lets the bot into the channels of the steps: a member who has not joined news may not,
	// and an archived channel takes it not.
	if got := a.call(t, mia, http.MethodPut, workflowPath(acme, relay.Id, "/publication"), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("publishing by a member who may not add others to a channel of a step: status %d, body %q", got.status, got.body)
	}
	if a.inChannel(t, news.Id, relay.Bot.Id) {
		t.Fatal("refused publishing let the bot into the channel")
	}
	archived := a.workflow(t, ada, acme, "Archived", object{"botId": relay.Bot.Id, "steps": []object{sendStep("Hi", object{"kind": "channel", "conversationId": old.Id})}})
	if got := a.call(t, ada, http.MethodPut, workflowPath(acme, archived.Id, "/publication"), nil); !got.failed(t, http.StatusConflict, "conversation_archived") {
		t.Errorf("publishing with a step into an archived channel: status %d, body %q", got.status, got.body)
	}
	relay = a.publish(t, ada, acme, relay.Id)
	if !a.inChannel(t, news.Id, relay.Bot.Id) {
		t.Fatal("publishing did not let the bot into the channel of a step")
	}
	// Once the bot is in a channel, whoever manages bots names it in a step without a right of their own there.
	relay = a.save(t, mia, acme, relay, object{"description": "Sends everywhere"})

	done := a.ended(t, ada, acme, a.start(t, mia, acme, general.Id, relay.Id))
	if done.State != "succeeded" || len(done.Steps) != 4 {
		t.Fatalf("run = %+v", done)
	}
	for i, step := range done.Steps {
		if step.StepId.String() != stepID(t, relay.Steps[i]) || step.Outcome != "succeeded" {
			t.Errorf("executed step %d = %+v, want the step of the workflow at that place", i, step)
		}
	}
	if got := a.last(t, mia, acme, general.Id); got.Body != "to the channel of the run" {
		t.Errorf("the channel of the run got %q", got.Body)
	}
	if got := a.last(t, ada, acme, news.Id); got.Body != "to news" || got.Author.Id != relay.Bot.Id {
		t.Errorf("the other channel got %+v", got)
	}
	// Both direct messages went into the one conversation of the bot with the member.
	var direct []openapi.Conversation
	for _, conversation := range a.conversations(t, mia, acme) {
		if conversation.Kind == openapi.Dm {
			direct = append(direct, conversation)
		}
	}
	if len(direct) != 1 {
		t.Fatalf("the member has %d direct messages, want the one with the bot", len(direct))
	}
	history := a.history(t, mia, acme, direct[0].Id, "")
	if len(history) != 2 || history[0].Body != "to a member by name" || history[1].Body != "to whoever started it" || history[1].Label == nil {
		t.Errorf("the direct message with the bot = %+v", history)
	}
}

// stepID reads the ID of a step as the API hands it out.
func stepID(t *testing.T, step openapi.WorkflowStep) string {
	t.Helper()
	send, err := step.AsWorkflowStepSendMessage()
	if err != nil {
		t.Fatal(err)
	}
	return send.Id.String()
}

// What a step refuses fails the run at once, with the reason and the step; the checks of sending apply as they
// stand when the step runs, not when the run started.
func TestWhatAStepRefusesFailsTheRunWithItsReason(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, bob, cy := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	leaving := a.join(t, ada, acme, bob, "member")
	resting := a.join(t, ada, acme, cy, "member")
	general := a.mainChannel(t, ada, acme)
	channel := func(name string) openapi.Conversation { return a.channel(t, ada, acme, name, nil) }
	one := func(text string, to object) object { return object{"steps": []object{sendStep(text, to)}} }

	// Each run is started while everything is in order; what fails it happens before the engine gets to it.
	type scenario struct {
		run     openapi.WorkflowRun
		failure openapi.WorkflowRunFailure
	}
	scenarios := map[string]scenario{}

	gone := a.running(t, ada, acme, general.Id, "Bot gone", nil)
	scenarios["the bot removed"] = scenario{a.start(t, mia, acme, general.Id, gone.Id), openapi.WorkflowRunFailureBotGone}
	if got := a.call(t, ada, http.MethodDelete, botPath(acme, gone.Bot.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove the bot: status %d, body %q", got.status, got.body)
	}

	outside := channel("outside")
	out := a.running(t, ada, acme, outside.Id, "Bot out", nil)
	scenarios["the bot out of the channel"] = scenario{a.start(t, ada, acme, outside.Id, out.Id), openapi.WorkflowRunFailureNoAccess}
	if got := a.call(t, ada, http.MethodDelete, conversationMemberPath(acme, outside.Id, out.Bot.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("take the bot out: status %d, body %q", got.status, got.body)
	}

	elsewhere := channel("elsewhere")
	other := a.running(t, ada, acme, general.Id, "Other channel", one("Hi", object{"kind": "channel", "conversationId": elsewhere.Id}))
	scenarios["the bot out of the channel of a step"] = scenario{a.start(t, mia, acme, general.Id, other.Id), openapi.WorkflowRunFailureNoAccess}
	if got := a.call(t, ada, http.MethodDelete, conversationMemberPath(acme, elsewhere.Id, other.Bot.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("take the bot out: status %d, body %q", got.status, got.body)
	}

	closing := channel("closing")
	closed := a.running(t, ada, acme, closing.Id, "Archived", nil)
	scenarios["the channel archived"] = scenario{a.start(t, ada, acme, closing.Id, closed.Id), openapi.WorkflowRunFailureArchived}
	if got := a.patchChannel(t, ada, acme, a.conversation(t, ada, acme, closing.Id), object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}

	loud := a.running(t, ada, acme, general.Id, "Loud", one("<@here> listen", nil))
	scenarios["everybody mentioned without the permission"] = scenario{a.start(t, mia, acme, general.Id, loud.Id), openapi.WorkflowRunFailureMentionNotAllowed}

	named := a.running(t, ada, acme, general.Id, "Named", one("Hi", object{"kind": "member", "memberId": leaving.Id}))
	scenarios["the named recipient removed"] = scenario{a.start(t, mia, acme, general.Id, named.Id), openapi.WorkflowRunFailureRecipientGone}
	starter := a.running(t, ada, acme, general.Id, "Starter", one("Hi", object{"kind": "variable", "variable": "trigger.member"}))
	scenarios["the recipient from a variable deactivated"] = scenario{a.start(t, cy, acme, general.Id, starter.Id), openapi.WorkflowRunFailureRecipientGone}
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, leaving.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, resting.Id), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d, body %q", got.status, got.body)
	}

	// The text is as long as a message may be; with a name of 80 characters in it, it is longer.
	long := one(strings.Repeat("t", 10000-len("{{workflow.name}}"))+"{{workflow.name}}", nil)
	long["bot"] = object{"name": "Long"}
	filled := a.running(t, ada, acme, general.Id, strings.Repeat("n", workflows.MaxWorkflowNameLength), long)
	scenarios["a text too long once it is filled"] = scenario{a.start(t, mia, acme, general.Id, filled.Id), openapi.WorkflowRunFailureLimitExceeded}

	// A database that fails the step, and a job on its last attempt.
	broken := a.running(t, ada, acme, general.Id, "Broken", one("this one breaks", nil))
	stuck := a.start(t, mia, acme, general.Id, broken.Id)
	scenarios["a database that fails every attempt"] = scenario{stuck, openapi.WorkflowRunFailureError}
	a.sql(t, `create function break_one() returns trigger language plpgsql as $$
		begin
			if new.body = 'this one breaks' then raise exception 'the database fails this message'; end if;
			return new;
		end $$`)
	a.sql(t, "create trigger break_one before insert on messages for each row execute function break_one()")
	a.sql(t, "update river.river_job set attempt = max_attempts - 1 where id = (select job_id from workflow_runs where id = $1)", stuck.Id)

	fine := a.running(t, ada, acme, general.Id, "Fine", one("this one goes through", nil))
	ok := a.start(t, mia, acme, general.Id, fine.Id)

	a.startWorker(t)
	for name, test := range scenarios {
		done := a.ended(t, ada, acme, test.run)
		if done.State != "failed" || done.Failure == nil || *done.Failure != test.failure {
			t.Errorf("%s: the run ended %s with %v, want failed with %s", name, done.State, done.Failure, test.failure)
			continue
		}
		if done.FailedStepId == nil || len(done.Steps) != 1 || done.Steps[0].StepId != *done.FailedStepId || done.Steps[0].Outcome != "failed" ||
			done.Steps[0].Failure == nil || *done.Steps[0].Failure != test.failure {
			t.Errorf("%s: the failed run names the step %v and the steps %+v", name, done.FailedStepId, done.Steps)
		}
	}
	if done := a.ended(t, ada, acme, ok); done.State != "succeeded" {
		t.Errorf("the run next to the failing ones = %+v", done)
	}
	// Nothing of the refused steps arrived anywhere.
	if n := a.count(t, "select count(*) from messages where body <> 'this one goes through'"); n != 0 {
		t.Errorf("%d messages of steps that were refused", n)
	}
	// The history tells them apart by their state.
	failed := into[openapi.WorkflowRunList](t, a.call(t, ada, http.MethodGet, workflowPath(acme, loud.Id, "/runs?state=failed"), nil), http.StatusOK)
	none := into[openapi.WorkflowRunList](t, a.call(t, ada, http.MethodGet, workflowPath(acme, loud.Id, "/runs?state=succeeded"), nil), http.StatusOK)
	unknown := into[openapi.WorkflowRunList](t, a.call(t, ada, http.MethodGet, workflowPath(acme, loud.Id, "/runs?state=paused"), nil), http.StatusOK)
	if len(failed.Items) != 1 || len(none.Items) != 0 || len(unknown.Items) != 0 {
		t.Errorf("history by state: %d failed, %d succeeded, %d of a state nobody knows", len(failed.Items), len(none.Items), len(unknown.Items))
	}
	if got := a.call(t, ada, http.MethodGet, workflowPath(acme, loud.Id, "/runs?state=Not+a+state"), nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("a state that is no code: status %d, body %q", got.status, got.body)
	}
}

// An attempt of the job that dies after its message went out sends nothing twice: the next one finds the message by
// the ID that follows from the run and the step, and goes on from there.
func TestAnAttemptThatDiesAfterSendingSendsNothingTwice(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	two := a.running(t, ada, acme, general.Id, "Two steps", object{"steps": []object{sendStep("first", nil), sendStep("second", nil)}})
	run := a.start(t, ada, acme, general.Id, two.Id)
	// The first note of a step fails: the message is out, and the run does not know yet.
	// A sequence counts the attempts: unlike a row, it keeps counting when the transaction is rolled back.
	a.sql(t, "create sequence attempts")
	a.sql(t, "grant usage on sequence attempts to nacho_app")
	a.sql(t, `create function die_once() returns trigger language plpgsql as $$
		begin
			if nextval('attempts') = 1 then raise exception 'the attempt dies here'; end if;
			return new;
		end $$`)
	a.sql(t, "create trigger die_once before insert on workflow_run_steps for each row execute function die_once()")

	a.startWorker(t)
	done := a.ended(t, ada, acme, run)
	if done.State != "succeeded" || len(done.Steps) != 2 {
		t.Fatalf("run = %+v", done)
	}
	// The first attempt sent the first message and died noting it; the second went on from there.
	if n := a.count(t, "select count(*) from river.river_job where kind = 'workflow_run' and attempt = 2 and cardinality(errors) = 1"); n != 1 {
		t.Fatal("the job did not fail once and then go through")
	}
	history := a.history(t, ada, acme, general.Id, "")
	if len(history) != 2 || history[0].Body != "first" || history[1].Body != "second" {
		t.Errorf("history = %+v, want each step's message once", history)
	}
	// Its job once more, as after a crash before the queue noted the end: the run has ended, nothing happens.
	a.sql(t, "update river.river_job set state = 'available', finalized_at = null, scheduled_at = now() where kind = 'workflow_run'")
	eventually(t, "the job done again", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'workflow_run' and state <> 'completed'") == 0
	})
	if n := a.count(t, "select count(*) from messages"); n != 2 {
		t.Errorf("%d messages after the job ran again, want 2", n)
	}
}

// A run executes the steps it started with: editing, unpublishing or switching off the workflow does not change a
// run that is under way. Whoever manages bots cancels a run that has not ended.
func TestARunKeepsItsStepsAndCanBeCancelled(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, sam := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "sam")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	a.join(t, ada, acme, sam, "admin")
	general := a.mainChannel(t, ada, acme)
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	notice := a.running(t, ada, acme, general.Id, "Notice", object{"steps": []object{sendStep("as it was", nil)}})
	a.activate(t, ada, acme, notice.Id, secret.Id)

	kept := a.start(t, mia, acme, general.Id, notice.Id)
	dropped := a.start(t, mia, acme, general.Id, notice.Id)
	hidden := a.start(t, ada, acme, secret.Id, notice.Id)
	// The workflow changes under the runs, is switched off in their channel and is a draft in the end.
	notice = a.save(t, ada, acme, notice, object{"name": "Changed", "steps": []object{sendStep("as it is now", nil), sendStep("and more", nil)}})
	if got := a.call(t, ada, http.MethodDelete, workflowPath(acme, notice.Id, "/channels/", general.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("switch off: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, workflowPath(acme, notice.Id, "/publication"), nil); got.status != http.StatusNoContent {
		t.Fatalf("unpublish: status %d, body %q", got.status, got.body)
	}

	cancelPath := func(run uuid.UUID) string {
		return workflowPath(acme, notice.Id, "/runs/", run.String(), "/cancellation")
	}
	cancelled := into[openapi.WorkflowRunDetail](t, a.call(t, ada, http.MethodPut, cancelPath(dropped.Id), nil), http.StatusOK)
	if cancelled.State != "cancelled" || cancelled.EndedAt == nil || cancelled.Failure != nil || len(cancelled.Steps) != 0 {
		t.Errorf("cancelled run = %+v", cancelled)
	}
	again := into[openapi.WorkflowRunDetail](t, a.call(t, ada, http.MethodPut, cancelPath(dropped.Id), nil), http.StatusOK)
	if !again.EndedAt.Equal(*cancelled.EndedAt) {
		t.Errorf("cancelled twice: ended %v, then %v", cancelled.EndedAt, again.EndedAt)
	}
	other := a.workflow(t, ada, acme, "Other", nil)
	for name, got := range map[string]answer{
		"a run that is not there":    a.call(t, ada, http.MethodPut, cancelPath(uuid.New()), nil),
		"a run of another workflow":  a.call(t, ada, http.MethodPut, workflowPath(acme, other.Id, "/runs/", kept.Id.String(), "/cancellation"), nil),
		"a run read through another": a.call(t, ada, http.MethodGet, workflowPath(acme, other.Id, "/runs/", kept.Id.String()), nil),
	} {
		if !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	if got := a.jobs(t, "workflow_run"); len(got) != 2 {
		t.Errorf("jobs after the cancellation = %v, want those of the two runs left", got)
	}

	a.startWorker(t)
	if done := a.ended(t, ada, acme, kept); done.State != "succeeded" || len(done.Steps) != 1 {
		t.Fatalf("the run under which the workflow changed = %+v", done)
	}
	a.ended(t, ada, acme, hidden)
	history := a.history(t, mia, acme, general.Id, "")
	if len(history) != 1 || history[0].Body != "as it was" || history[0].Label == nil || *history[0].Label.Name != "Changed" {
		t.Errorf("history = %+v, want the one message of the steps the run started with, labeled as the workflow is called now", history)
	}

	// The history, newest first and in pages. An admin outside the private channel learns neither the channel
	// of a run there nor who started it.
	first := into[openapi.WorkflowRunList](t, a.call(t, sam, http.MethodGet, workflowPath(acme, notice.Id, "/runs?limit=2"), nil), http.StatusOK)
	if first.NextCursor == nil || !slices.Equal(runIDs(first.Items), []uuid.UUID{hidden.Id, dropped.Id}) {
		t.Fatalf("first page = %v, cursor %v", runIDs(first.Items), first.NextCursor)
	}
	if first.Items[0].ConversationId != nil || first.Items[0].StartedBy != nil || first.Items[1].ConversationId == nil || first.Items[1].StartedBy == nil {
		t.Errorf("for an admin outside the private channel: %+v", first.Items)
	}
	rest := into[openapi.WorkflowRunList](t, a.call(t, sam, http.MethodGet,
		workflowPath(acme, notice.Id, "/runs?limit=2&cursor="+url.QueryEscape(*first.NextCursor)), nil), http.StatusOK)
	if rest.NextCursor != nil || !slices.Equal(runIDs(rest.Items), []uuid.UUID{kept.Id}) {
		t.Errorf("second page = %v, cursor %v", runIDs(rest.Items), rest.NextCursor)
	}
	if got := a.call(t, sam, http.MethodGet, workflowPath(acme, notice.Id, "/runs?cursor=nonsense"), nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("a cursor nobody handed out: status %d, body %q", got.status, got.body)
	}
	own := into[openapi.WorkflowRunList](t, a.call(t, ada, http.MethodGet, workflowPath(acme, notice.Id, "/runs"), nil), http.StatusOK)
	if own.Items[0].ConversationId == nil || *own.Items[0].ConversationId != secret.Id || own.Items[0].StartedBy == nil {
		t.Errorf("for a member of the private channel: %+v", own.Items[0])
	}
}

// A text value mentions nobody, whatever it holds: the name of a workflow is such a value, and somebody who names a
// workflow after a token mentions nobody with it. One workflow per kind of token; each may mention everybody, so
// that it is not the missing permission that keeps the mention from counting.
func TestATextValueMentionsNobody(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	crew := a.group(t, ada, acme, "crew", nil)
	a.addToGroup(t, ada, acme, crew.Id, member.Id)
	bot := a.bot(t, ada, acme, "Echo")

	id := member.Id.String()
	for name, test := range map[string]struct{ workflow, text, body string }{
		"a member":                 {"<@" + id + ">", "{{workflow.name}}", `<\@` + id + ">"},
		"everybody in the channel": {"<@channel>", "{{workflow.name}}", `<\@channel>`},
		"everybody here":           {"<@here>", "{{workflow.name}}", `<\@here>`},
		"a group":                  {"<@&" + crew.Id.String() + ">", "{{workflow.name}}", `<\@&` + crew.Id.String() + ">"},
		"a channel":                {"<#" + general.Id.String() + ">", "{{workflow.name}}", `<\#` + general.Id.String() + ">"},
		"a token the step starts":  {"channel", "<@{{workflow.name}}>", `<\@channel>`},
	} {
		echo := a.running(t, ada, acme, general.Id, test.workflow, object{
			"botId": bot.Id, "mentionChannel": true, "steps": []object{sendStep(test.text, nil)},
		})
		if done := a.ended(t, ada, acme, a.start(t, ada, acme, general.Id, echo.Id)); done.State != "succeeded" {
			t.Errorf("%s: run = %+v", name, done)
			continue
		}
		message := a.last(t, mia, acme, general.Id)
		if message.Body != test.body || len(message.Mentions) != 0 || message.MentionsAll || len(message.GroupMentions) != 0 {
			t.Errorf("%s: message %q mentions %v, everybody: %v, groups %v; want %q and nobody", name, message.Body,
				message.Mentions, message.MentionsAll, message.GroupMentions, test.body)
		}
	}
	// The engine's own tokens count next to them: a member from a variable is mentioned.
	both := a.running(t, ada, acme, general.Id, "<@"+id+">", object{"botId": bot.Id, "steps": []object{sendStep("{{trigger.member}} and {{workflow.name}}", nil)}})
	a.ended(t, ada, acme, a.start(t, mia, acme, general.Id, both.Id))
	if message := a.last(t, mia, acme, general.Id); len(message.Mentions) != 1 || message.Mentions[0].Id != member.Id ||
		message.Body != "<@"+id+`> and <\@`+id+">" {
		t.Errorf("a member next to a text value: %q mentions %v", message.Body, message.Mentions)
	}
	// Nobody was told about any of the text values: every message went out, and only the last one notified.
	eventually(t, "the notifications of all messages", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'message_notify' and state <> 'completed'") == 0
	})
	if n := a.count(t, "select count(*) from notifications where member_id = $1", member.Id); n != 1 {
		t.Errorf("%d notifications for the member, want the one of the mention from a variable", n)
	}
	if n := a.count(t, "select count(*) from mentions"); n != 1 {
		t.Errorf("%d mentions stored, want the one from a variable", n)
	}
}

// After 20 failed runs in a row the system switches a workflow off; a run that succeeds in between starts the count
// anew, and publishing switches the workflow on again (docs/specification.md 3.25).
func TestAWorkflowThatKeepsFailingIsSwitchedOff(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	// Without the permission to mention everybody, every run fails.
	failing := a.running(t, ada, acme, general.Id, "Failing", object{"steps": []object{sendStep("<@channel> again", nil)}})
	l := a.startRealtime(t)
	miaTab := l.open(t, mia)
	fail := func(times int) {
		t.Helper()
		runs := make([]openapi.WorkflowRun, times)
		for i := range runs {
			runs[i] = a.start(t, mia, acme, general.Id, failing.Id)
		}
		for _, run := range runs {
			if done := a.ended(t, ada, acme, run); done.State != "failed" {
				t.Fatalf("run = %+v, want it to fail", done)
			}
		}
	}

	fail(workflows.MaxFailedRunsInARow - 1)
	// One run that succeeds, and the count starts anew.
	failing = a.save(t, ada, acme, a.getWorkflow(t, ada, acme, failing.Id), object{"mentionChannel": true})
	if done := a.ended(t, ada, acme, a.start(t, mia, acme, general.Id, failing.Id)); done.State != "succeeded" {
		t.Fatalf("run with the permission = %+v", done)
	}
	failing = a.save(t, ada, acme, failing, object{"mentionChannel": false})
	fail(workflows.MaxFailedRunsInARow - 1)
	if got := a.getWorkflow(t, ada, acme, failing.Id); got.State != openapi.WorkflowStatePublished || got.Etag != failing.Etag {
		t.Fatalf("after 19 failed runs, one that succeeded and 19 more: %+v", got)
	}

	fail(1)
	off := a.getWorkflow(t, ada, acme, failing.Id)
	if off.State != openapi.WorkflowStateDisabled || reasonOf(off.InactiveReason) != "failing" || off.Etag == failing.Etag {
		t.Fatalf("after 20 failed runs in a row: %+v", off)
	}
	// The channel hears it and no longer lists the workflow, and nobody starts it.
	miaTab.awaits(t, "workflows.changed")
	if got := a.channelWorkflows(t, mia, acme, general.Id); len(got) != 0 {
		t.Errorf("the channel lists the workflow that was switched off: %+v", got)
	}
	if got := a.startRun(t, mia, acme, general.Id, failing.Id); !got.failed(t, http.StatusConflict, "workflow_failing") {
		t.Errorf("start of a workflow that was switched off: status %d, body %q", got.status, got.body)
	}
	if reason := reasonOf(a.workflowChannels(t, ada, acme, failing.Id).Items[0].InactiveReason); reason != "failing" {
		t.Errorf("in its channel the workflow is inactive for %q", reason)
	}
	// The log says so, and that nobody did it.
	log := a.allAuditEvents(t, ada, acme, "?action=workflow.disabled", 100)
	if len(log) != 1 || log[0].Actor != nil || log[0].Target == nil || log[0].Target.Id != failing.Id || log[0].Data["reason"] != "failing" {
		t.Errorf("entries workflow.disabled = %+v, want one of the system with the reason", log)
	}
	// A workflow that is switched off is saved under the checks of a published one, and publishing switches it on.
	if got := a.call(t, ada, http.MethodPut, workflowPath(acme, failing.Id), saved(off, object{"steps": []object{}}), ifMatch(off.Etag)); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("a switched-off workflow saved without a step: status %d, body %q", got.status, got.body)
	}
	on := a.publish(t, ada, acme, failing.Id)
	if on.State != openapi.WorkflowStatePublished || on.InactiveReason != nil {
		t.Fatalf("published again = %+v", on)
	}
	miaTab.awaits(t, "workflows.changed")
	// It counts from the start again.
	fail(workflows.MaxFailedRunsInARow - 1)
	if got := a.getWorkflow(t, ada, acme, failing.Id); got.State != openapi.WorkflowStatePublished {
		t.Errorf("19 failed runs after publishing again switched the workflow off: %+v", got)
	}
}

// plant puts n runs of a workflow in place that have not ended, as so many starts would.
func (a *app) plant(t *testing.T, space openapi.Space, workflow, channel uuid.UUID, n int) {
	t.Helper()
	a.sql(t, `insert into workflow_runs (space_id, id, workflow_id, workflow_version, conversation_id, trigger, steps)
		select $1, gen_random_uuid(), $2, 1, $3, '{"kind":"manual"}', '[]' from generate_series(1, $4)`, space.Id, workflow, channel, n)
}

// A workflow has at most 1,000 runs that have not ended, a space 5,000; a start beyond that is told to wait.
func TestTheCapsOnRunsThatHaveNotEnded(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	busy := a.running(t, ada, acme, general.Id, "Busy", nil)
	other := a.running(t, ada, acme, general.Id, "Other", object{"botId": busy.Bot.Id})

	a.plant(t, acme, busy.Id, general.Id, workflows.MaxUnfinishedRunsPerWorkflow-1)
	last := a.start(t, ada, acme, general.Id, busy.Id)
	refused := a.startRun(t, ada, acme, general.Id, busy.Id)
	if !refused.failed(t, http.StatusTooManyRequests, "rate_limited") || refused.header.Get("Retry-After") == "" {
		t.Errorf("the 1,001st run of a workflow: status %d, body %q, Retry-After %q", refused.status, refused.body, refused.header.Get("Retry-After"))
	}
	// Another workflow of the space still starts, and a run that ends makes room.
	a.start(t, ada, acme, general.Id, other.Id)
	into[openapi.WorkflowRunDetail](t, a.call(t, ada, http.MethodPut, workflowPath(acme, busy.Id, "/runs/", last.Id.String(), "/cancellation"), nil), http.StatusOK)
	a.start(t, ada, acme, general.Id, busy.Id)

	// The space: 1,000 runs of the one workflow and one of the other so far; three more workflows with 1,000 each,
	// and the other filled up to one below its own cap.
	for _, name := range []string{"Third", "Fourth", "Fifth"} {
		a.plant(t, acme, a.workflow(t, ada, acme, name, object{"botId": busy.Bot.Id}).Id, general.Id, workflows.MaxUnfinishedRunsPerWorkflow)
	}
	a.plant(t, acme, other.Id, general.Id, workflows.MaxUnfinishedRunsPerWorkflow-2)
	a.start(t, ada, acme, general.Id, other.Id)
	if n := a.count(t, "select count(*) from workflow_runs where ended_at is null"); n != workflows.MaxUnfinishedRunsPerSpace {
		t.Fatalf("%d runs that have not ended, want %d", n, workflows.MaxUnfinishedRunsPerSpace)
	}
	// A workflow without a run of its own is held up by the space.
	idle := a.running(t, ada, acme, general.Id, "Idle", object{"botId": busy.Bot.Id})
	if got := a.startRun(t, ada, acme, general.Id, idle.Id); !got.failed(t, http.StatusTooManyRequests, "rate_limited") {
		t.Errorf("the 5,001st run of the space: status %d, body %q", got.status, got.body)
	}
	// Another space is not held up by it.
	eve := a.person(t, "eve")
	globex := a.space(t, eve, "globex")
	lobby := a.mainChannel(t, eve, globex)
	a.start(t, eve, globex, lobby.Id, a.running(t, eve, globex, lobby.Id, "Theirs", nil).Id)
}

// A finished run goes 30 days after it ended, and a removed workflow with the last of its runs.
func TestFinishedRunsGoAfterThirtyDays(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	kept := a.running(t, ada, acme, general.Id, "Kept", nil)
	longGone := a.workflow(t, ada, acme, "Removed long ago", object{"botId": kept.Bot.Id})
	recentlyGone := a.workflow(t, ada, acme, "Removed with a recent run", object{"botId": kept.Bot.Id})
	justGone := a.workflow(t, ada, acme, "Removed yesterday", object{"botId": kept.Bot.Id})

	run := func(workflow uuid.UUID, ended *time.Duration) uuid.UUID {
		t.Helper()
		id := uuid.New()
		a.sql(t, `insert into workflow_runs (space_id, id, workflow_id, workflow_version, conversation_id, trigger, steps, state, started_at, ended_at)
			values ($1, $2, $3, 1, $4, '{"kind":"manual"}', '[]', case when $5::interval is null then 'running' else 'succeeded' end,
			        now() - interval '40 days', now() - $5::interval)`, acme.Id, id, workflow, general.Id, ended)
		a.sql(t, "insert into workflow_run_steps (space_id, run_id, step_id, ordinal, type, outcome) values ($1, $2, $3, 0, 'send_message', 'succeeded')",
			acme.Id, id, uuid.New())
		return id
	}
	days := func(n int) *time.Duration {
		d := time.Duration(n) * 24 * time.Hour
		return &d
	}
	old, recent, unfinished := run(kept.Id, days(31)), run(kept.Id, days(29)), run(kept.Id, nil)
	withRecent := run(recentlyGone.Id, days(29))
	for workflow, ago := range map[uuid.UUID]int{longGone.Id: 31, recentlyGone.Id: 31, justGone.Id: 1} {
		a.sql(t, "update workflows set removed_at = now() - make_interval(days => $2) where id = $1", workflow, ago)
	}

	a.startWorker(t)
	eventually(t, "the removal of the old run and of the workflow removed long ago", func() bool {
		return a.count(t, "select count(*) from workflow_runs where id = $1", old) == 0 &&
			a.count(t, "select count(*) from workflows where id = $1", longGone.Id) == 0
	})
	if n := a.count(t, "select count(*) from workflow_run_steps where run_id = $1", old); n != 0 {
		t.Error("the steps of the removed run are still stored")
	}
	if n := a.count(t, "select count(*) from workflow_runs where id = any($1)", []uuid.UUID{recent, unfinished, withRecent}); n != 3 {
		t.Errorf("%d of the three runs that ended recently or not at all are left", n)
	}
	if n := a.count(t, "select count(*) from workflows where id = any($1)", []uuid.UUID{kept.Id, recentlyGone.Id, justGone.Id}); n != 3 {
		t.Errorf("%d of the three workflows that are there, were removed yesterday or still have a run are left", n)
	}
}

// Each limit at its boundary: 50 workflows per space, removed ones not counted; a workflow in 25 channels; a
// channel with 20 workflows.
func TestTheLimitsOfWorkflows(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Worker")
	create := func(name string) answer {
		return a.call(t, ada, http.MethodPost, spacePath(acme, "/workflows"), object{"name": name, "botId": bot.Id, "trigger": object{"kind": "manual"}})
	}
	all := make([]openapi.Workflow, workflows.MaxWorkflowsPerSpace)
	for i := range all {
		// Names that sort as numbers do, not as text does.
		all[i] = savedWorkflow(t, create("Workflow "+strconv.Itoa(i+1)), http.StatusCreated)
	}
	if got := create("One too many"); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("the 51st workflow: status %d, body %q", got.status, got.body)
	}
	// The list, by name and in pages.
	var listed []string
	query := "?limit=20"
	for {
		page := into[openapi.WorkflowList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/workflows")+query, nil), http.StatusOK)
		for _, workflow := range page.Items {
			listed = append(listed, workflow.Name)
		}
		if page.NextCursor == nil {
			break
		}
		query = "?limit=20&cursor=" + url.QueryEscape(*page.NextCursor)
	}
	if len(listed) != len(all) || listed[0] != "Workflow 1" || listed[1] != "Workflow 2" || listed[9] != "Workflow 10" || listed[49] != "Workflow 50" {
		t.Errorf("listed %d workflows: %v", len(listed), listed)
	}

	// A channel has at most 20 workflows.
	for _, workflow := range all[:workflows.MaxWorkflowsPerChannel] {
		a.activate(t, ada, acme, workflow.Id, general.Id)
	}
	crowded := a.call(t, ada, http.MethodPut, workflowPath(acme, all[workflows.MaxWorkflowsPerChannel].Id, "/channels/", general.Id.String()), nil)
	if !crowded.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("the 21st workflow of a channel: status %d, body %q", crowded.status, crowded.body)
	}
	// A workflow is switched on in at most 25 channels.
	spread := all[workflows.MaxWorkflowsPerChannel]
	var last openapi.Conversation
	for i := range workflows.MaxChannelsPerWorkflow {
		last = a.channel(t, ada, acme, "channel-"+strconv.Itoa(i), nil)
		a.activate(t, ada, acme, spread.Id, last.Id)
	}
	extra := a.channel(t, ada, acme, "one-more", nil)
	if got := a.call(t, ada, http.MethodPut, workflowPath(acme, spread.Id, "/channels/", extra.Id.String()), nil); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("the 26th channel of a workflow: status %d, body %q", got.status, got.body)
	}
	if a.inChannel(t, extra.Id, bot.Id) {
		t.Error("a refused activation let the bot into the channel")
	}
	// Switching off in one makes room for another, and what is switched on stays so at the limit.
	if got := a.call(t, ada, http.MethodDelete, workflowPath(acme, spread.Id, "/channels/", last.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("switch off: status %d, body %q", got.status, got.body)
	}
	a.activate(t, ada, acme, spread.Id, extra.Id)
	a.activate(t, ada, acme, spread.Id, extra.Id)

	// A removed workflow does not count, in the space or in its channel.
	if got := a.call(t, ada, http.MethodDelete, workflowPath(acme, all[0].Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	replacement := savedWorkflow(t, create("Replacement"), http.StatusCreated)
	a.activate(t, ada, acme, replacement.Id, general.Id)
	// A workflow with a bot of its own counts toward the bots of the space as well.
	if got := a.call(t, ada, http.MethodDelete, workflowPath(acme, replacement.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	a.sql(t, `insert into memberships (space_id, id, role, status, display_name, kind)
		select $1, gen_random_uuid(), 'member', 'active', 'Bot ' || n, 'bot' from generate_series(1, 49) n`, acme.Id)
	with := a.call(t, ada, http.MethodPost, spacePath(acme, "/workflows"), object{"name": "With a bot", "bot": object{"name": "One more"}, "trigger": object{"kind": "manual"}})
	if !with.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("a workflow with the 51st bot: status %d, body %q", with.status, with.body)
	}
	if n := a.count(t, "select count(*) from workflows where name = 'With a bot'"); n != 0 {
		t.Error("the refused workflow is stored")
	}
}

// The members of a channel hear when what is switched on there changes, and nobody else does.
func TestTheChannelHearsWhenItsWorkflowsChange(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, bob := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	side := a.channel(t, ada, acme, "side", nil)
	a.addTo(t, ada, acme, side.Id, member.Id)
	draft := a.workflow(t, ada, acme, "Notice", nil)
	// The bot is in both channels already, so that only the workflows speak here.
	a.addTo(t, ada, acme, general.Id, draft.Bot.Id)
	a.addTo(t, ada, acme, side.Id, draft.Bot.Id)
	l := a.startRealtime(t)
	miaTab, bobTab := l.open(t, mia), l.open(t, bob)
	heard := func(what string, channels ...uuid.UUID) {
		t.Helper()
		var got []uuid.UUID
		for range channels {
			event := miaTab.hears(t, "workflows.changed")[0]
			if event.SpaceID != acme.Id || event.Message != nil {
				t.Errorf("%s: event = %+v, want one that carries nothing but where", what, event)
			}
			got = append(got, event.ConversationID)
		}
		slices.SortFunc(got, func(x, y uuid.UUID) int { return slices.Compare(x[:], y[:]) })
		want := slices.Clone(channels)
		slices.SortFunc(want, func(x, y uuid.UUID) int { return slices.Compare(x[:], y[:]) })
		if !slices.Equal(got, want) {
			t.Errorf("%s: heard in %v, want %v", what, got, want)
		}
		// Bob is in the main channel only.
		if slices.Contains(channels, general.Id) {
			bobTab.hears(t, "workflows.changed")
		}
		l.quiet(t, miaTab, bobTab)
	}

	a.activate(t, ada, acme, draft.Id, general.Id)
	heard("switched on", general.Id)
	a.activate(t, ada, acme, draft.Id, side.Id)
	heard("switched on in a second channel", side.Id)
	// A draft that changes is nobody's business in the channels.
	draft = a.save(t, ada, acme, draft, object{"name": "Notice board"})
	heard("a draft renamed")
	published := a.publish(t, ada, acme, draft.Id)
	heard("published", general.Id, side.Id)
	published = a.save(t, ada, acme, published, object{"emoji": "📌"})
	heard("the emoji of a published workflow", general.Id, side.Id)
	// What the channels do not show changes nothing for them.
	published = a.save(t, ada, acme, published, object{"steps": []object{sendStep("Other text", nil)}, "timeZone": "Asia/Tokyo"})
	heard("the steps of a published workflow")
	// The hosts its web request steps call they do show; the rest of an address they do not.
	published = a.save(t, ada, acme, published, object{"steps": []object{requestStep("https://hooks.example.com/a", nil)}})
	heard("a published workflow that calls a host", general.Id, side.Id)
	published = a.save(t, ada, acme, published, object{"steps": []object{requestStep("https://hooks.example.com/b", nil)}})
	heard("another path of the same host")
	published = a.save(t, ada, acme, published, object{"steps": []object{requestStep("https://other.example.org/b", nil)}})
	heard("another host", general.Id, side.Id)
	published = a.save(t, ada, acme, published, object{"steps": []object{sendStep("Hi", nil)}})
	heard("no host any more", general.Id, side.Id)
	// The form a start by hand opens they show as well (since v0.60), not the key of its step or a form further down.
	where := []object{formField("where", "text", nil)}
	published = a.save(t, ada, acme, published, object{"steps": []object{formStep("trip", "Trip", where, nil)}})
	heard("a form at the start", general.Id, side.Id)
	published = a.save(t, ada, acme, published, object{"steps": []object{formStep("trip", "Journey", where, nil)}})
	heard("another title of the form at the start", general.Id, side.Id)
	published = a.save(t, ada, acme, published, object{"steps": []object{formStep("travel", "Journey", where, nil)}})
	heard("another key of the step")
	a.save(t, ada, acme, published, object{"steps": []object{
		sendStep("Hi", nil), formStep("travel", "Journey", where, object{"to": object{"kind": "run_channel"}}),
	}})
	heard("no form at the start any more", general.Id, side.Id)
	if got := a.call(t, ada, http.MethodDelete, workflowPath(acme, draft.Id, "/channels/", side.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("switch off: status %d, body %q", got.status, got.body)
	}
	heard("switched off", side.Id)
	if got := a.call(t, ada, http.MethodDelete, workflowPath(acme, draft.Id, "/publication"), nil); got.status != http.StatusNoContent {
		t.Fatalf("unpublish: status %d, body %q", got.status, got.body)
	}
	heard("unpublished", general.Id)
	if got := a.call(t, ada, http.MethodDelete, workflowPath(acme, draft.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	heard("removed", general.Id)
}

// The export of a space carries its workflows with trigger and steps and the channels it carries itself; the
// access request carries the runs a person started.
func TestTheExportsCarryWorkflowsAndTheRunsOfAPerson(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	a.spaceSettings(t, ada, acme, object{"membersMayManageBots": true, "membersMayCreateChannels": true})
	// A private channel the owner does not belong to is not in their export, and so is no activation there.
	theirs := a.channel(t, mia, acme, "theirs", object{"private": true})
	welcome := a.running(t, ada, acme, general.Id, "Welcome", object{"emoji": "👋", "steps": []object{sendStep("Hello {{trigger.member}}", nil)}})
	a.activate(t, mia, acme, welcome.Id, theirs.Id)
	removed := a.workflow(t, ada, acme, "Removed", object{"botId": welcome.Bot.Id})
	if got := a.call(t, ada, http.MethodDelete, workflowPath(acme, removed.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	started := a.start(t, mia, acme, general.Id, welcome.Id)
	a.start(t, ada, acme, general.Id, welcome.Id)

	export := exported[openapi.SpaceExport](t, a, ada, spacePath(acme, "/export"), "nacho-acme")
	if export.Workflows == nil || len(*export.Workflows) != 1 {
		t.Fatalf("exported workflows = %+v, want the one that is not removed", export.Workflows)
	}
	got := (*export.Workflows)[0]
	if got.Id != welcome.Id || got.Name != "Welcome" || got.Emoji != "👋" || got.BotId != welcome.Bot.Id || got.State != openapi.WorkflowStatePublished ||
		len(got.Steps) != 1 || stepID(t, got.Steps[0]) != stepID(t, welcome.Steps[0]) {
		t.Errorf("exported workflow = %+v", got)
	}
	if kind, err := got.Trigger.Discriminator(); err != nil || kind != "manual" {
		t.Errorf("exported trigger = %q, %v", kind, err)
	}
	if len(got.Channels) != 1 || got.Channels[0].ConversationId != general.Id {
		t.Errorf("exported channels = %+v, want only the one the file carries", got.Channels)
	}

	own := exported[openapi.AccountExport](t, a, mia, "/api/v1/account/export", "nacho-account")
	if len(own.Spaces) != 1 || own.Spaces[0].WorkflowRuns == nil || len(*own.Spaces[0].WorkflowRuns) != 1 {
		t.Fatalf("runs in the access request = %+v, want the one the person started", own.Spaces)
	}
	if run := (*own.Spaces[0].WorkflowRuns)[0]; run.Id != started.Id || run.WorkflowId != welcome.Id || run.WorkflowName != "Welcome" ||
		run.ConversationId != general.Id || run.State != "queued" || run.EndedAt != nil {
		t.Errorf("run in the access request = %+v", run)
	}
}

// Only a person manages and starts workflows: a bot's token is refused on every route, whatever its scopes.
func TestWorkflowsAreClosedToTokens(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	welcome := a.running(t, ada, acme, general.Id, "Welcome", nil)
	secret := a.token(t, ada, acme, welcome.Bot.Id, allScopes...).Secret
	for name, got := range map[string]answer{
		"list":         a.asBot(t, secret, http.MethodGet, spacePath(acme, "/workflows"), nil),
		"read":         a.asBot(t, secret, http.MethodGet, workflowPath(acme, welcome.Id), nil),
		"unpublish":    a.asBot(t, secret, http.MethodDelete, workflowPath(acme, welcome.Id, "/publication"), nil),
		"of a channel": a.asBot(t, secret, http.MethodGet, conversationPath(acme, general.Id, "/workflows"), nil),
		// A bot starts no workflow: without that, a run could start a run.
		"start": a.asBot(t, secret, http.MethodPost, conversationPath(acme, general.Id, "/workflow-runs"), object{"workflowId": welcome.Id, "clientId": uuid.NewString()}),
	} {
		if !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s with a token: status %d, body %q", name, got.status, got.body)
		}
	}
	if n := a.count(t, "select count(*) from workflow_runs"); n != 0 {
		t.Errorf("%d runs started with a token", n)
	}
}

// Starting by hand is braked per person in a class of its own; a start that is refused stores nothing, and another
// person is not held up.
func TestStartingByHandIsBraked(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	welcome := a.running(t, ada, acme, general.Id, "Welcome", nil)
	a.limits.Set.Store(ratelimit.NewSet(ratelimit.Rules{ratelimit.Workflows: {Burst: 2, Every: time.Hour}}, nil))

	for range 2 {
		a.start(t, mia, acme, general.Id, welcome.Id)
	}
	got := a.startRun(t, mia, acme, general.Id, welcome.Id)
	if !got.failed(t, http.StatusTooManyRequests, "rate_limited") {
		t.Fatalf("past the burst: status %d, body %q", got.status, got.body)
	}
	if wait, err := strconv.Atoi(got.header.Get("Retry-After")); err != nil || wait < 1 {
		t.Errorf("Retry-After = %q", got.header.Get("Retry-After"))
	}
	if n := a.count(t, "select count(*) from workflow_runs"); n != 2 {
		t.Errorf("%d runs after the refused start, want 2", n)
	}
	// Sending is another class, and another person has a bucket of their own.
	a.say(t, mia, acme, general.Id, "still talking")
	a.start(t, ada, acme, general.Id, welcome.Id)
}
