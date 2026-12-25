package workflows

import (
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// What starts a workflow and what starts nothing: an edit, a deletion, a reaction taken back, somebody leaving.
func TestWhatHappenedNamesTheTriggerItCanStart(t *testing.T) {
	for kind, want := range map[tenant.OccurrenceKind]string{
		tenant.MessageCreated:  triggerMessagePosted,
		tenant.ReactionAdded:   triggerReactionAdded,
		tenant.MemberJoined:    triggerMemberJoined,
		tenant.EveryoneJoined:  triggerMemberJoined,
		tenant.MessageChanged:  "",
		tenant.MessageDeleted:  "",
		tenant.ReactionRemoved: "",
		tenant.MemberLeft:      "",
	} {
		if got := triggerOn(kind); got != want {
			t.Errorf("triggerOn(%s) = %q, want %q", kind, got, want)
		}
	}
}

func message(body string, reply bool) *happening {
	found := &dbgen.GetTriggerMessageRow{ID: id(1), Body: body, AuthorID: id(2), ByPerson: true}
	if reply {
		root := id(3)
		found.ThreadRootID = &root
	}
	return &happening{message: found}
}

// A keyword matches without regard to case and also inside a word; a reply only where the trigger includes them.
func TestAKeywordMatchesAsPartOfTheText(t *testing.T) {
	outage := trigger{kind: triggerMessagePosted, keywords: []string{"outage", "Störung"}}
	replies := outage
	replies.includeReplies = true
	said := func(text string, reply bool) event { return event{text: text, reply: reply} }
	for name, test := range map[string]struct {
		t     trigger
		what  event
		start bool
	}{
		"the keyword":        {outage, said("There is an outage", false), true},
		"in another case":    {outage, said("OUTAGE!", false), true},
		"inside a word":      {outage, said("Netzwerkstörungen", false), true},
		"the second keyword": {outage, said("Eine STÖRUNG", false), true},
		// Simple case folding, which lowering alone misses: a final sigma is a sigma, the micro sign a mu; ß and ss
		// stay apart.
		"a final sigma":           {trigger{kind: triggerMessagePosted, keywords: []string{"λόγος"}}, said("ΛΌΓΟΣ", false), true},
		"the micro sign":          {trigger{kind: triggerMessagePosted, keywords: []string{"5 \u03bcs"}}, said("took 5 \u00b5s", false), true},
		"ß and ss":                {trigger{kind: triggerMessagePosted, keywords: []string{"straße"}}, said("STRASSE", false), false},
		"none of them":            {outage, said("All good", false), false},
		"in a reply":              {outage, said("outage", true), false},
		"in a reply with replies": {replies, said("outage", true), true},
		"in the channel too":      {replies, said("outage", false), true},
		"an empty keyword of a draft": {
			trigger{kind: triggerMessagePosted, keywords: []string{""}}, said("anything", false), false,
		},
		"no keyword":         {trigger{kind: triggerMessagePosted}, said("anything", false), false},
		"a reaction":         {outage, event{emoji: "👍"}, false},
		"somebody joining":   {outage, event{joined: true}, false},
		"joining, for joins": {trigger{kind: triggerMemberJoined}, event{joined: true}, true},
		"a message, for joins": {
			trigger{kind: triggerMemberJoined}, said("outage", false), false,
		},
	} {
		if got := matches(test.t, test.what); got != test.start {
			t.Errorf("%s: matches = %v, want %v", name, got, test.start)
		}
	}
}

// A reaction matches in every skin tone and spelling of the emoji, and only that emoji.
func TestAReactionMatchesItsEmojiInEveryTone(t *testing.T) {
	reaction := func(emoji string) event { return event{emoji: emoji} }
	for emoji, start := range map[string]bool{"👍": true, "👍🏽": true, "👍🏿": true, "👎": false} {
		if got := matches(trigger{kind: triggerReactionAdded, emoji: "👍"}, reaction(emoji)); got != start {
			t.Errorf("trigger 👍, reaction %s: matches = %v, want %v", emoji, got, start)
		}
		if got := matches(trigger{kind: triggerReactionAdded, emoji: "👍🏻"}, reaction(emoji)); got != start {
			t.Errorf("trigger 👍🏻, reaction %s: matches = %v, want %v", emoji, got, start)
		}
	}
	if matches(trigger{kind: triggerReactionAdded, emoji: "❤"}, reaction("❤️")) != true {
		t.Error("a spelling with the variation selector does not match")
	}
	if matches(trigger{kind: triggerReactionAdded}, reaction("👍")) {
		t.Error("a trigger without an emoji matches")
	}
}

// Every run carries a key that names what started it: the same change gives the same keys, another one others.
func TestARunIsKeyedByWhatStartedIt(t *testing.T) {
	channel := id(9)
	posted := starts(channel, triggerMessagePosted, message("outage", false))
	if len(posted) != 1 || posted[0].member != id(2) {
		t.Fatalf("a message starts %+v, want one run for who wrote it", posted)
	}
	if again := starts(channel, triggerMessagePosted, message("outage, edited", false)); again[0].key != posted[0].key {
		t.Error("the same message is keyed anew")
	}

	reaction := func(member uuid.UUID, emoji string) uuid.UUID {
		found := message("text", false)
		found.reactor, found.emoji = member, emoji
		runs := starts(channel, triggerReactionAdded, found)
		if len(runs) != 1 || runs[0].member != member {
			t.Fatalf("a reaction starts %+v, want one run for who reacted", runs)
		}
		return runs[0].key
	}
	if reaction(id(4), "👍") != reaction(id(4), "👍🏽") {
		t.Error("the same person with the same emoji in another tone on the same message is keyed anew")
	}
	if reaction(id(4), "👍") == reaction(id(5), "👍") || reaction(id(4), "👍") == reaction(id(4), "👎") {
		t.Error("another person or another emoji shares the key")
	}
	if reaction(id(4), "👍") == posted[0].key {
		t.Error("a reaction shares the key of its message")
	}

	at := time.Date(2026, 12, 16, 9, 30, 0, 123456000, time.UTC)
	joined := func(moment time.Time, people ...uuid.UUID) []start {
		return starts(channel, triggerMemberJoined, &happening{people: people, joinedAt: moment})
	}
	group := joined(at, id(7), id(6), id(8))
	if len(group) != 3 || !slices.IsSortedFunc(group, func(a, b start) int { return slices.Compare(a.key[:], b.key[:]) }) {
		t.Fatalf("three people joining start %+v, want three runs in the order of their key", group)
	}
	if !slices.Equal(group, joined(at.In(time.FixedZone("CET", 3600)), id(6), id(7), id(8))) {
		t.Error("the same people at the same moment are keyed anew")
	}
	if joined(at.Add(time.Microsecond), id(6))[0].key == joined(at, id(6))[0].key {
		t.Error("joining again at another moment shares the key")
	}
	if starts(id(10), triggerMemberJoined, &happening{people: []uuid.UUID{id(6)}, joinedAt: at})[0].key == joined(at, id(6))[0].key {
		t.Error("joining another channel at the same moment shares the key")
	}
}

// A run keeps the message of its trigger by its ID; text and link are read when a step runs, and a value that was not
// read fills no placeholder.
func TestARunKeepsTheMessageNotItsText(t *testing.T) {
	found := message("secret outage details", false)
	found.reactor, found.emoji = id(4), "🎫"
	values := variablesOf(triggerReactionAdded, id(9), "Tickets", time.Now(), start{member: id(4)}, found)
	for name, held := range values {
		if held.Value == "secret outage details" {
			t.Errorf("the run keeps the text of the message in %s", name)
		}
	}
	if values[variableMessage] != (value{Type: typeMessage, Value: id(1).String()}) ||
		values[variableMessageAuthor] != (value{Type: typeMember, Value: id(2).String()}) ||
		values[variableEmoji] != (value{Type: typeText, Value: "🎫"}) || values[variableMember].Value != id(4).String() {
		t.Errorf("variables of a reaction = %+v", values)
	}
	for _, placeholder := range []string{"{{trigger.message.text}}", "{{trigger.message.link}}", "{{trigger.message}}"} {
		if _, failure := render(placeholder, values, time.UTC); failure != openapi.WorkflowRunFailureInvalid {
			t.Errorf("%s fills without being read", placeholder)
		}
	}
	joinedValues := variablesOf(triggerMemberJoined, id(9), "Welcome", time.Now(), start{member: id(6)}, &happening{})
	if _, ok := joinedValues[variableMessage]; ok {
		t.Error("somebody joining provides a message")
	}
}

// The hook reads the stored trigger of a workflow; one only a later release knows matches nothing here.
func TestAStoredTriggerIsReadForTheHook(t *testing.T) {
	read, err := readStoredTrigger([]byte(`{"kind":"message_posted","keywords":["outage"],"includeReplies":true}`))
	if err != nil || read.kind != triggerMessagePosted || !slices.Equal(read.keywords, []string{"outage"}) || !read.includeReplies {
		t.Errorf("stored trigger = %+v, %v", read, err)
	}
	for _, raw := range []string{`{"kind":"form_submitted","form":"leave"}`, `not json`, `{}`} {
		if _, err := readStoredTrigger([]byte(raw)); err == nil {
			t.Errorf("%s is read as a trigger", raw)
		}
	}
}
