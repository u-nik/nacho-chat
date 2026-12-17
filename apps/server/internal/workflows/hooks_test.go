package workflows

import (
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// An email address is checked for its form only: one @ with something before and after it.
func TestTheFormOfAnEmailAddress(t *testing.T) {
	for address, want := range map[string]bool{
		"ada@example.com":   true,
		"Ada@Example.COM":   true,
		"a@b":               true,
		"ada.example.com":   false,
		"@example.com":      false,
		"ada@":              false,
		"ada@b@example.com": false,
		"":                  false,
	} {
		if got := emailForm(address); got != want {
			t.Errorf("emailForm(%q) = %v, want %v", address, got, want)
		}
	}
}

// A direct message to a member the call left out fails the run with invalid_input, not as a step nobody can execute.
func TestADirectMessageToAMemberLeftOut(t *testing.T) {
	variable := "trigger.data.owner"
	to := openapi.WorkflowDestination{Kind: openapi.WorkflowDestinationKindVariable, Variable: &variable}
	if !left(to, map[string]value{variable: {Type: typeMember}}) {
		t.Error("a member left out is not noticed")
	}
	if left(to, map[string]value{variable: {Type: typeMember, Value: ada}}) {
		t.Error("a member handed over counts as left out")
	}
	member := openapi.WorkflowDestination{Kind: openapi.WorkflowDestinationKindMember}
	if left(member, map[string]value{variable: {Type: typeMember}}) {
		t.Error("a member the step names counts as left out")
	}
}
