//go:build integration

package chat_test

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
)

// What concerned a member in the last 30 days, in one list (docs/specification.md 3.14). The routes have their tests in
// internal/api.

// notifies tells those a message concerns about it, as worker does.
func notifies(t *testing.T, d *apptest.Domain, space openapi.Space, messages ...openapi.Message) {
	t.Helper()
	worker := chat.NewNotifyWorker(d.Chat, d.Presence, false)
	for _, message := range messages {
		if err := worker.Work(t.Context(), &river.Job[chat.NotifyArgs]{Args: chat.NotifyArgs{SpaceID: space.Id, MessageID: message.Id}}); err != nil {
			t.Fatalf("notify about %q: %v", message.Body, err)
		}
	}
}

// answers replies to a message as who.
func answers(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, root openapi.Message, text string) openapi.Message {
	t.Helper()
	reply, _, err := d.Chat.CreateReply(t.Context(), who.Principal(), space.Id, root.ConversationId, root.Id, openapi.ReplyCreate{ClientId: uuid.New(), Body: text})
	if err != nil {
		t.Fatalf("%s replies %q: %v", who.Name, text, err)
	}
	return reply
}

// reacts puts emoji under a message as who.
func reacts(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, message openapi.Message, emoji ...string) {
	t.Helper()
	for _, one := range emoji {
		if _, err := d.Chat.AddReaction(t.Context(), who.Principal(), space.Id, message.ConversationId, message.Id, one); err != nil {
			t.Fatalf("%s reacts to %q with %s: %v", who.Name, message.Body, one, err)
		}
	}
}

// ages moves a message's notifications and reactions into the past, so that the order of a test does not depend on how
// fast it runs.
func ages(t *testing.T, d *apptest.Domain, message openapi.Message, ago time.Duration) {
	t.Helper()
	at := time.Now().Add(-ago)
	d.SQL(t, "update notifications set created_at = $2 where message_id = $1", message.Id, at)
	d.SQL(t, "update reactions set created_at = $2 where message_id = $1", message.Id, at)
}

// activityQuery is what a test asks the list for.
type activityQuery struct {
	kinds  []openapi.ActivityKind
	unread bool
	limit  int
}

// activityPages reads the activity of who page by page and returns all entries.
func activityPages(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, query activityQuery) []openapi.ActivityEntry {
	t.Helper()
	var kinds *[]openapi.ActivityKind
	if query.kinds != nil {
		kinds = &query.kinds
	}
	var limit *int
	if query.limit != 0 {
		limit = &query.limit
	}
	var entries []openapi.ActivityEntry
	for cursor := (*string)(nil); ; {
		list, err := d.Chat.ListActivity(t.Context(), who.AccountID, space.Id, kinds, &query.unread, cursor, limit)
		if err != nil {
			t.Fatalf("activity of %s: %v", who.Name, err)
		}
		if query.limit != 0 && len(list.Items) > query.limit {
			t.Fatalf("a page of %d entries, at most %d were asked for", len(list.Items), query.limit)
		}
		entries = append(entries, list.Items...)
		if list.NextCursor == nil {
			return entries
		}
		cursor = list.NextCursor
	}
}

// shownActivity writes entries as "kind text", with "*" for an unread one, and for reactions who reacted and with what.
func shownActivity(entries []openapi.ActivityEntry) []string {
	lines := []string{}
	for _, entry := range entries {
		line := string(entry.Kind) + " " + entry.Message.Body
		if entry.Unread {
			line += " *"
		}
		if entry.Reactions != nil {
			names := []string{}
			for _, member := range entry.Reactions.Members {
				names = append(names, member.Name)
			}
			line += fmt.Sprintf(" [%s of %d: %s]", strings.Join(names, ","), entry.Reactions.MemberCount, strings.Join(entry.Reactions.Emoji, ""))
		}
		lines = append(lines, line)
	}
	return lines
}

func wantActivity(t *testing.T, what string, got []openapi.ActivityEntry, want ...string) {
	t.Helper()
	if lines := shownActivity(got); !slices.Equal(lines, want) {
		t.Errorf("%s = %q, want %q", what, lines, want)
	}
}

// unreadMentions is what the counter of who shows.
func unreadMentions(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space) int64 {
	t.Helper()
	unread, err := d.Chat.ActivityUnread(t.Context(), who.AccountID, space.Id)
	if err != nil {
		t.Fatalf("unread activity of %s: %v", who.Name, err)
	}
	return unread.MentionCount
}

func reads(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, message openapi.Message) {
	t.Helper()
	if _, err := d.Chat.SetReadState(t.Context(), who.Principal(), space.Id, message.ConversationId, openapi.ReadStateUpdate{LastReadSeq: message.Seq}); err != nil {
		t.Fatalf("%s reads up to %q: %v", who.Name, message.Body, err)
	}
}

func setLevel(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation uuid.UUID, level openapi.NotificationLevel) {
	t.Helper()
	if _, err := d.Chat.SetNotificationLevel(t.Context(), who.Principal(), space.Id, conversation, openapi.NotificationLevelUpdate{Level: level}); err != nil {
		t.Fatalf("%s sets a level: %v", who.Name, err)
	}
}

func at(member openapi.Member) string { return "<@" + member.Id.String() + ">" }

func TestTheActivityTellsWhatConcernedTheMember(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy")
	acme := d.Space(t, ada, "acme")
	bobMember, cyMember := d.Join(t, ada, acme, bob), d.Join(t, ada, acme, cy)
	general, loud := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "loud")
	for _, member := range []openapi.Member{bobMember, cyMember} {
		if _, _, err := d.Chat.AddConversationMember(t.Context(), ada.Principal(), acme.Id, loud.Id, member.Id); err != nil {
			t.Fatal(err)
		}
	}
	setLevel(t, d, bob, acme, loud.Id, openapi.All)
	direct, _, err := open(t, d, ada.Principal(), acme, bobMember.Id)
	if err != nil {
		t.Fatal(err)
	}

	// What bob says marks what came before as read for them, so it comes first.
	own, praised := d.Say(t, bob, acme, general.Id, "bob's idea"), d.Say(t, bob, acme, general.Id, "praised")
	reply := answers(t, d, ada, acme, own, "a reply")
	notifies(t, d, acme, own, praised, reply)
	named := answers(t, d, cy, acme, own, "ask "+at(bobMember))
	mention := d.Say(t, ada, acme, general.Id, "hello "+at(bobMember))
	word, news := d.Say(t, ada, acme, direct.Id, "in private"), d.Say(t, cy, acme, loud.Id, "news")
	chatter := d.Say(t, ada, acme, general.Id, "chatter")
	notifies(t, d, acme, named, mention, word, news, chatter)
	// Own reactions concern nobody; those of others are one entry per message with the time of the latest.
	reacts(t, d, bob, acme, praised, "🚀")
	reacts(t, d, ada, acme, praised, "👍")
	reacts(t, d, cy, acme, praised, "👍", "🎉")
	reacts(t, d, bob, acme, own, "👀")
	reacts(t, d, bob, acme, chatter, "👍")
	for i, message := range []openapi.Message{news, word, mention, named, reply} {
		ages(t, d, message, time.Duration(i+1)*time.Minute)
	}

	const reacted, news1, word1, mention1, named1, reply1 = "reaction praised [Cy,Ada of 2: 👍🎉]", "message news *", "direct in private *", "mention hello @bob *", "mention ask @bob *", "thread a reply *"
	all := activityPages(t, d, bob, acme, activityQuery{})
	for i := range all {
		all[i].Message.Body = strings.ReplaceAll(all[i].Message.Body, at(bobMember), "@bob")
	}
	wantActivity(t, "bob's activity", all, reacted, news1, word1, mention1, named1, reply1)
	if len(all) == 6 && (all[5].Message.ThreadRootId == nil || *all[5].Message.ThreadRootId != own.Id || all[0].Message.Author.Name != "Bob") {
		t.Errorf("the entries carry other messages: %+v", all)
	}
	for _, page := range []int{1, 2, 5} {
		paged := activityPages(t, d, bob, acme, activityQuery{limit: page})
		if len(paged) != len(all) {
			t.Errorf("in pages of %d: %q", page, shownActivity(paged))
			continue
		}
		for i := range paged {
			if paged[i].Message.Id != all[i].Message.Id || paged[i].Kind != all[i].Kind {
				t.Errorf("in pages of %d, entry %d is %s of %s", page, i, paged[i].Kind, paged[i].Message.Id)
			}
		}
	}
	of := func(query activityQuery) (ids []uuid.UUID) {
		t.Helper()
		for _, entry := range activityPages(t, d, bob, acme, query) {
			ids = append(ids, entry.Message.Id)
		}
		return ids
	}
	for _, c := range []struct {
		what  string
		query activityQuery
		want  []uuid.UUID
	}{
		{"mentions", activityQuery{kinds: []openapi.ActivityKind{openapi.ActivityMention}}, []uuid.UUID{mention.Id, named.Id}},
		{"replies", activityQuery{kinds: []openapi.ActivityKind{openapi.ActivityThread}}, []uuid.UUID{reply.Id}},
		{"reactions", activityQuery{kinds: []openapi.ActivityKind{openapi.ActivityReaction}}, []uuid.UUID{praised.Id}},
		{"two kinds", activityQuery{kinds: []openapi.ActivityKind{openapi.ActivityReaction, openapi.ActivityDirect}}, []uuid.UUID{praised.Id, word.Id}},
		{"unread ones", activityQuery{unread: true}, []uuid.UUID{news.Id, word.Id, mention.Id, named.Id, reply.Id}},
		{"unread reactions", activityQuery{unread: true, kinds: []openapi.ActivityKind{openapi.ActivityReaction}}, nil},
	} {
		if got := of(c.query); !slices.Equal(got, c.want) {
			t.Errorf("%s = %v, want %v", c.what, got, c.want)
		}
	}
	if got := unreadMentions(t, d, bob, acme); got != 2 {
		t.Errorf("bob's counter = %d, want both mentions", got)
	}
	// The others have an activity of their own: ada wrote "chatter" and follows the thread she replied in, cy heard of
	// nothing.
	wantActivity(t, "ada's activity", activityPages(t, d, ada, acme, activityQuery{}), "reaction chatter [Bob of 1: 👍]", "thread ask "+at(bobMember)+" *")
	wantActivity(t, "cy's activity", activityPages(t, d, cy, acme, activityQuery{}))

	// Read is what the read state says; the entries stay, and so does what is unread in a thread.
	reads(t, d, bob, acme, chatter)
	reads(t, d, bob, acme, news)
	if got := of(activityQuery{unread: true}); !slices.Equal(got, []uuid.UUID{word.Id, named.Id, reply.Id}) {
		t.Errorf("unread after reading two channels = %v", got)
	}
	if got := unreadMentions(t, d, bob, acme); got != 1 {
		t.Errorf("bob's counter after reading the channel = %d, want the mention in the thread", got)
	}
	if _, err := d.Chat.SetThreadReadState(t.Context(), bob.Principal(), acme.Id, general.Id, own.Id, openapi.ReadStateUpdate{LastReadSeq: named.Seq}); err != nil {
		t.Fatal(err)
	}
	if got := of(activityQuery{unread: true}); !slices.Equal(got, []uuid.UUID{word.Id}) {
		t.Errorf("unread after reading the thread = %v", got)
	}
	if got := len(of(activityQuery{})); got != 6 || unreadMentions(t, d, bob, acme) != 0 {
		t.Errorf("%d entries after reading, want all six; counter %d", got, unreadMentions(t, d, bob, acme))
	}
}

func TestTheActivityForgetsWhatIsGoneForTheMember(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	general, town := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "town")
	if _, _, err := d.Chat.AddConversationMember(t.Context(), ada.Principal(), acme.Id, town.Id, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	// What bob says marks what came before as read for them, so it comes first.
	mine, mineThere := d.Say(t, bob, acme, general.Id, "mine"), d.Say(t, bob, acme, town.Id, "mine in town")
	mention, there := d.Say(t, ada, acme, general.Id, "ping "+at(bobMember)), d.Say(t, ada, acme, town.Id, "psst "+at(bobMember))
	notifies(t, d, acme, mention, there)
	reacts(t, d, ada, acme, mine, "👍", "🎉")
	reacts(t, d, ada, acme, mineThere, "👍")
	ages(t, d, mention, 4*time.Minute)
	ages(t, d, there, 3*time.Minute)
	ages(t, d, mine, 2*time.Minute)
	ages(t, d, mineThere, time.Minute)
	list := func() (ids []uuid.UUID) {
		t.Helper()
		for _, entry := range activityPages(t, d, bob, acme, activityQuery{}) {
			ids = append(ids, entry.Message.Id)
		}
		return ids
	}
	expect := func(when string, mentions int64, want ...uuid.UUID) {
		t.Helper()
		if got := list(); !slices.Equal(got, want) {
			t.Errorf("%s: %v, want %v", when, got, want)
		}
		if got := unreadMentions(t, d, bob, acme); got != mentions {
			t.Errorf("%s: the counter says %d, want %d", when, got, mentions)
		}
	}
	expect("at first", 2, mineThere.Id, mine.Id, there.Id, mention.Id)

	// A muted conversation is quiet here too, with its reactions; its entries come back with the sound.
	setLevel(t, d, bob, acme, town.Id, openapi.Muted)
	expect("with a muted channel", 1, mine.Id, mention.Id)
	setLevel(t, d, bob, acme, town.Id, openapi.Mentions)
	expect("with the channel no longer muted", 2, mineThere.Id, mine.Id, there.Id, mention.Id)

	// One of two reactions leaves the entry there, the last one takes it along.
	unreact := func(emoji string) {
		t.Helper()
		if err := d.Chat.RemoveReaction(t.Context(), ada.Principal(), acme.Id, general.Id, mine.Id, emoji); err != nil {
			t.Fatal(err)
		}
	}
	unreact("👍")
	wantActivity(t, "after one reaction is withdrawn", activityPages(t, d, bob, acme, activityQuery{kinds: []openapi.ActivityKind{openapi.ActivityReaction}}),
		"reaction mine in town [Ada of 1: 👍]", "reaction mine [Ada of 1: 🎉]")
	unreact("🎉")
	expect("after both are withdrawn", 2, mineThere.Id, there.Id, mention.Id)

	if err := d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, general.Id, mention.Id); err != nil {
		t.Fatal(err)
	}
	expect("after the mention is deleted", 1, mineThere.Id, there.Id)
	reacts(t, d, ada, acme, mine, "👍")
	if err := d.Chat.DeleteMessage(t.Context(), bob.Principal(), acme.Id, general.Id, mine.Id); err != nil {
		t.Fatal(err)
	}
	expect("after the own message is deleted", 1, mineThere.Id, there.Id)
	if err := d.Chat.RemoveConversationMember(t.Context(), bob.Principal(), acme.Id, town.Id, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	expect("after leaving the channel", 0)
	// Back in the channel, the reactions are readable again; the notifications went with the membership.
	if _, _, err := d.Chat.AddConversationMember(t.Context(), ada.Principal(), acme.Id, town.Id, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	expect("back in the channel", 0, mineThere.Id)
	ages(t, d, mineThere, 31*24*time.Hour)
	expect("after 30 days", 0)
}

func TestAReactionBetweenTwoPagesMovesNoEntry(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	var want []uuid.UUID
	var mine []openapi.Message
	at30 := time.Now().Add(-30 * time.Minute)
	for i := range 6 {
		var message openapi.Message
		if i%2 == 0 {
			message = d.Say(t, bob, acme, general.Id, fmt.Sprintf("mine %d", i))
			reacts(t, d, ada, acme, message, "👍")
			mine = append(mine, message)
		} else {
			message = d.Say(t, ada, acme, general.Id, fmt.Sprintf("mention %d %s", i, at(bobMember)))
			notifies(t, d, acme, message)
		}
		// Two and two at the same moment: the id decides between them.
		moment := at30.Add(-time.Duration(i/2) * time.Minute)
		d.SQL(t, "update notifications set created_at = $2 where message_id = $1", message.Id, moment)
		d.SQL(t, "update reactions set created_at = $2 where message_id = $1", message.Id, moment)
		want = append(want, message.Id)
	}
	for i := 0; i < len(want); i += 2 {
		if strings.Compare(want[i].String(), want[i+1].String()) < 0 {
			want[i], want[i+1] = want[i+1], want[i]
		}
	}
	var got []uuid.UUID
	size := 1
	// An empty cursor is the beginning, as none at all.
	start := ""
	for cursor := &start; ; {
		list, err := d.Chat.ListActivity(t.Context(), bob.AccountID, acme.Id, nil, nil, cursor, &size)
		if err != nil {
			t.Fatal(err)
		}
		for _, entry := range list.Items {
			got = append(got, entry.Message.Id)
			if entry.Reactions != nil && !slices.Equal(entry.Reactions.Emoji, []string{"👍"}) {
				t.Errorf("%q shows %v, a reaction after the first page", entry.Message.Body, entry.Reactions.Emoji)
			}
		}
		if cursor = list.NextCursor; cursor == nil {
			break
		}
		if len(got) == 1 {
			// The last entry of the walk is reacted to once more, before the reader has come to it.
			reacts(t, d, ada, acme, mine[2], "🎉")
		}
	}
	if !slices.Equal(got, want) {
		t.Errorf("page by page %v, want %v", got, want)
	}
	entries := activityPages(t, d, bob, acme, activityQuery{limit: 2})
	if len(entries) != len(want) || entries[0].Message.Id != mine[2].Id || !slices.Equal(entries[0].Reactions.Emoji, []string{"👍", "🎉"}) {
		t.Errorf("read from the start: %q", shownActivity(entries))
	}
}

func TestTheVisitOfTheActivityNeverGoesBack(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	visited := func(who *apptest.Person) *time.Time {
		t.Helper()
		list, err := d.Chat.ListActivity(t.Context(), who.AccountID, acme.Id, nil, nil, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		return list.VisitedAt
	}
	visit := func(at time.Time) time.Time {
		t.Helper()
		kept, err := d.Chat.VisitActivity(t.Context(), bob.AccountID, acme.Id, openapi.ActivityVisit{VisitedAt: at})
		if err != nil {
			t.Fatal(err)
		}
		if now := visited(bob); now == nil || !now.Equal(kept.VisitedAt) {
			t.Errorf("the answer says %v, the list %v", kept.VisitedAt, now)
		}
		return kept.VisitedAt
	}
	if got := visited(bob); got != nil {
		t.Errorf("before the first visit: %v", got)
	}
	hour := time.Now().Add(-time.Hour).Truncate(time.Microsecond)
	if got := visit(hour); !got.Equal(hour) {
		t.Errorf("visited at %v, want %v", got, hour)
	}
	if got := visit(hour.Add(-time.Hour)); !got.Equal(hour) {
		t.Errorf("an earlier visit set it to %v", got)
	}
	before := time.Now().Add(-time.Minute)
	if got := visit(time.Now().Add(1000 * time.Hour)); got.Before(before) || got.After(time.Now().Add(time.Minute)) {
		t.Errorf("a visit in the future counts as %v, want now", got)
	}
	if got := visited(ada); got != nil {
		t.Errorf("bob's visit is ada's: %v", got)
	}
	// Whoever leaves the space leaves nothing of it behind, and starts afresh when they come back.
	if err := d.Spaces.RemoveMember(t.Context(), bob.Actor, acme.Id, bobMember.Id, false); err != nil {
		t.Fatal(err)
	}
	if n := d.Count(t, "select count(*) from memberships where activity_visited_at is not null"); n != 0 {
		t.Errorf("%d visits are left after bob left the space", n)
	}
	d.Join(t, ada, acme, bob)
	if got := visited(bob); got != nil {
		t.Errorf("back in the space bob's old visit applies: %v", got)
	}
	if _, err := d.Chat.VisitActivity(t.Context(), bob.AccountID, acme.Id, openapi.ActivityVisit{VisitedAt: time.Date(10000, 1, 1, 0, 0, 0, 0, time.UTC)}); !apptest.Refused(err, apierror.CodeInvalidRequest, "visitedAt: invalid") {
		t.Errorf("a visit in the year 10000: %v", err)
	}
}

// The visit of a member who is being removed waits for the removal, and then stores nothing on the membership that stays.
func TestAVisitOfTheActivityDuringTheRemovalStoresNothing(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	remover := d.Database.Owner(t)
	tx, err := remover.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	if _, err := tx.Exec(t.Context(), "update memberships set status = 'removed', ended_at = now() where id = $1", bobMember.Id); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := d.Chat.VisitActivity(context.Background(), bob.AccountID, acme.Id, openapi.ActivityVisit{VisitedAt: time.Now()})
		done <- err
	}()
	apptest.Eventually(t, "the visit waiting for the removal", func() bool {
		return d.Count(t, "select count(*) from pg_locks where not granted and $1 = any (pg_blocking_pids(pid))", remover.PgConn().PID()) > 0
	})
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := <-done; !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("a visit during the removal: %v, want not found", err)
	}
	if n := d.Count(t, "select count(*) from memberships where activity_visited_at is not null"); n != 0 {
		t.Errorf("%d visits are left on the membership", n)
	}
}
