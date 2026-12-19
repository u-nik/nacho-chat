package workflows

import (
	"errors"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
)

func call(n byte, rest string) string {
	return `{"id":"` + id(n).String() + `","type":"web_request"` + rest + `}`
}

// A draft may leave out the address, the keys of its fields and the names of its outputs; what it has must be in shape.
func TestADraftWebRequestMayBeIncomplete(t *testing.T) {
	for name, test := range map[string]struct {
		steps []string
		want  []string
	}{
		"nothing":                 {[]string{call(1, "")}, nil},
		"an empty field":          {[]string{call(1, `,"data":[{"key":"","text":""}]`)}, nil},
		"an empty output":         {[]string{call(1, `,"outputs":[""]`)}, nil},
		"outputs without key":     {[]string{call(1, `,"outputs":["ticket"]`)}, nil},
		"an unknown placeholder":  {[]string{call(1, `,"data":[{"key":"who","text":"{{nobody}}"}]`)}, nil},
		"not http":                {[]string{call(1, `,"url":"ftp://example.com/x"`)}, []string{"steps[0].url: invalid"}},
		"no host":                 {[]string{call(1, `,"url":"https:///x"`)}, []string{"steps[0].url: invalid"}},
		"credentials":             {[]string{call(1, `,"url":"https://user:pass@example.com/x"`)}, []string{"steps[0].url: invalid"}},
		"a fragment":              {[]string{call(1, `,"url":"https://example.com/x#part"`)}, []string{"steps[0].url: invalid"}},
		"a relative address":      {[]string{call(1, `,"url":"/hook"`)}, []string{"steps[0].url: invalid"}},
		"an address too long":     {[]string{call(1, `,"url":"https://example.com/`+strings.Repeat("a", MaxWebRequestURLLength)+`"`)}, []string{"steps[0].url: too_long"}},
		"a key in upper case":     {[]string{call(1, `,"key":"Ticket"`)}, []string{"steps[0].key: invalid"}},
		"a key with a dot":        {[]string{call(1, `,"key":"a.b"`)}, []string{"steps[0].key: invalid"}},
		"a key too long":          {[]string{call(1, `,"key":"`+strings.Repeat("a", MaxStepKeyLength+1)+`"`)}, []string{"steps[0].key: too_long"}},
		"the same key twice":      {[]string{call(1, `,"key":"ticket"`), call(2, `,"key":"ticket"`)}, []string{"steps[1].key: invalid"}},
		"a field key with spaces": {[]string{call(1, `,"data":[{"key":"a b","text":""}]`)}, []string{"steps[0].data[0].key: invalid"}},
		"a field key with a digit first": {
			[]string{call(1, `,"data":[{"key":"1a","text":""}]`)}, []string{"steps[0].data[0].key: invalid"},
		},
		"the same field key twice": {
			[]string{call(1, `,"data":[{"key":"a","text":""},{"key":"a","text":""}]`)}, []string{"steps[0].data[1].key: invalid"},
		},
		"a field key too long": {
			[]string{call(1, `,"data":[{"key":"`+strings.Repeat("a", MaxWebRequestDataKeyLength+1)+`","text":""}]`)}, []string{"steps[0].data[0].key: too_long"},
		},
		"a text too long": {
			[]string{call(1, `,"data":[{"key":"a","text":"`+strings.Repeat("a", MaxWebRequestTextLength+1)+`"}]`)}, []string{"steps[0].data[0].text: too_long"},
		},
		"a control character":     {[]string{call(1, `,"data":[{"key":"a","text":"a\u0007b"}]`)}, []string{"steps[0].data[0].text: invalid"}},
		"too many fields":         {[]string{call(1, `,"data":[`+repeated(`{"key":"","text":""}`, MaxWebRequestDataKeys+1)+`]`)}, []string{"steps[0].data: too_long"}},
		"an output in upper case": {[]string{call(1, `,"key":"t","outputs":["Id"]`)}, []string{"steps[0].outputs[0]: invalid"}},
		"the same output twice":   {[]string{call(1, `,"key":"t","outputs":["id","id"]`)}, []string{"steps[0].outputs[1]: invalid"}},
		"an output too long": {
			[]string{call(1, `,"key":"t","outputs":["`+strings.Repeat("a", MaxWebRequestOutputNameLen+1)+`"]`)}, []string{"steps[0].outputs[0]: too_long"},
		},
		"too many outputs": {[]string{call(1, `,"key":"t","outputs":[`+repeated(`""`, MaxWebRequestOutputs+1)+`]`)}, []string{"steps[0].outputs: too_long"}},
	} {
		if _, got := read(t, false, manual, test.steps...); !slices.Equal(got, test.want) {
			t.Errorf("%s: fields %q, want %q", name, got, test.want)
		}
	}
}

func repeated(item string, n int) string {
	items := make([]string, n)
	for i := range items {
		items[i] = item
	}
	return strings.Join(items, ",")
}

// A workflow that runs has the address of every call, the key of every field and the name of every output, and a key
// once it has outputs. A field names only variables that are available before the step.
func TestAWebRequestThatRunsIsComplete(t *testing.T) {
	address := `,"url":"https://example.com/hook"`
	for name, test := range map[string]struct {
		steps []string
		want  []string
	}{
		"complete": {[]string{call(1, address+`,"data":[{"key":"who","text":"{{trigger.member}}"}]`)}, nil},
		"outputs with their key": {
			[]string{call(1, address+`,"key":"ticket","outputs":["id"]`), send(2, `,"text":"Ticket {{steps.ticket.id}}","to":{"kind":"run_channel"}`)}, nil,
		},
		"the outputs of an earlier call in a field": {
			[]string{call(1, address+`,"key":"a","outputs":["id"]`), call(2, address+`,"data":[{"key":"x","text":"{{steps.a.id}}"}]`)}, nil,
		},
		"no address":   {[]string{call(1, "")}, []string{"steps[0].url: required"}},
		"no field key": {[]string{call(1, address+`,"data":[{"key":" ","text":"a"}]`)}, []string{"steps[0].data[0].key: required"}},
		"an empty text": {
			[]string{call(1, address+`,"data":[{"key":"a","text":""}]`)}, nil,
		},
		"an empty output":     {[]string{call(1, address+`,"key":"t","outputs":[" "]`)}, []string{"steps[0].outputs[0]: required"}},
		"outputs without key": {[]string{call(1, address+`,"outputs":["id"]`)}, []string{"steps[0].key: required"}},
		"an unknown placeholder": {
			[]string{call(1, address+`,"data":[{"key":"a","text":"{{nobody}}"}]`)}, []string{"steps[0].data[0].text: invalid"},
		},
		"its own outputs": {
			[]string{call(1, address+`,"key":"t","outputs":["id"],"data":[{"key":"a","text":"{{steps.t.id}}"}]`)}, []string{"steps[0].data[0].text: invalid"},
		},
		"the outputs of a later call": {
			[]string{send(1, `,"text":"{{steps.t.id}}","to":{"kind":"run_channel"}`), call(2, address+`,"key":"t","outputs":["id"]`)}, []string{"steps[0].text: invalid"},
		},
		"an output as the recipient": {
			[]string{call(1, address+`,"key":"t","outputs":["who"]`), send(2, `,"text":"Hi","to":{"kind":"variable","variable":"steps.t.who"}`)},
			[]string{"steps[1].to.variable: invalid"},
		},
		// An output is text for the steps that wait, compare, react and add too.
		"an output in a condition": {
			[]string{call(1, address+`,"key":"t","outputs":["status"]`), condition(2, `{"variable":"steps.t.status","operator":"equals","value":"open"}`)}, nil,
		},
		"an output in a condition before the call": {
			[]string{condition(1, `{"variable":"steps.t.status","operator":"is_empty"}`), call(2, address+`,"key":"t","outputs":["status"]`)},
			[]string{"steps[0].conditions[0].variable: invalid"},
		},
		"an output as whom a step adds": {
			[]string{call(1, address+`,"key":"t","outputs":["who"]`), adding(2, `,"member":{"kind":"variable","variable":"steps.t.who"},"channel":{"kind":"run_channel"}`)},
			[]string{"steps[1].member.variable: invalid"},
		},
	} {
		if _, got := read(t, true, manual, test.steps...); !slices.Equal(got, test.want) {
			t.Errorf("%s: fields %q, want %q", name, got, test.want)
		}
	}
}

// A workflow has at most MaxWebRequestStepsPerWorkflow web request steps, a draft too.
func TestAWorkflowCallsAtMostFiveTimes(t *testing.T) {
	steps := make([]string, MaxWebRequestStepsPerWorkflow)
	for i := range steps {
		steps[i] = call(byte(i+1), "")
	}
	if _, got := read(t, false, manual, steps...); got != nil {
		t.Errorf("%d calls: fields %q", len(steps), got)
	}
	for _, more := range [][]string{append(slices.Clone(steps), call(100, "")), append(slices.Clone(steps), call(100, ""), call(101, ""))} {
		if _, got := read(t, false, manual, more...); !slices.Equal(got, []string{"steps: too_long"}) {
			t.Errorf("%d calls: fields %q, want steps: too_long once", len(more), got)
		}
	}
}

type refusingGuard struct{ refused string }

func (g refusingGuard) Allowed(address *url.URL) error {
	if address.Hostname() == g.refused {
		return errors.New("refused")
	}
	return nil
}

// An address the guard refuses, such as one inside the cluster, is not allowed, in a draft too.
func TestTheGuardChecksTheAddressOfACall(t *testing.T) {
	for _, complete := range []bool{false, true} {
		for address, want := range map[string][]string{
			"https://example.com/hook": nil,
			"http://internal.local/x":  {"steps[0].url: not_allowed"},
		} {
			_, got := readWith(t, complete, refusingGuard{"internal.local"}, manual, call(1, `,"url":"`+address+`"`))
			if !slices.Equal(got, want) {
				t.Errorf("complete %v, %s: fields %q, want %q", complete, address, got, want)
			}
		}
	}
}

// What is stored is what was checked: the address and the names trimmed, every list there, also empty.
func TestAWebRequestIsStoredAsItWasChecked(t *testing.T) {
	made, problems := read(t, true, manual, call(1, `,"key":" ticket ","url":" https://example.com/hook ","data":[{"key":" who ","text":"  {{trigger.member}}\r\n"}],"outputs":[" id "],"extra":1`), call(2, `,"url":"https://example.com/b"`))
	if problems != nil {
		t.Fatalf("fields %q", problems)
	}
	_, stored, err := made.stored()
	if err != nil {
		t.Fatal(err)
	}
	want := `[` + call(1, `,"key":"ticket","url":"https://example.com/hook","data":[{"key":"who","text":"  {{trigger.member}}"}],"outputs":["id"]`) + `,` +
		call(2, `,"key":"","url":"https://example.com/b","data":[],"outputs":[]`) + `]`
	if !sameJSON(stored, []byte(want)) {
		t.Errorf("stored steps = %s, want %s", stored, want)
	}
	again, err := readStored([]byte(manual), stored)
	if err != nil || len(again.steps) != 2 || again.steps[0].request.key != "ticket" || !slices.Equal(again.steps[0].request.outputs, []string{"id"}) {
		t.Errorf("read back: %+v, %v", again, err)
	}
}

// The channel list names every host a workflow calls, each once, and whether a call sends the text of a message,
// also for steps stored next to one that only a later release knows.
func TestWhatAWorkflowSendsOut(t *testing.T) {
	stored := `[` + call(1, `,"url":"https://Hooks.Example.com/a"`) + `,{"id":"` + id(2).String() + `","type":"branch"},` +
		call(3, `,"url":"https://hooks.example.com/b","data":[{"key":"m","text":"said: {{ trigger.message.text }}"}]`) + `,` +
		call(4, `,"url":"http://other.example.org:8080/c"`) + `,` + call(5, `,"url":""`) + `,` +
		call(6, `,"url":"https://hooks.example.com./d"`) + `,` + call(7, `,"url":"https://Bücher.example/e"`) + `,` +
		call(8, `,"url":"https://[2606:4700:4700:0:0:0:0:1111]/f"`) + `,` + call(9, `,"url":"https://[2606:4700:4700::1111]:8443/g"`) + `,` +
		call(10, `,"url":"http://[::FFFF:10.0.0.1]/h"`) + `]`
	found := requestsOf([]byte(stored))
	// As the guard connects: a final dot is the same host, and a name outside ASCII shows in its ASCII form. An IPv6
	// address has one spelling, the one the web client reads from it as well.
	if got := hostsCalled(found); !slices.Equal(got, []string{"hooks.example.com", "other.example.org", "xn--bcher-kva.example", "2606:4700:4700::1111", "::ffff:a00:1"}) {
		t.Errorf("hosts = %q", got)
	}
	if !sendsMessageText(found) {
		t.Error("the text of a message goes out unsaid")
	}
	if got := hostsCalled(nil); got == nil || len(got) != 0 {
		t.Errorf("hosts without calls = %#v, want an empty list", got)
	}
	plainOnly := requestsOf([]byte(`[` + call(1, `,"url":"https://a.example","data":[{"key":"m","text":"{{trigger.member}} \\{{trigger.message.text}}"}]`) + `]`))
	if sendsMessageText(plainOnly) {
		t.Error("an escaped placeholder sends the text of a message")
	}
	if requestsOf([]byte(`{`)) != nil {
		t.Error("broken steps call somebody")
	}
}

// A field of a call holds its values as they are: a member and a channel as their ID, a time in RFC 3339 in UTC, a
// text without escaping.
func TestTheDataOfACallHoldsTheValuesAsTheyAre(t *testing.T) {
	values := map[string]value{
		"trigger.member":  {Type: typeMember, Value: ada},
		"trigger.channel": {Type: typeChannel, Value: general},
		"trigger.time":    {Type: typeTime, Value: "2026-12-14T08:30:00.123456+01:00"},
		"steps.t.text":    {Type: typeText, Value: "<@channel> said {{x}}"},
	}
	got, ok := renderData(`{{trigger.member}}|{{trigger.channel}}|{{trigger.time}}|{{steps.t.text}}|\{{trigger.member}}`, values)
	want := ada + "|" + general + "|2026-12-14T07:30:00Z|<@channel> said {{x}}|{{trigger.member}}"
	if !ok || got != want {
		t.Errorf("renderData = %q, %v; want %q", got, ok, want)
	}
	if _, ok := renderData("{{trigger.message.text}}", values); ok {
		t.Error("a variable the run does not have fills its placeholder")
	}
	long, ok := renderData("ä{{steps.t.text}}", map[string]value{"steps.t.text": {Type: typeText, Value: strings.Repeat("ö", MaxWebRequestTextLength)}})
	if !ok || len([]rune(long)) != MaxWebRequestTextLength || !strings.HasPrefix(long, "äö") {
		t.Errorf("a long value is %d characters, want %d", len([]rune(long)), MaxWebRequestTextLength)
	}
	// A field that repeats a long text is cut while it is written, and a placeholder after the cut is still checked.
	repeated := strings.Repeat("{{steps.t.text}}", 100)
	big := map[string]value{"steps.t.text": {Type: typeText, Value: strings.Repeat("x", 10000)}}
	if got, ok := renderData(repeated, big); !ok || len(got) != MaxWebRequestTextLength {
		t.Errorf("a repeated long text is %d characters, %v; want %d", len(got), ok, MaxWebRequestTextLength)
	}
	if _, ok := renderData(repeated+"{{steps.t.missing}}", big); ok {
		t.Error("a placeholder after the cut goes unchecked")
	}
}

// The outputs are read from a JSON object: a string, a number or a boolean as text, anything else and a key that is
// missing as an empty text, so that every output a later step names is there.
func TestTheOutputsOfACall(t *testing.T) {
	request := webRequest{key: "t", outputs: []string{"s", "n", "b", "o", "l", "z", "missing", "bad", "long"}}
	body := `{"s":"a\u0000b\nc\td\u001b","n":12.50,"b":true,"o":{"x":1},"l":[1],"z":null,"bad":"x","long":"` + strings.Repeat("x", MaxWebRequestTextLength+5) + `","other":"y"}`
	got := outputs(request, []byte(body))
	want := map[string]string{
		"steps.t.s": "ab\nc\td", "steps.t.n": "12.50", "steps.t.b": "true", "steps.t.o": "", "steps.t.l": "", "steps.t.z": "",
		"steps.t.missing": "", "steps.t.bad": "x", "steps.t.long": strings.Repeat("x", MaxWebRequestTextLength),
	}
	if len(got) != len(want) {
		t.Errorf("outputs = %v, want %d of them", got, len(want))
	}
	for name, text := range want {
		if held, ok := got[name]; !ok || held.Type != typeText || held.Value != text {
			t.Errorf("%s = %+v (%v), want the text %q", name, held, ok, text)
		}
	}
	for _, answer := range []string{"", "not json", `["s"]`, `"s"`} {
		empty := outputs(webRequest{key: "t", outputs: []string{"s"}}, []byte(answer))
		if held, ok := empty["steps.t.s"]; !ok || held.Value != "" {
			t.Errorf("answer %q: outputs = %v, want an empty steps.t.s", answer, empty)
		}
	}
	if got := outputs(webRequest{outputs: []string{"s"}}, []byte(`{"s":"x"}`)); len(got) != 0 {
		t.Errorf("a step without key provides %v", got)
	}
}

// A call that fails waits before it comes again: 10, 20 and 30 seconds, about a minute in all.
func TestTheRetriesOfACall(t *testing.T) {
	now := time.Date(2026, 12, 16, 9, 0, 0, 0, time.UTC)
	worker := NewRequestWorker(&Service{now: func() time.Time { return now }})
	for attempt, want := range map[int]time.Duration{1: 10 * time.Second, 2: 20 * time.Second, 3: 30 * time.Second, 4: 30 * time.Second, 0: 10 * time.Second} {
		job := &river.Job[RequestArgs]{JobRow: &rivertype.JobRow{Attempt: attempt}}
		if got := worker.NextRetry(job).Sub(now); got != want {
			t.Errorf("after attempt %s the call waits %v, want %v", strconv.Itoa(attempt), got, want)
		}
	}
	if (RequestArgs{}).InsertOpts().MaxAttempts != len(requestRetries)+1 {
		t.Error("the attempts and the pauses between them do not match")
	}
}
