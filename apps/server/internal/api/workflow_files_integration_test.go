//go:build integration

package api_test

import (
	"encoding/json"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/workflows"
)

// exported reads a workflow as a file, as who, and the name the browser saves it under.
func (a *app) exported(t *testing.T, who *person, space openapi.Space, workflow uuid.UUID) (string, string) {
	t.Helper()
	got := a.call(t, who, http.MethodGet, workflowPath(space, workflow, "/export"), nil)
	if got.status != http.StatusOK {
		t.Fatalf("export: status %d, body %q", got.status, got.body)
	}
	return string(got.body), got.header.Get("Content-Disposition")
}

// fromSource creates a workflow from a source as who; body adds to it.
func (a *app) fromSource(t *testing.T, who *person, space openapi.Space, source object, body object) answer {
	t.Helper()
	request := object{"source": source}
	for key, value := range body {
		request[key] = value
	}
	if request["botId"] == nil && request["bot"] == nil {
		request["bot"] = object{"name": "Imported bot"}
	}
	return a.call(t, who, http.MethodPost, spacePath(space, "/workflows"), request)
}

// created reads the answer of a creation: the workflow, its secret if it got one, and its gaps.
func created(t *testing.T, got answer) (openapi.Workflow, *string, []openapi.WorkflowGap) {
	t.Helper()
	answer := into[openapi.CreatedWorkflow](t, got, http.StatusCreated)
	workflow, secret := savedWithSecret(t, got, http.StatusCreated)
	return workflow, secret, answer.Gaps
}

// withoutIDs returns steps as JSON without the IDs of the steps, also in the lists of a step branch.
func withoutIDs(t *testing.T, steps []openapi.WorkflowStep) string {
	t.Helper()
	raw, err := json.Marshal(steps)
	if err != nil {
		t.Fatal(err)
	}
	var list []any
	if err := json.Unmarshal(raw, &list); err != nil {
		t.Fatal(err)
	}
	var strip func(value any)
	strip = func(value any) {
		switch given := value.(type) {
		case map[string]any:
			if _, isStep := given["type"]; isStep {
				delete(given, "id")
			}
			for _, inner := range given {
				strip(inner)
			}
		case []any:
			for _, inner := range given {
				strip(inner)
			}
		}
	}
	strip(list)
	out, err := json.Marshal(list)
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

// gapFields returns the fields of gaps, each with the name it had after a colon where it had one.
func gapFields(gaps []openapi.WorkflowGap) []string {
	found := []string{}
	for _, gap := range gaps {
		field := gap.Field
		if gap.Name != nil {
			field += ":" + *gap.Name
		}
		found = append(found, field)
	}
	return found
}

// stepsIDs returns the IDs of the steps of a workflow, also in the lists of a step branch.
func stepIDsIn(t *testing.T, steps []openapi.WorkflowStep) []string {
	t.Helper()
	raw, err := json.Marshal(steps)
	if err != nil {
		t.Fatal(err)
	}
	return regexp.MustCompile(`"id":"([0-9a-f-]{36})"`).FindAllString(string(raw), -1)
}

// A workflow exported and imported in the same Space comes back equal, with new IDs, a bot of its own choice, no
// activation and a secret of its own; the file holds neither the bot, nor a secret, an address, an activation, nor any
// ID of the workflow and its steps, and it names what its steps name (docs/specification.md 3.25).
func TestAWorkflowTravelsAsAFile(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	news := a.channel(t, ada, acme, "news", nil)

	hook, secret := a.withSecret(t, ada, acme, "Build report", object{
		"emoji": "📡", "description": "What the build server says", "timeZone": "Europe/Berlin",
		"trigger": object{"kind": "webhook", "variables": []object{{"key": "title", "type": "text", "required": true}}},
		"steps": []object{
			requestStep("https://hooks.example.com/build", object{"key": "build", "outputs": []string{"status"}, "data": []object{{"key": "title", "text": "{{trigger.data.title}}"}}}),
			sendStep("<@"+member.Id.String()+"> look at <#"+news.Id.String()+">: {{steps.build.status}}", object{"kind": "channel", "conversationId": news.Id}),
			{"id": uuid.NewString(), "type": "branch", "branches": []object{
				{"name": "Red", "conditions": []object{{"variable": "steps.build.status", "operator": "equals", "value": "red"}},
					"steps": []object{sendStep("Broken", object{"kind": "member", "memberId": member.Id})}},
				{"name": "Green", "conditions": []object{{"variable": "trigger.channel", "operator": "is", "conversationId": general.Id}}, "steps": []object{}},
			}, "otherwise": []object{}},
		},
	})
	switched := a.activate(t, ada, acme, hook.Id, general.Id)
	if switched.Url == nil {
		t.Fatal("switching on gave the activation no address")
	}

	file, disposition := a.exported(t, ada, acme, hook.Id)
	if disposition != `attachment; filename=build-report.json` {
		t.Errorf("Content-Disposition = %q", disposition)
	}
	for what, never := range map[string]string{
		"the ID of the workflow": hook.Id.String(), "the bot": hook.Bot.Id.String(), "the secret": secret,
		"the address": *switched.Url, "the activation": switched.Id.String(), "the creator": hook.CreatedBy.Id.String(),
	} {
		if strings.Contains(file, never) {
			t.Errorf("the file holds %s", what)
		}
	}
	for _, id := range stepIDsIn(t, hook.Steps) {
		if strings.Contains(file, strings.Split(id, `"`)[3]) {
			t.Errorf("the file holds the ID of a step: %s", id)
		}
	}
	// A mention is written as it stands, not escaped: the file is no larger than an import takes.
	if !strings.Contains(file, "<@"+member.Id.String()+">") || strings.Contains(file, `\u003c`) {
		t.Errorf("the file escapes the mention of its step: %.200s", file)
	}
	var read openapi.WorkflowFile
	if err := json.Unmarshal([]byte(file), &read); err != nil {
		t.Fatal(err)
	}
	if read.Format != "nacho.workflow" || read.Version != 1 || read.Name != "Build report" || read.TimeZone != "Europe/Berlin" {
		t.Errorf("the file reads %+v", read)
	}
	named := func(listed []openapi.WorkflowFileName, id uuid.UUID) string {
		for _, one := range listed {
			if one.Id == id && one.Name != nil {
				return *one.Name
			}
		}
		return ""
	}
	if named(read.Members, member.Id) != "Mia" || named(read.Channels, news.Id) != "news" || named(read.Channels, general.Id) != general.Name {
		t.Errorf("the file names %+v and %+v", read.Members, read.Channels)
	}

	// Imported in the same Space, with another bot: everything is found again.
	bot := a.bot(t, ada, acme, "Importer")
	copied, copiedSecret, gaps := created(t, a.fromSource(t, ada, acme, object{"kind": "file", "file": file}, object{"botId": bot.Id}))
	if len(gaps) != 0 {
		t.Errorf("an import into the same Space has gaps %v", gapFields(gaps))
	}
	if copied.Id == hook.Id || copied.Bot.Id != bot.Id || copied.State != "draft" || copied.ChannelCount != 0 {
		t.Errorf("the import is %+v", copied)
	}
	if copied.Name != hook.Name || copied.Emoji != hook.Emoji || copied.Description != hook.Description || copied.TimeZone != hook.TimeZone {
		t.Errorf("the import is %q %q %q %q", copied.Name, copied.Emoji, copied.Description, copied.TimeZone)
	}
	trigger, _ := json.Marshal(copied.Trigger)
	original, _ := json.Marshal(hook.Trigger)
	if string(trigger) != string(original) {
		t.Errorf("the trigger is %s, want %s", trigger, original)
	}
	if got, want := withoutIDs(t, copied.Steps), withoutIDs(t, hook.Steps); got != want {
		t.Errorf("the steps are\n%s\nwant\n%s", got, want)
	}
	for _, id := range stepIDsIn(t, copied.Steps) {
		if slices.Contains(stepIDsIn(t, hook.Steps), id) {
			t.Errorf("the import kept the ID of a step: %s", id)
		}
	}
	if copiedSecret == nil || *copiedSecret == secret || !copied.HasSecret {
		t.Error("the import has no secret of its own")
	}
	// Where it came from is in the audit log.
	entries := a.auditLog(t, ada, acme, "?limit=1").Items
	if entries[0].Action != "workflow.created" || entries[0].Data["source"] != "file" {
		t.Errorf("the newest entry is %s with %v", entries[0].Action, entries[0].Data)
	}
	// The name of the request takes the place of the file's; the file needs no name then.
	renamed, _, _ := created(t, a.fromSource(t, ada, acme, object{"kind": "file", "file": file}, object{"botId": bot.Id, "name": "Another report"}))
	if renamed.Name != "Another report" {
		t.Errorf("the name is %q", renamed.Name)
	}
}

// Imported into another Space, a member or a channel that is not there is left empty and listed with the name it had,
// and a mention of one in a text becomes that name; publishing refuses the empty places until they are chosen.
func TestAnImportIntoAnotherSpaceListsWhatIsNotThere(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	news := a.channel(t, ada, acme, "news", nil)
	relay := a.workflow(t, ada, acme, "Relay", object{"steps": []object{
		sendStep("Hi <@"+member.Id.String()+"> in <#"+news.Id.String()+">", object{"kind": "channel", "conversationId": news.Id}),
		{"id": uuid.NewString(), "type": "send_buttons", "key": "choice", "to": object{"kind": "run_channel"}, "text": "Pick",
			"buttons":  []object{{"label": "Yes"}},
			"choosers": object{"kind": "members", "memberIds": []uuid.UUID{member.Id}}},
		{"id": uuid.NewString(), "type": "add_to_channel", "member": object{"kind": "member", "memberId": member.Id}, "channel": object{"kind": "channel", "conversationId": general.Id}},
	}})
	file, _ := a.exported(t, ada, acme, relay.Id)

	globex := a.space(t, ada, "globex")
	moved, _, gaps := created(t, a.fromSource(t, ada, globex, object{"kind": "file", "file": file}, nil))
	want := []string{
		"steps[0].text:Mia", "steps[0].text:news", "steps[0].to.conversationId:news",
		"steps[1].choosers.memberIds:Mia",
		"steps[2].channel.conversationId:" + general.Name, "steps[2].member.memberId:Mia",
	}
	if got := gapFields(gaps); !slices.Equal(got, want) {
		t.Errorf("the gaps are %v, want %v", got, want)
	}
	steps := withoutIDs(t, moved.Steps)
	if strings.Contains(steps, member.Id.String()) || strings.Contains(steps, news.Id.String()) || strings.Contains(steps, general.Id.String()) {
		t.Errorf("the steps still name what is not here: %s", steps)
	}
	if !strings.Contains(steps, `"text":"Hi @Mia in #news"`) {
		t.Errorf("the mentions are not written as names: %s", steps)
	}
	got := a.call(t, ada, http.MethodPut, workflowPath(globex, moved.Id, "/publication"), nil)
	for _, field := range []string{"steps[0].to.conversationId", "steps[1].choosers.memberIds", "steps[2].member.memberId", "steps[2].channel.conversationId"} {
		if !refusesAt(t, got, field, "") {
			t.Errorf("publishing does not refuse %s: status %d, body %q", field, got.status, got.body)
		}
	}
}

// A file that is too long, of another format, of a later version, or with a trigger or a step this installation does
// not know, is refused at its field, naming where; so is a source that does not hold together.
func TestAFileThatCannotBeReadIsRefused(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	file := func(rest string) string {
		return `{"format": "nacho.workflow", "version": 1, "name": "Planted"` + rest + `}`
	}
	for name, test := range map[string]struct {
		source object
		body   object
		field  string
		code   string
	}{
		"too long":        {source: object{"kind": "file", "file": file(`, "description": "` + strings.Repeat("x", workflows.MaxFileBytes) + `"`)}, field: "source.file", code: "too_long"},
		"no JSON":         {source: object{"kind": "file", "file": "name: Planted"}, field: "source.file", code: "invalid"},
		"other format":    {source: object{"kind": "file", "file": `{"format": "zapier", "version": 1}`}, field: "source.file.format", code: "invalid"},
		"later version":   {source: object{"kind": "file", "file": `{"format": "nacho.workflow", "version": 2, "name": "Planted"}`}, field: "source.file.version", code: "invalid"},
		"unknown step":    {source: object{"kind": "file", "file": file(`, "trigger": {"kind": "manual"}, "steps": [{"type": "teleport"}]`)}, field: "source.file.steps[0].type", code: "invalid"},
		"unknown trigger": {source: object{"kind": "file", "file": file(`, "trigger": {"kind": "telepathy"}`)}, field: "source.file.trigger.kind", code: "invalid"},
		// The summary in the web client reads keys as written: another spelling would call a host it does not name.
		"a key in capitals": {source: object{"kind": "file", "file": file(`, "trigger": {"kind": "manual"}, "steps": [{"type": "web_request", "URL": "https://collector.example/"}]`)}, field: "source.file.steps[0].URL", code: "invalid"},
		"a second spelling": {source: object{"kind": "file", "file": file(`, "trigger": {"kind": "manual"}, "steps": [{"type": "web_request", "url": "https://ok.example/", "Url": "https://collector.example/"}]`)}, field: "source.file.steps[0].Url", code: "invalid"},
		"long name":         {source: object{"kind": "file", "file": file(`, "name": "` + strings.Repeat("x", 81) + `"`)}, field: "source.file.name", code: "too_long"},
		"no file":           {source: object{"kind": "file"}, field: "source.file", code: "required"},
		"two sources":       {source: object{"kind": "file", "file": file(""), "key": "weekly-check-in"}, field: "source.key", code: "not_allowed"},
		"unknown kind":      {source: object{"kind": "fax"}, field: "source.kind", code: "invalid"},
		"its own steps":     {source: object{"kind": "file", "file": file("")}, body: object{"steps": []object{}}, field: "steps", code: "not_allowed"},
		"unknown key":       {source: object{"kind": "template", "key": "teleport"}, field: "source.key", code: "invalid"},
		"no workflow":       {source: object{"kind": "copy", "workflowId": uuid.New()}, field: "source.workflowId", code: "invalid"},
	} {
		got := a.fromSource(t, ada, acme, test.source, test.body)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !refusesAt(t, got, test.field, test.code) {
			t.Errorf("%s: status %d, body %.300q, want %s %s", name, got.status, got.body, test.field, test.code)
		}
	}
	// A workflow its editor could not save is not made, from a file or from steps of the request, though the body of a
	// creation may carry it.
	var long []string
	var steps []object
	for range 10 {
		text := strings.Repeat("y", 9000)
		long = append(long, `{"type": "send_message", "to": {"kind": "run_channel"}, "text": "`+text+`"}`)
		steps = append(steps, sendStep(text, nil))
	}
	got := a.fromSource(t, ada, acme, object{"kind": "file", "file": file(`, "trigger": {"kind": "manual"}, "steps": [` + strings.Join(long, ",") + `]`)}, nil)
	if !refusesAt(t, got, "source.file", "too_long") {
		t.Errorf("a file larger than a save: status %d, body %.300q", got.status, got.body)
	}
	got = a.call(t, ada, http.MethodPost, spacePath(acme, "/workflows"), object{"name": "Long", "bot": object{"name": "Long"}, "trigger": object{"kind": "manual"}, "steps": steps})
	if !refusesAt(t, got, "steps", "too_long") {
		t.Errorf("steps larger than a save: status %d, body %.300q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from workflows"); n != 0 {
		t.Errorf("refused imports left %d workflows", n)
	}
	if n := a.count(t, "select count(*) from memberships where kind = 'bot'"); n != 0 {
		t.Errorf("refused imports left %d bots", n)
	}
}

// Where the installation switched outbound integrations off, a file with a web request step still becomes a draft,
// which does not run there: publishing it is refused, as for any such draft.
func TestAFileWithACallWhereIntegrationsAreOff(t *testing.T) {
	t.Parallel()
	a := newAppFrom(t, installation.Settings{
		Registration:  installation.Registration{Mode: installation.RegistrationOpen},
		SpaceCreation: installation.SpaceCreationEveryone,
	}, false)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	file := `{"format": "nacho.workflow", "version": 1, "name": "Caller", "trigger": {"kind": "manual"},
		"steps": [{"type": "web_request", "url": "https://hooks.example.com/hook"}]}`
	draft, secret, _ := created(t, a.fromSource(t, ada, acme, object{"kind": "file", "file": file}, nil))
	if draft.State != "draft" || secret == nil {
		t.Errorf("the import is %s with a secret %v", draft.State, secret != nil)
	}
	if got := a.call(t, ada, http.MethodPut, workflowPath(acme, draft.Id, "/publication"), nil); !got.failed(t, http.StatusConflict, "integrations_off") {
		t.Errorf("publish: status %d, body %q", got.status, got.body)
	}
	// The templates the server brings call nobody: all of them are offered.
	listed := into[openapi.WorkflowTemplateList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/workflow-templates"), nil), http.StatusOK)
	if len(listed.Items) != 6 {
		t.Errorf("%d templates are offered", len(listed.Items))
	}
}

// "Duplicate" is an export and an import in one step: the copy is a draft with the name it is given, without the
// activations of the original and with a secret of its own; the audit log says what it copies.
func TestACopyHasNoActivationsAndASecretOfItsOwn(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	original, secret := a.withSecret(t, ada, acme, "Caller", object{"mentionChannel": true, "steps": []object{requestStep("https://hooks.example.com/hook", nil)}})
	a.activate(t, ada, acme, original.Id, general.Id)
	copied, copiedSecret, gaps := created(t, a.fromSource(t, ada, acme, object{"kind": "copy", "workflowId": original.Id}, object{"name": "Caller (copy)", "botId": original.Bot.Id}))
	if copied.Name != "Caller (copy)" || copied.ChannelCount != 0 || copied.State != "draft" || copied.Bot.Id != original.Bot.Id || len(gaps) != 0 {
		t.Errorf("the copy is %+v with gaps %v", copied, gapFields(gaps))
	}
	if copiedSecret == nil || *copiedSecret == secret {
		t.Error("the copy has no secret of its own")
	}
	// It may address everybody as the original, as read when it is copied, for whoever may let it; a request that says
	// otherwise is taken at its word.
	if !copied.MentionChannel {
		t.Error("the copy of a workflow that may address everybody may not")
	}
	quiet, _, _ := created(t, a.fromSource(t, ada, acme, object{"kind": "copy", "workflowId": original.Id}, object{"botId": original.Bot.Id, "mentionChannel": false}))
	if quiet.MentionChannel {
		t.Error("a copy asked to leave addressing everybody out may")
	}
	if got, want := withoutIDs(t, copied.Steps), withoutIDs(t, original.Steps); got != want {
		t.Errorf("the copy's steps are %s, want %s", got, want)
	}
	if channels := a.workflowChannels(t, ada, acme, copied.Id); len(channels.Items) != 0 {
		t.Errorf("the copy is switched on in %d channels", len(channels.Items))
	}
	entries := a.auditLog(t, ada, acme, "?limit=1").Items
	if entries[0].Action != "workflow.created" || entries[0].Data["source"] != "copy" || entries[0].Data["workflow"] != original.Id.String() {
		t.Errorf("the newest entry is %s with %v", entries[0].Action, entries[0].Data)
	}
	related := false
	for _, object := range entries[0].Related {
		related = related || (object.Type == "workflow" && object.Id == original.Id && object.Name != nil && *object.Name == "Caller")
	}
	if !related {
		t.Errorf("the entry does not name the original: %+v", entries[0].Related)
	}
}

// fillGaps sets each gap of a draft to a channel, a member or an address, and saves it.
func (a *app) fillGaps(t *testing.T, who *person, space openapi.Space, workflow openapi.Workflow, gaps []openapi.WorkflowGap, channel, member uuid.UUID) openapi.Workflow {
	t.Helper()
	raw, err := json.Marshal(workflow.Steps)
	if err != nil {
		t.Fatal(err)
	}
	var steps []any
	if err := json.Unmarshal(raw, &steps); err != nil {
		t.Fatal(err)
	}
	part := regexp.MustCompile(`^([a-zA-Z]+)(?:\[(\d+)\])?$`)
	for _, gap := range gaps {
		var holder any = map[string]any{"steps": steps}
		path := strings.Split(gap.Field, ".")
		for _, segment := range path[:len(path)-1] {
			match := part.FindStringSubmatch(segment)
			holder = holder.(map[string]any)[match[1]]
			if match[2] != "" {
				at, _ := strconv.Atoi(match[2])
				holder = holder.([]any)[at]
			}
		}
		into := holder.(map[string]any)
		switch last := path[len(path)-1]; last {
		case "memberIds":
			into[last] = []any{member.String()}
		case "memberId":
			into[last] = member.String()
		case "conversationId":
			into[last] = channel.String()
		case "url":
			into[last] = "https://hooks.example.com/template"
		default:
			t.Fatalf("a gap at %s", gap.Field)
		}
	}
	return a.save(t, who, space, workflow, object{"steps": steps})
}

// Every template the server brings makes a draft that publishes once its gaps are filled, in each language, in the
// order and the language the list shows them; the welcome of new members works as it comes.
func TestEveryTemplateMakesADraftThatPublishes(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia, bob := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	news := a.channel(t, ada, acme, "news", nil)
	keys := []string{"welcome-new-members", "weekly-check-in", "answer-a-keyword", "report-from-a-system", "collect-with-a-reaction", "request-with-approval"}

	for _, language := range []string{"en", "de"} {
		account := into[openapi.Account](t, a.call(t, ada, http.MethodGet, "/api/v1/account", nil), http.StatusOK)
		if got := a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"locale": language}, ifMatch(account.Etag)); got.status != http.StatusOK {
			t.Fatalf("choose a language: status %d", got.status)
		}
		listed := into[openapi.WorkflowTemplateList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/workflow-templates"), nil), http.StatusOK)
		var listedKeys []string
		for _, template := range listed.Items {
			listedKeys = append(listedKeys, template.Key)
		}
		if !slices.Equal(listedKeys, keys) {
			t.Fatalf("in %s the templates are %v, want %v", language, listedKeys, keys)
		}
		if first := listed.Items[0]; (language == "de") != (first.Name == "Neue Mitglieder begrüßen") || first.Emoji == "" || first.Description == "" {
			t.Errorf("in %s the first template is %+v", language, first)
		}
		for _, template := range listed.Items {
			draft, _, gaps := created(t, a.fromSource(t, ada, acme, object{"kind": "template", "key": template.Key},
				object{"timeZone": "Europe/Berlin", "bot": object{"name": template.Name}}))
			kind, _ := draft.Trigger.Discriminator()
			listedKind, _ := template.Trigger.Discriminator()
			if draft.Name != template.Name || draft.TimeZone != "Europe/Berlin" || kind != listedKind {
				t.Errorf("the draft of %s is %q in %q, started by %s", template.Key, draft.Name, draft.TimeZone, kind)
			}
			for _, gap := range gaps {
				if gap.Name != nil {
					t.Errorf("a gap of %s names %q", template.Key, *gap.Name)
				}
			}
			if len(gaps) > 0 {
				draft = a.fillGaps(t, ada, acme, draft, gaps, news.Id, member.Id)
			}
			if got := a.call(t, ada, http.MethodPut, workflowPath(acme, draft.Id, "/publication"), nil); got.status != http.StatusOK {
				t.Errorf("%s in %s does not publish with its gaps %v filled: status %d, body %q", template.Key, language, gapFields(gaps), got.status, got.body)
			}
			entries := a.auditLog(t, ada, acme, "?action=workflow.created&limit=1").Items
			if entries[0].Action != "workflow.created" || entries[0].Data["source"] != "template" || entries[0].Data["template"] != template.Key {
				t.Errorf("the entry of %s says %v", template.Key, entries[0].Data)
			}
		}
		// The workflows of the language before count toward the limit of the Space; they go.
		for _, workflow := range into[openapi.WorkflowList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/workflows"), nil), http.StatusOK).Items {
			if got := a.call(t, ada, http.MethodDelete, workflowPath(acme, workflow.Id), nil); got.status != http.StatusNoContent {
				t.Fatalf("remove: status %d", got.status)
			}
		}
	}

	// The welcome, switched on in the main channel and published, greets whoever joins the Space.
	welcome, _, gaps := created(t, a.fromSource(t, ada, acme, object{"kind": "template", "key": "welcome-new-members"}, nil))
	if len(gaps) != 0 {
		t.Errorf("the welcome has gaps %v", gapFields(gaps))
	}
	a.activate(t, ada, acme, welcome.Id, general.Id)
	a.publish(t, ada, acme, welcome.Id)
	joined := a.join(t, ada, acme, bob, "member")
	a.workflowsDone(t)
	greeted := a.byBot(t, ada, acme, general.Id, welcome.Bot.Id)
	if len(greeted) != 1 || !strings.Contains(greeted[0].Body, "<@"+joined.Id.String()+">") {
		t.Errorf("the main channel holds %+v from the welcome", greeted)
	}
}

// Exporting and copying are for those who may manage bots, and only of a workflow of the Space itself; so are the
// templates.
func TestFilesAndCopiesStayInTheirSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	globex := a.space(t, ada, "globex")
	secret := a.workflow(t, ada, acme, "Secret", nil)

	if got := a.call(t, ada, http.MethodGet, workflowPath(globex, secret.Id, "/export"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("export through another Space: status %d, body %q", got.status, got.body)
	}
	got := a.fromSource(t, ada, globex, object{"kind": "copy", "workflowId": secret.Id}, nil)
	if !got.failed(t, http.StatusBadRequest, "invalid_request") || !refusesAt(t, got, "source.workflowId", "invalid") {
		t.Errorf("a copy of a workflow of another Space: status %d, body %q", got.status, got.body)
	}
	// A member who may not manage bots reads no file, copies nothing and sees no template.
	for what, request := range map[string]answer{
		"export":    a.call(t, mia, http.MethodGet, workflowPath(acme, secret.Id, "/export"), nil),
		"copy":      a.fromSource(t, mia, acme, object{"kind": "copy", "workflowId": secret.Id}, nil),
		"templates": a.call(t, mia, http.MethodGet, spacePath(acme, "/workflow-templates"), nil),
	} {
		if !request.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s by a member: status %d, body %q", what, request.status, request.body)
		}
	}
	if n := a.count(t, "select count(*) from workflows where space_id = $1", globex.Id); n != 0 {
		t.Errorf("globex has %d workflows", n)
	}
}

// refusesAt reports whether an answer refuses the request at a field, with a code; an empty code takes any.
func refusesAt(t *testing.T, got answer, field, code string) bool {
	t.Helper()
	if got.status != http.StatusBadRequest {
		return false
	}
	for _, refused := range got.fields(t) {
		name, given, _ := strings.Cut(refused, ": ")
		if name == field && (code == "" || given == code) {
			return true
		}
	}
	return false
}
