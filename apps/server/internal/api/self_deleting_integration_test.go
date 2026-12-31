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

// Self-deleting messages (docs/specification.md 3.7) through HTTP, and that nothing of one leaves the installation. What
// is stored, and when it goes, has its tests in internal/chat.

func openingPath(space openapi.Space, message openapi.Message) string {
	return messagePath(space, message.ConversationId, message.Id) + "/opening"
}

// covers sends a self-deleting message, readable for ten minutes.
func (a *app) covers(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, text string) openapi.Message {
	t.Helper()
	return into[openapi.Message](t, a.sendCovered(t, who, space, conversation, text), http.StatusCreated)
}

func (a *app) sendCovered(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, text string) answer {
	t.Helper()
	return a.call(t, who, http.MethodPost, conversationPath(space, conversation, "/messages"), coveredBody(text))
}

func coveredBody(text string) object {
	return object{"clientId": uuid.NewString(), "body": text, "selfDeleting": object{"readableSeconds": 600}}
}

// opens opens a self-deleting message and checks that no cache on the way may keep what it says.
func (a *app) opens(t *testing.T, who *person, space openapi.Space, message openapi.Message) openapi.OpenedMessage {
	t.Helper()
	got := a.call(t, who, http.MethodPost, openingPath(space, message), nil)
	if control := got.header.Get("Cache-Control"); control != "no-store" {
		t.Errorf("Cache-Control %q", control)
	}
	return into[openapi.OpenedMessage](t, got, http.StatusOK)
}

func (a *app) openings(t *testing.T, who *person, space openapi.Space) []openapi.MessageOpening {
	t.Helper()
	return into[openapi.MessageOpeningList](t, a.call(t, who, http.MethodGet, spacePath(space, "/message-openings"), nil), http.StatusOK).Items
}

// The message reaches everybody without its text; whoever opens it hears of it on their other devices, its author with
// how many have, and nobody else.
func TestOpeningAMessageIsToldToItsAuthorAndToWhoOpenedIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "member")
	general := a.mainChannel(t, ada, acme)
	a.spaceSettings(t, ada, acme, object{"selfDeletingMessages": true})
	l := a.startRealtime(t)
	adaTab, bobTab, bobPhone, cyTab := l.open(t, ada), l.open(t, bob), l.open(t, bob), l.open(t, cy)
	all := []*tab{adaTab, bobTab, bobPhone, cyTab}

	sent := a.covers(t, ada, acme, general.Id, "the code is 4711")
	if sent.Body != "" || sent.SelfDeleting == nil || sent.SelfDeleting.ReadableSeconds != openapi.ReadableForTenMinutes {
		t.Errorf("the answer to who sent it is %+v", sent)
	}
	for _, b := range all {
		got := b.hears(t, "message.created")[0]
		if got.Message == nil || got.Message.Body != "" || got.Message.SelfDeleting == nil || *got.Message.SelfDeleting != *sent.SelfDeleting {
			t.Errorf("%s received %+v", b.who.name, got.Message)
		}
	}
	if opened := a.opens(t, bob, acme, sent); opened.Body != "the code is 4711" || opened.SecondsLeft < 590 || opened.SecondsLeft > 600 {
		t.Errorf("bob reads %+v", opened)
	}
	if got := adaTab.hears(t, "message.opened")[0]; got.MessageID != sent.Id || got.ConversationID != general.Id || *got.Opened != 1 || *got.Readers != 2 {
		t.Errorf("ada heard %+v", got)
	}
	for _, b := range []*tab{bobTab, bobPhone} {
		if got := b.hears(t, "openings.changed")[0]; got.SpaceID != acme.Id || got.MessageID != uuid.Nil {
			t.Errorf("%s heard %+v", b.who.name, got)
		}
	}
	// Opening it again, on the other device, is no news.
	a.opens(t, bob, acme, sent)
	l.quiet(t, all...)

	if got := a.openings(t, bob, acme); len(got) != 1 || got[0].MessageId != sent.Id || got[0].SecondsLeft < 590 {
		t.Errorf("bob has opened %+v", got)
	}
	if got := a.openings(t, cy, acme); len(got) != 0 {
		t.Errorf("cy has opened %+v", got)
	}
	count := messagePath(acme, general.Id, sent.Id) + "/openings"
	if got := into[openapi.MessageOpeningCount](t, a.call(t, ada, http.MethodGet, count, nil), http.StatusOK); got.Opened != 1 || got.Readers != 2 {
		t.Errorf("ada sees %+v", got)
	}
	if got := a.call(t, bob, http.MethodGet, count, nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("bob asks how many: %d %s", got.status, got.body)
	}

	// Once bob's time is over, the route says so; everybody hears of the deletion as of every other.
	a.sql(t, "update message_openings set opened_at = opened_at - interval '10 minutes'")
	if got := a.call(t, bob, http.MethodPost, openingPath(acme, sent), nil); !got.failed(t, http.StatusGone, "opening_ended") {
		t.Errorf("after the end: %d %s", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, general.Id, sent.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: %d %s", got.status, got.body)
	}
	for _, b := range all {
		if got := b.awaits(t, "message.updated"); got.Message == nil || got.Message.Id != sent.Id || got.Message.DeletedAt == nil || got.Message.SelfDeleting != nil {
			t.Errorf("%s received %+v", b.who.name, got.Message)
		}
	}
	if got := a.call(t, cy, http.MethodPost, openingPath(acme, sent), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("of a deleted message: %d %s", got.status, got.body)
	}
}

// Off until an owner allows it: an admin changes every other setting, not this one.
func TestOnlyAnOwnerAllowsSelfDeletingMessages(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, bob, "member")
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, member.Id), object{"role": "admin"}); got.status != http.StatusOK {
		t.Fatalf("role: %d %s", got.status, got.body)
	}
	general := a.mainChannel(t, ada, acme)
	change := func(who *person, settings object) answer {
		t.Helper()
		current := into[openapi.Space](t, a.call(t, who, http.MethodGet, spacePath(acme), nil), http.StatusOK)
		return a.call(t, who, http.MethodPatch, spacePath(acme), object{"settings": settings}, ifMatch(current.Etag))
	}
	allowed := func() bool {
		t.Helper()
		return into[openapi.Space](t, a.call(t, bob, http.MethodGet, spacePath(acme), nil), http.StatusOK).Settings.SelfDeletingMessages
	}
	if allowed() {
		t.Fatal("a new Space allows them")
	}
	for _, who := range []*person{ada, bob} {
		if got := a.sendCovered(t, who, acme, general.Id, "secret"); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s sends one: %d %s", who.name, got.status, got.body)
		}
	}
	if got := change(bob, object{"selfDeletingMessages": true, "membersMayInvite": true}); !got.failed(t, http.StatusForbidden, "forbidden") || allowed() {
		t.Errorf("an admin allows them: %d %s", got.status, got.body)
	}
	if got := change(ada, object{"selfDeletingMessages": true}); got.status != http.StatusOK || !allowed() {
		t.Fatalf("an owner allows them: %d %s", got.status, got.body)
	}
	changed := entry(t, a.allAuditEvents(t, ada, acme, "", 100), "space.updated")
	if fields, ok := changed.Data["changed"].([]any); !ok || len(fields) != 1 || fields[0] != "settings.selfDeletingMessages" {
		t.Errorf("audit log: %+v", changed)
	}
	sent := a.covers(t, ada, acme, general.Id, "secret")
	if got := change(bob, object{"selfDeletingMessages": false}); !got.failed(t, http.StatusForbidden, "forbidden") || !allowed() {
		t.Errorf("an admin switches them off: %d %s", got.status, got.body)
	}
	if got := change(ada, object{"selfDeletingMessages": false}); got.status != http.StatusOK || allowed() {
		t.Errorf("an owner switches them off: %d %s", got.status, got.body)
	}
	// No new one, while the one that is there runs out as it would have.
	if got := a.sendCovered(t, ada, acme, general.Id, "secret"); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("ada sends one afterwards: %d %s", got.status, got.body)
	}
	if got := a.opens(t, bob, acme, sent); got.Body != "secret" {
		t.Errorf("bob reads %+v", got)
	}
}

// Neither a bot nor an application a person has connected sends one or opens one, and somebody of another Space finds
// nothing, with the message or without.
func TestNoBotApplicationOrStrangerOpensASelfDeletingMessage(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	a.join(t, ada, acme, bob, "member")
	a.spaceSettings(t, ada, acme, object{"selfDeletingMessages": true})
	a.openToApps(t, acme, true)
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Helper")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	token := a.token(t, ada, acme, bot.Id, "messages:write", "messages:read").Secret
	sent := a.covers(t, ada, acme, general.Id, "the code is xylophone <@"+bot.Id.String()+">")

	for _, path := range []string{openingPath(acme, sent), openingPath(acme, sent) + "s", spacePath(acme, "/message-openings")} {
		method := http.MethodGet
		if path == openingPath(acme, sent) {
			method = http.MethodPost
		}
		if got := a.asBot(t, token, method, path, nil); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("the bot, %s %s: %d %s", method, path, got.status, got.body)
		}
		if got := a.call(t, eve, method, path, nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("a stranger, %s %s: %d %s", method, path, got.status, got.body)
		}
	}
	// Through a Space of their own neither.
	if got := a.call(t, eve, http.MethodPost, openingPath(globex, sent), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a stranger, through their own Space: %d %s", got.status, got.body)
	}
	if got := a.asBot(t, token, http.MethodPost, conversationPath(acme, general.Id, "/messages"), coveredBody("beep")); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("the bot sends one: %d %s", got.status, got.body)
	}
	// Alone with a bot, nobody could ever open it.
	if got := a.sendCovered(t, ada, acme, a.direct(t, ada, acme, bot.Id).Id, "the code is 4711"); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("to the bot alone: %d %s", got.status, got.body)
	}

	assistant := a.application(t, a.connected(t, bob, true, acme).AccessToken, "")
	for tool, arguments := range map[string]object{
		"read_messages":   {"conversation": general.Id.String()},
		"search_messages": {"query": "xylophone"},
	} {
		if got, code := assistant.use(t, tool, arguments); code != "" || strings.Contains(got, "xylophone") {
			t.Errorf("%s: %s %s", tool, code, got)
		}
	}
	read, _ := assistant.use(t, "read_messages", object{"conversation": general.Id.String()})
	if !strings.Contains(read, `"selfDeleting":true`) {
		t.Errorf("the application does not learn that a message is covered: %s", read)
	}
	if got := a.count(t, "select count(*) from message_openings"); got != 0 {
		t.Errorf("%d openings", got)
	}
}

// A shared channel takes none: the copy in the other Space would be out of reach. A channel with one in it can be shared
// later, and what is there stays in its own Space.
func TestASharedChannelTakesNoSelfDeletingMessage(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	a.spaceSettings(t, s.ada, s.acme, object{"selfDeletingMessages": true})
	if got := a.sendCovered(t, s.ada, s.acme, s.launch.Id, "the code is 4711"); !got.failed(t, http.StatusConflict, "channel_shared") {
		t.Errorf("in a shared channel: %d %s", got.status, got.body)
	}
	later := a.channel(t, s.ada, s.acme, "later", nil)
	covered := a.covers(t, s.ada, s.acme, later.Id, "the code is 4711")
	_, token := a.channelInvitation(t, s.ada, s.acme, later.Id)
	there := into[openapi.SharedChannelCreated](t, a.call(t, s.bob, http.MethodPost, spacePath(s.globex, "/shared-channels"),
		object{"token": token, "name": "acme-later", "memberIds": []uuid.UUID{}}), http.StatusCreated).Conversation
	eventually(t, "the channel linked", func() bool { return a.conversation(t, s.ada, s.acme, later.Id).Shared != nil })
	a.say(t, s.ada, s.acme, later.Id, "from now on")
	eventually(t, "what is said from now on", func() bool { return len(a.history(t, s.bob, s.globex, there.Id, "")) > 0 })
	// Deleting it reaches the other side as little as sending it did.
	if got := a.call(t, s.ada, http.MethodDelete, conversationPath(s.acme, later.Id, "/messages/"+covered.Id.String()), nil); got.status >= 300 {
		t.Fatalf("delete: %d %s", got.status, got.body)
	}
	a.say(t, s.ada, s.acme, later.Id, "and after it")
	eventually(t, "what is said after it", func() bool { return len(a.history(t, s.bob, s.globex, there.Id, "")) > 1 })
	if got := a.history(t, s.bob, s.globex, there.Id, ""); len(got) != 2 || got[0].Body != "from now on" || got[1].Body != "and after it" {
		t.Errorf("the other Space has %+v", got)
	}
}

// Nothing of the text leaves the installation or stands in a file somebody else gets: not a notification, an e-mail, a
// call to a subscribed system, a workflow, or the export of the Space. The author's own export has it while it exists.
func TestNothingOfASelfDeletingMessageLeavesItsTable(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "member")
	a.spaceSettings(t, ada, acme, object{"selfDeletingMessages": true})
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Helper")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	receiver := a.eventReceiver(t)
	a.subscribe(t, ada, acme, bot.Id, object{"url": receiver.url, "eventTypes": []string{"bot.mentioned", "message.created"}})
	flow := a.running(t, ada, acme, general.Id, "Codes", object{
		"trigger": keywords(false, "xylophone"),
		"steps":   []object{sendStep("{{trigger.message.text}}", object{"kind": "thread"})},
	})
	thumb := a.running(t, ada, acme, general.Id, "Thumbs", object{
		"trigger": object{"kind": "reaction_added", "emoji": "👍"},
		"steps":   []object{sendStep("{{trigger.message.text}}", object{"kind": "thread"})},
	})
	a.startWorker(t)

	sent := a.covers(t, ada, acme, general.Id, "<@"+bobMember.Id.String()+"> <@"+bot.Id.String()+"> the code is xylophone")
	if got := a.call(t, cy, http.MethodPut, reactionPath(acme, general.Id, sent.Id, "👍"), nil); got.status >= 300 {
		t.Fatalf("react: %d %s", got.status, got.body)
	}
	silent := func(where string, content []byte) {
		t.Helper()
		if strings.Contains(string(content), "xylophone") {
			t.Errorf("%s has the text: %s", where, content)
		}
	}

	// The subscribed bot hears that there is a message, once, and not that it is named in it.
	if n := a.count(t, "select count(*) from event_deliveries where event_type <> 'challenge'"); n != 1 {
		t.Errorf("%d calls to the bot, want one", n)
	}
	heard := receiver.awaitOne(t, openapi.CallMessageCreated)
	if got := heard.call.Message; got == nil || got.Id != sent.Id || got.Body != "" || got.SelfDeleting == nil || len(got.Mentions) != 0 {
		t.Errorf("the bot heard %+v", got)
	}
	silent("a call to a subscribed system", heard.body)
	a.workflowsDone(t)
	if n := a.runsOf(t, flow.Id) + a.runsOf(t, thumb.Id); n != 0 {
		t.Errorf("%d workflow runs", n)
	}

	// Bob is named, and hears of it, in his language, without what it says.
	eventually(t, "bob's notification", func() bool {
		return a.count(t, "select count(*) from notifications where message_id = $1 and member_id = $2", sent.Id, bobMember.Id) == 1
	})
	told := a.call(t, bob, http.MethodGet, notificationPath(acme, sent.Id), nil)
	if notification := into[openapi.Notification](t, told, http.StatusOK); !strings.Contains(notification.Body, "Self-deleting message") {
		t.Errorf("bob is told %+v", notification)
	}
	silent("the notification", told.body)
	a.opens(t, bob, acme, sent)
	a.sql(t, "update messages set created_at = created_at - interval '20 minutes'")
	a.sql(t, "update notifications set created_at = created_at - interval '20 minutes'")
	if err := a.digest(t, acme, bobMember.Id); err != nil {
		t.Fatalf("e-mail: %v", err)
	}
	for _, message := range a.outbox.To(bob.email) {
		silent("the e-mail", []byte(message.Subject+message.Body+message.HTML))
	}
	for _, path := range []string{
		conversationPath(acme, general.Id, "/messages"), spacePath(acme, "/conversations"), spacePath(acme, "/activity"),
		spacePath(acme, "/messages?query=xylophone"), spacePath(acme, "/audit-events"), versionsPath(acme, general.Id, sent.Id),
	} {
		for _, who := range []*person{ada, bob} {
			got := a.call(t, who, http.MethodGet, path, nil)
			if got.status >= 500 {
				t.Errorf("GET %s: %d", path, got.status)
			}
			silent("GET "+path, got.body)
		}
	}

	space, file := exportedWithBody[openapi.SpaceExport](t, a, ada, spacePath(acme, "/export"), "nacho-acme")
	// It names the keyword of the workflow, which is no text of the message.
	silent("the export of the Space", []byte(strings.ReplaceAll(string(file), `["xylophone"]`, "")))
	marked := func(message openapi.ExportedMessage) bool {
		return message.Id == sent.Id && message.SelfDeleting != nil
	}
	if !slices.ContainsFunc(space.Messages, marked) {
		t.Errorf("the export of the Space does not say that the message deletes itself: %s", file)
	}
	mine, file := exportedWithBody[openapi.AccountExport](t, a, ada, "/api/v1/account/export", "nacho-account")
	if !strings.Contains(string(file), "the code is xylophone") || len(*mine.Spaces[0].Openings) != 0 {
		t.Errorf("the author's export lacks the text, or has openings: %s", file)
	}
	theirs, file := exportedWithBody[openapi.AccountExport](t, a, bob, "/api/v1/account/export", "nacho-account")
	silent("the export of who opened it", file)
	if openings := *theirs.Spaces[0].Openings; len(openings) != 1 || openings[0].MessageId != sent.Id {
		t.Errorf("bob's export has the openings %+v", openings)
	}
}
