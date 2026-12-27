package workflows

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// A run is one execution of a workflow in one channel (docs/specification.md 3.25). A person starts one by hand;
// the engine executes it (engine.go). Whoever may manage bots reads the history of a workflow and cancels a run
// that has not ended. The history holds no content: a run keeps its variables only until it ends.

// The states of a run, as the database stores them. It starts as queued, is running from its first step on and
// waiting while a step waits for a choice or for the end of a delay; it ends in one of the others. Later parts add
// states, and nothing here lists them all.
const (
	runWaiting   = "waiting"
	runSucceeded = "succeeded"
	runFailed    = "failed"
	runCancelled = "cancelled"
	// runExpired is a run whose buttons expired before anybody chose: no failure, and it counts for nothing.
	runExpired = "expired"
	// runStopped is a run whose condition did not hold: no failure either, and it counts for nothing.
	runStopped = "stopped"
)

// Outcomes of an executed step.
const (
	stepSucceeded = "succeeded"
	stepFailed    = "failed"
	stepExpired   = "expired"
	stepStopped   = "stopped"
)

// capRetry is after how long a start beyond a cap is worth another try: when a run ends is not known.
const capRetry = time.Minute

// runStateCode is how a state is spelled. One this server does not know matches nothing: a newer client asks for
// it during a rollout, and its filter must not fail on the older pod.
var runStateCode = regexp.MustCompile(`^[a-z][a-z_]{0,31}$`)

// stored run with whether the reader sees its channel.
type storedRun struct {
	row     dbgen.WorkflowRun
	visible bool
}

// runViews shows runs with who started them. A run in a channel the reader does not see names neither the channel
// nor who started it there.
func runViews(ctx context.Context, scope *tenant.Scope, rows []storedRun) ([]openapi.WorkflowRun, error) {
	shown := make([]openapi.WorkflowRun, 0, len(rows))
	var ids []uuid.UUID
	for _, one := range rows {
		if one.visible && one.row.StartedBy != nil {
			ids = append(ids, *one.row.StartedBy)
		}
	}
	refs, err := chat.MemberRefs(ctx, scope, ids)
	if err != nil {
		return nil, err
	}
	waiting, err := waitingFor(ctx, scope, rows)
	if err != nil {
		return nil, err
	}
	for _, one := range rows {
		row := one.row
		view := openapi.WorkflowRun{
			Id: row.ID, WorkflowId: row.WorkflowID, State: row.State, FailedStepId: row.FailedStep,
			StartedAt: row.StartedAt, EndedAt: row.EndedAt,
		}
		// Only while it waits: a pod of the previous release ends a run without clearing the message or the time.
		if row.WaitingMessageID != nil && row.State == runWaiting && row.EndedAt == nil {
			if conversationID, ok := waiting[*row.WaitingMessageID]; ok {
				view.WaitingFor = &openapi.WorkflowRunWaiting{ConversationId: conversationID, MessageId: *row.WaitingMessageID}
			}
		}
		if row.WaitingUntil != nil && row.State == runWaiting && row.EndedAt == nil {
			view.WaitingUntil = row.WaitingUntil
		}
		if row.State == runStopped {
			view.StoppedStepId = row.StoppedStep
		}
		if row.Failure != nil {
			failure := openapi.WorkflowRunFailure(*row.Failure)
			view.Failure = &failure
		}
		if one.visible {
			view.ConversationId = &row.ConversationID
			if row.StartedBy != nil {
				if ref, ok := refs[*row.StartedBy]; ok {
					view.StartedBy = &ref
				}
			}
		}
		shown = append(shown, view)
	}
	return shown, nil
}

// waitingFor returns, for the messages runs wait for, the conversation of each the reader sees: a public channel, or
// one they belong to. A message elsewhere, such as a direct message of the bot, the history does not lead to.
func waitingFor(ctx context.Context, scope *tenant.Scope, rows []storedRun) (map[uuid.UUID]uuid.UUID, error) {
	found := map[uuid.UUID]uuid.UUID{}
	var ids []uuid.UUID
	for _, one := range rows {
		if one.row.WaitingMessageID != nil {
			ids = append(ids, *one.row.WaitingMessageID)
		}
	}
	if len(ids) == 0 {
		return found, nil
	}
	messages, err := scope.Queries.ListWaitingMessages(ctx, dbgen.ListWaitingMessagesParams{SpaceID: scope.Space.ID, MessageIds: ids, MemberID: scope.Member.ID})
	if err != nil {
		return nil, fmt.Errorf("list messages runs wait for: %w", err)
	}
	for _, message := range messages {
		found[message.ID] = message.ConversationID
	}
	return found, nil
}

// showRun returns one run as the API hands it out.
func showRun(ctx context.Context, scope *tenant.Scope, run storedRun) (openapi.WorkflowRun, error) {
	shown, err := runViews(ctx, scope, []storedRun{run})
	if err != nil {
		return openapi.WorkflowRun{}, err
	}
	return shown[0], nil
}

// Start starts a workflow by hand in a channel it is switched on in, for a person who may post there. clientId
// names the run: the same one again returns the run of the first call, and started is false. The start refuses at
// once what it can check; what a step refuses later is in the history. A workflow that begins with a form starts with
// its answers, checked as sending a form checks them, which become variables of the run; the engine then notes the
// form as filled in by whoever started the run.
func (s *Service) Start(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID, body openapi.WorkflowRunStart) (run openapi.WorkflowRun, started bool, err error) {
	fields := &validate.Fields{}
	if body.WorkflowId == uuid.Nil {
		fields.Add("workflowId", apierror.FieldRequired)
	}
	if body.ClientId == uuid.Nil {
		fields.Add("clientId", apierror.FieldRequired)
	}
	if err := fields.Err(); err != nil {
		return run, false, err
	}
	runID, err := uuid.NewV7()
	if err != nil {
		return run, false, err
	}
	var newer unknownWorkflow
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		run, started, newer = openapi.WorkflowRun{}, false, unknownWorkflow{}
		// A bot starts no workflow: without this, a run could start a run. Neither does a guest, who uses
		// nothing the space has built for itself (docs/specification.md 3.3).
		if scope.Member.Bot || !scope.Member.SeesWholeSpace() {
			return apierror.Forbidden()
		}
		// One after the other per space: the caps and the client id hold for both of two at once.
		if err := scope.Queries.LockWorkflowRunQuota(ctx, spaceID.String()); err != nil {
			return fmt.Errorf("line up for starting a run: %w", err)
		}
		// The conversation before the workflow, as every change of a workflow locks them (AGENTS.md): the run refers
		// to it, and whoever locks it for update, such as switching a workflow on there, archiving it or taking
		// somebody out of it, waits for this start and not the other way round. What it says is read after the hold.
		if _, err := scope.Queries.HoldConversation(ctx, dbgen.HoldConversationParams{SpaceID: spaceID, ID: conversationID}); err != nil && !isNoRows(err) {
			return fmt.Errorf("hold conversation: %w", err)
		}
		channel, open, err := chat.Readable(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		if !channel {
			return apierror.NotFound()
		}
		existing, err := scope.Queries.GetWorkflowRunByClientID(ctx, dbgen.GetWorkflowRunByClientIDParams{
			SpaceID: spaceID, WorkflowID: body.WorkflowId, ConversationID: conversationID,
			StartedBy: &scope.Member.ID, ClientID: &body.ClientId,
		})
		if err == nil {
			run, err = showRun(ctx, scope, storedRun{row: existing, visible: true})
			return err
		}
		if !isNoRows(err) {
			return fmt.Errorf("look up run of client: %w", err)
		}
		// The workflow stays as it is until the run is stored: whoever removes or unpublishes it waits, and then
		// finds the run.
		row, err := scope.Queries.ShareWorkflow(ctx, dbgen.ShareWorkflowParams{SpaceID: spaceID, ID: body.WorkflowId})
		if isNoRows(err) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("hold workflow: %w", err)
		}
		workflow, err := load(ctx, scope, row.ID)
		if err != nil {
			return err
		}
		activation, err := scope.Queries.GetWorkflowChannel(ctx, dbgen.GetWorkflowChannelParams{
			SpaceID: spaceID, WorkflowID: row.ID, ConversationID: conversationID,
		})
		if isNoRows(err) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load activation of workflow: %w", err)
		}
		// Only a workflow that starts by hand is started here, also one whose trigger only a later release knows.
		if kind, err := triggerOf(row.Trigger); err != nil {
			return err
		} else if kind != triggerManual {
			return apierror.NotFound()
		}
		if !open {
			return apierror.ConversationArchived()
		}
		// What a run writes, the answers of its form included, begins with whoever starts it.
		if err := chat.CheckPosting(ctx, scope, conversationID); err != nil {
			return err
		}
		if reason := inactiveInChannel(row.State, workflow.botActive, false, s.switchedOff(row.Steps), open, activation.BotInChannel); reason != nil {
			return apierror.WorkflowInactive(inactiveCode(*reason))
		}
		// Last: only this keeps it from running here.
		if err := needsNewer(row); err != nil {
			newer = unknownWorkflow{id: row.ID, err: err}
			return apierror.WorkflowInactive(apierror.CodeWorkflowNewerVersion)
		}
		made, err := readStored(row.Trigger, row.Steps)
		if err != nil {
			return err
		}
		if len(made.steps) == 0 {
			// A published workflow has a step; this would be a row nobody checked.
			return fmt.Errorf("published workflow %s has no step", row.ID)
		}
		values := map[string]value{
			variableMember:       {Type: typeMember, Value: scope.Member.ID.String()},
			variableChannel:      {Type: typeChannel, Value: conversationID.String()},
			variableTime:         {Type: typeTime, Value: s.now().UTC().Format(time.RFC3339Nano)},
			variableWorkflowName: {Type: typeText, Value: row.Name},
		}
		if first := made.steps[0]; first.start {
			if body.Answers == nil {
				return invalidField("answers", apierror.FieldRequired)
			}
			answers, err := chat.CheckAnswers(ctx, scope, formView(first.form), *body.Answers)
			if err != nil {
				return err
			}
			given := make(map[string]string, len(answers))
			for key, answer := range answers {
				given[key] = answer.Value
			}
			maps.Copy(values, answerValues(first.form, given, scope.Member.ID))
		} else if body.Answers != nil {
			// Answers for a form the workflow does not begin with (any more): the client read an older list.
			return invalidField("answers", apierror.FieldNotAllowed)
		}
		counts, err := scope.Queries.CountUnfinishedWorkflowRuns(ctx, dbgen.CountUnfinishedWorkflowRunsParams{SpaceID: spaceID, WorkflowID: row.ID})
		if err != nil {
			return fmt.Errorf("count unfinished runs: %w", err)
		}
		if counts.OfWorkflow >= MaxUnfinishedRunsPerWorkflow || counts.OfSpace >= MaxUnfinishedRunsPerSpace {
			return apierror.RateLimited(capRetry)
		}
		variables, err := json.Marshal(values)
		if err != nil {
			return err
		}
		queued, err := s.jobs.InsertTx(ctx, scope.Tx, RunArgs{SpaceID: spaceID, RunID: runID}, nil)
		if err != nil {
			return fmt.Errorf("queue run: %w", err)
		}
		created, err := scope.Queries.CreateWorkflowRun(ctx, dbgen.CreateWorkflowRunParams{
			SpaceID: spaceID, ID: runID, WorkflowID: row.ID, WorkflowVersion: row.Version, ConversationID: conversationID,
			Trigger: row.Trigger, Steps: row.Steps, StartedBy: &scope.Member.ID, ClientID: &body.ClientId,
			Position: &made.steps[0].id, Variables: variables, JobID: &queued.Job.ID,
		})
		if err != nil {
			return fmt.Errorf("store run: %w", err)
		}
		started = true
		run, err = showRun(ctx, scope, storedRun{row: created, visible: true})
		return err
	})
	s.leave(ctx, metByStart, spaceID, newer)
	return run, started, err
}

// inactiveCode is the code a start answers with for a workflow that does not run in the channel. An archived
// channel has a code of its own, which the start answers before it asks this, and so has one a later release wrote,
// which it asks behind it.
func inactiveCode(reason openapi.WorkflowInactiveReason) apierror.Code {
	switch reason {
	case openapi.WorkflowInactiveReasonDraft:
		return apierror.CodeWorkflowDraft
	case openapi.WorkflowInactiveReasonFailing:
		return apierror.CodeWorkflowFailing
	case openapi.WorkflowInactiveReasonBotGone:
		return apierror.CodeWorkflowBotGone
	case openapi.WorkflowInactiveReasonIntegrationsOff:
		return apierror.CodeIntegrationsOff
	default:
		return apierror.CodeWorkflowNoAccess
	}
}

// runCursor is the position in the history of a workflow: the last entry of a page.
type runCursor struct {
	At *time.Time `json:"t"`
	ID uuid.UUID  `json:"i"`
}

// ListRuns returns a page of the runs of a workflow, newest first; with state only those in that state. Each page
// says how many runs the caps kept a trigger from starting in the last 24 hours.
func (s *Service) ListRuns(ctx context.Context, who tenant.Principal, spaceID, workflowID uuid.UUID, state, after *string, limit *int) (openapi.WorkflowRunList, error) {
	var list openapi.WorkflowRunList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	if state != nil && !runStateCode.MatchString(*state) {
		return list, invalidField("state", apierror.FieldInvalid)
	}
	var position runCursor
	if err := page.Decode(after, &position); err != nil {
		return list, err
	}
	if after != nil && *after != "" && (position.At == nil || !validate.Storable(position.At)) {
		return list, page.InvalidCursor()
	}
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.WorkflowRunList{Items: []openapi.WorkflowRun{}}
		if err := spaces.MayManageBots(scope); err != nil {
			return err
		}
		if _, err := load(ctx, scope, workflowID); err != nil {
			return err
		}
		rows, err := scope.Queries.ListRunsOfWorkflow(ctx, dbgen.ListRunsOfWorkflowParams{
			SpaceID: spaceID, WorkflowID: workflowID, MemberID: scope.Member.ID, State: state,
			BeforeAt: position.At, BeforeID: position.ID, MaxRows: int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list runs of workflow: %w", err)
		}
		rows, more := page.Next(rows, size)
		found := make([]storedRun, 0, len(rows))
		for _, row := range rows {
			found = append(found, storedRun{row: row.WorkflowRun, visible: row.Visible})
		}
		if list.Items, err = runViews(ctx, scope, found); err != nil {
			return err
		}
		capped, err := scope.Queries.CountRecentCappedStarts(ctx, dbgen.CountRecentCappedStartsParams{SpaceID: spaceID, WorkflowID: workflowID})
		if err != nil {
			return fmt.Errorf("count runs kept from starting: %w", err)
		}
		cappedCount := int(capped)
		list.CappedCount = &cappedCount
		if more {
			last := rows[len(rows)-1].WorkflowRun
			if list.NextCursor, err = page.Encode(runCursor{At: &last.StartedAt, ID: last.ID}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}

// showRunDetail returns a run of a workflow with what each executed step came to; a run of another workflow is
// not_found.
func showRunDetail(ctx context.Context, scope *tenant.Scope, workflowID, runID uuid.UUID) (openapi.WorkflowRunDetail, error) {
	var detail openapi.WorkflowRunDetail
	row, err := scope.Queries.GetRunOfWorkflow(ctx, dbgen.GetRunOfWorkflowParams{
		SpaceID: scope.Space.ID, WorkflowID: workflowID, ID: runID, MemberID: scope.Member.ID,
	})
	if isNoRows(err) {
		return detail, apierror.NotFound()
	}
	if err != nil {
		return detail, fmt.Errorf("load run: %w", err)
	}
	view, err := showRun(ctx, scope, storedRun{row: row.WorkflowRun, visible: row.Visible})
	if err != nil {
		return detail, err
	}
	steps, err := scope.Queries.ListWorkflowRunSteps(ctx, dbgen.ListWorkflowRunStepsParams{SpaceID: scope.Space.ID, RunID: runID})
	if err != nil {
		return detail, fmt.Errorf("list steps of run: %w", err)
	}
	detail = openapi.WorkflowRunDetail{
		Id: view.Id, WorkflowId: view.WorkflowId, ConversationId: view.ConversationId, StartedBy: view.StartedBy,
		State: view.State, Failure: view.Failure, FailedStepId: view.FailedStepId, StartedAt: view.StartedAt,
		EndedAt: view.EndedAt, WaitingFor: view.WaitingFor, WaitingUntil: view.WaitingUntil,
		StoppedStepId: view.StoppedStepId, Steps: make([]openapi.WorkflowRunStep, 0, len(steps)),
	}
	// Who filled in a form, never what: only for a run whose channel the reader sees, as who started it.
	var fillers []uuid.UUID
	for _, one := range steps {
		if one.MemberID != nil && row.Visible {
			fillers = append(fillers, *one.MemberID)
		}
	}
	refs, err := chat.MemberRefs(ctx, scope, fillers)
	if err != nil {
		return detail, err
	}
	for _, one := range steps {
		// The run and its steps are read one after the other: a step that came to its end in between belongs to a
		// later read than a run that still waits at it.
		if waiting := row.WorkflowRun; waiting.State == runWaiting && waiting.Position != nil && *waiting.Position == one.StepID {
			continue
		}
		executed := openapi.WorkflowRunStep{StepId: one.StepID, Type: one.Type, Outcome: one.Outcome, At: one.At}
		if one.MemberID != nil && row.Visible {
			if ref, ok := refs[*one.MemberID]; ok {
				executed.Member = &ref
			}
		}
		if one.Status != nil {
			status := int(*one.Status)
			executed.Status = &status
		}
		if one.DurationMs != nil {
			took := int(*one.DurationMs)
			executed.DurationMs = &took
		}
		if one.Failure != nil {
			failure := openapi.WorkflowRunFailure(*one.Failure)
			executed.Failure = &failure
		}
		if one.Branch != nil {
			executed.Branch = wayOf(int(*one.Branch), one.BranchName)
		}
		detail.Steps = append(detail.Steps, executed)
	}
	return detail, nil
}

// wayOf names the way a step branch of a run took: the branch by its position and the name it had then, or
// otherwise.
func wayOf(taken int, name *string) *openapi.WorkflowRunBranch {
	if taken == otherwise {
		return &openapi.WorkflowRunBranch{Kind: openapi.RunBranchOtherwise}
	}
	return &openapi.WorkflowRunBranch{Kind: openapi.RunBranchTaken, Index: &taken, Name: name}
}

// GetRun returns a run of a workflow with its executed steps.
func (s *Service) GetRun(ctx context.Context, who tenant.Principal, spaceID, workflowID, runID uuid.UUID) (openapi.WorkflowRunDetail, error) {
	var detail openapi.WorkflowRunDetail
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := spaces.MayManageBots(scope); err != nil {
			return err
		}
		if _, err := load(ctx, scope, workflowID); err != nil {
			return err
		}
		var err error
		detail, err = showRunDetail(ctx, scope, workflowID, runID)
		return err
	})
	return detail, err
}

// CancelRun ends a run that has not ended: it executes no further step, what a step has done stays, and a step under
// way still acts. A run that has ended comes back unchanged.
func (s *Service) CancelRun(ctx context.Context, who tenant.Principal, spaceID, workflowID, runID uuid.UUID) (openapi.WorkflowRunDetail, error) {
	var detail openapi.WorkflowRunDetail
	var err error
	for attempt := 1; ; attempt++ {
		detail, err = s.cancelRun(ctx, who, spaceID, workflowID, runID, attempt == cancelAttempts)
		if !errors.Is(err, errBeganToWait) {
			return detail, err
		}
	}
}

// cancelAttempts is how often a cancel starts over when its run began to wait in the moment between reading it and
// locking it; the last attempt closes those buttons by a job.
const cancelAttempts = 3

// errBeganToWait starts a cancel over: its run began to wait for buttons after it was read without a lock, and the
// message of those buttons is locked before the run.
var errBeganToWait = errors.New("workflows: the run began to wait while it was being cancelled")

// cancelRun is one attempt of CancelRun; last lets it close buttons by a job instead of starting over.
func (s *Service) cancelRun(ctx context.Context, who tenant.Principal, spaceID, workflowID, runID uuid.UUID, last bool) (openapi.WorkflowRunDetail, error) {
	var detail openapi.WorkflowRunDetail
	trigger := ""
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		trigger = ""
		if err := spaces.MayManageBots(scope); err != nil {
			return err
		}
		if _, err := load(ctx, scope, workflowID); err != nil {
			return err
		}
		// The buttons a waiting run waits for close with it, in this transaction: their message is locked before the
		// run (AGENTS.md), so it is read here without a lock first.
		var closed *uuid.UUID
		unlocked, err := scope.Queries.ReadWorkflowRun(ctx, dbgen.ReadWorkflowRunParams{SpaceID: spaceID, ID: runID})
		if err != nil && !isNoRows(err) {
			return fmt.Errorf("read run: %w", err)
		}
		if err == nil && unlocked.WorkflowID == workflowID && unlocked.EndedAt == nil && unlocked.WaitingMessageID != nil {
			if err := s.channels.CloseActions(ctx, scope, *unlocked.WaitingMessageID); err != nil {
				return err
			}
			closed = unlocked.WaitingMessageID
		}
		run, err := scope.Queries.LockWorkflowRun(ctx, dbgen.LockWorkflowRunParams{SpaceID: spaceID, ID: runID})
		if isNoRows(err) || (err == nil && run.WorkflowID != workflowID) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("lock run: %w", err)
		}
		if run.EndedAt == nil {
			if err := scope.Queries.EndWorkflowRun(ctx, dbgen.EndWorkflowRunParams{SpaceID: spaceID, ID: runID, State: runCancelled}); err != nil {
				return fmt.Errorf("cancel run: %w", err)
			}
			if err := s.dropJob(ctx, scope, run.JobID); err != nil {
				return err
			}
			// It began to wait after the question above: the cancel starts over and closes those buttons in its
			// transaction, or, after a few times, by a job.
			if run.WaitingMessageID != nil && (closed == nil || *closed != *run.WaitingMessageID) {
				if !last {
					return errBeganToWait
				}
				if err := s.closeButtons(ctx, scope, run.WaitingMessageID); err != nil {
					return err
				}
			}
			if trigger, err = triggerOf(run.Trigger); err != nil {
				return err
			}
		}
		detail, err = showRunDetail(ctx, scope, workflowID, runID)
		return err
	})
	if err == nil && trigger != "" {
		s.ended.WithLabelValues(trigger, runCancelled).Inc()
	}
	return detail, err
}
