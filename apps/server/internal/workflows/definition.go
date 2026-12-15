package workflows

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// What a workflow is made of (docs/specification.md 3.25): one trigger and a tree of steps. Both are stored as the
// API carries them, checked and without anything the description does not name. This issue builds the trigger
// manual and the step send_message; every later part adds a kind here.

const (
	triggerManual   = string(openapi.Manual)
	stepSendMessage = string(openapi.SendMessage)

	// variableWorkflowName is the one variable every trigger provides.
	variableWorkflowName = "workflow.name"
	variableMember       = "trigger.member"
	variableChannel      = "trigger.channel"
	variableTime         = "trigger.time"

	// maxVariableNameLength bounds the name of a variable a destination names.
	maxVariableNameLength = 80
)

// variableName is how the name of a variable is spelled: parts of lower case letters, digits and underscores, each
// starting with a letter, joined by dots (trigger.member, steps.<key>.<name>).
var variableName = regexp.MustCompile(`^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$`)

// errUnknownDefinition means a stored trigger or step this version does not know: a later release wrote it. Whoever
// meets it stops instead of skipping the step, and the job of a run tries again, until a pod of that release takes it.
var errUnknownDefinition = errors.New("workflows: the workflow holds a trigger or a step this version does not know")

// triggerVariables are the variables each kind of trigger provides, with their types. A step that provides
// variables adds its own for the steps that certainly run after it; no step does yet.
var triggerVariables = map[string]map[string]varType{
	triggerManual: {
		variableMember:       typeMember,
		variableChannel:      typeChannel,
		variableTime:         typeTime,
		variableWorkflowName: typeText,
	},
}

// step is one action of a workflow as the engine reads it.
type step struct {
	id   uuid.UUID
	kind string
	// send is what a step of the type send_message sends.
	send openapi.WorkflowStepSendMessage
	// branches are the lists of steps a step holds itself. No type has any yet; whatever looks for a step or for
	// the one that is due next follows them all the same, so that the stored format is a tree from the start.
	branches [][]step
}

// definition is the trigger and the steps of a workflow, read from a request or from the database.
type definition struct {
	trigger string
	steps   []step
}

// stored returns the definition as the database keeps it and the API hands it out.
func (d definition) stored() (trigger, steps []byte, err error) {
	var kind openapi.WorkflowTrigger
	if err := kind.FromWorkflowTriggerManual(openapi.WorkflowTriggerManual{Kind: openapi.Manual}); err != nil {
		return nil, nil, err
	}
	list := make([]openapi.WorkflowStep, len(d.steps))
	for i, one := range d.steps {
		if err := list[i].FromWorkflowStepSendMessage(one.send); err != nil {
			return nil, nil, err
		}
	}
	if trigger, err = json.Marshal(kind); err != nil {
		return nil, nil, err
	}
	steps, err = json.Marshal(list)
	return trigger, steps, err
}

// readStored reads what stored wrote. It was checked when it was saved; what does not pass now was written by a
// later release (errUnknownDefinition).
func readStored(trigger, steps []byte) (definition, error) {
	var kind openapi.WorkflowTrigger
	if err := json.Unmarshal(trigger, &kind); err != nil {
		return definition{}, fmt.Errorf("read trigger of workflow: %w", err)
	}
	var list []openapi.WorkflowStep
	if err := json.Unmarshal(steps, &list); err != nil {
		return definition{}, fmt.Errorf("read steps of workflow: %w", err)
	}
	fields := &validate.Fields{}
	made := readDefinition(fields, kind, list, false)
	if fields.Err() != nil {
		return definition{}, errUnknownDefinition
	}
	return made, nil
}

// triggerOf reads only the kind of a stored trigger, also one this version does not know.
func triggerOf(trigger []byte) (string, error) {
	var kind openapi.WorkflowTrigger
	if err := json.Unmarshal(trigger, &kind); err != nil {
		return "", fmt.Errorf("read trigger of workflow: %w", err)
	}
	found, err := kind.Discriminator()
	if err != nil {
		return "", fmt.Errorf("read trigger of workflow: %w", err)
	}
	return found, nil
}

// readDefinition checks the trigger and the steps of a request as far as that goes without the database and
// collects what is wrong in fields, each step by its path (steps[2].text). A draft may be incomplete: it needs no
// step, and a step neither a destination nor a text. With complete, everything a published workflow needs is
// checked: at least one step, every step with its destination and its text, and every placeholder the name of a
// variable that is available at its step.
func readDefinition(fields *validate.Fields, trigger openapi.WorkflowTrigger, steps []openapi.WorkflowStep, complete bool) definition {
	found := definition{}
	kind, err := trigger.Discriminator()
	switch {
	case err != nil || kind == "":
		fields.Add("trigger.kind", apierror.FieldRequired)
	case triggerVariables[kind] == nil:
		fields.Add("trigger.kind", apierror.FieldInvalid)
	default:
		found.trigger = kind
	}
	switch {
	case len(steps) > MaxStepsPerWorkflow:
		fields.Add("steps", apierror.FieldTooLong)
		return found
	case len(steps) == 0 && complete:
		fields.Add("steps", apierror.FieldRequired)
	}
	available := triggerVariables[found.trigger]
	seen := map[uuid.UUID]bool{}
	for i, raw := range steps {
		path := "steps[" + strconv.Itoa(i) + "]"
		kind, err := raw.Discriminator()
		switch {
		case err != nil || kind == "":
			fields.Add(path+".type", apierror.FieldRequired)
			continue
		case kind != stepSendMessage:
			fields.Add(path+".type", apierror.FieldInvalid)
			continue
		}
		send, err := raw.AsWorkflowStepSendMessage()
		if err != nil {
			fields.Add(path, apierror.FieldInvalid)
			continue
		}
		switch {
		case send.Id == uuid.Nil:
			fields.Add(path+".id", apierror.FieldRequired)
		case seen[send.Id]:
			fields.Add(path+".id", apierror.FieldInvalid)
		}
		seen[send.Id] = true
		found.steps = append(found.steps, step{id: send.Id, kind: kind, send: readSendMessage(fields, path, send, available, complete)})
	}
	return found
}

// readSendMessage checks a step that sends a message and returns it the way it is stored.
func readSendMessage(fields *validate.Fields, path string, send openapi.WorkflowStepSendMessage, available map[string]varType, complete bool) openapi.WorkflowStepSendMessage {
	checked := openapi.WorkflowStepSendMessage{Id: send.Id, Type: openapi.SendMessage}
	minLength := 0
	if complete {
		minLength = 1
	}
	text := ""
	if send.Text != nil {
		text = *send.Text
	}
	text = fields.Text(path+".text", text, minLength, chat.MaxMessageLength)
	checked.Text = &text
	if complete && slices.ContainsFunc(placeholders(text), func(name string) bool { return available[name] == "" }) {
		fields.Add(path+".text", apierror.FieldInvalid)
	}
	if send.To == nil {
		if complete {
			fields.Add(path+".to", apierror.FieldRequired)
		}
		return checked
	}
	to := openapi.WorkflowDestination{Kind: send.To.Kind}
	// Each kind takes the one field that belongs to it.
	takes := func(field string, own, given bool) {
		switch {
		case !own && given:
			fields.Add(path+".to."+field, apierror.FieldNotAllowed)
		case own && !given && complete:
			fields.Add(path+".to."+field, apierror.FieldRequired)
		}
	}
	if !to.Kind.Valid() {
		fields.Add(path+".to.kind", apierror.FieldInvalid)
		return checked
	}
	takes("conversationId", to.Kind == openapi.WorkflowDestinationKindChannel, send.To.ConversationId != nil && *send.To.ConversationId != uuid.Nil)
	takes("memberId", to.Kind == openapi.WorkflowDestinationKindMember, send.To.MemberId != nil && *send.To.MemberId != uuid.Nil)
	takes("variable", to.Kind == openapi.WorkflowDestinationKindVariable, send.To.Variable != nil && *send.To.Variable != "")
	switch to.Kind {
	case openapi.WorkflowDestinationKindChannel:
		to.ConversationId = send.To.ConversationId
	case openapi.WorkflowDestinationKindMember:
		to.MemberId = send.To.MemberId
	case openapi.WorkflowDestinationKindVariable:
		if send.To.Variable == nil {
			break
		}
		to.Variable = send.To.Variable
		switch name := *send.To.Variable; {
		case utf8.RuneCountInString(name) > maxVariableNameLength:
			fields.Add(path+".to.variable", apierror.FieldTooLong)
		case name != "" && !variableName.MatchString(name):
			fields.Add(path+".to.variable", apierror.FieldInvalid)
		case complete && name != "" && available[name] != typeMember:
			// A direct message goes to a member, so only a variable that holds one names its recipient.
			fields.Add(path+".to.variable", apierror.FieldInvalid)
		}
	}
	checked.To = &to
	return checked
}

// find returns the step with this ID, wherever in the tree it is.
func find(steps []step, id uuid.UUID) (step, bool) {
	for _, one := range steps {
		if one.id == id {
			return one, true
		}
		for _, branch := range one.branches {
			if inner, ok := find(branch, id); ok {
				return inner, true
			}
		}
	}
	return step{}, false
}

// next returns the step that is due after the step with this ID: the one behind it in its list, and behind the
// last step of a list the one that follows the step holding that list. It reports false when the run is through,
// and for an ID that is no step of the tree.
func next(steps []step, id uuid.UUID) (uuid.UUID, bool) {
	following, _ := after(steps, id)
	return following, following != uuid.Nil
}

// after looks for the step id in a list and the lists below it. It returns the step that follows it there, uuid.Nil
// if the list ends with it, and whether it found the step at all.
func after(steps []step, id uuid.UUID) (uuid.UUID, bool) {
	for i, one := range steps {
		behind := uuid.Nil
		if i+1 < len(steps) {
			behind = steps[i+1].id
		}
		if one.id == id {
			return behind, true
		}
		for _, branch := range one.branches {
			following, found := after(branch, id)
			if !found {
				continue
			}
			if following == uuid.Nil {
				// The branch ends with it: the run goes on behind the step that holds the branch.
				following = behind
			}
			return following, true
		}
	}
	return uuid.Nil, false
}

// all returns every step of the tree, a step before the steps it holds.
func all(steps []step) []step {
	var flat []step
	for _, one := range steps {
		flat = append(flat, one)
		for _, branch := range one.branches {
			flat = append(flat, all(branch)...)
		}
	}
	return flat
}

// channelsNamed returns the channels the steps name as a destination, each once and in the order of their ID, as
// several conversations are locked.
func channelsNamed(steps []step) []uuid.UUID {
	var ids []uuid.UUID
	for _, one := range all(steps) {
		if to := one.send.To; to != nil && to.Kind == openapi.WorkflowDestinationKindChannel && to.ConversationId != nil {
			ids = append(ids, *to.ConversationId)
		}
	}
	slices.SortFunc(ids, func(a, b uuid.UUID) int { return slices.Compare(a[:], b[:]) })
	return slices.Compact(ids)
}

// membersNamed returns the members the steps name as the recipient of a direct message, each once.
func membersNamed(steps []step) []uuid.UUID {
	var ids []uuid.UUID
	for _, one := range all(steps) {
		to := one.send.To
		if to != nil && to.Kind == openapi.WorkflowDestinationKindMember && to.MemberId != nil && !slices.Contains(ids, *to.MemberId) {
			ids = append(ids, *to.MemberId)
		}
	}
	return ids
}
