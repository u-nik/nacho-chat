package workflows

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/google/uuid"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/outbound"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// The call of a web request step (docs/specification.md 3.25): the job workflow_request, in a queue of its own, so
// that a system that is slow holds up other calls at most, never a run without a call. It reads what the call
// needs in one transaction, calls the address outside of every transaction through the guard (internal/outbound),
// and notes the answer and moves the run on in a transaction of its own (note). The call is signed like that of a
// custom command, and its request ID is the same for every attempt of one step of one run, as are run.id and step.id
// in the signed body, by which the receiver drops a repetition.

const (
	// QueueRequests is the queue of the calls of web request steps.
	QueueRequests = "workflow_requests"
	// RequestTimeout is how long a call waits for its answer.
	RequestTimeout = 5 * time.Second
	// MaxRequestAnswerBytes is how much of an answer is read: a longer one counts, but its outputs stay empty.
	MaxRequestAnswerBytes = 64 << 10
	// MaxRequestsPerMinute is how many calls a Space makes in a minute; what goes beyond waits for its next minute.
	MaxRequestsPerMinute = 60

	// requestAttempts is how often a call is made at most: once, and three times again after requestRetries.
	requestAttempts = 4
	// requestJobTimeout bounds an attempt of the job: two short transactions and a call of RequestTimeout.
	requestJobTimeout = 30 * time.Second
	// secretPurpose binds the sealed secret of a workflow to what it is: it opens as nothing else.
	secretPurpose = "workflow-secret"
	// headerRequestID names the call; the signature has its own headers (outbound.SignedHeader).
	headerRequestID = "X-Nacho-Request-Id"
)

// requestRetries are the pauses before the attempts after the first: three of them within about a minute.
var requestRetries = []time.Duration{10 * time.Second, 20 * time.Second, 30 * time.Second}

// Caller makes the calls of web request steps and checks their addresses before they are saved: outbound.Client.
type Caller interface {
	URLGuard
	Post(ctx context.Context, request outbound.PostRequest) (outbound.Answer, error)
}

// Sealer seals and opens the secrets of workflows with the keys of the application: secret.Box.
type Sealer interface {
	Seal(purpose string, plaintext []byte) []byte
	Open(purpose string, sealed []byte) ([]byte, error)
}

// requestSettings are what the installation decides about web request steps.
type requestSettings struct {
	caller Caller
	box    Sealer
	// enabled is false where the installation switched outbound integrations off: no call goes out, and no workflow
	// with such a step runs.
	enabled bool
}

// WebRequests sets how the calls of web request steps are made, which keys seal their secrets, and whether the
// installation makes them at all. The guard checks addresses also where it does not.
func (s *Service) WebRequests(caller Caller, box Sealer, enabled bool) {
	s.requests = requestSettings{caller: caller, box: box, enabled: enabled && caller != nil}
}

// guard is what checks the addresses of web request steps when they are saved, nil without one.
func (s *Service) guard() URLGuard {
	if s.requests.caller == nil {
		return nil
	}
	return s.requests.caller
}

// newSecret returns a new secret of a workflow, as it is shown once and as the database keeps it.
func (s *Service) newSecret() (string, []byte, error) {
	if s.requests.box == nil {
		return "", nil, errors.New("workflows: no keys to seal the secret of a workflow with")
	}
	signing := secret.RandomString(32)
	return signing, s.requests.box.Seal(secretPurpose, []byte(signing)), nil
}

// RequestArgs makes the call of a web request step of a run. The run names the job while it is due; any other does
// nothing.
type RequestArgs struct {
	SpaceID uuid.UUID `json:"spaceId"`
	RunID   uuid.UUID `json:"runId"`
	StepID  uuid.UUID `json:"stepId"`
}

func (RequestArgs) Kind() string { return "workflow_request" }

func (RequestArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: QueueRequests, MaxAttempts: requestAttempts}
}

// RequestWorker makes the calls of web request steps.
type RequestWorker struct {
	river.WorkerDefaults[RequestArgs]
	service *Service
}

func NewRequestWorker(service *Service) *RequestWorker {
	return &RequestWorker{service: service}
}

func (w *RequestWorker) Timeout(*river.Job[RequestArgs]) time.Duration {
	return requestJobTimeout
}

// NextRetry waits the pause of requestRetries that belongs to the attempt that failed.
func (w *RequestWorker) NextRetry(job *river.Job[RequestArgs]) time.Time {
	pause := requestRetries[min(max(job.Attempt, 1), len(requestRetries))-1]
	return w.service.now().Add(pause)
}

func (w *RequestWorker) Work(ctx context.Context, job *river.Job[RequestArgs]) error {
	err := w.service.request(ctx, job.Args, job.ID, job.Attempt >= job.MaxAttempts)
	var spent *errBudgetSpent
	switch {
	case errors.As(err, &spent):
		// A snooze counts no attempt: the call waits for the next minute of the space.
		return river.JobSnooze(spent.wait)
	case errors.Is(err, errUnknownDefinition):
		slog.WarnContext(ctx, "call of a workflow holds what this version does not know; waiting for a newer worker",
			"spaceId", job.Args.SpaceID, "runId", job.Args.RunID)
		return river.JobSnooze(unknownDefinitionRetry)
	}
	if err == nil || !queue.LastAttempt(ctx, job.JobRow) {
		return err
	}
	// The last attempt failed for another reason than the call: the run fails with error, as in RunWorker.
	slog.ErrorContext(ctx, "call of a workflow could not be made", "spaceId", job.Args.SpaceID, "runId", job.Args.RunID, "error", err)
	failCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), runFailTimeout)
	defer cancel()
	run := RunArgs{SpaceID: job.Args.SpaceID, RunID: job.Args.RunID}
	if _, err := w.service.note(failCtx, run, job.ID, nil, acted{failure: openapi.WorkflowRunFailureError}, true); err != nil {
		slog.ErrorContext(ctx, "run of workflow could not be marked as failed", "spaceId", job.Args.SpaceID, "runId", job.Args.RunID, "error", err)
		return river.JobSnooze(runFailRetry)
	}
	return nil
}

// errBudgetSpent carries how long to wait until the space may call again.
type errBudgetSpent struct {
	wait time.Duration
}

func (e *errBudgetSpent) Error() string {
	return "the space has made as many calls as a minute allows"
}

// errRetry is a call another attempt may get past: a timeout, a broken connection, 429 or a status from 500 on.
type errRetry struct {
	host   string
	status int
}

func (e *errRetry) Error() string {
	return "call of " + e.host + " failed with status " + strconv.Itoa(e.status) + "; trying again"
}

// preparedRequest is a call ready to go, or the failure that keeps it from going.
type preparedRequest struct {
	step    step
	address *url.URL
	// call is the body of the call until compose fills its data; next is what that needs of the run, the message of
	// its trigger among it.
	call   openapi.WorkflowRequestCall
	next   due
	body   []byte
	secret []byte
	// sealed is the secret as the workflow held it when the call was prepared, to tell whether a new one came since.
	sealed  []byte
	failure openapi.WorkflowRunFailure
}

// request makes the call of the web request step that is due for this job and notes what it came to. last says
// whether this is the last attempt: a failure that another attempt may get past fails the step then, and errRetry
// before. Any other error is one that another attempt may get past as well, such as the database.
func (s *Service) request(ctx context.Context, args RequestArgs, jobID int64, last bool) error {
	prepared, err := s.prepareRequest(ctx, args, jobID)
	if err != nil || prepared == nil {
		return err
	}
	run := RunArgs{SpaceID: args.SpaceID, RunID: args.RunID}
	came := acted{failure: prepared.failure}
	if came.failure == "" {
		if came.failure, err = s.compose(ctx, args.SpaceID, prepared); err != nil {
			return err
		}
	}
	if came.failure == "" {
		var retry bool
		came, retry = s.call(ctx, args, prepared)
		if came.failure != "" && queue.Stopped(ctx) {
			// The pod stops and cut the call off, which says nothing about the system: another pod makes it again.
			return ctx.Err()
		}
		// A refusal of a call signed with a secret that "New secret" replaced while it was out says nothing about the
		// new one, which the system may know already: the next attempt signs with that.
		if !retry && came.failure != "" && came.status != nil {
			if retry, err = s.secretReplaced(ctx, args, prepared); err != nil {
				return err
			}
		}
		if retry && !last {
			status := 0
			if came.status != nil {
				status = int(*came.status)
			}
			return &errRetry{host: hostOf(prepared.address), status: status}
		}
	}
	if came.failure != "" {
		slog.InfoContext(ctx, "web request step failed its run", "spaceId", args.SpaceID, "runId", args.RunID,
			"failure", came.failure, "host", hostOf(prepared.address), "status", statusOf(came))
	}
	// The answer is noted also while the pod stops: without it, the next attempt would make the call again.
	noteCtx, cancel := queue.Lasting(ctx)
	defer cancel()
	_, err = s.note(noteCtx, run, jobID, &prepared.step, came, true)
	return err
}

// prepareRequest reads what the call of the step needs: the run, its values, the secret of the workflow and a call of
// the space's minute. It returns nil if there is nothing to do: the run is gone or has ended, or another job is due
// for it. A run whose workflow was removed or whose space is deleted ends as cancelled here, like in read.
func (s *Service) prepareRequest(ctx context.Context, args RequestArgs, jobID int64) (*preparedRequest, error) {
	var prepared *preparedRequest
	gone := false
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		prepared, gone = nil, false
		run, err := scope.Queries.ReadWorkflowRun(ctx, dbgen.ReadWorkflowRunParams{SpaceID: args.SpaceID, ID: args.RunID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("read run: %w", err)
		}
		if !dueFor(run, jobID) || *run.Position != args.StepID {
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
		current, ok := find(made.steps, args.StepID)
		if !ok || current.kind != stepWebRequest {
			return fmt.Errorf("run %s calls a step that is no web request", run.ID)
		}
		prepared = &preparedRequest{step: current}
		prepared.failure, err = s.fill(ctx, scope, prepared, run, workflow)
		return err
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil, nil
	}
	if err != nil || !gone {
		return prepared, err
	}
	return nil, s.cancel(ctx, RunArgs{SpaceID: args.SpaceID, RunID: args.RunID}, jobID)
}

// secretReplaced reports whether the workflow of a prepared call has another secret now than the one the call was
// signed with.
func (s *Service) secretReplaced(ctx context.Context, args RequestArgs, prepared *preparedRequest) (bool, error) {
	replaced := false
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		workflow, err := scope.Queries.ReadWorkflow(ctx, dbgen.ReadWorkflowParams{SpaceID: args.SpaceID, ID: prepared.call.Workflow.Id})
		if err != nil {
			return fmt.Errorf("read secret of workflow: %w", err)
		}
		replaced = !bytes.Equal(workflow.Secret, prepared.sealed)
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return false, nil
	}
	return replaced, err
}

// fill reads what the call of a prepared request needs and counts it against the minute of the space. It returns why
// the step fails without a call, nothing if the call goes out.
func (s *Service) fill(ctx context.Context, scope *tenant.Scope, prepared *preparedRequest, run dbgen.WorkflowRun, workflow dbgen.Workflow) (openapi.WorkflowRunFailure, error) {
	prepared.address = callable(prepared.step.request.url)
	if prepared.address == nil {
		return openapi.WorkflowRunFailureInvalid, nil
	}
	// Nothing goes out where the installation switched outbound integrations off.
	if !s.requests.enabled {
		return openapi.WorkflowRunFailureRequestFailed, nil
	}
	// The call goes out in the name of the bot, as a message does: a bot that is no active member of the space any
	// more calls nobody.
	current, err := scope.Queries.GetWorkflow(ctx, dbgen.GetWorkflowParams{SpaceID: workflow.SpaceID, ID: workflow.ID})
	if err != nil {
		return "", fmt.Errorf("read bot of workflow: %w", err)
	}
	if !current.BotActive {
		return openapi.WorkflowRunFailureBotGone, nil
	}
	signing := s.signingKey(ctx, workflow)
	if signing == nil {
		return openapi.WorkflowRunFailureRequestFailed, nil
	}
	values := map[string]value{}
	if err := json.Unmarshal(run.Variables, &values); err != nil {
		return "", fmt.Errorf("read variables of run: %w", err)
	}
	call := &prepared.call
	call.Workflow.Id, call.Workflow.Name = workflow.ID, workflow.Name
	call.Run.Id, call.Run.StartedAt = run.ID, run.StartedAt.UTC()
	call.Step.Id = prepared.step.id
	call.Space.Id = workflow.SpaceID
	call.Conversation.Id = run.ConversationID
	prepared.next = due{
		runID: run.ID, conversationID: run.ConversationID, step: prepared.step, values: values, botID: workflow.MemberID,
		slug: scope.Space.Slug,
	}
	prepared.secret, prepared.sealed = signing, workflow.Secret
	now := s.now()
	budget, err := scope.Queries.SpendWorkflowRequestBudget(ctx, dbgen.SpendWorkflowRequestBudgetParams{
		SpaceID: workflow.SpaceID, Now: now, MinuteAgo: now.Add(-time.Minute),
	})
	if err != nil {
		return "", fmt.Errorf("count call: %w", err)
	}
	if budget.Used > MaxRequestsPerMinute {
		return "", &errBudgetSpent{wait: max(budget.WindowStart.Add(time.Minute).Sub(now), time.Second)}
	}
	return "", nil
}

// callable is the address of a step as the call goes to it, nil if it is none.
func callable(raw string) *url.URL {
	address, err := url.Parse(raw)
	if err != nil || raw == "" {
		return nil
	}
	return address
}

// signingKey opens the secret a workflow signs its calls with; nil if it has none or if a rotation of the keys dropped
// the one it was sealed with, which only a new secret mends (docs/operations.md).
func (s *Service) signingKey(ctx context.Context, workflow dbgen.Workflow) []byte {
	if workflow.Secret == nil || s.requests.box == nil {
		return nil
	}
	signing, err := s.requests.box.Open(secretPurpose, workflow.Secret)
	if err != nil {
		slog.WarnContext(ctx, "secret of workflow cannot be opened", "spaceId", workflow.SpaceID, "workflowId", workflow.ID)
		return nil
	}
	return signing
}

// compose fills the data of a prepared call, with the text and the link of the message of the trigger read now, as
// the bot reads them (resolve), and builds its body. It returns why the step fails without a call, nothing if the
// call goes out.
func (s *Service) compose(ctx context.Context, spaceID uuid.UUID, prepared *preparedRequest) (openapi.WorkflowRunFailure, error) {
	fields := prepared.step.request.data
	var names []string
	for _, field := range fields {
		names = append(names, placeholders(field.Text)...)
	}
	values, failure, err := s.resolve(ctx, spaceID, prepared.next, names)
	if err != nil || failure != "" {
		return failure, err
	}
	prepared.call.Data = make(map[string]string, len(fields))
	for _, field := range fields {
		filled, ok := renderData(field.Text, values)
		if !ok || field.Key == "" {
			return openapi.WorkflowRunFailureInvalid, nil
		}
		prepared.call.Data[field.Key] = filled
	}
	if prepared.body, err = json.Marshal(prepared.call); err != nil {
		return "", err
	}
	return "", nil
}

// call sends a prepared request and says what it came to, and whether another attempt may get past a failure. Any
// status from 200 to 299 counts; the outputs are read from the answer if it is a JSON object.
func (s *Service) call(ctx context.Context, args RequestArgs, prepared *preparedRequest) (acted, bool) {
	header := http.Header{}
	header.Set("Content-Type", "application/json")
	header.Set("Accept", "application/json")
	outbound.SignedHeader(header, prepared.secret, s.now().Unix(), prepared.body)
	// The same for every attempt of the step in this run.
	header.Set(headerRequestID, uuid.NewSHA1(args.RunID, args.StepID[:]).String())
	started := time.Now()
	answer, err := s.requests.caller.Post(ctx, outbound.PostRequest{
		Purpose: outbound.PurposeWorkflow, URL: prepared.address, Header: header, Body: prepared.body,
		Limit: MaxRequestAnswerBytes, Timeout: RequestTimeout,
	})
	took := int32(time.Since(started).Milliseconds())
	came := acted{durationMs: &took}
	failed := openapi.WorkflowRunFailureRequestFailed
	var status *outbound.StatusError
	switch {
	case err == nil:
		code := int32(answer.Status)
		came.status = &code
		came.values = outputs(prepared.step.request, answer.Body)
		return came, false
	case errors.As(err, &status):
		code := int32(status.Status)
		came.status, came.failure = &code, failed
		return came, status.Status == http.StatusTooManyRequests || status.Status >= 500
	case errors.Is(err, outbound.ErrTooLarge) && answer.Status >= 200 && answer.Status <= 299:
		// The system took the call; what it answered is too large to read.
		code := int32(answer.Status)
		came.status = &code
		came.values = outputs(prepared.step.request, nil)
		return came, false
	case errors.Is(err, outbound.ErrTimeout), errors.Is(err, outbound.ErrFailed):
		came.failure = failed
		return came, true
	default:
		// Refused by the guard, or too large without a status that counts: no attempt gets past that.
		came.failure = failed
		return came, false
	}
}

// outputs reads the outputs of a step from an answer: each key of a JSON object that the step names and that holds a
// string, a number or a boolean, as a text without control characters other than line feed and tab, cut at
// MaxWebRequestTextLength characters. A key that is missing, or an answer that is no JSON object, leaves the variable
// empty: every output is there, so that a placeholder that names it is filled.
func outputs(request webRequest, body []byte) map[string]value {
	values := map[string]value{}
	if request.key == "" {
		return values
	}
	for _, name := range request.outputs {
		if name != "" {
			values[request.variable(name)] = value{Type: typeText}
		}
	}
	var answer map[string]json.RawMessage
	if json.Unmarshal(body, &answer) != nil {
		return values
	}
	for _, name := range request.outputs {
		raw, ok := answer[name]
		if !ok || name == "" {
			continue
		}
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.UseNumber()
		var held any
		if decoder.Decode(&held) != nil {
			continue
		}
		text := ""
		switch typed := held.(type) {
		case string:
			text = typed
		case json.Number:
			text = typed.String()
		case bool:
			text = strconv.FormatBool(typed)
		default:
			continue
		}
		// What the database would refuse (a zero byte) and what no message takes goes; the rest stays as it came.
		text = strings.Map(func(r rune) rune {
			if r != '\n' && r != '\t' && unicode.IsControl(r) {
				return -1
			}
			return r
		}, text)
		values[request.variable(name)] = value{Type: typeText, Value: cut(text, MaxWebRequestTextLength)}
	}
	return values
}

// hostOf is the host of an address as the guard connects to it (outbound): lower case, without a final dot, a name
// outside ASCII in its ASCII form, so that a look-alike letter shows as what it is, and an IPv6 address in the one
// spelling the web client reads from it too. Empty if it has none. Lists,
// the audit log and log lines name it, never the path or the query.
func hostOf(address *url.URL) string {
	if address == nil {
		return ""
	}
	// An IPv6 address in one spelling, as browsers write it: [2001:db8:0:0:0:0:0:1] and [2001:db8::1] are one host.
	if ip, err := netip.ParseAddr(address.Hostname()); err == nil && ip.Is6() && ip.Zone() == "" {
		if ip.Is4In6() {
			b := ip.As16()
			return fmt.Sprintf("::ffff:%x:%x", uint16(b[12])<<8|uint16(b[13]), uint16(b[14])<<8|uint16(b[15]))
		}
		return ip.String()
	}
	host, ok := outbound.ASCIIHost(address.Hostname())
	if !ok {
		return ""
	}
	return strings.TrimSuffix(strings.ToLower(host), ".")
}

// statusOf is the status of the answer of a call for a log line, 0 without one.
func statusOf(came acted) int32 {
	if came.status == nil {
		return 0
	}
	return *came.status
}
