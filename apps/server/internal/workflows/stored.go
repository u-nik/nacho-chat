package workflows

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
)

// Reading a stored workflow is not checking it (docs/specification.md 3.25). What a request brings, readDefinition
// checks with every limit of this release; what is stored passed the limits of the release that saved it, and a later
// one may have lowered them since. So this reads a stored definition for what running needs and nothing else: kinds of
// trigger and step it knows, their structure, and references that resolve. How long a text is, how many there are of
// something and how it is spelled, it does not ask, and no limit may be added here. Whoever saves or publishes the
// workflow is told what has to change; what protects the running system, the engine checks when it runs (overRunLimits).
// Every kind has an example under testdata/stored that a test reads.

// errUnknownDefinition means a stored trigger or step this version cannot run: a later release wrote it. Whoever meets
// it stops instead of skipping the step, starts nothing and changes nothing, and the job of a run tries again, until a
// pod of that release takes it. The error around it names what is unknown, never what the workflow says.
var errUnknownDefinition = errors.New("workflows: the workflow holds what this version does not know")

func unknown(format string, args ...any) error {
	return fmt.Errorf("%w: %s", errUnknownDefinition, fmt.Sprintf(format, args...))
}

// readStored reads what stored wrote, as far as running needs it. Whatever keeps it from running here was written by a
// later release (errUnknownDefinition).
func readStored(trigger, steps []byte) (definition, error) {
	made, err := readShape(trigger, steps)
	if err != nil {
		return definition{}, err
	}
	if err := resolved(made.steps, made.trigger.available()); err != nil {
		return definition{}, err
	}
	return made, nil
}

// readShape is readStored without the references: a draft may name a variable that is not there (yet).
func readShape(trigger, steps []byte) (definition, error) {
	started, err := readStoredTrigger(trigger)
	if err != nil {
		return definition{}, err
	}
	list, err := storedSteps(steps)
	if err != nil {
		return definition{}, err
	}
	reader := &storedReader{byHand: started.kind == triggerManual, seen: map[uuid.UUID]bool{}, keys: map[string]bool{}}
	made, err := reader.list(list, 0)
	if err != nil {
		return definition{}, err
	}
	return definition{trigger: started, steps: made}, nil
}

// needsNewer says what of a workflow only a later release knows, nil if this one knows all of it. Of a draft only the
// kinds and their structure count: it may name a variable that is not there, which publishing refuses.
func needsNewer(row dbgen.Workflow) error {
	read := readStored
	if row.State == stateDraft {
		read = readShape
	}
	_, err := read(row.Trigger, row.Steps)
	return err
}

// readStoredTrigger reads a stored trigger.
func readStoredTrigger(raw []byte) (trigger, error) {
	var given openapi.WorkflowTrigger
	if err := json.Unmarshal(raw, &given); err != nil {
		return trigger{}, fmt.Errorf("read trigger of workflow: %w", err)
	}
	kind, err := given.Discriminator()
	if err != nil || triggerVariables[kind] == nil {
		return trigger{}, unknown("a trigger of the kind %q", kind)
	}
	found, knows := trigger{kind: kind}, true
	switch kind {
	case triggerMessagePosted:
		var posted openapi.WorkflowTriggerMessagePosted
		posted, err = given.AsWorkflowTriggerMessagePosted()
		found.keywords, found.includeReplies = posted.Keywords, posted.IncludeReplies
	case triggerReactionAdded:
		var added openapi.WorkflowTriggerReactionAdded
		added, err = given.AsWorkflowTriggerReactionAdded()
		found.emoji = added.Emoji
	case triggerWebhook:
		var hook openapi.WorkflowTriggerWebhook
		hook, err = given.AsWorkflowTriggerWebhook()
		found.variables = hook.Variables
		for _, one := range hook.Variables {
			knows = knows && one.Type.Valid()
		}
	case triggerSchedule:
		var planned openapi.WorkflowTriggerSchedule
		planned, err = given.AsWorkflowTriggerSchedule()
		found.schedule, knows = storedSchedule(planned)
	}
	if err != nil || !knows {
		return trigger{}, unknown("the content of a trigger of the kind %q", kind)
	}
	return found, nil
}

// storedReader reads the steps of a stored workflow, list by list.
type storedReader struct {
	// byHand says whether a person starts the workflow: then a form as its first step opens when they start it.
	byHand bool
	// seen are the IDs of the steps read so far and keys their keys. A run finds its step by the ID and the variables of
	// a step by its key: one that is there twice leads to neither.
	seen map[uuid.UUID]bool
	keys map[string]bool
}

// list reads a list of steps and the lists below it. level is how many steps branch hold it.
func (r *storedReader) list(raws []openapi.WorkflowStep, level int) ([]step, error) {
	made := make([]step, 0, len(raws))
	for i, raw := range raws {
		kind, err := raw.Discriminator()
		if err != nil {
			return nil, unknown("a step without a type")
		}
		one, err := r.step(kind, raw, level)
		if err != nil {
			return nil, err
		}
		if one.id == uuid.Nil || r.seen[one.id] {
			return nil, unknown("the ID of a step of the type %q", kind)
		}
		r.seen[one.id] = true
		if key := one.key(); key != "" {
			if r.keys[key] {
				return nil, unknown("the key of a step of the type %q", kind)
			}
			r.keys[key] = true
		}
		one.start = one.kind == stepForm && level == 0 && i == 0 && r.byHand
		made = append(made, one)
	}
	return made, nil
}

// step reads one step by its type.
func (r *storedReader) step(kind string, raw openapi.WorkflowStep, level int) (step, error) {
	made, knows := step{kind: kind}, true
	var err error
	switch kind {
	case stepSendMessage:
		made.send, err = raw.AsWorkflowStepSendMessage()
		made.id, knows = made.send.Id, knowsDestination(made.send.To)
	case stepSendButtons:
		made.ask, err = raw.AsWorkflowStepSendButtons()
		made.id, knows = made.ask.Id, knowsDestination(made.ask.To) && knowsChoosers(made.ask.Choosers)
		if made.ask.Buttons != nil {
			for _, button := range *made.ask.Buttons {
				knows = knows && (button.Style == nil || button.Style.Valid())
			}
		}
	case stepForm:
		made.form, err = raw.AsWorkflowStepForm()
		made.id, knows = made.form.Id, knowsDestination(made.form.To) && knowsChoosers(made.form.Choosers)
		if made.form.Fields != nil {
			for _, field := range *made.form.Fields {
				knows = knows && field.Type.Valid()
			}
		}
	case stepDelay:
		made.wait, err = raw.AsWorkflowStepDelay()
		made.id, knows = made.wait.Id, made.wait.Unit == nil || made.wait.Unit.Valid()
	case stepCondition:
		made.check, err = raw.AsWorkflowStepCondition()
		made.id, knows = made.check.Id, knowsComparisons(comparisonsOf(made))
	case stepAddReaction:
		made.react, err = raw.AsWorkflowStepAddReaction()
		made.id = made.react.Id
	case stepAddToChannel:
		made.add, err = raw.AsWorkflowStepAddToChannel()
		made.id = made.add.Id
		knows = (made.add.Member == nil || made.add.Member.Kind.Valid()) && (made.add.Channel == nil || made.add.Channel.Kind.Valid())
	case stepWebRequest:
		var given openapi.WorkflowStepWebRequest
		given, err = raw.AsWorkflowStepWebRequest()
		made.id, made.request = given.Id, storedRequest(given)
	case stepBranch:
		var split openapi.WorkflowStepBranch
		if split, err = raw.AsWorkflowStepBranch(); err != nil {
			break
		}
		made.id, made.split = split.Id, openapi.WorkflowStepBranch{Id: split.Id, Type: openapi.StepBranch}
		for _, branch := range split.Branches {
			knows = knows && knowsComparisons(branch.Conditions)
			made.split.Branches = append(made.split.Branches, openapi.WorkflowBranch{Name: branch.Name, Conditions: branch.Conditions})
			steps, err := r.list(branch.Steps, level+1)
			if err != nil {
				return step{}, err
			}
			made.branches = append(made.branches, steps)
		}
		steps, err := r.list(split.Otherwise, level+1)
		if err != nil {
			return step{}, err
		}
		made.branches = append(made.branches, steps)
	default:
		return step{}, unknown("a step of the type %q", kind)
	}
	if err != nil || !knows {
		return step{}, unknown("the content of a step of the type %q", kind)
	}
	return made, nil
}

func knowsDestination(to *openapi.WorkflowDestination) bool {
	return to == nil || to.Kind.Valid()
}

func knowsChoosers(choosers *openapi.WorkflowChoosers) bool {
	return choosers == nil || choosers.Kind.Valid()
}

func knowsComparisons(comparisons []openapi.WorkflowComparison) bool {
	for _, one := range comparisons {
		if _, ok := operatorTakes[one.Operator]; !ok {
			return false
		}
	}
	return true
}

// storedRequest is a stored web request step as the engine reads it.
func storedRequest(given openapi.WorkflowStepWebRequest) webRequest {
	found := webRequest{}
	if given.Key != nil {
		found.key = *given.Key
	}
	if given.Url != nil {
		found.url = *given.Url
	}
	if given.Data != nil {
		found.data = *given.Data
	}
	if given.Outputs != nil {
		found.outputs = *given.Outputs
	}
	return found
}

// resolved checks that every variable the steps of a list and of the lists below it name is there when the step runs:
// one of the trigger or of a step that certainly ran before it, as publishing checks it. A name that is missing
// altogether is no reference; the step fails its run where it needs one.
func resolved(steps []step, available map[string]varType) error {
	available = maps.Clone(available)
	for _, one := range steps {
		for _, name := range variablesNamed(one) {
			if available[name] == "" {
				return unknown("a variable a step of the type %q names", one.kind)
			}
		}
		for _, inner := range one.branches {
			if err := resolved(inner, available); err != nil {
				return err
			}
		}
		maps.Copy(available, one.provides())
	}
	return nil
}

// variablesNamed returns the variables a step names itself: in its text and in the data of its call, as where it
// sends, who chooses or whom it adds, and in its comparisons.
func variablesNamed(one step) []string {
	var names []string
	add := func(name *string) {
		if name != nil && *name != "" {
			names = append(names, *name)
		}
	}
	if text := one.text(); text != nil {
		names = append(names, placeholders(*text)...)
	}
	for _, field := range one.request.data {
		names = append(names, placeholders(field.Text)...)
	}
	if to := one.destination(); to != nil && to.Kind == openapi.WorkflowDestinationKindVariable {
		add(to.Variable)
	}
	if choosers := one.choosers(); choosers != nil {
		switch {
		case choosers.Kind == openapi.ChoosersStarter:
			names = append(names, variableMember)
		case choosers.Kind == openapi.ChoosersMembers && choosers.Variables != nil:
			for _, name := range *choosers.Variables {
				add(&name)
			}
		}
	}
	if who := one.add.Member; who != nil && who.Kind == openapi.StepMemberVariable {
		add(who.Variable)
	}
	for _, comparison := range comparedIn(one) {
		add(&comparison.Variable)
	}
	return names
}

// What one run may take, checked when it runs. These protect the running system from a workflow no release would save;
// they are no limits of the editor and lie well above those (MaxStepsPerWorkflow, MaxWebRequestStepsPerWorkflow,
// MaxBranchLevels), so that lowering one of those stops no workflow that is published. Lowering one of these does.
const (
	maxRunSteps    = 100
	maxRunRequests = 10
	maxRunLevels   = 4
)

// overRunLimits reports whether a run of these steps could go beyond what one may take, whichever way it goes.
func overRunLimits(steps []step) bool {
	taken, requests, levels := reach(steps)
	return taken > maxRunSteps || requests > maxRunRequests || levels > maxRunLevels
}

// reach returns the most steps a run through a list takes and the most web request steps among them, each on the way
// that has most of them, and how deep steps branch nest in the list.
func reach(steps []step) (taken, requests, levels int) {
	for _, one := range steps {
		taken++
		if one.kind == stepWebRequest {
			requests++
		}
		mostTaken, mostRequests := 0, 0
		for _, inner := range one.branches {
			t, r, l := reach(inner)
			mostTaken, mostRequests, levels = max(mostTaken, t), max(mostRequests, r), max(levels, l+1)
		}
		taken, requests = taken+mostTaken, requests+mostRequests
	}
	return taken, requests, levels
}

// What met a definition this version does not know, as the metric names it: a start by hand, the call of a webhook, what
// happened in a channel, a schedule that came due, and a run under way.
const (
	metByStart    = "start"
	metByWebhook  = "webhook"
	metByEvent    = "event"
	metBySchedule = "schedule"
	metByRun      = "run"
)

func newUnknownCounter() *prometheus.CounterVec {
	counter := prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "nacho_workflow_unknown_definitions_total",
		Help: "Workflows and runs this pod did not start or go on with because a later release wrote them, by what met them: a start by hand, a webhook, an event in a channel, a schedule or a run under way.",
	}, []string{"by"})
	for _, by := range []string{metByStart, metByWebhook, metByEvent, metBySchedule, metByRun} {
		counter.WithLabelValues(by)
	}
	return counter
}

// unknownWorkflow is a workflow that a later release wrote, or that a run it wrote belongs to, and what of it this
// version does not know (errUnknownDefinition). The zero value is none.
type unknownWorkflow struct {
	id  uuid.UUID
	err error
}

func (u unknownWorkflow) Error() string { return u.err.Error() }
func (u unknownWorkflow) Unwrap() error { return u.err }

// readRun reads the copy of the trigger and the steps a run carries. What this version does not know of it comes back
// as an unknownWorkflow, so that whoever leaves the run can name its workflow.
func readRun(run dbgen.WorkflowRun) (definition, error) {
	made, err := readStored(run.Trigger, run.Steps)
	if errors.Is(err, errUnknownDefinition) {
		return definition{}, unknownWorkflow{id: run.WorkflowID, err: err}
	}
	return made, err
}

// leave notes that workflows started nothing here, or a run did not go on, because a later release wrote them. It
// counts every time and logs a workflow once per unknownDefinitionRetry: a line for every message or every run would
// fill the log of a busy channel. It is called after the transaction that met them, which may run more than once.
func (s *Service) leave(ctx context.Context, by string, spaceID uuid.UUID, met ...unknownWorkflow) {
	for _, one := range met {
		if one.err == nil {
			continue
		}
		s.unknown.WithLabelValues(by).Inc()
		if s.left.due(one.id, s.now(), unknownDefinitionRetry) {
			slog.WarnContext(ctx, "workflow holds what this version does not know; it waits for a newer version",
				"spaceId", spaceID, "workflowId", one.id, "by", by, "error", one.err)
		}
	}
}

// seldom remembers when a workflow was logged last.
type seldom struct {
	mu   sync.Mutex
	last map[uuid.UUID]time.Time
}

// due reports whether this workflow was not logged within a time, and remembers that it is now.
func (l *seldom) due(id uuid.UUID, now time.Time, within time.Duration) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	// What is older says nothing any more: the map holds only the workflows met lately.
	maps.DeleteFunc(l.last, func(_ uuid.UUID, at time.Time) bool { return now.Sub(at) >= within })
	if _, ok := l.last[id]; ok {
		return false
	}
	if l.last == nil {
		l.last = map[uuid.UUID]time.Time{}
	}
	l.last[id] = now
	return true
}
