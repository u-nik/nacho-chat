package workflows

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// split is a step branch with its branches and the steps of otherwise, each already written as JSON.
func split(n byte, otherwise string, branches ...string) string {
	return `{"id":"` + id(n).String() + `","type":"branch","branches":[` + strings.Join(branches, ",") + `],"otherwise":[` + otherwise + `]}`
}

// way is a branch with its name, its comparisons and its steps, each already written as JSON.
func way(name, conditions, steps string) string {
	return `{"name":"` + name + `","conditions":[` + conditions + `],"steps":[` + steps + `]}`
}

// named is a comparison that holds when the workflow has a name.
const named = `{"variable":"workflow.name","operator":"is_not_empty"}`

// hello is a message into the run's channel, complete for publishing.
func hello(n byte) string {
	return send(n, `,"to":{"kind":"run_channel"},"text":"Hello"`)
}

// A branch step has 2 to 5 branches, each with a name of at most 40 characters and 1 to 5 comparisons, and an
// otherwise that may be empty (docs/specification.md 3.25).
func TestABranchIsChecked(t *testing.T) {
	long := strings.Repeat("a", MaxBranchNameLength+1)
	for name, test := range map[string]struct {
		complete bool
		step     string
		want     []string
	}{
		"a draft without branches":     {false, split(1, ""), nil},
		"a draft with an empty branch": {false, split(1, "", way("", "", "")), nil},
		"publishing two branches":      {true, split(1, "", way("Yes", named, hello(2)), way("No", named, "")), nil},
		"publishing without branches":  {true, split(1, ""), []string{"steps[0].branches: too_short"}},
		"publishing one branch":        {true, split(1, hello(3), way("Yes", named, hello(2))), []string{"steps[0].branches: too_short"}},
		"six branches": {
			false, split(1, "", way("1", "", ""), way("2", "", ""), way("3", "", ""), way("4", "", ""), way("5", "", ""), way("6", "", "")),
			[]string{"steps[0].branches: too_long"},
		},
		"publishing a branch without a name or comparisons": {
			true, split(1, "", way(" ", "", ""), way("No", named, "")),
			[]string{"steps[0].branches[0].name: required", "steps[0].branches[0].conditions: required"},
		},
		"a name too long":     {false, split(1, "", way(long, "", "")), []string{"steps[0].branches[0].name: too_long"}},
		"a name of two lines": {false, split(1, "", way(`a\nb`, "", "")), []string{"steps[0].branches[0].name: invalid"}},
		"six comparisons": {
			false, split(1, "", way("Yes", strings.Repeat(named+",", 5)+named, "")),
			[]string{"steps[0].branches[0].conditions: too_long"},
		},
		"a comparison checked as in a condition": {
			true, split(1, "", way("Yes", `{"variable":"trigger.member","operator":"contains","value":"x"}`, ""), way("No", named, "")),
			[]string{"steps[0].branches[0].conditions[0].operator: invalid"},
		},
		"the steps of a branch and of otherwise checked by their path": {
			true, split(1, send(3, ""), way("Yes", named, send(2, "")), way("No", named, "")),
			[]string{
				"steps[0].branches[0].steps[0].text: required", "steps[0].branches[0].steps[0].to: required",
				"steps[0].otherwise[0].text: required", "steps[0].otherwise[0].to: required",
			},
		},
	} {
		if _, got := read(t, test.complete, manual, test.step); !slices.Equal(got, test.want) {
			t.Errorf("%s: fields %q, want %q", name, got, test.want)
		}
	}
}

// A branch may hold one more branch step, and that one none: a third level is refused, also in a draft.
func TestBranchesNestOneLevelDeep(t *testing.T) {
	inner := split(3, hello(5), way("Inner", named, hello(4)), way("Other", named, ""))
	two := split(1, "", way("Outer", named, inner), way("No", named, ""))
	if _, got := read(t, true, manual, two); got != nil {
		t.Errorf("two levels: fields %q", got)
	}
	deepest := split(6, "", way("Deepest", "", ""))
	three := split(1, "", way("Outer", "", split(3, deepest)))
	if _, got := read(t, false, manual, three); !slices.Equal(got, []string{"steps[0].branches[0].steps[0].otherwise[0].type: invalid"}) {
		t.Errorf("three levels: fields %q", got)
	}
	// In otherwise as well.
	three = split(1, split(3, "", way("Inner", "", deepest)))
	if _, got := read(t, false, manual, three); !slices.Equal(got, []string{"steps[0].otherwise[0].branches[0].steps[0].type: invalid"}) {
		t.Errorf("three levels through otherwise: fields %q", got)
	}
}

// The 50 steps of a workflow count every step in every list, the branch steps themselves included.
func TestEveryStepOfTheTreeCountsTowardTheLimit(t *testing.T) {
	// One branch step, and 49 messages spread over its branches and otherwise.
	var inside, rest []string
	for i := range 30 {
		inside = append(inside, send(byte(10+i), ""))
	}
	for i := range MaxStepsPerWorkflow - 1 - 30 {
		rest = append(rest, send(byte(100+i), ""))
	}
	fifty := split(1, strings.Join(rest, ","), way("A", "", strings.Join(inside, ",")))
	if _, got := read(t, false, manual, fifty); got != nil {
		t.Errorf("%d steps: fields %q", MaxStepsPerWorkflow, got)
	}
	rest = append(rest, send(200, ""))
	over := split(1, strings.Join(rest, ","), way("A", "", strings.Join(inside, ",")))
	if _, got := read(t, false, manual, over); !slices.Equal(got, []string{"steps: too_long"}) {
		t.Errorf("%d steps: fields %q, want steps: too_long", MaxStepsPerWorkflow+1, got)
	}
}

// A step sees the variables of the trigger and of the steps that certainly ran before it: what a step inside a branch
// provides is available after it in its own list and inside the lists it holds, never after the branch step.
func TestWhatABranchProvidesStaysInsideIt(t *testing.T) {
	buttons := ask(2, `,"key":"inner","to":{"kind":"run_channel"},"text":"Pick","buttons":[{"label":"A"}]`)
	uses := func(n byte) string {
		return send(n, `,"to":{"kind":"run_channel"},"text":"{{steps.inner.button}}"`)
	}
	compares := `{"variable":"steps.inner.button","operator":"equals","value":"A"}`
	for name, test := range map[string]struct {
		steps []string
		want  []string
	}{
		"after it in its own list": {[]string{split(1, "", way("Yes", named, buttons+","+uses(3)), way("No", named, ""))}, nil},
		"in a branch step inside it": {
			[]string{split(1, "", way("Yes", named, buttons+","+split(3, "", way("Inner", compares, uses(4)), way("Other", named, ""))), way("No", named, ""))},
			nil,
		},
		"after the branch step": {
			[]string{split(1, "", way("Yes", named, buttons), way("No", named, "")), uses(3)},
			[]string{"steps[1].text: invalid"},
		},
		"in another branch": {
			[]string{split(1, "", way("Yes", named, buttons), way("No", named, uses(3)))},
			[]string{"steps[0].branches[1].steps[0].text: invalid"},
		},
		"in otherwise": {
			[]string{split(1, uses(3), way("Yes", named, buttons), way("No", named, ""))},
			[]string{"steps[0].otherwise[0].text: invalid"},
		},
		"in the comparisons of the branch step holding it": {
			[]string{split(1, "", way("Yes", named, buttons), way("No", compares, ""))},
			[]string{"steps[0].branches[1].conditions[0].variable: invalid"},
		},
		"before the branch step, everywhere inside it": {
			[]string{buttons, split(1, uses(3), way("Yes", compares, uses(4)), way("No", named, uses(5)))},
			nil,
		},
	} {
		if _, got := read(t, true, manual, test.steps...); !slices.Equal(got, test.want) {
			t.Errorf("%s: fields %q, want %q", name, got, test.want)
		}
	}
}

// IDs and keys are unique in the whole tree, not only in one list.
func TestIDsAndKeysAreUniqueInTheWholeTree(t *testing.T) {
	keyed := func(n byte) string {
		return ask(n, `,"key":"same","to":{"kind":"run_channel"},"text":"Pick","buttons":[{"label":"A"}]`)
	}
	if _, got := read(t, false, manual, hello(2), split(1, hello(2), way("A", "", ""))); !slices.Equal(got, []string{"steps[1].otherwise[0].id: invalid"}) {
		t.Errorf("an ID twice: fields %q", got)
	}
	if _, got := read(t, false, manual, split(1, keyed(3), way("A", "", keyed(2)))); !slices.Equal(got, []string{"steps[0].otherwise[0].key: invalid"}) {
		t.Errorf("a key twice: fields %q", got)
	}
}

// What is stored is what was checked, with the steps inside the branches, and reads back the same.
func TestABranchIsStoredAsItWasChecked(t *testing.T) {
	made, problems := read(t, true, manual,
		split(1, hello(4), way("  Yes  ", named, hello(2)+","+split(3, "", way("Inner", named, ""), way("Other", named, ""))), way("No", named, "")))
	if problems != nil {
		t.Fatal(problems)
	}
	trigger, steps, err := made.stored()
	if err != nil {
		t.Fatal(err)
	}
	again, err := readStored(trigger, steps)
	if err != nil {
		t.Fatal(err)
	}
	_, twice, err := again.stored()
	if err != nil {
		t.Fatal(err)
	}
	if string(steps) != string(twice) {
		t.Errorf("stored %s, read back as %s", steps, twice)
	}
	var list []map[string]any
	if err := json.Unmarshal(steps, &list); err != nil {
		t.Fatal(err)
	}
	branches, _ := list[0]["branches"].([]any)
	first, _ := branches[0].(map[string]any)
	if first["name"] != "Yes" {
		t.Errorf("the name is stored as %q, want it without the space around it", first["name"])
	}
	if got := len(all(again.steps)); got != 4 {
		t.Errorf("the tree read back has %d steps, want 4", got)
	}
	if inner, ok := find(again.steps, id(3)); !ok || inner.kind != stepBranch || len(inner.branches) != 3 {
		t.Errorf("the inner branch step is not read back with its lists: %+v", inner)
	}
}

// After a branch step the run goes into the way it took, and behind the last step of a way, also of an empty one, on
// with the step that follows the branch step; out of a nested branch, that is the step after the outer one.
func TestTheStepAfterABranchFollowsTheWayItTook(t *testing.T) {
	//	1
	//	2 branch ─ A: [3, 4 branch ─ A: [5], otherwise: []], B: [], otherwise: [6]
	//	7
	inner := step{id: id(4), kind: stepBranch, split: openapi.WorkflowStepBranch{Branches: []openapi.WorkflowBranch{{Name: "A"}}}, branches: [][]step{{plain(5)}, nil}}
	outer := step{
		id: id(2), kind: stepBranch, split: openapi.WorkflowStepBranch{Branches: []openapi.WorkflowBranch{{Name: "A"}, {Name: "B"}}},
		branches: [][]step{{plain(3), inner}, nil, {plain(6)}},
	}
	tree := []step{plain(1), outer, plain(7)}
	first, second := 0, 1
	other := otherwise
	for name, test := range map[string]struct {
		from  step
		taken *int
		want  byte
	}{
		"into the first branch":         {outer, &first, 3},
		"into an empty branch":          {outer, &second, 7},
		"into otherwise":                {outer, &other, 6},
		"into a nested branch":          {inner, &first, 5},
		"into a nested empty otherwise": {inner, &other, 7},
		"a step that is no branch":      {plain(3), nil, 4},
		"out of a nested branch":        {plain(5), nil, 7},
		"out of otherwise":              {plain(6), nil, 7},
	} {
		if got, more := dueAfter(tree, test.from, test.taken); !more || got != id(test.want) {
			t.Errorf("%s: comes %v (more %v), want step %d", name, got, more, test.want)
		}
	}
	// A branch step at the end of the workflow ends the run behind an empty way.
	if got, more := dueAfter([]step{outer}, outer, &second); more {
		t.Errorf("after an empty way at the end comes %v", got)
	}
}

// The first branch whose comparisons all hold runs, in their order; a later one that holds as well does not; if
// none holds, otherwise runs. A comparison its value does not fit fails the run.
func TestTheFirstBranchThatHoldsIsTaken(t *testing.T) {
	button := func(label string) string {
		return `{"variable":"steps.choice.button","operator":"equals","value":"` + label + `"}`
	}
	made, problems := read(t, true, manual,
		ask(9, `,"key":"choice","to":{"kind":"run_channel"},"text":"Pick","buttons":[{"label":"Approve"},{"label":"Decline"}]`),
		split(1, "", way("Approve", button("approve"), ""), way("Also approve", button("Approve"), ""), way("Decline", button("decline"), "")))
	if problems != nil {
		t.Fatal(problems)
	}
	service := &Service{}
	for label, want := range map[string]int{"Approve": 0, "Decline": 2, "Something else": otherwise} {
		values := map[string]value{"steps.choice.button": {Type: typeText, Value: label}}
		done, err := service.branchStep(context.Background(), uuid.Nil, due{step: made.steps[1], values: values})
		if err != nil || done.failure != "" || done.way == nil || *done.way != want {
			t.Errorf("%s: took %v (failure %q, error %v), want %d", label, done.way, done.failure, err, want)
		}
	}
	// A value the comparison does not fit is invalid, as in a condition.
	values := map[string]value{"steps.choice.button": {Type: typeMember, Value: uuid.NewString()}}
	if done, _ := service.branchStep(context.Background(), uuid.Nil, due{step: made.steps[1], values: values}); done.failure != openapi.WorkflowRunFailureInvalid {
		t.Errorf("a member compared as a text: %+v, want invalid", done)
	}
	// Only up to the branch that holds: a later comparison its value would not fit is not compared.
	made, problems = read(t, true, manual,
		split(1, "", way("Named", named, ""), way("Member", `{"variable":"trigger.member","operator":"is","memberId":"`+id(7).String()+`"}`, "")))
	if problems != nil {
		t.Fatal(problems)
	}
	values = map[string]value{"workflow.name": {Type: typeText, Value: "Requests"}, "trigger.member": {Type: typeText, Value: "no member"}}
	if done, _ := service.branchStep(context.Background(), uuid.Nil, due{step: made.steps[0], values: values}); done.way == nil || *done.way != 0 {
		t.Errorf("the first branch holds: %+v", done)
	}
}

// The history names the way a run took: the branch by its position and the name it had, or otherwise.
func TestTheHistoryNamesTheWay(t *testing.T) {
	name := "No"
	if got := wayOf(1, &name); got.Kind != openapi.RunBranchTaken || got.Index == nil || *got.Index != 1 || got.Name == nil || *got.Name != "No" {
		t.Errorf("the second branch is named %+v", got)
	}
	if got := wayOf(otherwise, nil); got.Kind != openapi.RunBranchOtherwise || got.Index != nil || got.Name != nil {
		t.Errorf("otherwise is named %+v", got)
	}
}

// The members and channels the comparisons of a branch name are checked at publishing like those of a condition,
// each at its path.
func TestTheComparisonsOfABranchNameMembersAndChannels(t *testing.T) {
	member, channel := id(7), id(8)
	compares := `{"variable":"trigger.member","operator":"is","memberId":"` + member.String() + `"},` +
		`{"variable":"trigger.channel","operator":"is","conversationId":"` + channel.String() + `"}`
	made, problems := read(t, true, manual, hello(2), split(1, "", way("A", named, ""), way("B", compares, "")))
	if problems != nil {
		t.Fatal(problems)
	}
	if got := membersNamed(made.steps); !slices.Equal(got, []uuid.UUID{member}) {
		t.Errorf("members named %v", got)
	}
	if got := channelsCompared(made.steps); !slices.Equal(got, []uuid.UUID{channel}) {
		t.Errorf("channels compared %v", got)
	}
	var paths []string
	walk(made.steps, "steps", func(_ step, at string) { paths = append(paths, at) })
	if want := []string{"steps[0]", "steps[1]"}; !slices.Equal(paths, want) {
		t.Errorf("walked %q, want %q", paths, want)
	}
	nested, problems := read(t, false, manual, split(1, hello(3), way("A", "", hello(2)), way("B", "", "")))
	if problems != nil {
		t.Fatal(problems)
	}
	paths = nil
	walk(nested.steps, "steps", func(_ step, at string) { paths = append(paths, at) })
	if want := []string{"steps[0]", "steps[0].branches[0].steps[0]", "steps[0].otherwise[0]"}; !slices.Equal(paths, want) {
		t.Errorf("walked %q, want %q", paths, want)
	}
}

// A web request step inside a branch counts toward the web requests of the workflow, and what a list says about the
// calls of a workflow (the hosts, whether it sends the text of a message, whether it runs with outbound integrations
// off) finds it there.
func TestAWebRequestInsideABranchCounts(t *testing.T) {
	var calls []string
	for i := range MaxWebRequestStepsPerWorkflow {
		calls = append(calls, call(byte(10+i), ""))
	}
	six := split(1, call(30, ""), way("A", named, strings.Join(calls, ",")))
	if _, got := read(t, false, manual, six); !slices.Equal(got, []string{"steps: too_long"}) {
		t.Errorf("%d web requests in a branch and otherwise: fields %q, want steps: too_long", MaxWebRequestStepsPerWorkflow+1, got)
	}
	inside := split(1,
		call(30, `,"url":"https://other.example/x","data":[{"key":"m","text":"{{trigger.message.text}}"}]`),
		way("A", named, call(10, `,"url":"https://hooks.example/x"`)),
	)
	found := requestsOf([]byte("[" + inside + "]"))
	if got := hostsCalled(found); !slices.Equal(got, []string{"hooks.example", "other.example"}) {
		t.Errorf("hosts called from inside a step branch = %q", got)
	}
	if !sendsMessageText(found) {
		t.Error("a call in otherwise that sends the text of a message is not found")
	}
}

// A form inside a branch sends its message, also as the first step of a branch of a workflow that starts by hand: only
// the first step of the workflow opens when a person starts it. The steps after it in its branch read its answers, and
// the engine finds its type in the tree (docs/specification.md 3.25).
func TestAFormInsideABranchSendsItsMessage(t *testing.T) {
	form := `,"key":"trip","title":"Trip","fields":[{"key":"where","label":"Where","type":"text"}]`
	_, got := read(t, true, manual, split(1, "", way("Yes", named, fill(2, form)), way("No", named, "")))
	if want := []string{"steps[0].branches[0].steps[0].to: required"}; !slices.Equal(got, want) {
		t.Errorf("a form first in a branch without a place: fields %q, want %q", got, want)
	}
	uses := send(3, `,"to":{"kind":"run_channel"},"text":"{{steps.trip.where}}"`)
	tree := split(1, "", way("Yes", named, fill(2, form+`,"to":{"kind":"run_channel"}`)+","+uses), way("No", named, ""))
	made, got := read(t, true, manual, tree)
	if len(got) != 0 {
		t.Fatalf("a form that sends its message in a branch: fields %q", got)
	}
	if inner := made.steps[0].way(0)[0]; inner.kind != stepForm || inner.start {
		t.Errorf("the form first in a branch is %q, start %v; want a form that sends its message", inner.kind, inner.start)
	}
	if kind := stepTypeAt([]byte(`[`+tree+`]`), id(2)); kind != stepForm {
		t.Errorf("the type of the form in a branch reads %q, want form", kind)
	}
}
