//go:build integration

package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
)

// tryForward forwards a message into a conversation and returns what the API answered.
func (a *app) tryForward(t *testing.T, who *person, space openapi.Space, conversation, message uuid.UUID, comment string) answer {
	t.Helper()
	return a.call(t, who, http.MethodPost, conversationPath(space, conversation, "/messages"),
		object{"clientId": uuid.NewString(), "body": comment, "forward": object{"messageId": message}})
}

func (a *app) forward(t *testing.T, who *person, space openapi.Space, conversation, message uuid.UUID, comment string) openapi.Message {
	t.Helper()
	sent := into[openapi.Message](t, a.tryForward(t, who, space, conversation, message, comment), http.StatusCreated)
	if sent.Forwarded == nil {
		t.Fatalf("the message forwards nothing: %+v", sent)
	}
	return sent
}

func (a *app) remove(t *testing.T, who *person, space openapi.Space, conversation, message uuid.UUID) {
	t.Helper()
	if got := a.call(t, who, http.MethodDelete, messagePath(space, conversation, message), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
}

// emptied checks that nothing but the author and the time is left of what a message forwards.
func emptied(t *testing.T, where string, message openapi.Message, author string, said time.Time) {
	t.Helper()
	got := message.Forwarded
	if got == nil {
		t.Errorf("%s: the message forwards nothing any more: %+v", where, message)
		return
	}
	if !got.OriginalDeleted || got.Body != "" || len(got.Attachments) != 0 || len(got.Withheld) != 0 || len(got.Mentions) != 0 ||
		len(got.CustomEmoji) != 0 || got.Origin != nil || got.Place != nil || (message.Previews != nil && len(*message.Previews) != 0) {
		t.Errorf("%s: after the original is deleted, the message forwards %+v with the previews %+v", where, *got, message.Previews)
	}
	if got.AuthorName != author || !got.CreatedAt.Equal(said) {
		t.Errorf("%s: the block names %q at %s, want %q at %s", where, got.AuthorName, got.CreatedAt, author, said)
	}
}

// A forwarded message is a message of whoever forwards, with a sentence of their own and a copy of the original below it
// (docs/specification.md 3.32): what happens to the original later does not reach it, except that it is deleted.
func TestAForwardedMessageCarriesACopy(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	random := a.channel(t, ada, acme, "random", nil)
	a.addTo(t, ada, acme, random.Id, bobMember.Id)
	original := a.say(t, bob, acme, general.Id, "the *numbers* of July, "+mention(bobMember.Id))

	request := object{"clientId": uuid.NewString(), "body": "please have a look", "forward": object{"messageId": original.Id}}
	path := conversationPath(acme, random.Id, "/messages")
	sent := into[openapi.Message](t, a.call(t, ada, http.MethodPost, path, request), http.StatusCreated)
	if sent.Author.Name != "Ada" || sent.Body != "please have a look" || sent.Seq != 1 || sent.Kind != openapi.Text || len(sent.Mentions) != 0 {
		t.Errorf("the forwarding message = %+v, want an ordinary one of ada", sent)
	}
	block := sent.Forwarded
	if block == nil || block.Author == nil || block.Author.Id != bobMember.Id || block.AuthorName != "Bob" || block.Body != original.Body ||
		!block.CreatedAt.Equal(original.CreatedAt) || block.Kind != openapi.Text || block.OriginalDeleted || !slices.Equal(refNames(block.Mentions), []string{"Bob"}) {
		t.Fatalf("the message carries %+v, want what bob said", block)
	}
	if block.Place == nil || *block.Place != openapi.ForwardPlaceChannel || block.Origin == nil || block.Origin.ConversationId != general.Id ||
		block.Origin.MessageId != original.Id || block.Origin.Permalink != original.Permalink {
		t.Errorf("the block says of its place %+v, %+v", block.Place, block.Origin)
	}
	// The same request again is the message there is.
	if again := into[openapi.Message](t, a.call(t, ada, http.MethodPost, path, request), http.StatusOK); again.Id != sent.Id || again.Forwarded == nil {
		t.Errorf("sent twice, the message is %s with %+v", again.Id, again.Forwarded)
	}

	// The original goes on without its copy.
	a.edit(t, bob, acme, general.Id, original.Id, "the numbers of August")
	if got := a.lastOf(t, bob, acme, random.Id); got.Forwarded == nil || got.Forwarded.Body != original.Body {
		t.Errorf("after the edit of the original the block is %+v", got.Forwarded)
	}
	// An edit changes the comment and nothing else, and may take it away.
	edited := a.edit(t, ada, acme, random.Id, sent.Id, "for tomorrow")
	if edited.Body != "for tomorrow" || edited.EditedAt == nil || edited.Forwarded == nil || edited.Forwarded.Body != original.Body {
		t.Errorf("after the edit of the comment the message is %+v with %+v", edited, edited.Forwarded)
	}
	if edited = a.edit(t, ada, acme, random.Id, sent.Id, ""); edited.Body != "" || edited.Forwarded == nil {
		t.Errorf("without its comment the message is %+v", edited)
	}
	if got := a.call(t, bob, http.MethodPatch, messagePath(acme, random.Id, sent.Id), object{"body": "mine"}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("the author of the original edits the comment: status %d, body %q", got.status, got.body)
	}
	if got := a.found(t, ada, acme, "July"); !slices.Equal(got, []string{""}) {
		t.Errorf("the search for the forwarded text finds %q, want the message that forwards it", got)
	}
	if got := a.found(t, ada, acme, "numbers", "conversationId="+random.Id.String()); !slices.Equal(got, []string{""}) {
		t.Errorf("the search in the target finds %q", got)
	}

	// With the original its copy goes, in the same moment and for everybody.
	live := a.startRealtime(t)
	bobTab := live.open(t, bob)
	a.remove(t, bob, acme, general.Id, original.Id)
	for _, heard := range bobTab.hears(t, "message.updated", "message.updated") {
		if heard.Message.Id == original.Id {
			continue
		}
		emptied(t, "the event", *heard.Message, "Bob", original.CreatedAt)
		if heard.Message.Revision <= edited.Revision {
			t.Errorf("the event has the revision %d, %d before: a client would keep the old state", heard.Message.Revision, edited.Revision)
		}
	}
	last := a.lastOf(t, bob, acme, random.Id)
	emptied(t, "the history", last, "Bob", original.CreatedAt)
	if last.EditedAt == nil || last.DeletedAt != nil {
		t.Errorf("the message itself is now %+v", last)
	}
	if got := a.found(t, ada, acme, "July"); len(got) != 0 {
		t.Errorf("after the original is deleted the search finds %q", got)
	}
	if n := a.count(t, "select count(*) from message_forwards where body <> '' or withheld <> '[]'"); n != 0 {
		t.Error("the text of the copy is still stored")
	}
	// What is left can be edited and deleted like any message.
	if got := a.edit(t, ada, acme, random.Id, sent.Id, "never mind"); got.Body != "never mind" || got.Forwarded == nil {
		t.Errorf("a comment on what is gone = %+v", got)
	}
	a.remove(t, ada, acme, random.Id, sent.Id)
	if got := a.lastOf(t, bob, acme, random.Id); got.DeletedAt == nil || got.Forwarded != nil {
		t.Errorf("the deleted message still forwards %+v", got.Forwarded)
	}
	if n := a.count(t, "select count(*) from message_forwards"); n != 0 {
		t.Errorf("%d copies are left of a deleted message", n)
	}
}

// What stands next to the author of the original stands next to them in the block: the name a webhook gave itself (3.23),
// and the application the author wrote it through (3.30). Of a text that a model may have written, forwarding fetches no
// preview either, only of the comment (docs/specification.md 3.32).
func TestAForwardedMessageKeepsItsLabelAndApplication(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	pages := a.site(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	general := a.mainChannel(t, ada, acme)
	random := a.channel(t, ada, acme, "random", nil)

	alerts := a.webhook(t, ada, acme, general.Id, object{"bot": object{"name": "Alerts"}})
	posted := into[openapi.IncomingWebhookPosted](t, a.hook(t, alerts.Url, object{"text": "Deploy done", "username": "CI", "iconEmoji": "🚀"}, nil), http.StatusOK)
	block := a.forward(t, ada, acme, random.Id, posted.Id, "").Forwarded
	if block.AuthorName != "Alerts" || block.Label == nil || block.Label.Name == nil || *block.Label.Name != "CI" || block.Label.Emoji == nil || *block.Label.Emoji != "🚀" || block.Via != nil {
		t.Errorf("the block of a webhook's message is %+v with the label %+v", block, block.Label)
	}

	assistant := a.application(t, a.connected(t, ada, true, acme).AccessToken, "")
	written := ask[writtenAnswer](t, assistant, "send_message", object{
		"conversation": general.Id.String(), "text": "see " + pages.url("/model"), "clientId": uuid.NewString(),
	})
	original, err := uuid.Parse(written.Message.ID)
	if err != nil {
		t.Fatal(err)
	}
	a.startWorker(t)
	sent := a.forward(t, ada, acme, random.Id, original, "compare "+pages.url("/article"))
	if !wrote(openapi.Message{Via: sent.Forwarded.Via}) || sent.Via != nil {
		t.Errorf("the message through %v forwards one through %v", sent.Via, sent.Forwarded.Via)
	}
	// Forwarded on, and after an edit of the comment, it is the same text.
	silent := a.forward(t, ada, acme, random.Id, original, "")
	again := a.forward(t, ada, acme, random.Id, silent.Id, "")
	if !wrote(openapi.Message{Via: again.Forwarded.Via}) {
		t.Errorf("forwarded on, the text came through %v", again.Forwarded.Via)
	}
	a.edit(t, ada, acme, random.Id, silent.Id, "look")
	a.settled(t, sent.Id)
	if got := a.previewStates(t, sent.Id); got != "ready" {
		t.Errorf("the previews of the comment's link and of the model's = %q, want only the first", got)
	}
	for _, id := range []uuid.UUID{silent.Id, again.Id} {
		if got := a.previewStates(t, id); got != "" {
			t.Errorf("a model's link that was forwarded has the previews %q", got)
		}
	}
	if n := pages.hitsOf("/model"); n != 0 {
		t.Errorf("the address a model wrote was called %d times", n)
	}

	a.remove(t, ada, acme, general.Id, posted.Id)
	a.remove(t, ada, acme, general.Id, original)
	for _, message := range a.history(t, ada, acme, random.Id, "") {
		if got := message.Forwarded; got == nil || !got.OriginalDeleted || got.Label != nil || got.Via != nil {
			t.Errorf("after the original is deleted the block is %+v", got)
		}
	}
	if n := a.count(t, "select count(*) from message_forwards where num_nonnulls(label_name, label_emoji, via) > 0"); n != 0 {
		t.Errorf("%d copies still hold the label or the application", n)
	}
}

// Whoever reads the target reads the block, and learns nothing about the place of the original that they could not read
// before (docs/specification.md 3.32): neither its ID nor its name, wherever the message turns up.
func TestTheOriginOfAForwardedMessageStaysWithThoseWhoReadIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "admin")
	cyMember := a.join(t, ada, acme, cy, "member")
	general := a.mainChannel(t, ada, acme)
	secret := a.channel(t, ada, acme, "merger", object{"private": true})
	a.addTo(t, ada, acme, secret.Id, cyMember.Id)
	letters := a.direct(t, ada, acme, cyMember.Id)
	lounge := a.channel(t, ada, acme, "lounge", nil)
	l := a.startRealtime(t)
	bobTab, cyTab := l.open(t, bob), l.open(t, cy)

	for _, origin := range []struct {
		where openapi.Conversation
		text  string
		place openapi.ForwardPlace
		// cyReads: cy belongs to it.
		cyReads bool
	}{
		{secret, "we buy them", openapi.ForwardPlacePrivate, true},
		{letters, "between you and me", openapi.ForwardPlacePrivate, true},
		{lounge, "coffee is ready", openapi.ForwardPlaceChannel, false},
	} {
		original := a.say(t, ada, acme, origin.where.Id, origin.text)
		sent := a.forward(t, ada, acme, general.Id, original.Id, "read this")
		if sent.Forwarded.Origin == nil || *sent.Forwarded.Place != origin.place {
			t.Errorf("ada reads the place %+v, %+v", sent.Forwarded.Place, sent.Forwarded.Origin)
		}
		if got := a.call(t, ada, http.MethodPut, conversationPath(acme, general.Id, "/pins/"+sent.Id.String()), nil); got.status != http.StatusOK && got.status != http.StatusNoContent && got.status != http.StatusCreated {
			t.Fatalf("pin: status %d, body %q", got.status, got.body)
		}
		a.reply(t, bob, acme, general.Id, sent.Id, "noted")
		a.replyToo(t, bob, acme, general.Id, sent.Id, "and for everybody")

		// Everybody here gets one and the same event, so it names the place to nobody.
		for _, b := range []*tab{bobTab, cyTab} {
			heard := b.awaits(t, "message.created").Message
			for heard.Id == original.Id {
				heard = b.awaits(t, "message.created").Message
			}
			if heard.Forwarded == nil || heard.Forwarded.Body != origin.text || heard.Forwarded.Origin != nil || *heard.Forwarded.Place != origin.place {
				t.Errorf("%s hears of %+v", b.who.name, heard.Forwarded)
			}
			for heard := b.next(t); heard.Type != "message.created" || heard.Message.Body != "and for everybody"; heard = b.next(t) {
				if heard.Message != nil && heard.Message.Forwarded != nil && heard.Message.Forwarded.Origin != nil {
					t.Errorf("%s hears with %s where the original stands", b.who.name, heard.Type)
				}
			}
		}

		a.saves(t, bob, acme, sent.Id, object{})
		reads := map[string]string{
			"message":       messagePath(acme, general.Id, sent.Id),
			"history":       conversationPath(acme, general.Id, "/messages"),
			"thread":        messagePath(acme, general.Id, sent.Id) + "/replies",
			"pins":          conversationPath(acme, general.Id, "/pins"),
			"threads":       spacePath(acme, "/threads"),
			"search":        spacePath(acme, "/messages?query="+strings.Fields(origin.text)[0]),
			"conversations": spacePath(acme, "/conversations"),
			"saved":         savedPath(acme),
			"saved entry":   savedPath(acme, "/", sent.Id.String()),
			"own export":    "/api/v1/account/export",
		}
		for what, path := range reads {
			got := a.call(t, bob, http.MethodGet, path, nil)
			if got.status != http.StatusOK {
				t.Fatalf("%s: status %d, body %q", what, got.status, got.body)
			}
			if bytes.Contains(got.body, []byte(original.Id.String())) {
				t.Errorf("%s names the original in %s to bob: %s", what, origin.where.Id, got.body)
			}
			if origin.place != openapi.ForwardPlacePrivate {
				continue
			}
			if bytes.Contains(got.body, []byte(origin.where.Id.String())) || bytes.Contains(got.body, []byte("merger")) {
				t.Errorf("%s names the conversation %s to bob: %s", what, origin.where.Id, got.body)
			}
		}
		for who, knows := range map[*person]bool{ada: true, bob: false, cy: origin.cyReads} {
			got := a.message(t, who, acme, general.Id, sent.Id).Forwarded
			if got == nil || got.Body != origin.text || got.AuthorName != "Ada" || *got.Place != origin.place || (got.Origin != nil) != knows {
				t.Errorf("%s reads %+v from %s", who.name, got, origin.where.Id)
			}
		}
		history := a.history(t, bob, acme, general.Id, "")
		at := slices.IndexFunc(history, func(message openapi.Message) bool { return message.Id == sent.Id })
		if at < 0 || history[at].Forwarded == nil || history[at].Forwarded.Origin != nil {
			t.Errorf("bob's history does not show the block as his: %+v", history)
		}
	}

	// Somebody who comes into the conversation of the original later learns the place; who leaves it, forgets it.
	sent := a.found(t, bob, acme, "buy")
	if !slices.Equal(sent, []string{"read this"}) {
		t.Fatalf("bob finds %v", sent)
	}
	message := into[openapi.SearchResultList](t, a.search(t, bob, acme, "?query=buy"), http.StatusOK).Items[0].Message
	a.addTo(t, ada, acme, secret.Id, bobMember.Id)
	if got := a.message(t, bob, acme, general.Id, message.Id).Forwarded; got.Origin == nil || got.Origin.ConversationId != secret.Id {
		t.Errorf("in the channel of the original bob reads %+v", got)
	}
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, secret.Id, "/members/"+bobMember.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove from the channel: status %d, body %q", got.status, got.body)
	}
	if got := a.message(t, bob, acme, general.Id, message.Id).Forwarded; got.Origin != nil || got.Body != "we buy them" {
		t.Errorf("out of the channel of the original bob reads %+v", got)
	}

	// The export of the owner says where the original stands only if its conversation is in the file as well.
	inExport := func(who *person) map[string]*openapi.ExportedForward {
		found := map[string]*openapi.ExportedForward{}
		export := exported[openapi.SpaceExport](t, a, who, spacePath(acme, "/export"), "nacho-acme")
		for _, message := range export.Messages {
			if message.Forwarded != nil {
				found[message.Forwarded.Body] = message.Forwarded
			}
		}
		return found
	}
	mine := inExport(ada)
	if got := mine["we buy them"]; got == nil || got.ConversationId == nil || *got.ConversationId != secret.Id || got.MessageId == nil {
		t.Errorf("ada exports %+v, want it with the place she reads", got)
	}
	a.sql(t, "update memberships set role = 'owner' where id = $1", bobMember.Id)
	theirs := inExport(bob)
	for _, text := range []string{"we buy them", "between you and me"} {
		if got := theirs[text]; got == nil || got.ConversationId != nil || got.MessageId != nil || got.AuthorId == nil {
			t.Errorf("bob exports %+v of %q, want it without a place", got, text)
		}
	}
}

// What an account downloads about itself is what it wrote (docs/specification.md 3.1): of a message it forwarded it says
// that it did and when the original was written, not what somebody else said, nor where that stands if the person cannot
// read it there.
func TestTheExportOfAnAccountLeavesOutWhatOthersSaid(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	general := a.mainChannel(t, ada, acme)
	secret := a.channel(t, ada, acme, "merger", object{"private": true})
	a.addTo(t, ada, acme, secret.Id, cyMember.Id)
	original := a.say(t, ada, acme, secret.Id, "we buy them")
	adas := a.forward(t, ada, acme, general.Id, original.Id, "")
	bobs := a.forward(t, bob, acme, general.Id, adas.Id, "")
	cys := a.forward(t, cy, acme, general.Id, original.Id, "")

	own := func(who *person, message openapi.Message) *openapi.ExportedForward {
		t.Helper()
		got := a.call(t, who, http.MethodGet, "/api/v1/account/export", nil)
		if who != ada && (bytes.Contains(got.body, []byte("we buy them")) || bytes.Contains(got.body, []byte(acme.Membership.MemberId.String()))) {
			t.Errorf("the export of %s has what ada said, or names her: %s", who.name, got.body)
		}
		for _, space := range into[openapi.AccountExport](t, got, http.StatusOK).Spaces {
			for _, exported := range space.Messages {
				if exported.Id == message.Id && exported.Forwarded != nil {
					return exported.Forwarded
				}
			}
		}
		t.Fatalf("the export of %s does not say that they forwarded", who.name)
		return nil
	}
	if got := own(ada, adas); got.Body != "we buy them" || got.AuthorId == nil || got.MessageId == nil || *got.MessageId != original.Id {
		t.Errorf("ada, who said it, exports %+v", got)
	}
	if got := own(bob, bobs); got.MessageId != nil || got.ConversationId != nil || got.AuthorId != nil || !got.CreatedAt.Equal(original.CreatedAt) {
		t.Errorf("bob, who does not read the original, exports %+v", got)
	}
	if got := own(cy, cys); got.MessageId == nil || got.ConversationId == nil || *got.ConversationId != secret.Id {
		t.Errorf("cy, who reads the original, exports %+v", got)
	}
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, secret.Id, "/members/"+cyMember.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove from the channel: status %d, body %q", got.status, got.body)
	}
	if got := own(cy, cys); got.MessageId != nil || got.ConversationId != nil {
		t.Errorf("cy, who was taken out of the channel of the original, exports %+v", got)
	}
}

// A guest reads who said what somebody forwards to them, as for every message in front of them (docs/specification.md
// 3.3), without a picture and without the place; and forwards what they read themselves.
func TestAGuestReadsAndForwardsAMessage(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	w := a.guestWorld(t)
	plan := a.say(t, w.ada, w.space, w.backroom.Id, "the plan: "+mention(w.kimMember)+" and "+mention(w.member))
	sent := a.forward(t, w.ada, w.space, w.shared.Id, plan.Id, "for you")
	raw := a.call(t, w.gil, http.MethodGet, messagePath(w.space, w.shared.Id, sent.Id), nil)
	got := into[openapi.Message](t, raw, http.StatusOK).Forwarded
	if got == nil || !strings.HasPrefix(got.Body, "the plan: ") || got.AuthorName == "" || got.Origin != nil || *got.Place != openapi.ForwardPlaceChannel {
		t.Fatalf("the guest reads %+v", got)
	}
	// Named is only whom the guest sees.
	if len(got.Mentions) != 1 || got.Mentions[0].Id != w.kimMember {
		t.Errorf("the block names %+v to the guest, want kim alone", got.Mentions)
	}
	for _, hidden := range []string{w.backroom.Id.String(), plan.Id.String()} {
		if bytes.Contains(raw.body, []byte(hidden)) {
			t.Errorf("the guest learns of %s: %s", hidden, raw.body)
		}
	}
	if answered := a.tryForward(t, w.gil, w.space, w.shared.Id, w.planned, ""); !answered.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a guest forwards what they do not read: status %d, body %q", answered.status, answered.body)
	}
	if answered := a.tryForward(t, w.gil, w.space, w.backroom.Id, w.said.Id, ""); answered.status == http.StatusCreated {
		t.Error("a guest forwards into a channel they are not in")
	}
	if own := a.forward(t, w.gil, w.space, w.shared.Id, w.said.Id, "once more").Forwarded; own.Origin == nil || own.Origin.ConversationId != w.shared.Id {
		t.Errorf("a guest forwards %+v", own)
	}
}

// A keyword starts a workflow where somebody writes it, not where they pass on a text that has it (docs/specification.md
// 3.25, 3.32).
func TestAKeywordInAForwardedMessageStartsNoWorkflow(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	support := a.channel(t, ada, acme, "support", nil)
	runbook := a.running(t, ada, acme, support.Id, "Runbook", object{
		"trigger": keywords(false, "outage"),
		"steps":   []object{sendStep("see the runbook", object{"kind": "thread"})},
	})
	original := a.say(t, ada, acme, a.mainChannel(t, ada, acme).Id, "an outage last year")
	a.forward(t, ada, acme, support.Id, original.Id, "for the records")
	a.forward(t, ada, acme, support.Id, original.Id, "")
	a.workflowsDone(t)
	if n := a.runsOf(t, runbook.Id); n != 0 {
		t.Errorf("%d runs after a keyword in what was forwarded, want none", n)
	}
	a.forward(t, ada, acme, support.Id, original.Id, "the same outage")
	a.workflowsDone(t)
	if n := a.runsOf(t, runbook.Id); n != 1 {
		t.Errorf("%d runs after a keyword in the comment, want 1", n)
	}
}

// What cannot be forwarded, by whom, and where to (docs/specification.md 3.32).
func TestWhatCannotBeForwarded(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	globex := a.space(t, eve, "globex")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	hidden := a.say(t, ada, acme, secret.Id, "for few")
	said := a.say(t, bob, acme, general.Id, "for all")
	deleted := a.say(t, bob, acme, general.Id, "too fast")
	a.remove(t, bob, acme, general.Id, deleted.Id)
	a.startCall(t, ada, acme, general.Id)
	entry := a.lastOf(t, ada, acme, general.Id)
	if entry.Kind != openapi.CallEntry {
		t.Fatalf("the last message is %+v, want the entry of the call", entry)
	}
	elsewhere := a.say(t, eve, globex, a.mainChannel(t, eve, globex).Id, "theirs")
	attached := a.upload(t, bob, acme, general.Id, "a.txt", []byte("a"))
	bot := a.bot(t, ada, acme, "Deploy")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	token := a.token(t, ada, acme, bot.Id, allScopes...)
	archived := a.channel(t, bob, acme, "old", nil)
	if got := a.patchChannel(t, ada, acme, archived, object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}
	before := a.fingerprint(t)

	to := conversationPath(acme, general.Id, "/messages")
	request := func(message uuid.UUID, more object) object {
		body := object{"clientId": uuid.NewString(), "body": "look", "forward": object{"messageId": message}}
		for key, value := range more {
			body[key] = value
		}
		return body
	}
	for name, refused := range map[string]struct {
		path   string
		body   object
		status int
		code   string
		fields []string
	}{
		"one that is unknown":             {to, request(uuid.New(), nil), http.StatusNotFound, "not_found", nil},
		"one that is not read":            {to, request(hidden.Id, nil), http.StatusNotFound, "not_found", nil},
		"one of another space":            {to, request(elsewhere.Id, nil), http.StatusNotFound, "not_found", nil},
		"one that is deleted":             {to, request(deleted.Id, nil), http.StatusNotFound, "not_found", nil},
		"the entry of a call":             {to, request(entry.Id, nil), http.StatusBadRequest, "invalid_request", []string{"forward: invalid"}},
		"with files":                      {to, request(said.Id, object{"attachments": []uuid.UUID{attached.Id}}), http.StatusBadRequest, "invalid_request", []string{"attachments: not_allowed"}},
		"with a comment that is too long": {to, request(said.Id, object{"body": strings.Repeat("x", 10001)}), http.StatusBadRequest, "invalid_request", []string{"body: too_long"}},
		"into a channel bob is not in":    {conversationPath(acme, secret.Id, "/messages"), request(said.Id, nil), http.StatusNotFound, "not_found", nil},
		"into an archived channel":        {conversationPath(acme, archived.Id, "/messages"), request(said.Id, nil), http.StatusConflict, "conversation_archived", nil},
		"into another space":              {conversationPath(globex, a.mainChannel(t, eve, globex).Id, "/messages"), request(said.Id, nil), http.StatusNotFound, "not_found", nil},
	} {
		got := a.call(t, bob, http.MethodPost, refused.path, refused.body)
		if !got.failed(t, refused.status, refused.code) {
			t.Errorf("%s: status %d, body %q, want %d %s", name, got.status, got.body, refused.status, refused.code)
			continue
		}
		if refused.fields != nil && !slices.Equal(got.fields(t), refused.fields) {
			t.Errorf("%s: fields %v, want %v", name, got.fields(t), refused.fields)
		}
	}
	// The public API and MCP do not forward yet: a bot is refused.
	if got := a.asBot(t, token.Secret, http.MethodPost, to, request(said.Id, nil)); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a bot forwards: status %d, body %q", got.status, got.body)
	}
	a.sql(t, "update api_tokens set last_used_at = null")
	if a.fingerprint(t) != before {
		t.Error("a refused request has written something")
	}
}

// What is forwarded once more is the comment, or without one the original with its author: a block never holds another
// (docs/specification.md 3.32).
func TestAForwardedMessageIsForwarded(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	general := a.mainChannel(t, ada, acme)
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	letters := a.direct(t, bob, acme, cyMember.Id)
	file := a.upload(t, ada, acme, secret.Id, "plan.txt", []byte("the plan"))
	original := a.sayWith(t, ada, acme, secret.Id, "the plan", file.Id)
	a.startWorker(t)
	a.released(t, ada, acme, file.Id)

	commented := a.forward(t, ada, acme, general.Id, original.Id, "what do you think?")
	bare := a.forward(t, ada, acme, general.Id, original.Id, "")
	a.arrived(t, bare.Id)

	// The comment is what bob passes on, as a message of ada's in general, without the files of the block.
	first := a.forward(t, bob, acme, letters.Id, commented.Id, "")
	if got := first.Forwarded; got.Body != "what do you think?" || got.AuthorName != "Ada" || !got.CreatedAt.Equal(commented.CreatedAt) ||
		len(got.Attachments) != 0 || got.Origin == nil || got.Origin.MessageId != commented.Id || *got.Place != openapi.ForwardPlaceChannel {
		t.Errorf("a message with a comment is forwarded as %+v", got)
	}
	// Without one it is the plan, from where that stands: bob does not read it there and never learns of it.
	second := a.forward(t, bob, acme, letters.Id, bare.Id, "from ada")
	if got := second.Forwarded; got.Body != "the plan" || got.AuthorName != "Ada" || !got.CreatedAt.Equal(original.CreatedAt) ||
		!slices.Equal(namesOf(got.Attachments), []string{"plan.txt"}) || got.Origin != nil || *got.Place != openapi.ForwardPlacePrivate {
		t.Errorf("a message without a comment is forwarded as %+v", got)
	}
	a.arrived(t, second.Id)
	if got := a.message(t, cy, acme, letters.Id, second.Id).Forwarded.Attachments[0]; got.Status != openapi.Released {
		t.Errorf("the file of the second copy is %+v", got)
	} else if _, content := a.download(t, cy, filePath(acme, got.Id, "/content")); string(content) != "the plan" {
		t.Errorf("cy downloads %q", content)
	}
	// Its origin is the plan, so ada, who reads that, is led to it.
	third := a.forward(t, ada, acme, a.direct(t, ada, acme, bobMember.Id).Id, bare.Id, "")
	if got := third.Forwarded.Origin; got == nil || got.MessageId != original.Id {
		t.Errorf("ada is led to %+v, want the original", got)
	}

	// The message in between may go; the plan stays with who has it. When the plan goes, so do all its copies.
	a.remove(t, ada, acme, general.Id, bare.Id)
	if got := a.message(t, cy, acme, letters.Id, second.Id).Forwarded; got.OriginalDeleted || got.Body != "the plan" || len(got.Attachments) != 1 {
		t.Errorf("after the message in between is deleted cy reads %+v", got)
	}
	a.remove(t, ada, acme, secret.Id, original.Id)
	emptied(t, "the second copy", a.message(t, cy, acme, letters.Id, second.Id), "Ada", original.CreatedAt)
	emptied(t, "the first copy", a.message(t, cy, acme, general.Id, commented.Id), "Ada", original.CreatedAt)
	if got := a.message(t, cy, acme, letters.Id, first.Id).Forwarded; got.Body != "what do you think?" {
		t.Errorf("the forwarded comment is %+v, want it kept", got)
	}
	// Nothing is left to forward of a block without text and comment, only of its comment.
	if got := a.tryForward(t, bob, acme, letters.Id, third.Id, ""); !got.failed(t, http.StatusNotFound, "not_found") && !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("an empty block is forwarded: status %d, body %q", got.status, got.body)
	}
	if got := a.tryForward(t, ada, acme, general.Id, third.Id, ""); !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"forward: invalid"}) {
		t.Errorf("an empty block is forwarded: status %d, body %q", got.status, got.body)
	}
	if got := a.forward(t, ada, acme, a.direct(t, ada, acme, cyMember.Id).Id, commented.Id, ""); got.Forwarded.Body != "what do you think?" {
		t.Errorf("the comment on what is gone is forwarded as %+v", got.Forwarded)
	}
}

// released waits until the scanner has cleared a file.
func (a *app) released(t *testing.T, who *person, space openapi.Space, file uuid.UUID) {
	t.Helper()
	eventually(t, "the scan of the file", func() bool { return a.file(t, who, space, file).Status == openapi.Released })
}

// arrived waits until the job that copies the files of a forwarded message is done.
func (a *app) arrived(t *testing.T, message uuid.UUID) {
	t.Helper()
	eventually(t, "the files of the forwarded message", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'forward_files' and args->>'messageId' = $1 and state = 'completed'", message.String()) == 1
	})
}

// Files go along as copies of their own (docs/specification.md 3.32): the target reads them without reading the origin,
// they stay when the original loses one, and they go with the original. What was not cleared is only named.
func TestTheFilesOfAForwardedMessageAreCopied(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	picture := pngOf(t, 900, 600)
	image := a.upload(t, ada, acme, secret.Id, "chart.png", picture)
	virus := a.upload(t, ada, acme, secret.Id, "eicar.com", []byte(eicar))
	text := a.upload(t, ada, acme, secret.Id, "notes.txt", []byte("notes"))
	original := a.sayWith(t, ada, acme, secret.Id, "all of it", image.Id, virus.Id, text.Id)
	usage := "select coalesce(sum(size), 0) from files where space_id = $1 and deleted_at is null"

	// Before the scan nothing goes along but the names.
	early := a.forward(t, ada, acme, general.Id, original.Id, "")
	if got := early.Forwarded; len(got.Attachments) != 0 || !slices.Equal(got.Withheld, []openapi.WithheldFile{
		{Name: "chart.png", Reason: openapi.WithheldScanning}, {Name: "eicar.com", Reason: openapi.WithheldScanning}, {Name: "notes.txt", Reason: openapi.WithheldScanning},
	}) {
		t.Errorf("before the scan %+v goes along and %+v does not", got.Attachments, got.Withheld)
	}

	a.startWorker(t)
	a.released(t, ada, acme, text.Id)
	eventually(t, "the thumbnail", func() bool { return a.file(t, ada, acme, image.Id).Thumbnail != nil })
	eventually(t, "the refusal of the virus", func() bool { return a.file(t, ada, acme, virus.Id).Status == openapi.Blocked })
	before := a.count(t, usage, acme.Id)
	l := a.startRealtime(t)
	bobTab := l.open(t, bob)
	sent := a.forward(t, ada, acme, general.Id, original.Id, "")
	if len(sent.Attachments) != 0 {
		t.Errorf("the message lists the files of the block as its own: %+v", sent.Attachments)
	}
	if got := sent.Forwarded; !slices.Equal(namesOf(got.Attachments), []string{"chart.png", "notes.txt"}) ||
		!slices.Equal(got.Withheld, []openapi.WithheldFile{{Name: "eicar.com", Reason: openapi.WithheldBlocked}}) {
		t.Errorf("%v go along and %+v does not", namesOf(got.Attachments), got.Withheld)
	}
	// They count from the moment the message is sent, not only once they have arrived.
	if now := a.count(t, usage, acme.Id); now != before+len(picture)+len("notes") {
		t.Errorf("the files take %d bytes, %d before", now, before)
	}
	a.arrived(t, sent.Id)
	bobTab.hears(t, "message.created")
	heard := bobTab.hears(t, "message.updated")[0].Message
	shown := a.lastOf(t, bob, acme, general.Id)
	for where, message := range map[string]openapi.Message{"the event": *heard, "the history": shown} {
		files := message.Forwarded.Attachments
		if len(files) != 2 || files[0].Status != openapi.Released || files[1].Status != openapi.Released || files[0].Thumbnail == nil || files[0].Id == image.Id {
			t.Errorf("%s shows the files %+v", where, files)
		}
	}
	copied := shown.Forwarded.Attachments
	if _, content := a.download(t, bob, filePath(acme, copied[0].Id, "/content")); !bytes.Equal(content, picture) {
		t.Error("bob does not download the picture that was forwarded")
	}
	if response, content := a.download(t, bob, copied[0].Thumbnail.Url); response.Header.Get("Content-Type") == "" || len(content) == 0 {
		t.Error("bob does not see the thumbnail of the forwarded picture")
	}
	if got := a.call(t, bob, http.MethodGet, filePath(acme, image.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("bob reaches the file of the original: status %d, body %q", got.status, got.body)
	}
	if got := a.found(t, bob, acme, "notes"); len(got) != 1 {
		t.Errorf("bob finds %d messages by the name of the forwarded file, want 1", len(got))
	}

	// A single file is not taken off a block, and what the original loses the copy keeps.
	if got := a.call(t, ada, http.MethodDelete, filePath(acme, copied[1].Id), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("removing a file of the block: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, filePath(acme, text.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("removing a file of the original: status %d, body %q", got.status, got.body)
	}
	if got := a.lastOf(t, bob, acme, general.Id).Forwarded; len(got.Attachments) != 2 {
		t.Errorf("the block has lost a file with the original: %+v", got.Attachments)
	}

	a.remove(t, ada, acme, secret.Id, original.Id)
	emptied(t, "the history", a.lastOf(t, bob, acme, general.Id), "Ada", original.CreatedAt)
	for _, file := range copied {
		for _, path := range []string{"", "/content"} {
			if got := a.call(t, bob, http.MethodGet, filePath(acme, file.Id, path), nil); !got.failed(t, http.StatusNotFound, "not_found") {
				t.Errorf("GET %q of a file of the block after the original is gone: status %d", path, got.status)
			}
		}
	}
	if now := a.count(t, usage, acme.Id); now != 0 {
		t.Errorf("%d bytes of files are left", now)
	}
}

// The copies count toward the quota like uploads (docs/specification.md 3.11): forwarding is refused when it is used up,
// whichever of two at once comes second.
func TestForwardingFilesStopsAtTheQuota(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	content := bytes.Repeat([]byte("c"), 400)
	file := a.upload(t, ada, acme, general.Id, "a.bin", content)
	original := a.sayWith(t, ada, acme, general.Id, "the file", file.Id)
	plain := a.say(t, ada, acme, general.Id, "only words")
	a.sql(t, "update files set status = 'released' where id = $1", file.Id)

	a.quota(t, acme, 799)
	if got := a.tryForward(t, ada, acme, general.Id, original.Id, ""); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("forwarding beyond the quota: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from messages"); n != 2 {
		t.Errorf("%d messages after a refused one, want 2", n)
	}
	a.forward(t, ada, acme, general.Id, plain.Id, "")

	// Room for one more: of two at once, one is refused.
	a.quota(t, acme, 1000)
	release, waiting := a.holdFileQuota(t, acme)
	answers := make(chan answer, 2)
	for range 2 {
		go func() { answers <- a.tryForward(t, ada, acme, general.Id, original.Id, "") }()
	}
	eventually(t, "both to line up for the quota", func() bool { return waiting() == 2 })
	release()
	statuses := []int{(<-answers).status, (<-answers).status}
	slices.Sort(statuses)
	if !slices.Equal(statuses, []int{http.StatusCreated, http.StatusTooManyRequests}) {
		t.Errorf("two at once end with %v, want one refused", statuses)
	}

	// Deleted files leave the quota and stay in the object store for a while: that has a bound as well.
	a.quota(t, acme, 850)
	for range 4 {
		copy := a.lastOf(t, ada, acme, general.Id)
		a.remove(t, ada, acme, general.Id, copy.Id)
		got := a.tryForward(t, ada, acme, general.Id, original.Id, "")
		if got.status != http.StatusCreated {
			if !got.failed(t, http.StatusTooManyRequests, "storage_occupied") {
				t.Errorf("forwarding beyond what the space may occupy: status %d, body %q", got.status, got.body)
			}
			return
		}
	}
	t.Error("forwarding and deleting in turn never ends")
}

// lossyStore has lost the content of some files, and cannot reach that of others.
type lossyStore struct {
	chat.Store
	lost, unreachable string
}

func (s *lossyStore) Copy(ctx context.Context, from, to string) error {
	switch from {
	case s.lost:
		return storage.ErrNotFound
	case s.unreachable:
		return errors.New("no route to the object store")
	}
	return s.Store.Copy(ctx, from, to)
}

// A file whose content cannot be copied does not keep the message waiting for ever: the block names it.
func TestAForwardedFileWhoseContentIsLostIsNamed(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	var files []uuid.UUID
	for _, name := range []string{"here.txt", "lost.txt", "far.txt"} {
		files = append(files, a.upload(t, ada, acme, general.Id, name, []byte(name)).Id)
	}
	original := a.sayWith(t, ada, acme, general.Id, "three files", files...)
	a.sql(t, "update files set status = 'released' where space_id = $1", acme.Id)
	sent := a.forward(t, ada, acme, general.Id, original.Id, "")
	job := "kind = 'forward_files' and args->>'messageId' = '" + sent.Id.String() + "'"
	a.startWorkerOn(t, &lossyStore{Store: a.store, lost: a.objectKey(t, files[1]), unreachable: a.objectKey(t, files[2])})

	// What is there arrives, what is gone is named, and what cannot be reached is tried again.
	eventually(t, "the first attempt", func() bool {
		return a.count(t, "select count(*) from river.river_job where state = 'retryable' and "+job) == 1
	})
	got := a.message(t, ada, acme, general.Id, sent.Id).Forwarded
	if len(got.Attachments) != 2 || got.Attachments[0].Status != openapi.Released || got.Attachments[1].Status != openapi.Uploading ||
		!slices.Equal(got.Withheld, []openapi.WithheldFile{{Name: "lost.txt", Reason: openapi.WithheldLost}}) {
		t.Errorf("after the first attempt the block has %+v and names %+v", got.Attachments, got.Withheld)
	}
	a.sql(t, "update river.river_job set state = 'available', scheduled_at = now(), attempt = max_attempts - 1 where "+job)
	eventually(t, "the last attempt", func() bool {
		return a.count(t, "select count(*) from river.river_job where state = 'discarded' and "+job) == 1
	})
	got = a.message(t, ada, acme, general.Id, sent.Id).Forwarded
	if !slices.Equal(namesOf(got.Attachments), []string{"here.txt"}) || !slices.Equal(got.Withheld, []openapi.WithheldFile{
		{Name: "lost.txt", Reason: openapi.WithheldLost}, {Name: "far.txt", Reason: openapi.WithheldLost},
	}) {
		t.Errorf("after the last attempt the block has %+v and names %+v", got.Attachments, got.Withheld)
	}
}

// However many copies there are, and however the original goes, nobody is shown one of them any more from that moment,
// and a job takes away what the deletion left (docs/specification.md 3.32).
func TestAllCopiesGoWithTheOriginal(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	doomed := a.channel(t, ada, acme, "doomed", nil)
	file := a.upload(t, ada, acme, general.Id, "a.txt", []byte("a"))
	many := a.sayWith(t, ada, acme, general.Id, "often forwarded", file.Id)
	a.sql(t, "update files set status = 'released' where id = $1", file.Id)
	inChannel := a.say(t, ada, acme, doomed.Id, "in a channel that goes")
	reply := a.reply(t, ada, acme, doomed.Id, inChannel.Id, "with a reply")
	left := a.say(t, ada, acme, general.Id, "deleted by an older pod")
	for range 30 {
		a.forward(t, ada, acme, general.Id, many.Id, "")
	}
	copies := []openapi.Message{
		a.forward(t, ada, acme, general.Id, inChannel.Id, "one"), a.forward(t, ada, acme, general.Id, reply.Id, "two"),
		a.forward(t, ada, acme, general.Id, left.Id, "three"),
	}

	a.remove(t, ada, acme, general.Id, many.Id)
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, doomed.Id), nil); got.status != http.StatusNoContent && got.status != http.StatusOK {
		t.Fatalf("delete the channel: status %d, body %q", got.status, got.body)
	}
	a.sql(t, "update messages set deleted_at = now(), body = '', revision = revision + 1 where id = $1", left.Id)
	check := func(when string) {
		t.Helper()
		shown := 0
		for _, message := range a.history(t, bob, acme, general.Id, "?limit=100") {
			if message.Forwarded == nil {
				continue
			}
			shown++
			emptied(t, when, message, "Ada", message.Forwarded.CreatedAt)
		}
		if shown != 33 {
			t.Errorf("%s bob sees %d blocks, want 33", when, shown)
		}
	}
	check("before any job has run,")
	for _, message := range exported[openapi.SpaceExport](t, a, ada, spacePath(acme, "/export"), "nacho-acme").Messages {
		if got := message.Forwarded; got != nil && (!got.OriginalDeleted || got.Body != "" || len(got.Withheld) != 0 || got.ConversationId != nil || len(message.Files) != 0) {
			t.Errorf("before any job has run, the export has %+v with the files %+v", *got, message.Files)
		}
	}
	if n := a.count(t, "select count(*) from message_forwards where cleared_at is null"); n != 33 {
		t.Errorf("%d copies are not cleared yet, want all 33: more than ten are for a job", n)
	}

	// The jobs of the two deletions, and the hourly search for what neither has cleared, which runs at the start.
	a.startWorker(t)
	eventually(t, "the clearing of the copies", func() bool {
		return a.count(t, "select count(*) from message_forwards where cleared_at is null or body <> ''") == 0
	})
	check("after the jobs")
	if n := a.count(t, "select count(*) from files where deleted_at is null"); n != 0 {
		t.Errorf("%d files of the copies are left", n)
	}
	for _, message := range copies {
		if got := a.message(t, bob, acme, general.Id, message.Id); got.Body != message.Body || got.EditedAt != nil || got.Revision <= message.Revision {
			t.Errorf("the comment of a cleared copy is %+v", got)
		}
	}
	if got := a.found(t, ada, acme, "forwarded"); len(got) != 0 {
		t.Errorf("the search still finds %d copies", len(got))
	}
}

// The copy speaks to nobody (docs/specification.md 3.32): who is mentioned in it hears nothing, who is mentioned in the
// comment does, and the notification of a direct message without a comment tells what was forwarded.
func TestAMentionInAForwardedMessageNotifiesNobody(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	general := a.mainChannel(t, ada, acme)
	random := a.channel(t, ada, acme, "random", nil)
	a.addTo(t, ada, acme, random.Id, bobMember.Id)
	a.addTo(t, ada, acme, random.Id, cyMember.Id)
	crew := a.group(t, ada, acme, "crew", nil)
	a.addToGroup(t, ada, acme, crew.Id, bobMember.Id)
	a.startWorker(t)
	original := a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" "+groupMention(crew.Id)+" <!channel> is it ready?")
	a.told(t)
	a.sql(t, "delete from notifications")
	unread := a.mentionCount(t, bob, acme, random.Id)

	sent := a.forward(t, ada, acme, random.Id, original.Id, mention(cyMember.Id)+" do you know?")
	if got := sent.Forwarded; !slices.Equal(refNames(got.Mentions), []string{"Bob"}) || len(got.GroupMentions) != 1 || !slices.Equal(refNames(sent.Mentions), []string{"Cy"}) {
		t.Errorf("the block names %v and %v, the comment %v", refNames(got.Mentions), got.GroupMentions, refNames(sent.Mentions))
	}
	a.told(t)
	a.hears(t, bob, map[uuid.UUID]openapi.NotificationKind{})
	a.hears(t, cy, map[uuid.UUID]openapi.NotificationKind{sent.Id: openapi.NotificationKindMention})
	if now := a.mentionCount(t, bob, acme, random.Id); now != unread {
		t.Errorf("bob has %d mentions in the target, %d before", now, unread)
	}
	if n := a.count(t, "select count(*) from mentions where message_id = $1", sent.Id); n != 1 {
		t.Errorf("%d mentions are stored for the message, want the one of the comment", n)
	}
	// Nor does an edit of the comment bring those of the block up.
	a.edit(t, ada, acme, random.Id, sent.Id, "do you know?")
	a.told(t)
	a.hears(t, bob, map[uuid.UUID]openapi.NotificationKind{})

	letters := a.direct(t, ada, acme, bobMember.Id)
	direct := a.forward(t, ada, acme, letters.Id, original.Id, "")
	a.told(t)
	a.hears(t, bob, map[uuid.UUID]openapi.NotificationKind{direct.Id: openapi.NotificationKindDirect})
	told := into[openapi.Notification](t, a.call(t, bob, http.MethodGet, notificationPath(acme, direct.Id), nil), http.StatusOK)
	if !strings.HasPrefix(told.Body, "Forwarded from Ada: @Bob ") && !strings.HasPrefix(told.Body, "Weitergeleitet von Ada: @Bob ") {
		t.Errorf("the notification says %q", told.Body)
	}
}

// In a shared channel the other space gets the block as text (docs/specification.md 3.27, 3.32): names in place of
// members, no place, and the files as copies of its own; it goes there, too, when the original does.
func TestAForwardedMessageReachesTheOtherSpaceAsText(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	secret := a.channel(t, s.ada, s.acme, "merger", object{"private": true})
	a.addTo(t, s.ada, s.acme, secret.Id, s.miaMember)
	file := a.upload(t, s.mia, s.acme, secret.Id, "offer.txt", []byte("the offer"))
	original := a.sayWith(t, s.mia, s.acme, secret.Id, mention(s.adaMember)+", from <#"+secret.Id.String()+">: we buy", file.Id)
	a.released(t, s.ada, s.acme, file.Id)
	sent := a.forward(t, s.ada, s.acme, s.launch.Id, original.Id, "for you")

	arrived := func(message openapi.Message) bool {
		return message.Body == "for you" && message.Forwarded != nil && len(message.Forwarded.Attachments) == 1 && message.Forwarded.Attachments[0].Status == openapi.Released
	}
	there := a.copied(t, s.tim, s.globex, s.copy.Id, "the forwarded message in globex", arrived)
	block := there.Forwarded
	if block.Author != nil || block.AuthorName != "Mia" || block.Place == nil || *block.Place != openapi.ForwardPlaceOtherSpace || block.Origin != nil ||
		!block.CreatedAt.Equal(original.CreatedAt) || len(block.Mentions) != 0 {
		t.Errorf("globex shows the block as %+v", block)
	}
	if !strings.Contains(block.Body, "Ada, from ") || !strings.HasSuffix(block.Body, ": we buy") {
		t.Errorf("the text in globex is %q", block.Body)
	}
	raw := a.call(t, s.tim, http.MethodGet, messagePath(s.globex, s.copy.Id, there.Id), nil).body
	for _, hidden := range []string{original.Id.String(), secret.Id.String(), "merger", s.miaMember.String(), s.adaMember.String()} {
		if bytes.Contains(raw, []byte(hidden)) {
			t.Errorf("globex learns of %s: %s", hidden, raw)
		}
	}
	if _, content := a.download(t, s.tim, filePath(s.globex, block.Attachments[0].Id, "/content")); string(content) != "the offer" {
		t.Errorf("tim downloads %q", content)
	}
	if got := a.found(t, s.tim, s.globex, "buy"); !slices.Equal(got, []string{"for you"}) {
		t.Errorf("tim finds %q", got)
	}

	// Tim passes it on within globex; what he hands on is what came, by its author's name.
	a.forward(t, s.ada, s.acme, s.launch.Id, original.Id, "")
	theirs := a.copied(t, s.tim, s.globex, s.copy.Id, "the bare one in globex", func(message openapi.Message) bool {
		return message.Body == "" && message.Forwarded != nil && len(message.Forwarded.Attachments) == 1 && message.Forwarded.Attachments[0].Status == openapi.Released
	})
	lobby := a.mainChannel(t, s.tim, s.globex)
	onward := a.forward(t, s.tim, s.globex, lobby.Id, theirs.Id, "")
	if got := onward.Forwarded; got.AuthorName != "Mia" || got.Author != nil || got.Origin != nil || *got.Place != openapi.ForwardPlaceOtherSpace || got.Body != block.Body {
		t.Errorf("passed on in globex the block is %+v", got)
	}

	// The comment is edited there as here.
	a.edit(t, s.ada, s.acme, s.launch.Id, sent.Id, "for both of you")
	a.copied(t, s.tim, s.globex, s.copy.Id, "the edit of the comment", func(message openapi.Message) bool {
		return message.Id == there.Id && message.Body == "for both of you" && message.Forwarded != nil && message.Forwarded.Body == block.Body
	})
	a.remove(t, s.mia, s.acme, secret.Id, original.Id)
	for _, id := range []uuid.UUID{there.Id, theirs.Id} {
		gone := a.copied(t, s.tim, s.globex, s.copy.Id, "the end of the original in globex", func(message openapi.Message) bool {
			return message.Id == id && message.Forwarded != nil && message.Forwarded.OriginalDeleted
		})
		emptied(t, "globex", gone, "Mia", original.CreatedAt)
	}
	eventually(t, "the end of what tim passed on", func() bool {
		return a.message(t, s.tim, s.globex, lobby.Id, onward.Id).Forwarded.OriginalDeleted
	})
}

// The name of a deleted account leaves the blocks as well (docs/specification.md 3.27, 3.32), in its own space and where
// a shared channel took it.
func TestAForwardedMessageForgetsTheNameOfADeletedAccount(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	original := a.say(t, s.mia, s.acme, a.mainChannel(t, s.mia, s.acme).Id, "I was here")
	sent := a.forward(t, s.ada, s.acme, s.launch.Id, original.Id, "")
	there := a.copied(t, s.tim, s.globex, s.copy.Id, "the block in globex", func(message openapi.Message) bool {
		return message.Forwarded != nil && message.Forwarded.AuthorName == "Mia"
	})
	a.holdDeletions(t)
	if deleted := a.deleteAccount(t, s.mia, s.mia.email); deleted.status != http.StatusNoContent {
		t.Fatalf("deletion: status %d, body %q", deleted.status, deleted.body)
	}
	if err := a.finishDeletion(t, s.mia); err != nil {
		t.Fatalf("finish deletion: %v", err)
	}
	if got := a.message(t, s.ada, s.acme, s.launch.Id, sent.Id).Forwarded; got.AuthorName != "" || got.Body != "I was here" {
		t.Errorf("acme shows %+v", got)
	}
	eventually(t, "globex forgets the name", func() bool {
		got := a.message(t, s.tim, s.globex, s.copy.Id, there.Id).Forwarded
		return got.AuthorName == "" && got.Body == "I was here" && !got.OriginalDeleted
	})
	if n := a.count(t, "select count(*) from message_forwards where author_account_id is not null or author_name = 'Mia'"); n != 0 {
		t.Error("globex still holds the name or the ID of the account")
	}
}

// So does the name of somebody of the other space whose words were forwarded here: the copy that goes back there names
// them, by the account their stand-in stands for.
func TestAForwardedMessageForgetsTheNameBehindAStandIn(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	a.say(t, s.tim, s.globex, s.copy.Id, "I was here")
	here := a.copied(t, s.ada, s.acme, s.launch.Id, "what tim said, in acme", saying("I was here"))
	a.forward(t, s.ada, s.acme, s.launch.Id, here.Id, "so he said")
	a.copied(t, s.bob, s.globex, s.copy.Id, "the block in globex", func(message openapi.Message) bool {
		return message.Body == "so he said" && message.Forwarded != nil && message.Forwarded.AuthorName == "Tim"
	})
	a.holdDeletions(t)
	if deleted := a.deleteAccount(t, s.tim, s.tim.email); deleted.status != http.StatusNoContent {
		t.Fatalf("deletion: status %d, body %q", deleted.status, deleted.body)
	}
	if err := a.finishDeletion(t, s.tim); err != nil {
		t.Fatalf("finish deletion: %v", err)
	}
	eventually(t, "globex forgets the name", func() bool {
		return a.count(t, "select count(*) from message_forwards where author_name = 'Tim' or author_account_id is not null") == 0
	})
}

// An application that reads for a person sees what a message forwards, and never where from.
func TestAnApplicationReadsAForwardedMessage(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.openToApps(t, acme, true)
	general := a.mainChannel(t, ada, acme)
	secret := a.channel(t, ada, acme, "merger", object{"private": true})
	original := a.say(t, ada, acme, secret.Id, "ask "+mention(bobMember.Id))
	sent := a.forward(t, ada, acme, general.Id, original.Id, "see below")
	session := a.application(t, a.connected(t, bob, false, acme).AccessToken, "")
	raw, code := session.use(t, "read_messages", object{"conversation": general.Id, "space": acme.Id})
	if code != "" {
		t.Fatalf("read_messages: %s", raw)
	}
	var read struct {
		Messages []struct {
			ID        string `json:"id"`
			Text      string `json:"text"`
			Forwarded *struct {
				Author string    `json:"author"`
				Text   string    `json:"text"`
				SentAt time.Time `json:"sentAt"`
			} `json:"forwarded"`
		} `json:"messages"`
	}
	if err := json.Unmarshal([]byte(raw), &read); err != nil {
		t.Fatal(err)
	}
	if len(read.Messages) != 1 || read.Messages[0].ID != sent.Id.String() || read.Messages[0].Text != "see below" || read.Messages[0].Forwarded == nil {
		t.Fatalf("the application reads %s", raw)
	}
	if got := read.Messages[0].Forwarded; got.Author != "Ada" || got.Text != "ask @Bob" || !got.SentAt.Equal(original.CreatedAt.Truncate(time.Second)) && !got.SentAt.Equal(original.CreatedAt) {
		t.Errorf("the application reads the block as %+v", got)
	}
	for _, hidden := range []string{original.Id.String(), secret.Id.String(), "merger"} {
		if strings.Contains(raw, hidden) {
			t.Errorf("the application learns of %s: %s", hidden, raw)
		}
	}
}
