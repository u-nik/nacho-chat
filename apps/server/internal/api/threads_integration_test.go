//go:build integration

package api_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/pressly/goose/v3"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/migrations"
	"github.com/u-nik/nacho-chat/apps/server/internal/migrate"
)

func threadPath(space openapi.Space, conversation, root uuid.UUID, rest ...string) string {
	return messagePath(space, conversation, root) + "/thread" + strings.Join(rest, "")
}

// reply answers a message as who.
func (a *app) reply(t *testing.T, who *person, space openapi.Space, conversation, root uuid.UUID, text string) openapi.Message {
	t.Helper()
	sent := a.call(t, who, http.MethodPost, messagePath(space, conversation, root)+"/replies", object{"clientId": uuid.NewString(), "body": text})
	return into[openapi.Message](t, sent, http.StatusCreated)
}

// replies returns the answers of a thread as who reads them.
func (a *app) replies(t *testing.T, who *person, space openapi.Space, conversation, root uuid.UUID, query string) []openapi.Message {
	t.Helper()
	listed := a.call(t, who, http.MethodGet, messagePath(space, conversation, root)+"/replies"+query, nil)
	return into[openapi.MessageList](t, listed, http.StatusOK).Items
}

func (a *app) thread(t *testing.T, who *person, space openapi.Space, conversation, root uuid.UUID) openapi.Thread {
	t.Helper()
	return into[openapi.Thread](t, a.call(t, who, http.MethodGet, threadPath(space, conversation, root), nil), http.StatusOK)
}

func (a *app) unread(t *testing.T, who *person, space openapi.Space) openapi.UnreadCount {
	t.Helper()
	counts := into[openapi.UnreadCounts](t, a.call(t, who, http.MethodGet, "/api/v1/account/unread", nil), http.StatusOK)
	for _, count := range counts.Spaces {
		if count.SpaceId == space.Id {
			return count
		}
	}
	t.Fatalf("%s has no counters for %s", who.name, space.Slug)
	return openapi.UnreadCount{}
}

func refNames(members []openapi.MemberRef) []string {
	found := []string{}
	for _, member := range members {
		found = append(found, member.Name)
	}
	return found
}

func mention(member uuid.UUID) string {
	return "<@" + member.String() + ">"
}

func TestAnswersFormAThreadNextToTheConversation(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	root := a.say(t, ada, acme, general.Id, "who is in?")
	if root.Thread != nil || root.ThreadRootId != nil || root.Revision != 1 {
		t.Fatalf("a fresh message has a thread already: %+v", root)
	}

	clientID := uuid.New()
	sent := a.call(t, bob, http.MethodPost, messagePath(acme, general.Id, root.Id)+"/replies", object{"clientId": clientID, "body": "me"})
	first := into[openapi.Message](t, sent, http.StatusCreated)
	if first.Seq != 1 || first.ThreadRootId == nil || *first.ThreadRootId != root.Id || first.ConversationId != general.Id || first.Thread != nil {
		t.Fatalf("first answer = %+v", first)
	}
	if want := messagePath(acme, general.Id, first.Id); sent.header.Get("Location") != want {
		t.Errorf("Location = %q, want %q", sent.header.Get("Location"), want)
	}
	// The same answer again is the one there is.
	again := a.call(t, bob, http.MethodPost, messagePath(acme, general.Id, root.Id)+"/replies", object{"clientId": clientID, "body": "me"})
	if got := into[openapi.Message](t, again, http.StatusOK); got.Id != first.Id {
		t.Errorf("the answer sent twice is stored as %s and %s", first.Id, got.Id)
	}
	a.reply(t, ada, acme, general.Id, root.Id, "great")
	third := a.reply(t, bob, acme, general.Id, root.Id, "when?")
	if third.Seq != 3 {
		t.Errorf("the third answer has the sequence number %d", third.Seq)
	}

	// The conversation keeps its own row: the answers are not in it, and nothing there is unread for them.
	history := a.history(t, ada, acme, general.Id, "")
	if got := bodies(history); !slices.Equal(got, []string{"who is in?"}) {
		t.Fatalf("history = %v, want the message alone", got)
	}
	shown := history[0]
	if shown.Thread == nil || shown.Thread.ReplyCount != 3 || shown.Thread.LastReplySeq != 3 || shown.Thread.LastReplyAt.IsZero() {
		t.Fatalf("the message shows its thread as %+v", shown.Thread)
	}
	if got := refNames(shown.Thread.Participants); !slices.Equal(got, []string{"Bob", "Ada"}) {
		t.Errorf("participants = %v, want who answered last first, each once", got)
	}
	if shown.Revision != 4 {
		t.Errorf("revision of the message after three answers = %d, want 4", shown.Revision)
	}
	if got := a.conversation(t, bob, acme, general.Id); got.LastSeq != 1 || got.Membership.UnreadCount != 1 {
		t.Errorf("the channel counts answers: lastSeq %d, unread for bob %d", got.LastSeq, got.Membership.UnreadCount)
	}

	// The answers are read in pages from either end, like the history.
	if got := bodies(a.replies(t, ada, acme, general.Id, root.Id, "")); !slices.Equal(got, []string{"me", "great", "when?"}) {
		t.Errorf("answers = %v", got)
	}
	if got := seqs(a.replies(t, ada, acme, general.Id, root.Id, "?before=3&limit=1")); !slices.Equal(got, []int64{2}) {
		t.Errorf("the answer before the third = %v", got)
	}
	if got := seqs(a.replies(t, ada, acme, general.Id, root.Id, "?after=1")); !slices.Equal(got, []int64{2, 3}) {
		t.Errorf("the answers after the first = %v", got)
	}
	for _, query := range []string{"?before=0", "?after=-1", "?before=2&after=1", "?limit=0"} {
		if got := a.call(t, ada, http.MethodGet, messagePath(acme, general.Id, root.Id)+"/replies"+query, nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("answers %s: status %d, body %q", query, got.status, got.body)
		}
	}
	// An answer is a message like any other: read alone, edited and deleted by its address.
	if got := into[openapi.Message](t, a.call(t, ada, http.MethodGet, messagePath(acme, general.Id, first.Id), nil), http.StatusOK); got.Body != "me" {
		t.Errorf("the answer read alone = %+v", got)
	}
	edited := into[openapi.Message](t, a.call(t, bob, http.MethodPatch, messagePath(acme, general.Id, first.Id), object{"body": "me too"}), http.StatusOK)
	if edited.EditedAt == nil || edited.Seq != 1 || edited.ThreadRootId == nil {
		t.Errorf("edited answer = %+v", edited)
	}
	if got := a.call(t, bob, http.MethodDelete, messagePath(acme, general.Id, third.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete answer: status %d", got.status)
	}
	if got := a.replies(t, ada, acme, general.Id, root.Id, ""); len(got) != 3 || got[2].DeletedAt == nil || got[2].Body != "" {
		t.Errorf("after deleting the last answer the thread reads %+v", got)
	}
	if got := a.thread(t, ada, acme, general.Id, root.Id).Root.Thread; got == nil || got.ReplyCount != 3 {
		t.Errorf("a deleted answer leaves the count at %+v, want it to keep counting", got)
	}

	// Threads are one level deep, and only what is there is answered.
	for name, target := range map[string]uuid.UUID{"an answer": first.Id, "nothing": uuid.New()} {
		got := a.call(t, ada, http.MethodPost, messagePath(acme, general.Id, target)+"/replies", object{"clientId": uuid.NewString(), "body": "deeper"})
		if !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("answering %s: status %d, body %q", name, got.status, got.body)
		}
		for _, path := range []string{"/replies", "/thread"} {
			if got := a.call(t, ada, http.MethodGet, messagePath(acme, general.Id, target)+path, nil); !got.failed(t, http.StatusNotFound, "not_found") {
				t.Errorf("%s of %s: status %d, body %q", path, name, got.status, got.body)
			}
		}
	}
	// A deleted message starts no thread; one that has answers keeps taking them.
	lone := a.say(t, ada, acme, general.Id, "never mind")
	for _, message := range []openapi.Message{lone, root} {
		if got := a.call(t, ada, http.MethodDelete, messagePath(acme, general.Id, message.Id), nil); got.status != http.StatusNoContent {
			t.Fatalf("delete: status %d", got.status)
		}
	}
	if got := a.call(t, bob, http.MethodPost, messagePath(acme, general.Id, lone.Id)+"/replies", object{"clientId": uuid.NewString(), "body": "what?"}); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("answering a deleted message without a thread: status %d, body %q", got.status, got.body)
	}
	if got := a.reply(t, bob, acme, general.Id, root.Id, "still here"); got.Seq != 4 {
		t.Errorf("an answer to a deleted message with a thread got the sequence number %d", got.Seq)
	}
	if got := a.thread(t, bob, acme, general.Id, root.Id).Root; got.DeletedAt == nil || got.Thread == nil || got.Thread.ReplyCount != 4 {
		t.Errorf("the thread of a deleted message shows its root as %+v", got)
	}
}

// joinChannel puts member into a channel, as who: oneself into a public one, or somebody else.
func (a *app) joinChannel(t *testing.T, who *person, space openapi.Space, conversation, member uuid.UUID) {
	t.Helper()
	joined := a.call(t, who, http.MethodPut, conversationPath(space, conversation, "/members/", member.String()), nil)
	if joined.status != http.StatusCreated {
		t.Fatalf("%s joins: status %d, body %q", who.name, joined.status, joined.body)
	}
}

func TestWhoWritesInAThreadOrIsMentionedThereFollowsIt(t *testing.T) {
	a := newApp(t)
	ada, bob, cy, dan := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	danMember := a.join(t, ada, acme, dan, "member")
	team := a.channel(t, ada, acme, "team", nil)
	a.joinChannel(t, bob, acme, team.Id, bobMember.Id)
	a.joinChannel(t, cy, acme, team.Id, cyMember.Id)
	root := a.say(t, ada, acme, team.Id, "plan?")

	if got := a.thread(t, ada, acme, team.Id, root.Id); got.Following || got.LastReadSeq != 0 || got.UnreadCount != 0 || got.Root.Id != root.Id {
		t.Fatalf("a message without answers is a thread nobody follows: %+v", got)
	}
	// The first answer: who answers follows and has read it, who wrote the message follows and has not.
	// Dan is mentioned but not in the channel.
	a.reply(t, bob, acme, team.Id, root.Id, "friday? "+mention(danMember.Id))
	if got := a.thread(t, bob, acme, team.Id, root.Id); !got.Following || got.LastReadSeq != 1 || got.UnreadCount != 0 {
		t.Errorf("who answered sees the thread as %+v", got)
	}
	if got := a.thread(t, ada, acme, team.Id, root.Id); !got.Following || got.LastReadSeq != 0 || got.UnreadCount != 1 {
		t.Errorf("who wrote the message sees the thread as %+v", got)
	}
	if got := a.thread(t, cy, acme, team.Id, root.Id); got.Following {
		t.Errorf("somebody who has nothing to do with the thread follows it: %+v", got)
	}
	if n := a.count(t, "select count(*) from thread_subscriptions where member_id = $1", danMember.Id); n != 0 {
		t.Error("somebody outside the channel follows a thread in it")
	}
	// Whoever is mentioned follows from that answer on.
	a.reply(t, bob, acme, team.Id, root.Id, "what do you think, "+mention(cyMember.Id)+"?")
	if got := a.thread(t, cy, acme, team.Id, root.Id); !got.Following || got.LastReadSeq != 1 || got.UnreadCount != 1 {
		t.Errorf("who was mentioned sees the thread as %+v", got)
	}
	for who, want := range map[*person]int64{ada: 1, bob: 0, cy: 1, dan: 0} {
		if got := a.unread(t, who, acme).ThreadCount; got != want {
			t.Errorf("%s has %d threads with something new, want %d", who.name, got, want)
		}
	}
	// The conversation itself has nothing new for anybody because of the answers.
	if got := a.unread(t, cy, acme); got.UnreadCount != 1 || got.MentionCount != 0 {
		t.Errorf("cy's counters = %+v, want the one message of the channel unread and no mention there", got)
	}

	// Reading: up to an answer, never beyond the last, and only for who follows.
	read := func(who *person, seq int64) answer {
		return a.call(t, who, http.MethodPut, threadPath(acme, team.Id, root.Id, "/read-state"), object{"lastReadSeq": seq})
	}
	if got := into[openapi.Thread](t, read(ada, 2), http.StatusOK); got.LastReadSeq != 2 || got.UnreadCount != 0 {
		t.Errorf("after reading, the thread is %+v", got)
	}
	if got := a.unread(t, ada, acme).ThreadCount; got != 0 {
		t.Errorf("ada has %d threads with something new after reading", got)
	}
	if got := into[openapi.Thread](t, read(ada, 1), http.StatusOK); got.UnreadCount != 1 {
		t.Errorf("marking the last answer unread leaves %+v", got)
	}
	for _, seq := range []int64{-1, 3} {
		if got := read(ada, seq); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("reading up to %d of 2: status %d, body %q", seq, got.status, got.body)
		}
	}
	if got := read(dan, 0); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("reading a thread of a channel one is not in: status %d, body %q", got.status, got.body)
	}

	// Following can be switched off and on. Who stops has no read state; who starts has read what is there.
	subscription := threadPath(acme, team.Id, root.Id, "/subscription")
	if got := a.call(t, cy, http.MethodDelete, subscription, nil); got.status != http.StatusNoContent {
		t.Fatalf("unfollow: status %d, body %q", got.status, got.body)
	}
	if got := a.thread(t, cy, acme, team.Id, root.Id); got.Following || got.UnreadCount != 0 {
		t.Errorf("after unfollowing, the thread is %+v", got)
	}
	if got := into[openapi.Thread](t, read(cy, 2), http.StatusOK); got.Following || got.LastReadSeq != 0 {
		t.Errorf("reading without following changed something: %+v", got)
	}
	if got := a.unread(t, cy, acme).ThreadCount; got != 0 {
		t.Errorf("cy has %d threads with something new without following any", got)
	}
	if got := a.call(t, cy, http.MethodDelete, subscription, nil); got.status != http.StatusNoContent {
		t.Errorf("unfollowing twice: status %d", got.status)
	}
	if got := into[openapi.Thread](t, a.call(t, cy, http.MethodPut, subscription, nil), http.StatusOK); !got.Following || got.LastReadSeq != 2 || got.UnreadCount != 0 {
		t.Errorf("after following by hand, the thread is %+v", got)
	}
	// Following again keeps the read state there is.
	if got := into[openapi.Thread](t, read(cy, 1), http.StatusOK); got.UnreadCount != 1 {
		t.Fatalf("thread = %+v", got)
	}
	if got := into[openapi.Thread](t, a.call(t, cy, http.MethodPut, subscription, nil), http.StatusOK); got.LastReadSeq != 1 {
		t.Errorf("following twice moved the read state to %d", got.LastReadSeq)
	}
	// Writing after unfollowing follows again, and so does a mention added by an edit.
	if got := a.call(t, ada, http.MethodDelete, subscription, nil); got.status != http.StatusNoContent {
		t.Fatalf("unfollow: status %d", got.status)
	}
	third := a.reply(t, ada, acme, team.Id, root.Id, "friday it is")
	if got := a.thread(t, ada, acme, team.Id, root.Id); !got.Following || got.LastReadSeq != 3 {
		t.Errorf("after writing again, the thread is %+v", got)
	}
	if got := a.call(t, cy, http.MethodDelete, subscription, nil); got.status != http.StatusNoContent {
		t.Fatalf("unfollow: status %d", got.status)
	}
	edited := a.call(t, ada, http.MethodPatch, messagePath(acme, team.Id, third.Id), object{"body": "friday it is, " + mention(cyMember.Id)})
	if edited.status != http.StatusOK {
		t.Fatalf("edit: status %d, body %q", edited.status, edited.body)
	}
	if got := a.thread(t, cy, acme, team.Id, root.Id); !got.Following || got.LastReadSeq != 2 || got.UnreadCount != 1 {
		t.Errorf("after being mentioned by an edit, the thread is %+v", got)
	}
	// An edit that keeps a mention is no new one: whoever stopped following since stays out.
	if got := a.call(t, cy, http.MethodDelete, subscription, nil); got.status != http.StatusNoContent {
		t.Fatalf("unfollow: status %d", got.status)
	}
	again := a.call(t, ada, http.MethodPatch, messagePath(acme, team.Id, third.Id), object{"body": "friday it is! " + mention(cyMember.Id)})
	if again.status != http.StatusOK {
		t.Fatalf("edit again: status %d, body %q", again.status, again.body)
	}
	if got := a.thread(t, cy, acme, team.Id, root.Id); got.Following {
		t.Errorf("an edit that kept the mention made cy follow again: %+v", got)
	}
}

// Following a thread and answering in it both need the conversation and the message it began with: the new
// row of who follows refers to both, and PostgreSQL locks them for it. Taken in different orders, the two
// wait for each other until the database ends one of them, and that one fails for no reason of its own.
func TestFollowingAndAnsweringAtTheSameTimeDoNotWaitForEachOther(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	team := a.channel(t, ada, acme, "team", nil)
	a.joinChannel(t, bob, acme, team.Id, bobMember.Id)
	root := a.say(t, ada, acme, team.Id, "plan?")
	subscription := threadPath(acme, team.Id, root.Id, "/subscription")
	replies := messagePath(acme, team.Id, root.Id) + "/replies"

	for round := range 12 {
		answers := make(chan answer, 64)
		var wg sync.WaitGroup
		wg.Add(2)
		go func() {
			defer wg.Done()
			// Only a new row takes the locks: bob follows and stops following in turn.
			for range 8 {
				answers <- a.call(t, bob, http.MethodPut, subscription, nil)
				answers <- a.call(t, bob, http.MethodDelete, subscription, nil)
			}
		}()
		go func() {
			defer wg.Done()
			for range 8 {
				answers <- a.call(t, ada, http.MethodPost, replies, object{"clientId": uuid.NewString(), "body": "soon"})
			}
		}()
		wg.Wait()
		close(answers)
		// Every call succeeds: one the database ended would be a 500, and one that was refused would not
		// have taken the locks this is about.
		for got := range answers {
			if got.status < http.StatusOK || got.status >= http.StatusMultipleChoices {
				t.Fatalf("round %d: status %d, body %q", round, got.status, got.body)
			}
		}
	}
	if got := a.thread(t, ada, acme, team.Id, root.Id); got.Root.Thread == nil || got.Root.Thread.ReplyCount != 12*8 {
		t.Fatalf("after all rounds the thread is %+v, want every answer in it", got.Root.Thread)
	}
}

// The routes below a message find it in its own conversation only: with the address of another
// conversation one belongs to, a message of a private channel is not there.
func TestThreadsAndReactionsOfAMessageAreOnlyUnderItsConversation(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	hidden := a.say(t, ada, acme, secret.Id, "between us")
	a.reply(t, ada, acme, secret.Id, hidden.Id, "really")
	if got := a.call(t, ada, http.MethodPut, reactionPath(acme, secret.Id, hidden.Id, "🤫"), nil); got.status != http.StatusOK {
		t.Fatalf("react: status %d, body %q", got.status, got.body)
	}

	elsewhere := messagePath(acme, general.Id, hidden.Id)
	for name, request := range map[string]struct {
		method, path string
		body         object
	}{
		"the answers":        {http.MethodGet, elsewhere + "/replies", nil},
		"an answer":          {http.MethodPost, elsewhere + "/replies", object{"clientId": uuid.NewString(), "body": "me too"}},
		"the thread":         {http.MethodGet, elsewhere + "/thread", nil},
		"following":          {http.MethodPut, elsewhere + "/thread/subscription", nil},
		"unfollowing":        {http.MethodDelete, elsewhere + "/thread/subscription", nil},
		"reading":            {http.MethodPut, elsewhere + "/thread/read-state", object{"lastReadSeq": 1}},
		"who reacted":        {http.MethodGet, elsewhere + "/reactions", nil},
		"reacting":           {http.MethodPut, reactionPath(acme, general.Id, hidden.Id, "👀"), nil},
		"taking a reaction":  {http.MethodDelete, reactionPath(acme, general.Id, hidden.Id, "🤫"), nil},
		"the message itself": {http.MethodGet, elsewhere, nil},
	} {
		if got := a.call(t, bob, request.method, request.path, request.body); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s of a message under another conversation: status %d, body %.200q", name, got.status, got.body)
		}
	}
	// Nothing of it took effect.
	shown := a.thread(t, ada, acme, secret.Id, hidden.Id).Root
	if shown.Thread == nil || shown.Thread.ReplyCount != 1 || !slices.Equal(summary(shown.Reactions), []string{"🤫 1 mine"}) {
		t.Errorf("after the refused calls the message shows %+v with the reactions %v", shown.Thread, summary(shown.Reactions))
	}
}

// Whoever left the conversation of a thread they follow hears nothing of what is answered there: the
// event would tell them when somebody writes in a channel that is none of theirs any more.
func TestAThreadTellsNothingToWhoLeftItsConversation(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	team := a.channel(t, ada, acme, "team", object{"private": true})
	a.joinChannel(t, ada, acme, team.Id, bobMember.Id)
	root := a.say(t, ada, acme, team.Id, "plans?")
	a.reply(t, bob, acme, team.Id, root.Id, "none")
	if got := a.thread(t, bob, acme, team.Id, root.Id); !got.Following {
		t.Fatalf("bob does not follow the thread he wrote in: %+v", got)
	}
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, team.Id, "/members/", bobMember.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove bob: status %d, body %q", got.status, got.body)
	}

	l := a.startRealtime(t)
	adaTab, bobTab := l.open(t, ada), l.open(t, bob)
	a.reply(t, ada, acme, team.Id, root.Id, "then let us make some")
	adaTab.hears(t, "message.created", "message.updated", "threads.changed")
	l.quiet(t, adaTab, bobTab)

	// Back in the channel he follows nothing there: an answer reaches him as it reaches the channel, and
	// no thread of his has moved.
	a.joinChannel(t, ada, acme, team.Id, bobMember.Id)
	bobTab.hears(t, "conversations.changed")
	a.reply(t, ada, acme, team.Id, root.Id, "welcome back")
	bobTab.hears(t, "message.created", "message.updated")
	l.quiet(t, bobTab)
	if got := a.thread(t, bob, acme, team.Id, root.Id); got.Following || got.UnreadCount != 0 {
		t.Errorf("back in the channel bob follows the thread again: %+v", got)
	}
}

// Leaving a channel, or being removed from it, takes along what only the member saw of it: the threads
// they followed there and their notifications from it. What they have in other conversations stays.
func TestWhoLeavesAChannelFollowsNothingThereAndIsToldNothingOfIt(t *testing.T) {
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember, cyMember := a.join(t, ada, acme, bob, "member"), a.join(t, ada, acme, cy, "member")
	general := a.mainChannel(t, ada, acme)
	side := a.channel(t, ada, acme, "side", nil)
	a.joinChannel(t, bob, acme, side.Id, bobMember.Id)
	a.joinChannel(t, cy, acme, side.Id, cyMember.Id)

	// Both follow a thread in each channel, and each was told of a message and of an answer there.
	kept := map[uuid.UUID]openapi.NotificationKind{}
	var sideRoot openapi.Message
	for _, channel := range []uuid.UUID{general.Id, side.Id} {
		root := a.say(t, ada, acme, channel, mention(bobMember.Id)+" and "+mention(cyMember.Id)+", a word")
		a.reply(t, bob, acme, channel, root.Id, "yes?")
		a.reply(t, cy, acme, channel, root.Id, "here")
		answer := a.reply(t, ada, acme, channel, root.Id, "thanks, both")
		a.notify(t, acme, root.Id, 500)
		a.notify(t, acme, answer.Id, 500)
		if channel == general.Id {
			kept[root.Id], kept[answer.Id] = openapi.NotificationKindMention, openapi.NotificationKindThread
		} else {
			sideRoot = root
		}
	}
	rows := func(table string, member uuid.UUID, conversation uuid.UUID) int {
		t.Helper()
		return a.count(t, "select count(*) from "+table+" where space_id = $1 and member_id = $2 and conversation_id = $3", acme.Id, member, conversation)
	}
	for _, member := range []uuid.UUID{bobMember.Id, cyMember.Id} {
		for _, channel := range []uuid.UUID{general.Id, side.Id} {
			if threads, told := rows("thread_subscriptions", member, channel), rows("notifications", member, channel); threads != 1 || told != 2 {
				t.Fatalf("before anybody leaves, a member follows %d threads of a channel and has %d notifications from it, want 1 and 2", threads, told)
			}
		}
	}

	// Bob leaves, cy is removed.
	if got := a.call(t, bob, http.MethodDelete, conversationPath(acme, side.Id, "/members/", bobMember.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, side.Id, "/members/", cyMember.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	for name, member := range map[string]uuid.UUID{"who left": bobMember.Id, "who was removed": cyMember.Id} {
		if threads, told := rows("thread_subscriptions", member, side.Id), rows("notifications", member, side.Id); threads != 0 || told != 0 {
			t.Errorf("%s keeps %d threads of the channel and %d notifications from it", name, threads, told)
		}
		if threads, told := rows("thread_subscriptions", member, general.Id), rows("notifications", member, general.Id); threads != 1 || told != 2 {
			t.Errorf("%s has %d threads and %d notifications left in the channel they stayed in, want 1 and 2", name, threads, told)
		}
	}
	a.hears(t, bob, kept)
	a.hears(t, cy, kept)
	// Ada stays, and with her what is hers.
	if got := rows("thread_subscriptions", acme.Membership.MemberId, side.Id); got != 1 {
		t.Errorf("ada, who stays, follows %d threads of the channel, want 1", got)
	}

	// Back in the channel bob follows nothing: the thread is not listed, counts nothing and tells him
	// nothing, until he writes in it again.
	a.joinChannel(t, bob, acme, side.Id, bobMember.Id)
	if got := a.thread(t, bob, acme, side.Id, sideRoot.Id); got.Following || got.UnreadCount != 0 || got.LastReadSeq != 0 {
		t.Errorf("back in the channel bob sees the thread as %+v", got)
	}
	later := a.reply(t, ada, acme, side.Id, sideRoot.Id, "anybody still here?")
	a.notify(t, acme, later.Id, 500)
	a.hears(t, bob, kept)
	if got := a.unread(t, bob, acme).ThreadCount; got != 1 {
		t.Errorf("bob has %d threads with something new, want the one of the channel he stayed in", got)
	}
	a.reply(t, bob, acme, side.Id, sideRoot.Id, "me")
	if got := a.thread(t, bob, acme, side.Id, sideRoot.Id); !got.Following || got.LastReadSeq != 5 {
		t.Errorf("after answering again bob sees the thread as %+v", got)
	}
}

// What members left behind in channels before leaving removed it is removed by a job, once: rows of who
// is not in the conversation any more, and nothing of anybody who is.
func TestWhatMembersLeftBehindInChannelsIsRemoved(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	eve := a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	bobMember := a.join(t, ada, acme, bob, "member")
	bobInGlobex := a.join(t, eve, globex, bob, "member")
	general := a.mainChannel(t, ada, acme)
	side := a.channel(t, ada, acme, "side", nil)
	a.joinChannel(t, bob, acme, side.Id, bobMember.Id)
	lobby := a.channel(t, eve, globex, "lobby", nil)
	a.joinChannel(t, bob, globex, lobby.Id, bobInGlobex.Id)
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{bobMember.Id}}), http.StatusCreated)

	type place struct {
		space        openapi.Space
		owner        *person
		conversation uuid.UUID
		member       uuid.UUID
	}
	places := map[string]place{
		"the channel he left":                   {acme, ada, side.Id, bobMember.Id},
		"the channel he left in another space":  {globex, eve, lobby.Id, bobInGlobex.Id},
		"the channel he is in":                  {acme, ada, general.Id, bobMember.Id},
		"the direct conversation he is part of": {acme, ada, direct.Id, bobMember.Id},
	}
	for _, at := range places {
		root := a.say(t, at.owner, at.space, at.conversation, mention(at.member)+" a word")
		a.reply(t, bob, at.space, at.conversation, root.Id, "yes?")
		answer := a.reply(t, at.owner, at.space, at.conversation, root.Id, "thanks")
		a.notify(t, at.space, root.Id, 500)
		a.notify(t, at.space, answer.Id, 500)
	}
	// A pod of the release before took a member out of a channel like this: the membership alone.
	for _, name := range []string{"the channel he left", "the channel he left in another space"} {
		at := places[name]
		a.sql(t, "delete from conversation_members where space_id = $1 and conversation_id = $2 and member_id = $3", at.space.Id, at.conversation, at.member)
		a.sql(t, "update conversations set member_count = member_count - 1 where space_id = $1 and id = $2", at.space.Id, at.conversation)
	}
	rows := func(table string, at place, member uuid.UUID) int {
		t.Helper()
		return a.count(t, "select count(*) from "+table+" where space_id = $1 and member_id = $2 and conversation_id = $3", at.space.Id, member, at.conversation)
	}
	for name, at := range places {
		if threads, told := rows("thread_subscriptions", at, at.member), rows("notifications", at, at.member); threads != 1 || told != 2 {
			t.Fatalf("before the job, bob has %d threads and %d notifications in %s, want 1 and 2", threads, told, name)
		}
	}

	left := func(table string) int {
		t.Helper()
		return rows(table, places["the channel he left"], bobMember.Id) + rows(table, places["the channel he left in another space"], bobInGlobex.Id)
	}
	// The function of the schema removes at most as many rows of each table as it is told, and says how
	// many there were.
	var removed int
	if err := a.database.Pool.QueryRow(context.Background(), "select nacho_forget_left_channels(1)").Scan(&removed); err != nil {
		t.Fatal(err)
	}
	if threads, told := left("thread_subscriptions"), left("notifications"); removed != 2 || threads != 1 || told != 3 {
		t.Fatalf("one call for one row of each table removed %d and left %d threads and %d notifications, want 2, 1 and 3", removed, threads, told)
	}
	// A run that does not get through goes on shortly instead of giving up, and the next one ends when a
	// call finds nothing more.
	var snooze *river.JobSnoozeError
	short := chat.NewLeftChannelCleanupWorker(a.chat(t)).WithLimits(1, 1)
	if err := short.Work(context.Background(), &river.Job[chat.LeftChannelCleanupArgs]{}); !errors.As(err, &snooze) {
		t.Fatalf("a run that leaves rows behind ends with %v, want it to go on later", err)
	}
	if threads, told := left("thread_subscriptions"), left("notifications"); threads != 0 || told != 2 {
		t.Fatalf("after a run of one call, %d threads and %d notifications are left, want 0 and 2", threads, told)
	}
	rounds := chat.NewLeftChannelCleanupWorker(a.chat(t)).WithLimits(1, 10)
	if err := rounds.Work(context.Background(), &river.Job[chat.LeftChannelCleanupArgs]{}); err != nil {
		t.Fatalf("a run with calls to spare: %v", err)
	}
	if threads, told := left("thread_subscriptions"), left("notifications"); threads != 0 || told != 0 {
		t.Fatalf("a run that ended left %d threads and %d notifications behind, want none", threads, told)
	}

	job := chat.NewLeftChannelCleanupWorker(a.chat(t))
	// A further run finds nothing and changes nothing.
	for range 2 {
		if err := job.Work(context.Background(), &river.Job[chat.LeftChannelCleanupArgs]{}); err != nil {
			t.Fatal(err)
		}
		for name, at := range places {
			want := [2]int{1, 2}
			if strings.HasPrefix(name, "the channel he left") {
				want = [2]int{0, 0}
			}
			if got := [2]int{rows("thread_subscriptions", at, at.member), rows("notifications", at, at.member)}; got != want {
				t.Errorf("after the job, bob has %d threads and %d notifications in %s, want %d and %d", got[0], got[1], name, want[0], want[1])
			}
			// Whoever stayed keeps what is theirs, also where bob left.
			if got := rows("thread_subscriptions", at, at.space.Membership.MemberId); got != 1 {
				t.Errorf("after the job, the owner follows %d threads in %s, want 1", got, name)
			}
		}
	}
}

// Back in a channel a member follows nothing there, whatever they left behind: also rows from before
// leaving removed them, which the job has not reached yet.
func TestWhoComesBackToAChannelFollowsNothingLeftBehindThere(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	side := a.channel(t, ada, acme, "side", nil)
	a.joinChannel(t, bob, acme, side.Id, bobMember.Id)
	root := a.say(t, ada, acme, side.Id, mention(bobMember.Id)+" a word")
	a.reply(t, bob, acme, side.Id, root.Id, "yes?")
	answer := a.reply(t, ada, acme, side.Id, root.Id, "thanks")
	a.notify(t, acme, root.Id, 500)
	a.notify(t, acme, answer.Id, 500)
	// A pod of the release before took him out of the channel: the membership alone.
	a.sql(t, "delete from conversation_members where space_id = $1 and conversation_id = $2 and member_id = $3", acme.Id, side.Id, bobMember.Id)
	a.sql(t, "update conversations set member_count = member_count - 1 where space_id = $1 and id = $2", acme.Id, side.Id)
	rows := func(table string) int {
		t.Helper()
		return a.count(t, "select count(*) from "+table+" where space_id = $1 and member_id = $2 and conversation_id = $3", acme.Id, bobMember.Id, side.Id)
	}
	if threads, told := rows("thread_subscriptions"), rows("notifications"); threads != 1 || told != 2 {
		t.Fatalf("out of the channel bob left %d threads and %d notifications behind, want 1 and 2", threads, told)
	}

	a.joinChannel(t, bob, acme, side.Id, bobMember.Id)
	if threads, told := rows("thread_subscriptions"), rows("notifications"); threads != 0 || told != 0 {
		t.Errorf("back in the channel bob has %d threads and %d notifications from before, want none", threads, told)
	}
	if got := a.thread(t, bob, acme, side.Id, root.Id); got.Following || got.UnreadCount != 0 {
		t.Errorf("back in the channel bob sees the thread as %+v", got)
	}
	a.hears(t, bob, nil)
	if got := a.unread(t, bob, acme).ThreadCount; got != 0 {
		t.Errorf("back in the channel bob has %d threads with something new", got)
	}
	// Joining again changes nothing for who is in the channel already.
	a.reply(t, bob, acme, side.Id, root.Id, "back")
	if got := a.call(t, bob, http.MethodPut, conversationPath(acme, side.Id, "/members/", bobMember.Id.String()), nil); got.status != http.StatusOK {
		t.Fatalf("joining a channel one is in: status %d, body %q", got.status, got.body)
	}
	if got := a.thread(t, bob, acme, side.Id, root.Id); !got.Following {
		t.Errorf("joining a channel he is in made bob stop following: %+v", got)
	}

	// The other way back: a channel that becomes a default one takes everybody in at once. Whoever was out
	// of it follows nothing there afterwards and has no notification from before; whoever was in it keeps
	// what is theirs.
	again := a.say(t, ada, acme, side.Id, mention(bobMember.Id)+" one more word")
	a.notify(t, acme, again.Id, 500)
	toAda := a.say(t, bob, acme, side.Id, mention(acme.Membership.MemberId)+" and one for you")
	a.notify(t, acme, toAda.Id, 500)
	a.sql(t, "delete from conversation_members where space_id = $1 and conversation_id = $2 and member_id = $3", acme.Id, side.Id, bobMember.Id)
	a.sql(t, "update conversations set member_count = member_count - 1 where space_id = $1 and id = $2", acme.Id, side.Id)
	if threads, told := rows("thread_subscriptions"), rows("notifications"); threads != 1 || told != 1 {
		t.Fatalf("out of the channel again bob left %d threads and %d notifications behind, want 1 and 1", threads, told)
	}
	adas := func(table string) int {
		t.Helper()
		return a.count(t, "select count(*) from "+table+" where space_id = $1 and member_id = $2 and conversation_id = $3", acme.Id, acme.Membership.MemberId, side.Id)
	}
	if threads, told := adas("thread_subscriptions"), adas("notifications"); threads != 1 || told != 1 {
		t.Fatalf("ada follows %d threads of the channel and has %d notifications from it, want 1 and 1", threads, told)
	}
	current := a.conversation(t, ada, acme, side.Id)
	if got := a.patchChannel(t, ada, acme, current, object{"default": true, "addExistingMembers": true}); got.status != http.StatusOK {
		t.Fatalf("make the channel a default one for everybody: status %d, body %q", got.status, got.body)
	}
	if got := a.conversation(t, bob, acme, side.Id); got.Membership == nil {
		t.Fatal("bob is not in the channel everybody was put into")
	}
	if threads, told := rows("thread_subscriptions"), rows("notifications"); threads != 0 || told != 0 {
		t.Errorf("put back into the channel bob has %d threads and %d notifications from before, want none", threads, told)
	}
	if threads, told := adas("thread_subscriptions"), adas("notifications"); threads != 1 || told != 1 {
		t.Errorf("ada, who was in the channel all along, has %d threads and %d notifications there, want 1 and 1", threads, told)
	}
}

// A member leaves a channel while the job tells of a message there. The leaving is the API's own, held up
// inside its transaction where it clears what was the member's. The job holds the conversation against the
// lock the leaving takes: it waits and then tells nobody who is gone, so the leaving does not leave a
// notification behind that came in after it cleared them.
func TestLeavingAChannelUnderWayKeepsTheJobFromTellingWhoIsGone(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	side := a.channel(t, ada, acme, "side", nil)
	a.joinChannel(t, bob, acme, side.Id, bobMember.Id)
	root := a.say(t, ada, acme, side.Id, "who is in?")
	a.reply(t, bob, acme, side.Id, root.Id, "me")
	said := a.say(t, ada, acme, side.Id, mention(bobMember.Id)+" a last word")

	// The barrier: whoever deletes a thread subscription waits for a lock that the test holds. Bob follows
	// the thread he replied in, so his leaving stops there, with the conversation locked and him taken out.
	const barrier = 2100015
	owner := a.database.Owner(t)
	for _, statement := range []string{
		fmt.Sprintf("create function hold_leaving() returns trigger language plpgsql as $$ begin perform pg_advisory_xact_lock(%d); return old; end $$", barrier),
		"create trigger hold_leaving before delete on thread_subscriptions for each row execute function hold_leaving()",
	} {
		if _, err := owner.Exec(t.Context(), statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	holder := a.database.Owner(t)
	var holding int32
	if err := holder.QueryRow(t.Context(), "select pg_backend_pid() from pg_advisory_lock($1)", barrier).Scan(&holding); err != nil {
		t.Fatal(err)
	}
	blockedBy := func(pid int32) int32 {
		return int32(a.count(t, "select coalesce(min(pid), 0) from pg_locks where not granted and $1 = any (pg_blocking_pids(pid))", pid))
	}

	left := make(chan answer, 1)
	go func() {
		left <- a.call(t, bob, http.MethodDelete, conversationMemberPath(acme, side.Id, bobMember.Id), nil)
	}()
	var leaving int32
	eventually(t, "the leaving held up where it clears what was bob's", func() bool {
		leaving = blockedBy(holding)
		return leaving != 0
	})

	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	notify := chat.NewNotifyWorker(a.chat(t), a.presence, true)
	done := make(chan error, 1)
	go func() {
		done <- notify.Work(ctx, &river.Job[chat.NotifyArgs]{Args: chat.NotifyArgs{SpaceID: acme.Id, MessageID: said.Id}})
	}()
	eventually(t, "the job waiting for the leaving", func() bool { return blockedBy(leaving) != 0 })
	select {
	case err := <-done:
		t.Fatalf("the job did not wait for the leaving: %v", err)
	case got := <-left:
		t.Fatalf("the leaving did not wait at its barrier: status %d, body %q", got.status, got.body)
	default:
	}
	if _, err := holder.Exec(t.Context(), "select pg_advisory_unlock($1)", barrier); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-left:
		if got.status != http.StatusNoContent {
			t.Fatalf("leave: status %d, body %q", got.status, got.body)
		}
	case <-ctx.Done():
		t.Fatal("the leaving did not end after its barrier went")
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("notify: %v", err)
		}
	case <-ctx.Done():
		t.Fatal("the job did not end after the leaving")
	}
	if n := a.count(t, "select count(*) from notifications where space_id = $1 and member_id = $2", acme.Id, bobMember.Id); n != 0 {
		t.Errorf("%d notifications of somebody who left the channel while the job ran", n)
	}
	if n := a.count(t, "select count(*) from thread_subscriptions where space_id = $1 and member_id = $2", acme.Id, bobMember.Id); n != 0 {
		t.Errorf("%d threads followed by somebody who left the channel", n)
	}
}

// Leaving a channel and clearing what was the member's there are one transaction: if the clearing fails,
// the member is still in the channel and follows what they followed.
func TestLeavingAChannelIsUndoneIfClearingWhatWasTheirsFails(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	side := a.channel(t, ada, acme, "side", nil)
	a.joinChannel(t, bob, acme, side.Id, bobMember.Id)
	root := a.say(t, ada, acme, side.Id, "who is in?")
	a.reply(t, bob, acme, side.Id, root.Id, "me")
	follows := func() int {
		return a.count(t, "select count(*) from thread_subscriptions where space_id = $1 and conversation_id = $2 and member_id = $3", acme.Id, side.Id, bobMember.Id)
	}

	owner := a.database.Owner(t)
	for _, statement := range []string{
		"create function refuse_clearing() returns trigger language plpgsql as $$ begin raise exception 'refused for the test'; end $$",
		"create trigger refuse_clearing before delete on thread_subscriptions for each row execute function refuse_clearing()",
	} {
		if _, err := owner.Exec(t.Context(), statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	if got := a.call(t, bob, http.MethodDelete, conversationMemberPath(acme, side.Id, bobMember.Id), nil); got.status != http.StatusInternalServerError {
		t.Fatalf("leave while the clearing fails: status %d, body %q, want %d", got.status, got.body, http.StatusInternalServerError)
	}
	if a.conversation(t, bob, acme, side.Id).Membership == nil {
		t.Error("bob is out of the channel although clearing what was his failed")
	}
	if n := follows(); n != 1 {
		t.Errorf("bob follows %d threads of the channel he could not leave, want 1", n)
	}

	if _, err := owner.Exec(t.Context(), "drop trigger refuse_clearing on thread_subscriptions"); err != nil {
		t.Fatal(err)
	}
	if got := a.call(t, bob, http.MethodDelete, conversationMemberPath(acme, side.Id, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	if n := follows(); n != 0 {
		t.Errorf("bob follows %d threads of the channel he left, want none", n)
	}
}

// The migration that brings the function of the job also inserts the job, once and an hour ahead, and
// worker works what it inserted.
func TestTheMigrationQueuesTheCleanupOfLeftChannelsOnce(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	side := a.channel(t, ada, acme, "side", nil)
	a.joinChannel(t, bob, acme, side.Id, bobMember.Id)
	root := a.say(t, ada, acme, side.Id, "plans?")
	a.reply(t, bob, acme, side.Id, root.Id, "none")
	a.sql(t, "delete from conversation_members where space_id = $1 and conversation_id = $2 and member_id = $3", acme.Id, side.Id, bobMember.Id)
	const kind = "left_channel_cleanup"
	if got := (chat.LeftChannelCleanupArgs{}).Kind(); got != kind {
		t.Fatalf("the job is of kind %q, the migration inserts %q", got, kind)
	}
	// A database that is set up has no job queue when the migration runs, and nothing to remove.
	if n := a.count(t, "select count(*) from river.river_job where kind = $1", kind); n != 0 {
		t.Fatalf("a fresh database has %d jobs of the kind, want none", n)
	}

	// The step from the release before: the queue is there, and so may be rows of who left.
	conn, err := sql.Open("pgx", db.DSN(a.database.Migrate, "nacho-test-migrate"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	provider, err := goose.NewProvider(goose.DialectPostgres, conn, migrations.Files)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if _, err := provider.DownTo(ctx, 14); err != nil {
		t.Fatalf("down to 14: %v", err)
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("up: %v", err)
	}
	if n := a.count(t, "select count(*) from river.river_job where kind = $1", kind); n != 1 {
		t.Fatalf("after the migration there are %d jobs of the kind, want 1", n)
	}
	if n := a.count(t, "select count(*) from river.river_job where kind = $1 and state = 'scheduled' and queue = 'default'"+
		" and scheduled_at between now() + interval '55 minutes' and now() + interval '65 minutes'", kind); n != 1 {
		t.Fatalf("after the migration %d jobs of the kind wait an hour ahead, want 1", n)
	}
	// Going back takes the job along that has not run.
	if _, err := provider.DownTo(ctx, 14); err != nil {
		t.Fatalf("down to 14 again: %v", err)
	}
	if n := a.count(t, "select count(*) from river.river_job where kind = $1", kind); n != 0 {
		t.Fatalf("after going back %d jobs of the kind are left", n)
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("up again: %v", err)
	}
	// The application role lost its right on the function with it; migrate.Run grants nothing of the kind,
	// the migration does.
	if err := migrate.Run(ctx, a.database.Migrate); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	// The hour is over.
	a.sql(t, "update river.river_job set scheduled_at = now() where kind = $1", kind)
	a.startWorker(t)
	eventually(t, "the job the migration inserted", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = $1 and state = 'completed'", kind) == 1
	})
	if n := a.count(t, "select count(*) from thread_subscriptions where space_id = $1 and member_id = $2", acme.Id, bobMember.Id); n != 0 {
		t.Errorf("after the job bob follows %d threads of the channel he is not in", n)
	}
	if n := a.count(t, "select count(*) from thread_subscriptions where space_id = $1 and member_id = $2", acme.Id, acme.Membership.MemberId); n != 1 {
		t.Errorf("after the job ada follows %d threads, want 1", n)
	}
}

func TestTheThreadsSomebodyFollowsAreListedByTheirLatestAnswer(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	side := a.channel(t, ada, acme, "side", nil)
	a.joinChannel(t, bob, acme, side.Id, bobMember.Id)

	list := func(who *person, query string) openapi.ThreadList {
		t.Helper()
		return into[openapi.ThreadList](t, a.call(t, who, http.MethodGet, spacePath(acme, "/threads")+query, nil), http.StatusOK)
	}
	if got := list(bob, ""); len(got.Items) != 0 || got.NextCursor != nil {
		t.Fatalf("somebody who follows nothing lists %+v", got)
	}
	var roots []openapi.Message
	for i, channel := range []uuid.UUID{general.Id, side.Id, general.Id} {
		root := a.say(t, ada, acme, channel, fmt.Sprintf("topic %d", i+1))
		a.reply(t, bob, acme, channel, root.Id, "noted")
		roots = append(roots, root)
	}
	// An answer moves its thread to the top.
	a.reply(t, ada, acme, general.Id, roots[0].Id, "thanks")
	topics := func(threads []openapi.Thread) []string {
		found := []string{}
		for _, thread := range threads {
			found = append(found, thread.Root.Body)
		}
		return found
	}
	all := list(bob, "")
	if got := topics(all.Items); !slices.Equal(got, []string{"topic 1", "topic 3", "topic 2"}) || all.NextCursor != nil {
		t.Fatalf("bob's threads = %v, cursor %v", got, all.NextCursor)
	}
	if first := all.Items[0]; !first.Following || first.LastReadSeq != 1 || first.UnreadCount != 1 || first.Root.Thread == nil || first.Root.Thread.ReplyCount != 2 {
		t.Errorf("the thread with a new answer is listed as %+v", first)
	}
	if got := a.unread(t, bob, acme).ThreadCount; got != 1 {
		t.Errorf("bob has %d threads with something new, want 1", got)
	}
	// In pages, without a thread twice or missing.
	var paged []string
	query := "?limit=2"
	for pages := 0; ; pages++ {
		got := list(bob, query)
		paged = append(paged, topics(got.Items)...)
		if got.NextCursor == nil {
			break
		}
		if pages > 3 {
			t.Fatal("the list of threads does not end")
		}
		query = "?limit=2&cursor=" + url.QueryEscape(*got.NextCursor)
	}
	if !slices.Equal(paged, []string{"topic 1", "topic 3", "topic 2"}) {
		t.Errorf("read in pages, bob's threads = %v", paged)
	}
	for _, query := range []string{"?cursor=nonsense", "?limit=0", "?cursor=" + strings.Repeat("a", 1001)} {
		if got := a.call(t, bob, http.MethodGet, spacePath(acme, "/threads")+query, nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("threads %s: status %d, body %q", query, got.status, got.body)
		}
	}

	// Of one conversation alone, in the same order and in pages.
	inGeneral := "?conversationId=" + general.Id.String()
	if got := list(bob, inGeneral); !slices.Equal(topics(got.Items), []string{"topic 1", "topic 3"}) || got.NextCursor != nil {
		t.Errorf("bob's threads in the main channel = %v, cursor %v", topics(got.Items), got.NextCursor)
	}
	if got := topics(list(bob, "?conversationId="+side.Id.String()).Items); !slices.Equal(got, []string{"topic 2"}) {
		t.Errorf("bob's threads in the other channel = %v", got)
	}
	first := list(bob, inGeneral+"&limit=1")
	if !slices.Equal(topics(first.Items), []string{"topic 1"}) || first.NextCursor == nil {
		t.Fatalf("the first page of bob's threads in the main channel = %v, cursor %v", topics(first.Items), first.NextCursor)
	}
	if got := list(bob, inGeneral+"&limit=1&cursor="+url.QueryEscape(*first.NextCursor)); !slices.Equal(topics(got.Items), []string{"topic 3"}) || got.NextCursor != nil {
		t.Errorf("the second page of bob's threads in the main channel = %v, cursor %v", topics(got.Items), got.NextCursor)
	}
	// Ada follows the threads she started, and in a conversation without one nobody follows anything.
	if got := topics(list(ada, "?conversationId="+side.Id.String()).Items); !slices.Equal(got, []string{"topic 2"}) {
		t.Errorf("ada's threads in the other channel = %v", got)
	}
	empty := a.channel(t, ada, acme, "empty", nil)
	if got := list(ada, "?conversationId="+empty.Id.String()); len(got.Items) != 0 || got.NextCursor != nil {
		t.Errorf("the threads of a channel without one = %+v", got)
	}
	if got := a.call(t, bob, http.MethodGet, spacePath(acme, "/threads")+"?conversationId=nonsense", nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("threads of a conversation that is no id: status %d, body %q", got.status, got.body)
	}

	// A thread of a channel one has left is neither listed nor counted, and back in the channel one follows
	// nothing there.
	a.reply(t, ada, acme, side.Id, roots[1].Id, "one more")
	if got := a.unread(t, bob, acme).ThreadCount; got != 2 {
		t.Fatalf("bob has %d threads with something new, want 2", got)
	}
	if got := a.call(t, bob, http.MethodDelete, conversationPath(acme, side.Id, "/members/", bobMember.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d", got.status)
	}
	if got := topics(list(bob, "").Items); !slices.Equal(got, []string{"topic 1", "topic 3"}) {
		t.Errorf("after leaving the channel bob lists %v", got)
	}
	if got := a.unread(t, bob, acme).ThreadCount; got != 1 {
		t.Errorf("after leaving the channel bob has %d threads with something new, want 1", got)
	}
	// Its threads are not his to ask for either, as its messages are not.
	if got := a.call(t, bob, http.MethodGet, spacePath(acme, "/threads")+"?conversationId="+side.Id.String(), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("threads of a public channel bob left: status %d, body %q", got.status, got.body)
	}
	a.joinChannel(t, bob, acme, side.Id, bobMember.Id)
	if got := topics(list(bob, "").Items); !slices.Equal(got, []string{"topic 1", "topic 3"}) {
		t.Errorf("back in the channel bob lists %v", got)
	}
	if got := list(bob, "?conversationId="+side.Id.String()); len(got.Items) != 0 {
		t.Errorf("back in the channel bob follows %v there", topics(got.Items))
	}
	if got := a.unread(t, bob, acme).ThreadCount; got != 1 {
		t.Errorf("back in the channel bob has %d threads with something new, want 1", got)
	}
}

// The threads of a conversation are told to who reads it: of a private channel or a direct conversation
// one is not in, and of a conversation of another space, there is as little to learn as of one that does
// not exist.
func TestTheThreadsOfAConversationAreOnlyForWhoIsInIt(t *testing.T) {
	a := newApp(t)
	ada, bob, sam, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "sam"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	bobMember := a.join(t, ada, acme, bob, "member")
	// An admin is the member of the space who may do the most without being in the conversation.
	a.join(t, ada, acme, sam, "admin")
	general := a.mainChannel(t, ada, acme)
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{bobMember.Id}}), http.StatusCreated)
	for _, conversation := range []uuid.UUID{general.Id, secret.Id, direct.Id} {
		root := a.say(t, ada, acme, conversation, "between us")
		a.reply(t, ada, acme, conversation, root.Id, "still between us")
	}
	threads := func(who *person, space openapi.Space, conversation uuid.UUID) answer {
		t.Helper()
		return a.call(t, who, http.MethodGet, spacePath(space, "/threads")+"?conversationId="+conversation.String(), nil)
	}
	if got := into[openapi.ThreadList](t, threads(ada, acme, secret.Id), http.StatusOK); len(got.Items) != 1 {
		t.Fatalf("ada follows %d threads in her private channel, want 1", len(got.Items))
	}

	nowhere := threads(sam, acme, uuid.New())
	if !nowhere.failed(t, http.StatusNotFound, "not_found") {
		t.Fatalf("threads of a conversation that does not exist: status %d, body %q", nowhere.status, nowhere.body)
	}
	for name, got := range map[string]answer{
		"a private channel by an admin who is not in it":           threads(sam, acme, secret.Id),
		"a direct conversation by an admin who is not in it":       threads(sam, acme, direct.Id),
		"a channel of another space, asked for in one's own space": threads(eve, globex, general.Id),
		"a private channel of another space, in one's own space":   threads(eve, globex, secret.Id),
	} {
		if !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("threads of %s: status %d, body %q, want 404 not_found", name, got.status, got.body)
			continue
		}
		if withoutRequestID(t, got.body) != withoutRequestID(t, nowhere.body) {
			t.Errorf("threads of %s answer %q, a conversation that does not exist answers %q", name, got.body, nowhere.body)
		}
	}
	// In the space of the conversation an outsider gets the answer of a space that does not exist.
	outside := threads(eve, acme, general.Id)
	gone := a.call(t, eve, http.MethodGet, "/api/v1/spaces/"+uuid.NewString()+"/threads?conversationId="+general.Id.String(), nil)
	if !outside.failed(t, http.StatusNotFound, "not_found") || withoutRequestID(t, outside.body) != withoutRequestID(t, gone.body) {
		t.Errorf("threads of a channel by an outsider of its space: status %d, body %q; a space that does not exist answers %q", outside.status, outside.body, gone.body)
	}
	// A public channel shows itself to everybody in the space, what is said in it after joining.
	if got := threads(sam, acme, general.Id); got.status != http.StatusOK {
		t.Errorf("threads of the main channel by a member of it: status %d, body %q", got.status, got.body)
	}
	open := a.channel(t, ada, acme, "open", nil)
	if got := threads(sam, acme, open.Id); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("threads of a public channel by somebody who has not joined: status %d, body %q", got.status, got.body)
	}
}

// The permalink of an answer opens a long thread at that answer: the client asks for the page that holds it
// in its middle, by the sequence number behind it, and from there for more in both directions.
func TestAThreadIsReadInPagesAroundAnAnswer(t *testing.T) {
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	root := a.say(t, ada, acme, general.Id, "count with me")
	const total = 500
	for i := 1; i <= total; i++ {
		if sent := a.reply(t, ada, acme, general.Id, root.Id, fmt.Sprintf("%d", i)); sent.Seq != int64(i) {
			t.Fatalf("answer %d has the sequence number %d", i, sent.Seq)
		}
	}
	span := func(from, to int64) []int64 {
		var want []int64
		for seq := from; seq <= to; seq++ {
			want = append(want, seq)
		}
		return want
	}
	read := func(query string) []int64 {
		t.Helper()
		return seqs(a.replies(t, ada, acme, general.Id, root.Id, query))
	}

	// Around answer 250: the page that ends half a page behind it.
	middle := a.replies(t, ada, acme, general.Id, root.Id, "?before=276")
	if got := seqs(middle); !slices.Equal(got, span(226, 275)) {
		t.Fatalf("the page around answer 250 = %v, want 226 to 275", got)
	}
	if got := middle[24]; got.Seq != 250 || got.Body != "250" {
		t.Errorf("the answer in the middle of the page = %d %q, want 250", got.Seq, got.Body)
	}
	// From its edges the thread is read on in both directions, without an answer twice or missing, to
	// either end.
	var older, newer []int64
	for before := int64(226); before > 1; {
		page := read(fmt.Sprintf("?before=%d", before))
		if len(page) == 0 || page[len(page)-1] != before-1 {
			t.Fatalf("the page before answer %d = %v", before, page)
		}
		older = append(page, older...)
		before = page[0]
	}
	if !slices.Equal(older, span(1, 225)) {
		t.Errorf("read backwards from the page, the thread has %d answers from %v on, want 1 to 225", len(older), older[:min(len(older), 3)])
	}
	for after := int64(275); after < total; {
		page := read(fmt.Sprintf("?after=%d", after))
		if len(page) == 0 || page[0] != after+1 {
			t.Fatalf("the page after answer %d = %v", after, page)
		}
		newer = append(newer, page...)
		after = page[len(page)-1]
	}
	if !slices.Equal(newer, span(276, 500)) {
		t.Errorf("read forwards from the page, the thread has %d answers up to %v, want 276 to 500", len(newer), newer[max(len(newer)-3, 0):])
	}
	for query, want := range map[string][]int64{
		"?before=276&limit=10": span(266, 275),
		"?before=2":            span(1, 1),
		"?before=1":            nil,
		"?after=499":           span(500, 500),
		"?after=500":           nil,
		"":                     span(451, 500),
	} {
		if got := read(query); !slices.Equal(got, want) {
			t.Errorf("answers %s = %v, want %v", query, got, want)
		}
	}
}

func reactionPath(space openapi.Space, conversation, message uuid.UUID, emoji string) string {
	return messagePath(space, conversation, message) + "/reactions/" + url.PathEscape(emoji)
}

// shownAs returns a message of the history as who sees it.
func (a *app) shownAs(t *testing.T, who *person, space openapi.Space, conversation, message uuid.UUID) openapi.Message {
	t.Helper()
	for _, shown := range a.history(t, who, space, conversation, "") {
		if shown.Id == message {
			return shown
		}
	}
	t.Fatalf("message %s is not in the history", message)
	return openapi.Message{}
}

func summary(reactions []openapi.Reaction) []string {
	found := []string{}
	for _, reaction := range reactions {
		mine := ""
		if reaction.Reacted != nil && *reaction.Reacted {
			mine = " mine"
		}
		found = append(found, fmt.Sprintf("%s %d%s", reaction.Emoji, reaction.Count, mine))
	}
	return found
}

func TestMembersReactToAMessageOncePerEmoji(t *testing.T) {
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "member")
	general := a.mainChannel(t, ada, acme)
	message := a.say(t, ada, acme, general.Id, "shipped")

	react := func(who *person, target uuid.UUID, emoji string) answer {
		return a.call(t, who, http.MethodPut, reactionPath(acme, general.Id, target, emoji), nil)
	}
	first := into[openapi.Message](t, react(bob, message.Id, "🎉"), http.StatusOK)
	if got := summary(first.Reactions); !slices.Equal(got, []string{"🎉 1 mine"}) || first.Revision != 2 {
		t.Fatalf("after the first reaction: %v, revision %d", got, first.Revision)
	}
	// The same once more changes nothing, not even the revision.
	if got := into[openapi.Message](t, react(bob, message.Id, "🎉"), http.StatusOK); got.Revision != 2 || len(got.Reactions) != 1 || got.Reactions[0].Count != 1 {
		t.Errorf("reacting twice: %+v", got)
	}
	into[openapi.Message](t, react(ada, message.Id, "👍🏽"), http.StatusOK)
	into[openapi.Message](t, react(ada, message.Id, "🎉"), http.StatusOK)
	// Everybody sees the same counts and their own mark, in the order the emoji first appeared.
	for who, want := range map[*person][]string{
		ada: {"🎉 2 mine", "👍🏽 1 mine"},
		bob: {"🎉 2 mine", "👍🏽 1"},
		cy:  {"🎉 2", "👍🏽 1"},
	} {
		if got := summary(a.history(t, who, acme, general.Id, "")[0].Reactions); !slices.Equal(got, want) {
			t.Errorf("%s sees the reactions %v, want %v", who.name, got, want)
		}
	}

	// Who reacted, in the order they did.
	listed := into[openapi.ReactionList](t, a.call(t, cy, http.MethodGet, messagePath(acme, general.Id, message.Id)+"/reactions", nil), http.StatusOK)
	var who []string
	for _, entry := range listed.Items {
		who = append(who, entry.Member.Name+" "+entry.Emoji)
	}
	if !slices.Equal(who, []string{"Bob 🎉", "Ada 👍🏽", "Ada 🎉"}) || listed.NextCursor != nil {
		t.Errorf("who reacted = %v, cursor %v", who, listed.NextCursor)
	}
	page := into[openapi.ReactionList](t, a.call(t, cy, http.MethodGet, messagePath(acme, general.Id, message.Id)+"/reactions?limit=2", nil), http.StatusOK)
	if len(page.Items) != 2 || page.NextCursor == nil {
		t.Fatalf("first page of reactions = %+v", page)
	}
	rest := into[openapi.ReactionList](t, a.call(t, cy, http.MethodGet,
		messagePath(acme, general.Id, message.Id)+"/reactions?limit=2&cursor="+url.QueryEscape(*page.NextCursor), nil), http.StatusOK)
	if len(rest.Items) != 1 || rest.Items[0].Member.Id != acme.Membership.MemberId || rest.Items[0].Emoji != "🎉" || rest.NextCursor != nil {
		t.Errorf("second page of reactions = %+v", rest)
	}

	// Taking one's own back; somebody else's stays, and taking back what is not there is no error.
	if got := a.call(t, bob, http.MethodDelete, reactionPath(acme, general.Id, message.Id, "🎉"), nil); got.status != http.StatusNoContent {
		t.Fatalf("take back: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, bob, http.MethodDelete, reactionPath(acme, general.Id, message.Id, "👍🏽"), nil); got.status != http.StatusNoContent {
		t.Errorf("taking back what one did not give: status %d", got.status)
	}
	after := a.history(t, bob, acme, general.Id, "")[0]
	// The order goes by the oldest reaction that is left of each emoji.
	if got := summary(after.Reactions); !slices.Equal(got, []string{"👍🏽 1", "🎉 1"}) || after.Revision != 5 {
		t.Errorf("after taking one back: %v, revision %d", got, after.Revision)
	}

	// What is no single emoji is no reaction.
	for _, emoji := range []string{"ok", "🎉🎉", "1", " ", "<b>", "🎉 "} {
		if got := react(bob, message.Id, emoji); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("reacting with %q: status %d, body %q", emoji, got.status, got.body)
		}
	}
	// A message takes twenty different emoji; the ones it has can still be joined.
	crowded := a.say(t, ada, acme, general.Id, "vote")
	faces := []string{"😀", "😁", "😂", "😃", "😄", "😅", "😆", "😇", "😈", "😉", "😊", "😋", "😌", "😍", "😎", "😏", "😐", "😑", "😒", "😓"}
	for _, emoji := range faces {
		if got := react(ada, crowded.Id, emoji); got.status != http.StatusOK {
			t.Fatalf("react with %s: status %d, body %q", emoji, got.status, got.body)
		}
	}
	if got := react(bob, crowded.Id, "🎉"); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("the twenty-first emoji: status %d, body %q", got.status, got.body)
	}
	if got := into[openapi.Message](t, react(bob, crowded.Id, faces[3]), http.StatusOK); len(got.Reactions) != 20 || got.Reactions[3].Count != 2 {
		t.Errorf("joining an emoji of a full message: %v", summary(got.Reactions))
	}

	// Answers take reactions like any message.
	answer := a.reply(t, bob, acme, general.Id, message.Id, "congrats")
	if got := into[openapi.Message](t, react(ada, answer.Id, "❤️"), http.StatusOK); !slices.Equal(summary(got.Reactions), []string{"❤️ 1 mine"}) {
		t.Errorf("reaction on an answer: %v", summary(got.Reactions))
	}

	// Only who can read the conversation reacts there; a deleted message takes none and loses the ones it had.
	side := a.channel(t, ada, acme, "side", nil)
	aside := a.say(t, ada, acme, side.Id, "psst")
	if got := a.call(t, bob, http.MethodPut, reactionPath(acme, side.Id, aside.Id, "👀"), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("reacting in a channel one has not joined: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, bob, http.MethodGet, messagePath(acme, side.Id, aside.Id)+"/reactions", nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("listing reactions in a channel one has not joined: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, general.Id, message.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d", got.status)
	}
	if got := react(bob, message.Id, "🎉"); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("reacting to a deleted message: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, bob, http.MethodGet, messagePath(acme, general.Id, message.Id)+"/reactions", nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("reactions of a deleted message: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from reactions where message_id = $1", message.Id); n != 0 {
		t.Errorf("a deleted message keeps %d reactions", n)
	}
	// In an archived channel everything stays as it is.
	a.joinChannel(t, bob, acme, side.Id, bobMember.Id)
	into[openapi.Message](t, a.call(t, bob, http.MethodPut, reactionPath(acme, side.Id, aside.Id, "👀"), nil), http.StatusOK)
	current := a.conversation(t, ada, acme, side.Id)
	if got := a.call(t, ada, http.MethodPatch, conversationPath(acme, side.Id), object{"archived": true}, ifMatch(current.Etag)); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}
	for _, method := range []string{http.MethodPut, http.MethodDelete} {
		if got := a.call(t, bob, method, reactionPath(acme, side.Id, aside.Id, "👀"), nil); !got.failed(t, http.StatusConflict, "conversation_archived") {
			t.Errorf("%s of a reaction in an archived channel: status %d, body %q", method, got.status, got.body)
		}
	}
}

// "❤" and "❤️" differ only in a variation selector and are one reaction: one counter under the spelling
// that arrived first, whoever sends which (docs/specification.md 3.9).
func TestTwoSpellingsOfAnEmojiAreOneReaction(t *testing.T) {
	const plain, picture = "❤", "❤\ufe0f"
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "member")
	general := a.mainChannel(t, ada, acme)
	message := a.say(t, ada, acme, general.Id, "shipped")
	react := func(who *person, target uuid.UUID, emoji string) answer {
		return a.call(t, who, http.MethodPut, reactionPath(acme, general.Id, target, emoji), nil)
	}
	l := a.startRealtime(t)
	cyTab := l.open(t, cy)

	// Bob reacts with the picture, Ada with the plain heart: one counter of two, as Bob spelled it.
	first := into[openapi.Message](t, react(bob, message.Id, picture), http.StatusOK)
	if got := summary(first.Reactions); !slices.Equal(got, []string{picture + " 1 mine"}) || first.Revision != 2 {
		t.Fatalf("after the first reaction: %v, revision %d", got, first.Revision)
	}
	cyTab.hears(t, "message.updated")
	second := into[openapi.Message](t, react(ada, message.Id, plain), http.StatusOK)
	if got := summary(second.Reactions); !slices.Equal(got, []string{picture + " 2 mine"}) || second.Revision != 3 {
		t.Fatalf("after the other spelling: %v, revision %d", got, second.Revision)
	}
	// Whoever listens hears the emoji as the message carries it, not as Ada sent it.
	if heard := cyTab.hears(t, "message.updated")[0]; heard.Reaction == nil || heard.Reaction.Emoji != picture || !heard.Reaction.Added ||
		heard.Message == nil || !slices.Equal(summary(heard.Message.Reactions), []string{picture + " 2"}) {
		t.Errorf("heard of the other spelling as %+v with %+v", heard.Reaction, heard.Message)
	}
	// The other spelling of a reaction one already gave is no error and changes nothing.
	for _, emoji := range []string{plain, picture} {
		if got := into[openapi.Message](t, react(ada, message.Id, emoji), http.StatusOK); got.Revision != 3 || !slices.Equal(summary(got.Reactions), []string{picture + " 2 mine"}) {
			t.Errorf("Ada reacting again with %q: %v, revision %d", emoji, summary(got.Reactions), got.Revision)
		}
	}
	l.quiet(t, cyTab)
	if n := a.count(t, "select count(*) from reactions where message_id = $1 and emoji = $2 and emoji_key = $3", message.Id, picture, plain); n != 2 {
		t.Errorf("%d rows carry the first spelling and the key, want 2", n)
	}
	listed := into[openapi.ReactionList](t, a.call(t, cy, http.MethodGet, messagePath(acme, general.Id, message.Id)+"/reactions", nil), http.StatusOK)
	var who []string
	for _, entry := range listed.Items {
		who = append(who, entry.Member.Name+" "+entry.Emoji)
	}
	if !slices.Equal(who, []string{"Bob " + picture, "Ada " + picture}) {
		t.Errorf("who reacted = %v", who)
	}

	// Taking it back works under either spelling; the one who is left keeps the spelling.
	if got := a.call(t, bob, http.MethodDelete, reactionPath(acme, general.Id, message.Id, plain), nil); got.status != http.StatusNoContent {
		t.Fatalf("take back under the other spelling: status %d, body %q", got.status, got.body)
	}
	if heard := cyTab.hears(t, "message.updated")[0]; heard.Reaction == nil || heard.Reaction.Emoji != picture || heard.Reaction.Added || heard.Reaction.MemberId != bobMember.Id {
		t.Errorf("heard of the reaction taken back as %+v", heard.Reaction)
	}
	if got := summary(a.shownAs(t, ada, acme, general.Id, message.Id).Reactions); !slices.Equal(got, []string{picture + " 1 mine"}) {
		t.Errorf("after Bob took his back: %v", got)
	}
	if got := a.call(t, ada, http.MethodDelete, reactionPath(acme, general.Id, message.Id, plain), nil); got.status != http.StatusNoContent {
		t.Fatalf("take back the last one: status %d", got.status)
	}
	if heard := cyTab.hears(t, "message.updated")[0]; heard.Reaction == nil || heard.Reaction.Emoji != picture || heard.Reaction.Added || len(heard.Message.Reactions) != 0 {
		t.Errorf("heard of the last reaction taken back as %+v with %+v", heard.Reaction, heard.Message)
	}
	// With nobody left, whoever comes next sets the spelling.
	if got := into[openapi.Message](t, react(ada, message.Id, plain), http.StatusOK); !slices.Equal(summary(got.Reactions), []string{plain + " 1 mine"}) {
		t.Errorf("a new first reaction: %v", summary(got.Reactions))
	}

	// Keycaps and joined sequences likewise; another skin tone is another reaction.
	varied := a.say(t, ada, acme, general.Id, "more")
	for _, emoji := range []string{"1\ufe0f\u20e3", "🏳\ufe0f\u200d🌈", "👍", "👍🏽"} {
		into[openapi.Message](t, react(ada, varied.Id, emoji), http.StatusOK)
	}
	for _, emoji := range []string{"1\u20e3", "🏳\u200d🌈", "👍", "👍🏽", "👍🏿"} {
		into[openapi.Message](t, react(bob, varied.Id, emoji), http.StatusOK)
	}
	if got := summary(a.shownAs(t, cy, acme, general.Id, varied.Id).Reactions); !slices.Equal(got, []string{"1\ufe0f\u20e3 2", "🏳\ufe0f\u200d🌈 2", "👍 2", "👍🏽 2", "👍🏿 1"}) {
		t.Errorf("keycap, flag and skin tones: %v", got)
	}

	// The limit of twenty counts emoji, not spellings: the other spelling of one that is there still joins,
	// and a skin tone takes a place of its own.
	crowded := a.say(t, ada, acme, general.Id, "vote")
	faces := []string{picture, "👍", "👍🏽", "😃", "😄", "😅", "😆", "😇", "😈", "😉", "😊", "😋", "😌", "😍", "😎", "😏", "😐", "😑", "😒", "😓"}
	for _, emoji := range faces {
		if got := react(ada, crowded.Id, emoji); got.status != http.StatusOK {
			t.Fatalf("react with %s: status %d, body %q", emoji, got.status, got.body)
		}
	}
	for _, emoji := range []string{"🎉", "👍🏿"} {
		if got := react(bob, crowded.Id, emoji); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
			t.Errorf("%s as the twenty-first emoji: status %d, body %q", emoji, got.status, got.body)
		}
	}
	if got := into[openapi.Message](t, react(bob, crowded.Id, plain), http.StatusOK); len(got.Reactions) != 20 || got.Reactions[0].Count != 2 || got.Reactions[0].Emoji != picture {
		t.Errorf("the other spelling on a full message: %v", summary(got.Reactions))
	}
}

// Reactions from before the key existed, and those a pod of the release before stores during a rollout, carry
// no key and may hold an emoji twice per message. They read as one from the start, and the job reaction_keys
// makes the rows say so (docs/specification.md 3.9, 5.9).
func TestReactionsWithoutAKeyAreMerged(t *testing.T) {
	const plain, picture = "❤", "❤\ufe0f"
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	adaMember := acme.Membership.MemberId
	general := a.mainChannel(t, ada, acme)
	message := a.say(t, ada, acme, general.Id, "shipped")
	other := a.say(t, ada, acme, general.Id, "untouched")
	// Another space with the same kind of rows: the job reaches every space, each on its own.
	globex := a.space(t, bob, "globex")
	lobby := a.mainChannel(t, bob, globex)
	elsewhere := a.say(t, bob, globex, lobby.Id, "there")

	// The rows from before the key are placed relative to one moment, read from the database once: comparing their
	// age with now() later would depend on how long the test took.
	if a.owner == nil {
		a.owner = a.database.Owner(t)
	}
	var base time.Time
	if err := a.owner.QueryRow(t.Context(), "select date_trunc('second', clock_timestamp())").Scan(&base); err != nil {
		t.Fatal(err)
	}
	old := func(space openapi.Space, target, member uuid.UUID, emoji string, minutesAgo int) {
		t.Helper()
		a.sql(t, `insert into reactions (space_id, message_id, emoji, member_id, created_at)
			values ($1, $2, $3, $4, $6::timestamptz - make_interval(mins => $5))`, space.Id, target, emoji, member, minutesAgo, base)
	}
	// Bob gave the picture first, Ada the plain heart and later the picture too, Cy the plain one; a rocket
	// and a keycap in two spellings stand next to it.
	old(acme, message.Id, bobMember.Id, picture, 50)
	old(acme, message.Id, adaMember, plain, 40)
	old(acme, message.Id, adaMember, picture, 30)
	old(acme, message.Id, cyMember.Id, plain, 20)
	old(acme, message.Id, cyMember.Id, "🚀", 45)
	old(acme, message.Id, adaMember, "1\u20e3", 10)
	old(acme, message.Id, bobMember.Id, "1\ufe0f\u20e3", 5)
	old(globex, elsewhere.Id, globex.Membership.MemberId, plain, 10)
	old(globex, elsewhere.Id, globex.Membership.MemberId, picture, 5)
	// During a rollout a pod of the release before stores the other spelling next to one that has its key.
	for _, emoji := range []string{"👍", picture} {
		into[openapi.Message](t, a.call(t, bob, http.MethodPut, reactionPath(acme, general.Id, other.Id, emoji), nil), http.StatusOK)
	}
	old(acme, other.Id, cyMember.Id, plain, -1)
	if got := summary(a.shownAs(t, bob, acme, general.Id, other.Id).Reactions); !slices.Equal(got, []string{"👍 1 mine", picture + " 2 mine"}) {
		t.Errorf("next to a reaction with its key, before the job: %v", got)
	}

	want := map[*person][]string{
		ada: {picture + " 3 mine", "🚀 1", "1\u20e3 2 mine"},
		bob: {picture + " 3 mine", "🚀 1", "1\u20e3 2 mine"},
		cy:  {picture + " 3 mine", "🚀 1 mine", "1\u20e3 2"},
	}
	shown := func(when string) {
		t.Helper()
		for who, reactions := range want {
			if got := summary(a.shownAs(t, who, acme, general.Id, message.Id).Reactions); !slices.Equal(got, reactions) {
				t.Errorf("%s, %s sees the reactions %v, want %v", when, who.name, got, reactions)
			}
		}
		listed := into[openapi.ReactionList](t, a.call(t, cy, http.MethodGet, messagePath(acme, general.Id, message.Id)+"/reactions", nil), http.StatusOK)
		var who []string
		for _, entry := range listed.Items {
			who = append(who, entry.Member.Name+" "+entry.Emoji)
		}
		if !slices.Equal(who, []string{"Bob " + picture, "Cy 🚀", "Ada " + picture, "Cy " + picture, "Ada 1\u20e3", "Bob 1\u20e3"}) {
			t.Errorf("%s, who reacted = %v", when, who)
		}
	}
	shown("before the job")
	// A page boundary inside what is merged loses nobody and repeats nobody.
	var paged []string
	for cursor := ""; ; {
		page := into[openapi.ReactionList](t, a.call(t, cy, http.MethodGet, messagePath(acme, general.Id, message.Id)+"/reactions?limit=2"+cursor, nil), http.StatusOK)
		for _, entry := range page.Items {
			paged = append(paged, entry.Member.Name+" "+entry.Emoji)
		}
		if page.NextCursor == nil {
			break
		}
		cursor = "&cursor=" + url.QueryEscape(*page.NextCursor)
	}
	if !slices.Equal(paged, []string{"Bob " + picture, "Cy 🚀", "Ada " + picture, "Cy " + picture, "Ada 1\u20e3", "Bob 1\u20e3"}) {
		t.Errorf("who reacted, page by page = %v", paged)
	}
	// The spelling a message shows can change between two pages, when a pod of the release before removes the
	// reaction that set it (it knows no key and merges nothing): the page goes by the key and repeats nobody.
	moving := a.say(t, ada, acme, general.Id, "moving")
	old(acme, moving.Id, adaMember, plain, 30)
	old(acme, moving.Id, bobMember.Id, picture, 20)
	old(acme, moving.Id, cyMember.Id, picture, 10)
	head := into[openapi.ReactionList](t, a.call(t, cy, http.MethodGet, messagePath(acme, general.Id, moving.Id)+"/reactions?limit=2", nil), http.StatusOK)
	if len(head.Items) != 2 || head.Items[1].Member.Name != "Bob" || head.Items[1].Emoji != plain || head.NextCursor == nil {
		t.Fatalf("first page while Ada's spelling leads = %+v", head)
	}
	a.sql(t, "delete from reactions where message_id = $1 and member_id = $2", moving.Id, adaMember)
	tail := into[openapi.ReactionList](t, a.call(t, cy, http.MethodGet,
		messagePath(acme, general.Id, moving.Id)+"/reactions?limit=2&cursor="+url.QueryEscape(*head.NextCursor), nil), http.StatusOK)
	if len(tail.Items) != 1 || tail.Items[0].Member.Name != "Cy" || tail.Items[0].Emoji != picture || tail.NextCursor != nil {
		t.Errorf("second page after the spelling changed = %+v, want Cy alone", tail.Items)
	}

	// Whoever reacts before the job ran joins what is there, and the message is merged on the way: the rows
	// are the ones the job would have left. Taking back the reaction that set the spelling therefore leaves
	// the spelling to the others, before the job as after it.
	early := a.say(t, ada, acme, general.Id, "early")
	old(acme, early.Id, adaMember, plain, 40)
	old(acme, early.Id, bobMember.Id, picture, 30)
	old(acme, early.Id, bobMember.Id, plain, 20)
	if got := into[openapi.Message](t, a.call(t, bob, http.MethodPut, reactionPath(acme, general.Id, early.Id, picture), nil), http.StatusOK); got.Revision != 1 ||
		!slices.Equal(summary(got.Reactions), []string{plain + " 2 mine"}) {
		t.Errorf("Bob reacting again before the job: %v, revision %d, want no change", summary(got.Reactions), got.Revision)
	}
	if n := a.count(t, "select count(*) from reactions where message_id = $1 and emoji = $2 and emoji_key = $2", early.Id, plain); n != 2 {
		t.Errorf("%d rows of the message carry the first spelling and its key after a reaction, want 2", n)
	}
	if got := a.call(t, ada, http.MethodDelete, reactionPath(acme, general.Id, early.Id, picture), nil); got.status != http.StatusNoContent {
		t.Fatalf("Ada takes back the reaction that set the spelling: status %d", got.status)
	}
	if got := summary(a.shownAs(t, bob, acme, general.Id, early.Id).Reactions); !slices.Equal(got, []string{plain + " 1 mine"}) {
		t.Errorf("after the first reaction is gone, before the job: %v, want its spelling for Bob", got)
	}
	// The same on a message that waits for the job.
	late := a.say(t, ada, acme, general.Id, "late")
	old(acme, late.Id, adaMember, plain, 40)
	old(acme, late.Id, bobMember.Id, picture, 30)
	// A reaction that changes nothing still merges: an emoji the message does not carry, taken back.
	untouched := a.say(t, ada, acme, general.Id, "untouched by a reaction")
	old(acme, untouched.Id, adaMember, plain, 40)
	old(acme, untouched.Id, bobMember.Id, picture, 30)
	if got := a.call(t, cy, http.MethodDelete, reactionPath(acme, general.Id, untouched.Id, "🚀"), nil); got.status != http.StatusNoContent {
		t.Fatalf("taking back what is not there: status %d", got.status)
	}
	if n := a.count(t, "select count(*) from reactions where message_id = $1 and emoji_key is null", untouched.Id); n != 0 {
		t.Errorf("%d rows without a key after somebody reacted to the message, want 0", n)
	}
	// A reaction that is refused leaves the rows as they were: the merge goes with its transaction.
	full := a.say(t, ada, acme, general.Id, "full")
	for i, emoji := range []string{"😀", "😁", "😂", "😃", "😄", "😅", "😆", "😇", "😈", "😉", "😊", "😋", "😌", "😍", "😎", "😏", "😐", "😑", "😒", "😓"} {
		old(acme, full.Id, adaMember, emoji, 60-i)
	}
	if got := a.call(t, bob, http.MethodPut, reactionPath(acme, general.Id, full.Id, "🎉"), nil); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("the twenty-first emoji on rows without a key: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from reactions where message_id = $1 and emoji_key is null", full.Id); n != 20 {
		t.Errorf("%d rows without a key after a refused reaction, want all 20", n)
	}
	// More messages than the job takes in one batch, every third of them merged already: the job walks the
	// Space batch by batch and leaves none out.
	a.bulk(t, globex, lobby.Id, globex.Membership.MemberId, 1100)
	a.sql(t, `insert into reactions (space_id, message_id, emoji, emoji_key, member_id)
		select space_id, id, $2, case when seq % 3 = 0 then $2 end, author_id
		from messages where space_id = $1 and body like 'bulk %'`, globex.Id, plain)
	revision := a.shownAs(t, ada, acme, general.Id, message.Id).Revision

	a.startWorker(t)
	eventually(t, "every reaction to carry its key", func() bool {
		return a.count(t, "select count(*) from reactions where emoji_key is null") == 0
	})
	shown("after the job")
	rows := func(target uuid.UUID) []string {
		t.Helper()
		if a.owner == nil {
			a.owner = a.database.Owner(t)
		}
		// A row from before shows how many minutes before the moment it was placed; one the API wrote shows "new".
		found, err := a.owner.Query(t.Context(), `select emoji || ' ' || emoji_key || ' ' || (select coalesce(nullif(m.display_name, ''), x.name)
				from memberships m join accounts x on x.id = m.account_id where m.id = r.member_id) || ' ' ||
				case when mod(extract(epoch from $2::timestamptz - created_at), 60) = 0
				     then (extract(epoch from $2::timestamptz - created_at) / 60)::int::text else 'new' end
			from reactions r where message_id = $1 order by created_at`, target, base)
		if err != nil {
			t.Fatal(err)
		}
		defer found.Close()
		var lines []string
		for found.Next() {
			var line string
			if err := found.Scan(&line); err != nil {
				t.Fatal(err)
			}
			lines = append(lines, line)
		}
		if err := found.Err(); err != nil {
			t.Fatal(err)
		}
		return lines
	}
	// One row per member and emoji, under the spelling that arrived first; Ada keeps the earlier of her two.
	if got := rows(message.Id); !slices.Equal(got, []string{
		picture + " " + plain + " Bob 50", "🚀 🚀 Cy 45", picture + " " + plain + " Ada 40", picture + " " + plain + " Cy 20",
		"1\u20e3 1\u20e3 Ada 10", "1\u20e3 1\u20e3 Bob 5",
	}) {
		t.Errorf("rows after the job = %q", got)
	}
	if got := rows(elsewhere.Id); !slices.Equal(got, []string{plain + " " + plain + " Bob 10"}) {
		t.Errorf("rows of the other space after the job = %q", got)
	}
	if n := a.count(t, `select count(*) from reactions r join messages m on m.space_id = r.space_id and m.id = r.message_id
		where r.space_id = $1 and m.body like 'bulk %' and r.emoji_key = $2`, globex.Id, plain); n != 1100 {
		t.Errorf("%d of 1100 reactions across several batches carry their key", n)
	}
	// Nobody saw a difference, so the message did not change, and what carried its key was left alone.
	if got := a.shownAs(t, ada, acme, general.Id, message.Id).Revision; got != revision {
		t.Errorf("the job moved the revision from %d to %d", revision, got)
	}
	if got := rows(other.Id); !slices.Equal(got, []string{"👍 👍 Bob new", picture + " " + plain + " Bob new", picture + " " + plain + " Cy -1"}) {
		t.Errorf("rows next to a reaction with its key, after the job = %q", got)
	}
	if got := summary(a.shownAs(t, bob, acme, general.Id, other.Id).Reactions); !slices.Equal(got, []string{"👍 1 mine", picture + " 2 mine"}) {
		t.Errorf("next to a reaction with its key, after the job: %v", got)
	}
	if got := a.call(t, ada, http.MethodDelete, reactionPath(acme, general.Id, late.Id, picture), nil); got.status != http.StatusNoContent {
		t.Fatalf("Ada takes back the reaction that set the spelling, after the job: status %d", got.status)
	}
	if got := summary(a.shownAs(t, bob, acme, general.Id, late.Id).Reactions); !slices.Equal(got, []string{plain + " 1 mine"}) {
		t.Errorf("after the first reaction is gone, after the job: %v, want its spelling for Bob", got)
	}
	// Afterwards either spelling still means the one reaction.
	if got := a.call(t, ada, http.MethodDelete, reactionPath(acme, general.Id, message.Id, plain), nil); got.status != http.StatusNoContent {
		t.Fatalf("take back after the job: status %d", got.status)
	}
	if got := summary(a.shownAs(t, ada, acme, general.Id, message.Id).Reactions); !slices.Equal(got, []string{picture + " 2", "🚀 1", "1\u20e3 2 mine"}) {
		t.Errorf("after taking back: %v", got)
	}
}

func TestMentionsAreIdsInTheTextAndCountForWhoIsMeant(t *testing.T) {
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	general := a.mainChannel(t, ada, acme)
	mentions := func(who *person) int64 {
		t.Helper()
		return a.conversation(t, who, acme, general.Id).Membership.MentionCount
	}

	stranger := uuid.New()
	text := "hi " + mention(bobMember.Id) + " and " + mention(stranger) + ", again " + mention(bobMember.Id)
	first := a.say(t, ada, acme, general.Id, text)
	if first.Body != text {
		t.Errorf("the text is stored as %q, want it untouched", first.Body)
	}
	if got := refNames(first.Mentions); !slices.Equal(got, []string{"Bob"}) || first.MentionsAll {
		t.Errorf("mentions = %v, everybody %t; want Bob once and the unknown id left as text", got, first.MentionsAll)
	}
	for who, want := range map[*person]int64{ada: 0, bob: 1, cy: 0} {
		if got := mentions(who); got != want {
			t.Errorf("%s is mentioned in %d unread messages, want %d", who.name, got, want)
		}
		if got := a.unread(t, who, acme).MentionCount; got != want {
			t.Errorf("the counter of the space says %d mentions for %s, want %d", got, who.name, want)
		}
	}
	// A name that changes shows at once: the text holds the id.
	renamed := a.call(t, bob, http.MethodPatch, spacePath(acme, "/members/", bobMember.Id.String()), object{"displayName": "Robert"})
	if renamed.status != http.StatusOK {
		t.Fatalf("rename: status %d, body %q", renamed.status, renamed.body)
	}
	if got := refNames(a.history(t, cy, acme, general.Id, "")[0].Mentions); !slices.Equal(got, []string{"Robert"}) {
		t.Errorf("after the rename the message mentions %v", got)
	}

	// Everybody at once, with either word; one's own message never counts.
	all := a.say(t, bob, acme, general.Id, "lunch <@channel>")
	here := a.say(t, bob, acme, general.Id, "anyone <@here>?")
	if !all.MentionsAll || !here.MentionsAll || len(all.Mentions) != 0 {
		t.Errorf("messages to everybody: %+v, %+v", all, here)
	}
	for who, want := range map[*person]int64{ada: 2, bob: 0, cy: 2} {
		if got := mentions(who); got != want {
			t.Errorf("%s is mentioned in %d unread messages, want %d", who.name, got, want)
		}
	}
	// A message that names somebody and everybody counts once.
	a.say(t, ada, acme, general.Id, mention(cyMember.Id)+" <@channel> standup")
	if got := mentions(cy); got != 3 {
		t.Errorf("cy is mentioned in %d unread messages, want 3", got)
	}
	// Reading takes them off the counter, marking unread puts them back.
	if got := into[openapi.ReadState](t, a.readState(t, cy, acme, general.Id, 3), http.StatusOK); got.MentionCount != 1 || got.UnreadCount != 1 {
		t.Errorf("after reading up to the third message: %+v", got)
	}
	if got := into[openapi.ReadState](t, a.readState(t, cy, acme, general.Id, 0), http.StatusOK); got.MentionCount != 3 {
		t.Errorf("after marking everything unread: %+v", got)
	}
	listed := a.conversations(t, cy, acme)
	if len(listed) != 1 || listed[0].Membership.MentionCount != 3 {
		t.Errorf("the list of conversations says %+v", listed[0].Membership)
	}

	// An edit can add and take away mentions; a deleted message mentions nobody. Ada has read everything
	// by writing; she looks at it as unread again.
	if got := into[openapi.ReadState](t, a.readState(t, ada, acme, general.Id, 1), http.StatusOK); got.MentionCount != 2 {
		t.Fatalf("ada, with everything after her first message unread: %+v", got)
	}
	edited := into[openapi.Message](t, a.call(t, bob, http.MethodPatch, messagePath(acme, general.Id, all.Id), object{"body": "lunch " + mention(cyMember.Id)}), http.StatusOK)
	if edited.MentionsAll || !slices.Equal(refNames(edited.Mentions), []string{"Cy"}) {
		t.Errorf("edited message = %+v", edited)
	}
	if got, cys := mentions(ada), mentions(cy); got != 1 || cys != 3 {
		t.Errorf("after the edit ada is mentioned %d times and cy %d times, want 1 and 3", got, cys)
	}
	if got := a.call(t, bob, http.MethodDelete, messagePath(acme, general.Id, here.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d", got.status)
	}
	if got, cys := mentions(ada), mentions(cy); got != 0 || cys != 2 {
		t.Errorf("after the deletion ada is mentioned %d times and cy %d times, want 0 and 2", got, cys)
	}

	// More names than a message takes.
	crowd := ""
	for range 51 {
		crowd += mention(uuid.New()) + " "
	}
	if got := a.post(t, ada, acme, general.Id, uuid.New(), crowd); !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"body: invalid"}) {
		t.Errorf("51 mentions: status %d, body %q", got.status, got.body)
	}

	// Addressing everybody in a channel is for those the space lets; in a direct message it is for anybody.
	switched := a.call(t, ada, http.MethodPatch, spacePath(acme), object{"settings": object{"membersMayMentionChannel": false}},
		ifMatch(into[openapi.Space](t, a.call(t, ada, http.MethodGet, spacePath(acme), nil), http.StatusOK).Etag))
	if switched.status != http.StatusOK {
		t.Fatalf("switch off: status %d, body %q", switched.status, switched.body)
	}
	for _, word := range []string{"<@channel>", "<@here>"} {
		if got := a.post(t, bob, acme, general.Id, uuid.New(), "hey "+word); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s by a member who may not: status %d, body %q", word, got.status, got.body)
		}
	}
	if got := a.call(t, bob, http.MethodPatch, messagePath(acme, general.Id, edited.Id), object{"body": "lunch <@channel>"}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("editing <@channel> into a message: status %d, body %q", got.status, got.body)
	}
	if got := a.say(t, ada, acme, general.Id, "owners may <@channel>"); !got.MentionsAll {
		t.Errorf("an owner addressing everybody: %+v", got)
	}
	direct := into[openapi.Conversation](t, a.call(t, bob, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{cyMember.Id}}), http.StatusCreated)
	if got := a.say(t, bob, acme, direct.Id, "you two <@here>"); !got.MentionsAll {
		t.Errorf("addressing everybody in a direct message: %+v", got)
	}
	if got := a.conversation(t, cy, acme, direct.Id).Membership.MentionCount; got != 1 {
		t.Errorf("cy is mentioned %d times in the direct message, want 1", got)
	}
}

func TestMembersAreFoundByAPartOfTheirName(t *testing.T) {
	a := newApp(t)
	ada, bob, bo := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "bo")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, bo, "member")
	search := func(query string) []string {
		t.Helper()
		listed := a.call(t, ada, http.MethodGet, spacePath(acme, "/members?query=")+url.QueryEscape(query), nil)
		return names(into[openapi.MemberList](t, listed, http.StatusOK).Items)
	}
	for query, want := range map[string][]string{
		"":     {"Ada", "Bo", "Bob"},
		"bo":   {"Bo", "Bob"},
		"BOB":  {"Bob"},
		" a ":  {"Ada"},
		"d":    {"Ada"},
		"zz":   {},
		"%":    {},
		"b_":   {},
		"ada ": {"Ada"},
	} {
		if got := search(query); !slices.Equal(got, want) {
			t.Errorf("members with %q in their name = %v, want %v", query, got, want)
		}
	}
	// The name somebody goes by in the space is the one that is searched.
	if got := a.call(t, bob, http.MethodPatch, spacePath(acme, "/members/", bobMember.Id.String()), object{"displayName": "Röbert"}); got.status != http.StatusOK {
		t.Fatalf("rename: status %d", got.status)
	}
	if got := search("RÖB"); !slices.Equal(got, []string{"Röbert"}) {
		t.Errorf("search by the name in the space = %v", got)
	}
	// Every letter is folded, whatever the database sorts by: a small umlaut finds a capital one.
	if got := a.call(t, ada, http.MethodPatch, spacePath(acme, "/members/", acme.Membership.MemberId.String()), object{"displayName": "Özlem"}); got.status != http.StatusOK {
		t.Fatalf("rename: status %d, body %q", got.status, got.body)
	}
	for _, query := range []string{"öz", "ÖZ", "özlem", "ÖZLEM", "zLE"} {
		if got := search(query); !slices.Equal(got, []string{"Özlem"}) {
			t.Errorf("members with %q in their name = %v, want Özlem", query, got)
		}
	}
	if got := a.call(t, ada, http.MethodPatch, spacePath(acme, "/members/", acme.Membership.MemberId.String()), object{"displayName": ""}); got.status != http.StatusOK {
		t.Fatalf("rename back: status %d, body %q", got.status, got.body)
	}
	if got := search("bob"); len(got) != 0 {
		t.Errorf("search by the name of the account finds %v", got)
	}
	// A search is read in pages like the whole list.
	first := into[openapi.MemberList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/members?query=b&limit=1"), nil), http.StatusOK)
	if len(first.Items) != 1 || first.Items[0].Name != "Bo" || first.NextCursor == nil {
		t.Fatalf("first page = %+v", first)
	}
	second := into[openapi.MemberList](t, a.call(t, ada, http.MethodGet,
		spacePath(acme, "/members?query=b&limit=1&cursor=")+url.QueryEscape(*first.NextCursor), nil), http.StatusOK)
	if len(second.Items) != 1 || second.Items[0].Name != "Röbert" || second.NextCursor != nil {
		t.Errorf("second page = %+v", second)
	}
	for _, query := range []string{strings.Repeat("a", 81), "a%00b", "%ff"} {
		if got := a.call(t, ada, http.MethodGet, spacePath(acme, "/members?query=")+query, nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("search for %q: status %d, body %q", query, got.status, got.body)
		}
	}
}

func TestThreadsReactionsAndMentionsReachWhoTheyConcern(t *testing.T) {
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "member")
	general := a.mainChannel(t, ada, acme)
	root := a.say(t, ada, acme, general.Id, "ideas?")
	l := a.startRealtime(t)
	adaTab, bobTab, bobPhone, cyTab := l.open(t, ada), l.open(t, bob), l.open(t, bob), l.open(t, cy)
	everybody := []*tab{adaTab, bobTab, bobPhone, cyTab}

	// An answer: the conversation hears it and its root with one more; who follows hears of the thread.
	answer := a.reply(t, bob, acme, general.Id, root.Id, "one")
	for _, b := range everybody {
		heard := b.hears(t, "message.created", "message.updated")
		if got := heard[0].Message; got == nil || got.Id != answer.Id || got.ThreadRootId == nil || *got.ThreadRootId != root.Id {
			t.Errorf("%s heard the answer as %+v", b.who.name, got)
		}
		if got := heard[1].Message; got == nil || got.Id != root.Id || got.Thread == nil || got.Thread.ReplyCount != 1 || got.Revision != 2 {
			t.Errorf("%s heard the root as %+v", b.who.name, got)
		}
	}
	for _, b := range []*tab{adaTab, bobTab, bobPhone} {
		if got := b.hears(t, "threads.changed")[0]; got.SpaceID != acme.Id || got.ConversationID != general.Id || got.MessageID != root.Id {
			t.Errorf("%s heard of the thread as %+v", b.who.name, got)
		}
	}
	l.quiet(t, everybody...)

	// Reading a thread and following it concern only oneself, on every device.
	read := a.call(t, ada, http.MethodPut, threadPath(acme, general.Id, root.Id, "/read-state"), object{"lastReadSeq": 1})
	if read.status != http.StatusOK {
		t.Fatalf("read thread: status %d, body %q", read.status, read.body)
	}
	adaTab.hears(t, "threads.changed")
	// Reading up to where one is already is no news.
	a.call(t, ada, http.MethodPut, threadPath(acme, general.Id, root.Id, "/read-state"), object{"lastReadSeq": 1})
	for _, method := range []string{http.MethodPut, http.MethodDelete, http.MethodDelete} {
		if got := a.call(t, cy, method, threadPath(acme, general.Id, root.Id, "/subscription"), nil); got.status >= 300 {
			t.Fatalf("%s subscription: status %d, body %q", method, got.status, got.body)
		}
	}
	cyTab.hears(t, "threads.changed", "threads.changed")
	l.quiet(t, everybody...)

	// A reaction: everybody hears the message with its counts and who it was, nobody a mark of their own.
	if got := a.call(t, bob, http.MethodPut, reactionPath(acme, general.Id, root.Id, "💡"), nil); got.status != http.StatusOK {
		t.Fatalf("react: status %d, body %q", got.status, got.body)
	}
	for _, b := range everybody {
		got := b.hears(t, "message.updated")[0]
		if got.Message == nil || len(got.Message.Reactions) != 1 || got.Message.Reactions[0].Count != 1 || got.Message.Reactions[0].Reacted != nil {
			t.Errorf("%s heard the message with the reactions %+v", b.who.name, got.Message)
		}
		if got.Reaction == nil || got.Reaction.Emoji != "💡" || got.Reaction.MemberId != bobMember.Id || !got.Reaction.Added {
			t.Errorf("%s heard of the reaction as %+v", b.who.name, got.Reaction)
		}
	}
	// The same again is no news; taking it back is.
	a.call(t, bob, http.MethodPut, reactionPath(acme, general.Id, root.Id, "💡"), nil)
	if got := a.call(t, bob, http.MethodDelete, reactionPath(acme, general.Id, root.Id, "💡"), nil); got.status != http.StatusNoContent {
		t.Fatalf("take back: status %d", got.status)
	}
	for _, b := range everybody {
		if got := b.hears(t, "message.updated")[0]; got.Reaction == nil || got.Reaction.Added || len(got.Message.Reactions) != 0 {
			t.Errorf("%s heard of the reaction taken back as %+v", b.who.name, got)
		}
	}
	a.call(t, bob, http.MethodDelete, reactionPath(acme, general.Id, root.Id, "💡"), nil)
	l.quiet(t, everybody...)

	// A mention arrives with the message; the read state tells the other devices what is left of them.
	a.say(t, ada, acme, general.Id, "ping "+mention(bobMember.Id))
	for _, b := range everybody {
		if got := b.hears(t, "message.created")[0].Message; got == nil || !slices.Equal(refNames(got.Mentions), []string{"Bob"}) {
			t.Errorf("%s heard the mention as %+v", b.who.name, got)
		}
	}
	if got := a.readState(t, bob, acme, general.Id, 1); got.status != http.StatusOK {
		t.Fatalf("read: status %d", got.status)
	}
	for _, b := range []*tab{bobTab, bobPhone} {
		if got := b.hears(t, "read.updated")[0]; got.MentionCount == nil || *got.MentionCount != 1 {
			t.Errorf("%s heard of the read state as %+v", b.who.name, got)
		}
	}
	if got := a.readState(t, bob, acme, general.Id, 2); got.status != http.StatusOK {
		t.Fatalf("read: status %d", got.status)
	}
	for _, b := range []*tab{bobTab, bobPhone} {
		if got := b.hears(t, "read.updated")[0]; got.MentionCount == nil || *got.MentionCount != 0 {
			t.Errorf("%s heard of the read state as %+v", b.who.name, got)
		}
	}
	l.quiet(t, everybody...)
}
