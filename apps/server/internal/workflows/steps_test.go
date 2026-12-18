package workflows

import (
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func delay(n byte, rest string) string {
	return `{"id":"` + id(n).String() + `","type":"delay"` + rest + `}`
}

func reaction(n byte, rest string) string {
	return `{"id":"` + id(n).String() + `","type":"add_reaction"` + rest + `}`
}

func adding(n byte, rest string) string {
	return `{"id":"` + id(n).String() + `","type":"add_to_channel"` + rest + `}`
}

// A delay waits between one minute and 30 days, in minutes, hours or days (docs/specification.md 3.25).
func TestADelayWaitsBetweenAMinuteAndThirtyDays(t *testing.T) {
	for name, test := range map[string]struct {
		complete bool
		step     string
		want     []string
	}{
		"a draft without anything":  {false, delay(1, ""), nil},
		"publishing without a wait": {true, delay(1, ""), []string{"steps[0].unit: required", "steps[0].amount: required"}},
		"a minute":                  {true, delay(1, `,"amount":1,"unit":"minutes"`), nil},
		"30 days in minutes":        {true, delay(1, `,"amount":43200,"unit":"minutes"`), nil},
		"720 hours":                 {true, delay(1, `,"amount":720,"unit":"hours"`), nil},
		"30 days":                   {true, delay(1, `,"amount":30,"unit":"days"`), nil},
		"31 days":                   {false, delay(1, `,"amount":31,"unit":"days"`), []string{"steps[0].amount: invalid"}},
		"721 hours":                 {false, delay(1, `,"amount":721,"unit":"hours"`), []string{"steps[0].amount: invalid"}},
		"no time at all":            {false, delay(1, `,"amount":0,"unit":"minutes"`), []string{"steps[0].amount: invalid"}},
		"more minutes than 30 days": {false, delay(1, `,"amount":43201`), []string{"steps[0].amount: invalid"}},
		"seconds":                   {false, delay(1, `,"amount":5,"unit":"seconds"`), []string{"steps[0].unit: invalid"}},
	} {
		if _, got := read(t, test.complete, manual, test.step); !slices.Equal(got, test.want) {
			t.Errorf("%s: fields %q, want %q", name, got, test.want)
		}
	}
	for step, want := range map[string]time.Duration{
		delay(1, `,"amount":90,"unit":"minutes"`): 90 * time.Minute,
		delay(1, `,"amount":2,"unit":"hours"`):    2 * time.Hour,
		delay(1, `,"amount":1,"unit":"days"`):     24 * time.Hour,
	} {
		made, problems := read(t, true, manual, step)
		if len(problems) > 0 {
			t.Fatal(problems)
		}
		if got, ok := delayOf(made.steps[0].wait); !ok || got != want {
			t.Errorf("%s waits %v (ok %v), want %v", step, got, ok, want)
		}
	}
	if _, ok := delayOf(openapi.WorkflowStepDelay{}); ok {
		t.Error("a delay that says nothing waits")
	}
}

// Only a trigger with a message offers a step that reacts to it; a draft may have it with any trigger, since its
// trigger changes while it is a draft.
func TestAReactionNeedsATriggerWithAMessage(t *testing.T) {
	for name, test := range map[string]struct {
		complete bool
		trigger  string
		step     string
		want     []string
	}{
		"a draft without an emoji":         {false, manual, reaction(1, ""), nil},
		"a draft under the start by hand":  {false, manual, reaction(1, `,"emoji":"👀"`), nil},
		"published on a message":           {true, posted, reaction(1, `,"emoji":"👀"`), nil},
		"published on a reaction":          {true, reacted, reaction(1, `,"emoji":"✅"`), nil},
		"published under the start":        {true, manual, reaction(1, `,"emoji":"👀"`), []string{"steps[0].type: invalid"}},
		"published when somebody joins":    {true, joined, reaction(1, `,"emoji":"👀"`), []string{"steps[0].type: invalid"}},
		"published without an emoji":       {true, posted, reaction(1, `,"emoji":" "`), []string{"steps[0].emoji: required"}},
		"two emoji":                        {false, posted, reaction(1, `,"emoji":"👀👀"`), []string{"steps[0].emoji: invalid"}},
		"text instead of an emoji":         {false, posted, reaction(1, `,"emoji":"eyes"`), []string{"steps[0].emoji: invalid"}},
		"an emoji with the space round it": {true, posted, reaction(1, `,"emoji":" 👀 "`), nil},
	} {
		if _, got := read(t, test.complete, test.trigger, test.step); !slices.Equal(got, test.want) {
			t.Errorf("%s: fields %q, want %q", name, got, test.want)
		}
	}
}

// A step that adds somebody names a member or a variable that holds one, and the channel of the run or another one.
func TestAddingToAChannelNamesWhomAndWhere(t *testing.T) {
	member, channel := id(7).String(), id(8).String()
	for name, test := range map[string]struct {
		complete bool
		trigger  string
		step     string
		want     []string
	}{
		"a draft without anything":   {false, manual, adding(1, ""), nil},
		"publishing without anybody": {true, manual, adding(1, ""), []string{"steps[0].member: required", "steps[0].channel: required"}},
		"whoever started, into another channel": {
			true, manual, adding(1, `,"member":{"kind":"variable","variable":"trigger.member"},"channel":{"kind":"channel","conversationId":"`+channel+`"}`), nil,
		},
		"the author of a message, into the run's channel": {
			true, reacted, adding(1, `,"member":{"kind":"variable","variable":"trigger.message.author"},"channel":{"kind":"run_channel"}`), nil,
		},
		"a member the step names": {true, manual, adding(1, `,"member":{"kind":"member","memberId":"`+member+`"},"channel":{"kind":"run_channel"}`), nil},
		"what the kinds take is missing": {
			true, manual, adding(1, `,"member":{"kind":"member"},"channel":{"kind":"channel"}`),
			[]string{"steps[0].member.memberId: required", "steps[0].channel.conversationId: required"},
		},
		"what the kinds do not take": {
			false, manual, adding(1, `,"member":{"kind":"variable","memberId":"`+member+`","variable":"trigger.member"},"channel":{"kind":"run_channel","conversationId":"`+channel+`"}`),
			[]string{"steps[0].member.memberId: not_allowed", "steps[0].channel.conversationId: not_allowed"},
		},
		"unknown kinds": {false, manual, adding(1, `,"member":{"kind":"everybody"},"channel":{"kind":"all"}`), []string{"steps[0].member.kind: invalid", "steps[0].channel.kind: invalid"}},
		"a variable that holds no member": {
			true, manual, adding(1, `,"member":{"kind":"variable","variable":"trigger.channel"},"channel":{"kind":"run_channel"}`),
			[]string{"steps[0].member.variable: invalid"},
		},
		"a variable not available": {
			true, manual, adding(1, `,"member":{"kind":"variable","variable":"trigger.message.author"},"channel":{"kind":"run_channel"}`),
			[]string{"steps[0].member.variable: invalid"},
		},
		"a variable still unknown in a draft": {
			false, manual, adding(1, `,"member":{"kind":"variable","variable":"steps.form.member"}`), nil,
		},
	} {
		if _, got := read(t, test.complete, test.trigger, test.step); !slices.Equal(got, test.want) {
			t.Errorf("%s: fields %q, want %q", name, got, test.want)
		}
	}
}

// The new steps are stored as they were checked, and what they name is what publishing looks at: the channel a step
// adds to is one the bot joins, the one a condition compares with is not; the members of both are named.
func TestTheNewStepsAreStoredAndNamedAsChecked(t *testing.T) {
	member, channel, compared, lead := id(7), id(8), id(9), id(10)
	steps := []string{
		reaction(1, `,"emoji":" 👀 "`),
		delay(2, `,"amount":1,"unit":"minutes"`),
		condition(3, `{"variable":"trigger.member","operator":"is","memberId":"`+lead.String()+`"},{"variable":"trigger.channel","operator":"is_not","conversationId":"`+compared.String()+`"}`),
		adding(4, `,"member":{"kind":"member","memberId":"`+member.String()+`"},"channel":{"kind":"channel","conversationId":"`+channel.String()+`"}`),
	}
	made, problems := read(t, true, posted, steps...)
	if len(problems) > 0 {
		t.Fatal(problems)
	}
	if got := channelsNamed(made.steps); !slices.Equal(got, []uuid.UUID{channel}) {
		t.Errorf("channels the bot joins = %v, want the one it adds to", got)
	}
	if got := channelsCompared(made.steps); !slices.Equal(got, []uuid.UUID{compared}) {
		t.Errorf("channels compared with = %v", got)
	}
	named := membersNamed(made.steps)
	if !slices.Contains(named, member) || !slices.Contains(named, lead) || len(named) != 2 {
		t.Errorf("members named = %v", named)
	}
	_, stored, err := made.stored()
	if err != nil {
		t.Fatal(err)
	}
	var list []map[string]any
	if err := json.Unmarshal(stored, &list); err != nil {
		t.Fatal(err)
	}
	if len(list) != 4 || list[0]["type"] != "add_reaction" || list[0]["emoji"] != "👀" || list[1]["type"] != "delay" ||
		list[2]["type"] != "condition" || list[3]["type"] != "add_to_channel" {
		t.Errorf("stored steps = %v", list)
	}
	// What is stored reads back to the same steps.
	again, err := readStored([]byte(posted), stored)
	if err != nil || len(again.steps) != 4 || again.steps[3].add.Channel.ConversationId == nil || *again.steps[3].add.Channel.ConversationId != channel {
		t.Errorf("read back = %+v, %v", again.steps, err)
	}
}
