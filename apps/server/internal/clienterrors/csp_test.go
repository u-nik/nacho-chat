package clienterrors

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"testing"
)

var own = []string{"https://app.nacho.example"}

// reports is what a browser with the Reporting API sends: with the address of the page, a sample and a line.
func reports(t *testing.T, directive, blockedURL, sourceFile string) []byte {
	t.Helper()
	raw, err := json.Marshal([]any{map[string]any{
		"type": "csp-violation", "age": 53531, "url": "https://app.nacho.example/s/clinic/c/0190a5c2", "user_agent": "Mozilla/5.0",
		"body": map[string]any{
			"documentURL": "https://app.nacho.example/s/clinic/c/0190a5c2", "referrer": "", "blockedURL": blockedURL,
			"effectiveDirective": directive, "originalPolicy": "default-src 'self'", "sourceFile": sourceFile,
			"sample": "see you at the clinic", "disposition": "enforce", "statusCode": 200, "lineNumber": 1, "columnNumber": 2,
		},
	}})
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestAViolationIsReducedToDirectiveAndOrigin(t *testing.T) {
	for blockedURL, want := range map[string]string{
		"https://elsewhere.example/clinic/picture.png?of=klaus#x": "https://elsewhere.example",
		"https://klaus:secret@Elsewhere.example:8443/a":           "https://elsewhere.example:8443",
		"http://elsewhere.example":                                "http://elsewhere.example",
		"wss://elsewhere.example/socket":                          "wss://elsewhere.example",
		"https://app.nacho.example/s/clinic":                      "self",
		"wss://app.nacho.example/ws":                              "self",
		"https://elsewhere.example:443/a.png":                     "https://elsewhere.example",
		"https://elsewhere.example:80/a.png":                      "https://elsewhere.example:80",
		"http://elsewhere.example:80/a.png":                       "http://elsewhere.example",
		"https://app.nacho.example:443/s/clinic":                  "self",
		"inline":                                                  "inline",
		"eval":                                                    "eval",
		"data":                                                    "data",
		"data:text/plain,see%20you%20at%20the%20clinic":           "data",
		"blob:https://app.nacho.example/0190a5c2":                 "blob",
		"nacho://app.nacho.example/s/clinic":                      "other",
		"see you at the clinic":                                   "other",
		"https://see you at the clinic/":                          "other",
		"https://[::1]/":                                          "other",
		"":                                                        "other",
	} {
		violations, err := ReadViolations("application/reports+json; charset=utf-8", reports(t, "img-src", blockedURL, "https://app.nacho.example/s/clinic"), own)
		if err != nil {
			t.Fatalf("%q: %v", blockedURL, err)
		}
		if want := []Violation{{Directive: "img-src", Blocked: want}}; !slices.Equal(violations, want) {
			t.Errorf("%q: %+v, want %+v", blockedURL, violations, want)
		}
	}
}

func TestTheOlderFormOfAViolation(t *testing.T) {
	for body, want := range map[string]Violation{
		`{"effective-directive":"script-src-elem","violated-directive":"script-src 'self'","blocked-uri":"https://elsewhere.example/a.js","document-uri":"https://app.nacho.example/s/clinic","script-sample":"clinic"}`: {"script-src-elem", "https://elsewhere.example"},
		`{"violated-directive":"img-src 'self' data:","blocked-uri":"https://elsewhere.example/a.png"}`:                                                                                                                  {"img-src", "https://elsewhere.example"},
	} {
		violations, err := ReadViolations("application/csp-report", fmt.Appendf(nil, `{"csp-report":%s}`, body), own)
		if err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(violations, []Violation{want}) {
			t.Errorf("%s: %+v, want %+v", body, violations, want)
		}
	}
}

// WebKit answers report-uri with a report of the Reporting API, by itself instead of in a list.
func TestASingleReportWithTheOlderType(t *testing.T) {
	var list []json.RawMessage
	if err := json.Unmarshal(reports(t, "img-src", "https://elsewhere.example:443/clinic.png", ""), &list); err != nil {
		t.Fatal(err)
	}
	violations, err := ReadViolations("application/csp-report", list[0], own)
	if want := []Violation{{"img-src", "https://elsewhere.example"}}; err != nil || !slices.Equal(violations, want) {
		t.Errorf("%+v, %v, want %+v", violations, err, want)
	}
}

func TestViolationsOfExtensionsAreNone(t *testing.T) {
	for _, addresses := range [][2]string{
		{"chrome-extension://abcdef/inject.js", "https://app.nacho.example/"},
		{"chrome-extension", ""},
		{"moz-extension://0190a5c2/x.css", ""},
		{"safari-web-extension://0190a5c2/x.css", ""},
		{"inline", "webkit-masked-url://hidden/"},
		{"inline", "chrome-extension"},
		{"https://elsewhere.example", "moz-extension://0190a5c2/content.js"},
	} {
		violations, err := ReadViolations("application/reports+json", reports(t, "script-src", addresses[0], addresses[1]), own)
		if err != nil || len(violations) != 0 {
			t.Errorf("%v: %+v, %v, want none", addresses, violations, err)
		}
	}
}

// A page can run into the same violation a thousand times, and into many: a request brings each once and few.
func TestARequestBringsEachViolationOnceAndAFew(t *testing.T) {
	var list []json.RawMessage
	add := func(directive, blockedURL string) {
		var one []json.RawMessage
		if err := json.Unmarshal(reports(t, directive, blockedURL, ""), &one); err != nil {
			t.Fatal(err)
		}
		list = append(list, one...)
	}
	for range 5 {
		add("img-src", "https://elsewhere.example/a.png")
	}
	raw, _ := json.Marshal(append(list, json.RawMessage(`{"type":"deprecation","body":{"id":"clinic"}}`)))
	violations, err := ReadViolations("application/reports+json", raw, own)
	if err != nil || len(violations) != 1 {
		t.Errorf("the same violation five times: %+v, %v, want one", violations, err)
	}
	for i := range 30 {
		add("img-src", fmt.Sprintf("https://%d.example", i))
	}
	raw, _ = json.Marshal(list)
	if violations, err := ReadViolations("application/reports+json", raw, own); err != nil || len(violations) != maxViolations {
		t.Errorf("31 violations: %d, %v, want %d", len(violations), err, maxViolations)
	}
}

func TestWhatIsNoViolationIsRefused(t *testing.T) {
	good := reports(t, "img-src", "https://elsewhere.example", "")
	for name, request := range map[string]struct {
		contentType string
		body        []byte
	}{
		"JSON without the type of a report": {"application/json", good},
		"no type":                           {"", good},
		"no JSON":                           {"application/reports+json", []byte("see you at the clinic")},
		"a report without its body":         {"application/reports+json", []byte(`{"type":"csp-violation"}`)},
		"a text instead of a report":        {"application/reports+json", []byte(`"see you at the clinic"`)},
		"an empty list":                     {"application/reports+json", []byte(`[]`)},
		"only reports of other kinds":       {"application/reports+json", []byte(`[{"type":"deprecation","body":{"id":"clinic"}}]`)},
		"a directive that is none":          {"application/reports+json", reports(t, "see you at the clinic", "inline", "")},
		"the older form without its object": {"application/csp-report", []byte(`{"directive":"img-src"}`)},
		"the older form without directive":  {"application/csp-report", []byte(`{"csp-report":{"blocked-uri":"inline"}}`)},
	} {
		if violations, err := ReadViolations(request.contentType, request.body, own); !errors.Is(err, ErrForm) {
			t.Errorf("%s: %+v, %v, want ErrForm", name, violations, err)
		}
	}
}
