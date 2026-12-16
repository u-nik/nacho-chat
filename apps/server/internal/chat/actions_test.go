package chat

import (
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Buttons are checked as a part of the message, whoever sends them (docs/specification.md 3.7).
func TestTheButtonsOfAMessageAreChecked(t *testing.T) {
	one := uuid.MustParse("00000000-0000-0000-0000-000000000001")
	many := make([]uuid.UUID, MaxChoosersPerMessage+1)
	for i := range many {
		many[i] = uuid.UUID{15: byte(i + 1)}
	}
	for name, test := range map[string]struct {
		actions Actions
		want    string
	}{
		"fine":            {Actions{Buttons: []Button{{Label: "Yes"}, {Label: "No", Style: openapi.ButtonDanger}}, Hours: 1}, ""},
		"no button":       {Actions{Hours: 1}, "invalid_request actions.buttons: required"},
		"six buttons":     {Actions{Buttons: []Button{{Label: "1"}, {Label: "2"}, {Label: "3"}, {Label: "4"}, {Label: "5"}, {Label: "6"}}, Hours: 1}, "invalid_request actions.buttons: too_long"},
		"an empty label":  {Actions{Buttons: []Button{{Label: " "}}, Hours: 1}, "invalid_request actions.buttons[0].label: required"},
		"the same label":  {Actions{Buttons: []Button{{Label: "Yes"}, {Label: "Yes "}}, Hours: 1}, "invalid_request actions.buttons[1].label: invalid"},
		"a style":         {Actions{Buttons: []Button{{Label: "Yes", Style: "loud"}}, Hours: 1}, "invalid_request actions.buttons[0].style: invalid"},
		"no time":         {Actions{Buttons: []Button{{Label: "Yes"}}}, "invalid_request actions.hours: invalid"},
		"too long a time": {Actions{Buttons: []Button{{Label: "Yes"}}, Hours: ButtonsMaxHours + 1}, "invalid_request actions.hours: invalid"},
		"nobody":          {Actions{Buttons: []Button{{Label: "Yes"}}, Choosers: []uuid.UUID{}, Hours: 1}, "invalid_request actions.choosers: required"},
		"too many":        {Actions{Buttons: []Button{{Label: "Yes"}}, Choosers: many, Hours: 1}, "invalid_request actions.choosers: too_long"},
		"one twice":       {Actions{Buttons: []Button{{Label: "Yes"}}, Choosers: []uuid.UUID{one, one}, Hours: 1}, ""},
	} {
		fields := &validate.Fields{}
		checked := prepareActions(fields, &test.actions)
		if got := refusal(t, fields.Err()); got != test.want {
			t.Errorf("%s: %q, want %q", name, got, test.want)
		}
		if test.want == "" && (checked.Buttons[0].Style != openapi.ButtonPlain || (test.actions.Choosers != nil && len(checked.Choosers) != 1)) {
			t.Errorf("%s: checked = %+v", name, checked)
		}
	}
	if prepareActions(&validate.Fields{}, nil) != nil {
		t.Error("a message without buttons gets some")
	}
}

// The buttons look the same to every reader: who may choose, and once decided who chose which.
func TestTheButtonsShowWhoChoseWhat(t *testing.T) {
	ann, ben := uuid.UUID{15: 1}, uuid.UUID{15: 2}
	yes, no := uuid.UUID{15: 10}, uuid.UUID{15: 11}
	buttons, err := json.Marshal([]openapi.MessageButton{{Id: yes, Label: "Yes", Style: openapi.ButtonPrimary}, {Id: no, Label: "No", Style: openapi.ButtonPlain}})
	if err != nil {
		t.Fatal(err)
	}
	at := time.Date(2026, 12, 16, 9, 30, 0, 0, time.UTC)
	members := map[uuid.UUID]openapi.MemberRef{ann: {Id: ann, Name: "Ann"}, ben: {Id: ben, Name: "Ben"}}
	row := dbgen.MessageAction{Buttons: buttons, Choosers: []uuid.UUID{ann, ben}, State: actionsDecided, ButtonID: &no, ChosenBy: &ben, ChosenAt: &at, ExpiresAt: at}
	view, err := actionsView(shownActions{row: row, choosers: []uuid.UUID{ann, ben}}, members, at)
	if err != nil {
		t.Fatal(err)
	}
	if view.State != openapi.ActionsDecided || view.Choosers.Everyone || len(view.Choosers.Members) != 2 || view.Choice == nil ||
		view.Choice.ButtonId != no || view.Choice.Member.Name != "Ben" || len(view.Buttons) != 2 {
		t.Errorf("view = %+v", view)
	}
	if got := membersOfActions(shownActions{row: row, choosers: []uuid.UUID{ann, ben}}); !slices.Equal(got, []uuid.UUID{ann, ben, ben}) {
		t.Errorf("members of the buttons = %v", got)
	}
	// Of those named, the message shows only who belongs to the conversation.
	if view, err := actionsView(shownActions{row: row, choosers: []uuid.UUID{ben}}, members, at); err != nil || len(view.Choosers.Members) != 1 || view.Choosers.Everyone {
		t.Errorf("view with one named outside = %+v, %v", view, err)
	}
	open := dbgen.MessageAction{Buttons: buttons, State: actionsOpen, ExpiresAt: at}
	before := at.Add(-time.Second)
	if view, err = actionsView(shownActions{row: open}, members, before); err != nil || view.State != openapi.ActionsOpen || !view.Choosers.Everyone ||
		len(view.Choosers.Members) != 0 || view.Choice != nil {
		t.Errorf("open view = %+v, %v", view, err)
	}
	// Past their time, open buttons take no choice: they show as expired before the job has marked them.
	if view, err = actionsView(shownActions{row: open}, members, at); err != nil || view.State != openapi.ActionsExpired {
		t.Errorf("view past the time = %+v, %v", view, err)
	}
	if got := ShownState(actionsDecided, at, at.Add(time.Hour)); got != openapi.ActionsDecided {
		t.Errorf("decided buttons past their time show as %s", got)
	}
}

// When the job that expires buttons fails its last attempt, it tells whatever waits for them what the buttons are now:
// gone is a deletion, open past their time expired, and anything else was told by whoever changed it.
func TestTheLastWordOfTheExpiryFollowsTheButtonsAsTheyAreNow(t *testing.T) {
	at := time.Date(2026, 12, 16, 9, 30, 0, 0, time.UTC)
	row := func(state string) *dbgen.MessageAction {
		return &dbgen.MessageAction{State: state, ExpiresAt: at}
	}
	for name, test := range map[string]struct {
		row     *dbgen.MessageAction
		now     time.Time
		outcome string
		tell    bool
	}{
		"gone with the message":  {nil, at, OutcomeDeleted, true},
		"open past their time":   {row(actionsOpen), at, OutcomeExpired, true},
		"open before their time": {row(actionsOpen), at.Add(-time.Second), "", false},
		"decided meanwhile":      {row(actionsDecided), at, "", false},
		"closed meanwhile":       {row(actionsClosed), at, "", false},
		"marked meanwhile":       {row(actionsExpired), at, "", false},
	} {
		if outcome, tell := lastWord(test.row, test.now); outcome != test.outcome || tell != test.tell {
			t.Errorf("%s: %q, %v; want %q, %v", name, outcome, tell, test.outcome, test.tell)
		}
	}
}
