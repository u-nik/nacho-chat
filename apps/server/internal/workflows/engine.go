package workflows

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// The engine executes the runs of workflows (docs/specification.md 3.25, 5.9): the job workflow_run, in a queue of
// its own. It executes one step after another. Each step acts first, in a transaction of its own as the bot of the
// workflow, and then the engine notes what the step came to, in another. A message carries a client ID that
// follows from the run and the step, so an attempt that comes again finds the message instead of sending it twice.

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
	if errors.Is(err, errUnknownDefinition) {
		// A later release wrote the run during a rollout. A snooze counts no attempt: the job waits for a pod of
		// that release instead of failing the run here.
		slog.WarnContext(ctx, "run of workflow holds what this version does not know; waiting for a newer worker",
			"spaceId", job.Args.SpaceID, "runId", job.Args.RunID)
		return river.JobSnooze(unknownDefinitionRetry)
	}
	if err == nil || job.Attempt < job.MaxAttempts {
		return err
	}
	// The last attempt: the history says that the run did not go through instead of showing it as running.
	slog.ErrorContext(ctx, "run of workflow could not be executed", "spaceId", job.Args.SpaceID, "runId", job.Args.RunID, "error", err)
	// The time of the attempt may be up; marking the run gets its own.
	failCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), runFailTimeout)
	defer cancel()
	if _, err := w.service.note(failCtx, job.Args, job.ID, nil, openapi.WorkflowRunFailureError); err != nil {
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
	botID          uuid.UUID
	label          chat.Label
	mentionChannel bool
	zone           *time.Location
	// slug is the space's, for the link of a message.
	slug string
	// threadRoot is the thread a reply of the step goes into: the message of the trigger, or the message whose
	// thread it stands in; nil where the message is gone.
	threadRoot *uuid.UUID
	// refused is why the run fails before the step acts: a member or a channel the call of a webhook handed over
	// leads nowhere (checkInput). Empty otherwise.
	refused openapi.WorkflowRunFailure
}

// execute executes the steps of a run that are due, one after the other, until the run has ended or the job is no
// longer the one due. An error is one that another attempt may get past.
func (s *Service) execute(ctx context.Context, args RunArgs, jobID int64) error {
	for {
		next, err := s.read(ctx, args, jobID)
		if err != nil || next == nil {
			return err
		}
		failure := next.refused
		if failure == "" {
			if failure, err = s.act(ctx, args.SpaceID, *next); err != nil {
				return err
			}
		}
		ended, err := s.note(ctx, args, jobID, &next.step, failure)
		if err != nil || ended {
			return err
		}
	}
}

// read returns the step of a run that is due for this job, nil if there is nothing to do: the run is gone or has
// ended, or another job is due for it. A run whose workflow was removed or whose space is deleted ends as
// cancelled here.
func (s *Service) read(ctx context.Context, args RunArgs, jobID int64) (*due, error) {
	var found *due
	gone := false
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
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
		made, err := readStored(run.Trigger, run.Steps)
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
			runID: run.ID, conversationID: run.ConversationID, step: current, values: values, botID: workflow.MemberID,
			label: chat.Label{Name: &workflow.Name}, mentionChannel: workflow.MentionChannel, zone: zone, slug: scope.Space.Slug,
		}
		if workflow.Emoji != "" {
			found.label.Emoji = &workflow.Emoji
		}
		if to := current.send.To; to != nil && to.Kind == openapi.WorkflowDestinationKindThread {
			if found.threadRoot, err = threadOf(ctx, scope, run.ConversationID, values); err != nil {
				return err
			}
		}
		// What a call of a webhook handed over is resolved before the first step (docs/specification.md 3.25).
		if made.trigger.kind == triggerWebhook && current.id == made.steps[0].id {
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

// resolve returns the values of a run with what a step's text asks of the message of its trigger read now: its text
// as the bot reads it, empty once it is deleted, and its link. A run keeps the message, never its text
// (docs/specification.md 3.25). It returns why the step refused, as act does.
func (s *Service) resolve(ctx context.Context, spaceID uuid.UUID, next due, text string) (map[string]value, openapi.WorkflowRunFailure, error) {
	values := maps.Clone(next.values)
	var quoted *string
	for _, name := range placeholders(text) {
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

// act executes a step: it sends its message as the bot of the workflow, with every check of sending as it stands
// now. It returns why the step refused, nothing if it went through; an error is one that another attempt may get
// past.
func (s *Service) act(ctx context.Context, spaceID uuid.UUID, next due) (openapi.WorkflowRunFailure, error) {
	send := next.step.send
	if send.To == nil || send.Text == nil {
		return openapi.WorkflowRunFailureInvalid, nil
	}
	values, failure, err := s.resolve(ctx, spaceID, next, *send.Text)
	if err != nil || failure != "" {
		return failure, err
	}
	text, ok := render(*send.Text, values, next.zone)
	if !ok || text == "" || utf8.RuneCountInString(text) > chat.MaxMessageLength {
		return openapi.WorkflowRunFailureInvalid, nil
	}
	bot := tenant.Bot(next.botID)
	conversationID := next.conversationID
	var thread *uuid.UUID
	switch send.To.Kind {
	case openapi.WorkflowDestinationKindRunChannel:
	case openapi.WorkflowDestinationKindThread:
		if next.threadRoot == nil {
			if _, ok := values[variableMessage]; !ok {
				return openapi.WorkflowRunFailureInvalid, nil
			}
			return openapi.WorkflowRunFailureThreadGone, nil
		}
		thread = next.threadRoot
	case openapi.WorkflowDestinationKindChannel:
		if send.To.ConversationId == nil {
			return openapi.WorkflowRunFailureInvalid, nil
		}
		conversationID = *send.To.ConversationId
	default:
		if left(*send.To, next.values) {
			return openapi.WorkflowRunFailureInvalidInput, nil
		}
		recipient, ok := recipientOf(*send.To, next.values)
		if !ok {
			return openapi.WorkflowRunFailureInvalid, nil
		}
		direct, failure, err := s.direct(ctx, spaceID, next.botID, recipient)
		if err != nil || failure != "" {
			return failure, err
		}
		conversationID = direct
	}
	_, _, err = s.channels.Send(ctx, bot, spaceID, conversationID, chat.Post{
		// From the run and the step: an attempt that comes again finds the message of the one before.
		ClientID: uuid.NewSHA1(next.runID, next.step.id[:]), Body: text, ThreadRootID: thread, Label: &next.label,
		MentionChannel: &next.mentionChannel,
	})
	return failureOf(err)
}

// left reports whether a direct message goes to a member a call of a webhook left out: a variable that is not
// required and that the call did not hand over is empty.
func left(to openapi.WorkflowDestination, values map[string]value) bool {
	if to.Kind != openapi.WorkflowDestinationKindVariable || to.Variable == nil {
		return false
	}
	held, ok := values[*to.Variable]
	return ok && held.Type == typeMember && held.Value == ""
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
	if to.Variable == nil || values[*to.Variable].Type != typeMember {
		return uuid.Nil, false
	}
	id, err := uuid.Parse(values[*to.Variable].Value)
	return id, err == nil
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

// note notes what the step that is due came to and moves the run on: to the next step, or to its end. With a
// failure the run fails at that step; done is nil for a failure that is no step's own, after the last attempt of
// the job. It reports whether the run has ended or is no longer this job's. It locks the workflow and then the
// run, and holds them only for this.
func (s *Service) note(ctx context.Context, args RunArgs, jobID int64, done *step, failure openapi.WorkflowRunFailure) (bool, error) {
	ended, result, trigger := true, "", ""
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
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
			return nil
		}
		made, err := readStored(run.Trigger, run.Steps)
		if err != nil {
			return err
		}
		trigger = made.trigger.kind
		current, ok := find(made.steps, *run.Position)
		if !ok {
			return fmt.Errorf("run %s is at a step it does not have", run.ID)
		}
		executed := dbgen.AddWorkflowRunStepParams{SpaceID: args.SpaceID, RunID: run.ID, StepID: current.id, Type: current.kind, Outcome: stepSucceeded}
		if failure != "" {
			reason := string(failure)
			executed.Outcome, executed.Failure = stepFailed, &reason
		}
		if err := scope.Queries.AddWorkflowRunStep(ctx, executed); err != nil {
			return fmt.Errorf("note step of run: %w", err)
		}
		following, more := next(made.steps, current.id)
		if failure == "" && more {
			ended = false
			err := scope.Queries.AdvanceWorkflowRun(ctx, dbgen.AdvanceWorkflowRunParams{SpaceID: args.SpaceID, ID: run.ID, Position: &following, Variables: run.Variables})
			if err != nil {
				return fmt.Errorf("move run on: %w", err)
			}
			return nil
		}
		end := dbgen.EndWorkflowRunParams{SpaceID: args.SpaceID, ID: run.ID, State: runSucceeded}
		if failure != "" {
			end.State, end.Failure, end.FailedStep = runFailed, executed.Failure, &current.id
		}
		if err := scope.Queries.EndWorkflowRun(ctx, end); err != nil {
			return fmt.Errorf("end run: %w", err)
		}
		result = end.State
		return s.count(ctx, scope, workflow, failure != "")
	})
	// The space went for good and took the run with it.
	if errors.Is(err, tenant.ErrSpaceGone) {
		return true, nil
	}
	if err == nil && result != "" {
		s.ended.WithLabelValues(trigger, result).Inc()
	}
	return ended, err
}

// count counts the runs of a locked workflow that failed in a row, and switches a published workflow off once
// there are MaxFailedRunsInARow of them: the audit log says so, and the channels it is switched on in hear it.
func (s *Service) count(ctx context.Context, scope *tenant.Scope, workflow dbgen.Workflow, failed bool) error {
	inARow, err := scope.Queries.NoteWorkflowRunEnded(ctx, dbgen.NoteWorkflowRunEndedParams{SpaceID: workflow.SpaceID, ID: workflow.ID, Failed: failed})
	if err != nil {
		return fmt.Errorf("count failed runs of workflow: %w", err)
	}
	if inARow < MaxFailedRunsInARow || workflow.State != statePublished || workflow.RemovedAt != nil {
		return nil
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
			err := s.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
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
