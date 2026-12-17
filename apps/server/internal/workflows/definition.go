package workflows

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// What a workflow is made of (docs/specification.md 3.25): one trigger and a tree of steps. Both are stored as the
// API carries them, checked and without anything the description does not name. The triggers are the start by
// hand, what happens in a channel (a message with a keyword, a reaction, a person joining) and the call of a webhook;
// the step is send_message. Every later part adds a kind here.

const (
	triggerManual        = string(openapi.Manual)
	triggerMessagePosted = string(openapi.MessagePosted)
	triggerReactionAdded = string(openapi.ReactionAdded)
	triggerMemberJoined  = string(openapi.WorkflowTriggerMemberJoinedKindMemberJoined)
	triggerWebhook       = string(openapi.Webhook)
	stepSendMessage      = string(openapi.SendMessage)

	// variableWorkflowName is the one variable every trigger provides.
	variableWorkflowName  = "workflow.name"
	variableMember        = "trigger.member"
	variableChannel       = "trigger.channel"
	variableTime          = "trigger.time"
	variableEmoji         = "trigger.emoji"
	variableMessageText   = "trigger.message.text"
	variableMessageLink   = "trigger.message.link"
	variableMessageAuthor = "trigger.message.author"
	// variableMessage holds the message of a trigger that has one, for the reply into its thread. No placeholder
	// names it: it is no variable a trigger provides.
	variableMessage = "trigger.message"
	// variableData is in front of the key of each variable a call of the trigger webhook hands over.
	variableData = "trigger.data."

	// maxVariableNameLength bounds the name of a variable a destination names.
	maxVariableNameLength = 80

	// MaxTriggerKeywords and MaxTriggerKeywordLength bound the keywords of a trigger on messages.
	MaxTriggerKeywords      = 10
	MaxTriggerKeywordLength = 50

	// MaxTriggerVariables and MaxTriggerVariableKeyLength bound the variables of the trigger webhook;
	// MaxTriggerTextLength (characters) and MaxTriggerEmailLength (bytes) bound what a call hands over.
	MaxTriggerVariables         = 20
	MaxTriggerVariableKeyLength = 32
	MaxTriggerTextLength        = 2000
	MaxTriggerEmailLength       = 255
)

// variableKey is how the key of a variable of the trigger webhook is spelled: lower case letters, digits and
// underscores, starting with a letter.
var variableKey = regexp.MustCompile(`^[a-z][a-z0-9_]*$`)

// variableName is how the name of a variable is spelled: parts of lower case letters, digits and underscores, each
// starting with a letter, joined by dots (trigger.member, steps.<key>.<name>).
var variableName = regexp.MustCompile(`^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$`)

// errUnknownDefinition means a stored trigger or step this version does not know: a later release wrote it. Whoever
// meets it stops instead of skipping the step, and the job of a run tries again, until a pod of that release takes it.
var errUnknownDefinition = errors.New("workflows: the workflow holds a trigger or a step this version does not know")

// triggerVariables are the variables each kind of trigger provides, with their types as a text shows them. A step
// that provides variables adds its own for the steps that certainly run after it; no step does yet. The text and
// the link of a message are texts: a run keeps the message, and a step reads them when it runs (resolve).
var triggerVariables = map[string]map[string]varType{
	triggerManual: {
		variableMember:       typeMember,
		variableChannel:      typeChannel,
		variableTime:         typeTime,
		variableWorkflowName: typeText,
	},
	triggerMessagePosted: {
		variableMember:       typeMember,
		variableMessageText:  typeText,
		variableMessageLink:  typeText,
		variableChannel:      typeChannel,
		variableTime:         typeTime,
		variableWorkflowName: typeText,
	},
	triggerReactionAdded: {
		variableMember:        typeMember,
		variableEmoji:         typeText,
		variableMessageAuthor: typeMember,
		variableMessageText:   typeText,
		variableMessageLink:   typeText,
		variableChannel:       typeChannel,
		variableTime:          typeTime,
		variableWorkflowName:  typeText,
	},
	triggerMemberJoined: {
		variableMember:       typeMember,
		variableChannel:      typeChannel,
		variableTime:         typeTime,
		variableWorkflowName: typeText,
	},
	// And the variables the trigger declares, as trigger.data.<key> (trigger.available).
	triggerWebhook: {
		variableChannel:      typeChannel,
		variableTime:         typeTime,
		variableWorkflowName: typeText,
	},
}

// hasMessage reports whether a trigger starts a run on a message, which a step can then reply to in its thread.
func hasMessage(kind string) bool {
	return kind == triggerMessagePosted || kind == triggerReactionAdded
}

// trigger is what starts a run, as the engine reads it: its kind and what the kind takes.
type trigger struct {
	kind string
	// keywords and includeReplies are those of message_posted, emoji that of reaction_added.
	keywords       []string
	includeReplies bool
	emoji          string
	// variables are those a call of the trigger webhook hands over.
	variables []openapi.WorkflowTriggerVariable
}

// dataType is the type a variable of the trigger webhook has in a step: a member also for an email address, which the
// call resolves to the member.
func dataType(given openapi.WorkflowTriggerVariableType) varType {
	switch given {
	case openapi.VariableMember, openapi.VariableMemberEmail:
		return typeMember
	case openapi.VariableChannel:
		return typeChannel
	default:
		return typeText
	}
}

// available returns the variables the trigger provides to every step, with their types: those of its kind, and for
// the trigger webhook each variable it declares, by its key. A variable without a key yet is none.
func (t trigger) available() map[string]varType {
	found := maps.Clone(triggerVariables[t.kind])
	for _, one := range t.variables {
		if one.Key != "" {
			found[variableData+one.Key] = dataType(one.Type)
		}
	}
	return found
}

// api returns the trigger as the API carries it and the database stores it.
func (t trigger) api() (openapi.WorkflowTrigger, error) {
	var kind openapi.WorkflowTrigger
	var err error
	switch t.kind {
	case triggerMessagePosted:
		keywords := t.keywords
		if keywords == nil {
			keywords = []string{}
		}
		err = kind.FromWorkflowTriggerMessagePosted(openapi.WorkflowTriggerMessagePosted{
			Kind: openapi.MessagePosted, Keywords: keywords, IncludeReplies: t.includeReplies,
		})
	case triggerReactionAdded:
		err = kind.FromWorkflowTriggerReactionAdded(openapi.WorkflowTriggerReactionAdded{Kind: openapi.ReactionAdded, Emoji: t.emoji})
	case triggerMemberJoined:
		err = kind.FromWorkflowTriggerMemberJoined(openapi.WorkflowTriggerMemberJoined{Kind: openapi.WorkflowTriggerMemberJoinedKindMemberJoined})
	case triggerWebhook:
		variables := t.variables
		if variables == nil {
			variables = []openapi.WorkflowTriggerVariable{}
		}
		err = kind.FromWorkflowTriggerWebhook(openapi.WorkflowTriggerWebhook{Kind: openapi.Webhook, Variables: variables})
	default:
		err = kind.FromWorkflowTriggerManual(openapi.WorkflowTriggerManual{Kind: openapi.Manual})
	}
	return kind, err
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
	trigger trigger
	steps   []step
}

// stored returns the definition as the database keeps it and the API hands it out.
func (d definition) stored() (trigger, steps []byte, err error) {
	kind, err := d.trigger.api()
	if err != nil {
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
// step, a step neither a destination nor a text, and a trigger neither its keywords nor its emoji. With complete,
// everything a published workflow needs is checked: the trigger with what its kind takes, at least one step, every
// step with its destination and its text, and every placeholder the name of a variable that is available at its
// step. A draft may leave the key of a variable of the trigger webhook empty.
func readDefinition(fields *validate.Fields, given openapi.WorkflowTrigger, steps []openapi.WorkflowStep, complete bool) definition {
	found := definition{}
	kind, err := given.Discriminator()
	switch {
	case err != nil || kind == "":
		fields.Add("trigger.kind", apierror.FieldRequired)
	case triggerVariables[kind] == nil:
		fields.Add("trigger.kind", apierror.FieldInvalid)
	default:
		found.trigger = readTrigger(fields, kind, given, complete)
	}
	switch {
	case len(steps) > MaxStepsPerWorkflow:
		fields.Add("steps", apierror.FieldTooLong)
		return found
	case len(steps) == 0 && complete:
		fields.Add("steps", apierror.FieldRequired)
	}
	available := found.trigger.available()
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
		checked := readSendMessage(fields, path, send, available, hasMessage(found.trigger.kind), complete)
		found.steps = append(found.steps, step{id: send.Id, kind: kind, send: checked})
	}
	return found
}

// readTrigger checks what a trigger of a known kind takes: the keywords of message_posted, each on one line and
// without the space around it, the emoji of reaction_added and the variables of webhook. A draft may leave the
// keywords and the emoji out, and a keyword or the key of a variable empty.
func readTrigger(fields *validate.Fields, kind string, given openapi.WorkflowTrigger, complete bool) trigger {
	found := trigger{kind: kind}
	minLength := 0
	if complete {
		minLength = 1
	}
	switch kind {
	case triggerMessagePosted:
		posted, err := given.AsWorkflowTriggerMessagePosted()
		if err != nil {
			fields.Add("trigger", apierror.FieldInvalid)
			return found
		}
		found.includeReplies = posted.IncludeReplies
		switch {
		case len(posted.Keywords) > MaxTriggerKeywords:
			fields.Add("trigger.keywords", apierror.FieldTooLong)
			return found
		case len(posted.Keywords) == 0 && complete:
			fields.Add("trigger.keywords", apierror.FieldRequired)
		}
		found.keywords = make([]string, 0, len(posted.Keywords))
		for i, keyword := range posted.Keywords {
			found.keywords = append(found.keywords, fields.Line("trigger.keywords["+strconv.Itoa(i)+"]", keyword, minLength, MaxTriggerKeywordLength))
		}
	case triggerReactionAdded:
		added, err := given.AsWorkflowTriggerReactionAdded()
		if err != nil {
			fields.Add("trigger", apierror.FieldInvalid)
			return found
		}
		found.emoji = strings.TrimSpace(added.Emoji)
		switch {
		case found.emoji == "" && complete:
			fields.Add("trigger.emoji", apierror.FieldRequired)
		case found.emoji != "" && !validate.IsEmoji(found.emoji):
			fields.Add("trigger.emoji", apierror.FieldInvalid)
		}
	case triggerWebhook:
		hook, err := given.AsWorkflowTriggerWebhook()
		if err != nil {
			fields.Add("trigger", apierror.FieldInvalid)
			return found
		}
		found.variables = readVariables(fields, hook.Variables, complete)
	}
	return found
}

// readVariables checks the variables of the trigger webhook: at most MaxTriggerVariables, each with a key of its own
// in the spelling of variableKey and a type this version knows. A draft may leave a key empty.
func readVariables(fields *validate.Fields, given []openapi.WorkflowTriggerVariable, complete bool) []openapi.WorkflowTriggerVariable {
	if len(given) > MaxTriggerVariables {
		fields.Add("trigger.variables", apierror.FieldTooLong)
		return nil
	}
	found := make([]openapi.WorkflowTriggerVariable, 0, len(given))
	seen := map[string]bool{}
	for i, one := range given {
		path := "trigger.variables[" + strconv.Itoa(i) + "]"
		switch {
		case one.Key == "":
			if complete {
				fields.Add(path+".key", apierror.FieldRequired)
			}
		case utf8.RuneCountInString(one.Key) > MaxTriggerVariableKeyLength:
			fields.Add(path+".key", apierror.FieldTooLong)
		case !variableKey.MatchString(one.Key) || seen[one.Key]:
			fields.Add(path+".key", apierror.FieldInvalid)
		}
		seen[one.Key] = true
		if !one.Type.Valid() {
			fields.Add(path+".type", apierror.FieldInvalid)
		}
		found = append(found, openapi.WorkflowTriggerVariable{Key: one.Key, Type: one.Type, Required: one.Required})
	}
	return found
}

// readSendMessage checks a step that sends a message and returns it the way it is stored. withMessage says whether
// the trigger starts a run on a message, whose thread a reply can go into.
func readSendMessage(fields *validate.Fields, path string, send openapi.WorkflowStepSendMessage, available map[string]varType, withMessage, complete bool) openapi.WorkflowStepSendMessage {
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
	case openapi.WorkflowDestinationKindThread:
		// A reply goes into the thread of the message that started the run: a trigger without one has none.
		if complete && !withMessage {
			fields.Add(path+".to.kind", apierror.FieldInvalid)
		}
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
