package workflows

import (
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// An email address is checked for its form only: one @ with something before and after it, and no character that
// cannot be seen, which the database would refuse or that would make one address look like another.
func TestTheFormOfAnEmailAddress(t *testing.T) {
	for address, want := range map[string]bool{
		"ada@example.com":       true,
		"Ada@Example.COM":       true,
		"a@b":                   true,
		"ada.example.com":       false,
		"@example.com":          false,
		"ada@":                  false,
		"ada@b@example.com":     false,
		"":                      false,
		"a\x00@example.com":     false,
		"a\a@example.com":       false,
		"ada@exa mple.com":      false,
		"ada@exa\u200bmple.com": false,
		"ada\ufe0f@example.com": false,
	} {
		if got := emailForm(address); got != want {
			t.Errorf("emailForm(%q) = %v, want %v", address, got, want)
		}
	}
}

// A step that needs a member the call left out fails the run with invalid_input, not as a step nobody can execute:
// a direct message to it, buttons it may choose, adding it to a channel. A member handed over or named by the step
// is none of that.
func TestAStepThatNeedsAMemberLeftOut(t *testing.T) {
	variable := "trigger.data.owner"
	empty := map[string]value{variable: {Type: typeMember}}
	given := map[string]value{variable: {Type: typeMember, Value: ada}}
	toVariable := &openapi.WorkflowDestination{Kind: openapi.WorkflowDestinationKindVariable, Variable: &variable}
	toChannel := &openapi.WorkflowDestination{Kind: openapi.WorkflowDestinationKindRunChannel}
	members := &openapi.WorkflowChoosers{Kind: openapi.ChoosersMembers, Variables: &[]string{variable}}
	for name, test := range map[string]struct {
		step step
		want bool
	}{
		"a direct message": {step{kind: stepSendMessage, send: openapi.WorkflowStepSendMessage{To: toVariable}}, true},
		"buttons to it":    {step{kind: stepSendButtons, ask: openapi.WorkflowStepSendButtons{To: toVariable}}, true},
		"a chooser":        {step{kind: stepSendButtons, ask: openapi.WorkflowStepSendButtons{To: toChannel, Choosers: members}}, true},
		"a chooser of another kind": {step{kind: stepSendButtons, ask: openapi.WorkflowStepSendButtons{
			To: toChannel, Choosers: &openapi.WorkflowChoosers{Kind: openapi.ChoosersEveryone, Variables: &[]string{variable}},
		}}, false},
		"adding it": {step{kind: stepAddToChannel, add: openapi.WorkflowStepAddToChannel{
			Member: &openapi.WorkflowStepMember{Kind: openapi.StepMemberVariable, Variable: &variable},
		}}, true},
		"a message to the channel": {step{kind: stepSendMessage, send: openapi.WorkflowStepSendMessage{To: toChannel}}, false},
		"a member the step names": {step{kind: stepSendMessage, send: openapi.WorkflowStepSendMessage{
			To: &openapi.WorkflowDestination{Kind: openapi.WorkflowDestinationKindMember},
		}}, false},
	} {
		if got := left(test.step, empty); got != test.want {
			t.Errorf("%s, left out: left = %v, want %v", name, got, test.want)
		}
		if left(test.step, given) {
			t.Errorf("%s, handed over: counts as left out", name)
		}
	}
}

// A channel a call left out fails a message into it as a member does, and so does a chooser of a form; an answer of a
// form left empty comes from no call, so such a step fails with invalid instead.
func TestWhatACallLeftOutAndWhatAFormLeftEmpty(t *testing.T) {
	room, owner, answer := "trigger.data.room", "trigger.data.owner", "steps.ask.who"
	values := map[string]value{room: {Type: typeChannel}, owner: {Type: typeMember}, answer: {Type: typeMember}}
	to := func(name string) *openapi.WorkflowDestination {
		return &openapi.WorkflowDestination{Kind: openapi.WorkflowDestinationKindVariable, Variable: &name}
	}
	toChannel := &openapi.WorkflowDestination{Kind: openapi.WorkflowDestinationKindRunChannel}
	chosenBy := func(name string) *openapi.WorkflowChoosers {
		return &openapi.WorkflowChoosers{Kind: openapi.ChoosersMembers, Variables: &[]string{name}}
	}
	for name, test := range map[string]struct {
		step step
		want bool
	}{
		"a message into a channel left out": {step{kind: stepSendMessage, send: openapi.WorkflowStepSendMessage{To: to(room)}}, true},
		"a form to a member left out":       {step{kind: stepForm, form: openapi.WorkflowStepForm{To: to(owner)}}, true},
		"a form a member left out fills in": {step{kind: stepForm, form: openapi.WorkflowStepForm{To: toChannel, Choosers: chosenBy(owner)}}, true},
		"a message to an answer left empty": {step{kind: stepSendMessage, send: openapi.WorkflowStepSendMessage{To: to(answer)}}, false},
		"buttons an answer left empty chooses": {step{kind: stepSendButtons, ask: openapi.WorkflowStepSendButtons{
			To: toChannel, Choosers: chosenBy(answer),
		}}, false},
		"adding an answer left empty": {step{kind: stepAddToChannel, add: openapi.WorkflowStepAddToChannel{
			Member: &openapi.WorkflowStepMember{Kind: openapi.StepMemberVariable, Variable: &answer},
		}}, false},
	} {
		if got := left(test.step, values); got != test.want {
			t.Errorf("%s: left = %v, want %v", name, got, test.want)
		}
	}
}

// A comparison of a member or a channel a call left out holds it as none of those the step names.
func TestAComparisonWithAMemberLeftOut(t *testing.T) {
	named := id(1)
	for _, held := range []value{{Type: typeMember}, {Type: typeChannel}} {
		is := openapi.WorkflowComparison{Operator: openapi.CompareIs, MemberId: &named, ConversationId: &named}
		if holds, ok := compare(is, held); !ok || holds {
			t.Errorf("%s left out is the one named: %v, %v", held.Type, holds, ok)
		}
		isNot := openapi.WorkflowComparison{Operator: openapi.CompareIsNot, MemberId: &named, ConversationId: &named}
		if holds, ok := compare(isNot, held); !ok || !holds {
			t.Errorf("%s left out is not 'not the one named': %v, %v", held.Type, holds, ok)
		}
	}
}
