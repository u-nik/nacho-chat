package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// A form (docs/specification.md 3.7, 3.25) is the second kind of the buttons of a message: one button opens it, and
// sending it decides, as a choice does, with the same rules of who may and until when. The message carries the form
// (message_actions.form); whoever may fill it in reads it through a route of its own, and the answers of the form sent
// wait in the row until the run that waits for them takes them into its variables (TakeAnswers). A run that begins with
// a form gets the answers with its start instead; both ways check them with CheckAnswers.

// Limits of forms. Clients read them from x-limits of openapi/openapi.yaml; a test keeps both in step.
const (
	MaxFormFields         = 20
	MaxFormTitleLength    = 80
	MaxFormIntroLength    = 1000
	MaxFormLabelLength    = 80
	MaxFormHintLength     = 200
	MaxFormOptionLength   = 80
	MinFormOptions        = 2
	MaxFormOptions        = 50
	MaxFormTextLength     = 200
	MaxFormLongTextLength = 3000

	// maxFieldKeyLength bounds the key of a field, as the key of a step is bounded.
	maxFieldKeyLength = 32

	// FormFiller is the variable beside the answers that names who filled in a form, steps.<key>.member: no field
	// takes its key.
	FormFiller = "member"
	// DefaultFormButton is the label of the button that opens a form, unless set.
	DefaultFormButton = "Open form"

	// The answer of a checkbox.
	answerYes = "yes"
	answerNo  = "no"
	// dateLayout is how a day is written, as the answer of a date and as its variable.
	dateLayout = "2006-01-02"
)

// fieldKey is how the key of a field is spelled, as the key of a step.
var fieldKey = regexp.MustCompile(`^[a-z][a-z0-9_]*$`)

// ReadForm checks a form as far as that goes without the database and returns it the way it is stored: every hint and
// every "required" set, options only for a select. Errors name the fields behind path: path.title, path.fields[2].key.
// A draft may be incomplete; complete checks everything a form that is sent needs: its title, at least one field, each
// with its key and its label, and the options of a select.
func ReadForm(fields *validate.Fields, path, title, intro string, given []openapi.FormField, complete bool) openapi.Form {
	minLength := 0
	if complete {
		minLength = 1
	}
	form := openapi.Form{
		Title:  fields.Line(path+".title", title, minLength, MaxFormTitleLength),
		Intro:  fields.Text(path+".intro", intro, 0, MaxFormIntroLength),
		Fields: []openapi.FormField{},
	}
	switch {
	case len(given) > MaxFormFields:
		fields.Add(path+".fields", apierror.FieldTooLong)
		given = given[:MaxFormFields]
	case len(given) == 0 && complete:
		fields.Add(path+".fields", apierror.FieldRequired)
	}
	keys := map[string]bool{}
	for j, field := range given {
		at := path + ".fields[" + strconv.Itoa(j) + "]"
		checked := openapi.FormField{Key: field.Key, Type: field.Type}
		switch {
		case field.Key == "":
			if complete {
				fields.Add(at+".key", apierror.FieldRequired)
			}
		case utf8.RuneCountInString(field.Key) > maxFieldKeyLength:
			fields.Add(at+".key", apierror.FieldTooLong)
		case !fieldKey.MatchString(field.Key) || field.Key == FormFiller || keys[field.Key]:
			fields.Add(at+".key", apierror.FieldInvalid)
		}
		if field.Key != "" {
			keys[field.Key] = true
		}
		checked.Label = fields.Line(at+".label", field.Label, minLength, MaxFormLabelLength)
		hint := ""
		if field.Hint != nil {
			hint = fields.Line(at+".hint", *field.Hint, 0, MaxFormHintLength)
		}
		checked.Hint = &hint
		required := field.Required != nil && *field.Required
		checked.Required = &required
		if !field.Type.Valid() {
			fields.Add(at+".type", apierror.FieldInvalid)
		}
		var options []string
		if field.Options != nil {
			options = *field.Options
		}
		if field.Type != openapi.FormFieldSelect {
			if len(options) > 0 {
				fields.Add(at+".options", apierror.FieldNotAllowed)
			}
		} else {
			checked.Options = readOptions(fields, at+".options", options, minLength, complete)
		}
		form.Fields = append(form.Fields, checked)
	}
	return form
}

// readOptions checks the options of a select: each on one line and once.
func readOptions(fields *validate.Fields, path string, given []string, minLength int, complete bool) *[]string {
	switch {
	case len(given) > MaxFormOptions:
		fields.Add(path, apierror.FieldTooLong)
		given = given[:MaxFormOptions]
	case len(given) == 0 && complete:
		fields.Add(path, apierror.FieldRequired)
	case len(given) < MinFormOptions && complete:
		fields.Add(path, apierror.FieldTooShort)
	}
	options := make([]string, 0, len(given))
	for k, option := range given {
		at := path + "[" + strconv.Itoa(k) + "]"
		checked := fields.Line(at, option, minLength, MaxFormOptionLength)
		if checked != "" && slices.Contains(options, checked) {
			fields.Add(at, apierror.FieldInvalid)
		}
		options = append(options, checked)
	}
	return &options
}

// Answer is one answer to a form as it was checked: the type of its field and its value, the way the run keeps it. A
// field left empty is an empty text, a checkbox "no".
type Answer struct {
	Type  openapi.FormFieldType
	Value string
}

// readAnswers checks the answers to a form as far as that goes without the database: whether each fits its field.
// It returns them by key, with the members and the channels they name, which the database still has to confirm, by
// key as well. Errors name the answer: answers.<key>.
func readAnswers(fields *validate.Fields, form openapi.Form, given map[string]string) (answers map[string]Answer, members, channels map[string]uuid.UUID) {
	answers, members, channels = map[string]Answer{}, map[string]uuid.UUID{}, map[string]uuid.UUID{}
	known := func(key string) bool {
		return slices.ContainsFunc(form.Fields, func(field openapi.FormField) bool { return field.Key == key })
	}
	for key := range given {
		if !known(key) {
			// A key the form does not have: what the request sent is no answer to it, and the key itself is no
			// field name to echo.
			fields.Add("answers", apierror.FieldInvalid)
			break
		}
	}
	for _, field := range form.Fields {
		path := "answers." + field.Key
		value := given[field.Key]
		required := field.Required != nil && *field.Required
		minLength := 0
		if required {
			minLength = 1
		}
		empty := strings.TrimSpace(value) == ""
		if empty && required {
			fields.Add(path, apierror.FieldRequired)
			continue
		}
		answer := Answer{Type: field.Type}
		switch field.Type {
		case openapi.FormFieldText:
			answer.Value = fields.Line(path, value, minLength, MaxFormTextLength)
		case openapi.FormFieldLongText:
			answer.Value = fields.Text(path, value, minLength, MaxFormLongTextLength)
		case openapi.FormFieldSelect:
			// The options are stored without surrounding space, as Line returns them.
			answer.Value = strings.TrimSpace(value)
			if !empty && (field.Options == nil || !slices.Contains(*field.Options, answer.Value)) {
				fields.Add(path, apierror.FieldInvalid)
			}
		case openapi.FormFieldCheckbox:
			switch value {
			case answerYes:
				answer.Value = answerYes
			case "", answerNo:
				// A required checkbox must be ticked.
				if required {
					fields.Add(path, apierror.FieldRequired)
				}
				answer.Value = answerNo
			default:
				fields.Add(path, apierror.FieldInvalid)
			}
		case openapi.FormFieldDate:
			if !empty {
				day, err := time.Parse(dateLayout, value)
				if err != nil || day.Format(dateLayout) != value {
					fields.Add(path, apierror.FieldInvalid)
				}
				answer.Value = value
			}
		case openapi.FormFieldMember, openapi.FormFieldChannel:
			if !empty {
				id, err := uuid.Parse(value)
				if err != nil || id == uuid.Nil {
					fields.Add(path, apierror.FieldInvalid)
					break
				}
				if field.Type == openapi.FormFieldMember {
					members[field.Key] = id
				} else {
					channels[field.Key] = id
				}
				answer.Value = id.String()
			}
		default:
			// A field this version does not know was stored by a later release: nobody answers it here.
			fields.Add(path, apierror.FieldInvalid)
		}
		answers[field.Key] = answer
	}
	return answers, members, channels
}

// CheckAnswers checks the answers to a form for the acting member, the one way for a form in a message and for one a
// workflow begins with: whether each fits its field, that a member is an active member of the space whom the person
// sees, and that a channel is one the person sees. What does not fit is invalid_request with a field per answer,
// answers.<key>.
func CheckAnswers(ctx context.Context, scope *tenant.Scope, form openapi.Form, given map[string]string) (map[string]Answer, error) {
	fields := &validate.Fields{}
	answers, members, channels := readAnswers(fields, form, given)
	for key, id := range members {
		active, err := scope.Queries.CountActiveMembersIn(ctx, dbgen.CountActiveMembersInParams{SpaceID: scope.Space.ID, Ids: []uuid.UUID{id}})
		if err != nil {
			return nil, fmt.Errorf("check member of an answer: %w", err)
		}
		seen := false
		if active > 0 {
			if seen, err = SeesMember(ctx, scope, id); err != nil {
				return nil, err
			}
		}
		if !seen {
			fields.Add("answers."+key, apierror.FieldInvalid)
		}
	}
	for key, id := range channels {
		conversation, _, err := find(ctx, scope, id)
		var refused *apierror.Error
		if errors.As(err, &refused) {
			fields.Add("answers."+key, apierror.FieldInvalid)
			continue
		}
		if err != nil {
			return nil, err
		}
		if !isChannel(conversation) {
			fields.Add("answers."+key, apierror.FieldInvalid)
		}
	}
	if err := fields.Err(); err != nil {
		return nil, err
	}
	return answers, nil
}

// storedForm reads the form of a row; nil for buttons that decide by themselves.
func storedForm(row dbgen.MessageAction) (*openapi.Form, error) {
	if row.Form == nil {
		return nil, nil
	}
	var form openapi.Form
	if err := json.Unmarshal(row.Form, &form); err != nil {
		return nil, fmt.Errorf("read form of message: %w", err)
	}
	return &form, nil
}

// openForm loads the form of a message for the acting member, as choosing a button checks: a member of the
// conversation, the channel not archived, the message not deleted and with a form, one of those who may fill it in,
// and the form still open. lock holds the message, for sending the form.
func (s *Service) openForm(ctx context.Context, scope *tenant.Scope, conversationID, messageID uuid.UUID, lock bool) (dbgen.MessageAction, openapi.Form, error) {
	var row dbgen.MessageAction
	// A bot fills in nothing: the routes are closed to tokens.
	if scope.Member.Bot {
		return row, openapi.Form{}, apierror.Forbidden()
	}
	// Membership and archive without a lock, as for a choice.
	conversation, err := readable(ctx, scope, conversationID)
	if err != nil {
		return row, openapi.Form{}, err
	}
	var message dbgen.Message
	if lock {
		message, err = lockMessage(ctx, scope, conversationID, messageID)
	} else {
		message, err = scope.Queries.GetMessage(ctx, dbgen.GetMessageParams{SpaceID: scope.Space.ID, ConversationID: conversationID, ID: messageID})
		if isNoRows(err) {
			err = apierror.NotFound()
		}
	}
	if err != nil {
		var refused *apierror.Error
		if errors.As(err, &refused) {
			return row, openapi.Form{}, err
		}
		return row, openapi.Form{}, fmt.Errorf("load message: %w", err)
	}
	if message.DeletedAt != nil {
		return row, openapi.Form{}, apierror.NotFound()
	}
	row, err = scope.Queries.GetMessageActions(ctx, dbgen.GetMessageActionsParams{SpaceID: scope.Space.ID, MessageID: messageID})
	if isNoRows(err) {
		return row, openapi.Form{}, apierror.NotFound()
	}
	if err != nil {
		return row, openapi.Form{}, fmt.Errorf("load buttons of message: %w", err)
	}
	form, err := storedForm(row)
	if err != nil {
		return row, openapi.Form{}, err
	}
	if form == nil {
		return row, openapi.Form{}, apierror.NotFound()
	}
	if conversation.ArchivedAt != nil {
		return row, openapi.Form{}, apierror.ConversationArchived()
	}
	if row.Choosers != nil && !slices.Contains(row.Choosers, scope.Member.ID) {
		return row, openapi.Form{}, apierror.Forbidden()
	}
	// Past its time the form takes nothing, even before the job has marked it.
	if row.State != actionsOpen || !s.now().Before(row.ExpiresAt) {
		return row, openapi.Form{}, apierror.ActionClosed()
	}
	return row, *form, nil
}

// MessageForm returns the form of a message for whoever may fill it in, while it is open.
func (s *Service) MessageForm(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID) (openapi.Form, error) {
	var form openapi.Form
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		var err error
		_, form, err = s.openForm(ctx, scope, conversationID, messageID, false)
		return err
	})
	return form, err
}

// SubmitForm sends the answers to the form of a message for the acting member (docs/specification.md 3.7). It locks
// the message alone, as a choice does; the first form sent decides, and whatever waits for it hears of it by a job after
// the commit and takes the answers.
func (s *Service) SubmitForm(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID, body openapi.FormSubmissionCreate) (openapi.Message, error) {
	var result openapi.Message
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		row, form, err := s.openForm(ctx, scope, conversationID, messageID, true)
		if err != nil {
			return err
		}
		answers, err := CheckAnswers(ctx, scope, form, body.Answers)
		if err != nil {
			return err
		}
		buttons, err := storedButtons(row)
		if err != nil {
			return err
		}
		if len(buttons) != 1 {
			return fmt.Errorf("form of message %s has %d buttons", messageID, len(buttons))
		}
		values := make(map[string]string, len(answers))
		for key, answer := range answers {
			values[key] = answer.Value
		}
		stored, err := json.Marshal(values)
		if err != nil {
			return err
		}
		decided, err := scope.Queries.SubmitMessageForm(ctx, dbgen.SubmitMessageFormParams{
			SpaceID: spaceID, MessageID: messageID, ButtonID: &buttons[0].Id, ChosenBy: &scope.Member.ID, Answers: stored,
		})
		if err != nil {
			return fmt.Errorf("note form: %w", err)
		}
		if decided == 0 {
			// Under the lock of the message nothing else decides; this would be a row nobody locked.
			return fmt.Errorf("form of message %s changed under its lock", messageID)
		}
		if err := s.dropJob(ctx, scope, row.JobID); err != nil {
			return err
		}
		if err := s.settled(ctx, scope, ActionsSettledArgs{
			SpaceID: spaceID, MessageID: messageID, Outcome: OutcomeDecided, Button: 0, MemberID: scope.Member.ID,
		}); err != nil {
			return err
		}
		touched, err := scope.Queries.TouchMessage(ctx, dbgen.TouchMessageParams{SpaceID: spaceID, ID: messageID})
		if err != nil {
			return fmt.Errorf("count change of message: %w", err)
		}
		if result, err = s.show(ctx, scope, touched); err != nil {
			return err
		}
		// No bot hears of it, as of a choice (docs/specification.md 3.26).
		return s.emitMessage(ctx, scope, openapi.MessageUpdated, result, messageChange{})
	})
	return result, err
}

// TakeAnswers returns the answers of the form of a message that was sent, by key, and clears them: the run that waits
// for them keeps them as its variables from now on. nil if there are none (any more): the form was not sent, the
// message is gone with them, or a run took them already. It holds the row of the buttons alone; internal/workflows
// calls it before it locks the workflow and the run.
func TakeAnswers(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID) (map[string]string, error) {
	raw, err := scope.Queries.LockFormAnswers(ctx, dbgen.LockFormAnswersParams{SpaceID: scope.Space.ID, MessageID: messageID})
	if isNoRows(err) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("load answers of form: %w", err)
	}
	answers := map[string]string{}
	if err := json.Unmarshal(raw, &answers); err != nil {
		return nil, fmt.Errorf("read answers of form: %w", err)
	}
	if err := scope.Queries.ClearFormAnswers(ctx, dbgen.ClearFormAnswersParams{SpaceID: scope.Space.ID, MessageID: messageID}); err != nil {
		return nil, fmt.Errorf("clear answers of form: %w", err)
	}
	return answers, nil
}
