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
// and what happens in a channel (a message with a keyword, a reaction, a person joining); the steps are send_message,
// send_buttons and form. Every later part adds a kind here.

const (
	triggerManual        = string(openapi.Manual)
	triggerMessagePosted = string(openapi.MessagePosted)
	triggerReactionAdded = string(openapi.ReactionAdded)
	triggerMemberJoined  = string(openapi.WorkflowTriggerMemberJoinedKindMemberJoined)
	stepSendMessage      = string(openapi.SendMessage)
	stepSendButtons      = string(openapi.SendButtons)
	stepForm             = string(openapi.WorkflowStepFormTypeForm)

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
	// form is the form a step of the type form collects answers in.
	form openapi.WorkflowStepForm
	// start says that the step is a form that opens when a person starts the workflow: the first step of a workflow
	// that starts by hand. The start carries its answers, and it sends nothing.
	start bool
	// branches are the lists of steps a step holds itself. No type has any yet; whatever looks for a step or for
	// the one that is due next follows them all the same, so that the stored format is a tree from the start.
	branches [][]step
}

// destination is where a step sends, whichever its type; nil where it does not say yet, and for a form that opens
// when the workflow starts, which sends nothing.
func (s step) destination() *openapi.WorkflowDestination {
	switch s.kind {
	case stepSendButtons:
		return s.ask.To
	case stepForm:
		if s.start {
			return nil
		}
		return s.form.To
	}
	return s.send.To
}

// text is the text a step sends, with its placeholders; nil where it does not say yet and for a form, whose message
// is its title and its introduction (formText).
func (s step) text() *string {
	switch s.kind {
	case stepSendButtons:
		return s.ask.Text
	case stepForm:
		return nil
	}
	return s.send.Text
}

// key is the key of a step that provides variables; nil for one that provides none.
func (s step) key() *string {
	switch s.kind {
	case stepSendButtons:
		return s.ask.Key
	case stepForm:
		return s.form.Key
	}
	return nil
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
	key := s.key()
	if key == nil || !stepKey.MatchString(*key) {
		return nil
	}
	prefix := "steps." + *key + "."
	if s.kind == stepSendButtons {
		return map[string]varType{prefix + variableButton: typeText, prefix + variableChooser: typeMember}
	}
	provided := map[string]varType{prefix + chat.FormFiller: typeMember}
	if s.form.Fields != nil {
		for _, field := range *s.form.Fields {
			if stepKey.MatchString(field.Key) && field.Key != chat.FormFiller && field.Type.Valid() {
				provided[prefix+field.Key] = answerType(field.Type)
			}
		}
	}
	return provided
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
		switch one.kind {
		case stepSendButtons:
			err = list[i].FromWorkflowStepSendButtons(one.ask)
		case stepForm:
			err = list[i].FromWorkflowStepForm(one.form)
		default:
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
// step with its destination and its text (a step with buttons with its key and its buttons, a form with its key, its
// title and its fields), and every placeholder and every variable a step names available at its step. A form as the
// first step of a workflow that starts by hand opens when a person starts it; anywhere else it sends its message.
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
		case kind != stepSendMessage && kind != stepSendButtons && kind != stepForm:
			fields.Add(path+".type", apierror.FieldInvalid)
			continue
		}
		made := step{kind: kind}
		switch kind {
		case stepSendButtons:
			ask, err := raw.AsWorkflowStepSendButtons()
			if err != nil {
				fields.Add(path, apierror.FieldInvalid)
				continue
			}
			made.id, made.ask = ask.Id, readSendButtons(fields, path, ask, available, keys, withMessage, complete)
		case stepForm:
			form, err := raw.AsWorkflowStepForm()
			if err != nil {
				fields.Add(path, apierror.FieldInvalid)
				continue
			}
			made.start = i == 0 && found.trigger.kind == triggerManual
			made.id, made.form = form.Id, readFormStep(fields, path, form, available, keys, withMessage, complete, made.start)
		default:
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
	case utf8.RuneCountInString(key) > maxStepKeyLength:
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
		return nil
	}
	takes("conversationId", to.Kind == openapi.WorkflowDestinationKindChannel, given.ConversationId != nil && *given.ConversationId != uuid.Nil)
	takes("memberId", to.Kind == openapi.WorkflowDestinationKindMember, given.MemberId != nil && *given.MemberId != uuid.Nil)
	takes("variable", to.Kind == openapi.WorkflowDestinationKindVariable, given.Variable != nil && *given.Variable != "")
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
// somebody who may choose a button or fill in a form.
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

// choosersNamed returns the members a step names as those who may choose a button or fill in a form.
func choosersNamed(one step) []uuid.UUID {
	choosers := one.choosers()
	if choosers == nil || choosers.Kind != openapi.ChoosersMembers || choosers.MemberIds == nil {
		return nil
	}
	return *choosers.MemberIds
}
