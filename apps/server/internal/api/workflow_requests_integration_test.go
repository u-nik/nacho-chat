//go:build integration

package api_test

import (
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/outbound"
)

// requestReceived is a call of a web request step as the system outside got it.
type requestReceived struct {
	header http.Header
	body   []byte
	call   openapi.WorkflowRequestCall
}

// requestReceiver is the system a web request step calls in a test: a server on localhost that the outbound client
// of the test reaches. It answers each call with what answer writes, which a test may change, and notes every call.
type requestReceiver struct {
	url    string
	mu     sync.Mutex
	calls  []requestReceived
	answer func(w http.ResponseWriter, call openapi.WorkflowRequestCall)
	// hold, if set, holds every call until it is closed or the call gives up; arrived says that one came.
	hold    chan struct{}
	arrived chan struct{}
}

func (a *app) requestReceiver(t *testing.T) *requestReceiver {
	t.Helper()
	r := &requestReceiver{answer: func(w http.ResponseWriter, _ openapi.WorkflowRequestCall) { w.WriteHeader(http.StatusNoContent) }}
	released := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		body, err := io.ReadAll(req.Body)
		if err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		var call openapi.WorkflowRequestCall
		decoded := json.Unmarshal(body, &call)
		r.mu.Lock()
		r.calls = append(r.calls, requestReceived{header: req.Header.Clone(), body: body, call: call})
		answer, hold, arrived := r.answer, r.hold, r.arrived
		r.mu.Unlock()
		// Every attempt is noted above; one that is no POST of JSON is refused, so the step fails and the test sees it.
		if req.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		if decoded != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if hold != nil {
			select {
			case arrived <- struct{}{}:
			default:
			}
			select {
			case <-hold:
			case <-released:
			case <-req.Context().Done():
				return
			}
		}
		answer(w, call)
	}))
	t.Cleanup(server.Close)
	t.Cleanup(func() { close(released) })
	_, port, err := net.SplitHostPort(server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	a.commands.Open(port)
	r.url = "http://localhost:" + port + "/hook?source=nacho"
	return r
}

// answers makes the receiver answer every call with this status and body.
func (r *requestReceiver) answers(status int, body string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.answer = func(w http.ResponseWriter, _ openapi.WorkflowRequestCall) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}
}

// holds makes the receiver hold every call until the test closes the channel it returns.
func (r *requestReceiver) holds() (arrived chan struct{}, release func()) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.hold, r.arrived = make(chan struct{}), make(chan struct{}, 8)
	hold := r.hold
	return r.arrived, func() { close(hold) }
}

func (r *requestReceiver) received() []requestReceived {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Clone(r.calls)
}

// requestStep is a web request step to an address; rest adds to it or replaces its fields.
func requestStep(address string, rest object) object {
	step := object{"id": uuid.NewString(), "type": "web_request", "url": address}
	for key, value := range rest {
		step[key] = value
	}
	return step
}

// withSecret creates a workflow as a draft like workflow, and returns the secret its answer shows once.
func (a *app) withSecret(t *testing.T, who *person, space openapi.Space, name string, body object) (openapi.Workflow, string) {
	t.Helper()
	request := object{"name": name, "trigger": object{"kind": "manual"}, "bot": object{"name": name + " bot"}}
	for key, value := range body {
		request[key] = value
	}
	created, secret := savedWithSecret(t, a.call(t, who, http.MethodPost, spacePath(space, "/workflows"), request), http.StatusCreated)
	if secret == nil || *secret == "" || !created.HasSecret {
		t.Fatalf("created workflow with a call: secret shown %v, hasSecret %v", secret != nil && *secret != "", created.HasSecret)
	}
	return created, *secret
}

// signedCall checks that a call carries a fresh signature made with secret.
func signedCall(t *testing.T, got requestReceived, secret string) {
	t.Helper()
	stamp, err := strconv.ParseInt(got.header.Get("X-Nacho-Timestamp"), 10, 64)
	if err != nil || time.Since(time.Unix(stamp, 0)).Abs() > time.Minute {
		t.Errorf("X-Nacho-Timestamp = %q", got.header.Get("X-Nacho-Timestamp"))
	}
	if want := outbound.Sign([]byte(secret), stamp, got.body); got.header.Get("X-Nacho-Signature") != want {
		t.Errorf("X-Nacho-Signature = %q, want %q", got.header.Get("X-Nacho-Signature"), want)
	}
}

// moveOn lets the jobs of web request steps that wait for a retry or for the next minute of their space go now.
func (a *app) moveOn(t *testing.T) {
	t.Helper()
	a.sql(t, `update river.river_job set state = 'available', scheduled_at = now()
		where kind = 'workflow_request' and state in ('retryable', 'scheduled')`)
}

// A web request step calls its system, signed with the secret of the workflow, with the run and the fields the step
// fills; what the system answers fills the variables of the steps after it, as text that mentions nobody. The history
// notes the status of the answer and how long the call took (docs/specification.md 3.25).
func TestAWebRequestStepCallsItsSystemAndTheAnswerFillsTheNextStep(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	receiver := a.requestReceiver(t)
	receiver.answers(http.StatusOK, `{"id": 42, "title": "<@channel> look", "open": true, "extra": "x"}`)

	call := requestStep(receiver.url, object{
		"key": "ticket", "outputs": []string{"id", "title", "open", "missing"},
		"data": []object{
			{"key": "member", "text": "{{trigger.member}}"}, {"key": "channel", "text": "{{trigger.channel}}"},
			{"key": "at", "text": "{{trigger.time}}"}, {"key": "summary", "text": "{{workflow.name}} for {{trigger.member}}"},
		},
	})
	created, secret := a.withSecret(t, ada, acme, "Tickets", object{"steps": []object{
		call, sendStep("Ticket {{steps.ticket.id}}: {{steps.ticket.title}} ({{steps.ticket.open}}, {{steps.ticket.missing}})", nil),
	}})
	// The secret is shown once: neither reading the workflow nor saving it again shows it.
	if got := a.call(t, ada, http.MethodGet, workflowPath(acme, created.Id), nil); strings.Contains(string(got.body), secret) || strings.Contains(string(got.body), `"secret"`) {
		t.Errorf("the workflow shows its secret (body of %d bytes)", len(got.body))
	}
	again, shown := savedWithSecret(t, a.call(t, ada, http.MethodPut, workflowPath(acme, created.Id), saved(created, object{"name": "Tickets!"}), ifMatch(created.Etag)), http.StatusOK)
	if shown != nil || !again.HasSecret {
		t.Errorf("saving again: secret shown %v, hasSecret %v", shown != nil, again.HasSecret)
	}
	if n := a.count(t, "select count(*) from workflows where id = $1 and position($2::bytea in secret) = 0", created.Id, []byte(secret)); n != 1 {
		t.Error("the database keeps the secret as it is, unsealed")
	}
	a.activate(t, ada, acme, created.Id, general.Id)
	a.publish(t, ada, acme, created.Id)
	// The audit log names the host the workflow calls, never its path; the channel shows it too, before anybody
	// starts it.
	log := a.allAuditEvents(t, ada, acme, "?action=workflow.published", 100)
	if len(log) != 1 {
		t.Fatalf("%d entries workflow.published, want 1", len(log))
	}
	if got, _ := log[0].Data["hosts"].([]any); !slices.Equal(got, []any{"localhost"}) {
		t.Errorf("hosts in the audit log = %v", log[0].Data["hosts"])
	}
	if n := a.count(t, "select count(*) from audit_events where data::text like '%/hook%'"); n != 0 {
		t.Error("the audit log keeps the path of an address")
	}
	listed := a.channelWorkflows(t, mia, acme, general.Id)
	if len(listed) != 1 || !slices.Equal(listed[0].Hosts, []string{"localhost"}) || listed[0].SendsMessageText || !listed[0].Startable {
		t.Fatalf("workflows of the channel = %+v", listed)
	}

	run := a.start(t, mia, acme, general.Id, created.Id)
	detail := a.ended(t, ada, acme, run)
	if detail.State != "succeeded" || len(detail.Steps) != 2 || detail.Steps[0].Type != "web_request" || detail.Steps[0].Status == nil ||
		*detail.Steps[0].Status != http.StatusOK || detail.Steps[0].DurationMs == nil || detail.Steps[1].Status != nil || detail.Steps[1].DurationMs != nil {
		t.Fatalf("ended run = %+v", detail)
	}
	calls := receiver.received()
	if len(calls) != 1 {
		t.Fatalf("%d calls, want 1", len(calls))
	}
	got := calls[0]
	signedCall(t, got, secret)
	if got.header.Get("Content-Type") != "application/json" || got.header.Get("X-Nacho-Request-Id") == "" || got.header.Get("User-Agent") != outbound.UserAgent {
		t.Errorf("headers = %v", got.header)
	}
	stepID := call["id"].(string)
	if got.call.Workflow.Id != created.Id || got.call.Workflow.Name != "Tickets!" || got.call.Run.Id != run.Id || got.call.Step.Id.String() != stepID ||
		got.call.Space.Id != acme.Id || got.call.Conversation.Id != general.Id || got.call.Run.StartedAt.Location() != time.UTC {
		t.Errorf("call = %+v", got.call)
	}
	at, err := time.Parse(time.RFC3339, got.call.Data["at"])
	if err != nil || !strings.HasSuffix(got.call.Data["at"], "Z") || time.Since(at) > time.Minute {
		t.Errorf("the time in the call = %q", got.call.Data["at"])
	}
	want := map[string]string{"member": member.Id.String(), "channel": general.Id.String(), "at": got.call.Data["at"], "summary": "Tickets! for " + member.Id.String()}
	if len(got.call.Data) != len(want) {
		t.Errorf("data = %v, want %v", got.call.Data, want)
	}
	for key, value := range want {
		if got.call.Data[key] != value {
			t.Errorf("data[%s] = %q, want %q", key, got.call.Data[key], value)
		}
	}

	// What the system answered fills the next step; <@channel> in it reaches nobody.
	message := a.last(t, mia, acme, general.Id)
	if message.Body != `Ticket 42: <\@channel> look (true, )` || len(message.Mentions) != 0 {
		t.Errorf("message = %q, mentions %+v", message.Body, message.Mentions)
	}
	if n := a.count(t, "select count(*) from messages where conversation_id = $1 and body like '%<@channel>%'", general.Id); n != 0 {
		t.Error("a message mentions everybody")
	}
}

// runState is the state of a run as the database holds it.
func (a *app) runState(t *testing.T, run openapi.WorkflowRun) string {
	t.Helper()
	var state string
	if err := a.Owner(t).QueryRow(t.Context(), "select state from workflow_runs where id = $1", run.Id).Scan(&state); err != nil {
		t.Fatal(err)
	}
	return state
}

// requestJobs counts the jobs of web request steps in a state.
func (a *app) requestJobs(t *testing.T, state string) int {
	t.Helper()
	return a.count(t, "select count(*) from river.river_job where kind = 'workflow_request' and state = $1", state)
}

// A call that fails for a reason another attempt may get past, such as status 503, is made again with the same request
// ID, and the run waits meanwhile. Any other status, a redirect included, fails the run with request_failed at once.
// An answer that is no JSON object or too large to read still counts, with empty outputs.
func TestWhatAnAnswerComesTo(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	receiver, elsewhere := a.requestReceiver(t), a.requestReceiver(t)
	created, secret := a.withSecret(t, ada, acme, "Lookup", object{"steps": []object{
		requestStep(receiver.url, object{"key": "r", "outputs": []string{"n"}}), sendStep("n={{steps.r.n}}.", nil),
	}})
	a.activate(t, ada, acme, created.Id, general.Id)
	a.publish(t, ada, acme, created.Id)

	receiver.answers(http.StatusServiceUnavailable, `{"n":"no"}`)
	run := a.start(t, ada, acme, general.Id, created.Id)
	eventually(t, "the call to be tried again", func() bool { return a.requestJobs(t, "retryable") == 1 })
	if state := a.runState(t, run); state != "running" {
		t.Errorf("the run waiting for another attempt is %s", state)
	}
	receiver.answers(http.StatusOK, `{"n":"yes"}`)
	a.moveOn(t)
	if detail := a.ended(t, ada, acme, run); detail.State != "succeeded" || *detail.Steps[0].Status != http.StatusOK {
		t.Fatalf("run after a retry = %+v", detail)
	}
	calls := receiver.received()
	if len(calls) != 2 || calls[0].header.Get("X-Nacho-Request-Id") != calls[1].header.Get("X-Nacho-Request-Id") || calls[0].header.Get("X-Nacho-Request-Id") == "" {
		t.Fatalf("%d calls, request IDs differ or are missing", len(calls))
	}
	signedCall(t, calls[1], secret)
	if message := a.last(t, ada, acme, general.Id); message.Body != "n=yes." {
		t.Errorf("message = %q", message.Body)
	}

	for name, test := range map[string]struct {
		status  int
		body    string
		state   string
		message string
	}{
		"not found":      {http.StatusNotFound, `{"n":"x"}`, "failed", ""},
		"bad request":    {http.StatusBadRequest, ``, "failed", ""},
		"no JSON":        {http.StatusOK, `n=x`, "succeeded", "n=."},
		"a list":         {http.StatusOK, `["n"]`, "succeeded", "n=."},
		"no content":     {http.StatusNoContent, ``, "succeeded", "n=."},
		"accepted":       {http.StatusAccepted, `{"n":7}`, "succeeded", "n=7."},
		"too large":      {http.StatusOK, `{"n":"` + strings.Repeat("x", 70<<10) + `"}`, "succeeded", "n=."},
		"a redirect":     {http.StatusFound, ``, "failed", ""},
		"not modified":   {http.StatusNotModified, ``, "failed", ""},
		"too many calls": {http.StatusTooManyRequests, ``, "running", ""},
	} {
		before := len(receiver.received())
		if test.status == http.StatusFound {
			receiver.mu.Lock()
			receiver.answer = func(w http.ResponseWriter, _ openapi.WorkflowRequestCall) {
				http.Redirect(w, &http.Request{}, elsewhere.url, http.StatusFound)
			}
			receiver.mu.Unlock()
		} else {
			receiver.answers(test.status, test.body)
		}
		run := a.start(t, ada, acme, general.Id, created.Id)
		if test.state == "running" {
			eventually(t, name+": another attempt", func() bool { return a.requestJobs(t, "retryable") == 1 })
			a.sql(t, "update workflow_runs set state = 'cancelled', ended_at = now(), position = null, job_id = null where id = $1", run.Id)
			a.sql(t, "delete from river.river_job where kind = 'workflow_request'")
			continue
		}
		detail := a.ended(t, ada, acme, run)
		if detail.State != test.state || detail.Steps[0].Status == nil || *detail.Steps[0].Status != test.status {
			t.Errorf("%s: run = %+v", name, detail)
			continue
		}
		if test.state == "failed" && (detail.Failure == nil || *detail.Failure != openapi.WorkflowRunFailureRequestFailed || len(detail.Steps) != 1) {
			t.Errorf("%s: failure %v, %d steps; want request_failed at the call", name, detail.Failure, len(detail.Steps))
		}
		if test.state == "succeeded" {
			if message := a.last(t, ada, acme, general.Id); message.Body != test.message {
				t.Errorf("%s: message = %q, want %q", name, message.Body, test.message)
			}
		}
		if got := len(receiver.received()) - before; got != 1 {
			t.Errorf("%s: %d calls, want 1", name, got)
		}
	}
	if got := len(elsewhere.received()); got != 0 {
		t.Errorf("the redirect was followed: %d calls elsewhere", got)
	}

	// A connection that breaks before an answer is tried again too, and the next attempt's answer counts.
	receiver.mu.Lock()
	receiver.answer = func(w http.ResponseWriter, _ openapi.WorkflowRequestCall) {
		if conn, _, err := http.NewResponseController(w).Hijack(); err == nil {
			_ = conn.Close()
		}
	}
	receiver.mu.Unlock()
	broken := a.start(t, ada, acme, general.Id, created.Id)
	eventually(t, "a broken connection to be tried again", func() bool { return a.requestJobs(t, "retryable") == 1 })
	if state := a.runState(t, broken); state != "running" {
		t.Errorf("the run after a broken connection is %s", state)
	}
	receiver.answers(http.StatusOK, `{"n":"again"}`)
	a.moveOn(t)
	if detail := a.ended(t, ada, acme, broken); detail.State != "succeeded" || detail.Steps[0].Status == nil || *detail.Steps[0].Status != http.StatusOK {
		t.Fatalf("run after a broken connection = %+v", detail)
	}
	if message := a.last(t, ada, acme, general.Id); message.Body != "n=again." {
		t.Errorf("message after a broken connection = %q", message.Body)
	}
}

// A system that does not answer within five seconds holds up no run without a call: another workflow runs meanwhile. After
// the last attempt, the run fails with request_failed.
func TestASlowSystemHoldsUpNoRunWithoutACall(t *testing.T) {
	t.Parallel()
	if testing.Short() {
		t.Skip("waits for two calls to time out")
	}
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	receiver := a.requestReceiver(t)
	arrived, release := receiver.holds()
	t.Cleanup(release)
	slow := a.running(t, ada, acme, general.Id, "Slow", object{"steps": []object{requestStep(receiver.url, nil), sendStep("Slow done", nil)}})
	quick := a.running(t, ada, acme, general.Id, "Quick", object{"steps": []object{sendStep("Quick done", nil)}})

	run := a.start(t, ada, acme, general.Id, slow.Id)
	receive(t, "the first call", arrived)
	if detail := a.ended(t, ada, acme, a.start(t, ada, acme, general.Id, quick.Id)); detail.State != "succeeded" {
		t.Fatalf("the other workflow = %+v", detail)
	}
	if a.runState(t, run) != "running" {
		t.Fatal("the run with the slow call is no longer running")
	}
	eventually(t, "the call to time out", func() bool { return a.requestJobs(t, "retryable") == 1 })
	// The next attempt is the last one.
	a.sql(t, "update river.river_job set attempt = max_attempts - 1 where kind = 'workflow_request'")
	a.moveOn(t)
	detail := a.ended(t, ada, acme, run)
	if detail.State != "failed" || detail.Failure == nil || *detail.Failure != openapi.WorkflowRunFailureRequestFailed ||
		detail.Steps[0].Status != nil || detail.Steps[0].DurationMs == nil || *detail.Steps[0].DurationMs < 4900 {
		t.Errorf("run = %+v", detail)
	}
	if got := len(receiver.received()); got != 2 {
		t.Errorf("%d calls, want 2", got)
	}
}

// A new secret ends the old one at once: the next call is signed with it. Only whoever manages bots asks for one, and
// the audit log notes it. A secret that the keys of the installation no longer open fails every call with
// request_failed until the workflow gets a new one (docs/operations.md).
func TestANewSecretEndsTheOldOne(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	receiver := a.requestReceiver(t)

	// A workflow gets its secret with its first call.
	plain := a.workflow(t, ada, acme, "Later", nil)
	if plain.HasSecret {
		t.Error("a workflow without a call has a secret")
	}
	with, first := savedWithSecret(t, a.call(t, ada, http.MethodPut, workflowPath(acme, plain.Id),
		saved(plain, object{"steps": []object{requestStep(receiver.url, nil)}}), ifMatch(plain.Etag)), http.StatusOK)
	if first == nil || !with.HasSecret {
		t.Fatalf("saving the first call: secret shown %v, hasSecret %v", first != nil, with.HasSecret)
	}
	a.activate(t, ada, acme, with.Id, general.Id)
	a.publish(t, ada, acme, with.Id)
	before := a.getWorkflow(t, ada, acme, with.Id)

	path := workflowPath(acme, with.Id, "/secrets")
	if got := a.call(t, mia, http.MethodPost, path, nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a new secret for a member: status %d", got.status)
	}
	second := into[openapi.WorkflowSecret](t, a.call(t, ada, http.MethodPost, path, nil), http.StatusOK)
	if second.Secret == *first || len(second.Secret) != 43 {
		t.Errorf("new secret: same as the old %v, length %d", second.Secret == *first, len(second.Secret))
	}
	if after := a.getWorkflow(t, ada, acme, with.Id); after.Etag != before.Etag || !after.HasSecret {
		t.Errorf("a new secret changed the version: %s, was %s", after.Etag, before.Etag)
	}
	if a.audits(t, acme, "workflow.reissued") != 1 {
		t.Error("the audit log does not note the new secret")
	}
	if n := a.count(t, "select count(*) from audit_events where data::text like '%' || $1 || '%'", second.Secret); n != 0 {
		t.Error("the audit log keeps the secret")
	}
	if detail := a.ended(t, ada, acme, a.start(t, ada, acme, general.Id, with.Id)); detail.State != "succeeded" {
		t.Fatalf("run = %+v", detail)
	}
	got := receiver.received()[0]
	signedCall(t, got, second.Secret)
	stamp, _ := strconv.ParseInt(got.header.Get("X-Nacho-Timestamp"), 10, 64)
	if outbound.Sign([]byte(*first), stamp, got.body) == got.header.Get("X-Nacho-Signature") {
		t.Error("the call is signed with the old secret")
	}

	// After a rotation of the keys that dropped the one the secret was sealed with.
	a.sql(t, "update workflows set secret = '\\x0102'::bytea where id = $1", with.Id)
	detail := a.ended(t, ada, acme, a.start(t, ada, acme, general.Id, with.Id))
	if detail.State != "failed" || detail.Failure == nil || *detail.Failure != openapi.WorkflowRunFailureRequestFailed || detail.Steps[0].Status != nil {
		t.Errorf("run with a secret nobody opens = %+v", detail)
	}
	if n := len(receiver.received()); n != 1 {
		t.Errorf("%d calls, want none more", n)
	}
	into[openapi.WorkflowSecret](t, a.call(t, ada, http.MethodPost, path, nil), http.StatusOK)
	if detail := a.ended(t, ada, acme, a.start(t, ada, acme, general.Id, with.Id)); detail.State != "succeeded" {
		t.Errorf("run with a new secret = %+v", detail)
	}

	// A call that is out while a new secret replaces the one it was signed with: the system, which knows the new one
	// already, refuses it, and that does not fail the run; the next attempt signs with the new one.
	receiver.answers(http.StatusUnauthorized, ``)
	arrived, release := receiver.holds()
	held := a.start(t, ada, acme, general.Id, with.Id)
	select {
	case <-arrived:
	case <-time.After(30 * time.Second):
		t.Fatal("the call did not come")
	}
	fourth := into[openapi.WorkflowSecret](t, a.call(t, ada, http.MethodPost, path, nil), http.StatusOK)
	release()
	eventually(t, "the call to be tried again", func() bool { return a.requestJobs(t, "retryable") == 1 })
	receiver.answers(http.StatusOK, `{}`)
	a.moveOn(t)
	if detail := a.ended(t, ada, acme, held); detail.State != "succeeded" {
		t.Fatalf("run whose call a new secret overtook = %+v", detail)
	}
	calls := receiver.received()
	signedCall(t, calls[len(calls)-1], fourth.Secret)
}

// The guard checks an address when the workflow is saved, a draft too, and again when the call goes out.
func TestTheGuardChecksTheAddressOfACall(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	receiver := a.requestReceiver(t)
	for _, address := range []string{"http://localhost:1/hook", "http://127.0.0.1/hook", "http://10.0.0.1/hook", "http://[::1]/hook"} {
		got := a.call(t, ada, http.MethodPost, spacePath(acme, "/workflows"), object{
			"name": "Inside", "bot": object{"name": "Inside"}, "trigger": object{"kind": "manual"}, "steps": []object{requestStep(address, nil)},
		})
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"steps[0].url: not_allowed"}) {
			t.Errorf("%s: status %d, body %q", address, got.status, got.body)
		}
	}
	created := a.running(t, ada, acme, general.Id, "Outside", object{"steps": []object{requestStep(receiver.url, nil)}})
	// An address that was allowed when it was saved and is no longer when it is called.
	a.sql(t, "update workflows set steps = replace(steps::text, $2, 'localhost:1')::jsonb where id = $1", created.Id, strings.TrimPrefix(strings.Split(receiver.url, "/hook")[0], "http://"))
	detail := a.ended(t, ada, acme, a.start(t, ada, acme, general.Id, created.Id))
	if detail.State != "failed" || detail.Failure == nil || *detail.Failure != openapi.WorkflowRunFailureRequestFailed {
		t.Errorf("run = %+v", detail)
	}
	if n := len(receiver.received()); n != 0 {
		t.Errorf("%d calls, want none", n)
	}
	if n := a.requestJobs(t, "retryable"); n != 0 {
		t.Error("a refused call is tried again")
	}
}

// A Space makes at most webRequestsPerMinute calls a minute; a call beyond waits for the next minute, without
// failing its run or using an attempt.
func TestASpaceCallsOnlySoOftenAMinute(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme, globex := a.space(t, ada, "acme"), a.space(t, ada, "globex")
	general := a.mainChannel(t, ada, acme)
	receiver := a.requestReceiver(t)
	created := a.running(t, ada, acme, general.Id, "Busy", object{"steps": []object{requestStep(receiver.url, nil)}})
	a.sql(t, "insert into workflow_request_budgets (space_id, window_start, used) values ($1, now(), 60)", acme.Id)

	run := a.start(t, ada, acme, general.Id, created.Id)
	eventually(t, "the call to wait", func() bool { return a.requestJobs(t, "scheduled") == 1 })
	if n := len(receiver.received()); n != 0 || a.runState(t, run) != "running" {
		t.Fatalf("%d calls beyond the minute; run %s", n, a.runState(t, run))
	}
	if n := a.count(t, "select used from workflow_request_budgets where space_id = $1", acme.Id); n != 60 {
		t.Errorf("the minute counts %d calls, want the 60 that went out", n)
	}
	a.sql(t, "update workflow_request_budgets set window_start = now() - interval '2 minutes' where space_id = $1", acme.Id)
	a.moveOn(t)
	if detail := a.ended(t, ada, acme, run); detail.State != "succeeded" {
		t.Errorf("run = %+v", detail)
	}
	if n := a.count(t, "select used from workflow_request_budgets where space_id = $1", acme.Id); n != 1 {
		t.Errorf("the new minute counts %d calls, want 1", n)
	}
	if n := a.count(t, "select count(*) from workflow_request_budgets where space_id = $1", globex.Id); n != 0 {
		t.Error("another space counts the calls")
	}
	// Waiting used up no attempt.
	if n := a.count(t, "select max_attempts - attempt from river.river_job where kind = 'workflow_request'"); n != 3 {
		t.Errorf("the call has %d attempts left, want 3", n)
	}
}

// Where the installation switched outbound integrations off, a workflow with a call is a draft at most: it is not
// published, a published one does not get a call, and one that runs already is inactive with integrations_off.
func TestWebRequestsWhereIntegrationsAreOff(t *testing.T) {
	t.Parallel()
	a := newAppFrom(t, installation.Settings{
		Registration:  installation.Registration{Mode: installation.RegistrationOpen},
		SpaceCreation: installation.SpaceCreationEveryone,
	}, false)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	call := requestStep("https://hooks.example.com/hook", nil)

	draft, _ := a.withSecret(t, ada, acme, "Draft", object{"steps": []object{call}})
	if reasonOf(draft.InactiveReason) != "draft" {
		t.Errorf("inactiveReason of the draft = %q", reasonOf(draft.InactiveReason))
	}
	a.activate(t, ada, acme, draft.Id, general.Id)
	if got := a.call(t, ada, http.MethodPut, workflowPath(acme, draft.Id, "/publication"), nil); !got.failed(t, http.StatusConflict, "integrations_off") {
		t.Errorf("publish: status %d, body %q", got.status, got.body)
	}
	running := a.running(t, ada, acme, general.Id, "Running", nil)
	got := a.call(t, ada, http.MethodPut, workflowPath(acme, running.Id), saved(running, object{"steps": []object{call}}), ifMatch(running.Etag))
	if !got.failed(t, http.StatusConflict, "integrations_off") {
		t.Errorf("a call for a published workflow: status %d, body %q", got.status, got.body)
	}

	// Published before the installation switched them off.
	a.sql(t, "update workflows set state = 'published' where id = $1", draft.Id)
	if reason := reasonOf(a.getWorkflow(t, ada, acme, draft.Id).InactiveReason); reason != "integrations_off" {
		t.Errorf("inactiveReason = %q, want integrations_off", reason)
	}
	for _, listed := range a.channelWorkflows(t, ada, acme, general.Id) {
		if listed.Id == draft.Id && listed.Startable {
			t.Error("the channel offers to start it")
		}
	}
	if got := a.startRun(t, ada, acme, general.Id, draft.Id); !got.failed(t, http.StatusConflict, "integrations_off") {
		t.Errorf("start: status %d, body %q", got.status, got.body)
	}
}

// A web request step of a workflow a message starts may send the text of that message and its link; the channel says
// so before anybody writes (docs/specification.md 3.25).
func TestAWebRequestSendsTheTextOfTheMessageThatStartedIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	support := a.channel(t, ada, acme, "support", nil)
	a.joinChannel(t, mia, acme, support.Id, member.Id)
	receiver := a.requestReceiver(t)

	call := requestStep(receiver.url, object{"data": []object{
		{"key": "text", "text": "{{trigger.message.text}}"}, {"key": "link", "text": "{{trigger.message.link}}"},
		{"key": "who", "text": "{{trigger.member}}"},
	}})
	created, _ := a.withSecret(t, ada, acme, "Incidents", object{"trigger": keywords(false, "outage"), "steps": []object{call}})
	a.activate(t, ada, acme, created.Id, support.Id)
	a.publish(t, ada, acme, created.Id)
	listed := a.channelWorkflows(t, mia, acme, support.Id)
	if len(listed) != 1 || !listed[0].SendsMessageText || !slices.Equal(listed[0].Hosts, []string{"localhost"}) {
		t.Fatalf("workflows of the channel = %+v, want the one that sends the text to localhost", listed)
	}

	said := a.say(t, mia, acme, support.Id, "We have an outage in eu-1")
	a.workflowsDone(t)
	eventually(t, "the call", func() bool { return len(receiver.received()) == 1 })
	got := receiver.received()[0].call
	want := map[string]string{
		"text": "We have an outage in eu-1", "link": a.public.Message(acme.Slug, support.Id.String(), said.Id.String()),
		"who": member.Id.String(),
	}
	if len(got.Data) != len(want) {
		t.Errorf("data = %v, want %v", got.Data, want)
	}
	for key, value := range want {
		if got.Data[key] != value {
			t.Errorf("data[%s] = %q, want %q", key, got.Data[key], value)
		}
	}
	eventually(t, "the run to end", func() bool {
		return a.count(t, "select count(*) from workflow_runs where workflow_id = $1 and state = 'succeeded'", created.Id) == 1
	})
}

// A workflow that a trigger starts and that calls a system outside starts nothing while the installation keeps
// integrations off, the same as when somebody starts it by hand.
func TestATriggerStartsNoCallWhereIntegrationsAreOff(t *testing.T) {
	t.Parallel()
	a := newAppFrom(t, installation.Settings{
		Registration:  installation.Registration{Mode: installation.RegistrationOpen},
		SpaceCreation: installation.SpaceCreationEveryone,
	}, false)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)

	calls, _ := a.withSecret(t, ada, acme, "Calls", object{
		"trigger": keywords(false, "outage"), "steps": []object{requestStep("https://hooks.example.com/hook", nil)},
	})
	a.activate(t, ada, acme, calls.Id, general.Id)
	// Published before the installation switched them off.
	a.sql(t, "update workflows set state = 'published' where id = $1", calls.Id)
	answers := a.running(t, ada, acme, general.Id, "Answers", object{
		"trigger": keywords(false, "outage"), "steps": []object{sendStep("See the runbook.", object{"kind": "thread"})},
	})

	a.say(t, ada, acme, general.Id, "outage in eu-1")
	a.workflowsDone(t)
	if n := a.runsOf(t, calls.Id); n != 0 {
		t.Errorf("%d runs of the workflow that calls out, want none", n)
	}
	if n := a.runsOf(t, answers.Id); n != 1 {
		t.Errorf("%d runs of the workflow that only answers, want 1", n)
	}
	if n := a.count(t, "select count(*) from river.river_job where kind = 'workflow_request'"); n != 0 {
		t.Errorf("%d jobs of web request steps, want none", n)
	}
}

// A call goes out in the name of the workflow's bot, as a message does: once the bot left the space, the next attempt
// calls nobody and fails the run with bot_gone.
func TestTheCallOfABotThatLeftFailsWithBotGone(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	receiver := a.requestReceiver(t)
	created, _ := a.withSecret(t, ada, acme, "Calls", object{"steps": []object{requestStep(receiver.url, nil)}})
	a.activate(t, ada, acme, created.Id, general.Id)
	a.publish(t, ada, acme, created.Id)

	receiver.answers(http.StatusServiceUnavailable, ``)
	run := a.start(t, ada, acme, general.Id, created.Id)
	eventually(t, "the call to be tried again", func() bool { return a.requestJobs(t, "retryable") == 1 })
	if got := a.call(t, ada, http.MethodDelete, botPath(acme, created.Bot.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove the bot: status %d, body %q", got.status, got.body)
	}
	receiver.answers(http.StatusOK, `{}`)
	a.moveOn(t)
	detail := a.ended(t, ada, acme, run)
	if detail.State != "failed" || detail.Failure == nil || *detail.Failure != openapi.WorkflowRunFailureBotGone {
		t.Errorf("run = %+v, want failed with bot_gone", detail)
	}
	if n := len(receiver.received()); n != 1 {
		t.Errorf("%d calls, want only the one before the bot left", n)
	}
}

// What a call answered is text for the steps after it, a condition included: the run goes on where the answer holds
// and stops at the condition where it does not (docs/specification.md 3.25).
func TestAConditionComparesWhatACallAnswered(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	receiver := a.requestReceiver(t)

	check := conditionStep(object{"variable": "steps.ticket.status", "operator": "equals", "value": "OPEN"})
	created, _ := a.withSecret(t, ada, acme, "Tickets", object{"steps": []object{
		requestStep(receiver.url, object{"key": "ticket", "outputs": []string{"status"}}), check, sendStep("Ticket is {{steps.ticket.status}}", nil),
	}})
	a.activate(t, ada, acme, created.Id, general.Id)
	a.publish(t, ada, acme, created.Id)

	receiver.answers(http.StatusOK, `{"status": "open"}`)
	if done := a.ended(t, ada, acme, a.start(t, mia, acme, general.Id, created.Id)); done.State != "succeeded" || len(done.Steps) != 3 {
		t.Fatalf("run with an open ticket = %+v", done)
	}
	if message := a.last(t, mia, acme, general.Id); message.Body != "Ticket is open" {
		t.Errorf("message = %q", message.Body)
	}

	receiver.answers(http.StatusOK, `{"status": "closed"}`)
	stopped := a.ended(t, ada, acme, a.start(t, mia, acme, general.Id, created.Id))
	if stopped.State != "stopped" || stopped.StoppedStepId == nil || stopped.StoppedStepId.String() != check["id"] || len(stopped.Steps) != 2 {
		t.Fatalf("run with a closed ticket = %+v", stopped)
	}
	if n := a.count(t, "select count(*) from messages where conversation_id = $1 and body like 'Ticket is%'", general.Id); n != 1 {
		t.Errorf("%d messages of the workflow, want only the one of the open ticket", n)
	}
}
