package clienterrors

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/prometheus/client_golang/prometheus/testutil"
	"go.yaml.in/yaml/v3"
)

func valid() map[string]any {
	return map[string]any{
		"build": "dev", "kind": "render", "name": "TypeError", "route": "/s/$slug/c/$conversationId",
		"stack": []string{"assets/index-BxYz12-_.js:12:3456", "document:20:5"},
	}
}

func read(t *testing.T, report any) (Report, error) {
	t.Helper()
	raw, err := json.Marshal(report)
	if err != nil {
		t.Fatal(err)
	}
	return Read(raw)
}

func TestAReportOfTheClientIsRead(t *testing.T) {
	report, err := read(t, valid())
	if err != nil {
		t.Fatal(err)
	}
	want := Report{
		Build: "dev", Kind: "render", Name: "TypeError", Route: "/s/$slug/c/$conversationId",
		Stack: []string{"assets/index-BxYz12-_.js:12:3456", "document:20:5"},
	}
	if report.Build != want.Build || report.Kind != want.Kind || report.Name != want.Name || report.Route != want.Route || !slices.Equal(report.Stack, want.Stack) {
		t.Errorf("read %+v, want %+v", report, want)
	}
	// Before the client knows its route, and of an error without a usable stack.
	early := valid()
	delete(early, "route")
	early["stack"] = []string{}
	if _, err := read(t, early); err != nil {
		t.Errorf("a report without route and frames: %v", err)
	}
}

// Whatever could carry text, a name or an address does not get in: the report is refused, not cut to size.
func TestAReportThatDoesNotFitIsRefused(t *testing.T) {
	for name, change := range map[string]func(map[string]any){
		"an unknown field":           func(r map[string]any) { r["message"] = "cannot send «see you at the clinic»" },
		"no build":                   func(r map[string]any) { delete(r, "build") },
		"a build with spaces":        func(r map[string]any) { r["build"] = "see you at the clinic" },
		"an unknown kind":            func(r map[string]any) { r["kind"] = "clinic" },
		"the kind of a CSP report":   func(r map[string]any) { r["kind"] = "csp" },
		"no name":                    func(r map[string]any) { delete(r, "name") },
		"a name with its message":    func(r map[string]any) { r["name"] = "TypeError: clinic" },
		"a name that is too long":    func(r map[string]any) { r["name"] = strings.Repeat("a", 65) },
		"no stack":                   func(r map[string]any) { delete(r, "stack") },
		"a stack as text":            func(r map[string]any) { r["stack"] = "assets/index-BxYz12-_.js:12:3456" },
		"too many frames":            func(r map[string]any) { r["stack"] = slices.Repeat([]string{"document:1:1"}, MaxFrames+1) },
		"a frame of another origin":  func(r map[string]any) { r["stack"] = []string{"https://elsewhere.example/a.js:1:1"} },
		"a frame with an address":    func(r map[string]any) { r["stack"] = []string{"/s/clinic/c/general:1:1"} },
		"a frame with a function":    func(r map[string]any) { r["stack"] = []string{"clinic@assets/index-BxYz12-_.js:1:1"} },
		"a frame on two lines":       func(r map[string]any) { r["stack"] = []string{"document:1:1\nclinic"} },
		"a route with an ID":         func(r map[string]any) { r["route"] = "/s/$slug/c/0190a5c2-7b1e-7000-8000-000000000001" },
		"a route with a query":       func(r map[string]any) { r["route"] = "/s/$slug/search?q=clinic" },
		"a route with a fragment":    func(r map[string]any) { r["route"] = "/reset-password#secret" },
		"a route with a capital":     func(r map[string]any) { r["route"] = "/s/Clinic" },
		"a route that never ends":    func(r map[string]any) { r["route"] = strings.Repeat("/s", 65) },
		"a route with an empty part": func(r map[string]any) { r["route"] = "//" },
	} {
		report := valid()
		change(report)
		if _, err := read(t, report); !errors.Is(err, ErrForm) {
			t.Errorf("%s: %v, want ErrForm", name, err)
		}
	}
	for _, raw := range []string{"", "null", "[]", "{", `"text"`, `{}`, `{"build":"dev"} {}`} {
		if _, err := Read([]byte(raw)); !errors.Is(err, ErrForm) {
			t.Errorf("%q: %v, want ErrForm", raw, err)
		}
	}
}

func TestReportsAreCountedByBuildAndKind(t *testing.T) {
	log := NewLog()
	if got := testutil.CollectAndCount(log); got != 8 {
		t.Errorf("%d series before the first report, want every one of 2 builds and 4 kinds", got)
	}
	ctx := context.Background()
	log.Take(ctx, Report{Build: "dev", Kind: "uncaught"}, "")
	// Made-up builds share one label.
	for _, build := range []string{"0.1.0", "0.2.0", "made-up"} {
		log.Take(ctx, Report{Build: build, Kind: "uncaught"}, "")
	}
	log.TakeViolation(ctx, "dev", Violation{Directive: "img-src"}, "")
	log.TakeViolation(ctx, "see you at the clinic", Violation{Directive: "img-src"}, "")
	for _, want := range []struct {
		build, kind string
		count       float64
	}{{"dev", "uncaught", 1}, {"other", "uncaught", 3}, {"dev", "csp", 1}, {"other", "csp", 1}, {"dev", "render", 0}} {
		if got := testutil.ToFloat64(log.errors.WithLabelValues(want.build, want.kind)); got != want.count {
			t.Errorf("%s of %s: %v, want %v", want.kind, want.build, got, want.count)
		}
	}
	if got := testutil.CollectAndCount(log); got != 8 {
		t.Errorf("%d series after reports of made-up builds, want still 8", got)
	}
}

// One line per report, with exactly these fields.
func TestAReportIsOneLineInTheLog(t *testing.T) {
	var out bytes.Buffer
	before := slog.Default()
	// As cmd/nacho sets it up: the build of the pod is in every line.
	slog.SetDefault(slog.New(slog.NewJSONHandler(&out, nil)).With("build", "pod"))
	defer slog.SetDefault(before)

	log := NewLog()
	report, err := read(t, valid())
	if err != nil {
		t.Fatal(err)
	}
	const firefox = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0"
	log.Take(context.Background(), report, firefox)
	log.TakeViolation(context.Background(), "a build of the clinic", Violation{Directive: "img-src", Blocked: "https://elsewhere.example"}, firefox)

	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	want := []map[string]any{
		{
			"level": "WARN", "msg": "error in the web client", "requestId": "", "build": "pod", "clientBuild": "dev", "kind": "render",
			"name": "TypeError", "stack": []any{"assets/index-BxYz12-_.js:12:3456", "document:20:5"}, "route": "/s/$slug/c/$conversationId", "browser": "firefox 140",
		},
		{
			"level": "WARN", "msg": "error in the web client", "requestId": "", "build": "pod", "clientBuild": "other", "kind": "csp",
			"directive": "img-src", "blocked": "https://elsewhere.example", "browser": "firefox 140",
		},
	}
	if len(lines) != len(want) {
		t.Fatalf("%d lines, want %d: %s", len(lines), len(want), out.String())
	}
	for i, line := range lines {
		var got map[string]any
		if err := json.Unmarshal([]byte(line), &got); err != nil {
			t.Fatal(err)
		}
		delete(got, "time")
		wanted, _ := json.Marshal(want[i])
		written, _ := json.Marshal(got)
		if !bytes.Equal(wanted, written) {
			t.Errorf("line %d is %s, want %s", i, written, wanted)
		}
	}
}

func TestBrowser(t *testing.T) {
	for userAgent, want := range map[string]string{
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36":                                "chrome 143",
		"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/143.0.7499.4 Safari/537.36":                               "chrome 143",
		"Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36":                                "chrome 143",
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0":                  "edge 143",
		"Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36 EdgA/143.0.0.0":                 "edge 143",
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 OPR/125.0.0.0":                  "opera 125",
		"Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36":            "samsung 29",
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0":                                                           "firefox 146",
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15":                          "safari 26",
		"Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1":        "ios 18",
		"Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.7499.38 Mobile/15E148 Safari/604.1": "ios 18",
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)":                                                       "webkit 605",
		"Mozilla/5.0 (iPhone)":                   "ios",
		"see you at the clinic":                  "other",
		"":                                       "other",
		"Firefox/99999999 see you at the clinic": "firefox 9999",
		"Mozilla/5.0 (compatible; klaus@clinic.example/12)": "other",
	} {
		if got := Browser(userAgent); got != want {
			t.Errorf("%q: %q, want %q", userAgent, got, want)
		}
	}
}

// The web client checks its reports against the description; what it lets through, the server takes.
func TestTheFormsAreThoseOfTheDescription(t *testing.T) {
	raw, err := os.ReadFile("../../openapi/openapi.yaml")
	if err != nil {
		t.Fatal(err)
	}
	type property struct {
		Pattern   string   `yaml:"pattern"`
		MaxItems  int      `yaml:"maxItems"`
		MaxLength int      `yaml:"maxLength"`
		Enum      []string `yaml:"enum"`
		Items     struct {
			Pattern string `yaml:"pattern"`
		} `yaml:"items"`
	}
	var doc struct {
		Components struct {
			Schemas struct {
				Report struct {
					Properties map[string]property `yaml:"properties"`
					Required   []string            `yaml:"required"`
				} `yaml:"ClientErrorReport"`
			} `yaml:"schemas"`
		} `yaml:"components"`
	}
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	described := doc.Components.Schemas.Report.Properties
	for name, form := range map[string][2]string{
		"build": {described["build"].Pattern, buildForm.String()},
		"name":  {described["name"].Pattern, nameForm.String()},
		"stack": {described["stack"].Items.Pattern, frameForm.String()},
		"route": {described["route"].Pattern, routeForm.String()},
	} {
		if form[0] != form[1] {
			t.Errorf("%s: the description says %s, the code %s", name, form[0], form[1])
		}
	}
	if described["stack"].MaxItems != MaxFrames || described["route"].MaxLength != maxRoute {
		t.Errorf("limits of the description: %d frames, a route of %d; in the code %d and %d",
			described["stack"].MaxItems, described["route"].MaxLength, MaxFrames, maxRoute)
	}
	if want := []string{kindUncaught, kindRejection, kindRender}; !slices.Equal(described["kind"].Enum, want) {
		t.Errorf("kinds of the description: %v, in the code %v", described["kind"].Enum, want)
	}
	if len(described) != 5 || !slices.Equal(doc.Components.Schemas.Report.Required, []string{"build", "kind", "name", "stack"}) {
		t.Errorf("the description has the fields %v and requires %v", described, doc.Components.Schemas.Report.Required)
	}
}
