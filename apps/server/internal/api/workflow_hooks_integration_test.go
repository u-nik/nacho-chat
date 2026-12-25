//go:build integration

package api_test

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/workflows"
)

// variable declares a variable of the trigger webhook.
func variable(key, kind string, required bool) object {
	return object{"key": key, "type": kind, "required": required}
}

// fromHook is the trigger webhook with the variables.
func fromHook(variables ...object) object {
	if variables == nil {
		variables = []object{}
	}
	return object{"kind": "webhook", "variables": variables}
}

// hooked creates a workflow that starts from a webhook, switches it on in the channel and publishes it. It returns the
// workflow and the address the activation got.
func (a *app) hooked(t *testing.T, who *person, space openapi.Space, channel uuid.UUID, name string, body object) (openapi.Workflow, string) {
	t.Helper()
	created := a.workflow(t, who, space, name, body)
	activation := a.activate(t, who, space, created.Id, channel)
	if activation.Url == nil || !activation.HasAddress {
		t.Fatalf("activation = %+v, want one with its address", activation)
	}
	return a.publish(t, who, space, created.Id), *activation.Url
}

// callHook calls the address of a workflow and returns the run it started.
func (a *app) callHook(t *testing.T, address string, body object) openapi.WorkflowRun {
	t.Helper()
	started := into[openapi.WorkflowHookStarted](t, a.hook(t, address, body, nil), http.StatusAccepted)
	return openapi.WorkflowRun{Id: started.RunId}
}

// hookRun waits until a run a call started has ended and returns it with its steps.
func (a *app) hookRun(t *testing.T, who *person, space openapi.Space, workflow uuid.UUID, run openapi.WorkflowRun) openapi.WorkflowRunDetail {
	t.Helper()
	run.WorkflowId = workflow
	return a.ended(t, who, space, run)
}

// failure is the reason a run failed, empty for one that did not fail.
func failure(run openapi.WorkflowRunDetail) string {
	if run.Failure == nil {
		return ""
	}
	return string(*run.Failure)
}

// A system outside starts a workflow with one call of the address of its activation and hands it values: a text, a
// member by ID and by email address, written in another case, and a channel. The step sends them into the channel;
// the answer is 202 with the run (docs/specification.md 3.25).
func TestAWebhookStartsAWorkflowWithItsVariables(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia, bob := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	committer := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	ops := a.channel(t, ada, acme, "ops", nil)

	builds, address := a.hooked(t, ada, acme, general.Id, "Builds", object{
		"emoji": "🔨",
		"trigger": fromHook(variable("summary", "text", true), variable("owner", "member", true),
			variable("committer", "member_email", true), variable("room", "channel", false), variable("note", "text", false)),
		"steps": []object{sendStep("{{trigger.data.summary}}: {{trigger.data.owner}} and {{trigger.data.committer}}, see {{trigger.data.room}}{{trigger.data.note}} ({{workflow.name}})", nil)},
	})
	if want := a.origin + "/hooks/workflows/"; !strings.HasPrefix(address, want) {
		t.Errorf("address = %q, want %s<activation>/<secret>", address, want)
	}
	// The address is shown once: the list says that there is one, never which.
	listed := a.workflowChannels(t, ada, acme, builds.Id)
	if len(listed.Items) != 1 || listed.Items[0].Url != nil || !listed.Items[0].HasAddress ||
		!strings.Contains(address, "/"+listed.Items[0].Id.String()+"/") {
		t.Errorf("channels = %+v, want the activation of the address without it", listed.Items)
	}
	// Switching on again changes nothing and shows no address.
	if again := a.activate(t, ada, acme, builds.Id, general.Id); again.Url != nil {
		t.Errorf("switching on again shows the address %q", *again.Url)
	}
	// The database keeps the hash of the secret, never the address; nor does the audit log.
	secret := address[strings.LastIndex(address, "/")+1:]
	if n := a.count(t, "select count(*) from workflow_channels where position(convert_to($1, 'UTF8') in secret_hash) > 0", secret); n != 0 {
		t.Error("the database keeps the secret of the address")
	}
	if n := a.count(t, "select count(*) from audit_events where data::text like '%' || $1 || '%'", secret); n != 0 {
		t.Error("the audit log keeps the secret of the address")
	}
	if n := a.count(t, "select count(*) from audit_events where space_id = $1 and action = 'workflow.activated' and data->>'address' = 'true'", acme.Id); n != 1 {
		t.Errorf("%d entries say that switching on created an address, want 1", n)
	}

	got := a.hook(t, address, object{
		"summary": "Build 42 failed", "owner": member.Id.String(), "committer": "  BOB@Example.com ",
		"room": ops.Id.String(), "ignored": object{"nested": true},
	}, map[string]string{"Origin": "https://ci.example"})
	started := into[openapi.WorkflowHookStarted](t, got, http.StatusAccepted)
	if got.header.Get("Set-Cookie") != "" || got.header.Get("Access-Control-Allow-Origin") != "" {
		t.Errorf("the answer sets a cookie or allows an origin: %v", got.header)
	}
	run := a.hookRun(t, ada, acme, builds.Id, openapi.WorkflowRun{Id: started.RunId})
	if run.State != "succeeded" || run.StartedBy != nil || run.ConversationId == nil || *run.ConversationId != general.Id {
		t.Fatalf("run = %+v, want one nobody started that went through in the channel", run)
	}
	message := a.last(t, mia, acme, general.Id)
	want := "Build 42 failed: <@" + member.Id.String() + "> and <@" + committer.Id.String() + ">, see <#" + ops.Id.String() + "> (Builds)"
	if message.Author.Id != builds.Bot.Id || message.Body != want || message.Label == nil || *message.Label.Name != "Builds" {
		t.Errorf("message = %q by %v, want %q by the bot", message.Body, message.Author.Id, want)
	}
	if len(message.Mentions) != 2 {
		t.Errorf("the message mentions %v, want the member and the committer", message.Mentions)
	}
	// What is not required may be left out: a text and a channel then show nothing.
	run = a.hookRun(t, ada, acme, builds.Id, a.callHook(t, address, object{"summary": "Build 43", "owner": member.Id.String(), "committer": "bob@example.com"}))
	if run.State != "succeeded" {
		t.Fatalf("a call without what is not required: run %+v", run)
	}
	if message := a.last(t, mia, acme, general.Id); !strings.HasPrefix(message.Body, "Build 43: ") || !strings.HasSuffix(message.Body, ", see  (Builds)") {
		t.Errorf("message without what is not required = %q", message.Body)
	}
	// The channel lists it as a workflow nobody starts by hand.
	inChannel := a.channelWorkflows(t, mia, acme, general.Id)
	if len(inChannel) != 1 || inChannel[0].Startable {
		t.Errorf("workflows of the channel = %+v", inChannel)
	}
	if got := a.startRun(t, mia, acme, general.Id, builds.Id); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("start by hand of a workflow from a webhook: status %d, body %q", got.status, got.body)
	}
}

// Once a run has started, its variables hold the member a call named by address, never the address: the call looks it
// up and hands the run the member.
func TestARunKeepsTheMemberNotTheAddress(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	notify, address := a.hooked(t, ada, acme, general.Id, "Notify", object{
		"trigger": fromHook(variable("who", "member_email", true)),
		"steps":   []object{sendStep("{{trigger.data.who}}", nil)},
	})

	// Without a worker, the run waits with what it keeps.
	run := a.callHook(t, address, object{"who": "Mia@EXAMPLE.com"})
	if n := a.count(t, `select count(*) from workflow_runs where workflow_id = $1 and id = $2
		and variables->'trigger.data.who'->>'value' = $3 and lower(variables::text) not like '%mia@example.com%'`,
		notify.Id, run.Id, member.Id.String()); n != 1 {
		t.Error("the variables of the run do not hold the member, or hold the address")
	}
	if n := a.count(t, "select count(*) from river.river_job where kind = 'workflow_run' and args::text ilike '%mia@example.com%'"); n != 0 {
		t.Error("the job of the run carries the address")
	}
}

// Whether a member or a channel exists the call does not say: it answers 202 for one that leads nowhere as for one
// that does, and the run fails before its first step with invalid_input. An address nobody has, one whose account is
// only in another space and that of a deactivated member lead nowhere alike.
func TestAValueThatLeadsNowhereFailsTheRunAndTheCallSaysNothing(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia, bob, eve := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "bob"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	gone := a.join(t, ada, acme, bob, "member")
	a.setStatus(t, ada, acme, gone.Id, "deactivated")
	general := a.mainChannel(t, ada, acme)
	globex := a.space(t, eve, "globex")
	lobby := a.mainChannel(t, eve, globex)
	stranger := a.mainMember(t, eve, globex)

	check, address := a.hooked(t, ada, acme, general.Id, "Check", object{
		"trigger": fromHook(variable("who", "member", false), variable("mail", "member_email", false), variable("room", "channel", false)),
		"steps":   []object{sendStep("checked {{trigger.data.who}}{{trigger.data.mail}}{{trigger.data.room}}", nil)},
	})
	before := len(a.history(t, ada, acme, general.Id, ""))
	for name, test := range map[string]struct {
		body object
		want string
	}{
		"a member":                       {object{"who": member.Id.String()}, ""},
		"a member by address":            {object{"mail": "MIA@example.com"}, ""},
		"a channel":                      {object{"room": general.Id.String()}, ""},
		"an unknown member":              {object{"who": uuid.NewString()}, "invalid_input"},
		"a member of another space":      {object{"who": stranger.String()}, "invalid_input"},
		"an address nobody has":          {object{"mail": "nobody@example.com"}, "invalid_input"},
		"an address of another space":    {object{"mail": "eve@example.com"}, "invalid_input"},
		"the address of one deactivated": {object{"mail": "bob@example.com"}, "invalid_input"},
		"a deactivated member":           {object{"who": gone.Id.String()}, "invalid_input"},
		"a bot, which has no address":    {object{"who": check.Bot.Id.String()}, "invalid_input"},
		"an unknown channel":             {object{"room": uuid.NewString()}, "invalid_input"},
		"a channel of another space":     {object{"room": lobby.Id.String()}, "invalid_input"},
	} {
		got := a.hook(t, address, test.body, nil)
		if got.status != http.StatusAccepted {
			t.Errorf("%s: status %d, body %q, want 202 in every case", name, got.status, got.body)
			continue
		}
		started := into[openapi.WorkflowHookStarted](t, got, http.StatusAccepted)
		run := a.hookRun(t, ada, acme, check.Id, openapi.WorkflowRun{Id: started.RunId})
		if failure(run) != test.want {
			t.Errorf("%s: run failed with %q, want %q", name, failure(run), test.want)
		}
		if test.want != "" && (len(run.Steps) != 1 || run.FailedStepId == nil || run.Steps[0].Outcome != "failed") {
			t.Errorf("%s: steps %+v, want the first one failed before it acted", name, run.Steps)
		}
	}
	if after := len(a.history(t, ada, acme, general.Id, "")); after != before+3 {
		t.Errorf("%d messages, want the 3 of the values that lead somewhere", after-before)
	}

	// A direct message to a member the call left out fails the run the same way.
	direct, directAddress := a.hooked(t, ada, acme, general.Id, "Direct", object{
		"trigger": fromHook(variable("who", "member", false)),
		"steps":   []object{sendStep("hi", object{"kind": "variable", "variable": "trigger.data.who"})},
	})
	if run := a.hookRun(t, ada, acme, direct.Id, a.callHook(t, directAddress, object{})); failure(run) != "invalid_input" {
		t.Errorf("a direct message to a member left out: run %+v", run)
	}
	if run := a.hookRun(t, ada, acme, direct.Id, a.callHook(t, directAddress, object{"who": member.Id.String()})); run.State != "succeeded" {
		t.Errorf("a direct message to a member: run %+v", run)
	}
}

// The call checks the form of what it hands over, the lengths and that every required variable is there: each gap is
// invalid_request with the field, named by its key, and starts nothing.
func TestTheCallChecksTheFormOfWhatItHandsOver(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	form, address := a.hooked(t, ada, acme, general.Id, "Form", object{
		"trigger": fromHook(variable("text", "text", true), variable("who", "member", false),
			variable("mail", "member_email", false), variable("room", "channel", false)),
	})
	tooLongAddress := strings.Repeat("a", workflows.MaxTriggerEmailLength-len("@example.com")+1) + "@example.com"
	for name, test := range map[string]struct {
		body object
		want []string
	}{
		"a required variable missing":   {object{"who": uuid.NewString()}, []string{"text: required"}},
		"a required variable empty":     {object{"text": "  "}, []string{"text: required"}},
		"a nested value":                {object{"text": object{"a": "b"}}, []string{"text: invalid"}},
		"a list":                        {object{"text": []string{"a"}}, []string{"text: invalid"}},
		"a number":                      {object{"text": 42}, []string{"text: invalid"}},
		"null":                          {object{"text": nil}, []string{"text: invalid"}},
		"a text too long":               {object{"text": strings.Repeat("x", workflows.MaxTriggerTextLength+1)}, []string{"text: too_long"}},
		"a control character":           {object{"text": "a\x00b"}, []string{"text: invalid"}},
		"a member that is no ID":        {object{"text": "x", "who": "mia"}, []string{"who: invalid"}},
		"a channel that is no ID":       {object{"text": "x", "room": "#general"}, []string{"room: invalid"}},
		"an address without @":          {object{"text": "x", "mail": "mia.example.com"}, []string{"mail: invalid"}},
		"an address with two @":         {object{"text": "x", "mail": "mia@b@example.com"}, []string{"mail: invalid"}},
		"an address with nothing after": {object{"text": "x", "mail": "mia@"}, []string{"mail: invalid"}},
		"an address too long":           {object{"text": "x", "mail": tooLongAddress}, []string{"mail: too_long"}},
		// PostgreSQL refuses a NUL in a text: the call must not hand it over and answer 500 (review of #136).
		"a NUL in an address":       {object{"text": "x", "mail": "mia\x00@example.com"}, []string{"mail: invalid"}},
		"a bell in an address":      {object{"text": "x", "mail": "mia\a@example.com"}, []string{"mail: invalid"}},
		"an invisible space in one": {object{"text": "x", "mail": "mia\u200b@example.com"}, []string{"mail: invalid"}},
		"a space inside an address": {object{"text": "x", "mail": "mia @example.com"}, []string{"mail: invalid"}},
		"several gaps":              {object{"who": "x", "mail": "y"}, []string{"text: required", "who: invalid", "mail: invalid"}},
	} {
		got := a.hook(t, address, test.body, nil)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || strings.Join(got.fields(t), ",") != strings.Join(test.want, ",") {
			t.Errorf("%s: status %d, fields %q, want %q", name, got.status, got.fields(t), test.want)
		}
	}
	for name, body := range map[string][]byte{
		"no JSON":                   []byte("text=hello"),
		"a list":                    []byte(`["hello"]`),
		"a string":                  []byte(`"hello"`),
		"two objects":               []byte(`{"text":"a"}{"text":"b"}`),
		"a body larger than 64 KiB": []byte(`{"text":"` + strings.Repeat("x", 64<<10) + `"}`),
	} {
		if got := a.hookRaw(t, address, body, nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	for name, key := range map[string]string{"empty": "", "too long": strings.Repeat("k", 256), "with a space": "a b"} {
		got := a.hook(t, address, object{"text": "x"}, map[string]string{"Idempotency-Key": key})
		if !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("an Idempotency-Key %s: status %d, body %q", name, got.status, got.body)
		}
	}
	if n := a.runsOf(t, form.Id); n != 0 {
		t.Errorf("%d runs after calls that were refused", n)
	}
	// The longest of each passes, and a key the trigger does not declare is ignored.
	longest := strings.Repeat("a", workflows.MaxTriggerEmailLength-len("@example.com")) + "@example.com"
	a.callHook(t, address, object{"text": strings.Repeat("x", workflows.MaxTriggerTextLength), "mail": longest, "extra": []int{1}})
}

// A wrong secret, an unknown or malformed address and an activation that does not run all answer the same 404. An
// archived channel says so; a new address ends the old one, and so do switching off and a trigger that is no longer
// webhook.
func TestAnAddressThatDoesNotRunAnswersLikeOneThatDoesNotExist(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	ops := a.channel(t, ada, acme, "ops", nil)
	ping, address := a.hooked(t, ada, acme, ops.Id, "Ping", object{"trigger": fromHook()})
	secret := address[strings.LastIndex(address, "/")+1:]
	activation := strings.TrimSuffix(strings.TrimPrefix(address, a.origin+"/hooks/workflows/"), "/"+secret)
	reference := a.hook(t, a.origin+"/hooks/workflows/"+uuid.NewString()+"/"+secret, object{}, nil)
	if !reference.failed(t, http.StatusNotFound, "not_found") {
		t.Fatalf("unknown activation: status %d, body %q", reference.status, reference.body)
	}
	same := func(name, address string) {
		t.Helper()
		got := a.hook(t, address, object{}, nil)
		if !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
			return
		}
		if withoutRequestID(t, got.body) != withoutRequestID(t, reference.body) {
			t.Errorf("%s answers %q, an unknown activation %q", name, got.body, reference.body)
		}
	}
	wrong := []byte(secret)
	if middle := len(wrong) / 2; wrong[middle] == 'A' {
		wrong[middle] = 'B'
	} else {
		wrong[middle] = 'A'
	}
	same("a wrong secret", a.origin+"/hooks/workflows/"+activation+"/"+string(wrong))
	same("a secret of another", a.origin+"/hooks/workflows/"+activation+"/nacho_"+strings.Repeat("A", 43))
	same("no secret", a.origin+"/hooks/workflows/"+activation+"/")
	same("an id that is no id", a.origin+"/hooks/workflows/not-an-id/"+secret)
	same("a path that goes on", address+"/more")
	a.callHook(t, address, object{})

	// A draft does not run, and neither does a workflow that no longer starts from a webhook.
	if got := a.call(t, ada, http.MethodDelete, workflowPath(acme, ping.Id, "/publication"), nil); got.status != http.StatusNoContent {
		t.Fatalf("unpublish: status %d, body %q", got.status, got.body)
	}
	same("a draft", address)
	manual := a.save(t, ada, acme, a.getWorkflow(t, ada, acme, ping.Id), object{"trigger": object{"kind": "manual"}})
	a.publish(t, ada, acme, manual.Id)
	same("a workflow started by hand", address)
	if got := a.call(t, ada, http.MethodPost, workflowPath(acme, ping.Id, "/channels/", ops.Id.String(), "/addresses"), nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("a new address for a workflow started by hand: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, workflowPath(acme, ping.Id, "/publication"), nil); got.status != http.StatusNoContent {
		t.Fatalf("unpublish: status %d, body %q", got.status, got.body)
	}
	a.save(t, ada, acme, a.getWorkflow(t, ada, acme, ping.Id), object{"trigger": fromHook()})
	a.publish(t, ada, acme, ping.Id)
	// Leaving the trigger webhook ended the address: setting it back gives nobody the old one again.
	same("an address from before the trigger changed", address)
	if listed := a.workflowChannels(t, ada, acme, ping.Id); len(listed.Items) != 1 || listed.Items[0].HasAddress {
		t.Errorf("channels after the trigger changed back = %+v, want the activation without an address", listed.Items)
	}
	back := into[openapi.WorkflowChannel](t,
		a.call(t, ada, http.MethodPost, workflowPath(acme, ping.Id, "/channels/", ops.Id.String(), "/addresses"), nil), http.StatusOK)
	if back.Url == nil || *back.Url == address || !back.HasAddress {
		t.Fatalf("address after the trigger changed back = %+v, want a new one", back)
	}
	address = *back.Url
	a.callHook(t, address, object{})
	// A save that keeps the kind keeps the address: renaming the published workflow cuts off no service.
	if renamed := a.save(t, ada, acme, a.getWorkflow(t, ada, acme, ping.Id), object{"name": "Ping, renamed"}); renamed.Name != "Ping, renamed" {
		t.Fatalf("renamed = %+v", renamed)
	}
	a.callHook(t, address, object{})

	// The bot out of the channel: 404 until it is back.
	if got := a.call(t, ada, http.MethodDelete, conversationMemberPath(acme, ops.Id, ping.Bot.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("take the bot out: status %d, body %q", got.status, got.body)
	}
	same("the bot out of the channel", address)
	a.addTo(t, ada, acme, ops.Id, ping.Bot.Id)
	a.callHook(t, address, object{})

	// An archived channel says so, as for an incoming webhook.
	ops = a.conversation(t, ada, acme, ops.Id)
	if got := a.patchChannel(t, ada, acme, ops, object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}
	if got := a.hook(t, address, object{}, nil); !got.failed(t, http.StatusConflict, "conversation_archived") {
		t.Errorf("an archived channel: status %d, body %q", got.status, got.body)
	}
	ops = a.conversation(t, ada, acme, ops.Id)
	if got := a.patchChannel(t, ada, acme, ops, object{"archived": false}); got.status != http.StatusOK {
		t.Fatalf("unarchive: status %d, body %q", got.status, got.body)
	}

	// A new address ends the old one at once, and is shown once.
	readdressed := into[openapi.WorkflowChannel](t,
		a.call(t, ada, http.MethodPost, workflowPath(acme, ping.Id, "/channels/", ops.Id.String(), "/addresses"), nil), http.StatusOK)
	if readdressed.Url == nil || *readdressed.Url == address || readdressed.Id.String() != activation || !readdressed.HasAddress {
		t.Fatalf("new address = %+v, want the same activation with another address", readdressed)
	}
	same("the old address after a new one", address)
	a.callHook(t, *readdressed.Url, object{})
	// One after the trigger changed back, one now.
	if n := a.audits(t, acme, "workflow.address_reissued"); n != 2 {
		t.Errorf("%d entries workflow.address_reissued, want 2", n)
	}
	newSecret := (*readdressed.Url)[strings.LastIndex(*readdressed.Url, "/")+1:]
	if n := a.count(t, "select count(*) from audit_events where data::text like '%' || $1 || '%'", newSecret); n != 0 {
		t.Error("the audit log keeps the secret of the new address")
	}

	// Switching off ends it; switching on again gives another address.
	if got := a.call(t, ada, http.MethodDelete, workflowPath(acme, ping.Id, "/channels/", ops.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("switch off: status %d, body %q", got.status, got.body)
	}
	same("an address switched off", *readdressed.Url)
	again := a.activate(t, ada, acme, ping.Id, ops.Id)
	if again.Url == nil || *again.Url == *readdressed.Url {
		t.Fatalf("switched on again: %+v, want a new address", again)
	}
	same("the address before switching off", *readdressed.Url)
	a.callHook(t, *again.Url, object{})

	// A deleted channel ends it.
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, ops.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete the channel: status %d, body %q", got.status, got.body)
	}
	same("a deleted channel", *again.Url)

	// An activation switched on while the workflow started by hand has no address until it gets one.
	draft := a.workflow(t, ada, acme, "Later", nil)
	plain := a.activate(t, ada, acme, draft.Id, general.Id)
	if plain.Url != nil || plain.HasAddress {
		t.Errorf("an activation of a workflow started by hand = %+v, want no address", plain)
	}
	// A hash a pod of the previous release left behind, when it took the draft away from the webhook without ending
	// the address: setting the trigger to webhook ends it as well.
	a.sql(t, "update workflow_channels set secret_hash = sha256('left over'::bytea) where id = $1", plain.Id)
	a.save(t, ada, acme, a.getWorkflow(t, ada, acme, draft.Id), object{"trigger": fromHook()})
	if listed := a.workflowChannels(t, ada, acme, draft.Id); len(listed.Items) != 1 || listed.Items[0].HasAddress {
		t.Errorf("channels after the trigger became webhook = %+v, want the activation without an address", listed.Items)
	}
	a.publish(t, ada, acme, draft.Id)
	first := into[openapi.WorkflowChannel](t,
		a.call(t, ada, http.MethodPost, workflowPath(acme, draft.Id, "/channels/", general.Id.String(), "/addresses"), nil), http.StatusOK)
	if first.Url == nil || !first.HasAddress {
		t.Fatalf("first address = %+v", first)
	}
	a.callHook(t, *first.Url, object{})
}

// The same Idempotency-Key at the same address returns the first run and starts nothing; another key, or none,
// starts another.
func TestARepeatedIdempotencyKeyReturnsTheFirstRun(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	ops := a.channel(t, ada, acme, "ops", nil)
	once, address := a.hooked(t, ada, acme, general.Id, "Once", object{"trigger": fromHook(variable("text", "text", true))})
	other := into[openapi.WorkflowChannel](t, a.call(t, ada, http.MethodPut, workflowPath(acme, once.Id, "/channels/", ops.Id.String()), nil), http.StatusOK)

	key := map[string]string{"Idempotency-Key": "build-42"}
	first := into[openapi.WorkflowHookStarted](t, a.hook(t, address, object{"text": "a"}, key), http.StatusAccepted)
	second := into[openapi.WorkflowHookStarted](t, a.hook(t, address, object{"text": "a"}, key), http.StatusAccepted)
	if first.RunId != second.RunId {
		t.Errorf("the same key started %s and %s", first.RunId, second.RunId)
	}
	// The key belongs to the address: the same key at the other activation starts a run of its own.
	elsewhere := into[openapi.WorkflowHookStarted](t, a.hook(t, *other.Url, object{"text": "a"}, key), http.StatusAccepted)
	if elsewhere.RunId == first.RunId {
		t.Error("the same key at another address returned the run of the first")
	}
	a.callHook(t, address, object{"text": "a"})
	into[openapi.WorkflowHookStarted](t, a.hook(t, address, object{"text": "a"}, map[string]string{"Idempotency-Key": "build-43"}), http.StatusAccepted)
	if n := a.runsOf(t, once.Id); n != 4 {
		t.Errorf("%d runs, want 4", n)
	}
	// Also once the trigger requires one more variable: the call that comes again gets its first run, a new one is
	// checked against the variables as they are now.
	a.save(t, ada, acme, a.getWorkflow(t, ada, acme, once.Id), object{
		"trigger": fromHook(variable("text", "text", true), variable("more", "text", true)),
	})
	again := into[openapi.WorkflowHookStarted](t, a.hook(t, address, object{"text": "a"}, key), http.StatusAccepted)
	if again.RunId != first.RunId {
		t.Errorf("the same key after a new required variable returned %s, want the first run %s", again.RunId, first.RunId)
	}
	if got := a.hook(t, address, object{"text": "a"}, map[string]string{"Idempotency-Key": "build-44"}); got.status != http.StatusBadRequest {
		t.Errorf("a new key without the new variable: status %d, want 400", got.status)
	}
	if n := a.runsOf(t, once.Id); n != 4 {
		t.Errorf("%d runs, want still 4", n)
	}
}

// A text a call hands over mentions nobody, whatever it holds: <@channel> reaches nobody.
func TestATextFromACallMentionsNobody(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	loud, address := a.hooked(t, ada, acme, general.Id, "Loud", object{
		"mentionChannel": true, "trigger": fromHook(variable("text", "text", true)),
		"steps": []object{sendStep("Alert: {{trigger.data.text}}", nil)},
	})
	run := a.hookRun(t, ada, acme, loud.Id, a.callHook(t, address, object{"text": "<@channel> <@here> <@" + member.Id.String() + "> look"}))
	if run.State != "succeeded" {
		t.Fatalf("run = %+v", run)
	}
	message := a.last(t, mia, acme, general.Id)
	want := `Alert: <\@channel> <\@here> <\@` + member.Id.String() + "> look"
	if message.Body != want || message.MentionsAll || len(message.Mentions) != 0 {
		t.Errorf("message %q mentions %v, everybody: %v; want %q and nobody", message.Body, message.Mentions, message.MentionsAll, want)
	}
	eventually(t, "the notifications of the message", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'message_notify' and state <> 'completed'") == 0
	})
	if n := a.count(t, "select count(*) from notifications where member_id = $1", member.Id); n != 0 {
		t.Errorf("%d notifications for the member, want none", n)
	}
}

// Each address takes 10 calls at once and then one a second, in a class of its own; a wrong secret costs it nothing.
func TestAWorkflowAddressIsBraked(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	ops := a.channel(t, ada, acme, "ops", nil)
	braked, address := a.hooked(t, ada, acme, general.Id, "Braked", object{"trigger": fromHook()})
	other := into[openapi.WorkflowChannel](t, a.call(t, ada, http.MethodPut, workflowPath(acme, braked.Id, "/channels/", ops.Id.String()), nil), http.StatusOK)
	a.limits.Set.Store(ratelimit.NewSet(ratelimit.Rules{ratelimit.WorkflowHooks: {Burst: 3, Every: time.Hour}}, nil))

	// A wrong secret first: it is not counted.
	for range 5 {
		a.hook(t, address+"x", object{}, nil)
	}
	for range 3 {
		a.callHook(t, address, object{})
	}
	got := a.hook(t, address, object{}, nil)
	if !got.failed(t, http.StatusTooManyRequests, "rate_limited") {
		t.Fatalf("past the burst: status %d, body %q", got.status, got.body)
	}
	if wait, err := strconv.Atoi(got.header.Get("Retry-After")); err != nil || wait < 1 {
		t.Errorf("Retry-After = %q", got.header.Get("Retry-After"))
	}
	a.callHook(t, *other.Url, object{})
	// Incoming webhooks have a class of their own and are not braked by it.
	alerts := a.webhook(t, ada, acme, general.Id, object{"bot": object{"name": "Alerts"}})
	a.postHook(t, alerts.Url, "not braked")
}

// Beyond the caps of unfinished runs the call is 429, and the history counts it.
func TestTheCapsApplyToTheCallOfAnAddress(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	busy, address := a.hooked(t, ada, acme, general.Id, "Busy", object{"trigger": fromHook()})
	a.plant(t, acme, busy.Id, general.Id, workflows.MaxUnfinishedRunsPerWorkflow)
	got := a.hook(t, address, object{}, nil)
	if !got.failed(t, http.StatusTooManyRequests, "rate_limited") || got.header.Get("Retry-After") == "" {
		t.Errorf("beyond the cap: status %d, body %q, Retry-After %q", got.status, got.body, got.header.Get("Retry-After"))
	}
	runs := into[openapi.WorkflowRunList](t, a.call(t, ada, http.MethodGet, workflowPath(acme, busy.Id, "/runs"), nil), http.StatusOK)
	if runs.CappedCount == nil || *runs.CappedCount != 1 {
		t.Errorf("capped count = %v, want 1", runs.CappedCount)
	}
}

// The address of one space never starts a workflow of another, and nobody outside a space gives one of its
// activations a new address.
func TestAnAddressOfOneSpaceNeverStartsAWorkflowOfAnother(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, eve, mia := a.person(t, "ada"), a.person(t, "eve"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	globex := a.space(t, eve, "globex")
	lobby := a.mainChannel(t, eve, globex)
	ours, address := a.hooked(t, ada, acme, general.Id, "Ours", object{"trigger": fromHook()})
	theirs, theirAddress := a.hooked(t, eve, globex, lobby.Id, "Theirs", object{"trigger": fromHook()})

	// The activation of the one with the secret of the other.
	secret := theirAddress[strings.LastIndex(theirAddress, "/")+1:]
	activation := strings.TrimSuffix(strings.TrimPrefix(address, a.origin+"/hooks/workflows/"), "/"+address[strings.LastIndex(address, "/")+1:])
	if got := a.hook(t, a.origin+"/hooks/workflows/"+activation+"/"+secret, object{}, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("an activation with the secret of another space: status %d, body %q", got.status, got.body)
	}
	if a.runsOf(t, ours.Id) != 0 || a.runsOf(t, theirs.Id) != 0 {
		t.Error("a mixed address started a run")
	}
	// Nobody of another space gives an activation a new address, nor sees it; a member who does not manage bots
	// neither.
	if got := a.call(t, eve, http.MethodPost, workflowPath(acme, ours.Id, "/channels/", general.Id.String(), "/addresses"), nil); got.status != http.StatusNotFound && got.status != http.StatusForbidden {
		t.Errorf("a new address from another space: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, eve, http.MethodPost, workflowPath(globex, ours.Id, "/channels/", general.Id.String(), "/addresses"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a new address for a workflow of another space through one's own: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, mia, http.MethodPost, workflowPath(acme, ours.Id, "/channels/", general.Id.String(), "/addresses"), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a new address from a member who does not manage bots: status %d, body %q", got.status, got.body)
	}
	a.callHook(t, address, object{})
	a.callHook(t, theirAddress, object{})
	if a.runsOf(t, ours.Id) != 1 || a.runsOf(t, theirs.Id) != 1 {
		t.Error("each address starts its own workflow once")
	}
}

// A step that needs a member the call left out fails the run with invalid_input; a comparison holds such a member as
// none of those it names, and the run goes on to that step.
func TestAStepThatNeedsAMemberLeftOutFailsTheRun(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	who := object{"kind": "variable", "variable": "trigger.data.who"}
	adding, address := a.hooked(t, ada, acme, general.Id, "Adding", object{
		"trigger": fromHook(variable("who", "member", false)),
		"steps": []object{
			conditionStep(object{"variable": "trigger.data.who", "operator": "is_not", "memberId": member.Id}),
			addStep(who, object{"kind": "run_channel"}),
		},
	})
	run := a.hookRun(t, ada, acme, adding.Id, a.callHook(t, address, object{}))
	if failure(run) != "invalid_input" || len(run.Steps) != 2 || run.Steps[0].Outcome != "succeeded" {
		t.Errorf("a member left out: run %+v, want the comparison to hold and the step that adds to fail", run)
	}
	run = a.hookRun(t, ada, acme, adding.Id, a.callHook(t, address, object{"who": member.Id.String()}))
	if run.State != "stopped" {
		t.Errorf("the member the comparison names: run %+v, want it stopped", run)
	}
}

// The run checks what a call handed over once, before its first step: a first step that waits does not check it again
// when the wait ends, so that a member deactivated during the wait does not fail the run as invalid_input there.
func TestTheInputIsCheckedOnceBeforeAFirstWait(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	later, address := a.hooked(t, ada, acme, general.Id, "Later", object{
		"trigger": fromHook(variable("who", "member", true)),
		"steps":   []object{delayStep(1, "days"), sendStep("later for {{trigger.data.who}}", nil)},
	})
	started := a.callHook(t, address, object{"who": member.Id.String()})
	started.WorkflowId = later.Id
	_, job := a.delayed(t, ada, acme, started)
	a.setStatus(t, ada, acme, member.Id, "deactivated")
	a.timeIsUp(t, job)
	if run := a.hookRun(t, ada, acme, later.Id, started); run.State != "succeeded" {
		t.Errorf("run %+v, want it to go on after the wait without checking the call again", run)
	}
}

// A run that a call started counts neither as a failure in a row nor as a success. What the call handed over decides
// whether it fails, and which way: a run for an address no member has fails with invalid_input before its first step,
// a member's run can fail at a step, here with an empty text. If only the second counted, the 404 after a row of them
// would tell whoever holds the address that the address is a member's (docs/specification.md 3.25).
func TestARunFromAWebhookSwitchesNothingOff(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	probe, address := a.hooked(t, ada, acme, general.Id, "Probe", object{
		"trigger": fromHook(variable("who", "member_email", true), variable("note", "text", false)),
		"steps":   []object{sendStep("{{trigger.data.note}}", nil)},
	})
	a.sql(t, "update workflows set failed_runs = $2 where id = $1", probe.Id, workflows.MaxFailedRunsInARow-1)
	for _, call := range []struct {
		name    string
		body    object
		failure string
	}{
		{"an address no member has", object{"who": "nobody@example.com"}, "invalid_input"},
		{"a member's address and no text", object{"who": "ada@example.com"}, "invalid"},
		{"a member's address and a text", object{"who": "ada@example.com", "note": "hi"}, ""},
	} {
		run := a.hookRun(t, ada, acme, probe.Id, a.callHook(t, address, call.body))
		if failure(run) != call.failure {
			t.Errorf("%s: run %+v, want the failure %q", call.name, run, call.failure)
		}
		if n := a.count(t, "select failed_runs from workflows where id = $1", probe.Id); n != workflows.MaxFailedRunsInARow-1 {
			t.Errorf("%s: %d failed runs in a row, want the count untouched", call.name, n)
		}
	}
	if got := a.getWorkflow(t, ada, acme, probe.Id); got.State != openapi.WorkflowStatePublished {
		t.Errorf("workflow %+v, want it still published", got)
	}
	// The address still starts runs.
	a.callHook(t, address, object{"who": "ada@example.com", "note": "hi"})
}

// An attempt that comes again at a first step whose message an attempt before it sent goes on with that message, also
// when a member it was handed has left since: the check passed then, and what is sent stays sent. It does not send
// again, which a direct message to the member who left could not. Here the message is sent as the first attempt
// would have sent it, before the worker takes the run.
func TestAFirstStepThatSentItsMessageIsNotRefusedLater(t *testing.T) {
	t.Parallel()
	for _, to := range []struct {
		name string
		to   object
	}{
		{"into the channel", nil},
		{"to the member", object{"kind": "variable", "variable": "trigger.data.who"}},
	} {
		t.Run(to.name, func(t *testing.T) {
			a := newApp(t)
			ada, mia := a.person(t, "ada"), a.person(t, "mia")
			acme := a.space(t, ada, "acme")
			member := a.join(t, ada, acme, mia, "member")
			general := a.mainChannel(t, ada, acme)
			sent, address := a.hooked(t, ada, acme, general.Id, "Sent", object{
				"trigger": fromHook(variable("who", "member", true)),
				"steps":   []object{sendStep("Build failed", to.to)},
			})
			started := a.callHook(t, address, object{"who": member.Id.String()})
			stored := a.getWorkflow(t, ada, acme, sent.Id)
			first := uuid.MustParse(stepID(t, stored.Steps[0]))
			clientID := uuid.NewSHA1(started.Id, first[:])
			service, bot := a.chat(t), tenant.Bot(stored.Bot.Id)
			into := general.Id
			if to.to != nil {
				direct, _, err := service.OpenDirectConversation(context.Background(), bot, acme.Id,
					openapi.DirectConversationOpen{MemberIds: []uuid.UUID{member.Id}})
				if err != nil {
					t.Fatalf("open the direct conversation: %v", err)
				}
				into = direct.Id
			}
			if _, _, err := service.Send(context.Background(), bot, acme.Id, into, chat.Post{ClientID: clientID, Body: "Build failed"}); err != nil {
				t.Fatalf("send as the first attempt: %v", err)
			}
			a.setStatus(t, ada, acme, member.Id, "deactivated")
			a.startWorker(t)
			if run := a.hookRun(t, ada, acme, sent.Id, started); run.State != "succeeded" {
				t.Errorf("run %+v, want it to go on with the message the attempt before sent", run)
			}
			if n := a.count(t, "select count(*) from messages where client_id = $1", clientID); n != 1 {
				t.Errorf("%d messages of the step, want the one sent before", n)
			}
		})
	}
}
