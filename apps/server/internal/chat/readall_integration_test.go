//go:build integration

package chat_test

import (
	"context"
	"slices"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
)

// Marking everything as read (docs/specification.md 3.13): how far it reaches, and what it leaves alone. The events and
// the notifications it ends have their tests in internal/api.

// only is the request for these conversations; without any, it is the whole space.
func only(conversations ...uuid.UUID) openapi.ReadAll {
	if len(conversations) == 0 {
		return openapi.ReadAll{}
	}
	return openapi.ReadAll{ConversationIds: &conversations}
}

func readAll(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversations ...uuid.UUID) {
	t.Helper()
	if err := d.Chat.MarkAllRead(t.Context(), who.Principal(), space.Id, only(conversations...)); err != nil {
		t.Fatalf("%s marks all as read: %v", who.Name, err)
	}
}

func answer(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation, root uuid.UUID, text string) openapi.Message {
	t.Helper()
	sent, _, err := d.Chat.CreateReply(t.Context(), who.Principal(), space.Id, conversation, root, openapi.ReplyCreate{ClientId: uuid.New(), Body: text})
	if err != nil {
		t.Fatalf("%s answers: %v", who.Name, err)
	}
	return sent
}

func joined(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation, member uuid.UUID) {
	t.Helper()
	if _, _, err := d.Chat.AddConversationMember(t.Context(), who.Principal(), space.Id, conversation, member); err != nil {
		t.Fatal(err)
	}
}

func counts(space openapi.Space, unreadCount, mentions, threads int64) openapi.UnreadCount {
	return openapi.UnreadCount{SpaceId: space.Id, UnreadCount: unreadCount, MentionCount: mentions, ThreadCount: threads}
}

func TestMarkingAllAsReadEmptiesEveryCounterOfTheSpace(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy")
	acme, globex := d.Space(t, ada, "acme"), d.Space(t, ada, "globex")
	bobMember := d.Join(t, ada, acme, bob)
	d.Join(t, ada, acme, cy)
	d.Join(t, ada, globex, bob)
	general, elsewhere := d.MainChannel(t, ada, acme), d.MainChannel(t, ada, globex)
	town, muted := d.Channel(t, ada, acme, "town"), d.Channel(t, ada, acme, "muted")
	for _, channel := range []uuid.UUID{town.Id, muted.Id} {
		joined(t, d, ada, acme, channel, bobMember.Id)
	}
	if _, err := d.Chat.SetNotificationLevel(t.Context(), bob.Principal(), acme.Id, muted.Id, openapi.NotificationLevelUpdate{Level: openapi.Muted}); err != nil {
		t.Fatal(err)
	}
	// bob follows a thread in each of the three by answering in it; ada answers after him.
	roots := map[uuid.UUID]uuid.UUID{}
	for _, channel := range []uuid.UUID{general.Id, town.Id, muted.Id} {
		root := d.Say(t, ada, acme, channel, "ideas?")
		roots[channel] = root.Id
		d.Say(t, ada, acme, channel, "hi "+mention(bobMember.Id))
		answer(t, d, bob, acme, channel, root.Id, "one")
		answer(t, d, ada, acme, channel, root.Id, "two")
	}
	d.Say(t, ada, globex, elsewhere.Id, "somewhere else")

	expect := func(when string, want openapi.UnreadCount) {
		t.Helper()
		got := unread(t, d, bob)[want.SpaceId]
		// How many conversations are muted, whether they are read or not.
		got.MutedCount = 0
		if got != want {
			t.Errorf("%s: %+v, want %+v", when, got, want)
		}
	}
	others := func(when string) {
		t.Helper()
		if got, want := unread(t, d, cy)[acme.Id], counts(acme, 2, 0, 0); got != want {
			t.Errorf("%s, cy has %+v, want %+v", when, got, want)
		}
		if got, want := unread(t, d, ada)[acme.Id], counts(acme, 0, 0, 0); got != want {
			t.Errorf("%s, ada has %+v, want %+v", when, got, want)
		}
	}
	expect("before", counts(acme, 4, 3, 2))
	others("before")

	// One conversation: its messages and the threads in it, and nothing else. Naming it twice is naming it once.
	readAll(t, d, bob, acme, town.Id, town.Id)
	expect("after reading town", counts(acme, 2, 2, 1))
	if got := membership(t, d, bob, acme, town.Id); got.UnreadCount != 0 || got.MentionCount != 0 || got.LastReadSeq != 2 {
		t.Errorf("town after reading it = %+v", got)
	}
	// A muted one goes with what mentions the member in it, and with its threads, which no counter showed.
	readAll(t, d, bob, acme, muted.Id)
	expect("after reading the muted channel", counts(acme, 2, 1, 1))
	if got := membership(t, d, bob, acme, muted.Id); got.UnreadCount != 0 || got.MentionCount != 0 {
		t.Errorf("the muted channel after reading it = %+v", got)
	}
	thread, err := d.Chat.GetThread(t.Context(), bob.Principal(), acme.Id, muted.Id, roots[muted.Id])
	if err != nil {
		t.Fatal(err)
	}
	if !thread.Following || thread.UnreadCount != 0 {
		t.Errorf("the thread in the muted channel = %+v, want followed and read", thread)
	}

	readAll(t, d, bob, acme)
	expect("after reading the space", counts(acme, 0, 0, 0))
	expect("after reading the space", counts(globex, 1, 0, 0))
	others("after bob read the space")
	// What comes afterwards counts again.
	d.Say(t, ada, acme, general.Id, "and now?")
	expect("after a new message", counts(acme, 1, 0, 0))
}

func TestMarkingAllAsReadIsRefusedForWhatOneDoesNotBelongTo(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme, globex := d.Space(t, ada, "acme"), d.Space(t, ada, "globex")
	d.Join(t, ada, acme, bob)
	d.Join(t, ada, globex, bob)
	general, elsewhere := d.MainChannel(t, ada, acme), d.MainChannel(t, ada, globex)
	public := d.Channel(t, ada, acme, "public")
	d.Say(t, ada, acme, general.Id, "hello")

	for what, conversation := range map[string]uuid.UUID{
		"a public channel not joined":     public.Id,
		"a conversation of another space": elsewhere.Id,
		"no conversation at all":          uuid.New(),
	} {
		err := d.Chat.MarkAllRead(t.Context(), bob.Principal(), acme.Id, only(general.Id, conversation))
		if !apptest.Refused(err, apierror.CodeNotFound) {
			t.Errorf("%s: %v", what, err)
		}
	}
	tooMany := make([]uuid.UUID, chat.MaxReadAllConversations+1)
	for i := range tooMany {
		tooMany[i] = uuid.New()
	}
	if err := d.Chat.MarkAllRead(t.Context(), bob.Principal(), acme.Id, only(tooMany...)); !apptest.Refused(err, apierror.CodeInvalidRequest, "conversationIds: too_long") {
		t.Errorf("%d conversations: %v", len(tooMany), err)
	}
	// The same one named that often is too much as well: the length counts, not what is in it.
	repeated := slices.Repeat([]uuid.UUID{general.Id}, chat.MaxReadAllConversations+1)
	if err := d.Chat.MarkAllRead(t.Context(), bob.Principal(), acme.Id, only(repeated...)); !apptest.Refused(err, apierror.CodeInvalidRequest, "conversationIds: too_long") {
		t.Errorf("one conversation named %d times: %v", len(repeated), err)
	}
	// An empty list is not the whole space.
	if err := d.Chat.MarkAllRead(t.Context(), bob.Principal(), acme.Id, openapi.ReadAll{ConversationIds: &[]uuid.UUID{}}); !apptest.Refused(err, apierror.CodeInvalidRequest, "conversationIds: required") {
		t.Errorf("an empty list: %v", err)
	}
	if got := membership(t, d, bob, acme, general.Id); got.UnreadCount != 1 {
		t.Errorf("a refused request left %d unread, want 1", got.UnreadCount)
	}
}

// The request reads up to where everything was when it came. While it waits for rows of the member, others go on
// writing, and another device of the member goes on reading.
func TestWhatArrivesWhileAllIsMarkedReadStaysUnread(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	general, town := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "town")
	joined(t, d, ada, acme, town.Id, bobMember.Id)
	root := d.Say(t, ada, acme, general.Id, "ideas?")
	answer(t, d, bob, acme, general.Id, root.Id, "one")
	answer(t, d, ada, acme, general.Id, root.Id, "two")
	further := d.Say(t, ada, acme, general.Id, "plans?")
	answer(t, d, bob, acme, general.Id, further.Id, "one")
	answer(t, d, ada, acme, general.Id, further.Id, "two")
	d.Say(t, ada, acme, town.Id, "in town")

	// The rows of the threads are locked in the order of their roots: the request waits for the first one before it
	// comes to the second.
	owner := d.Owner(t)
	tx, err := owner.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	if _, err := tx.Exec(t.Context(), "select from thread_subscriptions where space_id = $1 and root_id = $2 and member_id = $3 for update",
		acme.Id, root.Id, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	var pid int32
	if err := tx.QueryRow(t.Context(), "select pg_backend_pid()").Scan(&pid); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- d.Chat.MarkAllRead(context.Background(), bob.Principal(), acme.Id, openapi.ReadAll{}) }()
	apptest.Eventually(t, "the request waiting for the thread or being done", func() bool {
		return len(done) > 0 || d.Count(t, "select count(*) from pg_locks where not granted and $1 = any (pg_blocking_pids(pid))", pid) > 0
	})
	if len(done) > 0 {
		t.Fatalf("the request did not wait: %v", <-done)
	}

	d.Say(t, ada, acme, general.Id, "late")
	answer(t, d, ada, acme, general.Id, root.Id, "three")
	d.Say(t, ada, acme, town.Id, "late in town")
	answer(t, d, ada, acme, general.Id, further.Id, "three")
	// Another device has read town and the second thread to the end meanwhile, further than the request.
	read(t, d, bob, acme, town.Id, 2)
	if _, err := d.Chat.SetThreadReadState(t.Context(), bob.Principal(), acme.Id, general.Id, further.Id, openapi.ReadStateUpdate{LastReadSeq: 3}); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}

	if got := membership(t, d, bob, acme, general.Id); got.LastReadSeq != 2 || got.UnreadCount != 1 {
		t.Errorf("general, where a message came during the request = %+v, want read up to 2 with 1 unread", got)
	}
	if got := membership(t, d, bob, acme, town.Id); got.LastReadSeq != 2 || got.UnreadCount != 0 {
		t.Errorf("town, read further by another device = %+v, want read up to 2", got)
	}
	for _, want := range []struct {
		thread       string
		root         uuid.UUID
		read, unread int64
	}{
		{"with an answer during the request", root.Id, 2, 1},
		{"read further by another device", further.Id, 3, 0},
	} {
		thread, err := d.Chat.GetThread(t.Context(), bob.Principal(), acme.Id, general.Id, want.root)
		if err != nil {
			t.Fatal(err)
		}
		if thread.LastReadSeq != want.read || thread.UnreadCount != want.unread {
			t.Errorf("the thread %s = read up to %d with %d unread, want %d and %d", want.thread, thread.LastReadSeq, thread.UnreadCount, want.read, want.unread)
		}
	}
}
