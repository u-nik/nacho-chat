package workflows

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
)

// jsonOf writes a value as JSON.
func jsonOf(t *testing.T, value any) string {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

// within reports whether everything the first value says is in the second, which may say more.
func within(less, more any) bool {
	switch given := less.(type) {
	case map[string]any:
		other, ok := more.(map[string]any)
		if !ok {
			return false
		}
		for key, value := range given {
			if held, ok := other[key]; !ok || !within(value, held) {
				return false
			}
		}
		return true
	case []any:
		other, ok := more.([]any)
		return ok && slices.EqualFunc(given, other, within)
	}
	return less == more
}

// keeps checks that a definition read from the database says everything the row says.
func keeps(t *testing.T, made definition, trigger, steps string) {
	t.Helper()
	storedTrigger, storedSteps, err := made.stored()
	if err != nil {
		t.Fatal(err)
	}
	for _, pair := range [][2]string{{trigger, string(storedTrigger)}, {steps, string(storedSteps)}} {
		var row, read any
		if json.Unmarshal([]byte(pair[0]), &row) != nil || json.Unmarshal([]byte(pair[1]), &read) != nil || !within(row, read) {
			t.Errorf("of %.500s only this is read: %.500s", pair[0], pair[1])
		}
	}
}

// What every release stored is read by this one, whatever its limits are by now: the examples under testdata/stored,
// each written by the release that introduced its kind. An example is never changed (AGENTS.md).
func TestTheExamplesOfEveryReleaseAreRead(t *testing.T) {
	files, err := filepath.Glob("testdata/stored/*/*.json")
	if err != nil {
		t.Fatal(err)
	}
	triggers, kinds := map[string]bool{}, map[string]bool{}
	for _, file := range files {
		raw, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		var example struct {
			Trigger, Steps json.RawMessage
		}
		if err := json.Unmarshal(raw, &example); err != nil {
			t.Fatalf("%s: %v", file, err)
		}
		made, err := readStored(example.Trigger, example.Steps)
		if err != nil {
			t.Errorf("%s: %v", file, err)
			continue
		}
		if overRunLimits(made.steps) {
			t.Errorf("%s goes beyond what one run may take", file)
		}
		keeps(t, made, string(example.Trigger), string(example.Steps))
		triggers[made.trigger.kind] = true
		for _, one := range all(made.steps) {
			kinds[one.kind] = true
		}
	}
	for kind := range triggerVariables {
		if !triggers[kind] {
			t.Errorf("no example has a trigger of the kind %s", kind)
		}
	}
	known := []string{
		stepSendMessage, stepSendButtons, stepForm, stepDelay, stepCondition, stepAddReaction, stepAddToChannel, stepWebRequest, stepBranch,
	}
	for _, kind := range known {
		if !kinds[kind] {
			t.Errorf("no example has a step of the type %s", kind)
		}
	}
	variants := 0
	for method := range reflect.TypeOf(openapi.WorkflowStep{}).Methods() {
		if strings.HasPrefix(method.Name, "As") {
			variants++
		}
	}
	if variants != len(known) {
		t.Errorf("the API knows %d types of step, this test %d: the new one needs an example", variants, len(known))
	}
}

// A limit is for whoever saves or publishes a workflow. One that was stored before a release lowered it, so that it is
// just above the limit of today, is read all the same, loses nothing and may run, while publishing it says what has to
// change.
func TestAStoredWorkflowAboveALimitIsRead(t *testing.T) {
	long := func(length int) string { return strings.Repeat("a", length+1) }
	texts := func(length int, of func(i int) any) []any {
		list := make([]any, length+1)
		for i := range list {
			list[i] = of(i)
		}
		return list
	}
	type object = map[string]any
	n := 0
	with := func(kind string, fields object) object {
		n++
		fields["id"], fields["type"] = uuid.UUID{14: byte(n >> 8), 15: byte(n)}, kind
		return fields
	}
	here := object{"kind": "run_channel"}
	say := func(text string) object { return with(stepSendMessage, object{"to": here, "text": text}) }
	ask := func(fields object) object {
		made := object{"key": "ask", "to": here, "text": "Yes?", "buttons": []any{object{"label": "Yes"}}}
		for key, value := range fields {
			made[key] = value
		}
		return with(stepSendButtons, made)
	}
	formOf := func(fields object) object {
		made := object{"key": "trip", "title": "Trip", "fields": []any{object{"key": "where", "label": "Where", "type": "text"}}}
		for key, value := range fields {
			made[key] = value
		}
		return with(stepForm, made)
	}
	field := func(fields object) object {
		made := object{"key": "where", "label": "Where", "type": "text"}
		for key, value := range fields {
			made[key] = value
		}
		return formOf(object{"fields": []any{made}})
	}
	call := func(fields object) object {
		made := object{"key": "call", "url": "https://example.com"}
		for key, value := range fields {
			made[key] = value
		}
		return with(stepWebRequest, made)
	}
	holds := object{"variable": "workflow.name", "operator": "is_not_empty"}
	split := func(branches []any, otherwise ...any) object {
		if otherwise == nil {
			otherwise = []any{}
		}
		return with(stepBranch, object{"branches": branches, "otherwise": otherwise})
	}
	way := func(name string, steps ...any) object {
		if steps == nil {
			steps = []any{}
		}
		return object{"name": name, "conditions": []any{holds}, "steps": steps}
	}
	two := []any{way("One"), way("Two")}
	deep := split(two)
	for range MaxBranchLevels {
		deep = split(two, deep)
	}
	// Together a name longer than one may be; the limit of a field's key is not exported, and below this one.
	longKey, longField := long(max(MaxStepKeyLength, maxVariableNameLength/2)), long(max(MaxStepKeyLength, maxVariableNameLength/2))
	byHand := object{"kind": triggerManual}

	for name, test := range map[string]struct {
		trigger object
		steps   []any
		refused string
	}{
		"keywords": {
			object{"kind": triggerMessagePosted, "keywords": texts(MaxTriggerKeywords, func(i int) any { return "k" + strconv.Itoa(i) }), "includeReplies": false},
			[]any{say("Hi")}, "trigger.keywords: too_long",
		},
		"the length of a keyword": {
			object{"kind": triggerMessagePosted, "keywords": []string{long(MaxTriggerKeywordLength)}, "includeReplies": false},
			[]any{say("Hi")}, "trigger.keywords[0]: too_long",
		},
		"variables of a webhook": {
			object{"kind": triggerWebhook, "variables": texts(MaxTriggerVariables, func(i int) any {
				return object{"key": "k" + strconv.Itoa(i), "type": "text", "required": false}
			})},
			[]any{say("{{trigger.data.k" + strconv.Itoa(MaxTriggerVariables) + "}}")}, "trigger.variables: too_long",
		},
		"the length of the key of a variable": {
			object{"kind": triggerWebhook, "variables": []any{object{"key": long(MaxTriggerVariableKeyLength), "type": "text", "required": true}}},
			[]any{say("{{trigger.data." + long(MaxTriggerVariableKeyLength) + "}}")}, "trigger.variables[0].key: too_long",
		},
		"an emoji of another set": {
			object{"kind": triggerReactionAdded, "emoji": "old-emoji"}, []any{with(stepAddReaction, object{"emoji": "old-emoji"})}, "trigger.emoji: invalid",
		},
		"steps": {byHand, texts(MaxStepsPerWorkflow, func(int) any { return say("Hi") }), "steps: too_long"},
		"steps in branches": {
			byHand, []any{split([]any{way("One", texts(MaxStepsPerWorkflow, func(int) any { return say("Hi") })...), way("Two")})}, "steps: too_long",
		},
		"web request steps": {
			byHand, texts(MaxWebRequestStepsPerWorkflow, func(i int) any { return call(object{"key": "call" + strconv.Itoa(i)}) }), "steps: too_long",
		},
		"levels of branches":          {byHand, []any{deep}, "steps[0]" + strings.Repeat(".otherwise[0]", MaxBranchLevels) + ".type: invalid"},
		"the length of a text":        {byHand, []any{say(long(chat.MaxMessageLength))}, "steps[0].text: too_long"},
		"the length of a key":         {byHand, []any{ask(object{"key": long(MaxStepKeyLength)}), say("{{steps." + long(MaxStepKeyLength) + ".button}}")}, "steps[0].key: too_long"},
		"the spelling of a key":       {byHand, []any{ask(object{"key": "Ask-1"}), say("{{steps.Ask-1.member}}")}, "steps[0].key: invalid"},
		"buttons":                     {byHand, []any{ask(object{"buttons": texts(chat.MaxButtonsPerMessage, func(i int) any { return object{"label": "b" + strconv.Itoa(i)} })})}, "steps[0].buttons: too_long"},
		"the length of a button":      {byHand, []any{ask(object{"buttons": []any{object{"label": long(chat.MaxButtonLabelLength)}}})}, "steps[0].buttons[0].label: too_long"},
		"the hours of buttons":        {byHand, []any{ask(object{"expiresInHours": chat.ButtonsMaxHours + 1})}, "steps[0].expiresInHours: invalid"},
		"who may choose":              {byHand, []any{ask(object{"choosers": object{"kind": "members", "memberIds": texts(chat.MaxChoosersPerMessage, func(i int) any { return uuid.UUID{0: 1, 15: byte(i)} })}})}, "steps[0].choosers.memberIds: too_long"},
		"the title of a form":         {byHand, []any{formOf(object{"title": long(chat.MaxFormTitleLength)})}, "steps[0].title: too_long"},
		"the introduction of a form":  {byHand, []any{formOf(object{"intro": long(chat.MaxFormIntroLength)})}, "steps[0].intro: too_long"},
		"the button of a form":        {byHand, []any{formOf(object{"buttonLabel": long(chat.MaxButtonLabelLength)})}, "steps[0].buttonLabel: too_long"},
		"fields of a form":            {byHand, []any{formOf(object{"fields": texts(chat.MaxFormFields, func(i int) any { return object{"key": "k" + strconv.Itoa(i), "label": "L", "type": "text"} })})}, "steps[0].fields: too_long"},
		"the key of a field":          {byHand, []any{field(object{"key": longField}), say("{{steps.trip." + longField + "}}")}, "steps[0].fields[0].key: too_long"},
		"the label of a field":        {byHand, []any{field(object{"label": long(chat.MaxFormLabelLength)})}, "steps[0].fields[0].label: too_long"},
		"the hint of a field":         {byHand, []any{field(object{"hint": long(chat.MaxFormHintLength)})}, "steps[0].fields[0].hint: too_long"},
		"options of a field":          {byHand, []any{field(object{"type": "select", "options": texts(chat.MaxFormOptions, func(i int) any { return "o" + strconv.Itoa(i) })})}, "steps[0].fields[0].options: too_long"},
		"too few options":             {byHand, []any{field(object{"type": "select", "options": texts(chat.MinFormOptions-2, func(i int) any { return "o" + strconv.Itoa(i) })})}, "steps[0].fields[0].options: too_short"},
		"the length of an option":     {byHand, []any{field(object{"type": "select", "options": []string{"o", long(chat.MaxFormOptionLength)}})}, "steps[0].fields[0].options[1]: too_long"},
		"the name of a variable":      {byHand, []any{formOf(object{"key": longKey, "fields": []any{object{"key": longField, "label": "L", "type": "member"}}}), with(stepSendMessage, object{"text": "Hi", "to": object{"kind": "variable", "variable": "steps." + longKey + "." + longField}})}, "steps[1].to.variable: too_long"},
		"days of a wait":              {byHand, []any{with(stepDelay, object{"amount": MaxDelayDays + 1, "unit": "days"})}, "steps[0].amount: invalid"},
		"minutes of a wait":           {byHand, []any{with(stepDelay, object{"amount": MaxDelayDays*24*60 + 1, "unit": "minutes"})}, "steps[0].amount: invalid"},
		"comparisons":                 {byHand, []any{with(stepCondition, object{"conditions": texts(MaxConditionsPerStep, func(int) any { return holds })})}, "steps[0].conditions: too_long"},
		"the value of a comparison":   {byHand, []any{with(stepCondition, object{"conditions": []any{object{"variable": "workflow.name", "operator": "equals", "value": long(MaxComparisonValueLength)}}})}, "steps[0].conditions[0].value: too_long"},
		"branches":                    {byHand, []any{split(texts(MaxBranchesPerStep, func(i int) any { return way("w" + strconv.Itoa(i)) }))}, "steps[0].branches: too_long"},
		"too few branches":            {byHand, []any{split(texts(MinBranchesPerStep-2, func(int) any { return way("One") }))}, "steps[0].branches: too_short"},
		"the name of a branch":        {byHand, []any{split([]any{way(long(MaxBranchNameLength)), way("Two")})}, "steps[0].branches[0].name: too_long"},
		"the length of an address":    {byHand, []any{call(object{"url": "https://example.com/" + long(MaxWebRequestURLLength)})}, "steps[0].url: too_long"},
		"fields of a call":            {byHand, []any{call(object{"data": texts(MaxWebRequestDataKeys, func(i int) any { return object{"key": "k" + strconv.Itoa(i), "text": ""} })})}, "steps[0].data: too_long"},
		"the key of a field, call":    {byHand, []any{call(object{"data": []any{object{"key": long(MaxWebRequestDataKeyLength), "text": ""}}})}, "steps[0].data[0].key: too_long"},
		"the text of a field, call":   {byHand, []any{call(object{"data": []any{object{"key": "k", "text": long(MaxWebRequestTextLength)}}})}, "steps[0].data[0].text: too_long"},
		"outputs of a call":           {byHand, []any{call(object{"outputs": texts(MaxWebRequestOutputs, func(i int) any { return "o" + strconv.Itoa(i) })}), say("{{steps.call.o" + strconv.Itoa(MaxWebRequestOutputs) + "}}")}, "steps[0].outputs: too_long"},
		"the name of an output":       {byHand, []any{call(object{"outputs": []string{long(MaxWebRequestOutputNameLen)}}), say("{{steps.call." + long(MaxWebRequestOutputNameLen) + "}}")}, "steps[0].outputs[0]: too_long"},
		"the key of a web request":    {byHand, []any{call(object{"key": long(MaxStepKeyLength), "outputs": []string{"o"}}), say("{{steps." + long(MaxStepKeyLength) + ".o}}")}, "steps[0].key: too_long"},
		"a scheme no longer allowed":  {byHand, []any{call(object{"url": "gopher://example.com"})}, "steps[0].url: invalid"},
		"a place with too much in it": {byHand, []any{with(stepSendMessage, object{"text": "Hi", "to": object{"kind": "run_channel", "variable": "trigger.member"}})}, "steps[0].to.variable: not_allowed"},
	} {
		t.Run(name, func(t *testing.T) {
			trigger, steps := jsonOf(t, test.trigger), jsonOf(t, test.steps)
			raws := make([]string, len(test.steps))
			for i, one := range test.steps {
				raws[i] = jsonOf(t, one)
			}
			// Above a limit of today: whoever publishes it is told what has to change.
			if _, refused := readWith(t, true, nil, trigger, raws...); !slices.Contains(refused, test.refused) {
				t.Fatalf("publishing answers %q, want %q among them", refused, test.refused)
			}
			made, err := readStored([]byte(trigger), []byte(steps))
			if err != nil {
				t.Fatalf("a stored workflow above the limit: %v", err)
			}
			if overRunLimits(made.steps) {
				t.Error("a workflow just above the limit does not run")
			}
			if name != "a place with too much in it" {
				keeps(t, made, trigger, steps)
			}
			for _, one := range all(made.steps) {
				if _, ok := delayOf(one.wait); one.kind == stepDelay && !ok {
					t.Error("a wait above the limit does not wait")
				}
			}
		})
	}
}

// What only a later release writes, this one does not run: a kind, or a value within a kind it knows. The error names
// what it is.
func TestWhatALaterReleaseWroteIsUnknown(t *testing.T) {
	at := func(n byte, rest string) string { return `{"id":"` + id(n).String() + `",` + rest + `}` }
	weekly := func(rest string) string { return `{"kind":"schedule",` + rest + `}` }
	for name, test := range map[string]struct {
		trigger string
		steps   []string
		names   string
	}{
		"a trigger":                {`{"kind":"form_submitted"}`, nil, `a trigger of the kind "form_submitted"`},
		"no kind of trigger":       {`{}`, nil, `a trigger of the kind ""`},
		"a type of variable":       {`{"kind":"webhook","variables":[{"key":"n","type":"number","required":true}]}`, nil, `the kind "webhook"`},
		"another shape of trigger": {`{"kind":"message_posted","keywords":{"any":["a"]}}`, nil, `the kind "message_posted"`},
		"a repetition":             {weekly(`"repeat":"yearly","time":"09:00"`), nil, `the kind "schedule"`},
		"a weekday":                {weekly(`"repeat":"weekly","time":"09:00","weekdays":["workday"]`), nil, `the kind "schedule"`},
		"a day of the month":       {weekly(`"repeat":"monthly","time":"09:00","dayOfMonth":-2`), nil, `the kind "schedule"`},
		"a time":                   {weekly(`"repeat":"daily","time":"09:00:30"`), nil, `the kind "schedule"`},
		"a date":                   {weekly(`"repeat":"once","time":"09:00","date":"easter"`), nil, `the kind "schedule"`},
		"a step":                   {manual, []string{send(1, ""), at(2, `"type":"loop","steps":[]`)}, `a step of the type "loop"`},
		"no type of step":          {manual, []string{at(1, `"text":"Hi"`)}, `a step of the type ""`},
		"a step in a branch":       {manual, []string{at(1, `"type":"branch","branches":[{"name":"A","conditions":[],"steps":[`+at(2, `"type":"loop"`)+`]}],"otherwise":[]`)}, `a step of the type "loop"`},
		"a step in otherwise":      {manual, []string{at(1, `"type":"branch","branches":[],"otherwise":[`+at(2, `"type":"loop"`)+`]`)}, `a step of the type "loop"`},
		"a destination":            {manual, []string{send(1, `,"to":{"kind":"everywhere"}`)}, `the type "send_message"`},
		"who may choose":           {manual, []string{at(1, `"type":"send_buttons","choosers":{"kind":"group"}`)}, `the type "send_buttons"`},
		"a look of a button":       {manual, []string{at(1, `"type":"send_buttons","buttons":[{"label":"Yes","style":"loud"}]`)}, `the type "send_buttons"`},
		"a type of field":          {manual, []string{at(1, `"type":"form","fields":[{"key":"a","label":"A","type":"drawing"}]`)}, `the type "form"`},
		"a unit":                   {manual, []string{at(1, `"type":"delay","amount":1,"unit":"weeks"`)}, `the type "delay"`},
		"a comparison":             {manual, []string{at(1, `"type":"condition","conditions":[{"variable":"workflow.name","operator":"matches"}]`)}, `the type "condition"`},
		"a comparison of a branch": {manual, []string{at(1, `"type":"branch","branches":[{"name":"A","conditions":[{"variable":"workflow.name","operator":"matches"}],"steps":[]}],"otherwise":[]`)}, `the type "branch"`},
		"whom a step adds":         {manual, []string{at(1, `"type":"add_to_channel","member":{"kind":"group"}`)}, `the type "add_to_channel"`},
		"where a step adds":        {manual, []string{at(1, `"type":"add_to_channel","channel":{"kind":"every"}`)}, `the type "add_to_channel"`},
		"another shape of step":    {manual, []string{at(1, `"type":"delay","amount":"soon"`)}, `the type "delay"`},
		"a step without an ID":     {manual, []string{`{"type":"send_message"}`}, "the ID"},
		"the same ID twice":        {manual, []string{send(1, ""), send(1, "")}, "the ID"},
		"the same key twice":       {manual, []string{at(1, `"type":"send_buttons","key":"ask"`), at(2, `"type":"web_request","key":"ask"`)}, "the key"},
	} {
		steps := []byte("[" + strings.Join(test.steps, ",") + "]")
		_, err := readStored([]byte(test.trigger), steps)
		if !errors.Is(err, errUnknownDefinition) || !strings.Contains(err.Error(), test.names) {
			t.Errorf("%s: %v, want errUnknownDefinition with %s", name, err, test.names)
		}
		// Whatever its state: no editor of this version saves it either.
		for _, state := range []string{stateDraft, statePublished, stateDisabled} {
			if needsNewer(dbgen.Workflow{State: state, Trigger: []byte(test.trigger), Steps: steps}) == nil {
				t.Errorf("%s: a workflow that is %s does not need a newer version", name, state)
			}
		}
	}
}

// A published workflow names only variables that are there when the step runs, wherever a step names one. A draft may
// name others: it is a draft and nothing of a later release.
func TestAReferenceOfAStoredWorkflowResolves(t *testing.T) {
	at := func(n byte, rest string) string { return `{"id":"` + id(n).String() + `",` + rest + `}` }
	ask := at(9, `"type":"send_buttons","key":"ask"`)
	inBranch := at(8, `"type":"branch","branches":[{"name":"A","conditions":[],"steps":[`+ask+`]}],"otherwise":[]`)
	compares := `"conditions":[{"variable":"NAME","operator":"is_empty"}]`
	for name, step := range map[string]string{
		"a text":              send(1, `,"text":"Hi {{NAME}}"`),
		"a destination":       send(1, `,"to":{"kind":"variable","variable":"NAME"}`),
		"who may choose":      at(1, `"type":"send_buttons","choosers":{"kind":"members","variables":["NAME"]}`),
		"who may fill in":     at(1, `"type":"form","choosers":{"kind":"members","variables":["NAME"]}`),
		"whom a step adds":    at(1, `"type":"add_to_channel","member":{"kind":"variable","variable":"NAME"}`),
		"a comparison":        at(1, `"type":"condition",`+compares),
		"a branch":            at(1, `"type":"branch","branches":[{"name":"A",`+compares+`,"steps":[]}],"otherwise":[]`),
		"a call":              at(1, `"type":"web_request","data":[{"key":"k","text":"{{NAME}}"}]`),
		"a step in a branch":  at(1, `"type":"branch","branches":[{"name":"A","conditions":[],"steps":[`+send(2, `,"text":"{{NAME}}"`)+`]}],"otherwise":[]`),
		"a step in otherwise": at(1, `"type":"branch","branches":[],"otherwise":[`+send(2, `,"text":"{{NAME}}"`)+`]`),
	} {
		row := func(state, before, variable string) dbgen.Workflow {
			return dbgen.Workflow{State: state, Trigger: []byte(manual), Steps: []byte("[" + before + "," + strings.ReplaceAll(step, "NAME", variable) + "]")}
		}
		for _, variable := range []string{"trigger.member", "steps.ask.member"} {
			if err := needsNewer(row(statePublished, ask, variable)); err != nil {
				t.Errorf("%s with %s: %v", name, variable, err)
			}
		}
		// Not there at all, of a step that may not have run, and of a kind only a later trigger provides.
		for before, variable := range map[string]string{ask: "steps.other.member", inBranch: "steps.ask.member"} {
			if err := needsNewer(row(statePublished, before, variable)); !errors.Is(err, errUnknownDefinition) || strings.Contains(err.Error(), variable) {
				t.Errorf("%s with %s that is not there: %v, want errUnknownDefinition without the name", name, variable, err)
			}
			if err := needsNewer(row(stateDraft, before, variable)); err != nil {
				t.Errorf("%s in a draft with %s: %v", name, variable, err)
			}
		}
	}
	// Whoever started a run is there only where a person does.
	starter := `[` + at(1, `"type":"send_buttons","choosers":{"kind":"starter"}`) + `]`
	if _, err := readStored([]byte(`{"kind":"schedule","repeat":"daily","time":"09:00"}`), []byte(starter)); !errors.Is(err, errUnknownDefinition) {
		t.Errorf("the starter of a schedule: %v, want errUnknownDefinition", err)
	}
	// The form that opens at the start sends nothing: where it would go and who may choose do not count.
	opens := `[` + at(1, `"type":"form","to":{"kind":"variable","variable":"nobody.there"},"choosers":{"kind":"members","variables":["nobody.there"]}`) + `]`
	if _, err := readStored([]byte(manual), []byte(opens)); err != nil {
		t.Errorf("a form that opens at the start: %v", err)
	}
}

// What one run may take holds whatever the editor allows: the longest way through a workflow counts, the most calls on
// one way, and how deep branches nest. It lies above what may be saved, so that lowering a limit stops nothing.
func TestWhatOneRunMayTake(t *testing.T) {
	if maxRunSteps < 2*MaxStepsPerWorkflow || maxRunRequests < 2*MaxWebRequestStepsPerWorkflow || maxRunLevels < 2*MaxBranchLevels {
		t.Error("a run takes less than twice what a workflow may have: lowering the limit of the editor would leave no room")
	}
	line := func(kind string, count int) []step {
		return slices.Repeat([]step{{kind: kind}}, count)
	}
	split := func(ways ...[]step) step { return step{kind: stepBranch, branches: ways} }
	deep := func(levels int) []step {
		var inner []step
		for range levels {
			inner = []step{split(inner, nil)}
		}
		return inner
	}
	for name, test := range map[string]struct {
		steps []step
		over  bool
	}{
		"as many steps as a run takes": {line(stepSendMessage, maxRunSteps), false},
		"one step more":                {line(stepSendMessage, maxRunSteps+1), true},
		"more steps, on two ways":      {[]step{split(line(stepSendMessage, maxRunSteps-1), line(stepSendMessage, maxRunSteps-1))}, false},
		"more steps on the second way": {[]step{split(nil, line(stepSendMessage, maxRunSteps))}, true},
		"behind a branch":              {append([]step{split(line(stepSendMessage, maxRunSteps/2), nil)}, line(stepSendMessage, maxRunSteps/2)...), true},
		"as many calls":                {line(stepWebRequest, maxRunRequests), false},
		"one call more":                {line(stepWebRequest, maxRunRequests+1), true},
		"more calls, on two ways":      {[]step{split(line(stepWebRequest, maxRunRequests), line(stepWebRequest, maxRunRequests))}, false},
		"as deep":                      {deep(maxRunLevels), false},
		"one level deeper":             {deep(maxRunLevels + 1), true},
	} {
		if got := overRunLimits(test.steps); got != test.over {
			t.Errorf("%s: over the limits of a run %v, want %v", name, got, test.over)
		}
	}
}

// What a run holds that this version does not know names the workflow it belongs to, for whoever leaves the run.
func TestARunNamesTheWorkflowThisVersionDoesNotKnow(t *testing.T) {
	_, err := readRun(dbgen.WorkflowRun{WorkflowID: id(7), Trigger: []byte(manual), Steps: []byte(`[{"id":"` + id(1).String() + `","type":"loop"}]`)})
	var met unknownWorkflow
	if !errors.Is(err, errUnknownDefinition) || !errors.As(err, &met) || met.id != id(7) || !strings.Contains(met.Error(), `"loop"`) {
		t.Errorf("reading a run with a step of a later release: %v, want it to name the step and the workflow", err)
	}
	if made, err := readRun(dbgen.WorkflowRun{WorkflowID: id(7), Trigger: []byte(manual), Steps: []byte(`[]`)}); err != nil || made.trigger.kind != triggerManual {
		t.Errorf("reading a run this version knows: %+v, %v", made, err)
	}
}

// A workflow this version does not know counts each time it starts nothing, and is logged once in a while.
func TestAnUnknownWorkflowIsCountedAndLoggedSeldom(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	service := NewService(nil, nil, nil, nil)
	service.now = func() time.Time { return now }
	if got := testutil.CollectAndCount(service.unknown); got != 5 {
		t.Errorf("%d series before anything was met, want 5", got)
	}
	for range 3 {
		service.leave(t.Context(), metByEvent, id(1), unknownWorkflow{id: id(2), err: errUnknownDefinition}, unknownWorkflow{})
	}
	if got := testutil.ToFloat64(service.unknown.WithLabelValues(metByEvent)); got != 3 {
		t.Errorf("counted %v times, want 3", got)
	}
	var log seldom
	for i, step := range []struct {
		id   uuid.UUID
		at   time.Duration
		want bool
	}{{id(2), 0, true}, {id(2), time.Minute, false}, {id(3), time.Minute, true}, {id(2), unknownDefinitionRetry, true}, {id(2), unknownDefinitionRetry + time.Minute, false}} {
		if got := log.due(step.id, now.Add(step.at), unknownDefinitionRetry); got != step.want {
			t.Errorf("%d: logged %v, want %v", i, got, step.want)
		}
	}
	if len(log.last) != 1 {
		t.Errorf("%d workflows remembered, want only the one logged lately", len(log.last))
	}
}
