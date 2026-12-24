package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Buttons on a message (docs/specification.md 3.7) are a part of the message, like its files or its reactions: a
// message of a bot carries some of them, says who may choose, and the first choice decides. Choosing locks the
// message alone, as a reaction does, and reads membership and archive without a lock. What waits for the choice (a
// run of a workflow, 3.25) hears of it through a job queued in the same transaction, ActionsSettledArgs, whose worker
// belongs to internal/workflows: this package knows nothing of runs. The buttons expire by a job at their time, which
// their row names; a deleted message takes them with it.

// QueueButtons is the queue of the jobs of buttons (expire, close, and settled, which internal/workflows works): a
// worker of the release before buttons does not work it, so it takes none of them and fails none as unknown during a
// rollout; they wait for a new worker.
const QueueButtons = "buttons"

// Limits of buttons. Clients read them from x-limits of openapi/openapi.yaml; a test keeps both in step.
const (
	MaxButtonsPerMessage  = 5
	MaxButtonLabelLength  = 40
	MaxChoosersPerMessage = 20
	ButtonsDefaultHours   = 7 * 24
	ButtonsMinHours       = 1
	ButtonsMaxHours       = 30 * 24
)

// The states of the buttons of a message, as the database stores them.
const (
	actionsOpen    = string(openapi.ActionsOpen)
	actionsDecided = string(openapi.ActionsDecided)
	actionsExpired = string(openapi.ActionsExpired)
	actionsClosed  = string(openapi.ActionsClosed)
)

// What became of buttons, for whatever waited for them (Settled, ActionsSettledArgs).
const (
	// OutcomeDecided is a choice.
	OutcomeDecided = "decided"
	// OutcomeExpired is the time running out before anybody chose.
	OutcomeExpired = "expired"
	// OutcomeClosed is the buttons closed because nothing waits for them any more.
	OutcomeClosed = "closed"
	// OutcomeDeleted is the message deleted, with its buttons, before anybody chose.
	OutcomeDeleted = "deleted"
)

// Button is one button a message is to carry, in the order the message shows them.
type Button struct {
	Label string
	Style openapi.ButtonStyle
}

// Actions are the buttons a message is to carry: who may choose (nil: everybody in the conversation) and for how
// many hours they stay open after the message is sent. With Form, they are a form: one button opens it, and sending
// it decides (forms.go).
type Actions struct {
	Buttons  []Button
	Choosers []uuid.UUID
	Hours    int
	Form     *openapi.Form
}

// prepareActions checks what a message needs of its buttons, as far as that goes without the database, and returns them
// the way they are stored: at least one, each with a label of its own and a look this version knows, somebody who may
// choose, a time to expire, and for a form one button and fields with a key of their own and a type this version knows.
// How many there are and how long their texts are, whoever makes the buttons checks against the limits when it takes
// them, a workflow when it is saved: what was taken before a release lowered a limit is still sent
// (docs/specification.md 3.25).
func prepareActions(fields *validate.Fields, actions *Actions) *Actions {
	if actions == nil {
		return nil
	}
	checked := &Actions{Hours: actions.Hours, Form: actions.Form}
	if len(actions.Buttons) == 0 {
		fields.Add("actions.buttons", apierror.FieldRequired)
	}
	for i, button := range actions.Buttons {
		path := "actions.buttons[" + strconv.Itoa(i) + "]"
		label := strings.TrimSpace(button.Label)
		switch {
		case label == "":
			fields.Add(path+".label", apierror.FieldRequired)
		case slices.ContainsFunc(checked.Buttons, func(other Button) bool { return other.Label == label }):
			fields.Add(path+".label", apierror.FieldInvalid)
		}
		style := button.Style
		if style == "" {
			style = openapi.ButtonPlain
		}
		if !style.Valid() {
			fields.Add(path+".style", apierror.FieldInvalid)
		}
		checked.Buttons = append(checked.Buttons, Button{Label: label, Style: style})
	}
	if actions.Choosers != nil {
		checked.Choosers = []uuid.UUID{}
		for _, id := range actions.Choosers {
			if id == uuid.Nil {
				fields.Add("actions.choosers", apierror.FieldInvalid)
			} else if !slices.Contains(checked.Choosers, id) {
				checked.Choosers = append(checked.Choosers, id)
			}
		}
		if len(checked.Choosers) == 0 {
			fields.Add("actions.choosers", apierror.FieldRequired)
		}
	}
	if actions.Hours < 1 {
		fields.Add("actions.hours", apierror.FieldInvalid)
	}
	if actions.Form != nil {
		// The one button opens the form.
		if len(actions.Buttons) != 1 {
			fields.Add("actions.buttons", apierror.FieldInvalid)
		}
		if len(actions.Form.Fields) == 0 {
			fields.Add("actions.form.fields", apierror.FieldRequired)
		}
		// An answer is found by its key and read by its type.
		keys := map[string]bool{FormFiller: true}
		for j, field := range actions.Form.Fields {
			path := "actions.form.fields[" + strconv.Itoa(j) + "]"
			if field.Key == "" || keys[field.Key] {
				fields.Add(path+".key", apierror.FieldInvalid)
			}
			keys[field.Key] = true
			if !field.Type.Valid() {
				fields.Add(path+".type", apierror.FieldInvalid)
			}
		}
	}
	return checked
}

// storedButtons reads the buttons of a row.
func storedButtons(row dbgen.MessageAction) ([]openapi.MessageButton, error) {
	var buttons []openapi.MessageButton
	if err := json.Unmarshal(row.Buttons, &buttons); err != nil {
		return nil, fmt.Errorf("read buttons of message: %w", err)
	}
	return buttons, nil
}

// attachActions stores the buttons of a message that was just created, with the job that expires them. Only a bot
// sends buttons; in this release only the bot of a workflow does (docs/specification.md 3.7).
func (s *Service) attachActions(ctx context.Context, scope *tenant.Scope, message dbgen.Message, actions *Actions) error {
	if !scope.Member.Bot {
		return apierror.Forbidden()
	}
	buttons := make([]openapi.MessageButton, 0, len(actions.Buttons))
	for _, button := range actions.Buttons {
		id, err := uuid.NewV7()
		if err != nil {
			return err
		}
		buttons = append(buttons, openapi.MessageButton{Id: id, Label: button.Label, Style: button.Style})
	}
	stored, err := json.Marshal(buttons)
	if err != nil {
		return err
	}
	var form []byte
	if actions.Form != nil {
		if form, err = json.Marshal(actions.Form); err != nil {
			return err
		}
	}
	// PostgreSQL keeps microseconds, and so does the answer.
	expiresAt := s.now().Add(time.Duration(actions.Hours) * time.Hour).UTC().Truncate(time.Microsecond)
	queued, err := s.jobs.InsertTx(ctx, scope.Tx, ActionsExpireArgs{SpaceID: scope.Space.ID, MessageID: message.ID},
		&river.InsertOpts{ScheduledAt: expiresAt, Queue: QueueButtons, MaxAttempts: actionsAttempts})
	if err != nil {
		return fmt.Errorf("queue expiry of buttons: %w", err)
	}
	err = scope.Queries.CreateMessageActions(ctx, dbgen.CreateMessageActionsParams{
		SpaceID: scope.Space.ID, MessageID: message.ID, Buttons: stored, Choosers: actions.Choosers,
		ExpiresAt: expiresAt, JobID: &queued.Job.ID, Form: form,
	})
	if err != nil {
		return fmt.Errorf("store buttons of message: %w", err)
	}
	return nil
}

// shownActions are the buttons of a message as they are shown: with those named to choose who belong to its
// conversation now. Only they can choose, and the message names nobody else: a guest in the conversation would read
// the name of somebody they do not see otherwise (3.3).
type shownActions struct {
	row      dbgen.MessageAction
	choosers []uuid.UUID
}

// actionsOf loads the buttons of messages for showing them, by message.
func actionsOf(ctx context.Context, scope *tenant.Scope, messages []dbgen.Message) (map[uuid.UUID]shownActions, error) {
	ids := make([]uuid.UUID, 0, len(messages))
	conversationOf := make(map[uuid.UUID]uuid.UUID, len(messages))
	for _, message := range messages {
		ids = append(ids, message.ID)
		conversationOf[message.ID] = message.ConversationID
	}
	rows, err := scope.Queries.ListMessageActions(ctx, dbgen.ListMessageActionsParams{SpaceID: scope.Space.ID, MessageIds: ids})
	if err != nil {
		return nil, fmt.Errorf("load buttons of messages: %w", err)
	}
	// Who of those named belongs to the conversation, asked once per conversation.
	named := map[uuid.UUID][]uuid.UUID{}
	for _, row := range rows {
		conversationID := conversationOf[row.MessageID]
		for _, id := range row.Choosers {
			if !slices.Contains(named[conversationID], id) {
				named[conversationID] = append(named[conversationID], id)
			}
		}
	}
	inside := map[uuid.UUID][]uuid.UUID{}
	for conversationID, members := range named {
		found, err := scope.Queries.ListMembersAmong(ctx, dbgen.ListMembersAmongParams{SpaceID: scope.Space.ID, ConversationID: conversationID, Ids: members})
		if err != nil {
			return nil, fmt.Errorf("check who may choose: %w", err)
		}
		inside[conversationID] = found
	}
	shown := make(map[uuid.UUID]shownActions, len(rows))
	for _, row := range rows {
		one := shownActions{row: row}
		if row.Choosers != nil {
			members := inside[conversationOf[row.MessageID]]
			one.choosers = slices.DeleteFunc(slices.Clone(row.Choosers), func(id uuid.UUID) bool { return !slices.Contains(members, id) })
		}
		shown[row.MessageID] = one
	}
	return shown, nil
}

// ShownState is the state buttons are shown in at a time: open buttons past their time take no choice, so they show as
// expired also before the job that marks them has come.
func ShownState(state string, expiresAt, now time.Time) openapi.MessageActionsState {
	if state == actionsOpen && !now.Before(expiresAt) {
		return openapi.ActionsExpired
	}
	return openapi.MessageActionsState(state)
}

// actionsView shows the buttons of a message at a time, the same for every reader, with the members it names.
func actionsView(shown shownActions, members map[uuid.UUID]openapi.MemberRef, now time.Time) (*openapi.MessageActions, error) {
	row := shown.row
	buttons, err := storedButtons(row)
	if err != nil {
		return nil, err
	}
	kind := openapi.ActionsButtons
	if row.Form != nil {
		kind = openapi.ActionsForm
	}
	view := &openapi.MessageActions{
		Kind: &kind, State: ShownState(row.State, row.ExpiresAt, now), Buttons: buttons, ExpiresAt: row.ExpiresAt,
		Choosers: openapi.MessageChoosers{Everyone: row.Choosers == nil, Members: []openapi.MemberRef{}},
	}
	for _, id := range shown.choosers {
		if member, ok := members[id]; ok {
			view.Choosers.Members = append(view.Choosers.Members, member)
		}
	}
	if row.State == actionsDecided && row.ButtonID != nil && row.ChosenBy != nil && row.ChosenAt != nil {
		view.Choice = &openapi.MessageChoice{ButtonId: *row.ButtonID, Member: members[*row.ChosenBy], At: *row.ChosenAt}
	}
	return view, nil
}

// membersOfActions returns the members the buttons of a message show: who may choose and who chose.
func membersOfActions(shown shownActions) []uuid.UUID {
	ids := slices.Clone(shown.choosers)
	if shown.row.ChosenBy != nil {
		ids = append(ids, *shown.row.ChosenBy)
	}
	return ids
}

// ActionsSettledArgs says what became of the buttons of a message: a choice decided them, they expired, or the
// message was deleted with them. It carries what whatever waited for them needs, so that it needs nothing more of the
// message: the position of the chosen button and who chose it. The job is queued in the transaction of the change;
// internal/workflows owns its worker and goes on with the run that waits (docs/specification.md 3.25). A job that
// comes twice finds the run past the step.
type ActionsSettledArgs struct {
	SpaceID   uuid.UUID `json:"spaceId"`
	MessageID uuid.UUID `json:"messageId"`
	Outcome   string    `json:"outcome"`
	// Button is the position of the chosen button among those of the message, for OutcomeDecided.
	Button   int       `json:"button,omitempty"`
	MemberID uuid.UUID `json:"memberId,omitzero"`
}

func (ActionsSettledArgs) Kind() string { return "message_actions_settled" }

// actionsAttempts is how often a job of buttons tries when the database fails it: with the backoff of the queue that
// is a few minutes, as for a run of a workflow; what a last attempt does then, each job says.
const actionsAttempts = 5

func (ActionsSettledArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: QueueButtons, MaxAttempts: actionsAttempts}
}

// settled queues the job that tells whatever waited for the buttons of a message what became of them.
func (s *Service) settled(ctx context.Context, scope *tenant.Scope, args ActionsSettledArgs) error {
	if _, err := s.jobs.InsertTx(ctx, scope.Tx, args, nil); err != nil {
		return fmt.Errorf("queue the end of buttons: %w", err)
	}
	return nil
}

// Settled is what became of the buttons of a message, as far as anything has (ActionsOf).
type Settled struct {
	Outcome  string
	Button   int
	MemberID uuid.UUID
}

// ActionsOf says what became of the buttons of a message at a time: false while they are open. A message without
// buttons (any more) is OutcomeDeleted: its buttons went with it. Open buttons past their time are OutcomeExpired, as
// they show and as a choice finds them, also before the job has marked them. internal/workflows asks this when its run begins to wait,
// in case a choice came first.
func ActionsOf(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID, now time.Time) (Settled, bool, error) {
	row, err := scope.Queries.GetMessageActions(ctx, dbgen.GetMessageActionsParams{SpaceID: scope.Space.ID, MessageID: messageID})
	if isNoRows(err) {
		return Settled{Outcome: OutcomeDeleted}, true, nil
	}
	if err != nil {
		return Settled{}, false, fmt.Errorf("load buttons of message: %w", err)
	}
	switch ShownState(row.State, row.ExpiresAt, now) {
	case openapi.ActionsOpen:
		return Settled{}, false, nil
	case openapi.ActionsDecided:
		buttons, err := storedButtons(row)
		if err != nil {
			return Settled{}, false, err
		}
		position := slices.IndexFunc(buttons, func(button openapi.MessageButton) bool { return row.ButtonID != nil && button.Id == *row.ButtonID })
		if position < 0 || row.ChosenBy == nil {
			return Settled{}, false, fmt.Errorf("buttons of message %s were decided without a button of theirs", messageID)
		}
		return Settled{Outcome: OutcomeDecided, Button: position, MemberID: *row.ChosenBy}, true, nil
	case openapi.ActionsExpired:
		return Settled{Outcome: OutcomeExpired}, true, nil
	default:
		return Settled{Outcome: OutcomeClosed}, true, nil
	}
}

// Choose chooses a button of a message for the acting member (docs/specification.md 3.7). The first choice decides;
// whatever waited for it hears of it by a job after the commit.
func (s *Service) Choose(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID, body openapi.MessageChoiceCreate) (openapi.Message, error) {
	if body.ButtonId == uuid.Nil {
		return openapi.Message{}, invalidField("buttonId", apierror.FieldRequired)
	}
	var result openapi.Message
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		result = openapi.Message{}
		// A bot chooses nothing: the route is closed to tokens.
		if scope.Member.Bot {
			return apierror.Forbidden()
		}
		// Membership and archive without a lock, as for a reaction: a choice can outlive a concurrent archiving or
		// removal by a moment, no more.
		conversation, err := readable(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		message, err := lockMessage(ctx, scope, conversationID, messageID)
		if err != nil {
			return err
		}
		if message.DeletedAt != nil {
			return apierror.NotFound()
		}
		row, err := scope.Queries.GetMessageActions(ctx, dbgen.GetMessageActionsParams{SpaceID: spaceID, MessageID: messageID})
		if isNoRows(err) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load buttons of message: %w", err)
		}
		if conversation.ArchivedAt != nil {
			return apierror.ConversationArchived()
		}
		buttons, err := storedButtons(row)
		if err != nil {
			return err
		}
		position := slices.IndexFunc(buttons, func(button openapi.MessageButton) bool { return button.Id == body.ButtonId })
		// The button of a form opens it and decides nothing by itself: sending the form does (SubmitForm).
		if position < 0 || row.Form != nil {
			return invalidField("buttonId", apierror.FieldInvalid)
		}
		if row.Choosers != nil && !slices.Contains(row.Choosers, scope.Member.ID) {
			return apierror.Forbidden()
		}
		// Past their time the buttons take nothing, even before the job has marked them.
		if row.State != actionsOpen || !s.now().Before(row.ExpiresAt) {
			return apierror.ActionClosed()
		}
		decided, err := scope.Queries.DecideMessageActions(ctx, dbgen.DecideMessageActionsParams{
			SpaceID: spaceID, MessageID: messageID, ButtonID: &body.ButtonId, ChosenBy: &scope.Member.ID,
		})
		if err != nil {
			return fmt.Errorf("note choice: %w", err)
		}
		if decided == 0 {
			// Under the lock of the message nothing else decides; this would be a row nobody locked.
			return fmt.Errorf("buttons of message %s changed under its lock", messageID)
		}
		if err := s.dropJob(ctx, scope, row.JobID); err != nil {
			return err
		}
		if err := s.settled(ctx, scope, ActionsSettledArgs{
			SpaceID: spaceID, MessageID: messageID, Outcome: OutcomeDecided, Button: position, MemberID: scope.Member.ID,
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
		// No bot hears of a choice (docs/specification.md 3.26): it changes no text and is nobody's message.
		return s.emitMessage(ctx, scope, openapi.MessageUpdated, result, messageChange{})
	})
	return result, err
}

// eraseActions takes the buttons of a message that is being deleted with it, and with them who chose what, as the
// reactions go; the caller holds the lock of the message. Buttons that were still open tell whatever waited for them.
// A choice made in the moment before its run began to wait is lost with the message: the run is cancelled
// (docs/specification.md 3.25).
func (s *Service) eraseActions(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID) error {
	removed, err := scope.Queries.DeleteMessageActions(ctx, dbgen.DeleteMessageActionsParams{SpaceID: scope.Space.ID, MessageID: messageID})
	if isNoRows(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("remove buttons of message: %w", err)
	}
	if err := s.dropJob(ctx, scope, removed.JobID); err != nil {
		return err
	}
	if removed.State != actionsOpen {
		return nil
	}
	return s.settled(ctx, scope, ActionsSettledArgs{SpaceID: scope.Space.ID, MessageID: messageID, Outcome: OutcomeDeleted})
}

// endActions expires or closes the buttons of a message if they are open, locking the message alone. Closing also
// clears the answers of a form sent before, which no run takes any more. jobID, if set, must be the job the row names.
// It reports whether it changed the state of the buttons.
func (s *Service) endActions(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID, state string, jobID *int64) (bool, error) {
	spaceID := scope.Space.ID
	if _, err := scope.Queries.LockMessageByID(ctx, dbgen.LockMessageByIDParams{SpaceID: spaceID, ID: messageID}); err != nil {
		return false, err
	}
	row, err := scope.Queries.GetMessageActions(ctx, dbgen.GetMessageActionsParams{SpaceID: spaceID, MessageID: messageID})
	if isNoRows(err) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("load buttons of message: %w", err)
	}
	// Closed, nothing waits for them any more: the answers of a form sent in the moment before go too, as no run takes
	// them now.
	if state == actionsClosed && row.Answers != nil {
		if err := scope.Queries.ClearFormAnswers(ctx, dbgen.ClearFormAnswersParams{SpaceID: spaceID, MessageID: messageID}); err != nil {
			return false, fmt.Errorf("clear answers of form: %w", err)
		}
	}
	if row.State != actionsOpen || (jobID != nil && (row.JobID == nil || *row.JobID != *jobID)) {
		return false, nil
	}
	// Buttons past their time show as expired (ShownState): closing them then stores that, not a state nobody saw.
	if state == actionsClosed && !s.now().Before(row.ExpiresAt) {
		state = actionsExpired
	}
	if state == actionsExpired && s.now().Before(row.ExpiresAt) {
		return false, errTooEarly{until: row.ExpiresAt}
	}
	if _, err := scope.Queries.EndMessageActions(ctx, dbgen.EndMessageActionsParams{SpaceID: spaceID, MessageID: messageID, State: state}); err != nil {
		return false, fmt.Errorf("end buttons of message: %w", err)
	}
	if jobID == nil {
		if err := s.dropJob(ctx, scope, row.JobID); err != nil {
			return false, err
		}
	}
	touched, err := scope.Queries.TouchMessage(ctx, dbgen.TouchMessageParams{SpaceID: spaceID, ID: messageID})
	if err != nil {
		return false, fmt.Errorf("count change of message: %w", err)
	}
	shown, err := s.show(ctx, scope, touched)
	if err != nil {
		return false, err
	}
	return true, s.emitMessage(ctx, scope, openapi.MessageUpdated, shown, messageChange{})
}

// HoldActions holds the message of buttons a run of a workflow is about to wait for, before the run is locked
// (docs/specification.md 5.5): a choice, the expiry or the deletion, which lock the message for update, wait until the
// run waits, and their job then finds it waiting. A message gone for good holds nothing, which is no error.
func HoldActions(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID) error {
	if err := scope.Queries.HoldMessageByID(ctx, dbgen.HoldMessageByIDParams{SpaceID: scope.Space.ID, ID: messageID}); err != nil {
		return fmt.Errorf("hold message of buttons: %w", err)
	}
	return nil
}

// CloseActions closes the buttons of a message that nothing waits for any more, if they are still open, and tells the
// conversation: a run of a workflow that waited for them is being cancelled (docs/specification.md 3.25). The answers
// of a form sent before go too. It locks the message alone; the caller locks the run only after it.
func (s *Service) CloseActions(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID) error {
	_, err := s.endActions(ctx, scope, messageID, actionsClosed, nil)
	if isNoRows(err) {
		return nil
	}
	return err
}

// errTooEarly is a job that came before the time of the buttons; it waits until then.
type errTooEarly struct{ until time.Time }

func (e errTooEarly) Error() string { return "the buttons have not expired yet" }

// ActionsExpireArgs expires the buttons of a message at their time (docs/specification.md 3.7). The job is queued
// with the buttons; their row names it, and any other does nothing.
type ActionsExpireArgs struct {
	SpaceID   uuid.UUID `json:"spaceId"`
	MessageID uuid.UUID `json:"messageId"`
}

func (ActionsExpireArgs) Kind() string { return "message_actions_expire" }

func (ActionsExpireArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: QueueButtons, MaxAttempts: actionsAttempts}
}

// ActionsExpireWorker expires buttons and tells whatever waited for them.
type ActionsExpireWorker struct {
	river.WorkerDefaults[ActionsExpireArgs]
	service *Service
}

func NewActionsExpireWorker(service *Service) *ActionsExpireWorker {
	return &ActionsExpireWorker{service: service}
}

func (w *ActionsExpireWorker) Work(ctx context.Context, job *river.Job[ActionsExpireArgs]) error {
	s, args := w.service, job.Args
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		changed, err := s.endActions(ctx, scope, args.MessageID, actionsExpired, &job.ID)
		if isNoRows(err) {
			// The message went for good with its channel, and its buttons with it, without anybody being told:
			// whatever still waits for them hears it now.
			return s.settled(ctx, scope, ActionsSettledArgs{SpaceID: args.SpaceID, MessageID: args.MessageID, Outcome: OutcomeDeleted})
		}
		if err != nil || !changed {
			return err
		}
		return s.settled(ctx, scope, ActionsSettledArgs{SpaceID: args.SpaceID, MessageID: args.MessageID, Outcome: OutcomeExpired})
	})
	var early errTooEarly
	if errors.As(err, &early) {
		// Never negative: the time may have come while the transaction ended.
		return river.JobSnooze(max(time.Until(early.until), 0) + time.Second)
	}
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err == nil || !queue.LastAttempt(ctx, job.JobRow) {
		return err
	}
	// The last attempt: the buttons could not be marked. Past their time they show as expired and take no choice
	// anyway (ShownState); whatever waits for them still hears what became of them, instead of waiting for good.
	slog.ErrorContext(ctx, "buttons could not expire", "spaceId", args.SpaceID, "messageId", args.MessageID, "error", err)
	// The time of the attempt may be up; telling the run gets its own.
	tellCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), actionsTellTimeout)
	defer cancel()
	told := s.tenants.InSpaceAsSystem(tellCtx, args.SpaceID, func(scope *tenant.Scope) error {
		// Under the lock of the message, as every change of its buttons: what it says now, not what it said when the
		// job was due.
		var row *dbgen.MessageAction
		if _, err := scope.Queries.LockMessageByID(tellCtx, dbgen.LockMessageByIDParams{SpaceID: args.SpaceID, ID: args.MessageID}); err != nil && !isNoRows(err) {
			return fmt.Errorf("lock message: %w", err)
		} else if err == nil {
			found, err := scope.Queries.GetMessageActions(tellCtx, dbgen.GetMessageActionsParams{SpaceID: args.SpaceID, MessageID: args.MessageID})
			if err != nil && !isNoRows(err) {
				return fmt.Errorf("load buttons of message: %w", err)
			}
			if err == nil {
				row = &found
			}
		}
		outcome, tell := lastWord(row, s.now())
		if !tell {
			return nil
		}
		return s.settled(tellCtx, scope, ActionsSettledArgs{SpaceID: args.SpaceID, MessageID: args.MessageID, Outcome: outcome})
	})
	if told != nil && !errors.Is(told, tenant.ErrSpaceGone) {
		// A snooze counts no attempt: the job comes back until the database answers.
		return river.JobSnooze(actionsRetry)
	}
	// The run knows; the buttons were not marked, which an open page learns only on its next read. The job ends as
	// discarded, so that the alert on discarded jobs says so.
	return err
}

// lastWord is what the job that expires buttons tells whatever waits for them when its last attempt failed: row is the
// buttons as they are now, nil when they or their message are gone. Gone is a deletion, which told the run already or
// tells it now; open buttons past their time expired. Decided, closed, marked or not yet due buttons say nothing:
// whatever changed them told the run.
func lastWord(row *dbgen.MessageAction, now time.Time) (string, bool) {
	switch {
	case row == nil:
		return OutcomeDeleted, true
	case row.State == actionsOpen && !now.Before(row.ExpiresAt):
		return OutcomeExpired, true
	default:
		return "", false
	}
}

// actionsRetry is when the job that expires buttons comes back if even its last word could not be written, and
// actionsTellTimeout how long writing it may take.
const (
	actionsRetry       = time.Minute
	actionsTellTimeout = 30 * time.Second
)

// ActionsCloseArgs closes the buttons of a message that nothing waits for any more: a run of a workflow that waited
// for them was cancelled (docs/specification.md 3.25). internal/workflows queues it with the cancellation.
type ActionsCloseArgs struct {
	SpaceID   uuid.UUID `json:"spaceId"`
	MessageID uuid.UUID `json:"messageId"`
}

func (ActionsCloseArgs) Kind() string { return "message_actions_close" }

func (ActionsCloseArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: QueueButtons, MaxAttempts: actionsAttempts}
}

// ActionsCloseWorker closes buttons.
type ActionsCloseWorker struct {
	river.WorkerDefaults[ActionsCloseArgs]
	service *Service
}

func NewActionsCloseWorker(service *Service) *ActionsCloseWorker {
	return &ActionsCloseWorker{service: service}
}

func (w *ActionsCloseWorker) Work(ctx context.Context, job *river.Job[ActionsCloseArgs]) error {
	s, args := w.service, job.Args
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		_, err := s.endActions(ctx, scope, args.MessageID, actionsClosed, nil)
		if isNoRows(err) {
			return nil
		}
		return err
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}
