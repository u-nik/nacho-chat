package workflows

import (
	"errors"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

func fieldsOf(t *testing.T, err error) []apierror.FieldError {
	t.Helper()
	var refused *apierror.Error
	if !errors.As(err, &refused) {
		t.Fatalf("%v is no refusal of the API", err)
	}
	return refused.Fields
}

// Why a workflow starts no run: a bot that is gone before its own state, what only a later release knows before that
// too, a draft before switched off integrations, those before failing, and the workflow before the channel.
func TestWhyAWorkflowDoesNotRun(t *testing.T) {
	reason := func(found *openapi.WorkflowInactiveReason) string {
		if found == nil {
			return ""
		}
		return string(*found)
	}
	for _, test := range []struct {
		state                                            string
		botActive, newer, off, channelOpen, botInChannel bool
		workflow, channel                                string
	}{
		{statePublished, true, false, false, true, true, "", ""},
		{stateDraft, true, false, false, true, true, "draft", "draft"},
		{stateDisabled, true, false, false, true, true, "failing", "failing"},
		{statePublished, false, false, false, true, true, "bot_gone", "bot_gone"},
		{stateDraft, false, false, false, false, false, "bot_gone", "bot_gone"},
		{statePublished, true, false, false, false, true, "", "archived"},
		{statePublished, true, false, false, true, false, "", "no_access"},
		{statePublished, true, false, false, false, false, "", "archived"},
		{stateDraft, true, false, false, false, false, "draft", "draft"},
		{statePublished, true, false, true, true, true, "integrations_off", "integrations_off"},
		{stateDisabled, true, false, true, true, true, "integrations_off", "integrations_off"},
		{stateDraft, true, false, true, true, true, "draft", "draft"},
		{statePublished, false, false, true, true, true, "bot_gone", "bot_gone"},
		{statePublished, true, false, true, false, false, "integrations_off", "integrations_off"},
		{statePublished, true, true, false, true, true, "newer_version", "newer_version"},
		{stateDraft, true, true, true, false, false, "newer_version", "newer_version"},
		{stateDisabled, true, true, false, true, true, "newer_version", "newer_version"},
		{statePublished, false, true, false, true, true, "bot_gone", "bot_gone"},
	} {
		if got := reason(inactiveReason(test.state, test.botActive, test.newer, test.off)); got != test.workflow {
			t.Errorf("%+v: the workflow is inactive for %q, want %q", test, got, test.workflow)
		}
		if got := reason(inactiveInChannel(test.state, test.botActive, test.newer, test.off, test.channelOpen, test.botInChannel)); got != test.channel {
			t.Errorf("%+v: in the channel it is inactive for %q, want %q", test, got, test.channel)
		}
	}
}

func TestTheFormOfAWorkflow(t *testing.T) {
	for name, test := range map[string]struct {
		zone string
		want string
	}{
		"no zone is UTC": {"", "UTC"},
		"a zone":         {" Europe/Berlin ", "Europe/Berlin"},
		"three parts":    {"America/Argentina/Buenos_Aires", "America/Argentina/Buenos_Aires"},
		"an offset":      {"Etc/GMT+5", "Etc/GMT+5"},
	} {
		fields := &validate.Fields{}
		if got := readForm(fields, "Welcome", "", "", test.zone, false); fields.Err() != nil || got.timeZone != test.want {
			t.Errorf("%s: time zone %q, %v; want %q", name, got.timeZone, fields.Err(), test.want)
		}
	}
	for _, zone := range []string{
		"Local", "Mars/Olympus", "../etc/passwd", "Europe/Berlin\x00", "Europe//Berlin", "./UTC", "posixrules", "Factory",
		"europe/berlin", "Europe/",
	} {
		fields := &validate.Fields{}
		readForm(fields, "Welcome", "", "", zone, false)
		if err := fields.Err(); err == nil || fieldsOf(t, err)[0].Field != "timeZone" {
			t.Errorf("the time zone %q is taken: %v", zone, err)
		}
	}
	fields := &validate.Fields{}
	readForm(fields, " ", string(make([]rune, 0)), "not an emoji", "UTC", false)
	found := fieldsOf(t, fields.Err())
	if len(found) != 2 || found[0].Field != "name" || found[1].Field != "emoji" {
		t.Errorf("fields = %+v, want name and emoji", found)
	}
}

// A document says the same whatever the order of its keys, which the database chooses itself.
func TestSameJSON(t *testing.T) {
	if !sameJSON([]byte(`[{"a":1,"b":[1,2]}]`), []byte(`[ {"b": [1, 2], "a": 1} ]`)) {
		t.Error("the same document in another order differs")
	}
	if sameJSON([]byte(`[{"a":1}]`), []byte(`[{"a":2}]`)) || sameJSON([]byte(`{`), []byte(`{`)) {
		t.Error("different or broken documents are the same")
	}
}
