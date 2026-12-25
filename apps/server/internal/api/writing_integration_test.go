//go:build integration

package api_test

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
)

// What a connected application writes (docs/specification.md 3.30), with the client of the library against two pods of
// a running api.

type (
	writtenAnswer struct {
		Space                         reference
		Message                       readMessage
		AlreadySent, AlreadyScheduled bool
		Scheduled                     struct {
			ID, ConversationID, ReplyTo, Text, Failure string
			SendAt                                     time.Time
		}
	}
	directAnswer struct {
		Conversation readConversation
	}
)

// wrote says whether a message came through the assistant.
func wrote(message openapi.Message) bool {
	return message.Via != nil && *message.Via == "Assistant"
}

// An application writes as the person: everybody reads the message as theirs, with a mark that names the application,
// and a call repeated with the same clientId sends nothing twice.
func TestAnApplicationWritesAsThePerson(t *testing.T) {
	t.Parallel()
	for _, revision := range revisions {
		t.Run(revision, func(t *testing.T) {
			a := newApp(t)
			ada, bob := a.person(t, "ada"), a.person(t, "bob")
			acme := a.space(t, ada, "acme")
			a.openToApps(t, acme, true)
			bobInAcme := a.join(t, ada, acme, bob, "member")
			general := a.mainChannel(t, ada, acme)
			question := a.say(t, ada, acme, general.Id, "who brings the cake?")
			assistant := a.application(t, a.connected(t, bob, true, acme).AccessToken, revision)
			live := a.startRealtime(t)
			adasTab := live.open(t, ada)

			first := object{"conversation": general.Id.String(), "text": "Hello <@" + acme.Membership.MemberId.String() + ">", "clientId": uuid.NewString()}
			sent := ask[writtenAnswer](t, assistant, "send_message", first)
			if sent.AlreadySent || sent.Message.Text != "Hello @Ada" || sent.Message.Author.ID != bobInAcme.Id.String() || sent.Message.Via != "Assistant" || sent.Message.URL == "" {
				t.Errorf("sent: %+v", sent)
			}
			heard := adasTab.hears(t, "message.created")[0].Message
			if !wrote(*heard) || heard.Author.Id != bobInAcme.Id || len(heard.Mentions) != 1 {
				t.Errorf("ada hears %+v", heard)
			}
			if again := ask[writtenAnswer](t, assistant, "send_message", first); !again.AlreadySent || again.Message.ID != sent.Message.ID {
				t.Errorf("the same clientId once more: %+v", again)
			}

			// A reply, once by the link of the question and once by the ID of the reply before.
			one := ask[writtenAnswer](t, assistant, "send_message", object{"replyTo": question.Permalink, "text": "I do", "clientId": uuid.NewString()})
			two := ask[writtenAnswer](t, assistant, "send_message", object{"conversation": general.Id.String(), "replyTo": one.Message.ID, "text": "a big one", "clientId": uuid.NewString()})
			for _, reply := range []writtenAnswer{one, two} {
				if reply.Message.ReplyTo != question.Id.String() || reply.Message.Via != "Assistant" {
					t.Errorf("reply: %+v", reply)
				}
			}

			reacted := ask[writtenAnswer](t, assistant, "add_reaction", object{"message": question.Permalink, "emoji": "🎂"})
			if len(reacted.Message.Reactions) != 1 || !reacted.Message.Reactions[0].Own || reacted.Message.Via != "" {
				t.Errorf("reacted: %+v", reacted)
			}
			for range 2 {
				ask[object](t, assistant, "remove_reaction", object{"message": question.Id.String(), "conversation": general.Id.String(), "emoji": "🎂"})
			}
			if left := a.message(t, ada, acme, general.Id, question.Id).Reactions; len(left) != 0 {
				t.Errorf("reactions left: %+v", left)
			}

			opened := ask[directAnswer](t, assistant, "open_direct_message", object{"members": []string{acme.Membership.MemberId.String()}})
			if same := ask[directAnswer](t, assistant, "open_direct_message", object{"members": []string{acme.Membership.MemberId.String()}}); same.Conversation.ID != opened.Conversation.ID || same.Conversation.Kind != "dm" || same.Conversation.Name != "Ada" {
				t.Errorf("opened %+v, then %+v", opened, same)
			}
			ask[writtenAnswer](t, assistant, "send_message", object{"conversation": opened.Conversation.URL, "text": "psst", "clientId": uuid.NewString()})

			history := a.history(t, ada, acme, general.Id, "")
			if len(history) != 2 || !wrote(history[1]) || history[0].Via != nil {
				t.Errorf("ada reads %+v", history)
			}
			// The reading tools name the application as well: the next model should know.
			if read := ask[messagesAnswer](t, assistant, "read_messages", object{"conversation": general.Id.String()}).Messages; len(read) != 2 || read[1].Via != "Assistant" || read[0].Via != "" {
				t.Errorf("the application reads %+v", read)
			}
			if hits := into[openapi.SearchResultList](t, a.search(t, ada, acme, "?query=hello"), http.StatusOK).Items; len(hits) != 1 || !wrote(hits[0].Message) {
				t.Errorf("the search finds %+v", hits)
			}
			export := exported[openapi.AccountExport](t, a, bob, "/api/v1/account/export", "nacho-account")
			if mine := byBody(t, export.Spaces[0].Messages, "I do"); mine.Via == nil || *mine.Via != "Assistant" {
				t.Errorf("exported: %+v", mine)
			}

			if got := a.call(t, bob, http.MethodDelete, messagePath(acme, general.Id, history[1].Id), nil); got.status != http.StatusNoContent {
				t.Fatalf("delete: %d %s", got.status, got.body)
			}
			if deleted := a.history(t, ada, acme, general.Id, "")[1]; deleted.DeletedAt == nil || deleted.Via != nil {
				t.Errorf("deleted: %+v", deleted)
			}
		})
	}
}

// Only the person's own messages can be edited. An edit through an application marks the message; one by hand leaves
// the mark, since nobody can say how much of the text is still the model's.
func TestAnApplicationEditsWhatThePersonWrote(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	a.join(t, ada, acme, bob, "admin")
	general := a.mainChannel(t, ada, acme)
	theirs, mine := a.say(t, ada, acme, general.Id, "ada's"), a.say(t, bob, acme, general.Id, "bob's")
	assistant := a.application(t, a.connected(t, bob, true, acme).AccessToken, "")

	if answer, code := assistant.use(t, "edit_message", object{"message": theirs.Permalink, "text": "changed"}); code != "forbidden" {
		t.Errorf("edit somebody else's: %s", answer)
	}
	// The same text is no edit, and marks nothing.
	if same := ask[writtenAnswer](t, assistant, "edit_message", object{"message": mine.Permalink, "text": "bob's"}); same.Message.Via != "" {
		t.Errorf("not edited: %+v", same)
	}
	if edited := ask[writtenAnswer](t, assistant, "edit_message", object{"message": mine.Permalink, "text": "better"}); edited.Message.Via != "Assistant" || edited.Message.Text != "better" {
		t.Errorf("edited: %+v", edited)
	}
	if got := a.call(t, bob, http.MethodPatch, messagePath(acme, general.Id, mine.Id), object{"body": "best"}); got.status != http.StatusOK {
		t.Fatalf("edit by hand: %d %s", got.status, got.body)
	}
	if now := a.message(t, ada, acme, general.Id, mine.Id); !wrote(now) || now.Body != "best" {
		t.Errorf("after an edit by hand: %+v", now)
	}
}

// An application calls nobody together, whatever the person may do.
func TestAnApplicationMentionsNobodyAtOnce(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	bobInAcme := a.join(t, ada, acme, bob, "member")
	general, direct := a.mainChannel(t, ada, acme), a.direct(t, ada, acme, bobInAcme.Id)
	mine := a.say(t, ada, acme, general.Id, "mine")
	small, large := a.group(t, ada, acme, "small", nil), a.group(t, ada, acme, "large", nil)
	a.addToGroup(t, ada, acme, small.Id, bobInAcme.Id)
	a.crowd(t, acme, large.Id, "crowd-", chat.GroupMentionFreeMembers+1)
	// Ada owns the Space: by hand she may do all of it.
	assistant := a.application(t, a.connected(t, ada, true, acme).AccessToken, "")

	in := time.Now().Add(time.Hour).Format(time.RFC3339)
	for _, text := range []string{"<@channel> all", "<@here> all", "<@&" + large.Id.String() + "> all"} {
		a.say(t, ada, acme, general.Id, text)
		for tool, arguments := range map[string]object{
			"send_message":     {"conversation": general.Id.String(), "text": text, "clientId": uuid.NewString()},
			"schedule_message": {"conversation": general.Id.String(), "text": text, "clientId": uuid.NewString(), "sendAt": in},
			"edit_message":     {"message": mine.Permalink, "text": text},
		} {
			if answer, code := assistant.use(t, tool, arguments); code != "forbidden" {
				t.Errorf("%s with %q: %s", tool, text, answer)
			}
		}
	}
	if answer, code := assistant.use(t, "send_message", object{"conversation": direct.Id.String(), "text": "<@channel>", "clientId": uuid.NewString()}); code != "forbidden" {
		t.Errorf("in a direct message: %s", answer)
	}
	ask[writtenAnswer](t, assistant, "send_message", object{"conversation": general.Id.String(), "text": "<@&" + small.Id.String() + "> hello, @channel as a word", "clientId": uuid.NewString()})
	if n := a.count(t, "select count(*) from messages where via is not null"); n != 1 {
		t.Errorf("%d messages through the application, want one", n)
	}
}

// A preview calls the address in a message: with one that a model wrote, what it read could leave in it.
func TestAMessageThroughAnApplicationGetsNoPreviews(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	pages := a.site(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	general := a.mainChannel(t, ada, acme)
	a.startWorker(t)
	assistant := a.application(t, a.connected(t, ada, true, acme).AccessToken, "")

	sent := ask[writtenAnswer](t, assistant, "send_message", object{"conversation": general.Id.String(), "text": pages.url("/secret"), "clientId": uuid.NewString()})
	id := uuid.MustParse(sent.Message.ID)
	// Neither does an edit by hand bring one: the mark stays, and with it the doubt about the text.
	if got := a.call(t, ada, http.MethodPatch, messagePath(acme, general.Id, id), object{"body": pages.url("/secret") + " and " + pages.url("/more")}); got.status != http.StatusOK {
		t.Fatalf("edit: %d %s", got.status, got.body)
	}
	// One that is there stays with an edit through the application, and the new link gets none.
	mine := a.say(t, ada, acme, general.Id, pages.url("/article"))
	a.settled(t, mine.Id)
	ask[writtenAnswer](t, assistant, "edit_message", object{"message": mine.Permalink, "text": pages.url("/article") + " and " + pages.url("/secret")})
	if states := a.previewStates(t, id); states != "" {
		t.Errorf("previews of the message through the application: %s", states)
	}
	// Nor does one that it scheduled, once it is sent.
	ask[writtenAnswer](t, assistant, "schedule_message", object{
		"conversation": general.Id.String(), "text": pages.url("/secret"), "sendAt": time.Now().Add(time.Hour).Format(time.RFC3339), "clientId": uuid.NewString(),
	})
	a.due(t)
	eventually(t, "the message is sent", func() bool { return a.count(t, "select count(*) from scheduled_messages") == 0 })
	if shown := previewsIn(a.message(t, ada, acme, general.Id, mine.Id)); len(shown) != 1 || shown[0].Url != pages.url("/article") {
		t.Errorf("previews after the edit: %+v", shown)
	}
	if n := len(a.jobs(t, "link_preview")); n != 1 {
		t.Errorf("%d jobs for previews, want the one of the message by hand", n)
	}
	if pages.hitsOf("/secret")+pages.hitsOf("/more") != 0 {
		t.Error("an address the application wrote was called")
	}
}

// A message for later carries the mark through its waiting to the conversation, also when the connection has ended by
// then; the person sees it and can take it back.
func TestAnApplicationSchedulesAMessage(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme, beta := a.space(t, ada, "acme"), a.space(t, ada, "beta")
	a.openToApps(t, acme, true)
	a.openToApps(t, beta, true)
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	question := a.say(t, ada, acme, general.Id, "ready?")
	assistant := a.application(t, a.connected(t, bob, true, acme).AccessToken, "")

	at := time.Now().Add(2 * time.Hour).UTC().Truncate(time.Second)
	later := object{"replyTo": question.Permalink, "text": "yes", "sendAt": at.In(time.FixedZone("", 3600)).Format(time.RFC3339), "clientId": uuid.NewString()}
	stored := ask[writtenAnswer](t, assistant, "schedule_message", later)
	if stored.AlreadyScheduled || !stored.Scheduled.SendAt.Equal(at) || stored.Scheduled.ReplyTo != question.Id.String() || stored.Scheduled.Text != "yes" {
		t.Errorf("scheduled: %+v", stored)
	}
	if again := ask[writtenAnswer](t, assistant, "schedule_message", later); !again.AlreadyScheduled || again.Scheduled.ID != stored.Scheduled.ID {
		t.Errorf("the same clientId once more: %+v", again)
	}
	// Repeated when its time is near or past, the call is no less the same one.
	late := object{"conversation": general.Id.String(), "text": "yes", "sendAt": time.Now().UTC().Format(time.RFC3339), "clientId": later["clientId"]}
	if again := ask[writtenAnswer](t, assistant, "schedule_message", late); !again.AlreadyScheduled || again.Scheduled.ID != stored.Scheduled.ID {
		t.Errorf("the same clientId at the time: %+v", again)
	}
	// One that could not be sent at its time says so: the application would otherwise believe that it still goes out.
	a.sql(t, "update scheduled_messages set state = 'failed', failure = 'archived'")
	if again := ask[writtenAnswer](t, assistant, "schedule_message", late); !again.AlreadyScheduled || again.Scheduled.Failure != "archived" {
		t.Errorf("the same clientId once sending failed: %+v", again)
	}
	a.sql(t, "update scheduled_messages set state = 'pending', failure = null")
	for what, sendAt := range map[string]string{"a day": "2026-12-24", "the past": "2020-01-01T09:00:00Z", "nothing": ""} {
		if answer, code := assistant.use(t, "schedule_message", object{"conversation": general.Id.String(), "text": "x", "sendAt": sendAt, "clientId": uuid.NewString()}); code != "invalid_request" || !strings.Contains(answer, `"sendAt"`) {
			t.Errorf("for %s: %s", what, answer)
		}
	}
	waiting := a.scheduledOf(t, bob, acme)
	if len(waiting) != 1 || waiting[0].Via == nil || *waiting[0].Via != "Assistant" {
		t.Fatalf("bob sees %+v", waiting)
	}
	export := exported[openapi.AccountExport](t, a, bob, "/api/v1/account/export", "nacho-account")
	if mine := export.Spaces[0].ScheduledMessages; len(mine) != 1 || mine[0].Via == nil {
		t.Errorf("exported: %+v", mine)
	}

	// One sent at once is not scheduled again with its clientId: at its time it would be dropped in silence.
	now := object{"conversation": general.Id.String(), "text": "now", "clientId": uuid.NewString()}
	ask[writtenAnswer](t, assistant, "send_message", now)
	now["sendAt"] = later["sendAt"]
	if got := ask[writtenAnswer](t, assistant, "schedule_message", now); !got.AlreadySent || got.AlreadyScheduled || got.Scheduled.ID != "" {
		t.Errorf("the clientId of a sent message: %+v", got)
	}
	if n := len(a.scheduledOf(t, bob, acme)); n != 1 {
		t.Errorf("%d scheduled, want 1", n)
	}

	a.sql(t, "delete from app_connections")
	a.startWorker(t)
	a.due(t)
	eventually(t, "the message is sent", func() bool { return a.count(t, "select count(*) from scheduled_messages") == 0 })
	replies := into[openapi.MessageList](t, a.call(t, ada, http.MethodGet, messagePath(acme, general.Id, question.Id)+"/replies", nil), http.StatusOK).Items
	if len(replies) != 1 || !wrote(replies[0]) || replies[0].Body != "yes" {
		t.Errorf("ada reads %+v", replies)
	}
	again := a.application(t, a.connected(t, bob, true, acme).AccessToken, "")
	if got := ask[writtenAnswer](t, again, "schedule_message", late); !got.AlreadySent || a.count(t, "select count(*) from scheduled_messages") != 0 {
		t.Errorf("the same clientId once it is sent: %+v", got)
	}
}

// What an application says tells nothing about what the person has read: what was unread stays so, in the conversation
// and in the thread. Where nothing was, their own message does not count as unread.
func TestWritingThroughAnApplicationMarksNothingAsRead(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	root := a.say(t, bob, acme, general.Id, "a question")
	assistant := a.application(t, a.connected(t, bob, true, acme).AccessToken, "")
	unread := func(what string, conversation, thread int64) {
		t.Helper()
		if got := a.conversation(t, bob, acme, general.Id).Membership.UnreadCount; got != conversation {
			t.Errorf("%s: %d unread, want %d", what, got, conversation)
		}
		if got := into[openapi.Thread](t, a.call(t, bob, http.MethodGet, messagePath(acme, general.Id, root.Id)+"/thread", nil), http.StatusOK).UnreadCount; got != thread {
			t.Errorf("%s: %d unread in the thread, want %d", what, got, thread)
		}
	}
	say := func(arguments object) {
		t.Helper()
		arguments["clientId"] = uuid.NewString()
		ask[writtenAnswer](t, assistant, "send_message", arguments)
	}

	say(object{"conversation": general.Id.String(), "text": "more"})
	say(object{"replyTo": root.Permalink, "text": "nobody yet"})
	unread("with nothing unread before", 0, 0)
	a.say(t, ada, acme, general.Id, "news")
	a.reply(t, ada, acme, general.Id, root.Id, "an answer")
	say(object{"conversation": general.Id.String(), "text": "seen by a model"})
	say(object{"replyTo": root.Permalink, "text": "seen by a model"})
	unread("with something unread before", 2, 2)
	a.say(t, bob, acme, general.Id, "by hand")
	a.reply(t, bob, acme, general.Id, root.Id, "by hand")
	unread("once bob writes", 0, 0)
}

// Whoever begins to follow a thread by a reply of their application has not read what a mention of a group told them
// about there: it stays unread, and so does the notification.
func TestFollowingThroughAnApplicationKeepsWhatAGroupWasToldAbout(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	bobInAcme := a.join(t, ada, acme, bob, "member")
	a.startWorker(t)
	general := a.mainChannel(t, ada, acme)
	design := a.group(t, ada, acme, "design", nil)
	a.addToGroup(t, ada, acme, design.Id, bobInAcme.Id)
	root := a.say(t, ada, acme, general.Id, "the new logo")
	a.reply(t, ada, acme, general.Id, root.Id, "two drafts")
	called := a.reply(t, ada, acme, general.Id, root.Id, groupMention(design.Id)+" which one?")
	last := a.reply(t, ada, acme, general.Id, root.Id, groupMention(design.Id)+" today, please")
	a.told(t)

	assistant := a.application(t, a.connected(t, bob, true, acme).AccessToken, "")
	ask[writtenAnswer](t, assistant, "send_message", object{"replyTo": root.Permalink, "text": "the left one", "clientId": uuid.NewString()})
	a.told(t)
	if got := a.thread(t, bob, acme, general.Id, root.Id); !got.Following || got.LastReadSeq != called.Seq-1 || got.UnreadCount != 3 {
		t.Errorf("bob sees the thread as %+v, want following and unread from %d on", got, called.Seq)
	}
	a.hears(t, bob, map[uuid.UUID]openapi.NotificationKind{called.Id: openapi.NotificationKindMention, last.Id: openapi.NotificationKindMention})
}

// A pod of the previous release that deletes a message leaves the mark in the row; nobody reads it any more.
func TestADeletedMessageCarriesNoMark(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	general := a.mainChannel(t, ada, acme)
	assistant := a.application(t, a.connected(t, ada, true, acme).AccessToken, "")
	sent := ask[writtenAnswer](t, assistant, "send_message", object{"conversation": general.Id.String(), "text": "gone soon", "clientId": uuid.NewString()})
	a.sql(t, "update messages set body = '', deleted_at = now() where id = $1", uuid.MustParse(sent.Message.ID))
	for _, message := range into[openapi.MessageList](t, a.call(t, ada, http.MethodGet, conversationPath(acme, general.Id, "/messages"), nil), http.StatusOK).Items {
		if message.Id.String() == sent.Message.ID && (message.DeletedAt == nil || message.Via != nil) {
			t.Errorf("deleted: %+v", message)
		}
	}
}

// The other Space of a shared channel reads the mark as well.
func TestTheCopyOfAMessageThroughAnApplicationIsMarked(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	pages := a.site(t)
	s := a.sharing(t)
	a.openToApps(t, s.acme, true)
	assistant := a.application(t, a.connected(t, s.ada, true, s.acme).AccessToken, "")
	byHand := a.say(t, s.ada, s.acme, s.launch.Id, "by hand")
	a.copied(t, s.tim, s.globex, s.copy.Id, "the message by hand", func(m openapi.Message) bool { return m.Body == "by hand" && m.Via == nil })

	ask[writtenAnswer](t, assistant, "send_message", object{"conversation": s.launch.Id.String(), "text": pages.url("/secret"), "clientId": uuid.NewString()})
	a.copied(t, s.tim, s.globex, s.copy.Id, "the message through the application", func(m openapi.Message) bool { return m.Body == pages.url("/secret") && wrote(m) })
	// Nor does the copy call the address in it.
	if n := len(a.jobs(t, "link_preview")); n != 0 || pages.hitsOf("/secret") != 0 {
		t.Errorf("%d jobs for previews and %d calls", n, pages.hitsOf("/secret"))
	}
	ask[writtenAnswer](t, assistant, "edit_message", object{"message": byHand.Permalink, "text": "edited by a model"})
	a.copied(t, s.tim, s.globex, s.copy.Id, "the edit through the application", func(m openapi.Message) bool { return m.Body == "edited by a model" && wrote(m) })
}

// Without the right to write, a writing tool says which right is missing and does nothing.
func TestAnApplicationThatMayOnlyReadWritesNothing(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	token := a.connected(t, ada, false, acme).AccessToken
	for tool, scope := range map[string]string{
		"send_message": "messages:write", "edit_message": "messages:write", "schedule_message": "messages:write",
		"add_reaction": "reactions:write", "remove_reaction": "reactions:write", "open_direct_message": "conversations:write",
	} {
		got := a.request(t, a.script(), http.MethodPost, "/mcp", map[string]string{
			"Authorization": "Bearer " + token, "Content-Type": "application/json", "Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25",
		}, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"`+tool+`","arguments":{}}}`))
		challenge := got.header.Get("WWW-Authenticate")
		if !got.failed(t, http.StatusForbidden, "insufficient_scope") || !strings.Contains(challenge, `error="insufficient_scope", scope="`+scope+`"`) {
			t.Errorf("%s: %d %s, WWW-Authenticate %q", tool, got.status, got.body, challenge)
		}
	}
}
