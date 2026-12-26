package workflows

import (
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// The comparisons of a step condition (docs/specification.md 3.25), which the branches of a later part use as well:
// each compares a variable with a value the step names. The type of the variable decides which comparisons there
// are: a text is compared without regard to case, a member and a channel by who or which they are, a time with
// nothing.

// comparisonTakes is what a comparison compares a variable with.
type comparisonTakes int

const (
	// takesNothing is a comparison that looks at the variable alone: is_empty, is_not_empty.
	takesNothing comparisonTakes = iota
	// takesText compares with the text of value.
	takesText
	// takesOne compares with the member of memberId or the channel of conversationId, by the type of the variable.
	takesOne
)

// operatorTakes says what each comparison compares with and the types of variable it is made for.
var operatorTakes = map[openapi.WorkflowComparisonOperator]struct {
	takes comparisonTakes
	types []varType
}{
	openapi.CompareEquals:      {takesText, []varType{typeText}},
	openapi.CompareNotEquals:   {takesText, []varType{typeText}},
	openapi.CompareContains:    {takesText, []varType{typeText}},
	openapi.CompareNotContains: {takesText, []varType{typeText}},
	openapi.CompareStartsWith:  {takesText, []varType{typeText}},
	openapi.CompareEndsWith:    {takesText, []varType{typeText}},
	openapi.CompareIsEmpty:     {takesNothing, []varType{typeText}},
	openapi.CompareIsNotEmpty:  {takesNothing, []varType{typeText}},
	openapi.CompareIs:          {takesOne, []varType{typeMember, typeChannel}},
	openapi.CompareIsNot:       {takesOne, []varType{typeMember, typeChannel}},
}

// fits reports whether a comparison is made for a variable of this type.
func fits(operator openapi.WorkflowComparisonOperator, of varType) bool {
	known, ok := operatorTakes[operator]
	if !ok {
		return false
	}
	for _, one := range known.types {
		if one == of {
			return true
		}
	}
	return false
}

// readComparison checks one comparison of a step condition and returns it the way it is stored. A draft may leave
// the variable and the value out and name a variable that is not available; what a comparison does not take is
// not_allowed there as well. For a published workflow the variable must be available at the step, the comparison
// one its type has, and what it compares with given: a text of 1 to MaxComparisonValueLength characters on one line,
// a member or a channel.
func readComparison(fields *validate.Fields, path string, given openapi.WorkflowComparison, available map[string]varType, complete bool) openapi.WorkflowComparison {
	checked := openapi.WorkflowComparison{Variable: given.Variable, Operator: given.Operator}
	name := given.Variable
	// The type of the variable, where it is one that is compared with something; nothing for a variable that is not
	// available here, which a draft may name, and for a time.
	of := available[name]
	if of != typeText && of != typeMember && of != typeChannel {
		of = ""
	}
	switch {
	case name == "":
		if complete {
			fields.Add(path+".variable", apierror.FieldRequired)
		}
	case utf8.RuneCountInString(name) > maxVariableNameLength:
		fields.Add(path+".variable", apierror.FieldTooLong)
	case !variableName.MatchString(name):
		fields.Add(path+".variable", apierror.FieldInvalid)
	case complete && of == "":
		fields.Add(path+".variable", apierror.FieldInvalid)
	}
	known, ok := operatorTakes[given.Operator]
	if !ok {
		fields.Add(path+".operator", apierror.FieldInvalid)
		return checked
	}
	if complete && of != "" && !fits(given.Operator, of) {
		fields.Add(path+".operator", apierror.FieldInvalid)
	}
	minLength := 0
	if complete {
		minLength = 1
	}
	text := given.Value != nil && *given.Value != ""
	member := given.MemberId != nil && *given.MemberId != uuid.Nil
	channel := given.ConversationId != nil && *given.ConversationId != uuid.Nil
	// Which of a member and a channel it takes, its variable says; in a draft that may say nothing yet.
	wantsMember := known.takes == takesOne && (of == typeMember || (of == "" && !channel))
	wantsChannel := known.takes == takesOne && (of == typeChannel || (of == "" && !wantsMember))
	takes(fields, path+".value", known.takes == takesText, text, complete)
	takes(fields, path+".memberId", wantsMember, member, complete && of != "")
	takes(fields, path+".conversationId", wantsChannel, channel, complete && of != "")
	if known.takes == takesText && text {
		value := fields.Line(path+".value", *given.Value, minLength, MaxComparisonValueLength)
		checked.Value = &value
	}
	if wantsMember && member {
		checked.MemberId = given.MemberId
	}
	if wantsChannel && channel {
		checked.ConversationId = given.ConversationId
	}
	return checked
}

// compare reports whether a comparison holds for the value a variable holds when the step runs; ok is false for a
// value the comparison is not made for, or one that does not say what it should. A text is compared without the space
// around it, as the value of the step is stored, and without regard to case, by Unicode's simple case folding, as the
// keywords of a trigger are (folded).
func compare(comparison openapi.WorkflowComparison, held value) (holds, ok bool) {
	if !fits(comparison.Operator, held.Type) {
		return false, false
	}
	switch comparison.Operator {
	case openapi.CompareIsEmpty:
		return strings.TrimSpace(held.Value) == "", true
	case openapi.CompareIsNotEmpty:
		return strings.TrimSpace(held.Value) != "", true
	case openapi.CompareIs, openapi.CompareIsNot:
		named := comparison.MemberId
		if held.Type == typeChannel {
			named = comparison.ConversationId
		}
		// A member or a channel a call of a webhook left out, or an answer of a form left empty, is none a step names.
		if held.Value == "" && named != nil {
			return comparison.Operator == openapi.CompareIsNot, true
		}
		id, err := uuid.Parse(held.Value)
		if named == nil || err != nil {
			return false, false
		}
		return (id == *named) == (comparison.Operator == openapi.CompareIs), true
	}
	if comparison.Value == nil {
		return false, false
	}
	text, wanted := validate.Folded(strings.TrimSpace(held.Value)), validate.Folded(*comparison.Value)
	switch comparison.Operator {
	case openapi.CompareEquals:
		return text == wanted, true
	case openapi.CompareNotEquals:
		return text != wanted, true
	case openapi.CompareContains:
		return strings.Contains(text, wanted), true
	case openapi.CompareNotContains:
		return !strings.Contains(text, wanted), true
	case openapi.CompareStartsWith:
		return strings.HasPrefix(text, wanted), true
	case openapi.CompareEndsWith:
		return strings.HasSuffix(text, wanted), true
	}
	return false, false
}
