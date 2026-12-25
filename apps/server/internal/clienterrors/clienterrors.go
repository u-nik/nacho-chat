// Package clienterrors takes what the web client reports of its errors (docs/specification.md 4.4): it checks a
// report against a small, fixed form, reduces what a browser says about its content security policy to the same, and
// writes one log line and counts for each. Nothing here is text a person wrote, a name or an address: a report that
// does not fit is refused as a whole, never cut to size.
package clienterrors

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"regexp"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/buildinfo"
	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
)

// The kinds of a report: thrown without anybody catching it, a promise rejected the same way, caught while React
// rendered, and a violation of the content security policy, which the browser reports by itself.
const (
	kindUncaught  = "uncaught"
	kindRejection = "rejection"
	kindRender    = "render"
	kindCSP       = "csp"
)

// otherBuild is the label for every build but the one of this pod: whoever sends reports makes up builds at will, and
// a label must not grow with them.
const otherBuild = "other"

// MaxFrames bounds the stack of a report, maxRoute the pattern of its route in characters.
const (
	MaxFrames = 30
	maxRoute  = 128
)

// The forms of what a report carries, as the API description has them (ClientErrorReport); a test compares both. They
// are what keeps text out: a stack names places in files of a build, a route is the pattern and not the address.
var (
	buildForm = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)
	nameForm  = regexp.MustCompile(`^[A-Za-z_$][A-Za-z0-9_$]{0,63}$`)
	frameForm = regexp.MustCompile(`^(document|assets/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}-[A-Za-z0-9_-]{8}\.js):[0-9]{1,7}:[0-9]{1,7}$`)
	routeForm = regexp.MustCompile(`^(/(\$[A-Za-z]+|[a-z]+(-[a-z]+)*))*/?$`)
)

// Report is an error of the web client, reduced to what says where it is and nothing about whom it met.
type Report struct {
	Build string `json:"build"`
	Kind  string `json:"kind"`
	// Name is the name of the error, such as TypeError; its message is left out, it can quote content.
	Name string `json:"name"`
	// Stack are places in the files of the build, the innermost first: file:line:column.
	Stack []string `json:"stack"`
	// Route is the pattern of the route, such as /s/$slug/c/$conversationId; empty before the client knows it.
	Route string `json:"route"`
}

// ErrForm means a report that does not fit: an unknown field, a missing one, or a value of another form.
var ErrForm = errors.New("not a report of an error in the web client")

// Read takes a report apart. It says nothing about what does not fit: the value could be content.
func Read(raw []byte) (Report, error) {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	var report Report
	if err := decoder.Decode(&report); err != nil {
		return Report{}, ErrForm
	}
	if _, err := decoder.Token(); !errors.Is(err, io.EOF) {
		return Report{}, ErrForm
	}
	if !report.fits() {
		return Report{}, ErrForm
	}
	return report, nil
}

func (r Report) fits() bool {
	switch r.Kind {
	case kindUncaught, kindRejection, kindRender:
	default:
		return false
	}
	if !buildForm.MatchString(r.Build) || !nameForm.MatchString(r.Name) || r.Stack == nil || len(r.Stack) > MaxFrames {
		return false
	}
	for _, frame := range r.Stack {
		if !frameForm.MatchString(frame) {
			return false
		}
	}
	return len(r.Route) <= maxRoute && routeForm.MatchString(r.Route)
}

// Log writes the reports to the log of the pod and counts them. It is a prometheus.Collector.
type Log struct {
	errors *prometheus.CounterVec
}

func NewLog() *Log {
	log := &Log{errors: prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "nacho_client_errors_total",
		Help: "Errors the web client reported to this pod, by the build of the client and kind; every build but the pod's own counts as other.",
	}, []string{"build", "kind"})}
	// Every series from the start: a rate over a counter that appears late misses its first increase.
	for _, build := range []string{buildinfo.Build, otherBuild} {
		for _, kind := range []string{kindUncaught, kindRejection, kindRender, kindCSP} {
			log.errors.WithLabelValues(build, kind)
		}
	}
	return log
}

func (l *Log) Describe(ch chan<- *prometheus.Desc) { l.errors.Describe(ch) }

func (l *Log) Collect(ch chan<- prometheus.Metric) { l.errors.Collect(ch) }

// Take notes a report. userAgent is the header of the request that brought it, of which only the browser and its
// version stay. The line names no account, no session and no address, and the access log of the same request has none
// either. It says clientBuild because every line of the log already has the build of the pod.
func (l *Log) Take(ctx context.Context, report Report, userAgent string) {
	l.count(report.Build, report.Kind)
	slog.WarnContext(ctx, "error in the web client", "requestId", httpx.RequestID(ctx), "clientBuild", report.Build,
		"kind", report.Kind, "name", report.Name, "stack", report.Stack, "route", report.Route,
		"browser", Browser(userAgent))
}

// TakeViolation notes a violation of the content security policy in a document of build.
func (l *Log) TakeViolation(ctx context.Context, build string, violation Violation, userAgent string) {
	if !buildForm.MatchString(build) {
		build = otherBuild
	}
	l.count(build, kindCSP)
	slog.WarnContext(ctx, "error in the web client", "requestId", httpx.RequestID(ctx), "clientBuild", build,
		"kind", kindCSP, "directive", violation.Directive, "blocked", violation.Blocked, "browser", Browser(userAgent))
}

func (l *Log) count(build, kind string) {
	if build != buildinfo.Build {
		build = otherBuild
	}
	l.errors.WithLabelValues(build, kind).Inc()
}
