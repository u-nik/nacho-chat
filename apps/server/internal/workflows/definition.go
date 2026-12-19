package workflows

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// What a workflow is made of (docs/specification.md 3.25): one trigger and a tree of steps. Both are stored as the
// API carries them, checked and without anything the description does not name. The triggers are the start by hand,
// what happens in a channel (a message with a keyword, a reaction, a person joining), the call of a webhook and a
// schedule; the steps send a message (send_message, send_buttons), collect answers in a form (form), wait (delay), go
// on only if (condition), react to the message of the trigger (add_reaction), add somebody to a channel
// (add_to_channel), call a system outside (web_request) and take one of several ways (branch), the one step that holds
// lists of steps of its own. Every later part adds a kind here.

const (
	triggerManual        = string(openapi.Manual)
	triggerMessagePosted = string(openapi.MessagePosted)
	triggerReactionAdded = string(openapi.ReactionAdded)
	triggerMemberJoined  = string(openapi.WorkflowTriggerMemberJoinedKindMemberJoined)
	triggerWebhook       = string(openapi.Webhook)
	triggerSchedule      = string(openapi.Schedule)
	stepSendMessage      = string(openapi.SendMessage)
	stepSendButtons      = string(openapi.SendButtons)
	stepForm             = string(openapi.WorkflowStepFormTypeForm)
	stepWebRequest       = string(openapi.WebRequest)
	stepDelay            = string(openapi.StepDelay)
	stepCondition        = string(openapi.StepCondition)
	stepAddReaction      = string(openapi.StepAddReaction)
	stepAddToChannel     = string(openapi.StepAddToChannel)
	stepBranch           = string(openapi.StepBranch)

	// variableWorkflowName is the one variable every trigger provides.
	variableWorkflowName = "workflow.name"
	variableMember       = "trigger.member"
	variableChannel      = "trigger.channel"
	variableTime         = "trigger.time"
	variableEmoji        = "trigger.emoji"
	// variableMessageText is the text of the message a trigger on messages starts a run with: a web request step that
	// sends it out says so in the channel (sendsMessageText).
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
	// MaxStepKeyLength bounds the key of a step that provides variables. Clients read it from x-limits of
	// openapi/openapi.yaml.
	MaxStepKeyLength = 32

	// The variables a step of the type send_buttons provides, behind steps.<key>.: the label of the chosen button and
	// who chose it.
	variableButton  = "button"
	variableChooser = "member"

	// MaxTriggerKeywords and MaxTriggerKeywordLength bound the keywords of a trigger on messages.
	MaxTriggerKeywords      = 10
	MaxTriggerKeywordLength = 50

	// MaxDelayDays bounds the wait of a step delay, which waits at least a minute.
	MaxDelayDays = 30
	// MaxConditionsPerStep and MaxComparisonValueLength bound the comparisons of a step condition.
	MaxConditionsPerStep     = 5
	MaxComparisonValueLength = 200

	// MinBranchesPerStep and MaxBranchesPerStep bound the branches of a published step branch, MaxBranchNameLength
	// the name of one. MaxBranchLevels is how many steps branch nest: one in the list of the workflow, and one more in
	// a list of it.
	MinBranchesPerStep  = 2
	MaxBranchesPerStep  = 5
	MaxBranchNameLength = 40
	MaxBranchLevels     = 2

	// otherwise is the way of a step branch when none of its branches holds, where a branch is its position.
	otherwise = -1

	// MaxTriggerVariables and MaxTriggerVariableKeyLength bound the variables of the trigger webhook;
	// MaxTriggerTextLength (characters) and MaxTriggerEmailLength (bytes) bound what a call hands over.
	MaxTriggerVariables         = 20
	MaxTriggerVariableKeyLength = 32
	MaxTriggerTextLength        = 2000
	MaxTriggerEmailLength       = 255
)

// stepKey is how the key of a step is spelled: it names the step's variables, steps.<key>.<name>. The name of an
// output of a web request step and the key of a variable of the trigger webhook are spelled the same way.
var stepKey = regexp.MustCompile(`^[a-z][a-z0-9_]*$`)

// variableName is how the name of a variable is spelled: parts of lower case letters, digits and underscores, each
// starting with a letter, joined by dots (trigger.member, steps.<key>.<name>).
var variableName = regexp.MustCompile(`^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$`)

// dataKey is how a field of the data of a call is named.
var dataKey = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]*$`)

// Limits of web request steps. Clients read them from x-limits of openapi/openapi.yaml.
const (
	MaxWebRequestStepsPerWorkflow = 5
	MaxWebRequestURLLength        = 2000
	MaxWebRequestDataKeys         = 20
	MaxWebRequestDataKeyLength    = 64
	// MaxWebRequestTextLength bounds the text of a field of a call once its placeholders are filled, and an output.
	MaxWebRequestTextLength    = 2000
	MaxWebRequestOutputs       = 10
	MaxWebRequestOutputNameLen = 32
)

// URLGuard checks an address before it is saved: the guard of calls to the outside (outbound.Client).
type URLGuard interface {
	Allowed(address *url.URL) error
}

// errUnknownDefinition means a stored trigger or step this version does not know: a later release wrote it. Whoever
// meets it stops instead of skipping the step, and the job of a run tries again, until a pod of that release takes it.
var errUnknownDefinition = errors.New("workflows: the workflow holds a trigger or a step this version does not know")

// triggerVariables are the variables each kind of trigger provides, with their types as a text shows them. A step
// that provides variables adds its own for the steps that certainly run after it (step.provides): a step with
// buttons the choice, a web request step its outputs. The text and the link of a message are texts: a run keeps the
// message, and a step reads them when it runs (resolve).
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
	// Nobody starts a run of a schedule: there is no trigger.member, and trigger.time is the time it was planned for.
	triggerSchedule: {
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
	// schedule is that of the trigger schedule.
	schedule schedule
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
// the trigger webhook each variable it declares, by its key. A variable without a key yet is none. The map is the
// caller's to change.
func (t trigger) available() map[string]varType {
	found := maps.Clone(triggerVariables[t.kind])
	if found == nil {
		found = map[string]varType{}
	}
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
	case triggerSchedule:
		err = kind.FromWorkflowTriggerSchedule(t.schedule.api())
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
	// ask is what a step of the type send_buttons sends and waits for.
	ask openapi.WorkflowStepSendButtons
	// form is the form a step of the type form collects answers in.
	form openapi.WorkflowStepForm
	// start says that the step is a form that opens when a person starts the workflow: the first step of a workflow
	// that starts by hand. The start carries its answers, and it sends nothing.
	start bool
	// wait is how long a step of the type delay waits.
	wait openapi.WorkflowStepDelay
	// check holds the comparisons of a step of the type condition.
	check openapi.WorkflowStepCondition
	// react is the reaction of a step of the type add_reaction.
	react openapi.WorkflowStepAddReaction
	// add is whom a step of the type add_to_channel adds, and to which channel.
	add openapi.WorkflowStepAddToChannel
	// request is what a step of the type web_request calls and reads.
	request webRequest
	// split holds the names and the comparisons of the branches of a step of the type branch; their steps are in
	// branches, not here.
	split openapi.WorkflowStepBranch
	// branches are the lists of steps a step holds itself: for a step branch the steps of each branch, in their
	// order, and behind them those of otherwise. Whatever looks for a step or for the one that is due next follows
	// them, whatever the type.
	branches [][]step
}

// way returns the steps of a way of a step branch: of the branch at that position, or of otherwise.
func (s step) way(taken int) []step {
	at := taken
	if taken == otherwise {
		at = len(s.split.Branches)
	}
	if at < 0 || at >= len(s.branches) {
		return nil
	}
	return s.branches[at]
}

// listPath is the path of a list a step holds, by its position in branches, as a field error names it: the steps of a
// branch, and behind them otherwise.
func (s step) listPath(at string, list int) string {
	if list < len(s.split.Branches) {
		return at + ".branches[" + strconv.Itoa(list) + "].steps"
	}
	return at + ".otherwise"
}

// destination is where a step that sends a message sends it; nil where it does not say yet, and for a step that
// sends nothing, such as a form that opens when the workflow starts.
func (s step) destination() *openapi.WorkflowDestination {
	switch s.kind {
	case stepSendMessage:
		return s.send.To
	case stepSendButtons:
		return s.ask.To
	case stepForm:
		if s.start {
			return nil
		}
		return s.form.To
	}
	return nil
}

// text is the text a step that sends a message sends, with its placeholders; nil where it does not say yet, for a
// step that sends nothing, and for a form, whose message is its title and its introduction (formText).
func (s step) text() *string {
	switch s.kind {
	case stepSendMessage:
		return s.send.Text
	case stepSendButtons:
		return s.ask.Text
	}
	return nil
}

// api returns the step as the API carries it and the database stores it.
func (s step) api() (openapi.WorkflowStep, error) {
	var stored openapi.WorkflowStep
	var err error
	switch s.kind {
	case stepSendButtons:
		err = stored.FromWorkflowStepSendButtons(s.ask)
	case stepForm:
		err = stored.FromWorkflowStepForm(s.form)
	case stepDelay:
		err = stored.FromWorkflowStepDelay(s.wait)
	case stepCondition:
		err = stored.FromWorkflowStepCondition(s.check)
	case stepAddReaction:
		err = stored.FromWorkflowStepAddReaction(s.react)
	case stepAddToChannel:
		err = stored.FromWorkflowStepAddToChannel(s.add)
	case stepWebRequest:
		err = stored.FromWorkflowStepWebRequest(s.request.api(s.id))
	case stepBranch:
		var split openapi.WorkflowStepBranch
		if split, err = s.splitAPI(); err == nil {
			err = stored.FromWorkflowStepBranch(split)
		}
	default:
		err = stored.FromWorkflowStepSendMessage(s.send)
	}
	return stored, err
}

// splitAPI returns a step branch as the API carries it, with the steps it holds.
func (s step) splitAPI() (openapi.WorkflowStepBranch, error) {
	split := openapi.WorkflowStepBranch{Id: s.id, Type: openapi.StepBranch, Branches: make([]openapi.WorkflowBranch, 0, len(s.split.Branches))}
	for i, one := range s.split.Branches {
		steps, err := listAPI(s.way(i))
		if err != nil {
			return split, err
		}
		split.Branches = append(split.Branches, openapi.WorkflowBranch{Name: one.Name, Conditions: one.Conditions, Steps: steps})
	}
	var err error
	split.Otherwise, err = listAPI(s.way(otherwise))
	return split, err
}

// listAPI returns a list of steps as the API carries it.
func listAPI(steps []step) ([]openapi.WorkflowStep, error) {
	list := make([]openapi.WorkflowStep, len(steps))
	for i, one := range steps {
		var err error
		if list[i], err = one.api(); err != nil {
			return nil, err
		}
	}
	return list, nil
}

// choosers are who may choose a button of a step or fill in its form; nil for a step without either, and for a form
// that opens when the workflow starts.
func (s step) choosers() *openapi.WorkflowChoosers {
	switch {
	case s.kind == stepSendButtons:
		return s.ask.Choosers
	case s.kind == stepForm && !s.start:
		return s.form.Choosers
	}
	return nil
}

// provides returns the variables a step provides to the steps that certainly run after it, with their types.
func (s step) provides() map[string]varType {
	switch s.kind {
	case stepSendButtons:
		if s.ask.Key == nil || !stepKey.MatchString(*s.ask.Key) {
			return nil
		}
		prefix := "steps." + *s.ask.Key + "."
		return map[string]varType{prefix + variableButton: typeText, prefix + variableChooser: typeMember}
	case stepForm:
		if s.form.Key == nil || !stepKey.MatchString(*s.form.Key) {
			return nil
		}
		prefix := "steps." + *s.form.Key + "."
		provided := map[string]varType{prefix + chat.FormFiller: typeMember}
		if s.form.Fields != nil {
			for _, field := range *s.form.Fields {
				if stepKey.MatchString(field.Key) && field.Key != chat.FormFiller && field.Type.Valid() {
					provided[prefix+field.Key] = answerType(field.Type)
				}
			}
		}
		return provided
	case stepWebRequest:
		if !stepKey.MatchString(s.request.key) {
			return nil
		}
		provided := map[string]varType{}
		for _, output := range s.request.outputs {
			if stepKey.MatchString(output) {
				provided[s.request.variable(output)] = typeText
			}
		}
		return provided
	}
	return nil
}

// answerType is the type of the variable the answer of a field gives: a member, a channel, or a text for every other
// type of field.
func answerType(field openapi.FormFieldType) varType {
	switch field {
	case openapi.FormFieldMember:
		return typeMember
	case openapi.FormFieldChannel:
		return typeChannel
	default:
		return typeText
	}
}

// direct reports whether a destination is a direct message to one member: one the step names, or one a variable of
// the type member holds. A variable may hold a channel instead.
func direct(to *openapi.WorkflowDestination, available map[string]varType) bool {
	if to == nil {
		return false
	}
	if to.Kind == openapi.WorkflowDestinationKindVariable {
		return to.Variable != nil && available[*to.Variable] == typeMember
	}
	return to.Kind == openapi.WorkflowDestinationKindMember
}

// webRequest is a step that calls a system outside: the address, the fields of the call and the outputs it reads from
// the answer, which become the variables steps.<key>.<name>.
type webRequest struct {
	key     string
	url     string
	data    []openapi.WorkflowRequestField
	outputs []string
}

// api returns the step as the API carries it and the database stores it.
func (r webRequest) api(id uuid.UUID) openapi.WorkflowStepWebRequest {
	data := slices.Clone(r.data)
	if data == nil {
		data = []openapi.WorkflowRequestField{}
	}
	outputs := slices.Clone(r.outputs)
	if outputs == nil {
		outputs = []string{}
	}
	return openapi.WorkflowStepWebRequest{Id: id, Type: openapi.WebRequest, Key: &r.key, Url: &r.url, Data: &data, Outputs: &outputs}
}

// variable is the name of the variable an output of the step is.
func (r webRequest) variable(output string) string {
	return "steps." + r.key + "." + output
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
	list, err := listAPI(d.steps)
	if err != nil {
		return nil, nil, err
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
	made := readDefinition(fields, kind, list, false, nil)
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
// collects what is wrong in fields, each step by its path (steps[2].text, steps[2].branches[0].steps[1].text). A draft
// may be incomplete: it needs no step, a step none of what it takes, and a trigger neither its keywords nor its emoji.
// With complete, everything a published workflow needs is checked: the trigger with what its kind takes, at least one
// step, every step with what its type takes (a destination and a text, a key and buttons, a form with its key, its
// title and its fields, a wait, comparisons, an emoji, a member and a channel, an address and a key where it has
// outputs, branches with their names and comparisons), a reaction only under a trigger with a message, and every
// placeholder and every variable a step names available at its step. A draft may leave the key of a variable of the
// trigger webhook empty. A form as the first step of a workflow that starts by hand opens when a person starts it;
// anywhere else, also as the first step of a branch, it sends its message. The number of steps in the whole tree, of
// web request steps among them, and how deep steps branch nest are checked on every save. guard checks the addresses
// of web request steps as the installation sees them now; nil leaves that to the call, for what was checked when it
// was saved.
func readDefinition(fields *validate.Fields, given openapi.WorkflowTrigger, steps []openapi.WorkflowStep, complete bool, guard URLGuard) definition {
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
	// What a step names must be available at it: the trigger's variables and those of the steps before it.
	available := found.trigger.available()
	if available == nil {
		available = map[string]varType{}
	}
	tree := &treeReader{
		fields: fields, withMessage: hasMessage(found.trigger.kind), byHand: found.trigger.kind == triggerManual,
		complete: complete, guard: guard, seen: map[uuid.UUID]bool{}, keys: map[string]bool{},
	}
	found.steps = tree.list("steps", steps, available, 0)
	return found
}

// treeReader reads the steps of a workflow, list by list: what holds for the whole tree, it keeps.
type treeReader struct {
	fields *validate.Fields
	// withMessage says whether the trigger starts a run on a message, byHand whether a person starts it: then a form
	// as the first step of the workflow opens when they start it.
	withMessage bool
	byHand      bool
	complete    bool
	// guard checks the addresses of web request steps, as for readDefinition.
	guard URLGuard
	// seen are the IDs of the steps read so far and keys their keys: each is unique in the whole tree.
	seen map[uuid.UUID]bool
	keys map[string]bool
	// count is how many steps it met, in every list; over says that they were too many, which it noted once.
	count int
	over  bool
	// requests is how many web request steps it met, in every list.
	requests int
}

// list reads a list of steps at its path (steps, steps[2].branches[0].steps, steps[2].otherwise). available are the
// variables at its first step; what a step of the list provides, the steps after it in the list see, and nothing
// outside it does. level is how many steps branch hold the list. It stops once the tree has more than
// MaxStepsPerWorkflow steps.
func (r *treeReader) list(path string, raws []openapi.WorkflowStep, available map[string]varType, level int) []step {
	available = maps.Clone(available)
	var made []step
	for i, raw := range raws {
		r.count++
		if r.count > MaxStepsPerWorkflow {
			if !r.over {
				r.fields.Add("steps", apierror.FieldTooLong)
				r.over = true
			}
			return made
		}
		at := path + "[" + strconv.Itoa(i) + "]"
		kind, err := raw.Discriminator()
		if err != nil || kind == "" {
			r.fields.Add(at+".type", apierror.FieldRequired)
			continue
		}
		start := level == 0 && i == 0 && r.byHand
		one, ok := r.step(at, kind, raw, available, level, start)
		if !ok {
			continue
		}
		if one.kind == stepWebRequest {
			r.requests++
			if r.requests == MaxWebRequestStepsPerWorkflow+1 {
				r.fields.Add("steps", apierror.FieldTooLong)
			}
		}
		switch {
		case one.id == uuid.Nil:
			r.fields.Add(at+".id", apierror.FieldRequired)
		case r.seen[one.id]:
			r.fields.Add(at+".id", apierror.FieldInvalid)
		}
		r.seen[one.id] = true
		made = append(made, one)
		maps.Copy(available, one.provides())
	}
	return made
}

// readWebRequest checks a step that calls a system outside and returns it the way it is stored. keys are the keys of
// the steps before it, which it adds its own to.
func readWebRequest(fields *validate.Fields, path string, given openapi.WorkflowStepWebRequest, available map[string]varType, keys map[string]bool, complete bool, guard URLGuard) webRequest {
	text := func(value *string) string {
		if value == nil {
			return ""
		}
		return *value
	}
	minLength := 0
	if complete {
		minLength = 1
	}
	found := webRequest{key: strings.TrimSpace(text(given.Key))}
	switch {
	case utf8.RuneCountInString(found.key) > MaxStepKeyLength:
		fields.Add(path+".key", apierror.FieldTooLong)
	case found.key != "" && !stepKey.MatchString(found.key):
		fields.Add(path+".key", apierror.FieldInvalid)
	case found.key != "" && keys[found.key]:
		fields.Add(path+".key", apierror.FieldInvalid)
	}
	if found.key != "" {
		keys[found.key] = true
	}

	found.url = fields.Line(path+".url", text(given.Url), minLength, MaxWebRequestURLLength)
	if found.url != "" {
		address, err := url.Parse(found.url)
		switch {
		case err != nil || (address.Scheme != "http" && address.Scheme != "https") || address.Host == "" || address.User != nil || address.Fragment != "":
			fields.Add(path+".url", apierror.FieldInvalid)
		case guard != nil && guard.Allowed(address) != nil:
			fields.Add(path+".url", apierror.FieldNotAllowed)
		}
	}

	if given.Data != nil {
		if len(*given.Data) > MaxWebRequestDataKeys {
			fields.Add(path+".data", apierror.FieldTooLong)
		} else {
			named := map[string]bool{}
			for j, field := range *given.Data {
				at := path + ".data[" + strconv.Itoa(j) + "]"
				key := fields.Line(at+".key", field.Key, minLength, MaxWebRequestDataKeyLength)
				switch {
				case key == "":
				case !dataKey.MatchString(key) || named[key]:
					fields.Add(at+".key", apierror.FieldInvalid)
				}
				named[key] = key != ""
				value := fields.Text(at+".text", field.Text, 0, MaxWebRequestTextLength)
				if complete && slices.ContainsFunc(placeholders(value), func(name string) bool { return available[name] == "" }) {
					fields.Add(at+".text", apierror.FieldInvalid)
				}
				found.data = append(found.data, openapi.WorkflowRequestField{Key: key, Text: value})
			}
		}
	}

	if given.Outputs != nil {
		if len(*given.Outputs) > MaxWebRequestOutputs {
			fields.Add(path+".outputs", apierror.FieldTooLong)
		} else {
			for j, output := range *given.Outputs {
				at := path + ".outputs[" + strconv.Itoa(j) + "]"
				name := strings.TrimSpace(output)
				switch {
				case name == "" && complete:
					fields.Add(at, apierror.FieldRequired)
				case utf8.RuneCountInString(name) > MaxWebRequestOutputNameLen:
					fields.Add(at, apierror.FieldTooLong)
				case name != "" && (!stepKey.MatchString(name) || slices.Contains(found.outputs, name)):
					fields.Add(at, apierror.FieldInvalid)
				}
				found.outputs = append(found.outputs, name)
			}
		}
	}
	// The outputs are named steps.<key>.<name>: without a key, nothing names them.
	if complete && found.key == "" && len(found.outputs) > 0 {
		fields.Add(path+".key", apierror.FieldRequired)
	}
	return found
}

// step checks one step of a known type by its type and returns it the way it is stored; ok is false for a type this
// version does not know and a step that is no object of its type, both noted in fields. start says that the step is
// the first of a workflow that starts by hand, where a form opens when a person starts it.
func (r *treeReader) step(path, kind string, raw openapi.WorkflowStep, available map[string]varType, level int, start bool) (step, bool) {
	fields, withMessage, complete := r.fields, r.withMessage, r.complete
	made := step{kind: kind}
	var err error
	switch kind {
	case stepSendMessage:
		var send openapi.WorkflowStepSendMessage
		if send, err = raw.AsWorkflowStepSendMessage(); err == nil {
			made.id, made.send = send.Id, readSendMessage(fields, path, send, available, withMessage, complete)
		}
	case stepSendButtons:
		var ask openapi.WorkflowStepSendButtons
		if ask, err = raw.AsWorkflowStepSendButtons(); err == nil {
			made.id, made.ask = ask.Id, readSendButtons(fields, path, ask, available, r.keys, withMessage, complete)
		}
	case stepForm:
		var form openapi.WorkflowStepForm
		if form, err = raw.AsWorkflowStepForm(); err == nil {
			made.start = start
			made.id, made.form = form.Id, readFormStep(fields, path, form, available, r.keys, withMessage, complete, start)
		}
	case stepDelay:
		var wait openapi.WorkflowStepDelay
		if wait, err = raw.AsWorkflowStepDelay(); err == nil {
			made.id, made.wait = wait.Id, readDelay(fields, path, wait, complete)
		}
	case stepCondition:
		var check openapi.WorkflowStepCondition
		if check, err = raw.AsWorkflowStepCondition(); err == nil {
			made.id, made.check = check.Id, readCondition(fields, path, check, available, complete)
		}
	case stepAddReaction:
		var react openapi.WorkflowStepAddReaction
		if react, err = raw.AsWorkflowStepAddReaction(); err == nil {
			made.id, made.react = react.Id, readAddReaction(fields, path, react, withMessage, complete)
		}
	case stepAddToChannel:
		var add openapi.WorkflowStepAddToChannel
		if add, err = raw.AsWorkflowStepAddToChannel(); err == nil {
			made.id, made.add = add.Id, readAddToChannel(fields, path, add, available, complete)
		}
	case stepWebRequest:
		var request openapi.WorkflowStepWebRequest
		if request, err = raw.AsWorkflowStepWebRequest(); err == nil {
			made.id, made.request = request.Id, readWebRequest(fields, path, request, available, r.keys, complete, r.guard)
		}
	case stepBranch:
		var split openapi.WorkflowStepBranch
		if split, err = raw.AsWorkflowStepBranch(); err == nil {
			made.id = split.Id
			made.split, made.branches = r.branch(path, split, available, level)
		}
	default:
		fields.Add(path+".type", apierror.FieldInvalid)
		return made, false
	}
	if err != nil {
		fields.Add(path, apierror.FieldInvalid)
		return made, false
	}
	return made, true
}

// branch checks a step that takes one of several ways: at most MaxBranchesPerStep branches, each with a name of at
// most MaxBranchNameLength characters on one line, at most MaxConditionsPerStep comparisons, each as readComparison
// checks it, and its steps; then the steps of otherwise. Each of its lists starts with the variables available at the
// step itself. It stands in the list of the workflow or in a list of a step branch there; one deeper is invalid, also
// in a draft. A published one has at least MinBranchesPerStep branches, each with its name and a comparison. It
// returns the names and comparisons of the branches, and its lists of steps in the order of branches with otherwise
// behind them, also where it is refused.
func (r *treeReader) branch(path string, split openapi.WorkflowStepBranch, available map[string]varType, level int) (openapi.WorkflowStepBranch, [][]step) {
	fields, complete := r.fields, r.complete
	checked := openapi.WorkflowStepBranch{Id: split.Id, Type: openapi.StepBranch, Branches: []openapi.WorkflowBranch{}, Otherwise: []openapi.WorkflowStep{}}
	if level+1 > MaxBranchLevels {
		fields.Add(path+".type", apierror.FieldInvalid)
		return checked, [][]step{nil}
	}
	minLength := 0
	if complete {
		minLength = 1
	}
	given := split.Branches
	switch {
	case len(given) > MaxBranchesPerStep:
		fields.Add(path+".branches", apierror.FieldTooLong)
		given = given[:MaxBranchesPerStep]
	case len(given) < MinBranchesPerStep && complete:
		fields.Add(path+".branches", apierror.FieldTooShort)
	}
	lists := make([][]step, 0, len(given)+1)
	for i, one := range given {
		at := path + ".branches[" + strconv.Itoa(i) + "]"
		name := fields.Line(at+".name", one.Name, minLength, MaxBranchNameLength)
		// The comparisons as those of a condition, at the place of the branch.
		compared := readCondition(fields, at, openapi.WorkflowStepCondition{Conditions: &one.Conditions}, available, complete)
		checked.Branches = append(checked.Branches, openapi.WorkflowBranch{Name: name, Conditions: *compared.Conditions, Steps: []openapi.WorkflowStep{}})
		lists = append(lists, r.list(at+".steps", one.Steps, available, level+1))
	}
	lists = append(lists, r.list(path+".otherwise", split.Otherwise, available, level+1))
	return checked, lists
}

// takes checks that a part of a step that comes in kinds holds the one field its kind takes: a field of another kind
// is not_allowed, and its own is required for a published workflow.
func takes(fields *validate.Fields, field string, own, given, complete bool) {
	switch {
	case !own && given:
		fields.Add(field, apierror.FieldNotAllowed)
	case own && !given && complete:
		fields.Add(field, apierror.FieldRequired)
	}
}

// delayUnits are how long one of each unit of a step delay is.
var delayUnits = map[openapi.WorkflowStepDelayUnit]time.Duration{
	openapi.DelayMinutes: time.Minute,
	openapi.DelayHours:   time.Hour,
	openapi.DelayDays:    24 * time.Hour,
}

// maxDelay is the longest wait of a step delay.
const maxDelay = MaxDelayDays * 24 * time.Hour

// delayOf returns how long a step delay waits; ok is false for one that does not say or says too much.
func delayOf(wait openapi.WorkflowStepDelay) (time.Duration, bool) {
	if wait.Amount == nil || wait.Unit == nil {
		return 0, false
	}
	unit, ok := delayUnits[*wait.Unit]
	amount := *wait.Amount
	if !ok || amount < 1 || int64(amount) > int64(maxDelay/unit) {
		return 0, false
	}
	return time.Duration(amount) * unit, true
}

// readDelay checks a step that waits: an amount of minutes, hours or days, at least a minute and at most
// MaxDelayDays days. A draft may leave both out.
func readDelay(fields *validate.Fields, path string, wait openapi.WorkflowStepDelay, complete bool) openapi.WorkflowStepDelay {
	checked := openapi.WorkflowStepDelay{Id: wait.Id, Type: openapi.StepDelay, Amount: wait.Amount, Unit: wait.Unit}
	switch {
	case wait.Unit == nil && complete:
		fields.Add(path+".unit", apierror.FieldRequired)
	case wait.Unit != nil && !wait.Unit.Valid():
		fields.Add(path+".unit", apierror.FieldInvalid)
	}
	switch {
	case wait.Amount == nil && complete:
		fields.Add(path+".amount", apierror.FieldRequired)
	case wait.Amount == nil:
	case *wait.Amount < 1 || *wait.Amount > int(maxDelay/time.Minute):
		fields.Add(path+".amount", apierror.FieldInvalid)
	case wait.Unit != nil && wait.Unit.Valid():
		if _, ok := delayOf(wait); !ok {
			fields.Add(path+".amount", apierror.FieldInvalid)
		}
	}
	return checked
}

// readCondition checks a step that goes on only if: 1 to MaxConditionsPerStep comparisons, each as readComparison
// checks it. A draft may have none.
func readCondition(fields *validate.Fields, path string, check openapi.WorkflowStepCondition, available map[string]varType, complete bool) openapi.WorkflowStepCondition {
	checked := openapi.WorkflowStepCondition{Id: check.Id, Type: openapi.StepCondition}
	var given []openapi.WorkflowComparison
	if check.Conditions != nil {
		given = *check.Conditions
	}
	switch {
	case len(given) > MaxConditionsPerStep:
		fields.Add(path+".conditions", apierror.FieldTooLong)
		given = given[:MaxConditionsPerStep]
	case len(given) == 0 && complete:
		fields.Add(path+".conditions", apierror.FieldRequired)
	}
	kept := make([]openapi.WorkflowComparison, 0, len(given))
	for j, one := range given {
		kept = append(kept, readComparison(fields, path+".conditions["+strconv.Itoa(j)+"]", one, available, complete))
	}
	checked.Conditions = &kept
	return checked
}

// readAddReaction checks a step that reacts to the message of the trigger: one emoji, and a trigger that has a
// message. A draft may leave the emoji out and have any trigger, since its trigger changes while it is a draft.
func readAddReaction(fields *validate.Fields, path string, react openapi.WorkflowStepAddReaction, withMessage, complete bool) openapi.WorkflowStepAddReaction {
	checked := openapi.WorkflowStepAddReaction{Id: react.Id, Type: openapi.StepAddReaction}
	emoji := ""
	if react.Emoji != nil {
		emoji = strings.TrimSpace(*react.Emoji)
	}
	switch {
	case emoji == "" && complete:
		fields.Add(path+".emoji", apierror.FieldRequired)
	case emoji != "" && !validate.IsEmoji(emoji):
		fields.Add(path+".emoji", apierror.FieldInvalid)
	}
	checked.Emoji = &emoji
	if complete && !withMessage {
		fields.Add(path+".type", apierror.FieldInvalid)
	}
	return checked
}

// readAddToChannel checks a step that adds a member to a channel: a member the step names or a variable that holds
// one, and the channel of the run or one the step names. A draft may leave both out.
func readAddToChannel(fields *validate.Fields, path string, add openapi.WorkflowStepAddToChannel, available map[string]varType, complete bool) openapi.WorkflowStepAddToChannel {
	checked := openapi.WorkflowStepAddToChannel{Id: add.Id, Type: openapi.StepAddToChannel}
	switch who := add.Member; {
	case who == nil:
		if complete {
			fields.Add(path+".member", apierror.FieldRequired)
		}
	case !who.Kind.Valid():
		fields.Add(path+".member.kind", apierror.FieldInvalid)
	default:
		member := openapi.WorkflowStepMember{Kind: who.Kind}
		named, variable := who.Kind == openapi.StepMemberNamed, who.Kind == openapi.StepMemberVariable
		takes(fields, path+".member.memberId", named, who.MemberId != nil && *who.MemberId != uuid.Nil, complete)
		takes(fields, path+".member.variable", variable, who.Variable != nil && *who.Variable != "", complete)
		switch {
		case named:
			member.MemberId = who.MemberId
		case variable && who.Variable != nil:
			member.Variable = who.Variable
			readMemberVariable(fields, path+".member.variable", *who.Variable, available, complete)
		}
		checked.Member = &member
	}
	switch into := add.Channel; {
	case into == nil:
		if complete {
			fields.Add(path+".channel", apierror.FieldRequired)
		}
	case !into.Kind.Valid():
		fields.Add(path+".channel.kind", apierror.FieldInvalid)
	default:
		channel := openapi.WorkflowStepChannel{Kind: into.Kind}
		named := into.Kind == openapi.StepChannelNamed
		takes(fields, path+".channel.conversationId", named, into.ConversationId != nil && *into.ConversationId != uuid.Nil, complete)
		if named {
			channel.ConversationId = into.ConversationId
		}
		checked.Channel = &channel
	}
	return checked
}

// readMemberVariable checks the name of a variable that is to hold a member: spelled as a variable is, and, for a
// published workflow, one of the type member that is available at the step.
func readMemberVariable(fields *validate.Fields, field, name string, available map[string]varType, complete bool) {
	switch {
	case utf8.RuneCountInString(name) > maxVariableNameLength:
		fields.Add(field, apierror.FieldTooLong)
	case name != "" && !variableName.MatchString(name):
		fields.Add(field, apierror.FieldInvalid)
	case complete && name != "" && available[name] != typeMember:
		fields.Add(field, apierror.FieldInvalid)
	}
}

// readTrigger checks what a trigger of a known kind takes: the keywords of message_posted, each on one line and
// without the space around it, the emoji of reaction_added, the variables of webhook and the time of schedule
// (readSchedule). A draft may leave out what its kind takes, and a keyword or the key of a variable empty.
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
	case triggerSchedule:
		planned, err := given.AsWorkflowTriggerSchedule()
		if err != nil {
			fields.Add("trigger", apierror.FieldInvalid)
			return found
		}
		found.schedule = readSchedule(fields, planned, complete)
	}
	return found
}

// readVariables checks the variables of the trigger webhook: at most MaxTriggerVariables, each with a key of its own
// in the spelling of stepKey and a type this version knows. A draft may leave a key empty.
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
		case !stepKey.MatchString(one.Key) || seen[one.Key]:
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

// readSendButtons checks a step that sends a message with buttons and returns it the way it is stored, with what it
// leaves out filled in: everybody chooses, the buttons look plain and stay open ButtonsDefaultHours. keys are the
// keys of the steps before it; withMessage says whether the trigger starts a run on a message.
func readSendButtons(fields *validate.Fields, path string, ask openapi.WorkflowStepSendButtons, available map[string]varType, keys map[string]bool, withMessage, complete bool) openapi.WorkflowStepSendButtons {
	// What it sends, it checks as a step that sends a message does.
	sent := readSendMessage(fields, path, openapi.WorkflowStepSendMessage{Id: ask.Id, Type: openapi.SendMessage, To: ask.To, Text: ask.Text}, available, withMessage, complete)
	checked := openapi.WorkflowStepSendButtons{Id: ask.Id, Type: openapi.SendButtons, To: sent.To, Text: sent.Text}
	minLength := 0
	if complete {
		minLength = 1
	}
	checked.Key = readKey(fields, path, ask.Key, keys, complete)
	buttons := []openapi.WorkflowButton{}
	if ask.Buttons != nil {
		buttons = *ask.Buttons
	}
	switch {
	case len(buttons) > chat.MaxButtonsPerMessage:
		fields.Add(path+".buttons", apierror.FieldTooLong)
		buttons = buttons[:chat.MaxButtonsPerMessage]
	case len(buttons) == 0 && complete:
		fields.Add(path+".buttons", apierror.FieldRequired)
	}
	stored := make([]openapi.WorkflowButton, 0, len(buttons))
	for j, button := range buttons {
		at := path + ".buttons[" + strconv.Itoa(j) + "]"
		label := fields.Line(at+".label", button.Label, minLength, chat.MaxButtonLabelLength)
		// The label of the chosen button is what the run goes on with: each says something else.
		if label != "" && slices.ContainsFunc(stored, func(other openapi.WorkflowButton) bool { return other.Label == label }) {
			fields.Add(at+".label", apierror.FieldInvalid)
		}
		style := openapi.ButtonPlain
		if button.Style != nil {
			style = *button.Style
		}
		if !style.Valid() {
			fields.Add(at+".style", apierror.FieldInvalid)
		}
		stored = append(stored, openapi.WorkflowButton{Label: label, Style: &style})
	}
	checked.Buttons = &stored
	checked.Choosers = readChoosers(fields, path+".choosers", ask.Choosers, sent.To, available, complete)
	checked.ExpiresInHours = readHours(fields, path, ask.ExpiresInHours)
	return checked
}

// readKey checks the key of a step that provides variables. keys are the keys of the steps before it.
func readKey(fields *validate.Fields, path string, given *string, keys map[string]bool, complete bool) *string {
	if given == nil || *given == "" {
		if complete {
			fields.Add(path+".key", apierror.FieldRequired)
		}
		return nil
	}
	key := *given
	switch {
	case utf8.RuneCountInString(key) > MaxStepKeyLength:
		fields.Add(path+".key", apierror.FieldTooLong)
	case !stepKey.MatchString(key) || keys[key]:
		fields.Add(path+".key", apierror.FieldInvalid)
	}
	keys[key] = true
	return &key
}

// readHours checks how long the buttons or the form of a step stay open: ButtonsDefaultHours unless set.
func readHours(fields *validate.Fields, path string, given *int) *int {
	hours := chat.ButtonsDefaultHours
	if given != nil {
		hours = *given
		if hours < chat.ButtonsMinHours || hours > chat.ButtonsMaxHours {
			fields.Add(path+".expiresInHours", apierror.FieldInvalid)
		}
	}
	return &hours
}

// readFormStep checks a step that collects answers in a form and returns it the way it is stored, with what it leaves out
// filled in, as for a step with buttons: the button says "Open form", everybody fills it in, and it stays open
// ButtonsDefaultHours. A form that opens when the workflow starts (start) sends no message: what the message needs is
// kept as a draft keeps it and not asked for.
func readFormStep(fields *validate.Fields, path string, given openapi.WorkflowStepForm, available map[string]varType, keys map[string]bool, withMessage, complete, start bool) openapi.WorkflowStepForm {
	checked := openapi.WorkflowStepForm{Id: given.Id, Type: openapi.WorkflowStepFormTypeForm}
	checked.Key = readKey(fields, path, given.Key, keys, complete)
	title, intro := "", ""
	if given.Title != nil {
		title = *given.Title
	}
	if given.Intro != nil {
		intro = *given.Intro
	}
	var list []openapi.FormField
	if given.Fields != nil {
		list = *given.Fields
	}
	form := chat.ReadForm(fields, path, title, intro, list, complete)
	checked.Title, checked.Intro, checked.Fields = &form.Title, &form.Intro, &form.Fields
	message := complete && !start
	checked.To = readDestination(fields, path, given.To, available, withMessage, message)
	label := chat.DefaultFormButton
	if given.ButtonLabel != nil && strings.TrimSpace(*given.ButtonLabel) != "" {
		label = fields.Line(path+".buttonLabel", *given.ButtonLabel, 1, chat.MaxButtonLabelLength)
	}
	checked.ButtonLabel = &label
	checked.Choosers = readChoosers(fields, path+".choosers", given.Choosers, checked.To, available, message)
	checked.ExpiresInHours = readHours(fields, path, given.ExpiresInHours)
	return checked
}

// readChoosers checks who may choose a button of a step. A direct message goes to one person, who chooses: there
// it is everybody.
func readChoosers(fields *validate.Fields, path string, given *openapi.WorkflowChoosers, to *openapi.WorkflowDestination, available map[string]varType, complete bool) *openapi.WorkflowChoosers {
	checked := &openapi.WorkflowChoosers{Kind: openapi.ChoosersEveryone}
	if given == nil {
		return checked
	}
	checked.Kind = given.Kind
	if !given.Kind.Valid() {
		fields.Add(path+".kind", apierror.FieldInvalid)
		return checked
	}
	if direct(to, available) && given.Kind != openapi.ChoosersEveryone {
		fields.Add(path+".kind", apierror.FieldNotAllowed)
	}
	members := given.Kind == openapi.ChoosersMembers
	var ids []uuid.UUID
	if given.MemberIds != nil {
		ids = *given.MemberIds
	}
	var names []string
	if given.Variables != nil {
		names = *given.Variables
	}
	if !members {
		if len(ids) > 0 {
			fields.Add(path+".memberIds", apierror.FieldNotAllowed)
		}
		if len(names) > 0 {
			fields.Add(path+".variables", apierror.FieldNotAllowed)
		}
	}
	switch given.Kind {
	case openapi.ChoosersStarter:
		// Whoever started the run is the member of its trigger.
		if complete && available[variableMember] != typeMember {
			fields.Add(path+".kind", apierror.FieldInvalid)
		}
	case openapi.ChoosersMembers:
		// Each once: what publishing finds wrong with one names it by its position, which must be the request's.
		keptIDs := []uuid.UUID{}
		for k, id := range ids {
			if id == uuid.Nil || slices.Contains(keptIDs, id) {
				fields.Add(path+".memberIds["+strconv.Itoa(k)+"]", apierror.FieldInvalid)
			}
			if !slices.Contains(keptIDs, id) {
				keptIDs = append(keptIDs, id)
			}
		}
		keptNames := []string{}
		for k, name := range names {
			at := path + ".variables[" + strconv.Itoa(k) + "]"
			switch {
			case utf8.RuneCountInString(name) > maxVariableNameLength:
				fields.Add(at, apierror.FieldTooLong)
			case !variableName.MatchString(name) || slices.Contains(keptNames, name):
				fields.Add(at, apierror.FieldInvalid)
			case complete && available[name] != typeMember:
				// Only a variable that holds a member names somebody who may choose.
				fields.Add(at, apierror.FieldInvalid)
			}
			if !slices.Contains(keptNames, name) {
				keptNames = append(keptNames, name)
			}
		}
		switch total := len(keptIDs) + len(keptNames); {
		case total > chat.MaxChoosersPerMessage:
			fields.Add(path+".memberIds", apierror.FieldTooLong)
		case total == 0 && complete:
			fields.Add(path+".memberIds", apierror.FieldRequired)
		}
		checked.MemberIds, checked.Variables = &keptIDs, &keptNames
	}
	return checked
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
	checked.To = readDestination(fields, path, send.To, available, withMessage, complete)
	return checked
}

// readDestination checks where a step sends and returns it the way it is stored; nil where it does not say. withMessage
// says whether the trigger starts a run on a message, whose thread a reply can go into.
func readDestination(fields *validate.Fields, path string, given *openapi.WorkflowDestination, available map[string]varType, withMessage, complete bool) *openapi.WorkflowDestination {
	if given == nil {
		if complete {
			fields.Add(path+".to", apierror.FieldRequired)
		}
		return nil
	}
	to := openapi.WorkflowDestination{Kind: given.Kind}
	if !to.Kind.Valid() {
		fields.Add(path+".to.kind", apierror.FieldInvalid)
		return nil
	}
	// Each kind takes the one field that belongs to it.
	at := path + ".to."
	takes(fields, at+"conversationId", to.Kind == openapi.WorkflowDestinationKindChannel, given.ConversationId != nil && *given.ConversationId != uuid.Nil, complete)
	takes(fields, at+"memberId", to.Kind == openapi.WorkflowDestinationKindMember, given.MemberId != nil && *given.MemberId != uuid.Nil, complete)
	takes(fields, at+"variable", to.Kind == openapi.WorkflowDestinationKindVariable, given.Variable != nil && *given.Variable != "", complete)
	switch to.Kind {
	case openapi.WorkflowDestinationKindChannel:
		to.ConversationId = given.ConversationId
	case openapi.WorkflowDestinationKindMember:
		to.MemberId = given.MemberId
	case openapi.WorkflowDestinationKindThread:
		// A reply goes into the thread of the message that started the run: a trigger without one has none.
		if complete && !withMessage {
			fields.Add(path+".to.kind", apierror.FieldInvalid)
		}
	case openapi.WorkflowDestinationKindVariable:
		if given.Variable == nil {
			break
		}
		to.Variable = given.Variable
		switch name := *given.Variable; {
		case utf8.RuneCountInString(name) > maxVariableNameLength:
			fields.Add(path+".to.variable", apierror.FieldTooLong)
		case name != "" && !variableName.MatchString(name):
			fields.Add(path+".to.variable", apierror.FieldInvalid)
		case complete && name != "" && available[name] != typeMember && available[name] != typeChannel:
			// A message goes to a member, as a direct message, or into a channel: only a variable that holds one
			// names where it goes.
			fields.Add(path+".to.variable", apierror.FieldInvalid)
		}
	}
	return &to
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

// dueAfter returns the step that is due after a step that came to its end: after a step branch the first step of
// the way it took, and after another step, or after a way without steps, the one next returns. It reports false
// when the run is through.
func dueAfter(steps []step, current step, taken *int) (uuid.UUID, bool) {
	if current.kind == stepBranch && taken != nil {
		if way := current.way(*taken); len(way) > 0 {
			return way[0].id, true
		}
	}
	return next(steps, current.id)
}

// walk calls visit for every step of the tree, a step before the steps it holds, with its path as a field error names
// it: steps[2], steps[2].branches[0].steps[1], steps[2].otherwise[0].
func walk(steps []step, path string, visit func(one step, at string)) {
	for i, one := range steps {
		at := path + "[" + strconv.Itoa(i) + "]"
		visit(one, at)
		for list, inner := range one.branches {
			walk(inner, one.listPath(at, list), visit)
		}
	}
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

// webRequests returns the web request steps of the tree.
func webRequests(steps []step) []step {
	var found []step
	for _, one := range all(steps) {
		if one.kind == stepWebRequest {
			found = append(found, one)
		}
	}
	return found
}

// requestsOf reads the web request steps of stored steps without checking them, also next to a step only a later
// release knows: for what a list says about a workflow, which no unknown step should keep from showing.
func requestsOf(steps []byte) []step {
	list, err := storedSteps(steps)
	if err != nil {
		return nil
	}
	return requestsIn(list)
}

// requestsIn reads the web request steps of a list and of the lists of each step branch in it, a step branch's before
// the steps behind it, as all orders them.
func requestsIn(list []openapi.WorkflowStep) []step {
	var found []step
	for _, raw := range list {
		kind, err := raw.Discriminator()
		switch {
		case err != nil:
		case kind == stepBranch:
			split, err := raw.AsWorkflowStepBranch()
			if err != nil {
				continue
			}
			for _, branch := range split.Branches {
				found = append(found, requestsIn(branch.Steps)...)
			}
			found = append(found, requestsIn(split.Otherwise)...)
		case kind == stepWebRequest:
			given, err := raw.AsWorkflowStepWebRequest()
			if err != nil {
				continue
			}
			read := webRequest{}
			if given.Url != nil {
				read.url = *given.Url
			}
			if given.Data != nil {
				read.data = *given.Data
			}
			found = append(found, step{id: given.Id, kind: stepWebRequest, request: read})
		}
	}
	return found
}

// hostsCalled returns the hosts the web request steps call, each once and in the order of the steps, as the guard
// connects to them (hostOf).
func hostsCalled(steps []step) []string {
	hosts := []string{}
	for _, one := range webRequests(steps) {
		address, err := url.Parse(one.request.url)
		if err != nil {
			continue
		}
		if host := hostOf(address); host != "" && !slices.Contains(hosts, host) {
			hosts = append(hosts, host)
		}
	}
	return hosts
}

// sendsMessageText reports whether a web request step sends the text of a message out: a field of its call names
// the variable that holds it.
func sendsMessageText(steps []step) bool {
	for _, one := range webRequests(steps) {
		for _, field := range one.request.data {
			if slices.Contains(placeholders(field.Text), variableMessageText) {
				return true
			}
		}
	}
	return false
}

// channelsNamed returns the channels the bot acts in that the steps name: as a destination, and as the channel a step
// adds somebody to; each once and in the order of their ID, as several conversations are locked. A channel a
// condition compares with is none of them (channelsCompared).
func channelsNamed(steps []step) []uuid.UUID {
	var ids []uuid.UUID
	for _, one := range all(steps) {
		if to := one.destination(); to != nil && to.Kind == openapi.WorkflowDestinationKindChannel && to.ConversationId != nil {
			ids = append(ids, *to.ConversationId)
		}
		if into := addedTo(one); into != nil {
			ids = append(ids, *into)
		}
	}
	return sortedIDs(ids)
}

// sortedIDs returns IDs each once, in their order.
func sortedIDs(ids []uuid.UUID) []uuid.UUID {
	slices.SortFunc(ids, func(a, b uuid.UUID) int { return slices.Compare(a[:], b[:]) })
	return slices.Compact(ids)
}

// addedTo returns the channel a step that adds somebody names; nil for the channel of the run and any other step.
func addedTo(one step) *uuid.UUID {
	if one.kind != stepAddToChannel || one.add.Channel == nil || one.add.Channel.Kind != openapi.StepChannelNamed {
		return nil
	}
	return one.add.Channel.ConversationId
}

// addedMember returns the member a step that adds somebody names; nil for a variable and any other step.
func addedMember(one step) *uuid.UUID {
	if one.kind != stepAddToChannel || one.add.Member == nil || one.add.Member.Kind != openapi.StepMemberNamed {
		return nil
	}
	return one.add.Member.MemberId
}

// membersNamed returns the members the steps name, each once: as the recipient of a direct message, as somebody
// who may choose a button or fill in a form, as whom a step adds to a channel, and as whom a condition or a branch
// compares with.
func membersNamed(steps []step) []uuid.UUID {
	var ids []uuid.UUID
	add := func(id uuid.UUID) {
		if !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}
	for _, one := range all(steps) {
		if to := one.destination(); to != nil && to.Kind == openapi.WorkflowDestinationKindMember && to.MemberId != nil {
			add(*to.MemberId)
		}
		for _, id := range choosersNamed(one) {
			add(id)
		}
		if id := addedMember(one); id != nil {
			add(*id)
		}
		for _, comparison := range comparedIn(one) {
			if comparison.MemberId != nil {
				add(*comparison.MemberId)
			}
		}
	}
	return ids
}

// channelsCompared returns the channels the conditions and the branches of the steps compare with, each once and in
// the order of their ID. The bot joins none of them.
func channelsCompared(steps []step) []uuid.UUID {
	var ids []uuid.UUID
	for _, one := range all(steps) {
		for _, comparison := range comparedIn(one) {
			if comparison.ConversationId != nil {
				ids = append(ids, *comparison.ConversationId)
			}
		}
	}
	return sortedIDs(ids)
}

// comparisonsOf returns the comparisons of a step condition; none for any other step.
func comparisonsOf(one step) []openapi.WorkflowComparison {
	if one.kind != stepCondition || one.check.Conditions == nil {
		return nil
	}
	return *one.check.Conditions
}

// branchesOf returns the branches of a step branch with their names and comparisons; none for any other step.
func branchesOf(one step) []openapi.WorkflowBranch {
	if one.kind != stepBranch {
		return nil
	}
	return one.split.Branches
}

// comparedIn returns every comparison of a step: those of a condition, and those of every branch of a step branch.
func comparedIn(one step) []openapi.WorkflowComparison {
	compared := slices.Clone(comparisonsOf(one))
	for _, branch := range branchesOf(one) {
		compared = append(compared, branch.Conditions...)
	}
	return compared
}

// choosersNamed returns the members a step names as those who may choose a button or fill in a form.
func choosersNamed(one step) []uuid.UUID {
	choosers := one.choosers()
	if choosers == nil || choosers.Kind != openapi.ChoosersMembers || choosers.MemberIds == nil {
		return nil
	}
	return *choosers.MemberIds
}
