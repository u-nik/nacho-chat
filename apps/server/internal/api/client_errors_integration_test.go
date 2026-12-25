//go:build integration

package api_test

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	dto "github.com/prometheus/client_model/go"

	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
)

const (
	clientErrorsPath = "/api/v1/client-errors"
	cspReportsPath   = "/api/v1/csp-reports?build=dev"
)

func clientError() object {
	return object{
		"build": "dev", "kind": "uncaught", "name": "TypeError", "route": "/s/$slug/c/$conversationId",
		"stack": []string{"assets/index-BxYz12-_.js:12:3456"},
	}
}

// reported is how often the metric counts errors of the web client of the kind and of this build.
func (a *app) reported(t *testing.T, kind string) int {
	t.Helper()
	registry := a.Deps.Metrics.(*prometheus.Registry)
	families, err := registry.Gather()
	if err != nil {
		t.Fatal(err)
	}
	i := slices.IndexFunc(families, func(f *dto.MetricFamily) bool { return f.GetName() == "nacho_client_errors_total" })
	if i < 0 {
		t.Fatal("api does not count the errors of the web client")
	}
	for _, metric := range families[i].GetMetric() {
		labels := map[string]string{}
		for _, label := range metric.GetLabel() {
			labels[label.GetName()] = label.GetValue()
		}
		if labels["build"] == "dev" && labels["kind"] == kind {
			return int(metric.GetCounter().GetValue())
		}
	}
	t.Fatalf("no count for the kind %s", kind)
	return 0
}

// logged collects the log while the test runs.
type logged struct {
	mu   sync.Mutex
	text bytes.Buffer
}

func (l *logged) Write(line []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.text.Write(line)
}

func (l *logged) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.text.String()
}

func collectLog(t *testing.T) *logged {
	t.Helper()
	log := &logged{}
	before := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(log, nil)))
	t.Cleanup(func() { slog.SetDefault(before) })
	return log
}

// An error of the web client counts, with and without a session, and its line in the log says nothing about whom it
// met (docs/specification.md 4.4).
func TestAnErrorOfTheClientIsCountedAndLogged(t *testing.T) { //nolint:paralleltest // replaces the log of the process
	a := newApp(t)
	ada := a.person(t, "ada")
	log := collectLog(t)
	stranger := &person{name: "nobody", client: a.browser(t)}
	for i, who := range []*person{ada, stranger} {
		if sent := a.call(t, who, http.MethodPost, clientErrorsPath, clientError()); sent.status != http.StatusNoContent {
			t.Fatalf("%s: status %d, body %q", who.name, sent.status, sent.body)
		}
		if got := a.reported(t, "uncaught"); got != i+1 {
			t.Errorf("after the report of %s: %d errors, want %d", who.name, got, i+1)
		}
	}
	var lines []map[string]any
	for line := range strings.Lines(log.String()) {
		var fields map[string]any
		if err := json.Unmarshal([]byte(line), &fields); err != nil {
			t.Fatal(err)
		}
		if fields["msg"] == "error in the web client" {
			lines = append(lines, fields)
		}
	}
	if len(lines) != 2 {
		t.Fatalf("%d lines for two reports: %s", len(lines), log)
	}
	if lines[0]["name"] != "TypeError" || lines[0]["route"] != "/s/$slug/c/$conversationId" || lines[0]["requestId"] == "" {
		t.Errorf("line %v", lines[0])
	}
	for _, private := range []string{ada.id.String(), ada.email, "127.0.0.1"} {
		if strings.Contains(log.String(), private) {
			t.Errorf("the log names %s: %s", private, log)
		}
	}
}

// What does not fit is refused as a whole: nothing of it counts, and nothing of it gets into the log.
func TestAReportThatDoesNotFitIsNotNoted(t *testing.T) { //nolint:paralleltest // replaces the log of the process
	a := newApp(t)
	ada := a.person(t, "ada")
	log := collectLog(t)
	const content = "see you at the clinic"
	with := func(field string, value any) object {
		report := clientError()
		report[field] = value
		return report
	}
	for name, report := range map[string]any{
		"an unknown field":     with("message", content),
		"a name with content":  with("name", content),
		"a frame with content": with("stack", []string{content}),
		"a route with content": with("route", "/s/"+content),
		"too large":            with("message", strings.Repeat(content, 4000)),
		"no object":            []string{content},
	} {
		if sent := a.call(t, ada, http.MethodPost, clientErrorsPath, report); !sent.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s: status %d, body %q", name, sent.status, sent.body)
		} else if strings.Contains(string(sent.body), "clinic") {
			t.Errorf("%s: the answer repeats the value: %q", name, sent.body)
		}
	}
	// Neither another site nor a bot reports errors.
	if sent := a.request(t, ada.client, http.MethodPost, clientErrorsPath, map[string]string{"Content-Type": "application/json"}, strings.NewReader("{}")); !sent.failed(t, http.StatusForbidden, "origin_rejected") {
		t.Errorf("without the header of the client: status %d, body %q", sent.status, sent.body)
	}
	space := a.space(t, ada, "acme")
	token := a.token(t, ada, space, a.bot(t, ada, space, "Bot").Id, "spaces:read")
	if sent := a.asBot(t, token.Secret, http.MethodPost, clientErrorsPath, clientError()); !sent.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a bot: status %d, body %q", sent.status, sent.body)
	}
	if got := a.reported(t, "uncaught"); got != 0 {
		t.Errorf("%d errors counted, want none", got)
	}
	if strings.Contains(log.String(), "clinic") {
		t.Errorf("content got into the log: %s", log)
	}
}

// Every session has a bucket of its own; those without one share that of the address they come from.
func TestReportsAreBrakedPerSessionAndAddress(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	adasPhone := a.device(t, ada, "phone")
	a.limits.Set.Store(ratelimit.NewSet(ratelimit.Rules{
		ratelimit.ClientErrors:   {Burst: 2, Every: time.Hour},
		ratelimit.StrangerErrors: {Burst: 1, Every: time.Hour},
	}, nil))
	violation := func(who *person) answer {
		return a.request(t, who.client, http.MethodPost, cspReportsPath, map[string]string{"Content-Type": "application/csp-report"},
			strings.NewReader(`{"csp-report":{"effective-directive":"img-src","blocked-uri":"https://elsewhere.example/a.png"}}`))
	}

	if sent := a.call(t, ada, http.MethodPost, clientErrorsPath, clientError()); sent.status != http.StatusNoContent {
		t.Fatalf("first report: status %d, body %q", sent.status, sent.body)
	}
	// What the browser reports by itself comes out of the same bucket.
	if sent := violation(ada); sent.status != http.StatusNoContent {
		t.Fatalf("a violation: status %d, body %q", sent.status, sent.body)
	}
	braked := a.call(t, ada, http.MethodPost, clientErrorsPath, clientError())
	if !braked.failed(t, http.StatusTooManyRequests, "rate_limited") {
		t.Errorf("third report within the hour: status %d, body %q", braked.status, braked.body)
	}
	if wait, err := strconv.Atoi(braked.header.Get("Retry-After")); err != nil || wait < 3500 || wait > 3600 {
		t.Errorf("Retry-After %q, want about an hour in seconds", braked.header.Get("Retry-After"))
	}
	if sent := violation(ada); !sent.failed(t, http.StatusTooManyRequests, "rate_limited") {
		t.Errorf("a violation with an empty bucket: status %d, body %q", sent.status, sent.body)
	}
	for _, who := range []*person{adasPhone, mia} {
		if sent := a.call(t, who, http.MethodPost, clientErrorsPath, clientError()); sent.status != http.StatusNoContent {
			t.Errorf("another session of %s: status %d, body %q", who.name, sent.status, sent.body)
		}
	}

	first, second := &person{client: a.browser(t)}, &person{client: a.browser(t)}
	if sent := a.call(t, first, http.MethodPost, clientErrorsPath, clientError()); sent.status != http.StatusNoContent {
		t.Errorf("without a session: status %d, body %q", sent.status, sent.body)
	}
	if sent := a.call(t, second, http.MethodPost, clientErrorsPath, clientError()); !sent.failed(t, http.StatusTooManyRequests, "rate_limited") {
		t.Errorf("another browser without a session at the same address: status %d, body %q", sent.status, sent.body)
	}
	// Behind the proxies the installation names, the address is that of the browser.
	encoded, err := json.Marshal(clientError())
	if err != nil {
		t.Fatal(err)
	}
	header := a.writing()
	header["Content-Type"], header["X-Forwarded-For"] = "application/json", "203.0.113.7"
	if sent := a.request(t, second.client, http.MethodPost, clientErrorsPath, header, bytes.NewReader(encoded)); sent.status != http.StatusNoContent {
		t.Errorf("without a session from another address: status %d, body %q", sent.status, sent.body)
	}
	if uncaught, csp := a.reported(t, "uncaught"), a.reported(t, "csp"); uncaught != 5 || csp != 1 {
		t.Errorf("%d errors and %d violations counted, want 5 and 1", uncaught, csp)
	}
}

// The browser sends a violation without the header of the client and in the form of its standards.
func TestTheBrowserReportsViolationsOfThePolicy(t *testing.T) { //nolint:paralleltest // replaces the log of the process
	a := newApp(t)
	log := collectLog(t)
	browser := a.browser(t)
	send := func(contentType, body string) answer {
		return a.request(t, browser, http.MethodPost, cspReportsPath, map[string]string{"Content-Type": contentType}, strings.NewReader(body))
	}
	report := func(blocked string) string {
		return `{"type":"csp-violation","url":"https://app.nacho.example/s/clinic","body":{"documentURL":"https://app.nacho.example/s/clinic",
			"effectiveDirective":"img-src","blockedURL":"` + blocked + `","sample":"see you at the clinic"}}`
	}
	if sent := send("application/reports+json", "["+report("https://elsewhere.example/clinic.png")+","+report("data")+"]"); sent.status != http.StatusNoContent {
		t.Fatalf("two violations: status %d, body %q", sent.status, sent.body)
	}
	if got := a.reported(t, "csp"); got != 2 {
		t.Errorf("%d violations counted, want 2", got)
	}
	for name, refused := range map[string][2]string{
		"another type": {"text/plain", "[" + report("data") + "]"},
		"no violation": {"application/reports+json", "[]"},
		"too large":    {"application/reports+json", "[" + report(strings.Repeat("a", 65<<10)) + "]"},
	} {
		if sent := send(refused[0], refused[1]); !sent.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s: status %d, body %q", name, sent.status, sent.body)
		}
	}
	if got := a.reported(t, "csp"); got != 2 {
		t.Errorf("%d violations counted after what was refused, want still 2", got)
	}
	// Another site that names this route in its own policy: the browsers of its visitors send without asking first.
	for site, status := range map[string]int{
		"cross-site": http.StatusForbidden, "same-site": http.StatusForbidden, "none": http.StatusForbidden,
		"same-origin": http.StatusNoContent,
	} {
		sent := a.request(t, browser, http.MethodPost, cspReportsPath,
			map[string]string{"Content-Type": "application/csp-report", "Sec-Fetch-Site": site}, strings.NewReader(report("inline")))
		if sent.status != status {
			t.Errorf("a report from %s: status %d, body %q, want %d", site, sent.status, sent.body, status)
		}
	}
	if got := a.reported(t, "csp"); got != 3 {
		t.Errorf("%d violations counted, want 3: only that of the application's own page on top", got)
	}
	if strings.Contains(log.String(), "clinic") || !strings.Contains(log.String(), `"blocked":"https://elsewhere.example"`) {
		t.Errorf("log of the violations: %s", log)
	}
}
