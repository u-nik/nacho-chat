package workflows

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
)

const (
	ada     = "0190aaaa-0000-7000-8000-000000000001"
	general = "0190bbbb-0000-7000-8000-000000000002"
)

func TestPlaceholdersOfAText(t *testing.T) {
	for text, want := range map[string][]string{
		"":                   nil,
		"no placeholder":     nil,
		"{{trigger.member}}": {"trigger.member"},
		"Hi {{ trigger.member }}, hi {{trigger.member}}": {"trigger.member"},
		"{{a}}{{b}} and {{a}}":                           {"a", "b"},
		// An escaped pair of braces is text, and so are braces that never close or close on another line.
		`\{{trigger.member}}`:  nil,
		"{{trigger.member":     nil,
		"{{trigger\n.member}}": nil,
		"{{}}":                 {""},
		"{ {a} }":              nil,
	} {
		if got := placeholders(text); !slices.Equal(got, want) {
			t.Errorf("placeholders(%q) = %q, want %q", text, got, want)
		}
	}
}

func TestRenderFillsEachTypeItsOwnWay(t *testing.T) {
	berlin, err := time.LoadLocation("Europe/Berlin")
	if err != nil {
		t.Fatal(err)
	}
	values := map[string]value{
		"trigger.member":  {Type: typeMember, Value: ada},
		"trigger.channel": {Type: typeChannel, Value: general},
		"trigger.time":    {Type: typeTime, Value: "2026-12-14T08:30:00.123456Z"},
		"workflow.name":   {Type: typeText, Value: "Welcome"},
	}
	text := `{{trigger.member}} in {{trigger.channel}} at {{trigger.time}}: {{workflow.name}}, \{{trigger.member}}`
	want := "<@" + ada + "> in <#" + general + "> at 2026-12-14 09:30 CET: Welcome, {{trigger.member}}"
	if got, failure := render(text, values, berlin); failure != "" || got != want {
		t.Errorf("render = %q, %q; want %q", got, failure, want)
	}
	if got, failure := render("{{trigger.time}}", values, time.UTC); failure != "" || got != "2026-12-14 08:30 UTC" {
		t.Errorf("render in UTC = %q, %q", got, failure)
	}
	if _, failure := render("{{trigger.message}}", values, time.UTC); failure == "" {
		t.Error("a variable the run does not have fills its placeholder")
	}
	if _, failure := render("{{trigger.time}}", map[string]value{"trigger.time": {Type: typeTime, Value: "yesterday"}}, time.UTC); failure == "" {
		t.Error("a time nobody reads fills its placeholder")
	}
}

// A text value mentions nobody, whatever it holds: every kind of token in it is broken, also one that the text of
// the step and the value only make together. What the step itself writes, and a member or a channel from a
// variable, stay as they are.
func TestATextValueKeepsNoToken(t *testing.T) {
	member, channel := "<@"+ada+">", "<#"+general+">"
	for name, test := range map[string]struct{ text, held, want string }{
		"member":                   {"{{v}}", member, `<\@` + ada + ">"},
		"everybody in the channel": {"{{v}}", "<@channel>", `<\@channel>`},
		"everybody here":           {"{{v}}", "<@here>", `<\@here>`},
		"group":                    {"{{v}}", "<@&" + ada + ">", `<\@&` + ada + ">"},
		"channel":                  {"{{v}}", channel, `<\#` + general + ">"},
		"several":                  {"{{v}}", "a <@here> b " + member, `a <\@here> b <\@` + ada + ">"},
		"made by step and value":   {"<@{{v}}>", "channel", `<\@channel>`},
		"started by the value":     {"{{v}}here>", "<@", `<\@here>`},
		"ended by the value":       {"<@chan{{v}}", "nel>", `<\@channel>`},
		"around an empty value":    {"<@chan{{v}}nel>", "", `<\@channel>`},
		"the step's own stays":     {member + " {{v}} <@here>", "plain", member + " plain <@here>"},
		"own next to the value's":  {"<@here> {{v}}", "<@here>", `<@here> <\@here>`},
		"no token at all":          {"{{v}}", "a < b @ c # d >", "a < b @ c # d >"},
	} {
		got, failure := render(test.text, map[string]value{"v": {Type: typeText, Value: test.held}}, time.UTC)
		if failure != "" || got != test.want {
			t.Errorf("%s: render(%q with %q) = %q, %q; want %q", name, test.text, test.held, got, failure, test.want)
		}
	}
	// A member from a variable is a mention that counts, next to a text value that is none.
	values := map[string]value{"who": {Type: typeMember, Value: ada}, "v": {Type: typeText, Value: member}}
	if got, _ := render("{{who}} {{v}}", values, time.UTC); got != member+` <\@`+ada+">" {
		t.Errorf("a member next to a text value = %q", got)
	}
}

// A text that fills to more than a message may hold is none to send, however many values it repeats; up to the
// limit, every token in its values is broken.
func TestAFilledTextStaysWithinAMessage(t *testing.T) {
	half := map[string]value{"v": {Type: typeText, Value: strings.Repeat("<@here>", chat.MaxMessageLength/14)}}
	got, failure := render("{{v}}{{v}}", half, time.UTC)
	if want := strings.Repeat(`<\@here>`, chat.MaxMessageLength/7); failure != "" || got != want {
		t.Errorf("up to the limit: %d characters, %q", len(got), failure)
	}
	long := map[string]value{"v": {Type: typeText, Value: strings.Repeat("ä<@here>", 1000)}}
	if _, failure := render(strings.Repeat("{{v}}", chat.MaxMessageLength/5), long, time.UTC); failure != openapi.WorkflowRunFailureLimitExceeded {
		t.Errorf("a text a thousand times too long was filled, or for another reason: %q", failure)
	}
	if _, failure := render("x{{v}}", map[string]value{"v": {Type: typeText, Value: strings.Repeat("ä", chat.MaxMessageLength)}}, time.UTC); failure != openapi.WorkflowRunFailureLimitExceeded {
		t.Errorf("a text one character too long was filled, or for another reason: %q", failure)
	}
}

// A text value longer than a message is refused before its tokens are broken; the step fails for the limit either way.
func TestATextTooLongIsRefusedBeforeItsTokensAreBroken(t *testing.T) {
	quote := strings.Repeat("<#"+general+"> ", 200)
	text := strings.Repeat("{{v}}", 50)
	if _, failure := render(text, map[string]value{"v": {Type: typeText, Value: quote}}, time.UTC); failure != openapi.WorkflowRunFailureLimitExceeded {
		t.Errorf("a text far beyond the length of a message is rendered, or for another reason: %q", failure)
	}
	if got, failure := render("{{v}}", map[string]value{"v": {Type: typeText, Value: "<@here>"}}, time.UTC); failure != "" || got != `<\@here>` {
		t.Errorf("a short text value = %q, %q", got, failure)
	}
}

// A member or a channel a call of a webhook left out is empty: a text shows nothing for it.
func TestAnEmptyMemberOrChannelShowsNothing(t *testing.T) {
	values := map[string]value{
		"trigger.data.owner": {Type: typeMember},
		"trigger.data.room":  {Type: typeChannel},
		"trigger.data.note":  {Type: typeText},
	}
	if got, failure := render("Owner: {{trigger.data.owner}}, room: {{trigger.data.room}}, note: {{trigger.data.note}}.", values, time.UTC); failure != "" ||
		got != "Owner: , room: , note: ." {
		t.Errorf("render = %q, %q", got, failure)
	}
}
