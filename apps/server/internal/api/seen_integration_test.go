//go:build integration

package api_test

import (
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// Who hears that a direct message was seen, and what the routes add to the rules (docs/specification.md 3.13), which
// internal/chat tests.

// seen reports that who has the messages up to seq in view.
func (a *app) seen(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, seq int64) {
	t.Helper()
	got := a.call(t, who, http.MethodPut, conversationPath(space, conversation, "/read-state"), object{"lastReadSeq": seq, "inView": true})
	if got.status != http.StatusOK {
		t.Fatalf("%s has seen up to %d: status %d, body %q", who.name, seq, got.status, got.body)
	}
}

func TestOnlyTheAuthorHearsThatAMessageWasSeen(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, gil, mia := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "gil"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	bobID := a.join(t, ada, acme, bob, "member").Id
	a.join(t, ada, acme, mia, "admin")
	// A guest takes part in this like everybody else.
	project := a.channel(t, ada, acme, "project", nil)
	gilID := a.guest(t, ada, acme, gil, project.Id).Id
	group := a.direct(t, ada, acme, bobID, gilID)
	a.say(t, ada, acme, group.Id, "from ada")
	a.say(t, bob, acme, group.Id, "from bob")
	l := a.startRealtime(t)
	adaTab, bobTab, gilTab, miaTab := l.open(t, ada), l.open(t, bob), l.open(t, gil), l.open(t, mia)
	all := []*tab{adaTab, bobTab, gilTab, miaTab}
	heard := func(b *tab, by uuid.UUID, seq int64) {
		t.Helper()
		got := b.hears(t, "seen.updated")[0]
		if got.SpaceID != acme.Id || got.ConversationID != group.Id || got.MemberID != by || got.LastSeenSeq == nil || *got.LastSeenSeq != seq {
			t.Errorf("%s heard %+v, want that %s has seen %d", b.who.name, got, by, seq)
		}
	}

	// Read without having it in view: only their own devices hear of it.
	a.reads(t, gil, acme, group.Id, 2)
	gilTab.hears(t, "read.updated")
	l.quiet(t, all...)

	// Each author hears of their own message, nobody of somebody else's.
	a.seen(t, gil, acme, group.Id, 1)
	gilTab.hears(t, "read.updated")
	heard(adaTab, gilID, 1)
	l.quiet(t, all...)
	a.seen(t, gil, acme, group.Id, 2)
	gilTab.hears(t, "read.updated")
	heard(bobTab, gilID, 2)
	l.quiet(t, all...)
	// The same once more is no news.
	a.seen(t, gil, acme, group.Id, 2)
	l.quiet(t, all...)

	// Whoever has it switched off hears nothing, and nobody hears of them.
	a.settles(t, ada, object{"showSeen": false})
	adaTab.hears(t, "conversations.changed")
	a.seen(t, bob, acme, group.Id, 2)
	l.quiet(t, adaTab)
	a.seen(t, ada, acme, group.Id, 2)
	adaTab.hears(t, "read.updated")
	l.quiet(t, all...)
}

func TestSwitchingOffWhatWasSeenReachesThePagesOfTheOthers(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobID, cyID := a.join(t, ada, acme, bob, "member").Id, a.join(t, ada, acme, cy, "member").Id
	known, unknown := a.direct(t, ada, acme, bobID), a.direct(t, cy, acme, bobID)
	a.say(t, ada, acme, known.Id, "seen")
	a.say(t, cy, acme, unknown.Id, "not seen")
	group := a.direct(t, ada, acme, bobID, cyID)
	a.seen(t, bob, acme, known.Id, 1)
	settled := func() {
		t.Helper()
		eventually(t, "what was seen is deleted", func() bool {
			return a.count(t, "select count(*) from river.river_job where (kind = 'seen_forget' or kind like 'message_notify%') and state <> 'completed'") == 0
		})
	}
	// The messages notify first, which the tabs would hear as well.
	settled()
	l := a.startRealtime(t)
	adaTab, bobTab, cyTab := l.open(t, ada), l.open(t, bob), l.open(t, cy)

	// Whoever had learned something, or is in a group with them, loads the conversation again; the person their list.
	a.settles(t, bob, object{"showSeen": false})
	settled()
	bobTab.hears(t, "conversations.changed")
	changed := []uuid.UUID{}
	for _, got := range adaTab.hears(t, "conversation.changed", "conversation.changed") {
		changed = append(changed, got.ConversationID)
	}
	if !slices.Contains(changed, known.Id) || !slices.Contains(changed, group.Id) {
		t.Errorf("ada heard of %v, want %s and %s", changed, known.Id, group.Id)
	}
	if got := cyTab.hears(t, "conversation.changed")[0]; got.ConversationID != group.Id {
		t.Errorf("cy heard of %s, want only the group %s", got.ConversationID, group.Id)
	}
	l.quiet(t, adaTab, bobTab, cyTab)
	if n := a.count(t, "select count(*) from conversation_members where seen_seq > 0 or seen_of <> '{}'"); n != 0 {
		t.Errorf("stored in %d places after bob switched it off", n)
	}

	// Switched on again, only the groups learn something new. Another change of the profile says nothing.
	a.settles(t, bob, object{"showSeen": true})
	settled()
	bobTab.hears(t, "conversations.changed")
	adaTab.hears(t, "conversation.changed")
	cyTab.hears(t, "conversation.changed")
	a.settles(t, bob, object{"showSeen": true, "emojiSkinTone": "dark"})
	l.quiet(t, adaTab, bobTab, cyTab)

	// The space: everybody loads their list again, and the log says who changed it.
	a.seen(t, bob, acme, known.Id, 1)
	adaTab.hears(t, "seen.updated")
	path := spacePath(acme)
	if got := a.call(t, bob, http.MethodPatch, path, object{"settings": object{"showSeen": false}}, ifMatch(acme.Etag)); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member switches it off for the space: status %d, body %q", got.status, got.body)
	}
	off := into[openapi.Space](t, a.call(t, ada, http.MethodPatch, path, object{"settings": object{"showSeen": false}}, ifMatch(acme.Etag)), http.StatusOK)
	if off.Settings.ShowSeen {
		t.Error("the space still shows it")
	}
	settled()
	for _, b := range []*tab{adaTab, bobTab, cyTab} {
		b.hears(t, "conversations.changed", "space.changed")
	}
	l.quiet(t, adaTab, bobTab, cyTab)
	if n := a.count(t, "select count(*) from conversation_members where seen_seq > 0 or seen_of <> '{}'"); n != 0 {
		t.Errorf("stored in %d places after the space switched it off", n)
	}
	if n := a.count(t, `select count(*) from audit_events where space_id = $1 and action = 'space.updated' and data -> 'changed' = '["settings.showSeen"]'`, acme.Id); n != 1 {
		t.Errorf("%d entries in the audit log, want 1", n)
	}
	a.seen(t, bob, acme, known.Id, 1)
	l.quiet(t, adaTab, bobTab, cyTab)
}

func TestTheExportsAndWhatWasSeen(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	direct := a.direct(t, ada, acme, a.join(t, ada, acme, bob, "member").Id)
	a.say(t, ada, acme, direct.Id, "one")
	a.seen(t, bob, acme, direct.Id, 1)

	// The access request of a person says what they have seen, and that others learn of it.
	export := exported[openapi.AccountExport](t, a, bob, "/api/v1/account/export", "nacho-account")
	if !export.Account.ShowSeen {
		t.Error("the export says that bob has switched it off")
	}
	for _, conversation := range export.Spaces[0].Conversations {
		switch {
		case conversation.Name != nil && conversation.LastSeenSeq != nil:
			t.Errorf("the export says of a channel that bob has seen up to %d", *conversation.LastSeenSeq)
		case conversation.Id == direct.Id && (conversation.LastSeenSeq == nil || *conversation.LastSeenSeq != 1):
			t.Errorf("bob has seen up to %v in the export, want 1", conversation.LastSeenSeq)
		}
	}
	// The export of the space holds neither, although the owner who makes it belongs to the conversation.
	raw := a.call(t, ada, http.MethodGet, spacePath(acme, "/export"), nil)
	holds := func(text string) bool { return strings.Contains(string(raw.body), text) }
	if raw.status != http.StatusOK || !holds(direct.Id.String()) || holds("lastSeenSeq") {
		t.Errorf("the export of the space: status %d, with the direct message %v, with what was seen %v", raw.status, holds(direct.Id.String()), holds("lastSeenSeq"))
	}
}
