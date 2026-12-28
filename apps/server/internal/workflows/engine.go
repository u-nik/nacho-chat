package workflows

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// The engine executes the runs of workflows (docs/specification.md 3.25, 5.9): the job workflow_run, in a queue of
// its own. It executes one step after another. Each step acts first, in a transaction of its own as the bot of the
// workflow, and then the engine notes what the step came to, in another. A message carries a client ID that
// follows from the run and the step, so an attempt that comes again finds the message instead of sending it twice.
//
// A step that sends buttons or a form makes the run wait: no job is due for it then, and nothing holds it.
// internal/chat queues chat.ActionsSettledArgs once the buttons are decided (the form is sent), expire or go with
// their message; ActionsSettledWorker goes on with the run from there, with a job of its own for the steps that
// follow. The answers of a form wait at the message until the run takes them (chat.TakeAnswers). A form that opens
// when the workflow starts sends nothing: its answers came with the start, and the engine only notes the step. A step
// delay makes the run wait as well, for a job of its own that the transaction which lets the run wait queues for the
// end of the wait: that job is the one due, and it goes on with the run from the step delay on.
//
// A web request step goes on in a job of its own, workflow_request in the queue workflow_requests (requests.go): the
// run stays running while the call is out, and that job hands the run back to a new job workflow_run once it has
// noted the answer.

const (
	// QueueRuns is the queue of the runs of workflows: a workflow that is slow holds up no other jobs.
	QueueRuns = "workflows"

	// MaxFailedRunsInARow is after how many failed runs in a row the system switches a workflow off.
	MaxFailedRunsInARow = 20

	// runAttempts is how often the job tries when the database fails it. With the backoff of the queue that is a
	// few minutes; then the run fails with `error`. What a step refuses is never tried again.
	runAttempts = 5
	// runTimeout is how long one attempt may take: every step of a workflow, each as long as a request would.
	runTimeout = 5 * time.Minute
	// runFailTimeout is how long marking a run as failed may take after the last attempt, whose own time may be
	// up; runFailRetry is when the job tries again if the database does not answer even then.
	runFailTimeout = 30 * time.Second
	runFailRetry   = time.Minute
	// unknownDefinitionRetry is when a job comes back that met a step or a trigger only a later release knows.
	unknownDefinitionRetry = 5 * time.Minute
)

// RunArgs goes on with a run of a workflow. The job is inserted in the transaction that starts the run; the run
// names the job that is due, and any other does nothing.
type RunArgs struct {
	SpaceID uuid.UUID `json:"spaceId"`
	RunID   uuid.UUID `json:"runId"`
}

func (RunArgs) Kind() string { return "workflow_run" }

func (RunArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: QueueRuns, MaxAttempts: runAttempts}
}

// RunWorker executes the runs of workflows.
type RunWorker struct {
	river.WorkerDefaults[RunArgs]
	service *Service
}

func NewRunWorker(service *Service) *RunWorker {
	return &RunWorker{service: service}
}

func (w *RunWorker) Timeout(*river.Job[RunArgs]) time.Duration {
	return runTimeout
}

func (w *RunWorker) Work(ctx context.Context, job *river.Job[RunArgs]) error {
	err := w.service.execute(ctx, job.Args, job.ID)
	var newer unknownWorkflow
	if errors.As(err, &newer) {
		// A later release wrote the run during a rollout. A snooze counts no attempt: the job waits for a pod of
		// that release instead of failing the run here.
		w.service.leave(ctx, metByRun, job.Args.SpaceID, newer)
		return river.JobSnooze(unknownDefinitionRetry)
	}
	if err == nil || !queue.LastAttempt(ctx, job.JobRow) {
		return err
	}
	// The last attempt: the history says that the run did not go through instead of showing it as running.
	slog.ErrorContext(ctx, "run of workflow could not be executed", "spaceId", job.Args.SpaceID, "runId", job.Args.RunID, "error", err)
	// The time of the attempt may be up; marking the run gets its own.
	failCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), runFailTimeout)
	defer cancel()
	if _, err := w.service.note(failCtx, job.Args, job.ID, nil, acted{failure: openapi.WorkflowRunFailureError}, false); err != nil {
		// Discarded, the job would leave the run unfinished for good. A snooze counts no attempt: the job comes
		// back until the database answers, and then executes the run or marks it.
		slog.ErrorContext(ctx, "run of workflow could not be marked as failed", "spaceId", job.Args.SpaceID, "runId", job.Args.RunID, "error", err)
		return river.JobSnooze(runFailRetry)
	}
	return nil
}

// dueFor reports whether the job is the one that goes on with the run now: the run has not ended, and nothing has
// handed it to another job.
func dueFor(run dbgen.WorkflowRun, jobID int64) bool {
	return run.EndedAt == nil && run.Position != nil && run.JobID != nil && *run.JobID == jobID
}

// due is the step of a run that is due, with what executing it needs of the run and of its workflow as it is now.
type due struct {
	runID          uuid.UUID
	conversationID uuid.UUID
	step           step
	values         map[string]value
	// waitingUntil is when the wait of a step delay that is due ends; nil while it has not begun.
	waitingUntil   *time.Time
	botID          uuid.UUID
	label          chat.Label
	mentionChannel bool
	zone           *time.Location
	// slug is the space's, for the link of a message.
	slug string
	// threadRoot is the thread a reply of the step goes into: the message of the trigger, or the message whose
	// thread it stands in; nil where the message is gone.
	threadRoot *uuid.UUID
	// refused is why the run fails before the step acts: its steps go beyond what one run may take (overRunLimits), or
	// a member or a channel the call of a webhook handed over leads nowhere (checkInput). Empty otherwise.
	refused openapi.WorkflowRunFailure
}

// execute executes the steps of a run that are due, one after the other, until the run has ended, the job is no
// longer the one due, or a step goes on in a job of its own. An error is one that another attempt may get past.
func (s *Service) execute(ctx context.Context, args RunArgs, jobID int64) error {
	for {
		next, err := s.read(ctx, args, jobID)
		if err != nil || next == nil {
			return err
		}
		var done acted
		switch {
		case next.refused != "":
			if done, err = s.refusedLate(ctx, args.SpaceID, *next); err != nil {
				return err
			}
		case next.step.kind == stepWebRequest:
			return s.handOff(ctx, args, jobID, next.step)
		default:
			if done, err = s.act(ctx, args.SpaceID, *next); err != nil {
				return err
			}
		}
		ended, err := s.note(ctx, args, jobID, &next.step, done, false)
		if err != nil || ended {
			return err
		}
	}
}

// refusedLate is what a step refused before it acts comes to, by the limits of a run or a first one by the check of a
// call's values: the message an attempt before this one sent, if it is a step that sends one and that attempt did, and
// otherwise the refusal. The check passed for that attempt; only what changed since, a member who left in between or a
// release with a lower limit, makes it fail now, and what is sent stays sent. The run goes on with that message, as
// sentBefore finds it, without sending again: a direct message to a member who left would fail as recipient_gone.
func (s *Service) refusedLate(ctx context.Context, spaceID uuid.UUID, next due) (acted, error) {
	refused := acted{failure: next.refused}
	to := next.step.destination()
	if to == nil || (next.step.kind != stepSendMessage && next.step.kind != stepSendButtons && next.step.kind != stepForm) {
		return refused, nil
	}
	sent, err := s.sentBefore(ctx, spaceID, next, *to, next.refused)
	if err != nil || sent.failure != "" {
		return refused, err
	}
	return sent, nil
}

// handOff gives the step that is due to a job of its own: the call of a web request step, in the queue of the calls
// (QueueRequests). The run names that job from now on, and this one is done with it. It locks only the run.
func (s *Service) handOff(ctx context.Context, args RunArgs, jobID int64, due step) error {
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		run, err := scope.Queries.LockWorkflowRun(ctx, dbgen.LockWorkflowRunParams{SpaceID: args.SpaceID, ID: args.RunID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("lock run: %w", err)
		}
		// Somebody cancelled the run meanwhile, or an earlier attempt of this job has handed it off already.
		if !dueFor(run, jobID) || *run.Position != due.id {
			return nil
		}
		queued, err := s.jobs.InsertTx(ctx, scope.Tx, RequestArgs{SpaceID: args.SpaceID, RunID: run.ID, StepID: due.id}, nil)
		if err != nil {
			return fmt.Errorf("queue call of step: %w", err)
		}
		if err := scope.Queries.HandWorkflowRunTo(ctx, dbgen.HandWorkflowRunToParams{SpaceID: args.SpaceID, ID: run.ID, JobID: &queued.Job.ID}); err != nil {
			return fmt.Errorf("hand run to the call of its step: %w", err)
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}

// read returns the step of a run that is due for this job, nil if there is nothing to do: the run is gone or has
// ended, or another job is due for it. A run whose workflow was removed or whose space is deleted ends as
// cancelled here.
func (s *Service) read(ctx context.Context, args RunArgs, jobID int64) (*due, error) {
	var found *due
	gone := false
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		found, gone = nil, false
		run, err := scope.Queries.ReadWorkflowRun(ctx, dbgen.ReadWorkflowRunParams{SpaceID: args.SpaceID, ID: args.RunID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("read run: %w", err)
		}
		if !dueFor(run, jobID) {
			return nil
		}
		workflow, err := scope.Queries.ReadWorkflow(ctx, dbgen.ReadWorkflowParams{SpaceID: args.SpaceID, ID: run.WorkflowID})
		if err != nil {
			return fmt.Errorf("read workflow of run: %w", err)
		}
		if workflow.RemovedAt != nil || scope.Space.DeletedAt != nil {
			gone = true
			return nil
		}
		made, err := readRun(run)
		if err != nil {
			return err
		}
		current, ok := find(made.steps, *run.Position)
		if !ok {
			return fmt.Errorf("run %s is at a step it does not have", run.ID)
		}
		values := map[string]value{}
		if err := json.Unmarshal(run.Variables, &values); err != nil {
			return fmt.Errorf("read variables of run: %w", err)
		}
		zone, err := time.LoadLocation(workflow.TimeZone)
		if err != nil {
			return fmt.Errorf("load time zone of workflow: %w", err)
		}
		found = &due{
			runID: run.ID, conversationID: run.ConversationID, step: current, values: values, waitingUntil: run.WaitingUntil,
			botID: workflow.MemberID, label: chat.Label{Name: &workflow.Name}, mentionChannel: workflow.MentionChannel,
			zone: zone, slug: scope.Space.Slug,
		}
		if workflow.Emoji != "" {
			found.label.Emoji = &workflow.Emoji
		}
		if to := current.destination(); to != nil && to.Kind == openapi.WorkflowDestinationKindThread {
			if found.threadRoot, err = threadOf(ctx, scope, run.ConversationID, values); err != nil {
				return err
			}
		}
		if overRunLimits(made.steps) {
			found.refused = openapi.WorkflowRunFailureLimitExceeded
			return nil
		}
		// What a call of a webhook handed over is resolved before the first step (docs/specification.md 3.25): once,
		// not again when a first step that waits goes on.
		if made.trigger.kind == triggerWebhook && current.id == made.steps[0].id && run.WaitingUntil == nil {
			if found.refused, err = checkInput(ctx, scope, values); err != nil {
				return err
			}
		}
		return nil
	})
	// The space went for good and took the run with it.
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil, nil
	}
	if err != nil || !gone {
		return found, err
	}
	return nil, s.cancel(ctx, args, jobID)
}

// threadOf returns the thread a reply into the thread of the trigger's message goes into: the message itself, or
// the message whose thread it is a reply in. It is nil where the message is gone; sending refuses a thread that
// takes no reply any more.
func threadOf(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID, values map[string]value) (*uuid.UUID, error) {
	held, ok := values[variableMessage]
	if !ok || held.Type != typeMessage {
		return nil, nil
	}
	messageID, ok := heldMessage(held)
	if !ok {
		return nil, nil
	}
	message, err := scope.Queries.GetMessage(ctx, dbgen.GetMessageParams{SpaceID: scope.Space.ID, ConversationID: conversationID, ID: messageID})
	if isNoRows(err) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read message of trigger: %w", err)
	}
	if message.ThreadRootID != nil {
		return message.ThreadRootID, nil
	}
	return &message.ID, nil
}

// heldMessage returns the message a value of a run names; ok is false for one nobody reads.
func heldMessage(held value) (uuid.UUID, bool) {
	id, err := uuid.Parse(held.Value)
	return id, err == nil
}

// resolve returns the values of a run with what a step asks of the message of its trigger, by the names of the
// variables, read now: its text as the bot reads it, empty once it is deleted, and its link. A run keeps the message,
// never its text (docs/specification.md 3.25). It returns why the step refused, as act does.
func (s *Service) resolve(ctx context.Context, spaceID uuid.UUID, next due, names []string) (map[string]value, openapi.WorkflowRunFailure, error) {
	values := maps.Clone(next.values)
	var quoted *string
	for _, name := range names {
		held, ok := next.values[name]
		if !ok || (held.Type != typeMessageText && held.Type != typeMessageLink) {
			continue
		}
		messageID, ok := heldMessage(held)
		if !ok {
			return nil, openapi.WorkflowRunFailureInvalid, nil
		}
		if held.Type == typeMessageLink {
			values[name] = value{Type: typeText, Value: s.channels.Permalink(next.slug, next.conversationID, messageID)}
			continue
		}
		if quoted == nil {
			read, err := s.channels.Quote(ctx, tenant.Bot(next.botID), spaceID, next.conversationID, messageID)
			if failure, err := failureOf(err); err != nil || failure != "" {
				return nil, failure, err
			}
			quoted = &read
		}
		values[name] = value{Type: typeText, Value: *quoted}
	}
	return values, "", nil
}

// acted is what acting on a step came to: why it refused, nothing if it went through, for a step that sent buttons
// the message whose buttons the run waits for now, for a step delay that begins to wait when the wait ends, for a
// step condition whether it stopped the run, for a call the status of its answer, how long it took and the variables
// it provides to the steps after it, and for a step branch the way it took (a branch by its position, or otherwise).
type acted struct {
	failure    openapi.WorkflowRunFailure
	waitFor    uuid.UUID
	waitUntil  time.Time
	stopped    bool
	status     *int32
	durationMs *int32
	values     map[string]value
	way        *int
}

// act executes a step as the bot of the workflow, with every check as it stands now: it sends a message, waits,
// compares, takes a way, reacts or adds somebody to a channel. An error is one that another attempt may get past.
func (s *Service) act(ctx context.Context, spaceID uuid.UUID, next due) (acted, error) {
	if left(next.step, next.values) {
		return acted{failure: openapi.WorkflowRunFailureInvalidInput}, nil
	}
	switch next.step.kind {
	case stepDelay:
		return s.waitStep(next), nil
	case stepCondition:
		return s.checkStep(ctx, spaceID, next)
	case stepBranch:
		return s.branchStep(ctx, spaceID, next)
	case stepAddReaction:
		return s.reactStep(ctx, spaceID, next)
	case stepAddToChannel:
		return s.addStep(ctx, spaceID, next)
	case stepForm:
		if next.step.start {
			// The form the workflow opened when it started: its answers are variables of the run already.
			return acted{}, nil
		}
	}
	return s.sendStep(ctx, spaceID, next)
}

// waitStep is a step delay: it begins to wait until a moment from now, or, for the job queued for that moment, has
// waited. Nothing is checked while the run waits; the steps after it check what they need when they run.
func (s *Service) waitStep(next due) acted {
	if next.waitingUntil != nil {
		return acted{}
	}
	wait, ok := delayOf(next.step.wait)
	if !ok {
		return acted{failure: openapi.WorkflowRunFailureInvalid}
	}
	// As the database keeps it: the job, the run and the history then name the same moment.
	return acted{waitUntil: s.now().Add(wait).Truncate(time.Microsecond)}
}

// checkStep is a step condition: it stops the run unless every comparison holds, in their order, for the values of
// the run as they are now. A comparison its variable does not fit is invalid.
func (s *Service) checkStep(ctx context.Context, spaceID uuid.UUID, next due) (acted, error) {
	comparisons := comparisonsOf(next.step)
	if len(comparisons) == 0 {
		return acted{failure: openapi.WorkflowRunFailureInvalid}, nil
	}
	names := make([]string, 0, len(comparisons))
	for _, comparison := range comparisons {
		names = append(names, comparison.Variable)
	}
	values, failure, err := s.resolve(ctx, spaceID, next, names)
	if err != nil || failure != "" {
		return acted{failure: failure}, err
	}
	holds, ok := holdAll(comparisons, values)
	switch {
	case !ok:
		return acted{failure: openapi.WorkflowRunFailureInvalid}, nil
	case !holds:
		return acted{stopped: true}, nil
	}
	return acted{}, nil
}

// branchStep is a step branch: it takes the first branch whose comparisons all hold, in the order of the branches,
// for the values of the run as they are now, and otherwise its otherwise. The branches behind the one it takes are not
// compared. A comparison its variable does not fit is invalid, as in a condition. The values are read once for all
// branches, as for the comparisons of a condition: every branch compares the same text of the message.
func (s *Service) branchStep(ctx context.Context, spaceID uuid.UUID, next due) (acted, error) {
	branches := branchesOf(next.step)
	if len(branches) == 0 {
		return acted{failure: openapi.WorkflowRunFailureInvalid}, nil
	}
	var names []string
	for _, branch := range branches {
		if len(branch.Conditions) == 0 {
			return acted{failure: openapi.WorkflowRunFailureInvalid}, nil
		}
		for _, comparison := range branch.Conditions {
			names = append(names, comparison.Variable)
		}
	}
	values, failure, err := s.resolve(ctx, spaceID, next, names)
	if err != nil || failure != "" {
		return acted{failure: failure}, err
	}
	for i, branch := range branches {
		holds, ok := holdAll(branch.Conditions, values)
		switch {
		case !ok:
			return acted{failure: openapi.WorkflowRunFailureInvalid}, nil
		case holds:
			return acted{way: &i}, nil
		}
	}
	taken := otherwise
	return acted{way: &taken}, nil
}

// holdAll reports whether every comparison holds for the values of a run, in their order, up to the first that does
// not; ok is false for one whose variable the run does not have or whose value does not fit it.
func holdAll(comparisons []openapi.WorkflowComparison, values map[string]value) (holds, ok bool) {
	for _, comparison := range comparisons {
		held, found := values[comparison.Variable]
		if !found {
			return false, false
		}
		holds, fits := compare(comparison, held)
		switch {
		case !fits:
			return false, false
		case !holds:
			return false, true
		}
	}
	return true, true
}

// reactStep is a step add_reaction: the bot reacts to the message that started the run, as a member of the channel
// does. A reaction it has given already is no error; a message deleted by then is message_gone.
func (s *Service) reactStep(ctx context.Context, spaceID uuid.UUID, next due) (acted, error) {
	held, ok := next.values[variableMessage]
	emoji := next.step.react.Emoji
	if !ok || held.Type != typeMessage || emoji == nil || *emoji == "" {
		return acted{failure: openapi.WorkflowRunFailureInvalid}, nil
	}
	messageID, ok := heldMessage(held)
	if !ok {
		return acted{failure: openapi.WorkflowRunFailureInvalid}, nil
	}
	_, err := s.channels.AddReaction(ctx, tenant.Bot(next.botID), spaceID, next.conversationID, messageID, *emoji)
	if errors.Is(err, chat.ErrMessageGone) {
		return acted{failure: openapi.WorkflowRunFailureMessageGone}, nil
	}
	failure, err := failureOf(err)
	return acted{failure: failure}, err
}

// addStep is a step add_to_channel: the bot adds a member to the channel of the run or the one the step names, as a
// member of that channel adds somebody. Somebody who is in it already is no error; somebody who is no longer an
// active member is recipient_gone. The bot does not add itself: it joins a channel only when a workflow is
// published or switched on, by whoever may let it in.
func (s *Service) addStep(ctx context.Context, spaceID uuid.UUID, next due) (acted, error) {
	invalid := acted{failure: openapi.WorkflowRunFailureInvalid}
	who, into := next.step.add.Member, next.step.add.Channel
	if who == nil || into == nil {
		return invalid, nil
	}
	member, ok := uuid.Nil, false
	switch who.Kind {
	case openapi.StepMemberNamed:
		if who.MemberId != nil {
			member, ok = *who.MemberId, true
		}
	case openapi.StepMemberVariable:
		if who.Variable != nil {
			member, ok = memberIn(next.values, *who.Variable)
		}
	}
	if !ok || member == next.botID {
		return invalid, nil
	}
	conversationID := next.conversationID
	if into.Kind == openapi.StepChannelNamed {
		if into.ConversationId == nil {
			return invalid, nil
		}
		conversationID = *into.ConversationId
	}
	_, _, err := s.channels.AddConversationMember(ctx, tenant.Bot(next.botID), spaceID, conversationID, member)
	if errors.Is(err, chat.ErrMemberGone) {
		return acted{failure: openapi.WorkflowRunFailureRecipientGone}, nil
	}
	failure, err := failureOf(err)
	return acted{failure: failure}, err
}

// sendStep is a step that sends a message, also one with buttons or a form: it sends it as the bot of the workflow,
// with every check of sending as it stands now.
func (s *Service) sendStep(ctx context.Context, spaceID uuid.UUID, next due) (acted, error) {
	to := next.step.destination()
	if to == nil {
		return acted{failure: openapi.WorkflowRunFailureInvalid}, nil
	}
	var text string
	var unwritten openapi.WorkflowRunFailure
	switch body := next.step.text(); {
	case next.step.kind == stepForm:
		text, unwritten = formText(next.step.form)
	case body == nil:
		return acted{failure: openapi.WorkflowRunFailureInvalid}, nil
	default:
		values, failure, err := s.resolve(ctx, spaceID, next, placeholders(*body))
		if err != nil || failure != "" {
			return acted{failure: failure}, err
		}
		text, unwritten = render(*body, values, next.zone)
	}
	switch {
	case unwritten != "":
	case text == "":
		unwritten = openapi.WorkflowRunFailureInvalid
	case utf8.RuneCountInString(text) > chat.MaxMessageLength:
		unwritten = openapi.WorkflowRunFailureLimitExceeded
	}
	if unwritten != "" {
		// An attempt before this one may have sent it, with the text the quoted message had then: what is sent
		// stays sent, and the run goes on with it.
		return s.sentBefore(ctx, spaceID, next, *to, unwritten)
	}
	toOne := directAtRun(*to, next.values)
	var actions *chat.Actions
	ok := false
	switch next.step.kind {
	case stepSendButtons:
		if actions, ok = buttonsOf(next.step.ask, next.values, toOne); !ok {
			return acted{failure: openapi.WorkflowRunFailureInvalid}, nil
		}
	case stepForm:
		if actions, ok = formOf(next.step.form, next.values, toOne); !ok {
			return acted{failure: openapi.WorkflowRunFailureInvalid}, nil
		}
	}
	if actions != nil {
		choosers, failure, err := s.choosePeople(ctx, spaceID, next.botID, actions.Choosers)
		if err != nil || failure != "" {
			return acted{failure: failure}, err
		}
		actions.Choosers = choosers
	}
	conversationID, failure, err := s.destination(ctx, spaceID, next, *to)
	if err != nil || failure != "" {
		return acted{failure: failure}, err
	}
	var thread *uuid.UUID
	if to.Kind == openapi.WorkflowDestinationKindThread {
		thread = next.threadRoot
	}
	message, _, err := s.channels.Send(ctx, tenant.Bot(next.botID), spaceID, conversationID, chat.Post{
		// From the run and the step: an attempt that comes again finds the message of the one before.
		ClientID: clientIDOf(next), Body: text, ThreadRootID: thread, Label: &next.label,
		MentionChannel: &next.mentionChannel, Actions: actions, Admitted: admitted(next, *to, conversationID),
	})
	if failure, err = failureOf(err); err != nil || failure != "" {
		return acted{failure: failure}, err
	}
	if actions == nil {
		return acted{}, nil
	}
	return acted{waitFor: message.Id}, nil
}

// admitted reports whether whoever may post in the channel let the workflow post there (chat.CheckPosting): into the
// channel it is switched on in, and into one a step names (mayPostWhere). A channel that a variable holds was chosen by
// nobody who sets up the workflow: its bot posts there only as any member does.
func admitted(next due, to openapi.WorkflowDestination, conversationID uuid.UUID) bool {
	return conversationID == next.conversationID || to.Kind == openapi.WorkflowDestinationKindChannel
}

// formText is the text of the message of a form: its title in bold and its introduction, both inserted as text
// values, which mention nobody. It says why there is none, as render does.
func formText(form openapi.WorkflowStepForm) (string, openapi.WorkflowRunFailure) {
	if form.Title == nil || *form.Title == "" {
		return "", openapi.WorkflowRunFailureInvalid
	}
	values := map[string]value{"form.title": {Type: typeText, Value: *form.Title}}
	template := "**{{form.title}}**"
	if form.Intro != nil && *form.Intro != "" {
		values["form.intro"] = value{Type: typeText, Value: *form.Intro}
		template += "\n\n{{form.intro}}"
	}
	return render(template, values, time.UTC)
}

// directAtRun reports whether a step sends a direct message to one member as the run stands: to the member it names,
// or to the one a variable holds. A variable that holds a channel sends into it.
func directAtRun(to openapi.WorkflowDestination, values map[string]value) bool {
	if to.Kind == openapi.WorkflowDestinationKindVariable {
		return to.Variable != nil && values[*to.Variable].Type == typeMember
	}
	return to.Kind == openapi.WorkflowDestinationKindMember
}

// clientIDOf is the client ID of the message a step sends: from the run and the step, so that an attempt that comes
// again finds the message of the one before.
func clientIDOf(next due) uuid.UUID {
	return uuid.NewSHA1(next.runID, next.step.id[:])
}

// sentBefore is what a step that can no longer write its text came to: what an attempt before this one sent, if one
// did, and otherwise why it cannot (unwritten). It looks without opening a direct message.
func (s *Service) sentBefore(ctx context.Context, spaceID uuid.UUID, next due, to openapi.WorkflowDestination, unwritten openapi.WorkflowRunFailure) (acted, error) {
	invalid := acted{failure: openapi.WorkflowRunFailureInvalid}
	conversationID, recipient := uuid.Nil, uuid.Nil
	switch to.Kind {
	case openapi.WorkflowDestinationKindRunChannel, openapi.WorkflowDestinationKindThread:
		conversationID = next.conversationID
	case openapi.WorkflowDestinationKindChannel:
		if to.ConversationId == nil {
			return invalid, nil
		}
		conversationID = *to.ConversationId
	default:
		if to.Variable != nil && next.values[*to.Variable].Type == typeChannel {
			channel, ok := channelIn(next.values, *to.Variable)
			if !ok {
				return invalid, nil
			}
			conversationID = channel
			break
		}
		member, ok := recipientOf(to, next.values)
		if !ok {
			return invalid, nil
		}
		recipient = member
	}
	messageID, sent, err := s.channels.SentBefore(ctx, tenant.Bot(next.botID), spaceID, conversationID, recipient, clientIDOf(next))
	if failure, err := failureOf(err); err != nil || failure != "" {
		return acted{failure: failure}, err
	}
	switch {
	case !sent:
		return acted{failure: unwritten}, nil
	case next.step.kind == stepSendButtons || next.step.kind == stepForm:
		return acted{waitFor: messageID}, nil
	default:
		return acted{}, nil
	}
}

// destination returns the conversation a step sends into: the run's channel, the channel the step names or a variable
// holds, the run's channel for a reply in the thread of the trigger's message (thread_gone where it is gone), or the
// direct message of the bot with the member the step or a variable names, which it opens if there is none yet. A
// channel from a variable is one the bot must be in: sending refuses it otherwise (no_access).
func (s *Service) destination(ctx context.Context, spaceID uuid.UUID, next due, to openapi.WorkflowDestination) (uuid.UUID, openapi.WorkflowRunFailure, error) {
	switch to.Kind {
	case openapi.WorkflowDestinationKindRunChannel:
		return next.conversationID, "", nil
	case openapi.WorkflowDestinationKindThread:
		if next.threadRoot != nil {
			return next.conversationID, "", nil
		}
		if _, ok := next.values[variableMessage]; !ok {
			return uuid.Nil, openapi.WorkflowRunFailureInvalid, nil
		}
		return uuid.Nil, openapi.WorkflowRunFailureThreadGone, nil
	case openapi.WorkflowDestinationKindChannel:
		if to.ConversationId == nil {
			return uuid.Nil, openapi.WorkflowRunFailureInvalid, nil
		}
		return *to.ConversationId, "", nil
	default:
		if to.Variable != nil && next.values[*to.Variable].Type == typeChannel {
			channel, ok := channelIn(next.values, *to.Variable)
			if !ok {
				return uuid.Nil, openapi.WorkflowRunFailureInvalid, nil
			}
			return channel, "", nil
		}
		recipient, ok := recipientOf(to, next.values)
		if !ok {
			return uuid.Nil, openapi.WorkflowRunFailureInvalid, nil
		}
		return s.direct(ctx, spaceID, next.botID, recipient)
	}
}

// choosePeople returns the people among those who may choose buttons or fill in a form, in their order: a variable can hold the author
// of a message, and a bot or the stand-in of another Space chooses nothing, so the message does not name them. With
// nobody left the buttons are invalid, since the run would wait for nobody until they expire. Who left the Space is
// still a person, as with the members a step names. Nil, everybody in the conversation, stays nil.
func (s *Service) choosePeople(ctx context.Context, spaceID, botID uuid.UUID, choosers []uuid.UUID) ([]uuid.UUID, openapi.WorkflowRunFailure, error) {
	if len(choosers) == 0 {
		return choosers, "", nil
	}
	var people []uuid.UUID
	err := s.tenants.InSpace(ctx, tenant.Bot(botID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		var err error
		people, err = scope.Queries.ListPeopleIn(ctx, dbgen.ListPeopleInParams{SpaceID: spaceID, Ids: choosers})
		if err != nil {
			return fmt.Errorf("check who may choose: %w", err)
		}
		return nil
	})
	if failure, err := failureOf(err); err != nil || failure != "" {
		return nil, failure, err
	}
	kept := slices.DeleteFunc(slices.Clone(choosers), func(id uuid.UUID) bool { return !slices.Contains(people, id) })
	if len(kept) == 0 {
		return nil, openapi.WorkflowRunFailureInvalid, nil
	}
	return kept, "", nil
}

// buttonsOf returns the buttons a step sends, with who may choose as the run has them: everybody in the conversation,
// which in a direct message is its one person; whoever started the run; or the members the step names and those its
// variables hold. It reports false for a step that cannot be sent as it stands.
func buttonsOf(ask openapi.WorkflowStepSendButtons, values map[string]value, toOne bool) (*chat.Actions, bool) {
	if ask.Buttons == nil || len(*ask.Buttons) == 0 {
		return nil, false
	}
	actions := &chat.Actions{Hours: hoursOf(ask.ExpiresInHours)}
	for _, button := range *ask.Buttons {
		style := openapi.ButtonPlain
		if button.Style != nil {
			style = *button.Style
		}
		actions.Buttons = append(actions.Buttons, chat.Button{Label: button.Label, Style: style})
	}
	choosers, ok := choosersAt(ask.Choosers, values, toOne)
	if !ok {
		return nil, false
	}
	actions.Choosers = choosers
	return actions, true
}

// formOf returns the form a step sends behind its one button, with who may fill it in as for buttons. It reports
// false for a step that cannot be sent as it stands.
func formOf(form openapi.WorkflowStepForm, values map[string]value, toOne bool) (*chat.Actions, bool) {
	if form.Title == nil || form.Fields == nil || len(*form.Fields) == 0 {
		return nil, false
	}
	label := chat.DefaultFormButton
	if form.ButtonLabel != nil && *form.ButtonLabel != "" {
		label = *form.ButtonLabel
	}
	intro := ""
	if form.Intro != nil {
		intro = *form.Intro
	}
	choosers, ok := choosersAt(form.Choosers, values, toOne)
	if !ok {
		return nil, false
	}
	return &chat.Actions{
		Buttons: []chat.Button{{Label: label, Style: openapi.ButtonPrimary}}, Choosers: choosers,
		Hours: hoursOf(form.ExpiresInHours), Form: &openapi.Form{Title: *form.Title, Intro: intro, Fields: *form.Fields},
	}, true
}

// hoursOf is how long buttons or a form stay open: as the step says, ButtonsDefaultHours unless it does.
func hoursOf(given *int) int {
	if given == nil {
		return chat.ButtonsDefaultHours
	}
	return *given
}

// choosersAt returns who may choose a button or fill in a form as the run has them: nil for everybody in the
// conversation, which in a direct message is its one person; whoever started the run; or the members the step names
// and those its variables hold. It reports false for choosers that cannot be applied as they stand.
func choosersAt(given *openapi.WorkflowChoosers, values map[string]value, toOne bool) ([]uuid.UUID, bool) {
	if toOne || given == nil {
		return nil, true
	}
	switch given.Kind {
	case openapi.ChoosersEveryone:
		return nil, true
	case openapi.ChoosersStarter:
		starter, ok := memberIn(values, variableMember)
		if !ok {
			return nil, false
		}
		return []uuid.UUID{starter}, true
	case openapi.ChoosersMembers:
		choosers := []uuid.UUID{}
		if given.MemberIds != nil {
			choosers = append(choosers, *given.MemberIds...)
		}
		if given.Variables != nil {
			for _, name := range *given.Variables {
				member, ok := memberIn(values, name)
				if !ok {
					return nil, false
				}
				if !slices.Contains(choosers, member) {
					choosers = append(choosers, member)
				}
			}
		}
		return choosers, true
	default:
		return nil, false
	}
}

// answerValues are the variables the answers of a form give a run: steps.<key>.<field key> for each field, typed by
// its field, and steps.<key>.member, who filled it in. An answer left empty is empty, as a variable a call of a webhook
// left out is, a checkbox "no".
func answerValues(form openapi.WorkflowStepForm, answers map[string]string, filler uuid.UUID) map[string]value {
	prefix := "steps." + *form.Key + "."
	found := map[string]value{prefix + chat.FormFiller: {Type: typeMember, Value: filler.String()}}
	if form.Fields == nil {
		return found
	}
	for _, field := range *form.Fields {
		answer, kind := answers[field.Key], answerType(field.Type)
		if answer == "" && field.Type == openapi.FormFieldCheckbox {
			answer = "no"
		}
		found[prefix+field.Key] = value{Type: kind, Value: answer}
	}
	return found
}

// channelIn returns the channel a variable of a run holds.
func channelIn(values map[string]value, name string) (uuid.UUID, bool) {
	if values[name].Type != typeChannel {
		return uuid.Nil, false
	}
	id, err := uuid.Parse(values[name].Value)
	return id, err == nil
}

// memberIn returns the member a variable of a run holds.
func memberIn(values map[string]value, name string) (uuid.UUID, bool) {
	if values[name].Type != typeMember {
		return uuid.Nil, false
	}
	id, err := uuid.Parse(values[name].Value)
	return id, err == nil
}

// left reports whether a step needs a member or a channel a call of a webhook left out: a variable that is not
// required and that the call did not hand over is empty. A message to such a member or into such a channel, a chooser
// of buttons or of who fills in a form, or whom a step adds to a channel fails the run with invalid_input instead of
// invalid. An answer of a form left empty comes from no call: such a step fails with invalid.
func left(due step, values map[string]value) bool {
	empty := func(name *string, kinds ...varType) bool {
		if name == nil || !strings.HasPrefix(*name, variableData) {
			return false
		}
		held, ok := values[*name]
		return ok && slices.Contains(kinds, held.Type) && held.Value == ""
	}
	to := due.destination()
	if to != nil && to.Kind == openapi.WorkflowDestinationKindVariable && empty(to.Variable, typeMember, typeChannel) {
		return true
	}
	switch due.kind {
	case stepSendButtons, stepForm:
		if c := due.choosers(); c != nil && c.Kind == openapi.ChoosersMembers && c.Variables != nil && (to == nil || !directAtRun(*to, values)) {
			for _, name := range *c.Variables {
				if empty(&name, typeMember) {
					return true
				}
			}
		}
	case stepAddToChannel:
		if who := due.add.Member; who != nil && who.Kind == openapi.StepMemberVariable {
			return empty(who.Variable, typeMember)
		}
	}
	return false
}

// recipientOf returns the member a direct message of a step goes to: the one the step names, or the one a variable
// of the run holds.
func recipientOf(to openapi.WorkflowDestination, values map[string]value) (uuid.UUID, bool) {
	if to.Kind == openapi.WorkflowDestinationKindMember {
		if to.MemberId == nil {
			return uuid.Nil, false
		}
		return *to.MemberId, true
	}
	if to.Variable == nil {
		return uuid.Nil, false
	}
	return memberIn(values, *to.Variable)
}

// direct returns the direct message of the bot with a member, which it opens if there is none yet. Opening checks
// the recipient only for a new one, so the engine asks first: nothing goes to somebody who is no active member any
// more.
func (s *Service) direct(ctx context.Context, spaceID, botID, recipient uuid.UUID) (uuid.UUID, openapi.WorkflowRunFailure, error) {
	if recipient == botID {
		return uuid.Nil, openapi.WorkflowRunFailureRecipientGone, nil
	}
	active := int64(0)
	err := s.tenants.InSpace(ctx, tenant.Bot(botID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		var err error
		active, err = scope.Queries.CountActiveMembersIn(ctx, dbgen.CountActiveMembersInParams{SpaceID: spaceID, Ids: []uuid.UUID{recipient}})
		if err != nil {
			return fmt.Errorf("check recipient of direct message: %w", err)
		}
		return nil
	})
	if failure, err := failureOf(err); err != nil || failure != "" {
		return uuid.Nil, failure, err
	}
	if active == 0 {
		return uuid.Nil, openapi.WorkflowRunFailureRecipientGone, nil
	}
	conversation, _, err := s.channels.OpenDirectConversation(ctx, tenant.Bot(botID), spaceID, openapi.DirectConversationOpen{MemberIds: []uuid.UUID{recipient}})
	var refused *apierror.Error
	if errors.As(err, &refused) && refused.Code == apierror.CodeInvalidRequest {
		// The recipient went between the question and the opening.
		return uuid.Nil, openapi.WorkflowRunFailureRecipientGone, nil
	}
	failure, err := failureOf(err)
	return conversation.Id, failure, err
}

// failureOf names what a refusal of sending means for a run. An error that is no refusal stays an error: the queue
// tries the step again.
func failureOf(err error) (openapi.WorkflowRunFailure, error) {
	if err == nil {
		return "", nil
	}
	if refusal, ok := chat.Refusal(err); ok {
		switch refusal {
		case openapi.ScheduledMessageFailureNoAccess:
			return openapi.WorkflowRunFailureNoAccess, nil
		case openapi.ScheduledMessageFailureArchived:
			return openapi.WorkflowRunFailureArchived, nil
		case openapi.ScheduledMessageFailurePostingRestricted:
			return openapi.WorkflowRunFailurePostingRestricted, nil
		case openapi.ScheduledMessageFailureMentionNotAllowed:
			return openapi.WorkflowRunFailureMentionNotAllowed, nil
		case openapi.ScheduledMessageFailureThreadGone:
			return openapi.WorkflowRunFailureThreadGone, nil
		default:
			return openapi.WorkflowRunFailureInvalid, nil
		}
	}
	var refused *apierror.Error
	if !errors.As(err, &refused) {
		return "", err
	}
	// Refused before any conversation was looked at: the bot is no active member of the space any more, or the
	// message itself does not pass.
	if refused.Code == apierror.CodeNotFound {
		return openapi.WorkflowRunFailureBotGone, nil
	}
	return openapi.WorkflowRunFailureInvalid, nil
}

// note notes what the step that is due came to and moves the run on: to the next step, into the way a step branch
// took, or to its end. With a failure the run fails at that step, and a condition that did not hold stops it there;
// done is nil for a failure that is no step's own, after the last attempt of the job. A step that sent buttons or a
// form makes the run wait for them instead, unless what became of them is known already, and a step delay makes it
// wait for the job this queues for the end of the wait. The variables the step provides join those of the run.
// handBack says that the job noting it is not the job of the run but that of a call: a run that goes on gets a new job
// workflow_run then. It reports
// whether the run has ended or is no longer this job's. It locks the workflow and then the run, and holds them only
// for this.
func (s *Service) note(ctx context.Context, args RunArgs, jobID int64, done *step, result acted, handBack bool) (bool, error) {
	failure := result.failure
	ended, outcome, trigger := true, "", ""
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		ended, outcome, trigger = true, "", ""
		var answers map[string]string
		if result.waitFor != uuid.Nil {
			// The message comes before the run: held until the run waits, a choice, the expiry or the deletion of the
			// message waits for this, and its job then finds the run waiting. Without the hold, its job could look
			// for the run in the moment between the question below and the commit, and find nothing.
			if err := chat.HoldActions(ctx, scope, result.waitFor); err != nil {
				return err
			}
			// A form sent in the moment before: its answers, taken before the workflow and the run are locked.
			var err error
			if answers, err = chat.TakeAnswers(ctx, scope, result.waitFor); err != nil {
				return err
			}
		}
		// Unlocked first, for the workflow that is locked before the run.
		unlocked, err := scope.Queries.ReadWorkflowRun(ctx, dbgen.ReadWorkflowRunParams{SpaceID: args.SpaceID, ID: args.RunID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("read run: %w", err)
		}
		workflow, err := scope.Queries.LockWorkflowOfRun(ctx, dbgen.LockWorkflowOfRunParams{SpaceID: args.SpaceID, ID: unlocked.WorkflowID})
		if err != nil {
			return fmt.Errorf("lock workflow of run: %w", err)
		}
		run, err := scope.Queries.LockWorkflowRun(ctx, dbgen.LockWorkflowRunParams{SpaceID: args.SpaceID, ID: args.RunID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("lock run: %w", err)
		}
		// Somebody cancelled the run meanwhile, or an earlier attempt of this job has noted the step already.
		if !dueFor(run, jobID) || (done != nil && *run.Position != done.id) {
			// Buttons sent for a run that was cancelled meanwhile wait for nothing.
			if run.EndedAt != nil && result.waitFor != uuid.Nil {
				return s.closeButtons(ctx, scope, &result.waitFor)
			}
			return nil
		}
		made, err := readRun(run)
		if err != nil {
			return err
		}
		trigger = made.trigger.kind
		current, ok := find(made.steps, *run.Position)
		if !ok {
			return fmt.Errorf("run %s is at a step it does not have", run.ID)
		}
		if failure == "" && result.waitFor != uuid.Nil {
			// A choice, the time or the deletion of the message may have come before the run waits: then the job
			// that told of it found no run waiting, and the run goes on here.
			settled, known, err := chat.ActionsOf(ctx, scope, result.waitFor, s.now())
			if err != nil {
				return err
			}
			if !known {
				if err := scope.Queries.WaitWorkflowRun(ctx, dbgen.WaitWorkflowRunParams{SpaceID: args.SpaceID, ID: run.ID, MessageID: &result.waitFor}); err != nil {
					return fmt.Errorf("let run wait: %w", err)
				}
				return nil
			}
			ended, outcome, err = s.resume(ctx, scope, workflow, run, made, current, settled, answers, &jobID)
			return err
		}
		if failure == "" && !result.waitUntil.IsZero() {
			// The job for the end of the wait is the one due from now on: queued with the wait, it is there for as long
			// as the run waits, and cancelling the run takes it back.
			queued, err := s.jobs.InsertTx(ctx, scope.Tx, RunArgs{SpaceID: args.SpaceID, RunID: run.ID}, &river.InsertOpts{ScheduledAt: result.waitUntil})
			if err != nil {
				return fmt.Errorf("queue end of wait: %w", err)
			}
			err = scope.Queries.DelayWorkflowRun(ctx, dbgen.DelayWorkflowRunParams{SpaceID: args.SpaceID, ID: run.ID, Until: &result.waitUntil, JobID: &queued.Job.ID})
			if err != nil {
				return fmt.Errorf("let run wait: %w", err)
			}
			return nil
		}
		executed := dbgen.AddWorkflowRunStepParams{
			SpaceID: args.SpaceID, RunID: run.ID, StepID: current.id, Type: current.kind, Outcome: stepSucceeded,
			Status: result.status, DurationMs: result.durationMs,
		}
		stopped := failure == "" && result.stopped
		switch {
		case failure != "":
			reason := string(failure)
			executed.Outcome, executed.Failure = stepFailed, &reason
		case stopped:
			executed.Outcome = stepStopped
		case result.way != nil:
			// A position among the branches, or otherwise; the history keeps the name the branch has in the run's
			// copy of the steps, taken when the run started, since that copy goes when the run ends.
			taken := int16(*result.way)
			executed.Branch = &taken
			if branches := branchesOf(current); *result.way >= 0 && *result.way < len(branches) {
				executed.BranchName = &branches[*result.way].Name
			}
		case current.start && current.form.Key != nil:
			// The form the workflow opened when it started: the start noted who filled it in with the answers.
			values := map[string]value{}
			if err := json.Unmarshal(run.Variables, &values); err != nil {
				return fmt.Errorf("read variables of run: %w", err)
			}
			if filler, ok := memberIn(values, "steps."+*current.form.Key+"."+chat.FormFiller); ok {
				executed.MemberID = &filler
			}
		}
		if err := scope.Queries.AddWorkflowRunStep(ctx, executed); err != nil {
			return fmt.Errorf("note step of run: %w", err)
		}
		following, more := dueAfter(made.steps, current, result.way)
		if failure == "" && !stopped && more {
			ended = false
			variables, err := withValues(run.Variables, result.values)
			if err != nil {
				return err
			}
			if !handBack {
				if err := scope.Queries.AdvanceWorkflowRun(ctx, dbgen.AdvanceWorkflowRunParams{
					SpaceID: args.SpaceID, ID: run.ID, Position: &following, Variables: variables,
				}); err != nil {
					return fmt.Errorf("move run on: %w", err)
				}
				return nil
			}
			queued, err := s.jobs.InsertTx(ctx, scope.Tx, args, nil)
			if err != nil {
				return fmt.Errorf("queue run: %w", err)
			}
			if err := scope.Queries.ResumeWorkflowRun(ctx, dbgen.ResumeWorkflowRunParams{
				SpaceID: args.SpaceID, ID: run.ID, Position: &following, Variables: variables, JobID: &queued.Job.ID,
			}); err != nil {
				return fmt.Errorf("move run on: %w", err)
			}
			return nil
		}
		end := dbgen.EndWorkflowRunParams{SpaceID: args.SpaceID, ID: run.ID, State: runSucceeded}
		switch {
		case failure != "":
			end.State, end.Failure, end.FailedStep = runFailed, executed.Failure, &current.id
		case stopped:
			end.State, end.StoppedStep = runStopped, &current.id
		}
		if err := scope.Queries.EndWorkflowRun(ctx, end); err != nil {
			return fmt.Errorf("end run: %w", err)
		}
		outcome = end.State
		if stopped {
			// No failure: the workflow did what it says. It counts neither as a failure in a row nor as a success.
			return nil
		}
		return s.count(ctx, scope, workflow, trigger, failure != "")
	})
	// The space went for good and took the run with it.
	if errors.Is(err, tenant.ErrSpaceGone) {
		return true, nil
	}
	if err == nil && outcome != "" {
		s.ended.WithLabelValues(trigger, outcome).Inc()
	}
	return ended, err
}

// resume goes on with a locked run whose step that sent buttons or a form is due, with what became of them: a choice
// or the form sent fills the step's variables and moves the run to the next step or to its end; buttons or a form
// that expired end the run as expired, and a message deleted with them, or buttons closed, cancel it. answers are
// those of the form, taken from its message; a form sent whose answers went with the message before the run took them
// cancels the run, as a deleted message takes a choice with it. With jobID, the job of the run goes on with the next
// step itself; without, a new job is queued for it. It reports whether the run has ended and, if so, the state it
// ended in.
func (s *Service) resume(ctx context.Context, scope *tenant.Scope, workflow dbgen.Workflow, run dbgen.WorkflowRun, made definition, current step, settled chat.Settled, answers map[string]string, jobID *int64) (bool, string, error) {
	spaceID := run.SpaceID
	if current.kind != stepSendButtons && current.kind != stepForm {
		return true, "", fmt.Errorf("run %s waits at a step that sends no buttons", run.ID)
	}
	end := func(state, stepOutcome string) (bool, string, error) {
		if stepOutcome != "" {
			err := scope.Queries.AddWorkflowRunStep(ctx, dbgen.AddWorkflowRunStepParams{
				SpaceID: spaceID, RunID: run.ID, StepID: current.id, Type: current.kind, Outcome: stepOutcome,
			})
			if err != nil {
				return true, "", fmt.Errorf("note step of run: %w", err)
			}
		}
		if err := scope.Queries.EndWorkflowRun(ctx, dbgen.EndWorkflowRunParams{SpaceID: spaceID, ID: run.ID, State: state}); err != nil {
			return true, "", fmt.Errorf("end run: %w", err)
		}
		return true, state, nil
	}
	switch settled.Outcome {
	case chat.OutcomeDecided:
	case chat.OutcomeExpired:
		// No failure: nobody chose. It counts neither as a failure in a row nor as a success.
		return end(runExpired, stepExpired)
	case chat.OutcomeDeleted, chat.OutcomeClosed:
		return end(runCancelled, "")
	default:
		return true, "", errUnknownOutcome
	}
	values := map[string]value{}
	if err := json.Unmarshal(run.Variables, &values); err != nil {
		return true, "", fmt.Errorf("read variables of run: %w", err)
	}
	var filler *uuid.UUID
	if current.kind == stepForm {
		if answers == nil {
			return end(runCancelled, "")
		}
		if current.form.Key == nil {
			return true, "", fmt.Errorf("run %s waits at a form without a key", run.ID)
		}
		maps.Copy(values, answerValues(current.form, answers, settled.MemberID))
		filler = &settled.MemberID
	} else {
		buttons := current.ask.Buttons
		if buttons == nil || settled.Button < 0 || settled.Button >= len(*buttons) || current.ask.Key == nil {
			return true, "", fmt.Errorf("run %s was told of a button its step does not have", run.ID)
		}
		// The label as the step of the run has it: the buttons of the message were made from it, in its order.
		prefix := "steps." + *current.ask.Key + "."
		values[prefix+variableButton] = value{Type: typeText, Value: (*buttons)[settled.Button].Label}
		values[prefix+variableChooser] = value{Type: typeMember, Value: settled.MemberID.String()}
	}
	variables, err := json.Marshal(values)
	if err != nil {
		return true, "", err
	}
	err = scope.Queries.AddWorkflowRunStep(ctx, dbgen.AddWorkflowRunStepParams{
		SpaceID: spaceID, RunID: run.ID, StepID: current.id, Type: current.kind, Outcome: stepSucceeded, MemberID: filler,
	})
	if err != nil {
		return true, "", fmt.Errorf("note step of run: %w", err)
	}
	following, more := next(made.steps, current.id)
	if !more {
		if err := scope.Queries.EndWorkflowRun(ctx, dbgen.EndWorkflowRunParams{SpaceID: spaceID, ID: run.ID, State: runSucceeded}); err != nil {
			return true, "", fmt.Errorf("end run: %w", err)
		}
		return true, runSucceeded, s.count(ctx, scope, workflow, made.trigger.kind, false)
	}
	if jobID != nil {
		err := scope.Queries.AdvanceWorkflowRun(ctx, dbgen.AdvanceWorkflowRunParams{SpaceID: spaceID, ID: run.ID, Position: &following, Variables: variables})
		if err != nil {
			return true, "", fmt.Errorf("move run on: %w", err)
		}
		return false, "", nil
	}
	queued, err := s.jobs.InsertTx(ctx, scope.Tx, RunArgs{SpaceID: spaceID, RunID: run.ID}, nil)
	if err != nil {
		return true, "", fmt.Errorf("queue run: %w", err)
	}
	err = scope.Queries.ResumeWorkflowRun(ctx, dbgen.ResumeWorkflowRunParams{
		SpaceID: spaceID, ID: run.ID, Position: &following, Variables: variables, JobID: &queued.Job.ID,
	})
	if err != nil {
		return true, "", fmt.Errorf("move run on: %w", err)
	}
	return false, "", nil
}

// errUnknownOutcome is an end of buttons only a later release tells of; the job waits for a pod of that release.
var errUnknownOutcome = errors.New("workflows: buttons ended in a way this version does not know")

// ActionsSettledWorker goes on with the run that waits for buttons once they are decided, expire or go with their
// message (chat.ActionsSettledArgs). It locks the workflow and then the run, as the engine does when it notes a step.
// A job that comes twice, or for buttons nothing waits for, finds no run waiting and does nothing.
type ActionsSettledWorker struct {
	river.WorkerDefaults[chat.ActionsSettledArgs]
	service *Service
}

func NewActionsSettledWorker(service *Service) *ActionsSettledWorker {
	return &ActionsSettledWorker{service: service}
}

func (w *ActionsSettledWorker) Work(ctx context.Context, job *river.Job[chat.ActionsSettledArgs]) error {
	err := w.service.settle(ctx, job.Args)
	var newer unknownWorkflow
	if errors.As(err, &newer) {
		w.service.leave(ctx, metByRun, job.Args.SpaceID, newer)
		return river.JobSnooze(unknownDefinitionRetry)
	}
	if errors.Is(err, errUnknownOutcome) {
		slog.WarnContext(ctx, "a run waits for buttons in a way this version does not know; waiting for a newer worker",
			"spaceId", job.Args.SpaceID, "messageId", job.Args.MessageID, "error", err)
		return river.JobSnooze(unknownDefinitionRetry)
	}
	if err == nil || !queue.LastAttempt(ctx, job.JobRow) {
		return err
	}
	// The last attempt: discarded, the job would leave the run waiting for good, its buttons no longer able to tell
	// it. The history says that the run did not go on instead, as for a run whose step failed every attempt.
	slog.ErrorContext(ctx, "a run that waits for buttons could not go on", "spaceId", job.Args.SpaceID, "messageId", job.Args.MessageID, "error", err)
	failCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), runFailTimeout)
	defer cancel()
	if err := w.service.failWaiting(failCtx, job.Args); err != nil {
		// A snooze counts no attempt: the job comes back until the database answers.
		slog.ErrorContext(ctx, "a run that waits for buttons could not be marked as failed", "spaceId", job.Args.SpaceID, "messageId", job.Args.MessageID, "error", err)
		return river.JobSnooze(runFailRetry)
	}
	return nil
}

// failWaiting ends the run that waits for the buttons of a message as failed with `error`, at its step: what became
// of the buttons could not be applied, however often the job tried.
func (s *Service) failWaiting(ctx context.Context, args chat.ActionsSettledArgs) error {
	var triggers []string
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		triggers = nil
		waiting, err := scope.Queries.FindRunWaitingFor(ctx, dbgen.FindRunWaitingForParams{SpaceID: args.SpaceID, MessageID: &args.MessageID})
		if err != nil {
			return fmt.Errorf("find run waiting for buttons: %w", err)
		}
		if len(waiting) == 0 {
			// No run waits yet: the engine takes the answers of a form when it notes that it waits.
			return nil
		}
		// The answers of a form go with the run that does not take them, taken before the workflow and the run are
		// locked, as the message comes first.
		if _, err := chat.TakeAnswers(ctx, scope, args.MessageID); err != nil {
			return err
		}
		for _, found := range waiting {
			workflow, err := scope.Queries.LockWorkflowOfRun(ctx, dbgen.LockWorkflowOfRunParams{SpaceID: args.SpaceID, ID: found.WorkflowID})
			if err != nil {
				return fmt.Errorf("lock workflow of run: %w", err)
			}
			run, err := scope.Queries.LockWorkflowRun(ctx, dbgen.LockWorkflowRunParams{SpaceID: args.SpaceID, ID: found.ID})
			if isNoRows(err) {
				continue
			}
			if err != nil {
				return fmt.Errorf("lock run: %w", err)
			}
			if run.EndedAt != nil || run.State != runWaiting || run.Position == nil || run.WaitingMessageID == nil || *run.WaitingMessageID != args.MessageID {
				continue
			}
			trigger, err := triggerOf(run.Trigger)
			if err != nil {
				return err
			}
			failure := string(openapi.WorkflowRunFailureError)
			// Only a step that sends buttons or a form waits; the copy of the steps is read no further than for the
			// type of the step, as it may be what failed.
			err = scope.Queries.AddWorkflowRunStep(ctx, dbgen.AddWorkflowRunStepParams{
				SpaceID: args.SpaceID, RunID: run.ID, StepID: *run.Position, Type: stepTypeAt(run.Steps, *run.Position), Outcome: stepFailed, Failure: &failure,
			})
			if err != nil {
				return fmt.Errorf("note step of run: %w", err)
			}
			err = scope.Queries.EndWorkflowRun(ctx, dbgen.EndWorkflowRunParams{
				SpaceID: args.SpaceID, ID: run.ID, State: runFailed, Failure: &failure, FailedStep: run.Position,
			})
			if err != nil {
				return fmt.Errorf("end run: %w", err)
			}
			if err := s.count(ctx, scope, workflow, trigger, true); err != nil {
				return err
			}
			triggers = append(triggers, trigger)
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err == nil {
		for _, trigger := range triggers {
			s.ended.WithLabelValues(trigger, runFailed).Inc()
		}
	}
	return err
}

// typedStep is a stored step as far as stepTypeAt reads it: its ID, its type and the lists of a step branch.
type typedStep struct {
	ID       uuid.UUID `json:"id"`
	Type     string    `json:"type"`
	Branches []struct {
		Steps []typedStep `json:"steps"`
	} `json:"branches"`
	Otherwise []typedStep `json:"otherwise"`
}

// stepTypeAt reads the type of the step with this ID from the stored steps of a run, wherever in the tree it is,
// without checking the rest; send_buttons if it cannot tell.
func stepTypeAt(steps []byte, id uuid.UUID) string {
	var list []typedStep
	if err := json.Unmarshal(steps, &list); err == nil {
		if kind := typeIn(list, id); kind == stepSendButtons || kind == stepForm {
			return kind
		}
	}
	return stepSendButtons
}

// typeIn returns the type of the step with this ID in a list and the lists below it; empty if it has none.
func typeIn(list []typedStep, id uuid.UUID) string {
	for _, one := range list {
		if one.ID == id {
			return one.Type
		}
		for _, branch := range one.Branches {
			if kind := typeIn(branch.Steps, id); kind != "" {
				return kind
			}
		}
		if kind := typeIn(one.Otherwise, id); kind != "" {
			return kind
		}
	}
	return ""
}

// settle goes on with the run that waits for the buttons or the form of a message, as they ended.
func (s *Service) settle(ctx context.Context, args chat.ActionsSettledArgs) error {
	type ending struct{ trigger, state string }
	var endings []ending
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		endings = nil
		waiting, err := scope.Queries.FindRunWaitingFor(ctx, dbgen.FindRunWaitingForParams{SpaceID: args.SpaceID, MessageID: &args.MessageID})
		if err != nil {
			return fmt.Errorf("find run waiting for buttons: %w", err)
		}
		if len(waiting) == 0 {
			// No run waits yet: the engine takes the answers of a form when it notes that it waits, and goes on there.
			return nil
		}
		// The answers of a form, taken before the workflow and the run are locked, as the message comes first. A run
		// that stops waiting in the moment between (cancelled) takes them with it.
		answers, err := chat.TakeAnswers(ctx, scope, args.MessageID)
		if err != nil {
			return err
		}
		for _, found := range waiting {
			workflow, err := scope.Queries.LockWorkflowOfRun(ctx, dbgen.LockWorkflowOfRunParams{SpaceID: args.SpaceID, ID: found.WorkflowID})
			if err != nil {
				return fmt.Errorf("lock workflow of run: %w", err)
			}
			run, err := scope.Queries.LockWorkflowRun(ctx, dbgen.LockWorkflowRunParams{SpaceID: args.SpaceID, ID: found.ID})
			if isNoRows(err) {
				continue
			}
			if err != nil {
				return fmt.Errorf("lock run: %w", err)
			}
			// Gone on already, or cancelled meanwhile.
			if run.EndedAt != nil || run.State != runWaiting || run.Position == nil || run.WaitingMessageID == nil || *run.WaitingMessageID != args.MessageID {
				continue
			}
			made, err := readRun(run)
			if err != nil {
				return err
			}
			current, ok := find(made.steps, *run.Position)
			if !ok {
				return fmt.Errorf("run %s is at a step it does not have", run.ID)
			}
			settled := chat.Settled{Outcome: args.Outcome, Button: args.Button, MemberID: args.MemberID}
			ended, state, err := s.resume(ctx, scope, workflow, run, made, current, settled, answers, nil)
			if err != nil {
				return err
			}
			if ended && state != "" {
				endings = append(endings, ending{trigger: made.trigger.kind, state: state})
			}
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err == nil {
		for _, one := range endings {
			s.ended.WithLabelValues(one.trigger, one.state).Inc()
		}
	}
	return err
}

// withValues adds what a step provides to the variables of a run, as the run stores them.
func withValues(variables []byte, provided map[string]value) ([]byte, error) {
	if len(provided) == 0 {
		return variables, nil
	}
	held := map[string]value{}
	if err := json.Unmarshal(variables, &held); err != nil {
		return nil, fmt.Errorf("read variables of run: %w", err)
	}
	maps.Copy(held, provided)
	return json.Marshal(held)
}

// count counts the runs of a locked workflow that failed in a row, and switches a published workflow off once
// there are MaxFailedRunsInARow of them: the audit log says so, and the channels it is switched on in hear it. A run
// that a call of a webhook started (kind is the trigger of the run) counts neither as a failure in a row nor as a
// success: what the call hands over decides whether it fails, and which way it fails can depend on whether an
// address belongs to a member. A row of them that switched the workflow off would tell whoever holds the address so
// through the 404 that follows (docs/specification.md 3.25).
func (s *Service) count(ctx context.Context, scope *tenant.Scope, workflow dbgen.Workflow, kind string, failed bool) error {
	if kind == triggerWebhook {
		return nil
	}
	inARow, err := scope.Queries.NoteWorkflowRunEnded(ctx, dbgen.NoteWorkflowRunEndedParams{SpaceID: workflow.SpaceID, ID: workflow.ID, Failed: failed})
	if err != nil {
		return fmt.Errorf("count failed runs of workflow: %w", err)
	}
	if inARow < MaxFailedRunsInARow || workflow.State != statePublished || workflow.RemovedAt != nil {
		return nil
	}
	// A schedule stops with it; publishing it again plans the next time.
	if err := s.unplan(ctx, scope, workflow); err != nil {
		return err
	}
	reason := reasonFailing
	err = scope.Queries.SetWorkflowState(ctx, dbgen.SetWorkflowStateParams{SpaceID: workflow.SpaceID, ID: workflow.ID, State: stateDisabled, StateReason: &reason})
	if err != nil {
		return fmt.Errorf("switch failing workflow off: %w", err)
	}
	// The system acts: the entry has no actor.
	err = audit.Record(ctx, scope.Queries, workflow.SpaceID, audit.Event{
		Action: audit.WorkflowDisabled, TargetType: audit.TargetWorkflow, Target: workflow.ID, Data: map[string]any{"reason": reason},
	})
	if err != nil {
		return err
	}
	return tellChannels(ctx, scope, workflow.ID)
}

// cancel ends a run whose workflow was removed or whose space is deleted, unless it has ended or is another job's
// by now.
func (s *Service) cancel(ctx context.Context, args RunArgs, jobID int64) error {
	trigger := ""
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		trigger = ""
		run, err := scope.Queries.LockWorkflowRun(ctx, dbgen.LockWorkflowRunParams{SpaceID: args.SpaceID, ID: args.RunID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("lock run: %w", err)
		}
		if !dueFor(run, jobID) {
			return nil
		}
		if trigger, err = triggerOf(run.Trigger); err != nil {
			return err
		}
		if err := scope.Queries.EndWorkflowRun(ctx, dbgen.EndWorkflowRunParams{SpaceID: args.SpaceID, ID: run.ID, State: runCancelled}); err != nil {
			return fmt.Errorf("cancel run: %w", err)
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err == nil && trigger != "" {
		s.ended.WithLabelValues(trigger, runCancelled).Inc()
	}
	return err
}

// Finished runs go after RunRetention, and with the last of its runs a workflow that was removed that long ago.
const (
	RunCleanupInterval = 24 * time.Hour
	RunRetention       = 30 * 24 * time.Hour
	runCleanupBatch    = 5000
	runCleanupRounds   = 200
	runCleanupTimeout  = 5 * time.Minute
	// runCleanupPause is after how long the job goes on when one run of it did not remove all.
	runCleanupPause = time.Minute
)

// RunCleanupArgs removes the runs of workflows that ended long ago. The job is periodic and carries nothing.
type RunCleanupArgs struct{}

func (RunCleanupArgs) Kind() string { return "workflow_run_cleanup" }

func (RunCleanupArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: queue.Maintenance}
}

type RunCleanupWorker struct {
	river.WorkerDefaults[RunCleanupArgs]
	service *Service
}

func NewRunCleanupWorker(service *Service) *RunCleanupWorker {
	return &RunCleanupWorker{service: service}
}

func (w *RunCleanupWorker) Timeout(*river.Job[RunCleanupArgs]) time.Duration {
	return runCleanupTimeout
}

func (w *RunCleanupWorker) Work(ctx context.Context, _ *river.Job[RunCleanupArgs]) error {
	s := w.service
	before := s.now().Add(-RunRetention)
	// The questions run across spaces, so the schema answers them through functions of its own. The runs first: a
	// removed workflow goes only once it has none left.
	sweeps := []struct {
		what   string
		remove func(queries *dbgen.Queries) (int32, error)
	}{
		{"runs of workflows", func(queries *dbgen.Queries) (int32, error) {
			return queries.RemoveOldWorkflowRuns(ctx, dbgen.RemoveOldWorkflowRunsParams{EndedBefore: before, MaxRows: runCleanupBatch})
		}},
		{"removed workflows", func(queries *dbgen.Queries) (int32, error) {
			return queries.RemoveRemovedWorkflows(ctx, dbgen.RemoveRemovedWorkflowsParams{RemovedBefore: before, MaxRows: runCleanupBatch})
		}},
	}
	for _, sweep := range sweeps {
		total, done := int64(0), false
		for range runCleanupRounds {
			var removed int32
			err := s.tenants.Unbound(ctx, func(tx pgx.Tx, queries *dbgen.Queries) error {
				if err := db.AllowLonger(ctx, tx, runCleanupTimeout); err != nil {
					return err
				}
				var err error
				removed, err = sweep.remove(queries)
				return err
			})
			if err != nil {
				return fmt.Errorf("remove old %s: %w", sweep.what, err)
			}
			total += int64(removed)
			if removed < runCleanupBatch {
				done = true
				break
			}
		}
		if total > 0 {
			slog.InfoContext(ctx, "old "+sweep.what+" removed", "count", total)
		}
		if !done {
			slog.WarnContext(ctx, "more old "+sweep.what+" are left than one run removes; going on shortly")
			return river.JobSnooze(runCleanupPause)
		}
	}
	return nil
}
