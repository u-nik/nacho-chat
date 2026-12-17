package workflows

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

func id(n byte) uuid.UUID {
	return uuid.UUID{15: n}
}

func plain(n byte, branches ...[]step) step {
	return step{id: id(n), kind: stepSendMessage, branches: branches}
}

// The steps are a tree: behind the last step of a list, the run goes on with the step that follows the one holding
// the list. No type holds a list yet, so the tree is put together by hand here.
func TestTheNextStepFollowsTheTree(t *testing.T) {
	//	1
	//	2 ─ [3, 4 ─ [5]] and [6]
	//	7
	tree := []step{plain(1), plain(2, []step{plain(3), plain(4, []step{plain(5)})}, []step{plain(6)}), plain(7)}
	for from, want := range map[byte]byte{1: 2, 2: 7, 3: 4, 4: 7, 5: 7, 6: 7} {
		if got, more := next(tree, id(from)); !more || got != id(want) {
			t.Errorf("after step %d comes %v (more: %v), want step %d", from, got, more, want)
		}
	}
	for _, last := range []byte{7, 9} {
		if got, more := next(tree, id(last)); more {
			t.Errorf("after step %d comes %v, want the end of the run", last, got)
		}
	}
	// A branch at the end of the tree ends the run with its last step.
	if got, more := next([]step{plain(1, []step{plain(2)})}, id(2)); more {
		t.Errorf("after the last step of the last branch comes %v", got)
	}
	for n := byte(1); n <= 7; n++ {
		if found, ok := find(tree, id(n)); !ok || found.id != id(n) {
			t.Errorf("step %d is not found in the tree", n)
		}
	}
	if _, ok := find(tree, id(9)); ok {
		t.Error("a step the tree does not have is found")
	}
	if got := len(all(tree)); got != 7 {
		t.Errorf("the tree has %d steps, want 7", got)
	}
}

func read(t *testing.T, complete bool, trigger string, steps ...string) (definition, []string) {
	t.Helper()
	var kind openapi.WorkflowTrigger
	if err := json.Unmarshal([]byte(trigger), &kind); err != nil {
		t.Fatal(err)
	}
	list := make([]openapi.WorkflowStep, len(steps))
	for i, raw := range steps {
		if err := json.Unmarshal([]byte(raw), &list[i]); err != nil {
			t.Fatal(err)
		}
	}
	fields := &validate.Fields{}
	made := readDefinition(fields, kind, list, complete)
	var found []string
	if err := fields.Err(); err != nil {
		for _, field := range fieldsOf(t, err) {
			found = append(found, field.Field+": "+field.Code)
		}
	}
	return made, found
}

const manual = `{"kind":"manual"}`

func send(n byte, rest string) string {
	return `{"id":"` + id(n).String() + `","type":"send_message"` + rest + `}`
}

// A draft may be incomplete; what it has must still be in shape.
func TestADraftMayBeIncomplete(t *testing.T) {
	for name, test := range map[string]struct {
		trigger string
		steps   []string
		want    []string
	}{
		"no step":                  {manual, nil, nil},
		"a step without anything":  {manual, []string{send(1, "")}, nil},
		"an unknown placeholder":   {manual, []string{send(1, `,"text":"{{nobody}}","to":{"kind":"run_channel"}`)}, nil},
		"a channel without its ID": {manual, []string{send(1, `,"to":{"kind":"channel"}`)}, nil},
		"no kind of trigger":       {`{}`, nil, []string{"trigger.kind: required"}},
		"an unknown trigger":       {`{"kind":"schedule"}`, nil, []string{"trigger.kind: invalid"}},
		"an unknown step":          {manual, []string{`{"id":"` + id(1).String() + `","type":"delay"}`}, []string{"steps[0].type: invalid"}},
		"a step without a type":    {manual, []string{`{"id":"` + id(1).String() + `"}`}, []string{"steps[0].type: required"}},
		"a step without an ID":     {manual, []string{`{"type":"send_message"}`}, []string{"steps[0].id: required"}},
		"the same ID twice":        {manual, []string{send(1, ""), send(2, ""), send(1, "")}, []string{"steps[2].id: invalid"}},
		"an unknown destination":   {manual, []string{send(1, `,"to":{"kind":"everywhere"}`)}, []string{"steps[0].to.kind: invalid"}},
		"a field of another kind": {
			manual, []string{send(1, `,"to":{"kind":"run_channel","conversationId":"`+id(9).String()+`","variable":"trigger.member"}`)},
			[]string{"steps[0].to.conversationId: not_allowed", "steps[0].to.variable: not_allowed"},
		},
		"a control character": {manual, []string{send(1, `,"text":"a\u0007b"`)}, []string{"steps[0].text: invalid"}},
		"a variable no name": {
			manual, []string{send(1, `,"to":{"kind":"variable","variable":"a\u0000b"}`), send(2, `,"to":{"kind":"variable","variable":"Trigger.member"}`), send(3, `,"to":{"kind":"variable","variable":"member"}`)},
			[]string{"steps[0].to.variable: invalid", "steps[1].to.variable: invalid", "steps[2].to.variable: invalid"},
		},
		"a variable still unknown": {manual, []string{send(1, `,"to":{"kind":"variable","variable":"steps.form.answer"}`)}, nil},
	} {
		if _, got := read(t, false, test.trigger, test.steps...); !slices.Equal(got, test.want) {
			t.Errorf("%s: fields %q, want %q", name, got, test.want)
		}
	}
}

// Publishing checks everything: at least one step, each with its destination and its text, and every placeholder
// the name of a variable that is available.
func TestAWorkflowThatRunsIsComplete(t *testing.T) {
	channel := `,"to":{"kind":"run_channel"}`
	for name, test := range map[string]struct {
		steps []string
		want  []string
	}{
		"complete":                 {[]string{send(1, `,"text":"Hi {{trigger.member}}, {{ workflow.name }}"`+channel)}, nil},
		"to a member by variable":  {[]string{send(1, `,"text":"Hi","to":{"kind":"variable","variable":"trigger.member"}`)}, nil},
		"no step":                  {nil, []string{"steps: required"}},
		"nothing in the step":      {[]string{send(1, "")}, []string{"steps[0].text: required", "steps[0].to: required"}},
		"an empty text":            {[]string{send(1, `,"text":" \n "`+channel)}, []string{"steps[0].text: required"}},
		"an unknown placeholder":   {[]string{send(1, `,"text":"Hi {{trigger.message}}"`+channel)}, []string{"steps[0].text: invalid"}},
		"an escaped placeholder":   {[]string{send(1, `,"text":"Write \\{{nobody}}"`+channel)}, nil},
		"a channel without its ID": {[]string{send(1, `,"text":"Hi","to":{"kind":"channel"}`)}, []string{"steps[0].to.conversationId: required"}},
		"a member without its ID":  {[]string{send(1, `,"text":"Hi","to":{"kind":"member"}`)}, []string{"steps[0].to.memberId: required"}},
		"no variable":              {[]string{send(1, `,"text":"Hi","to":{"kind":"variable"}`)}, []string{"steps[0].to.variable: required"}},
		"a variable that is no member": {
			[]string{send(1, `,"text":"Hi","to":{"kind":"variable","variable":"trigger.channel"}`)}, []string{"steps[0].to.variable: invalid"},
		},
		"the second step by its path": {
			[]string{send(1, `,"text":"Hi"`+channel), send(2, `,"text":"{{x}}"`+channel)}, []string{"steps[1].text: invalid"},
		},
	} {
		if _, got := read(t, true, manual, test.steps...); !slices.Equal(got, test.want) {
			t.Errorf("%s: fields %q, want %q", name, got, test.want)
		}
	}
}

// A workflow has at most MaxStepsPerWorkflow steps, a draft too.
func TestAWorkflowHasAtMostFiftySteps(t *testing.T) {
	steps := make([]string, MaxStepsPerWorkflow)
	for i := range steps {
		steps[i] = send(byte(i+1), "")
	}
	if _, got := read(t, false, manual, steps...); got != nil {
		t.Errorf("%d steps: fields %q", len(steps), got)
	}
	if _, got := read(t, false, manual, append(steps, send(200, ""))...); !slices.Equal(got, []string{"steps: too_long"}) {
		t.Errorf("%d steps: fields %q, want steps: too_long", len(steps)+1, got)
	}
}

// What is stored is what was checked, without anything else a request carried, and reads back the same.
func TestADefinitionIsStoredAsItWasChecked(t *testing.T) {
	made, problems := read(t, true, `{"kind":"manual","extra":1}`,
		send(1, `,"text":"  Hi\r\nthere  ","to":{"kind":"run_channel"},"extra":true`),
		send(2, `,"text":"Hi","to":{"kind":"member","memberId":"`+id(9).String()+`"}`))
	if problems != nil {
		t.Fatalf("fields %q", problems)
	}
	trigger, steps, err := made.stored()
	if err != nil {
		t.Fatal(err)
	}
	if string(trigger) != manual {
		t.Errorf("stored trigger = %s", trigger)
	}
	want := `[` + send(1, `,"text":"  Hi\nthere","to":{"kind":"run_channel"}`) + `,` + send(2, `,"text":"Hi","to":{"kind":"member","memberId":"`+id(9).String()+`"}`) + `]`
	if !sameJSON(steps, []byte(want)) {
		t.Errorf("stored steps = %s, want %s", steps, want)
	}
	again, err := readStored(trigger, steps)
	if err != nil || again.trigger.kind != triggerManual || len(again.steps) != 2 || again.steps[1].id != id(2) {
		t.Errorf("read back: %+v, %v", again, err)
	}
	if got := membersNamed(again.steps); !slices.Equal(got, []uuid.UUID{id(9)}) {
		t.Errorf("members named = %v", got)
	}
}

// Several conversations are locked in the order of their ID, each once.
func TestTheChannelsOfStepsComeInTheOrderOfTheirID(t *testing.T) {
	to := func(n byte) string {
		return `,"to":{"kind":"channel","conversationId":"` + id(n).String() + `"}`
	}
	made, _ := read(t, false, manual, send(1, to(30)), send(2, to(10)), send(3, to(30)), send(4, to(20)), send(5, ""))
	if got := channelsNamed(made.steps); !slices.Equal(got, []uuid.UUID{id(10), id(20), id(30)}) {
		t.Errorf("channels named = %v", got)
	}
}

// What a later release stores, this one does not skip: a step it does not know stops whoever reads the workflow, so
// that no run leaves a step out during a rollout.
func TestAStoredStepThisVersionDoesNotKnowIsNotSkipped(t *testing.T) {
	steps := `[` + send(1, `,"text":"A","to":{"kind":"run_channel"}`) + `,{"id":"` + id(2).String() + `","type":"delay","seconds":60},` +
		send(3, `,"text":"B","to":{"kind":"run_channel"}`) + `]`
	if _, err := readStored([]byte(manual), []byte(steps)); !errors.Is(err, errUnknownDefinition) {
		t.Errorf("reading a step of a later release: %v, want errUnknownDefinition", err)
	}
	if _, err := readStored([]byte(`{"kind":"schedule"}`), []byte(`[]`)); !errors.Is(err, errUnknownDefinition) {
		t.Errorf("reading a trigger of a later release: %v, want errUnknownDefinition", err)
	}
	if kind, err := triggerOf([]byte(`{"kind":"schedule","cron":"0 9 * * 1"}`)); err != nil || kind != "schedule" {
		t.Errorf("the kind of a trigger of a later release = %q, %v", kind, err)
	}
}

const (
	posted  = `{"kind":"message_posted","keywords":["outage"],"includeReplies":false}`
	reacted = `{"kind":"reaction_added","emoji":"🎫"}`
	joined  = `{"kind":"member_joined"}`
)

// A trigger takes what its kind needs; a draft may leave it out, and publishing wants it.
func TestATriggerTakesWhatItsKindNeeds(t *testing.T) {
	keywords := func(list string) string {
		return `{"kind":"message_posted","keywords":[` + list + `],"includeReplies":true}`
	}
	eleven := strings.TrimSuffix(strings.Repeat(`"a",`, MaxTriggerKeywords+1), ",")
	long := `"` + strings.Repeat("x", MaxTriggerKeywordLength+1) + `"`
	for name, test := range map[string]struct {
		trigger     string
		draft, full []string
	}{
		"keywords":               {posted, nil, nil},
		"no keyword":             {keywords(""), nil, []string{"trigger.keywords: required"}},
		"keywords left out":      {`{"kind":"message_posted"}`, nil, []string{"trigger.keywords: required"}},
		"an empty keyword":       {keywords(`"outage","  "`), nil, []string{"trigger.keywords[1]: required"}},
		"too many keywords":      {keywords(eleven), []string{"trigger.keywords: too_long"}, []string{"trigger.keywords: too_long"}},
		"a keyword too long":     {keywords(long), []string{"trigger.keywords[0]: too_long"}, []string{"trigger.keywords[0]: too_long"}},
		"a keyword of two lines": {keywords(`"out\nage"`), []string{"trigger.keywords[0]: invalid"}, []string{"trigger.keywords[0]: invalid"}},
		"an emoji":               {reacted, nil, nil},
		"an emoji in a tone":     {`{"kind":"reaction_added","emoji":"👍🏽"}`, nil, nil},
		"no emoji":               {`{"kind":"reaction_added","emoji":""}`, nil, []string{"trigger.emoji: required"}},
		"two emoji":              {`{"kind":"reaction_added","emoji":"🎫🎫"}`, []string{"trigger.emoji: invalid"}, []string{"trigger.emoji: invalid"}},
		"text for an emoji":      {`{"kind":"reaction_added","emoji":"ticket"}`, []string{"trigger.emoji: invalid"}, []string{"trigger.emoji: invalid"}},
		"somebody joining":       {joined, nil, nil},
	} {
		step := send(1, `,"text":"Hi","to":{"kind":"run_channel"}`)
		if _, got := read(t, false, test.trigger, step); !slices.Equal(got, test.draft) {
			t.Errorf("%s as a draft: fields %q, want %q", name, got, test.draft)
		}
		if _, got := read(t, true, test.trigger, step); !slices.Equal(got, test.full) {
			t.Errorf("%s published: fields %q, want %q", name, got, test.full)
		}
	}
}

// Each trigger provides its own variables, and only a trigger with a message takes a reply into its thread.
func TestEachTriggerProvidesItsOwnVariables(t *testing.T) {
	text := func(placeholder string) string {
		return send(1, `,"text":"{{`+placeholder+`}}","to":{"kind":"run_channel"}`)
	}
	to := func(destination string) string {
		return send(1, `,"text":"Hi","to":`+destination)
	}
	thread := to(`{"kind":"thread"}`)
	author := to(`{"kind":"variable","variable":"trigger.message.author"}`)
	for name, test := range map[string]struct {
		trigger string
		step    string
		want    []string
	}{
		"the text of the message":            {posted, text("trigger.message.text"), nil},
		"the link of the message":            {posted, text("trigger.message.link"), nil},
		"who wrote it":                       {posted, text("trigger.member"), nil},
		"no emoji on a message":              {posted, text("trigger.emoji"), []string{"steps[0].text: invalid"}},
		"no author apart from who wrote it":  {posted, author, []string{"steps[0].to.variable: invalid"}},
		"a reply on a message":               {posted, thread, nil},
		"the emoji of a reaction":            {reacted, text("trigger.emoji"), nil},
		"the text of the message reacted to": {reacted, text("trigger.message.text"), nil},
		"to whoever wrote the message":       {reacted, author, nil},
		"a reply on a reaction":              {reacted, thread, nil},
		"who joined":                         {joined, text("trigger.member"), nil},
		"no message when somebody joins":     {joined, text("trigger.message.text"), []string{"steps[0].text: invalid"}},
		"no reply when somebody joins":       {joined, thread, []string{"steps[0].to.kind: invalid"}},
		"no message by hand":                 {manual, text("trigger.message.link"), []string{"steps[0].text: invalid"}},
		"no reply by hand":                   {manual, thread, []string{"steps[0].to.kind: invalid"}},
		"the message itself is no variable":  {posted, text("trigger.message"), []string{"steps[0].text: invalid"}},
		"a thread takes no field": {
			posted, to(`{"kind":"thread","memberId":"` + id(9).String() + `"}`), []string{"steps[0].to.memberId: not_allowed"},
		},
	} {
		if _, got := read(t, true, test.trigger, test.step); !slices.Equal(got, test.want) {
			t.Errorf("%s: fields %q, want %q", name, got, test.want)
		}
	}
	// A draft may hold a reply its trigger does not take yet: the kind of the trigger changes while it is one.
	if _, got := read(t, false, manual, thread); got != nil {
		t.Errorf("a reply in a draft started by hand: fields %q", got)
	}
}

// Each trigger is stored with what its kind takes and nothing else, and reads back the same.
func TestATriggerIsStoredAsItWasChecked(t *testing.T) {
	step := send(1, `,"text":"Hi","to":{"kind":"thread"}`)
	for given, want := range map[string]string{
		`{"kind":"message_posted","keywords":["  Outage ","incident"],"includeReplies":true,"emoji":"🎫"}`: `{"kind":"message_posted","keywords":["Outage","incident"],"includeReplies":true}`,
		`{"kind":"message_posted"}`:                     `{"kind":"message_posted","keywords":[],"includeReplies":false}`,
		`{"kind":"reaction_added","emoji":" 🎫 ","x":1}`: `{"kind":"reaction_added","emoji":"🎫"}`,
		`{"kind":"member_joined","keywords":["a"]}`:     `{"kind":"member_joined"}`,
	} {
		made, problems := read(t, false, given, step)
		if problems != nil {
			t.Fatalf("%s: fields %q", given, problems)
		}
		trigger, steps, err := made.stored()
		if err != nil {
			t.Fatal(err)
		}
		if !sameJSON(trigger, []byte(want)) {
			t.Errorf("%s is stored as %s, want %s", given, trigger, want)
		}
		again, err := readStored(trigger, steps)
		if err != nil || again.trigger.kind != made.trigger.kind || !slices.Equal(again.trigger.keywords, made.trigger.keywords) ||
			again.trigger.includeReplies != made.trigger.includeReplies || again.trigger.emoji != made.trigger.emoji {
			t.Errorf("%s reads back as %+v, %v", given, again.trigger, err)
		}
	}
}

// The trigger webhook declares its variables: each with a key of its own, spelled as a variable is, and a type. A
// draft may leave a key empty.
func TestAWebhookDeclaresItsVariables(t *testing.T) {
	hook := func(list string) string {
		return `{"kind":"webhook","variables":[` + list + `]}`
	}
	variable := func(key, kind string) string {
		return `{"key":"` + key + `","type":"` + kind + `","required":true}`
	}
	tooMany := strings.TrimSuffix(strings.Repeat(variable("", "text")+",", MaxTriggerVariables+1), ",")
	long := strings.Repeat("k", MaxTriggerVariableKeyLength+1)
	for name, test := range map[string]struct {
		trigger     string
		draft, full []string
	}{
		"no variable":        {hook(""), nil, nil},
		"variables left out": {`{"kind":"webhook"}`, nil, nil},
		"each type": {
			hook(variable("message", "text") + "," + variable("member", "member") + "," + variable("mail", "member_email") + "," + variable("room_2", "channel")),
			nil, nil,
		},
		"an empty key":        {hook(variable("", "text")), nil, []string{"trigger.variables[0].key: required"}},
		"a key twice":         {hook(variable("a", "text") + "," + variable("a", "member")), []string{"trigger.variables[1].key: invalid"}, []string{"trigger.variables[1].key: invalid"}},
		"a key in upper case": {hook(variable("Build", "text")), []string{"trigger.variables[0].key: invalid"}, []string{"trigger.variables[0].key: invalid"}},
		"a key with a dot":    {hook(variable("build.id", "text")), []string{"trigger.variables[0].key: invalid"}, []string{"trigger.variables[0].key: invalid"}},
		"a key with a digit first": {
			hook(variable("1st", "text")), []string{"trigger.variables[0].key: invalid"}, []string{"trigger.variables[0].key: invalid"},
		},
		"a key too long":     {hook(variable(long, "text")), []string{"trigger.variables[0].key: too_long"}, []string{"trigger.variables[0].key: too_long"}},
		"an unknown type":    {hook(variable("a", "number")), []string{"trigger.variables[0].type: invalid"}, []string{"trigger.variables[0].type: invalid"}},
		"too many variables": {hook(tooMany), []string{"trigger.variables: too_long"}, []string{"trigger.variables: too_long"}},
	} {
		step := send(1, `,"text":"Hi","to":{"kind":"run_channel"}`)
		if _, got := read(t, false, test.trigger, step); !slices.Equal(got, test.draft) {
			t.Errorf("%s as a draft: fields %q, want %q", name, got, test.draft)
		}
		if _, got := read(t, true, test.trigger, step); !slices.Equal(got, test.full) {
			t.Errorf("%s published: fields %q, want %q", name, got, test.full)
		}
	}
}

// The variables of the trigger webhook are trigger.data.<key>: a text, a member, also for an email address, or a
// channel. There is no trigger.member and no message.
func TestAWebhookProvidesTheVariablesItDeclares(t *testing.T) {
	hook := `{"kind":"webhook","variables":[{"key":"summary","type":"text","required":true},` +
		`{"key":"owner","type":"member","required":false},{"key":"committer","type":"member_email","required":true},` +
		`{"key":"room","type":"channel","required":false}]}`
	text := func(placeholder string) string {
		return send(1, `,"text":"{{`+placeholder+`}}","to":{"kind":"run_channel"}`)
	}
	to := func(variable string) string {
		return send(1, `,"text":"Hi","to":{"kind":"variable","variable":"`+variable+`"}`)
	}
	for name, test := range map[string]struct {
		step string
		want []string
	}{
		"a text":                         {text("trigger.data.summary"), nil},
		"a member":                       {text("trigger.data.owner"), nil},
		"a member by address":            {text("trigger.data.committer"), nil},
		"a channel":                      {text("trigger.data.room"), nil},
		"the channel of the run":         {text("trigger.channel"), nil},
		"the time":                       {text("trigger.time"), nil},
		"the name of the workflow":       {text("workflow.name"), nil},
		"a key it does not declare":      {text("trigger.data.other"), []string{"steps[0].text: invalid"}},
		"nobody started it":              {text("trigger.member"), []string{"steps[0].text: invalid"}},
		"a direct message to a member":   {to("trigger.data.owner"), nil},
		"a direct message by address":    {to("trigger.data.committer"), nil},
		"no direct message to a text":    {to("trigger.data.summary"), []string{"steps[0].to.variable: invalid"}},
		"no direct message to a channel": {to("trigger.data.room"), []string{"steps[0].to.variable: invalid"}},
		"no reply in a thread": {
			send(1, `,"text":"Hi","to":{"kind":"thread"}`), []string{"steps[0].to.kind: invalid"},
		},
	} {
		if _, got := read(t, true, hook, test.step); !slices.Equal(got, test.want) {
			t.Errorf("%s: fields %q, want %q", name, got, test.want)
		}
	}
	made, problems := read(t, false, hook+"", text("trigger.data.summary"))
	if problems != nil {
		t.Fatalf("fields %q", problems)
	}
	trigger, steps, err := made.stored()
	if err != nil {
		t.Fatal(err)
	}
	if !sameJSON(trigger, []byte(hook)) {
		t.Errorf("the trigger is stored as %s, want %s", trigger, hook)
	}
	again, err := readStored(trigger, steps)
	if err != nil || !slices.Equal(again.trigger.variables, made.trigger.variables) {
		t.Errorf("the trigger reads back as %+v, %v", again.trigger, err)
	}
}
