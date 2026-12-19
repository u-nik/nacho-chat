package workflows

import (
	"slices"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func comparison(operator openapi.WorkflowComparisonOperator, text string) openapi.WorkflowComparison {
	return openapi.WorkflowComparison{Variable: "trigger.message.text", Operator: operator, Value: &text}
}

// Each comparison of a text, without regard to case, also with an empty value (docs/specification.md 3.25).
func TestEveryComparisonOfAText(t *testing.T) {
	text := func(s string) value { return value{Type: typeText, Value: s} }
	for _, test := range []struct {
		operator openapi.WorkflowComparisonOperator
		with     string
		held     string
		want     bool
	}{
		{openapi.CompareEquals, "Urgent", "URGENT", true},
		{openapi.CompareEquals, "urgent", "urgent!", false},
		{openapi.CompareEquals, "urgent", "", false},
		{openapi.CompareNotEquals, "Urgent", "uRGENT", false},
		{openapi.CompareNotEquals, "urgent", "later", true},
		{openapi.CompareNotEquals, "urgent", "", true},
		{openapi.CompareContains, "BUG", "found a bug today", true},
		{openapi.CompareContains, "bug", "debugging", true},
		{openapi.CompareContains, "bug", "feature", false},
		{openapi.CompareContains, "bug", "", false},
		{openapi.CompareNotContains, "Bug", "a BUG", false},
		{openapi.CompareNotContains, "bug", "all fine", true},
		{openapi.CompareNotContains, "bug", "", true},
		{openapi.CompareStartsWith, "request:", "Request: a laptop", true},
		{openapi.CompareStartsWith, "request:", "my request: a laptop", false},
		{openapi.CompareStartsWith, "request:", "", false},
		{openapi.CompareEndsWith, "?", "Can somebody help?", true},
		{openapi.CompareEndsWith, "HELP", "please help", true},
		{openapi.CompareEndsWith, "help", "help me", false},
		{openapi.CompareEndsWith, "help", "", false},
		// The text of the run is compared without the space around it, as the value of the step is stored.
		{openapi.CompareStartsWith, "request:", "    Request: an indented first line", true},
		{openapi.CompareEquals, "urgent", "  Urgent \n", true},
		{openapi.CompareEndsWith, "help", "please help  ", true},
		// The case of Greek and of the micro sign folds as it does for the keywords of a trigger.
		{openapi.CompareEquals, "ΟΔΟΣ", "οδος", true},
		{openapi.CompareContains, "µ", "Μ", true},
	} {
		got, ok := compare(comparison(test.operator, test.with), text(test.held))
		if !ok || got != test.want {
			t.Errorf("%q %s %q = %v (ok %v), want %v", test.held, test.operator, test.with, got, ok, test.want)
		}
	}
	for held, want := range map[string]bool{"": true, "   ": true, "x": false, " x ": false} {
		empty := openapi.WorkflowComparison{Variable: "trigger.message.text", Operator: openapi.CompareIsEmpty}
		if got, ok := compare(empty, text(held)); !ok || got != want {
			t.Errorf("%q is empty = %v (ok %v), want %v", held, got, ok, want)
		}
		empty.Operator = openapi.CompareIsNotEmpty
		if got, ok := compare(empty, text(held)); !ok || got == want {
			t.Errorf("%q is not empty = %v (ok %v), want %v", held, got, ok, !want)
		}
	}
}

// A member and a channel are compared by who or which they are.
func TestEveryComparisonOfAMemberAndAChannel(t *testing.T) {
	lead, other := uuid.New(), uuid.New()
	member := func(id uuid.UUID) value { return value{Type: typeMember, Value: id.String()} }
	channel := func(id uuid.UUID) value { return value{Type: typeChannel, Value: id.String()} }
	is := openapi.WorkflowComparison{Variable: "trigger.member", Operator: openapi.CompareIs, MemberId: &lead}
	isNot := openapi.WorkflowComparison{Variable: "trigger.member", Operator: openapi.CompareIsNot, MemberId: &lead}
	for _, test := range []struct {
		comparison openapi.WorkflowComparison
		held       value
		want       bool
	}{
		{is, member(lead), true},
		{is, member(other), false},
		{isNot, member(lead), false},
		{isNot, member(other), true},
		{openapi.WorkflowComparison{Variable: "trigger.channel", Operator: openapi.CompareIs, ConversationId: &lead}, channel(lead), true},
		{openapi.WorkflowComparison{Variable: "trigger.channel", Operator: openapi.CompareIs, ConversationId: &lead}, channel(other), false},
		{openapi.WorkflowComparison{Variable: "trigger.channel", Operator: openapi.CompareIsNot, ConversationId: &lead}, channel(lead), false},
		{openapi.WorkflowComparison{Variable: "trigger.channel", Operator: openapi.CompareIsNot, ConversationId: &lead}, channel(other), true},
	} {
		if got, ok := compare(test.comparison, test.held); !ok || got != test.want {
			t.Errorf("%s %s = %v (ok %v), want %v", test.held.Type, test.comparison.Operator, got, ok, test.want)
		}
	}
}

// A comparison the value of the run does not fit cannot be made: the step is invalid, it does not just stop.
func TestAComparisonTheValueDoesNotFitIsNoAnswer(t *testing.T) {
	someone := uuid.New()
	for name, test := range map[string]struct {
		comparison openapi.WorkflowComparison
		held       value
	}{
		"a text compared as a member":    {openapi.WorkflowComparison{Operator: openapi.CompareIs, MemberId: &someone}, value{Type: typeText, Value: someone.String()}},
		"a member compared as a text":    {comparison(openapi.CompareEquals, "ada"), value{Type: typeMember, Value: someone.String()}},
		"a time":                         {comparison(openapi.CompareIsEmpty, ""), value{Type: typeTime, Value: "2026-12-17T10:00:00Z"}},
		"a member compared as a channel": {openapi.WorkflowComparison{Operator: openapi.CompareIs, ConversationId: &someone}, value{Type: typeMember, Value: someone.String()}},
		"a member that is no ID":         {openapi.WorkflowComparison{Operator: openapi.CompareIs, MemberId: &someone}, value{Type: typeMember, Value: "ada"}},
		"a text without its value":       {openapi.WorkflowComparison{Operator: openapi.CompareContains}, value{Type: typeText, Value: "x"}},
		"an unknown comparison":          {openapi.WorkflowComparison{Operator: "matches"}, value{Type: typeText, Value: "x"}},
	} {
		if _, ok := compare(test.comparison, test.held); ok {
			t.Errorf("%s: compared", name)
		}
	}
}

func condition(n byte, conditions string) string {
	return `{"id":"` + id(n).String() + `","type":"condition","conditions":[` + conditions + `]}`
}

// A condition holds 1 to 5 comparisons; the type of the variable decides which comparisons and values it takes.
func TestAConditionIsChecked(t *testing.T) {
	member, channel := id(7).String(), id(8).String()
	for name, test := range map[string]struct {
		complete bool
		trigger  string
		steps    []string
		want     []string
	}{
		"a draft without comparisons": {false, manual, []string{condition(1, "")}, nil},
		"a draft with an empty row":   {false, manual, []string{condition(1, `{"variable":"","operator":"equals"}`)}, nil},
		"a draft with a variable still unknown": {
			false, manual, []string{condition(1, `{"variable":"steps.form.answer","operator":"contains","value":"x"}`)}, nil,
		},
		"publishing without comparisons": {true, manual, []string{condition(1, "")}, []string{"steps[0].conditions: required"}},
		"six comparisons": {
			false, manual, []string{condition(1, `{"variable":"workflow.name","operator":"is_empty"},{"variable":"workflow.name","operator":"is_empty"},{"variable":"workflow.name","operator":"is_empty"},{"variable":"workflow.name","operator":"is_empty"},{"variable":"workflow.name","operator":"is_empty"},{"variable":"workflow.name","operator":"is_empty"}`)},
			[]string{"steps[0].conditions: too_long"},
		},
		"every type with its own comparison": {
			true, posted, []string{condition(1,
				`{"variable":"trigger.message.text","operator":"contains","value":" urgent "},`+
					`{"variable":"trigger.member","operator":"is","memberId":"`+member+`"},`+
					`{"variable":"trigger.channel","operator":"is_not","conversationId":"`+channel+`"},`+
					`{"variable":"workflow.name","operator":"is_not_empty"}`)},
			nil,
		},
		"an unknown comparison": {false, manual, []string{condition(1, `{"variable":"workflow.name","operator":"matches","value":"x"}`)}, []string{"steps[0].conditions[0].operator: invalid"}},
		"a comparison the type does not have": {
			true, manual, []string{condition(1, `{"variable":"trigger.member","operator":"contains","value":"ada"},{"variable":"workflow.name","operator":"is","memberId":"`+member+`"}`)},
			[]string{"steps[0].conditions[0].operator: invalid", "steps[0].conditions[1].operator: invalid", "steps[0].conditions[1].memberId: not_allowed"},
		},
		"a time is compared with nothing": {true, manual, []string{condition(1, `{"variable":"trigger.time","operator":"is_empty"}`)}, []string{"steps[0].conditions[0].variable: invalid"}},
		"a variable that is not available": {
			true, manual, []string{condition(1, `{"variable":"trigger.message.text","operator":"is_empty"}`)},
			[]string{"steps[0].conditions[0].variable: invalid"},
		},
		"what a comparison takes is missing": {
			true, manual, []string{condition(1, `{"variable":"","operator":"equals"},{"variable":"workflow.name","operator":"equals"},{"variable":"trigger.member","operator":"is"},{"variable":"trigger.channel","operator":"is_not"}`)},
			[]string{"steps[0].conditions[0].variable: required", "steps[0].conditions[0].value: required", "steps[0].conditions[1].value: required", "steps[0].conditions[2].memberId: required", "steps[0].conditions[3].conversationId: required"},
		},
		"what a comparison does not take": {
			false, manual, []string{condition(1, `{"variable":"workflow.name","operator":"is_empty","value":"x"},{"variable":"trigger.member","operator":"is","memberId":"`+member+`","value":"x"},{"variable":"trigger.member","operator":"is","conversationId":"`+channel+`"},{"variable":"workflow.name","operator":"equals","value":"x","memberId":"`+member+`"}`)},
			[]string{"steps[0].conditions[0].value: not_allowed", "steps[0].conditions[1].value: not_allowed", "steps[0].conditions[2].conversationId: not_allowed", "steps[0].conditions[3].memberId: not_allowed"},
		},
		"a value on two lines or too long": {
			false, manual, []string{condition(1, `{"variable":"workflow.name","operator":"equals","value":"a\nb"},{"variable":"workflow.name","operator":"equals","value":"`+longText(MaxComparisonValueLength+1)+`"}`)},
			[]string{"steps[0].conditions[0].value: invalid", "steps[0].conditions[1].value: too_long"},
		},
		"a variable spelled wrong": {false, manual, []string{condition(1, `{"variable":"Trigger.member","operator":"is"}`)}, []string{"steps[0].conditions[0].variable: invalid"}},
		"the variable of a step before": {
			true, manual, []string{ask(1, `,"key":"answer","to":{"kind":"run_channel"},"text":"Yes?","buttons":[{"label":"Yes"}]`), condition(2, `{"variable":"steps.answer.button","operator":"equals","value":"yes"},{"variable":"steps.answer.member","operator":"is_not","memberId":"`+member+`"}`)},
			nil,
		},
	} {
		if _, got := read(t, test.complete, test.trigger, test.steps...); !slices.Equal(got, test.want) {
			t.Errorf("%s: fields %q, want %q", name, got, test.want)
		}
	}
	// What is stored: the value without the space around it, and only what the comparison takes.
	made, problems := read(t, false, manual, condition(1, `{"variable":"workflow.name","operator":"equals","value":"  Onboarding  "}`))
	if len(problems) > 0 {
		t.Fatal(problems)
	}
	stored := comparisonsOf(made.steps[0])
	if len(stored) != 1 || stored[0].Value == nil || *stored[0].Value != "Onboarding" || stored[0].MemberId != nil {
		t.Errorf("stored comparison = %+v", stored)
	}
}

func longText(n int) string {
	text := make([]byte, n)
	for i := range text {
		text[i] = 'x'
	}
	return string(text)
}
