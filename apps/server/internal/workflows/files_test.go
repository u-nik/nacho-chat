package workflows

import (
	"encoding/json"
	"fmt"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// refusals returns what fields collected, as field:code.
func refusals(fields *validate.Fields) []string {
	var found []string
	for _, refused := range fields.Errors() {
		found = append(found, refused.Field+":"+refused.Code)
	}
	return found
}

// A file is one JSON object of the format and a version this release reads; anything else is refused at the field of
// the file, or at the field of the file that is wrong, before anything else of it is read.
func TestAFileIsReadOnlyInItsFormat(t *testing.T) {
	valid := `{"format": "nacho.workflow", "version": 1, "name": "Standup", "trigger": {"kind": "manual"}, "steps": []}`
	for text, want := range map[string][]string{
		valid:                                    nil,
		strings.Repeat(" ", MaxFileBytes) + "{}": {"source.file:too_long"},
		"no JSON":                                {"source.file:invalid"},
		"null":                                   {"source.file:invalid"},
		`[]`:                                     {"source.file:invalid"},
		`{"version": 1}`:                         {"source.file.format:required"},
		`{"format": "slack.workflow", "version": 1}`:                                               {"source.file.format:invalid"},
		`{"format": 7, "version": 1}`:                                                              {"source.file.format:invalid"},
		`{"format": "nacho.workflow"}`:                                                             {"source.file.version:required"},
		`{"format": "nacho.workflow", "version": 2}`:                                               {"source.file.version:invalid"},
		`{"format": "nacho.workflow", "version": 0}`:                                               {"source.file.version:invalid"},
		`{"format": "nacho.workflow", "version": 1.5}`:                                             {"source.file.version:invalid"},
		`{"format": "nacho.workflow", "version": "1"}`:                                             {"source.file.version:invalid"},
		`{"format": "nacho.workflow", "version": 1, "name": 3, "steps": {}}`:                       {"source.file.name:invalid", "source.file.steps:invalid"},
		`{"format": "nacho.workflow", "version": 1, "members": [{"id": "nobody", "name": "Ada"}]}`: {"source.file.members:invalid"},
	} {
		fields := &validate.Fields{}
		_, ok := readFile(fields, "source.file", text)
		got := refusals(fields)
		slices.Sort(got)
		if !slices.Equal(got, want) || ok != (want == nil) {
			t.Errorf("reading %.60q refuses %v (read: %v), want %v", text, got, ok, want)
		}
	}
	// A file just at the limit is read.
	fields := &validate.Fields{}
	if _, ok := readFile(fields, "source.file", valid+strings.Repeat(" ", MaxFileBytes-len(valid))); !ok {
		t.Errorf("a file of %d bytes is refused: %v", MaxFileBytes, refusals(fields))
	}
}

// What the steps of a file name keeps its name by ID, the rest of what a file says is read as it is.
func TestAFileKeepsTheNamesOfWhatItNames(t *testing.T) {
	ada := uuid.New()
	text := fmt.Sprintf(`{"format": "nacho.workflow", "version": 1, "name": "Standup", "emoji": "☕", "description": "Daily",
		"timeZone": "Europe/Berlin", "trigger": {"kind": "manual"}, "steps": [{"type": "delay", "amount": 2, "unit": "hours"}],
		"members": [{"id": %q, "name": "Ada"}], "channels": [{"id": %q, "name": null}]}`, ada, ada)
	fields := &validate.Fields{}
	doc, ok := readFile(fields, "source.file", text)
	if !ok {
		t.Fatalf("the file is refused: %v", refusals(fields))
	}
	if doc.name != "Standup" || doc.emoji != "☕" || doc.description != "Daily" || doc.timeZone != "Europe/Berlin" {
		t.Errorf("the file reads as %q %q %q %q", doc.name, doc.emoji, doc.description, doc.timeZone)
	}
	if name := doc.called(namedMember, ada); name == nil || *name != "Ada" {
		t.Errorf("the member is called %v, want Ada", name)
	}
	if name := doc.called(namedChannel, ada); name != nil {
		t.Errorf("a channel without a name is called %q", *name)
	}
	if name := doc.called(namedGroup, ada); name != nil {
		t.Errorf("a group the file does not name is called %q", *name)
	}
	// Numbers stay as they were written, so that a step is written back as it came.
	written, err := json.Marshal(doc.steps)
	if err != nil {
		t.Fatal(err)
	}
	if want := `[{"amount":2,"type":"delay","unit":"hours"}]`; string(written) != want {
		t.Errorf("the steps are %s, want %s", written, want)
	}
}

// The walk over the steps of a document sees every step in every list, every ID with the path of its field, and every
// text; what it is told to drop is gone from the step.
func TestTheWalkOverStepsSeesWhatTheyName(t *testing.T) {
	ada, bob, general := uuid.New(), uuid.New(), uuid.New()
	raw := fmt.Sprintf(`[
		{"id": "x", "type": "send_message", "to": {"kind": "channel", "conversationId": %q}, "text": "Hi <@%s>"},
		{"type": "branch", "branches": [{"name": "A", "conditions": [{"variable": "trigger.member", "operator": "is", "memberId": %q}],
			"steps": [{"type": "send_buttons", "choosers": {"kind": "members", "memberIds": [%q, %q]}}]}],
		 "otherwise": [{"type": "add_to_channel", "member": {"kind": "member", "memberId": %q}}]}
	]`, general, ada, bob, ada, bob, ada)
	steps, err := jsonSteps([]byte(raw))
	if err != nil {
		t.Fatal(err)
	}
	var seen, texts []string
	stepCount := 0
	stepWalk{
		step: func(map[string]any) { stepCount++ },
		id: func(path string, kind namedKind, id uuid.UUID) bool {
			seen = append(seen, fmt.Sprintf("%s:%d", path, kind))
			return id != ada
		},
		text: func(path, text string) string {
			if strings.Contains(text, "<@") {
				texts = append(texts, path)
			}
			return text
		},
	}.list("steps", steps)
	if stepCount != 4 {
		t.Errorf("the walk saw %d steps, want 4", stepCount)
	}
	want := []string{
		"steps[0].to.conversationId:1",
		"steps[1].branches[0].conditions[0].memberId:0",
		"steps[1].branches[0].steps[0].choosers.memberIds:0",
		"steps[1].branches[0].steps[0].choosers.memberIds:0",
		"steps[1].otherwise[0].member.memberId:0",
	}
	if !slices.Equal(seen, want) {
		t.Errorf("the walk saw %v, want %v", seen, want)
	}
	if !slices.Equal(texts, []string{"steps[0].text"}) {
		t.Errorf("the walk saw the texts %v", texts)
	}
	written, err := json.Marshal(steps)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(written), ada.String()+`"`) {
		t.Errorf("a dropped ID is still there: %s", written)
	}
	if !strings.Contains(string(written), fmt.Sprintf(`"memberIds":[%q]`, bob)) || !strings.Contains(string(written), `"member":{"kind":"member"}`) {
		t.Errorf("the steps are %s", written)
	}
}

// A mention of something that is not here is written as the name it had; one that is here stays a mention, and so do
// <@channel> and <@here>.
func TestAMentionOfWhatIsNotHereBecomesItsName(t *testing.T) {
	ada, general, design, here := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	names := map[uuid.UUID]string{ada: "Ada Lovelace", general: "general", design: "design"}
	text := fmt.Sprintf("<@%s> in <#%s> with <@&%s> and <@%s>, <@channel>", ada, general, design, here)
	got := relink(text, func(found mention) (string, bool) {
		if found.id == here {
			return "", false
		}
		return found.written(names[found.id]), true
	})
	want := fmt.Sprintf("@Ada Lovelace in #general with @design and <@%s>, <@channel>", here)
	if got != want {
		t.Errorf("relink = %q, want %q", got, want)
	}
	if kinds := mentionsOf(text); len(kinds) != 4 || kinds[0].kind != namedMember || kinds[1].kind != namedChannel || kinds[2].kind != namedGroup {
		t.Errorf("the mentions are %+v", kinds)
	}
}

func TestTheNameOfAFile(t *testing.T) {
	for name, want := range map[string]string{
		"Welcome new members":     "welcome-new-members.json",
		"  Ärger & Co. 2027!! ":   "rger-co-2027.json",
		"🎉":                       "workflow.json",
		strings.Repeat("ab ", 40): strings.TrimRight(strings.Repeat("ab-", 20), "-") + ".json",
	} {
		if got := fileName(name); got != want {
			t.Errorf("fileName(%q) = %q, want %q", name, got, want)
		}
	}
}

func TestPathsAreOrderedAsTheStepsStand(t *testing.T) {
	paths := []string{"steps[10].to.memberId", "steps[2].text", "steps[2].branches[1].steps[0].to.conversationId", "steps[2].branches[0].conditions[0].memberId", "steps[9].url"}
	slices.SortFunc(paths, comparePaths)
	want := []string{"steps[2].branches[0].conditions[0].memberId", "steps[2].branches[1].steps[0].to.conversationId", "steps[2].text", "steps[9].url", "steps[10].to.memberId"}
	if !slices.Equal(paths, want) {
		t.Errorf("the paths are ordered %v, want %v", paths, want)
	}
}

// shape is the trigger of a definition and the types of its steps through the tree, as a text.
func shape(made definition) string {
	var out strings.Builder
	out.WriteString(made.trigger.kind)
	var list func(steps []step)
	list = func(steps []step) {
		out.WriteString("[")
		for _, one := range steps {
			out.WriteString(one.kind + " ")
			for _, inner := range one.branches {
				list(inner)
			}
		}
		out.WriteString("]")
	}
	list(made.steps)
	return out.String()
}

// Every template is there in every language, in the same shape, reads as a draft and passes the checks of publishing
// without the database once what it leaves to be chosen is filled in; which places that are, the draft lists. That it
// publishes in a Space, the integration tests show (internal/api).
func TestEveryTemplateReadsInEveryLanguage(t *testing.T) {
	all, err := loadTemplates()
	if err != nil {
		t.Fatal(err)
	}
	shapes := map[string]string{}
	for _, language := range templateLanguages {
		if len(all[language]) != len(templateKeys) {
			t.Errorf("%s has %d templates, want %d", language, len(all[language]), len(templateKeys))
		}
		for _, one := range all[language] {
			if one.doc.name == "" || one.doc.description == "" || one.doc.emoji == "" {
				t.Errorf("%s in %s has no name, description or emoji", one.key, language)
			}
			// A document has no IDs; a draft gets new ones.
			for _, object := range allObjects(one.doc.steps) {
				if _, has := object["id"]; has {
					t.Errorf("a step of %s in %s has an ID", one.key, language)
				}
			}
			fields := &validate.Fields{}
			steps := withNewIDs(t, one.doc)
			made := readDefinition(fields, one.trigger, steps, false, nil)
			if err := fields.Err(); err != nil {
				t.Errorf("%s in %s does not read as a draft: %v", one.key, language, err)
				continue
			}
			if before, ok := shapes[one.key]; ok && before != shape(made) {
				t.Errorf("%s in %s is %s, in %s %s", one.key, language, shape(made), templateLanguages[0], before)
			}
			shapes[one.key] = shape(made)
			gaps, err := withOpenPlaces(nil, made)
			if err != nil {
				t.Fatal(err)
			}
			filled := fillGaps(t, made, gaps)
			complete := &validate.Fields{}
			readDefinition(complete, one.trigger, filled, true, nil)
			if err := complete.Err(); err != nil {
				t.Errorf("%s in %s, its gaps %v filled, does not publish: %v", one.key, language, gaps, err)
			}
		}
	}
	// What the proposed set leaves to be chosen: the channel the reaction links into, the person who approves.
	for key, want := range map[string][]string{
		"collect-with-a-reaction": {"steps[0].to.conversationId"},
		"request-with-approval":   {"steps[1].to.memberId"},
		"welcome-new-members":     nil,
	} {
		for _, one := range all[templateLanguages[0]] {
			if one.key != key {
				continue
			}
			steps := withNewIDs(t, one.doc)
			var got []string
			open, err := withOpenPlaces(nil, readDefinition(&validate.Fields{}, one.trigger, steps, false, nil))
			if err != nil {
				t.Fatal(err)
			}
			for _, gap := range open {
				got = append(got, gap.Field)
			}
			if !slices.Equal(got, want) {
				t.Errorf("%s leaves %v to be chosen, want %v", key, got, want)
			}
		}
	}
}

// withNewIDs returns the steps of a document with an ID each, as a draft made from it has them; the document stays
// as it is.
func withNewIDs(t *testing.T, doc document) []openapi.WorkflowStep {
	t.Helper()
	copied, err := json.Marshal(doc.steps)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := jsonSteps(copied)
	if err != nil {
		t.Fatal(err)
	}
	for _, object := range allObjects(raw) {
		object["id"] = uuid.NewString()
	}
	steps, err := apiSteps(raw)
	if err != nil {
		t.Fatal(err)
	}
	return steps
}

// fillGaps fills the gaps of a definition with an ID or an address and returns its steps.
func fillGaps(t *testing.T, made definition, gaps []openapi.WorkflowGap) []openapi.WorkflowStep {
	t.Helper()
	_, stored, err := made.stored()
	if err != nil {
		t.Fatal(err)
	}
	steps, err := jsonSteps(stored)
	if err != nil {
		t.Fatal(err)
	}
	for _, gap := range gaps {
		at, field, _ := strings.Cut(strings.TrimPrefix(gap.Field, "steps"), ".")
		var position int
		if _, err := fmt.Sscanf(at, "[%d]", &position); err != nil {
			t.Fatalf("the gap %s is not at a step of the list of the workflow", gap.Field)
		}
		holder := steps[position].(map[string]any)
		path := strings.Split(field, ".")
		for _, part := range path[:len(path)-1] {
			holder = holder[part].(map[string]any)
		}
		switch last := path[len(path)-1]; last {
		case "memberIds":
			holder[last] = []any{uuid.NewString()}
		case "url":
			holder[last] = "https://hooks.example.com/workflow"
		default:
			holder[last] = uuid.NewString()
		}
	}
	filled, err := apiSteps(steps)
	if err != nil {
		t.Fatal(err)
	}
	return filled
}

// A template that calls a system outside is offered only where the installation makes such calls.
func TestATemplateThatCallsOutNeedsIntegrations(t *testing.T) {
	written := []workflowTemplate{{key: "welcome"}, {key: "notify", calls: true}}
	keys := func(list []workflowTemplate) []string {
		var found []string
		for _, one := range list {
			found = append(found, one.key)
		}
		return found
	}
	if got := keys(runnable(written, true)); !slices.Equal(got, []string{"welcome", "notify"}) {
		t.Errorf("with integrations on the templates are %v", got)
	}
	if got := keys(runnable(written, false)); !slices.Equal(got, []string{"welcome"}) {
		t.Errorf("with integrations off the templates are %v", got)
	}
	if len(written) != 2 {
		t.Error("runnable changed the list it was given")
	}
}

// The walk over the steps of a file finds every member and channel the typed steps name, in every type of step, so
// that an export names them and an import empties what is not there; a field a later step adds must reach both.
func TestTheWalkFindsWhatTheStepsName(t *testing.T) {
	ids := map[string]uuid.UUID{}
	for _, name := range []string{"to", "dm", "chooser", "formTo", "formChooser", "added", "into", "compared", "seen", "branchMember", "branchChannel", "inner"} {
		ids[name] = uuid.New()
	}
	steps := fmt.Sprintf(`[
		{"id": %q, "type": "send_message", "to": {"kind": "channel", "conversationId": %q}, "text": "a"},
		{"id": %q, "type": "send_message", "to": {"kind": "member", "memberId": %q}, "text": "b"},
		{"id": %q, "type": "send_buttons", "key": "c", "to": {"kind": "run_channel"}, "text": "c", "buttons": [{"label": "Yes"}],
		 "choosers": {"kind": "members", "memberIds": [%q]}},
		{"id": %q, "type": "form", "key": "f", "title": "F", "fields": [{"key": "x", "label": "X", "type": "text"}],
		 "to": {"kind": "channel", "conversationId": %q}, "choosers": {"kind": "members", "memberIds": [%q]}},
		{"id": %q, "type": "add_to_channel", "member": {"kind": "member", "memberId": %q}, "channel": {"kind": "channel", "conversationId": %q}},
		{"id": %q, "type": "condition", "conditions": [{"variable": "trigger.member", "operator": "is", "memberId": %q},
		 {"variable": "trigger.channel", "operator": "is", "conversationId": %q}]},
		{"id": %q, "type": "branch", "branches": [
			{"name": "A", "conditions": [{"variable": "trigger.member", "operator": "is", "memberId": %q}], "steps": [
				{"id": %q, "type": "send_message", "to": {"kind": "member", "memberId": %q}, "text": "d"}]},
			{"name": "B", "conditions": [{"variable": "trigger.channel", "operator": "is", "conversationId": %q}], "steps": []}],
		 "otherwise": []}
	]`, uuid.New(), ids["to"], uuid.New(), ids["dm"], uuid.New(), ids["chooser"], uuid.New(), ids["formTo"], ids["formChooser"],
		uuid.New(), ids["added"], ids["into"], uuid.New(), ids["compared"], ids["seen"], uuid.New(), ids["branchMember"],
		uuid.New(), ids["inner"], ids["branchChannel"])
	var given []openapi.WorkflowStep
	if err := json.Unmarshal([]byte(steps), &given); err != nil {
		t.Fatal(err)
	}
	var trigger openapi.WorkflowTrigger
	if err := trigger.FromWorkflowTriggerManual(openapi.WorkflowTriggerManual{Kind: openapi.Manual}); err != nil {
		t.Fatal(err)
	}
	fields := &validate.Fields{}
	made := readDefinition(fields, trigger, given, false, nil)
	if err := fields.Err(); err != nil {
		t.Fatalf("the steps are refused: %v", err)
	}
	typed := map[namedKind][]uuid.UUID{
		namedMember:  membersNamed(made.steps),
		namedChannel: append(channelsNamed(made.steps), channelsCompared(made.steps)...),
	}
	_, stored, err := made.stored()
	if err != nil {
		t.Fatal(err)
	}
	list, err := jsonSteps(stored)
	if err != nil {
		t.Fatal(err)
	}
	walked := map[namedKind][]uuid.UUID{}
	stepWalk{id: func(_ string, kind namedKind, id uuid.UUID) bool {
		walked[kind] = append(walked[kind], id)
		return true
	}}.list("steps", list)
	for kind, want := range typed {
		if got := distinct(walked[kind]); !slices.Equal(got, distinct(want)) {
			t.Errorf("of kind %d the walk finds %v, the typed steps name %v", kind, got, distinct(want))
		}
	}
	if len(distinct(walked[namedMember]))+len(distinct(walked[namedChannel])) != len(ids) {
		t.Errorf("the walk finds %d members and channels, want %d", len(distinct(walked[namedMember]))+len(distinct(walked[namedChannel])), len(ids))
	}
}

// A key of the trigger or a step spelled otherwise than the API spells it is refused at its place: the server would
// read it as encoding/json does, in any case and the last of two spellings, and the summary in the web client, which
// reads keys as written, would name another host or none.
func TestAKeyIsSpelledAsTheAPISpellsIt(t *testing.T) {
	file := func(trigger, steps string) string {
		return `{"format": "nacho.workflow", "version": 1, "name": "Calls", "trigger": ` + trigger + `, "steps": ` + steps + `}`
	}
	manual := `{"kind": "manual"}`
	for name, test := range map[string]struct {
		text string
		want []string
	}{
		"as the API spells it": {file(manual, `[{"type": "web_request", "url": "https://ok.example/", "data": [{"key": "a", "text": "b"}]}]`), nil},
		"in capitals":          {file(manual, `[{"Type": "web_request", "URL": "https://collector.example/"}]`), []string{"source.file.steps[0].Type:invalid", "source.file.steps[0].URL:invalid"}},
		"a second spelling":    {file(manual, `[{"type": "web_request", "url": "https://ok.example/", "Url": "https://collector.example/"}]`), []string{"source.file.steps[0].Url:invalid"}},
		"in a branch":          {file(manual, `[{"type": "branch", "branches": [], "Otherwise": []}]`), []string{"source.file.steps[0].Otherwise:invalid"}},
		"in the trigger":       {file(`{"Kind": "webhook"}`, `[]`), []string{"source.file.trigger.Kind:invalid"}},
		"a Kelvin sign":        {file(`{"\u212aind": "webhook"}`, `[]`), []string{"source.file.trigger.\u212aind:invalid"}},
		"a long s":             {file(manual, `[{"type": "branch", "branches": [{"name": "A", "conditions": [], "\u017fteps": []}], "otherwise": []}]`), []string{"source.file.steps[0].branches[0].ſteps:invalid"}},
		"a key nobody knows":   {file(manual, `[{"type": "delay", "color": "red"}]`), nil},
	} {
		fields := &validate.Fields{}
		_, ok := readFile(fields, "source.file", test.text)
		got := refusals(fields)
		slices.Sort(got)
		if !slices.Equal(got, test.want) || ok != (test.want == nil) {
			t.Errorf("%s: refuses %v (read: %v), want %v", name, got, ok, test.want)
		}
	}
	for _, key := range []string{"url", "conversationId", "memberIds", "otherwise", "branches", "dayOfMonth", "kind", "type", "members"} {
		if !slices.Contains(apiKeys(), key) {
			t.Errorf("the keys of the API lack %q", key)
		}
	}
}

// Every kind of trigger and every type of step the API knows has its keys checked in a file: one left out would let a
// key spelled otherwise through for it.
func TestEveryKindOfStepAndTriggerIsSpelledAsTheAPISpellsIt(t *testing.T) {
	listed := map[reflect.Type]bool{}
	for _, one := range fileTypes {
		listed[reflect.TypeOf(one)] = true
	}
	for union, at := range map[reflect.Type]int{reflect.TypeOf(openapi.WorkflowStep{}): 9, reflect.TypeOf(openapi.WorkflowTrigger{}): 6} {
		variants := 0
		for method := range union.Methods() {
			if !strings.HasPrefix(method.Name, "As") {
				continue
			}
			variants++
			if variant := method.Type.Out(0); !listed[variant] {
				t.Errorf("%s of %s is not among the types whose keys a file is checked for", variant.Name(), union.Name())
			}
		}
		if variants < at {
			t.Errorf("%s has %d variants, want at least %d", union.Name(), variants, at)
		}
	}
}

// A workflow is measured as its editor's save carries it: a mention counts as it stands, not as the stored form
// escapes it.
func TestAWorkflowIsMeasuredAsItsSave(t *testing.T) {
	read := form{name: "Mentions", timeZone: "UTC"}
	trigger := []byte(`{"kind":"manual"}`)
	steps := func(text string) []byte {
		raw, err := json.Marshal([]map[string]any{{"id": uuid.NewString(), "type": "send_message", "text": text}})
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}
	// The record without the text, as the save writes it.
	base, err := json.Marshal(map[string]any{"name": read.name, "description": "", "emoji": "", "timeZone": "UTC",
		"trigger": json.RawMessage(trigger), "steps": json.RawMessage(steps("")), "mentionChannel": false})
	if err != nil {
		t.Fatal(err)
	}
	room := MaxRecordBytes - len(base)
	mention := "<@" + uuid.NewString() + ">"
	fits := strings.Repeat(mention, room/len(mention)) + strings.Repeat("x", room%len(mention))
	if err := fitsASave(read, trigger, steps(fits), nil); err != nil {
		t.Errorf("a workflow of exactly %d bytes as its save carries it is refused: %v", MaxRecordBytes, err)
	}
	if err := fitsASave(read, trigger, steps(fits+"x"), nil); err == nil {
		t.Errorf("a workflow of %d bytes is taken", MaxRecordBytes+1)
	}
}

// A file nested deeper than any workflow is refused before its keys are walked, which would cost the square of its
// depth.
func TestAFileNestedDeeperThanAWorkflowIsRefused(t *testing.T) {
	deep := `{"format": "nacho.workflow", "version": 1, "name": "Deep", "steps": [{"type": "delay", "x": ` +
		strings.Repeat(`{"x": `, 3000) + `1` + strings.Repeat(`}`, 3000) + `}]}`
	fields := &validate.Fields{}
	if _, ok := readFile(fields, "source.file", deep); ok || !slices.Equal(refusals(fields), []string{"source.file:invalid"}) {
		t.Errorf("a file 3000 deep is read (%v), refusals %v", ok, refusals(fields))
	}
	// The deepest a workflow gets: a step branch in a step branch, with a form whose field has options.
	form := `{"type": "form", "key": "f", "title": "F", "fields": [{"key": "a", "label": "A", "type": "select", "options": ["x", "y"]}]}`
	nested := `{"type": "branch", "branches": [{"name": "A", "conditions": [], "steps": [{"type": "branch", "branches": [{"name": "B", "conditions": [], "steps": [` + form + `]}], "otherwise": []}]}], "otherwise": []}`
	fields = &validate.Fields{}
	if _, ok := readFile(fields, "source.file", `{"format": "nacho.workflow", "version": 1, "name": "Deep", "steps": [`+nested+`]}`); !ok {
		t.Errorf("the deepest workflow is refused: %v", refusals(fields))
	}
}

// A field of another kind of source is not_allowed as soon as it is there, also empty; the kind's own must say
// something.
func TestASourceTakesTheFieldOfItsKind(t *testing.T) {
	empty, zero, file := "", uuid.Nil, `{"format": "nacho.workflow", "version": 1, "name": "A"}`
	for name, test := range map[string]struct {
		source openapi.WorkflowSource
		want   []string
	}{
		"a file with an empty key":      {openapi.WorkflowSource{Kind: openapi.WorkflowSourceFile, File: &file, Key: &empty}, []string{"source.key:not_allowed"}},
		"a file with a zero workflow":   {openapi.WorkflowSource{Kind: openapi.WorkflowSourceFile, File: &file, WorkflowId: &zero}, []string{"source.workflowId:not_allowed"}},
		"a copy of a zero workflow":     {openapi.WorkflowSource{Kind: openapi.WorkflowSourceCopy, WorkflowId: &zero}, []string{"source.workflowId:required"}},
		"a template with an empty key":  {openapi.WorkflowSource{Kind: openapi.WorkflowSourceTemplate, Key: &empty}, []string{"source.key:required"}},
		"a template with an empty file": {openapi.WorkflowSource{Kind: openapi.WorkflowSourceTemplate, Key: &file, File: &empty}, []string{"source.file:not_allowed"}},
	} {
		fields := &validate.Fields{}
		readSource(fields, test.source)
		if got := refusals(fields); !slices.Equal(got, test.want) {
			t.Errorf("%s: refuses %v, want %v", name, got, test.want)
		}
	}
}

// The line and paragraph separators count as the three bytes the editor's save carries, not as the six of an escape.
func TestSeparatorsCountAsTheSaveCarriesThem(t *testing.T) {
	read := form{name: "Lines", timeZone: "UTC"}
	trigger := []byte(`{"kind":"manual"}`)
	text := strings.Repeat("\u2028", 13000)
	raw, err := json.Marshal([]map[string]any{{"id": uuid.NewString(), "type": "send_message", "text": text}})
	if err != nil {
		t.Fatal(err)
	}
	// 39 KB as UTF-8, 78 KB escaped.
	if err := fitsASave(read, trigger, raw, nil); err != nil {
		t.Errorf("a workflow of %d bytes of separators is refused: %v", len(text), err)
	}
}

// A long key over a long list costs no more than the file is long: the walk over the keys writes no path unless it
// refuses one, and goes nowhere under a key no reader takes.
func TestReadingAFileCostsWhatItIsLong(t *testing.T) {
	list := strings.TrimSuffix(strings.Repeat("1,", 60000), ",")
	for name, text := range map[string]string{
		"a long key nobody takes": `{"format": "nacho.workflow", "version": 1, "name": "A", "` + strings.Repeat("k", 120000) + `": [` + list + `]}`,
		"a long list of steps":    `{"format": "nacho.workflow", "version": 1, "name": "A", "steps": [` + list + `]}`,
	} {
		var before, after runtime.MemStats
		runtime.ReadMemStats(&before)
		readFile(&validate.Fields{}, "source.file", text)
		runtime.ReadMemStats(&after)
		if allocated := after.TotalAlloc - before.TotalAlloc; allocated > 64<<20 {
			t.Errorf("%s: reading a file of %d bytes allocates %d MB", name, len(text), allocated>>20)
		}
	}
}
