//go:build integration

package api_test

import (
	"net/http"
	"slices"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// replyToo answers a message as who and sends the answer to the conversation as well.
func (a *app) replyToo(t *testing.T, who *person, space openapi.Space, conversation, root uuid.UUID, text string) openapi.Message {
	t.Helper()
	sent := a.call(t, who, http.MethodPost, messagePath(space, conversation, root)+"/replies",
		object{"clientId": uuid.NewString(), "body": text, "alsoInConversation": true})
	return into[openapi.Message](t, sent, http.StatusCreated)
}

// placed checks where an answer stands in its conversation and in its thread, and what it says of its root.
func placed(t *testing.T, message openapi.Message, seq, threadSeq int64, root uuid.UUID, lastReplySeq int64) {
	t.Helper()
	at := message.ConversationPlace
	if at == nil {
		t.Fatalf("%q has no place in the conversation", message.Body)
	}
	if at.Seq != seq || at.ThreadSeq != threadSeq || at.Root.Id != root || at.Root.LastReplySeq != lastReplySeq {
		t.Errorf("%q stands at %+v, want %d in the conversation and %d of %d in the thread of %s", message.Body, at, seq, threadSeq, lastReplySeq, root)
	}
}

// An answer that was also sent to its conversation is one message with two places (docs/specification.md 3.8): in the
// thread it stands like every other, in the history at the next number there, with what it answers.
func TestAnAnswerAlsoStandsInTheConversation(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	root := a.say(t, ada, acme, general.Id, "who is in?")
	if root.ConversationPlace != nil {
		t.Errorf("a message of the history names a place of an answer: %+v", root.ConversationPlace)
	}

	if got := a.reply(t, bob, acme, general.Id, root.Id, "only here"); got.ConversationPlace != nil {
		t.Errorf("an answer for the thread alone has a place in the conversation: %+v", got.ConversationPlace)
	}
	request := object{"clientId": uuid.NewString(), "body": "me", "alsoInConversation": true}
	path := messagePath(acme, general.Id, root.Id) + "/replies"
	both := into[openapi.Message](t, a.call(t, bob, http.MethodPost, path, request), http.StatusCreated)
	if both.Seq != 2 || both.ThreadRootId == nil || *both.ThreadRootId != root.Id {
		t.Errorf("the answer = %+v, want the second of the thread", both)
	}
	placed(t, both, 2, 2, root.Id, 2)
	if got := both.ConversationPlace.Root; got.Kind != openapi.Text || got.Body != "who is in?" || got.DeletedAt != nil || got.AttachmentCount != 0 {
		t.Errorf("the answer names its root as %+v", got)
	}
	if got := both.ConversationPlace.Root; got.CallStartedWith != nil {
		t.Errorf("the root is no entry of a call, but began with %q", *got.CallStartedWith)
	}
	// The same answer again is the one there is, and takes no second place.
	if again := into[openapi.Message](t, a.call(t, bob, http.MethodPost, path, request), http.StatusOK); again.Id != both.Id {
		t.Errorf("the answer sent twice is stored as %s and %s", both.Id, again.Id)
	}
	a.say(t, ada, acme, general.Id, "good")
	a.reply(t, ada, acme, general.Id, root.Id, "newer")

	// The history has it in the row, with its place there as its number; the thread keeps its own numbers.
	history := a.history(t, ada, acme, general.Id, "")
	if !slices.Equal(bodies(history), []string{"who is in?", "me", "good"}) || !slices.Equal(seqs(history), []int64{1, 2, 3}) {
		t.Fatalf("history = %v at %v", bodies(history), seqs(history))
	}
	if history[1].Id != both.Id || history[1].Thread != nil {
		t.Errorf("the answer in the history = %+v", history[1])
	}
	placed(t, history[1], 2, 2, root.Id, 3)
	thread := a.replies(t, ada, acme, general.Id, root.Id, "")
	if !slices.Equal(bodies(thread), []string{"only here", "me", "newer"}) || !slices.Equal(seqs(thread), []int64{1, 2, 3}) {
		t.Errorf("thread = %v at %v", bodies(thread), seqs(thread))
	}
	placed(t, thread[1], 2, 2, root.Id, 3)
	for query, want := range map[string][]int64{
		"?before=3&limit=1": {2}, "?before=3": {1, 2}, "?after=1&limit=1": {2}, "?after=1": {2, 3}, "?before=2": {1}, "?after=2": {3}, "?limit=2": {2, 3},
	} {
		if got := seqs(a.history(t, ada, acme, general.Id, query)); !slices.Equal(got, want) {
			t.Errorf("history %s = %v, want %v", query, got, want)
		}
	}
	shown := into[openapi.Message](t, a.call(t, ada, http.MethodGet, messagePath(acme, general.Id, both.Id), nil), http.StatusOK)
	if shown.Seq != 2 {
		t.Errorf("the answer by itself has the number %d, want the one in its thread", shown.Seq)
	}
	placed(t, shown, 2, 2, root.Id, 3)

	// It is one message: what happens to it, happens in both places.
	a.edit(t, bob, acme, general.Id, both.Id, "me too")
	if got := a.history(t, ada, acme, general.Id, "")[1]; got.Body != "me too" || got.EditedAt == nil {
		t.Errorf("after the edit the history has %+v", got)
	}
	a.edit(t, ada, acme, general.Id, root.Id, "who joins?")
	if got := a.history(t, ada, acme, general.Id, "")[1].ConversationPlace.Root; got.Body != "who joins?" {
		t.Errorf("after the edit of the root the answer names it as %+v", got)
	}
	for _, message := range []uuid.UUID{root.Id, both.Id} {
		author := ada
		if message == both.Id {
			author = bob
		}
		if got := a.call(t, author, http.MethodDelete, messagePath(acme, general.Id, message), nil); got.status != http.StatusNoContent {
			t.Fatalf("delete: status %d, body %q", got.status, got.body)
		}
	}
	history = a.history(t, ada, acme, general.Id, "")
	if len(history) != 3 || history[1].DeletedAt == nil || history[1].Body != "" {
		t.Fatalf("after deleting the answer the history = %+v", history)
	}
	if got := history[1].ConversationPlace.Root; got.DeletedAt == nil || got.Body != "" {
		t.Errorf("after deleting the root the answer names it as %+v", got)
	}
	if got := a.replies(t, ada, acme, general.Id, root.Id, "")[1]; got.DeletedAt == nil {
		t.Errorf("the deleted answer still stands in the thread: %+v", got)
	}
}

// Everybody hears of the answer once, with its number in the thread and its place in the conversation; an edit that
// mentions somebody makes them load the counters of the conversation.
func TestAnAnswerAlsoSentToTheConversationArrivesOnce(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	a.say(t, ada, acme, general.Id, "hello")
	root := a.say(t, ada, acme, general.Id, "ideas, "+mention(bobMember.Id)+"?")
	l := a.startRealtime(t)
	bobTab := l.open(t, bob)

	answer := a.replyToo(t, ada, acme, general.Id, root.Id, "one")
	heard := bobTab.hears(t, "message.created", "message.updated")
	got := heard[0].Message
	if got == nil || got.Id != answer.Id || got.Seq != 1 || got.ThreadRootId == nil {
		t.Fatalf("bob heard the answer as %+v", got)
	}
	placed(t, *got, 3, 1, root.Id, 1)
	if names := refNames(got.ConversationPlace.Root.Mentions); !slices.Equal(names, []string{"Bob"}) {
		t.Errorf("the root in the event mentions %v", names)
	}
	l.quiet(t, bobTab)

	a.edit(t, ada, acme, general.Id, answer.Id, "one, "+mention(bobMember.Id))
	bobTab.hears(t, "message.updated", "threads.changed", "conversations.changed")
	l.quiet(t, bobTab)
}

// A guest reads the answer in the conversation, and in the root it names only whom they see otherwise as well.
func TestAGuestReadsWhatAnAnswerInTheConversationAnswers(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, gia := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "gia")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	ship := a.channel(t, ada, acme, "ship", nil)
	a.guest(t, ada, acme, gia, ship.Id)
	root := a.say(t, ada, acme, ship.Id, "ask "+mention(bobMember.Id))
	l := a.startRealtime(t)
	giaTab := l.open(t, gia)
	a.replyToo(t, ada, acme, ship.Id, root.Id, "done")

	if got := a.history(t, ada, acme, ship.Id, "")[1].ConversationPlace.Root.Mentions; !slices.Equal(refNames(got), []string{"Bob"}) {
		t.Errorf("ada reads the mentions %v in the root", refNames(got))
	}
	if got := a.history(t, gia, acme, ship.Id, "")[1].ConversationPlace.Root; len(got.Mentions) != 0 || got.Body == "" {
		t.Errorf("the guest reads the root as %+v, want nobody named", got)
	}
	if got := giaTab.hears(t, "message.created")[0].Message; got == nil || got.ConversationPlace == nil || len(got.ConversationPlace.Root.Mentions) != 0 {
		t.Errorf("the guest heard the answer as %+v, want nobody named", got)
	}
}

// The answer concerns people in the conversation like a message there, and whoever follows the thread besides; nobody
// is told twice, and each has it unread where it reached them.
func TestAnAnswerAlsoSentToTheConversationTellsEachMemberOnce(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "member")
	danMember := a.join(t, ada, acme, dan, "member")
	a.join(t, ada, acme, eve, "member")
	a.startWorker(t)
	general := a.mainChannel(t, ada, acme)
	a.leveled(t, cy, acme, general.Id, "all")
	root := a.say(t, bob, acme, general.Id, "ideas?")
	a.told(t)
	heardBefore := map[uuid.UUID]openapi.NotificationKind{root.Id: openapi.NotificationKindMessage}
	a.hears(t, cy, heardBefore)

	// bob follows the thread as who began it, cy wants to hear everything, dan is named, eve has asked for nothing.
	answer := a.replyToo(t, ada, acme, general.Id, root.Id, "what about "+mention(danMember.Id)+"?")
	a.told(t)
	a.hears(t, ada, nil)
	a.hears(t, bob, map[uuid.UUID]openapi.NotificationKind{answer.Id: openapi.NotificationKindThread})
	a.hears(t, cy, map[uuid.UUID]openapi.NotificationKind{root.Id: openapi.NotificationKindMessage, answer.Id: openapi.NotificationKindMessage})
	a.hears(t, dan, map[uuid.UUID]openapi.NotificationKind{answer.Id: openapi.NotificationKindMention})
	a.hears(t, eve, nil)
	note := func(who *person) openapi.Notification {
		return into[openapi.Notification](t, a.call(t, who, http.MethodGet, notificationPath(acme, answer.Id), nil), http.StatusOK)
	}
	if got := note(bob); got.Seq != 1 || got.ThreadRootId == nil || *got.ThreadRootId != root.Id {
		t.Errorf("bob's notification reads %d in %v, want the thread", got.Seq, got.ThreadRootId)
	}
	if got := note(dan); got.Seq != 2 || got.ThreadRootId != nil {
		t.Errorf("dan's notification reads %d in %v, want the conversation", got.Seq, got.ThreadRootId)
	}

	// Taken back, the mention leaves dan what the thread gives him, which he follows since.
	a.edit(t, ada, acme, general.Id, answer.Id, "what else?")
	a.hears(t, dan, map[uuid.UUID]openapi.NotificationKind{answer.Id: openapi.NotificationKindThread})
	if got := note(dan); got.Seq != 1 || got.ThreadRootId == nil {
		t.Errorf("without the mention dan's notification reads %d in %v, want the thread", got.Seq, got.ThreadRootId)
	}
	if got := a.readState(t, cy, acme, general.Id, 2); got.status != http.StatusOK {
		t.Fatalf("read: status %d", got.status)
	}
	a.hears(t, cy, nil)

	// <@channel> addresses the conversation, which it does not from a thread alone.
	a.reply(t, ada, acme, general.Id, root.Id, "<@channel> in here")
	a.told(t)
	a.hears(t, eve, nil)
	call := a.replyToo(t, ada, acme, general.Id, root.Id, "<@channel> to all")
	a.told(t)
	a.hears(t, eve, map[uuid.UUID]openapi.NotificationKind{call.Id: openapi.NotificationKindMention})
}

// An answer to the entry of a call says so, as the entry has no text to name it by; and a bot sends one with its token.
func TestAnAnswerToACallAndOneOfABotAlsoStandInTheConversation(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	entry := a.startCall(t, ada, acme, general.Id).MessageId
	both := a.replyToo(t, ada, acme, general.Id, entry, "the notes follow")
	if got := both.ConversationPlace.Root; got.Kind != openapi.CallEntry || got.Body != "" || got.AttachmentCount != 0 {
		t.Errorf("the answer names the call as %+v", got)
	}

	bot := a.bot(t, ada, acme, "Notes")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	secret := a.token(t, ada, acme, bot.Id, "messages:write").Secret
	path := messagePath(acme, general.Id, entry) + "/replies"
	sent := into[openapi.Message](t, a.asBot(t, secret, http.MethodPost, path,
		object{"clientId": uuid.NewString(), "body": "here they are", "alsoInConversation": true}), http.StatusCreated)
	placed(t, sent, 3, 2, entry, 2)
	if got := bodies(a.history(t, ada, acme, general.Id, "")); !slices.Equal(got, []string{"", "the notes follow", "here they are"}) {
		t.Errorf("history = %v", got)
	}
}

// A connected application that reads around the link of such an answer finds it at its place in the conversation, and in
// the thread at the one it has there.
func TestAnApplicationReadsAroundAnAnswerInTheConversation(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	general := a.mainChannel(t, ada, acme)
	root := a.say(t, ada, acme, general.Id, "who is in?")
	for _, text := range []string{"two", "three", "four"} {
		a.say(t, ada, acme, general.Id, text)
	}
	alone := a.reply(t, ada, acme, general.Id, root.Id, "only here")
	both := a.replyToo(t, ada, acme, general.Id, root.Id, "me")
	a.say(t, ada, acme, general.Id, "six")
	assistant := a.application(t, a.connected(t, ada, false, acme).AccessToken, revisions[0])

	around := func(link string) messagesAnswer {
		return ask[messagesAnswer](t, assistant, "read_messages", object{"conversation": link, "limit": 3})
	}
	if got := around(both.Permalink); !slices.Equal(texts(got.Messages), []string{"four", "me", "six"}) || got.Messages[1].Position != 5 ||
		got.Messages[1].ReplyTo != root.Id.String() || !got.HasOlder || got.HasNewer {
		t.Errorf("around the answer in the conversation: %+v", got)
	}
	if got := around(alone.Permalink); len(got.Messages) == 0 || got.Messages[0].ID != root.Id.String() {
		t.Errorf("around the answer of the thread alone: %+v, want its root", got)
	}
	thread := ask[messagesAnswer](t, assistant, "read_thread", object{"message": both.Permalink})
	if !slices.Equal(texts(thread.Replies), []string{"only here", "me"}) || thread.Replies[1].Position != 2 {
		t.Errorf("the thread: %+v", thread)
	}
}

// A scheduled answer keeps the choice until its time; without a thread there is nothing to choose.
func TestAScheduledAnswerAlsoGoesToTheConversation(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	root := a.say(t, ada, acme, general.Id, "lunch?")
	both := a.schedule(t, ada, acme, general.Id, object{"body": "yes", "threadRootId": root.Id, "alsoInConversation": true})
	alone := a.schedule(t, ada, acme, general.Id, object{"body": "no", "threadRootId": root.Id})
	if both.AlsoInConversation == nil || !*both.AlsoInConversation || alone.AlsoInConversation == nil || *alone.AlsoInConversation {
		t.Errorf("scheduled with %v and %v, want true and false", both.AlsoInConversation, alone.AlsoInConversation)
	}
	refused := a.call(t, ada, http.MethodPost, conversationPath(acme, general.Id, "/scheduled-messages"),
		object{"clientId": uuid.NewString(), "body": "hm", "sendAt": both.SendAt, "alsoInConversation": true})
	if !refused.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(refused.fields(t), []string{"alsoInConversation: not_allowed"}) {
		t.Errorf("without a thread: status %d, body %q", refused.status, refused.body)
	}

	// Whoever asks for their data learns of the choice as well.
	export := exported[openapi.AccountExport](t, a, ada, "/api/v1/account/export", "nacho-account")
	for _, scheduled := range export.Spaces[0].ScheduledMessages {
		if want := scheduled.Id == both.Id; scheduled.AlsoInConversation == nil || *scheduled.AlsoInConversation != want {
			t.Errorf("the export has %q with %v, want %t", scheduled.Body, scheduled.AlsoInConversation, want)
		}
	}
	if got := len(export.Spaces[0].ScheduledMessages); got != 2 {
		t.Errorf("the export has %d scheduled messages, want 2", got)
	}

	a.startWorker(t)
	a.due(t)
	eventually(t, "both answers sent", func() bool { return a.count(t, "select count(*) from scheduled_messages") == 0 })
	if got := bodies(a.history(t, ada, acme, general.Id, "")); !slices.Equal(got, []string{"lunch?", "yes"}) {
		t.Errorf("history = %v", got)
	}
	if got := a.replies(t, ada, acme, general.Id, root.Id, ""); len(got) != 2 {
		t.Errorf("the thread has %d answers, want 2", len(got))
	}
}

// In a shared channel, the copy of the answer takes both places as well.
func TestAnAnswerAlsoSentToASharedChannelIsCopiedIntoBothPlaces(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	root := a.say(t, s.ada, s.acme, s.launch.Id, "ready?")
	a.replyToo(t, s.mia, s.acme, s.launch.Id, root.Id, "nearly")
	a.reply(t, s.ada, s.acme, s.launch.Id, root.Id, "hurry")
	there := a.copied(t, s.tim, s.globex, s.copy.Id, "the root in the other space", saying("ready?"))
	copied := a.copied(t, s.tim, s.globex, s.copy.Id, "the answer in the other space's channel", saying("nearly"))
	eventually(t, "both answers in the other space's thread", func() bool {
		return len(a.replies(t, s.tim, s.globex, s.copy.Id, there.Id, "")) == 2
	})
	placed(t, copied, there.Seq+1, copied.ConversationPlace.ThreadSeq, there.Id, copied.ConversationPlace.Root.LastReplySeq)
	if got := bodies(a.history(t, s.tim, s.globex, s.copy.Id, "")); !slices.Equal(got, []string{"ready?", "nearly"}) {
		t.Errorf("the other space's channel = %v", got)
	}
}

// The export of a space names both places, and what the owners see of a private channel counts the answer as its
// newest message.
func TestAnAnswerAlsoSentToTheConversationIsKnownToTheOwners(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	root := a.say(t, ada, acme, general.Id, "ideas?")
	a.reply(t, bob, acme, general.Id, root.Id, "one")
	both := a.replyToo(t, bob, acme, general.Id, root.Id, "two")
	export := exported[openapi.SpaceExport](t, a, ada, spacePath(acme, "/export"), "nacho-acme")
	if got := byBody(t, export.Messages, "two"); got.Id != both.Id || got.Seq != 2 || got.ConversationSeq == nil || *got.ConversationSeq != 2 {
		t.Errorf("the export has the answer as %+v", got)
	}
	if got := byBody(t, export.Messages, "one"); got.ConversationSeq != nil {
		t.Errorf("the export places the answer of the thread alone at %d", *got.ConversationSeq)
	}

	board := a.channel(t, bob, acme, "board", object{"private": true})
	secret := a.say(t, bob, acme, board.Id, "psst")
	last := a.replyToo(t, bob, acme, board.Id, secret.Id, "still here")
	listed := into[openapi.PrivateChannelList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/private-channels"), nil), http.StatusOK)
	if len(listed.Items) != 1 || listed.Items[0].LastMessageAt == nil || !listed.Items[0].LastMessageAt.Equal(last.CreatedAt) {
		t.Errorf("the owner sees the private channels as %+v, want one with its newest message at %s", listed.Items, last.CreatedAt)
	}
}
