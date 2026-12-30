//go:build integration

package api_test

import (
	"net/http"
	"slices"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// Who reaches the acknowledgements of a message, and who hears of them (docs/specification.md 3.7). What they do has its
// tests in internal/chat.

func acknowledgementPath(space openapi.Space, message openapi.Message) string {
	return messagePath(space, message.ConversationId, message.Id) + "/acknowledgement"
}

// asks sends a message with a priority and the request to acknowledge it.
func (a *app) asks(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, text, priority string) openapi.Message {
	t.Helper()
	sent := a.call(t, who, http.MethodPost, conversationPath(space, conversation, "/messages"),
		object{"clientId": uuid.NewString(), "body": text, "priority": priority, "acknowledgementRequested": true})
	return into[openapi.Message](t, sent, http.StatusCreated)
}

// acknowledgedMembers returns the members a list of the acknowledgements names.
func acknowledgedMembers(t *testing.T, got answer) []openapi.MemberRef {
	t.Helper()
	var members []openapi.MemberRef
	for _, entry := range into[openapi.AcknowledgementList](t, got, http.StatusOK).Items {
		members = append(members, entry.Member)
	}
	return members
}

func TestAnAcknowledgementReachesEverybodyInTheConversation(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	town := a.channel(t, ada, acme, "town", nil)
	a.addTo(t, ada, acme, town.Id, bobMember.Id)
	l := a.startRealtime(t)
	adaTab, bobTab, bobPhone, cyTab := l.open(t, ada), l.open(t, bob), l.open(t, bob), l.open(t, cy)
	inside := []*tab{adaTab, bobTab, bobPhone}
	said := a.asks(t, ada, acme, town.Id, "read this", "urgent")
	for _, b := range inside {
		got := b.hears(t, "message.created")[0].Message
		if got.Priority == nil || *got.Priority != openapi.Urgent || got.Acknowledgement == nil || got.Acknowledgement.Count != 0 || got.Acknowledgement.Acknowledged != nil {
			t.Errorf("%s heard of the message as %v, %+v", b.who.name, got.Priority, got.Acknowledgement)
		}
	}

	into[openapi.Message](t, a.call(t, bob, http.MethodPut, acknowledgementPath(acme, said), nil), http.StatusOK)
	for _, b := range inside {
		got := b.hears(t, "message.updated")[0]
		// The event is everybody's: it says how many there are and who it was, and nothing about the reader.
		if given := got.Message.Acknowledgement; given == nil || given.Count != 1 || given.Acknowledged != nil || given.AcknowledgedAt != nil {
			t.Errorf("%s heard of the message with %+v", b.who.name, given)
		}
		if got.Acknowledgement == nil || got.Acknowledgement.MemberId != bobMember.Id || !got.Acknowledgement.Added || got.Acknowledgement.AcknowledgedAt == nil {
			t.Errorf("%s heard of the acknowledgement as %+v", b.who.name, got.Acknowledgement)
		}
	}
	// The same once more is no news, and a reaction to the message names nobody who acknowledged.
	into[openapi.Message](t, a.call(t, bob, http.MethodPut, acknowledgementPath(acme, said), nil), http.StatusOK)
	a.call(t, ada, http.MethodPut, reactionPath(acme, town.Id, said.Id, "👀"), nil)
	for _, b := range inside {
		got := b.hears(t, "message.updated")[0]
		if got.Acknowledgement != nil || got.Message.Acknowledgement.Count != 1 || got.Message.Acknowledgement.Acknowledged != nil {
			t.Errorf("%s heard of the reaction with %+v, %+v", b.who.name, got.Acknowledgement, got.Message.Acknowledgement)
		}
	}
	for range 2 {
		if got := a.call(t, bob, http.MethodDelete, acknowledgementPath(acme, said), nil); got.status != http.StatusNoContent {
			t.Fatalf("take back: status %d, body %q", got.status, got.body)
		}
	}
	for _, b := range inside {
		got := b.hears(t, "message.updated")[0]
		if got.Acknowledgement == nil || got.Acknowledgement.Added || got.Acknowledgement.AcknowledgedAt != nil || got.Message.Acknowledgement.Count != 0 {
			t.Errorf("%s heard that it was taken back as %+v", b.who.name, got.Acknowledgement)
		}
	}
	l.quiet(t, append(inside, cyTab)...)

	// The messages of a thread come with their root, with its priority; its number changes there as well.
	into[openapi.Message](t, a.call(t, bob, http.MethodPut, acknowledgementPath(acme, said), nil), http.StatusOK)
	a.reply(t, bob, acme, town.Id, said.Id, "done")
	thread := into[openapi.Thread](t, a.call(t, ada, http.MethodGet, threadPath(acme, town.Id, said.Id), nil), http.StatusOK)
	if thread.Root.Priority == nil || thread.Root.Acknowledgement == nil || thread.Root.Acknowledgement.Count != 1 {
		t.Errorf("the thread shows its root with %v, %+v", thread.Root.Priority, thread.Root.Acknowledgement)
	}

	// Somebody whose account is gone stays in the list without a name.
	a.addTo(t, ada, acme, town.Id, cyMember.Id)
	into[openapi.Message](t, a.call(t, cy, http.MethodPut, acknowledgementPath(acme, said), nil), http.StatusOK)
	if deleted := a.deleteAccount(t, cy, cy.email); deleted.status != http.StatusNoContent {
		t.Fatalf("deletion: status %d, body %q", deleted.status, deleted.body)
	}
	if err := a.finishDeletion(t, cy); err != nil {
		t.Fatal(err)
	}
	given := acknowledgedMembers(t, a.call(t, ada, http.MethodGet, acknowledgementPath(acme, said)+"s", nil))
	if len(given) != 2 || given[0].Name != "Bob" || given[1].Id != cyMember.Id || given[1].Name != "" {
		t.Errorf("after cy's account is deleted: %+v", given)
	}
}

func TestGuestsAcknowledgeAndBotsDoNot(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	g := a.guestWorld(t)
	stranger := a.person(t, "stranger")
	globex := a.space(t, stranger, "globex")
	// Mia belongs to the channel for a while: the guest does not see her afterwards.
	mia := g.member
	said := a.asks(t, g.ada, g.space, g.shared.Id, "read this", "important")
	path := acknowledgementPath(g.space, said)
	a.sql(t, "insert into message_acknowledgements (space_id, message_id, member_id) values ($1, $2, $3)", g.space.Id, said.Id, mia)

	got := into[openapi.Message](t, a.call(t, g.gil, http.MethodPut, path, nil), http.StatusOK)
	if got.Acknowledgement.Count != 2 || !*got.Acknowledgement.Acknowledged {
		t.Errorf("the guest acknowledged: %+v", got.Acknowledgement)
	}
	given := acknowledgedMembers(t, a.call(t, g.gil, http.MethodGet, path+"s?state=given", nil))
	if len(given) != 2 || given[0].Id != mia || given[0].AvatarUrl != nil || given[1].Id != g.gilMember {
		t.Errorf("the guest sees that %+v acknowledged", given)
	}
	if missing := acknowledgedMembers(t, a.call(t, g.gil, http.MethodGet, path+"s?state=missing", nil)); len(missing) != 1 || missing[0].Id != g.kimMember {
		t.Errorf("the guest sees %+v missing", missing)
	}
	if got := a.call(t, g.gil, http.MethodGet, path+"s?state=late", nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("a list that does not exist: status %d, body %q", got.status, got.body)
	}

	// A bot sets both, reads who acknowledged, and acknowledges nothing itself.
	bot := a.bot(t, g.ada, g.space, "Release")
	a.addTo(t, g.ada, g.space, g.shared.Id, bot.Id)
	secret := a.token(t, g.ada, g.space, bot.Id, "messages:write", "messages:read").Secret
	fromBot := into[openapi.Message](t, a.asBot(t, secret, http.MethodPost, conversationPath(g.space, g.shared.Id, "/messages"),
		object{"clientId": uuid.NewString(), "body": "the release is out", "priority": "urgent", "acknowledgementRequested": true}), http.StatusCreated)
	if fromBot.Priority == nil || *fromBot.Priority != openapi.Urgent || fromBot.Acknowledgement == nil {
		t.Errorf("the message of the bot is %v, %+v", fromBot.Priority, fromBot.Acknowledgement)
	}
	into[openapi.Message](t, a.call(t, g.kim, http.MethodPut, acknowledgementPath(g.space, fromBot), nil), http.StatusOK)
	if read := acknowledgedMembers(t, a.asBot(t, secret, http.MethodGet, acknowledgementPath(g.space, fromBot)+"s", nil)); len(read) != 1 || read[0].Id != g.kimMember {
		t.Errorf("the bot reads that %+v acknowledged", read)
	}
	if missing := acknowledgedMembers(t, a.call(t, g.ada, http.MethodGet, path+"s?state=missing", nil)); slices.ContainsFunc(missing, func(member openapi.MemberRef) bool { return member.Id == bot.Id }) {
		t.Errorf("the bot is missing: %+v", missing)
	}
	for _, method := range []string{http.MethodPut, http.MethodDelete} {
		if got := a.asBot(t, secret, method, path, nil); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s by a bot: status %d, body %q", method, got.status, got.body)
		}
		if got := a.call(t, g.ada, method, path, nil); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s by the author: status %d, body %q", method, got.status, got.body)
		}
		// Who is not in a private channel, in another space, or in this one with a message of another, finds nothing.
		locked := messagePath(g.space, g.vault.Id, g.locked) + "/acknowledgement"
		if got := a.call(t, g.kim, method, locked, nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s in a private channel of others: status %d, body %q", method, got.status, got.body)
		}
		if got := a.call(t, stranger, method, path, nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s from another space: status %d, body %q", method, got.status, got.body)
		}
		if got := a.call(t, stranger, method, acknowledgementPath(globex, said), nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s under another space: status %d, body %q", method, got.status, got.body)
		}
	}
	if got := a.call(t, stranger, http.MethodGet, path+"s", nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the list from another space: status %d, body %q", got.status, got.body)
	}
	// A reply knows neither field.
	reply := into[openapi.Message](t, a.call(t, g.gil, http.MethodPost, messagePath(g.space, g.shared.Id, said.Id)+"/replies",
		object{"clientId": uuid.NewString(), "body": "fine", "priority": "urgent", "acknowledgementRequested": true, "alsoInConversation": true}), http.StatusCreated)
	if reply.Priority != nil || reply.Acknowledgement != nil {
		t.Errorf("the reply is %v, %+v", reply.Priority, reply.Acknowledgement)
	}
	if got := a.call(t, g.ada, http.MethodPost, conversationPath(g.space, g.shared.Id, "/messages"),
		object{"clientId": uuid.NewString(), "body": "x", "priority": "extreme"}); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("a level that does not exist: status %d, body %q", got.status, got.body)
	}
}

func TestAnExportSaysHowAMessageWasMarkedAndWhoAcknowledgedIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	a.say(t, ada, acme, general.Id, "plain")
	said := a.asks(t, ada, acme, general.Id, "read this", "urgent")
	a.asks(t, ada, acme, general.Id, "read that", "important")
	gone := a.asks(t, ada, acme, general.Id, "a mistake", "important")
	for _, message := range []openapi.Message{said, gone} {
		into[openapi.Message](t, a.call(t, bob, http.MethodPut, acknowledgementPath(acme, message), nil), http.StatusOK)
	}
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, general.Id, gone.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	// What a pod of the previous release leaves behind on a message it deletes.
	a.sql(t, "insert into message_acknowledgements (space_id, message_id, member_id) values ($1, $2, $3)", acme.Id, gone.Id, bobMember.Id)
	a.schedule(t, ada, acme, general.Id, object{"body": "later", "priority": "important", "acknowledgementRequested": true})

	export := exported[openapi.SpaceExport](t, a, ada, spacePath(acme, "/export"), "nacho-acme")
	own := exported[openapi.AccountExport](t, a, ada, "/api/v1/account/export", "nacho-account")
	for what, messages := range map[string][]openapi.ExportedMessage{"the space": export.Messages, "the account": own.Spaces[0].Messages} {
		if plain := byBody(t, messages, "plain"); plain.Priority != nil || plain.Acknowledgements != nil {
			t.Errorf("%s: a message without a mark is %v, %+v", what, plain.Priority, plain.Acknowledgements)
		}
		marked := byBody(t, messages, "read this")
		if marked.Priority == nil || *marked.Priority != openapi.Urgent || marked.Acknowledgements == nil || len(*marked.Acknowledgements) != 1 ||
			(*marked.Acknowledgements)[0].MemberId != bobMember.Id || (*marked.Acknowledgements)[0].AcknowledgedAt.IsZero() {
			t.Errorf("%s: %v, %+v", what, marked.Priority, marked.Acknowledgements)
		}
		if waiting := byBody(t, messages, "read that"); waiting.Acknowledgements == nil || len(*waiting.Acknowledgements) != 0 {
			t.Errorf("%s: a message nobody has acknowledged says %+v", what, waiting.Acknowledgements)
		}
	}
	if later := own.Spaces[0].ScheduledMessages; len(later) != 1 || later[0].Priority == nil || !*later[0].AcknowledgementRequested {
		t.Errorf("the scheduled message in the export: %+v", later)
	}
	// What a person confirmed is in theirs, without the message, and not in that of anybody else.
	of := exported[openapi.AccountExport](t, a, bob, "/api/v1/account/export", "nacho-account").Spaces[0].Acknowledgements
	if of == nil || len(*of) != 1 || (*of)[0].MessageId != said.Id || (*of)[0].ConversationId != general.Id || (*of)[0].AcknowledgedAt.IsZero() {
		t.Errorf("bob's own acknowledgements: %+v", of)
	}
	if mine := own.Spaces[0].Acknowledgements; mine == nil || len(*mine) != 0 {
		t.Errorf("ada's own acknowledgements: %+v", mine)
	}
}
