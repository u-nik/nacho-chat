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
// API carries them, checked and without anything the description does not name. The triggers are the start by hand
// and what happens in a channel (a message with a keyword, a reaction, a person joining); the steps are send_message
// and send_buttons. Every later part adds a kind here.

const (
	triggerManual        = string(openapi.Manual)
	triggerMessagePosted = string(openapi.MessagePosted)
	triggerReactionAdded = string(openapi.ReactionAdded)
	triggerMemberJoined  = string(openapi.WorkflowTriggerMemberJoinedKindMemberJoined)
	stepSendMessage      = string(openapi.SendMessage)
	stepSendButtons      = string(openapi.SendButtons)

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

	// maxVariableNameLength bounds the name of a variable a destination names.
	maxVariableNameLength = 80
	// maxStepKeyLength bounds the key of a step that provides variables.
	maxStepKeyLength = 32

	// The variables a step of the type send_buttons provides, behind steps.<key>.: the label of the chosen button and
	// who chose it.
	variableButton  = "button"
	variableChooser = "member"

	// MaxTriggerKeywords and MaxTriggerKeywordLength bound the keywords of a trigger on messages.
	MaxTriggerKeywords      = 10
	MaxTriggerKeywordLength = 50
)

// stepKey is how the key of a step is spelled: it names the step's variables, steps.<key>.<name>.
var stepKey = regexp.MustCompile(`^[a-z][a-z0-9_]*$`)

// variableName is how the name of a variable is spelled: parts of lower case letters, digits and underscores, each
// starting with a letter, joined by dots (trigger.member, steps.<key>.<name>).
var variableName = regexp.MustCompile(`^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$`)

// errUnknownDefinition means a stored trigger or step this version does not know: a later release wrote it. Whoever
// meets it stops instead of skipping the step, and the job of a run tries again, until a pod of that release takes it.
var errUnknownDefinition = errors.New("workflows: the workflow holds a trigger or a step this version does not know")

// triggerVariables are the variables each kind of trigger provides, with their types as a text shows them. A step
// that provides variables adds its own for the steps that certainly run after it (step.provides). The text and the
// link of a message are texts: a run keeps the message, and a step reads them when it runs (resolve).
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
	// branches are the lists of steps a step holds itself. No type has any yet; whatever looks for a step or for
	// the one that is due next follows them all the same, so that the stored format is a tree from the start.
	branches [][]step
}

// destination is where a step sends, whichever its type; nil where it does not say yet.
func (s step) destination() *openapi.WorkflowDestination {
	if s.kind == stepSendButtons {
		return s.ask.To
	}
	return s.send.To
}

// text is the text a step sends, with its placeholders; nil where it does not say yet.
func (s step) text() *string {
	if s.kind == stepSendButtons {
		return s.ask.Text
	}
	return s.send.Text
}

// provides returns the variables a step provides to the steps that certainly run after it, with their types.
func (s step) provides() map[string]varType {
	if s.kind != stepSendButtons || s.ask.Key == nil || !stepKey.MatchString(*s.ask.Key) {
		return nil
	}
	prefix := "steps." + *s.ask.Key + "."
	return map[string]varType{prefix + variableButton: typeText, prefix + variableChooser: typeMember}
}

// direct reports whether a destination is a direct message to one member.
func direct(to *openapi.WorkflowDestination) bool {
	return to != nil && (to.Kind == openapi.WorkflowDestinationKindMember || to.Kind == openapi.WorkflowDestinationKindVariable)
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
		var err error
		if one.kind == stepSendButtons {
			err = list[i].FromWorkflowStepSendButtons(one.ask)
		} else {
			err = list[i].FromWorkflowStepSendMessage(one.send)
		}
		if err != nil {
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
// step with its destination and its text (and a step with buttons with its key and its buttons), and every
// placeholder and every variable a step names available at its step.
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
	// What a step names must be available at it: the trigger's variables and those of the steps before it.
	available := maps.Clone(triggerVariables[found.trigger.kind])
	withMessage := hasMessage(found.trigger.kind)
	if available == nil {
		available = map[string]varType{}
	}
	seen := map[uuid.UUID]bool{}
	keys := map[string]bool{}
	for i, raw := range steps {
		path := "steps[" + strconv.Itoa(i) + "]"
		kind, err := raw.Discriminator()
		switch {
		case err != nil || kind == "":
			fields.Add(path+".type", apierror.FieldRequired)
			continue
		case kind != stepSendMessage && kind != stepSendButtons:
			fields.Add(path+".type", apierror.FieldInvalid)
			continue
		}
		made := step{kind: kind}
		if kind == stepSendButtons {
			ask, err := raw.AsWorkflowStepSendButtons()
			if err != nil {
				fields.Add(path, apierror.FieldInvalid)
				continue
			}
			made.id, made.ask = ask.Id, readSendButtons(fields, path, ask, available, keys, withMessage, complete)
		} else {
			send, err := raw.AsWorkflowStepSendMessage()
			if err != nil {
				fields.Add(path, apierror.FieldInvalid)
				continue
			}
			made.id, made.send = send.Id, readSendMessage(fields, path, send, available, withMessage, complete)
		}
		switch {
		case made.id == uuid.Nil:
			fields.Add(path+".id", apierror.FieldRequired)
		case seen[made.id]:
			fields.Add(path+".id", apierror.FieldInvalid)
		}
		seen[made.id] = true
		found.steps = append(found.steps, made)
		maps.Copy(available, made.provides())
	}
	return found
}

// readTrigger checks what a trigger of a known kind takes: the keywords of message_posted, each on one line and
// without the space around it, and the emoji of reaction_added. A draft may leave both out, and a keyword empty.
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
	if ask.Key != nil && *ask.Key != "" {
		key := *ask.Key
		switch {
		case utf8.RuneCountInString(key) > maxStepKeyLength:
			fields.Add(path+".key", apierror.FieldTooLong)
		case !stepKey.MatchString(key) || keys[key]:
			fields.Add(path+".key", apierror.FieldInvalid)
		}
		keys[key] = true
		checked.Key = &key
	} else if complete {
		fields.Add(path+".key", apierror.FieldRequired)
	}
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
	hours := chat.ButtonsDefaultHours
	if ask.ExpiresInHours != nil {
		hours = *ask.ExpiresInHours
		if hours < chat.ButtonsMinHours || hours > chat.ButtonsMaxHours {
			fields.Add(path+".expiresInHours", apierror.FieldInvalid)
		}
	}
	checked.ExpiresInHours = &hours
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
	if direct(to) && given.Kind != openapi.ChoosersEveryone {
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
		if to := one.destination(); to != nil && to.Kind == openapi.WorkflowDestinationKindChannel && to.ConversationId != nil {
			ids = append(ids, *to.ConversationId)
		}
	}
	slices.SortFunc(ids, func(a, b uuid.UUID) int { return slices.Compare(a[:], b[:]) })
	return slices.Compact(ids)
}

// membersNamed returns the members the steps name, each once: as the recipient of a direct message, and as
// somebody who may choose a button.
func membersNamed(steps []step) []uuid.UUID {
	var ids []uuid.UUID
	for _, one := range all(steps) {
		to := one.destination()
		if to != nil && to.Kind == openapi.WorkflowDestinationKindMember && to.MemberId != nil && !slices.Contains(ids, *to.MemberId) {
			ids = append(ids, *to.MemberId)
		}
		for _, id := range choosersNamed(one) {
			if !slices.Contains(ids, id) {
				ids = append(ids, id)
			}
		}
	}
	return ids
}

// choosersNamed returns the members a step names as those who may choose a button.
func choosersNamed(one step) []uuid.UUID {
	if one.kind != stepSendButtons || one.ask.Choosers == nil || one.ask.Choosers.Kind != openapi.ChoosersMembers || one.ask.Choosers.MemberIds == nil {
		return nil
	}
	return *one.ask.Choosers.MemberIds
}
