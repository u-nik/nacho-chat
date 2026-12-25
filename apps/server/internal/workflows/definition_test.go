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
	return readWith(t, complete, nil, trigger, steps...)
}

// readWith reads a definition with a guard that checks the addresses of its calls.
func readWith(t *testing.T, complete bool, guard URLGuard, trigger string, steps ...string) (definition, []string) {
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
	made := readDefinition(fields, kind, list, complete, guard)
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
		"an unknown trigger":       {`{"kind":"form_submitted"}`, nil, []string{"trigger.kind: invalid"}},
		"an unknown step":          {manual, []string{`{"id":"` + id(1).String() + `","type":"loop"}`}, []string{"steps[0].type: invalid"}},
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
		"complete":                   {[]string{send(1, `,"text":"Hi {{trigger.member}}, {{ workflow.name }}"`+channel)}, nil},
		"to a member by variable":    {[]string{send(1, `,"text":"Hi","to":{"kind":"variable","variable":"trigger.member"}`)}, nil},
		"no step":                    {nil, []string{"steps: required"}},
		"nothing in the step":        {[]string{send(1, "")}, []string{"steps[0].text: required", "steps[0].to: required"}},
		"an empty text":              {[]string{send(1, `,"text":" \n "`+channel)}, []string{"steps[0].text: required"}},
		"an unknown placeholder":     {[]string{send(1, `,"text":"Hi {{trigger.message}}"`+channel)}, []string{"steps[0].text: invalid"}},
		"an escaped placeholder":     {[]string{send(1, `,"text":"Write \\{{nobody}}"`+channel)}, nil},
		"a channel without its ID":   {[]string{send(1, `,"text":"Hi","to":{"kind":"channel"}`)}, []string{"steps[0].to.conversationId: required"}},
		"a member without its ID":    {[]string{send(1, `,"text":"Hi","to":{"kind":"member"}`)}, []string{"steps[0].to.memberId: required"}},
		"no variable":                {[]string{send(1, `,"text":"Hi","to":{"kind":"variable"}`)}, []string{"steps[0].to.variable: required"}},
		"into a channel by variable": {[]string{send(1, `,"text":"Hi","to":{"kind":"variable","variable":"trigger.channel"}`)}, nil},
		"a variable that is neither member nor channel": {
			[]string{send(1, `,"text":"Hi","to":{"kind":"variable","variable":"trigger.time"}`), send(2, `,"text":"Hi","to":{"kind":"variable","variable":"workflow.name"}`)},
			[]string{"steps[0].to.variable: invalid", "steps[1].to.variable: invalid"},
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
	steps := `[` + send(1, `,"text":"A","to":{"kind":"run_channel"}`) + `,{"id":"` + id(2).String() + `","type":"loop","steps":[]},` +
		send(3, `,"text":"B","to":{"kind":"run_channel"}`) + `]`
	if _, err := readStored([]byte(manual), []byte(steps)); !errors.Is(err, errUnknownDefinition) {
		t.Errorf("reading a step of a later release: %v, want errUnknownDefinition", err)
	}
	if _, err := readStored([]byte(`{"kind":"form_submitted"}`), []byte(`[]`)); !errors.Is(err, errUnknownDefinition) {
		t.Errorf("reading a trigger of a later release: %v, want errUnknownDefinition", err)
	}
	if kind, err := triggerOf([]byte(`{"kind":"form_submitted","form":"leave"}`)); err != nil || kind != "form_submitted" {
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
	// asking is a step with buttons: in the thread of the message, or with these choosers in the run's channel.
	asking := func(rest string) string {
		return ask(1, `,"key":"ok","text":"OK?","buttons":[{"label":"Yes"}]`+rest)
	}
	askThread := asking(`,"to":{"kind":"thread"}`)
	authorChooses := asking(`,"to":{"kind":"run_channel"},"choosers":{"kind":"members","variables":["trigger.message.author"]}`)
	starterChooses := asking(`,"to":{"kind":"thread"},"choosers":{"kind":"starter"}`)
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
		"buttons in the thread of a message":         {posted, askThread, nil},
		"buttons in the thread of a reaction":        {reacted, askThread, nil},
		"no buttons in a thread when somebody joins": {joined, askThread, []string{"steps[0].to.kind: invalid"}},
		"the author of the message reacted to":       {reacted, authorChooses, nil},
		"no author to choose on a message":           {posted, authorChooses, []string{"steps[0].choosers.variables[0]: invalid"}},
		"whoever reacted chooses in the thread":      {reacted, starterChooses, nil},
		"whoever joined chooses":                     {joined, asking(`,"to":{"kind":"run_channel"},"choosers":{"kind":"starter"}`), nil},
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

func ask(n byte, rest string) string {
	return `{"id":"` + id(n).String() + `","type":"send_buttons"` + rest + `}`
}

// A step with buttons checks what it sends as a step that sends a message does, and its key, buttons, who may choose
// and its time on top; a draft only what it has.
func TestAStepWithButtonsIsChecked(t *testing.T) {
	channel := `,"to":{"kind":"run_channel"},"text":"Approve?"`
	buttons := `,"buttons":[{"label":"Approve","style":"primary"},{"label":"Decline","style":"danger"}]`
	member := `,"to":{"kind":"variable","variable":"trigger.member"},"text":"Approve?"`
	for name, test := range map[string]struct {
		complete bool
		steps    []string
		want     []string
	}{
		"a draft without anything":    {false, []string{ask(1, "")}, nil},
		"a draft with an empty label": {false, []string{ask(1, `,"buttons":[{"label":""}]`)}, nil},
		"complete":                    {true, []string{ask(1, `,"key":"approval"`+channel+buttons)}, nil},
		"nothing in the step": {true, []string{ask(1, "")}, []string{
			"steps[0].text: required", "steps[0].to: required", "steps[0].key: required", "steps[0].buttons: required",
		}},
		"a key no name":     {false, []string{ask(1, `,"key":"Approval"`), ask(2, `,"key":"a.b"`)}, []string{"steps[0].key: invalid", "steps[1].key: invalid"}},
		"a key too long":    {false, []string{ask(1, `,"key":"a23456789012345678901234567890123"`)}, []string{"steps[0].key: too_long"}},
		"the same key":      {false, []string{ask(1, `,"key":"choice"`), ask(2, `,"key":"choice"`)}, []string{"steps[1].key: invalid"}},
		"too many buttons":  {false, []string{ask(1, `,"buttons":[{"label":"1"},{"label":"2"},{"label":"3"},{"label":"4"},{"label":"5"},{"label":"6"}]`)}, []string{"steps[0].buttons: too_long"}},
		"an empty label":    {true, []string{ask(1, `,"key":"k"`+channel+`,"buttons":[{"label":" "}]`)}, []string{"steps[0].buttons[0].label: required"}},
		"a label too long":  {false, []string{ask(1, `,"buttons":[{"label":"12345678901234567890123456789012345678901"}]`)}, []string{"steps[0].buttons[0].label: too_long"}},
		"the same label":    {false, []string{ask(1, `,"buttons":[{"label":"Yes"},{"label":" Yes "}]`)}, []string{"steps[0].buttons[1].label: invalid"}},
		"an unknown style":  {false, []string{ask(1, `,"buttons":[{"label":"Yes","style":"loud"}]`)}, []string{"steps[0].buttons[0].style: invalid"}},
		"a time too short":  {false, []string{ask(1, `,"expiresInHours":0`)}, []string{"steps[0].expiresInHours: invalid"}},
		"a time too long":   {false, []string{ask(1, `,"expiresInHours":721`)}, []string{"steps[0].expiresInHours: invalid"}},
		"an unknown kind":   {false, []string{ask(1, `,"choosers":{"kind":"nobody"}`)}, []string{"steps[0].choosers.kind: invalid"}},
		"whoever started":   {true, []string{ask(1, `,"key":"k"`+channel+buttons+`,"choosers":{"kind":"starter"}`)}, nil},
		"members by name":   {true, []string{ask(1, `,"key":"k"`+channel+buttons+`,"choosers":{"kind":"members","memberIds":["`+id(9).String()+`"]}`)}, nil},
		"members by a step": {true, []string{ask(1, `,"key":"first"`+channel+buttons), ask(2, `,"key":"second"`+channel+buttons+`,"choosers":{"kind":"members","variables":["steps.first.member"]}`)}, nil},
		"no members":        {true, []string{ask(1, `,"key":"k"`+channel+buttons+`,"choosers":{"kind":"members"}`)}, []string{"steps[0].choosers.memberIds: required"}},
		"fields of another kind": {false, []string{ask(1, `,"choosers":{"kind":"everyone","memberIds":["`+id(9).String()+`"],"variables":["trigger.member"]}`)}, []string{
			"steps[0].choosers.memberIds: not_allowed", "steps[0].choosers.variables: not_allowed",
		}},
		"a variable that is no member": {true, []string{ask(1, `,"key":"k"`+channel+buttons+`,"choosers":{"kind":"members","variables":["trigger.channel"]}`)}, []string{"steps[0].choosers.variables[0]: invalid"}},
		"its own member":               {true, []string{ask(1, `,"key":"k"`+channel+buttons+`,"choosers":{"kind":"members","variables":["steps.k.member"]}`)}, []string{"steps[0].choosers.variables[0]: invalid"}},
		"members in a direct message":  {false, []string{ask(1, member+`,"choosers":{"kind":"starter"}`)}, []string{"steps[0].choosers.kind: not_allowed"}},
		"somebody twice": {false, []string{ask(1, `,"choosers":{"kind":"members","memberIds":["`+id(9).String()+`","`+id(8).String()+`","`+id(9).String()+`"],"variables":["trigger.member","trigger.member"]}`)}, []string{
			"steps[0].choosers.memberIds[2]: invalid", "steps[0].choosers.variables[1]: invalid",
		}},
		"everybody in a direct message": {true, []string{ask(1, `,"key":"k"`+member+buttons+`,"choosers":{"kind":"everyone"}`)}, nil},
	} {
		if _, got := read(t, test.complete, manual, test.steps...); !slices.Equal(got, test.want) {
			t.Errorf("%s: fields %q, want %q", name, got, test.want)
		}
	}
	// More than MaxChoosersPerMessage members together.
	ids := make([]string, 0, 21)
	for n := range 21 {
		ids = append(ids, `"`+id(byte(n+1)).String()+`"`)
	}
	if _, got := read(t, false, manual, ask(1, `,"choosers":{"kind":"members","memberIds":[`+strings.Join(ids, ",")+`]}`)); !slices.Equal(got, []string{"steps[0].choosers.memberIds: too_long"}) {
		t.Errorf("21 members: fields %q", got)
	}
}

// The steps after a step with buttons, and only those, read its variables: the label of the chosen button as text,
// who chose as a member.
func TestTheVariablesOfAStepWithButtonsComeAfterIt(t *testing.T) {
	channel := `,"to":{"kind":"run_channel"}`
	buttons := `,"buttons":[{"label":"Yes"}]`
	_, got := read(t, true, manual,
		send(1, `,"text":"{{steps.vote.button}}"`+channel),
		ask(2, `,"key":"vote","text":"{{steps.vote.member}}"`+channel+buttons),
		send(3, `,"text":"{{steps.vote.member}} chose {{steps.vote.button}}"`+channel),
		send(4, `,"text":"Hi","to":{"kind":"variable","variable":"steps.vote.member"}`))
	if want := []string{"steps[0].text: invalid", "steps[1].text: invalid"}; !slices.Equal(got, want) {
		t.Errorf("fields %q, want %q", got, want)
	}
}

// What a step with buttons leaves out is stored filled in, and reads back the same.
func TestAStepWithButtonsIsStoredWithItsDefaults(t *testing.T) {
	made, problems := read(t, true, manual, ask(1, `,"key":"k","text":"Go?","to":{"kind":"run_channel"},"buttons":[{"label":" Go "}]`))
	if problems != nil {
		t.Fatalf("fields %q", problems)
	}
	_, steps, err := made.stored()
	if err != nil {
		t.Fatal(err)
	}
	want := `[` + ask(1, `,"key":"k","text":"Go?","to":{"kind":"run_channel"},"buttons":[{"label":"Go","style":"plain"}],"choosers":{"kind":"everyone"},"expiresInHours":168`) + `]`
	if !sameJSON(steps, []byte(want)) {
		t.Errorf("stored steps = %s, want %s", steps, want)
	}
	again, err := readStored([]byte(manual), steps)
	if err != nil || len(again.steps) != 1 || again.steps[0].kind != stepSendButtons {
		t.Fatalf("read back: %+v, %v", again, err)
	}
	if got := again.steps[0].provides(); got["steps.k.button"] != typeText || got["steps.k.member"] != typeMember || len(got) != 2 {
		t.Errorf("variables provided = %v", got)
	}
	named, _ := read(t, false, manual, ask(2, `,"choosers":{"kind":"members","memberIds":["`+id(7).String()+`","`+id(7).String()+`"]}`))
	if got := membersNamed(named.steps); !slices.Equal(got, []uuid.UUID{id(7)}) {
		t.Errorf("members named = %v, want the one who may choose, once", got)
	}
}

// Who may choose, as the run has them when it sends: in a direct message always its person.
func TestWhoMayChooseFollowsTheRun(t *testing.T) {
	starter, other, third := id(1), id(2), id(3)
	values := map[string]value{
		variableMember:       {Type: typeMember, Value: starter.String()},
		"steps.first.member": {Type: typeMember, Value: other.String()},
		variableChannel:      {Type: typeChannel, Value: id(9).String()},
	}
	button := []openapi.WorkflowButton{{Label: "Yes"}}
	hours := 2
	for name, test := range map[string]struct {
		choosers *openapi.WorkflowChoosers
		toOne    bool
		want     []uuid.UUID
		ok       bool
	}{
		"nobody said":          {nil, false, nil, true},
		"everybody":            {&openapi.WorkflowChoosers{Kind: openapi.ChoosersEveryone}, false, nil, true},
		"whoever started":      {&openapi.WorkflowChoosers{Kind: openapi.ChoosersStarter}, false, []uuid.UUID{starter}, true},
		"a direct message":     {&openapi.WorkflowChoosers{Kind: openapi.ChoosersStarter}, true, nil, true},
		"named and a step":     {&openapi.WorkflowChoosers{Kind: openapi.ChoosersMembers, MemberIds: &[]uuid.UUID{third, other}, Variables: &[]string{"steps.first.member", variableMember}}, false, []uuid.UUID{third, other, starter}, true},
		"a variable no member": {&openapi.WorkflowChoosers{Kind: openapi.ChoosersMembers, Variables: &[]string{variableChannel}}, false, nil, false},
	} {
		actions, ok := buttonsOf(openapi.WorkflowStepSendButtons{Buttons: &button, Choosers: test.choosers, ExpiresInHours: &hours}, values, test.toOne)
		if ok != test.ok {
			t.Errorf("%s: ok = %v", name, ok)
			continue
		}
		if !ok {
			continue
		}
		if !slices.Equal(actions.Choosers, test.want) || (test.want == nil) != (actions.Choosers == nil) || actions.Hours != 2 ||
			len(actions.Buttons) != 1 || actions.Buttons[0].Style != openapi.ButtonPlain {
			t.Errorf("%s: actions = %+v, want choosers %v", name, actions, test.want)
		}
	}
	if _, ok := buttonsOf(openapi.WorkflowStepSendButtons{}, values, false); ok {
		t.Error("a step without buttons is sent")
	}
}

func fill(n byte, rest string) string {
	return `{"id":"` + id(n).String() + `","type":"form"` + rest + `}`
}

// A form checks its key and its form; in the first place of a workflow that starts by hand it opens at the start and
// sends nothing, anywhere else it sends a message as a step with buttons does (docs/specification.md 3.25).
func TestAFormStepIsChecked(t *testing.T) {
	fields := `,"title":"Trip","fields":[{"key":"where","label":"Where","type":"text"}]`
	channel := `,"to":{"kind":"run_channel"}`
	first := send(1, `,"text":"Hi"`+channel)
	for name, test := range map[string]struct {
		complete bool
		steps    []string
		want     []string
	}{
		"a draft without anything":      {false, []string{fill(1, "")}, nil},
		"a draft without options":       {false, []string{fill(1, `,"fields":[{"key":"","label":"","type":"select"}]`)}, nil},
		"at the start":                  {true, []string{fill(1, `,"key":"trip"`+fields)}, nil},
		"at the start without anything": {true, []string{fill(1, "")}, []string{"steps[0].key: required", "steps[0].title: required", "steps[0].fields: required"}},
		"later":                         {true, []string{first, fill(2, `,"key":"trip"`+fields+channel)}, nil},
		"later without a destination":   {true, []string{first, fill(2, `,"key":"trip"`+fields)}, []string{"steps[1].to: required"}},
		"later to whoever started":      {true, []string{first, fill(2, `,"key":"trip"`+fields+`,"to":{"kind":"variable","variable":"trigger.member"}`)}, nil},
		"later by whoever started":      {true, []string{first, fill(2, `,"key":"trip"`+fields+channel+`,"choosers":{"kind":"starter"}`)}, nil},
		"later with a label":            {true, []string{first, fill(2, `,"key":"trip"`+fields+channel+`,"buttonLabel":"Plan the trip"`)}, nil},
		"a label too long":              {false, []string{fill(1, `,"buttonLabel":"12345678901234567890123456789012345678901"`)}, []string{"steps[0].buttonLabel: too_long"}},
		"a time too long":               {false, []string{fill(1, `,"expiresInHours":721`)}, []string{"steps[0].expiresInHours: invalid"}},
		"a key no name":                 {false, []string{fill(1, `,"key":"Trip"`)}, []string{"steps[0].key: invalid"}},
		"the key of buttons":            {false, []string{ask(1, `,"key":"trip"`), fill(2, `,"key":"trip"`)}, []string{"steps[1].key: invalid"}},
		"a field named member":          {false, []string{fill(1, `,"fields":[{"key":"member","label":"Who","type":"member"}]`)}, []string{"steps[0].fields[0].key: invalid"}},
		"a field twice":                 {false, []string{fill(1, `,"fields":[{"key":"a","label":"A","type":"text"},{"key":"a","label":"B","type":"date"}]`)}, []string{"steps[0].fields[1].key: invalid"}},
		"a select with one option":      {true, []string{fill(1, `,"key":"trip","title":"Trip","fields":[{"key":"size","label":"Size","type":"select","options":["S"]}]`)}, []string{"steps[0].fields[0].options: too_short"}},
		"options of a date":             {false, []string{fill(1, `,"fields":[{"key":"day","label":"Day","type":"date","options":["S","M"]}]`)}, []string{"steps[0].fields[0].options: not_allowed"}},
		"an unknown type":               {false, []string{fill(1, `,"fields":[{"key":"a","label":"A","type":"colour"}]`)}, []string{"steps[0].fields[0].type: invalid"}},
	} {
		if _, got := read(t, test.complete, manual, test.steps...); !slices.Equal(got, test.want) {
			t.Errorf("%s: fields %q, want %q", name, got, test.want)
		}
	}
}

// A form first in a workflow that starts by itself sends its message like any later one, also as a reply in the thread
// of the trigger's message, which only a trigger with a message has; on a schedule nobody started the run.
func TestAFormFollowsItsTrigger(t *testing.T) {
	scheduled := `{"kind":"schedule","repeat":"daily","time":"09:00"}`
	hooked := `{"kind":"webhook","variables":[{"key":"room","type":"channel","required":true},{"key":"owner","type":"member","required":false}]}`
	form := `,"key":"trip","title":"Trip","fields":[{"key":"where","label":"Where","type":"text"}]`
	thread := fill(1, form+`,"to":{"kind":"thread"}`)
	hello := send(1, `,"text":"Hi","to":{"kind":"run_channel"}`)
	for name, test := range map[string]struct {
		trigger string
		steps   []string
		want    []string
	}{
		"in the thread of a message":        {posted, []string{thread}, nil},
		"in the thread of a reaction":       {reacted, []string{thread}, nil},
		"no thread when somebody joins":     {joined, []string{thread}, []string{"steps[0].to.kind: invalid"}},
		"no thread by hand":                 {manual, []string{hello, fill(2, form+`,"to":{"kind":"thread"}`)}, []string{"steps[1].to.kind: invalid"}},
		"first on a message needs a place":  {posted, []string{fill(1, form)}, []string{"steps[0].to: required"}},
		"filled in by whoever reacted":      {reacted, []string{fill(1, form+`,"to":{"kind":"thread"},"choosers":{"kind":"starter"}`)}, nil},
		"first on a schedule needs a place": {scheduled, []string{fill(1, form)}, []string{"steps[0].to: required"}},
		"on a schedule nobody started it": {scheduled, []string{fill(1, form+`,"to":{"kind":"run_channel"},"choosers":{"kind":"starter"}`)},
			[]string{"steps[0].choosers.kind: invalid"}},
		"first from a webhook needs a place": {hooked, []string{fill(1, form)}, []string{"steps[0].to: required"}},
		"from a webhook into its channel": {hooked, []string{fill(1, form+`,"to":{"kind":"variable","variable":"trigger.data.room"},"choosers":{"kind":"members","variables":["trigger.data.owner"]}`)},
			nil},
	} {
		made, got := read(t, true, test.trigger, test.steps...)
		if !slices.Equal(got, test.want) {
			t.Errorf("%s: fields %q, want %q", name, got, test.want)
		}
		if test.trigger != manual && len(made.steps) > 0 && made.steps[0].start {
			t.Errorf("%s: a form first in a workflow that starts by itself opens at a start", name)
		}
	}
}

// The steps after a form, and only those, read its answers, each with the type of its field, and who filled it in
// as a member. A message goes to a member or into a channel an answer names; a text names neither.
func TestTheVariablesOfAFormComeAfterIt(t *testing.T) {
	channel := `,"to":{"kind":"run_channel"}`
	fields := `,"title":"Trip","fields":[{"key":"where","label":"Where","type":"text"},{"key":"who","label":"Who","type":"member"},{"key":"room","label":"Room","type":"channel"},{"key":"day","label":"Day","type":"date"}]`
	_, got := read(t, true, manual,
		send(1, `,"text":"{{steps.trip.where}}"`+channel),
		fill(2, `,"key":"trip"`+fields+channel),
		send(3, `,"text":"{{steps.trip.member}} goes to {{steps.trip.where}} on {{steps.trip.day}} with {{steps.trip.who}} in {{steps.trip.room}}"`+channel),
		send(4, `,"text":"Hi","to":{"kind":"variable","variable":"steps.trip.who"}`),
		send(5, `,"text":"Hi","to":{"kind":"variable","variable":"steps.trip.room"}`),
		send(6, `,"text":"Hi","to":{"kind":"variable","variable":"steps.trip.where"}`),
		ask(7, `,"key":"ok","text":"Fine?","buttons":[{"label":"Yes"}]`+channel+`,"choosers":{"kind":"members","variables":["steps.trip.who","steps.trip.member"]}`),
		ask(8, `,"key":"no","text":"Fine?","buttons":[{"label":"Yes"}]`+channel+`,"choosers":{"kind":"members","variables":["steps.trip.room"]}`))
	want := []string{"steps[0].text: invalid", "steps[5].to.variable: invalid", "steps[7].choosers.variables[0]: invalid"}
	if !slices.Equal(got, want) {
		t.Errorf("fields %q, want %q", got, want)
	}
	// Whoever starts by hand fills in the form at the start: its answers are there for the first step after it.
	_, got = read(t, true, manual,
		fill(1, `,"key":"trip"`+fields),
		send(2, `,"text":"{{steps.trip.where}}","to":{"kind":"variable","variable":"steps.trip.room"}`))
	if got != nil {
		t.Errorf("after a form at the start: fields %q", got)
	}
}

// What a form leaves out is stored filled in, and reads back the same; at the start it sends nothing and names
// nobody who may fill it in.
func TestAFormStepIsStoredWithItsDefaults(t *testing.T) {
	made, problems := read(t, true, manual, fill(1, `,"key":"trip","title":" Trip ","fields":[{"key":"where","label":"Where","type":"text","required":true},{"key":"size","label":"Size","type":"select","options":[" S","M "]}]`))
	if problems != nil {
		t.Fatalf("fields %q", problems)
	}
	_, steps, err := made.stored()
	if err != nil {
		t.Fatal(err)
	}
	want := `[` + fill(1, `,"key":"trip","title":"Trip","intro":"","fields":[{"key":"where","label":"Where","hint":"","type":"text","required":true},{"key":"size","label":"Size","hint":"","type":"select","required":false,"options":["S","M"]}],"buttonLabel":"Open form","choosers":{"kind":"everyone"},"expiresInHours":168`) + `]`
	if !sameJSON(steps, []byte(want)) {
		t.Errorf("stored steps = %s, want %s", steps, want)
	}
	again, err := readStored([]byte(manual), steps)
	if err != nil || len(again.steps) != 1 || again.steps[0].kind != stepForm || !again.steps[0].start {
		t.Fatalf("read back: %+v, %v", again, err)
	}
	one := again.steps[0]
	if one.destination() != nil || one.choosers() != nil {
		t.Errorf("a form at the start sends to %v, filled in by %v", one.destination(), one.choosers())
	}
	if got := one.provides(); got["steps.trip.where"] != typeText || got["steps.trip.size"] != typeText || got["steps.trip.member"] != typeMember || len(got) != 3 {
		t.Errorf("variables provided = %v", got)
	}
	later, _ := read(t, false, manual, send(1, ""), fill(2, `,"to":{"kind":"run_channel"},"choosers":{"kind":"members","memberIds":["`+id(7).String()+`"]}`))
	if later.steps[1].start || later.steps[1].destination() == nil {
		t.Errorf("a form later is taken for one at the start")
	}
	if got := membersNamed(later.steps); !slices.Equal(got, []uuid.UUID{id(7)}) {
		t.Errorf("members named = %v, want the one who may fill it in", got)
	}
}

// The message of a form is its title and its introduction, which mention nobody, and one button that opens the
// form, as the step says or with the defaults.
func TestAFormIsSentAsTheRunHasIt(t *testing.T) {
	title, intro, key := "Trip <@channel>", "Where to?", "trip"
	fields := []openapi.FormField{{Key: "where", Label: "Where", Type: openapi.FormFieldText}}
	step := openapi.WorkflowStepForm{Key: &key, Title: &title, Intro: &intro, Fields: &fields}
	text, failure := formText(step)
	if failure != "" || text != `**Trip <\@channel>**`+"\n\nWhere to?" {
		t.Errorf("text = %q, %q", text, failure)
	}
	if text, _ := formText(openapi.WorkflowStepForm{Title: &title}); text != `**Trip <\@channel>**` {
		t.Errorf("text without an introduction = %q", text)
	}
	actions, ok := formOf(step, nil, false)
	if !ok || len(actions.Buttons) != 1 || actions.Buttons[0].Label != "Open form" || actions.Buttons[0].Style != openapi.ButtonPrimary ||
		actions.Hours != 168 || actions.Choosers != nil || actions.Form == nil || actions.Form.Title != title || len(actions.Form.Fields) != 1 {
		t.Errorf("actions = %+v, %v", actions, ok)
	}
	if _, ok := formOf(openapi.WorkflowStepForm{Title: &title}, nil, false); ok {
		t.Error("a form without fields is sent")
	}
	values := map[string]value{"steps.trip.who": {Type: typeMember, Value: id(1).String()}, "steps.trip.room": {Type: typeChannel, Value: id(2).String()}}
	who, room := "steps.trip.who", "steps.trip.room"
	if !directAtRun(openapi.WorkflowDestination{Kind: openapi.WorkflowDestinationKindVariable, Variable: &who}, values) ||
		directAtRun(openapi.WorkflowDestination{Kind: openapi.WorkflowDestinationKindVariable, Variable: &room}, values) {
		t.Error("a member from an answer gets no direct message, or a channel does")
	}
}

// The answers become the variables of the run: by the type of their field, an answer left empty empty and of its type,
// a checkbox not ticked "no"; who filled the form in beside them.
func TestTheAnswersBecomeVariables(t *testing.T) {
	key := "trip"
	fields := []openapi.FormField{
		{Key: "where", Type: openapi.FormFieldText}, {Key: "who", Type: openapi.FormFieldMember}, {Key: "room", Type: openapi.FormFieldChannel},
		{Key: "ok", Type: openapi.FormFieldCheckbox}, {Key: "day", Type: openapi.FormFieldDate}, {Key: "nobody", Type: openapi.FormFieldMember},
		{Key: "nowhere", Type: openapi.FormFieldChannel}, {Key: "nothing", Type: openapi.FormFieldText},
	}
	got := answerValues(openapi.WorkflowStepForm{Key: &key, Fields: &fields}, map[string]string{
		"where": "Rome", "who": id(1).String(), "room": id(2).String(), "day": "2026-12-24",
	}, id(3))
	want := map[string]value{
		"steps.trip.where":   {Type: typeText, Value: "Rome"},
		"steps.trip.who":     {Type: typeMember, Value: id(1).String()},
		"steps.trip.room":    {Type: typeChannel, Value: id(2).String()},
		"steps.trip.ok":      {Type: typeText, Value: "no"},
		"steps.trip.day":     {Type: typeText, Value: "2026-12-24"},
		"steps.trip.nobody":  {Type: typeMember, Value: ""},
		"steps.trip.nowhere": {Type: typeChannel, Value: ""},
		"steps.trip.nothing": {Type: typeText, Value: ""},
		"steps.trip.member":  {Type: typeMember, Value: id(3).String()},
	}
	if len(got) != len(want) {
		t.Fatalf("variables = %v", got)
	}
	for name, one := range want {
		if got[name] != one {
			t.Errorf("%s = %+v, want %+v", name, got[name], one)
		}
	}
	// A condition on an answer left empty holds it as none of those it names, as a member a call left out.
	named := id(1)
	for _, name := range []string{"steps.trip.nobody", "steps.trip.nowhere"} {
		isNot := openapi.WorkflowComparison{Operator: openapi.CompareIsNot, MemberId: &named, ConversationId: &named}
		if holds, ok := compare(isNot, got[name]); !ok || !holds {
			t.Errorf("%s is not somebody: holds %v, ok %v", name, holds, ok)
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
		"a text":                       {text("trigger.data.summary"), nil},
		"a member":                     {text("trigger.data.owner"), nil},
		"a member by address":          {text("trigger.data.committer"), nil},
		"a channel":                    {text("trigger.data.room"), nil},
		"the channel of the run":       {text("trigger.channel"), nil},
		"the time":                     {text("trigger.time"), nil},
		"the name of the workflow":     {text("workflow.name"), nil},
		"a key it does not declare":    {text("trigger.data.other"), []string{"steps[0].text: invalid"}},
		"nobody started it":            {text("trigger.member"), []string{"steps[0].text: invalid"}},
		"a direct message to a member": {to("trigger.data.owner"), nil},
		"a direct message by address":  {to("trigger.data.committer"), nil},
		"no direct message to a text":  {to("trigger.data.summary"), []string{"steps[0].to.variable: invalid"}},
		"a message into a channel":     {to("trigger.data.room"), nil},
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
