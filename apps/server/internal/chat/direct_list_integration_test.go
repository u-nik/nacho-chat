//go:build integration

package chat_test

import (
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
)

// The direct messages of a member with what was said last in each, the latest first (docs/specification.md 3.6). The
// route has its tests in internal/api.

// directPages reads the direct messages of who page by page, limit entries each, 0 for the page of the API. between runs
// after the first page.
func directPages(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, limit int, between func()) []openapi.DirectConversationEntry {
	t.Helper()
	var size *int
	if limit != 0 {
		size = &limit
	}
	var entries []openapi.DirectConversationEntry
	for cursor := (*string)(nil); ; {
		list, err := d.Chat.ListDirectConversations(t.Context(), who.AccountID, space.Id, cursor, size)
		if err != nil {
			t.Fatalf("direct messages of %s: %v", who.Name, err)
		}
		if limit != 0 && len(list.Items) > limit {
			t.Fatalf("a page of %d entries, at most %d were asked for", len(list.Items), limit)
		}
		entries = append(entries, list.Items...)
		if list.NextCursor == nil {
			return entries
		}
		if cursor == nil && between != nil {
			between()
		}
		cursor = list.NextCursor
	}
}

// saidLast writes entries as "conversation: text", with "-" for a conversation without a message. names are what the test
// calls the conversations.
func saidLast(entries []openapi.DirectConversationEntry, names map[uuid.UUID]string) []string {
	lines := []string{}
	for _, entry := range entries {
		text := "-"
		if entry.LastMessage != nil {
			text = entry.LastMessage.Body
		}
		lines = append(lines, names[entry.ConversationId]+": "+text)
	}
	return lines
}

func wantDirects(t *testing.T, what string, got []openapi.DirectConversationEntry, names map[uuid.UUID]string, want ...string) {
	t.Helper()
	if lines := saidLast(got, names); !slices.Equal(lines, want) {
		t.Errorf("%s = %q, want %q", what, lines, want)
	}
}

// begun moves the beginning of a conversation into the past.
func begun(t *testing.T, d *apptest.Domain, conversation uuid.UUID, ago time.Duration) {
	t.Helper()
	d.SQL(t, "update conversations set created_at = now() - $2::interval where id = $1", conversation, ago)
}

// directs is a space in which ada has direct messages with bob, with cy and with both; names is what the test calls them
// and the conversation ada has with herself, which began an hour ago, the others later in this order.
type directs struct {
	*apptest.Domain
	acme                openapi.Space
	ada, bob, cy        *apptest.Person
	bobMember, cyMember openapi.Member
	notes, withBob      openapi.Conversation
	withCy, withBoth    openapi.Conversation
	names               map[uuid.UUID]string
}

func newDirects(t *testing.T) directs {
	t.Helper()
	d := apptest.NewDomain(t)
	w := directs{Domain: d, ada: d.Person(t, "ada"), bob: d.Person(t, "bob"), cy: d.Person(t, "cy")}
	w.acme = d.Space(t, w.ada, "acme")
	w.bobMember, w.cyMember = d.Join(t, w.ada, w.acme, w.bob), d.Join(t, w.ada, w.acme, w.cy)
	w.notes = w.opens(t, w.acme.Membership.MemberId)
	w.withBob, w.withCy, w.withBoth = w.opens(t, w.bobMember.Id), w.opens(t, w.cyMember.Id), w.opens(t, w.bobMember.Id, w.cyMember.Id)
	w.names = map[uuid.UUID]string{w.notes.Id: "notes", w.withBob.Id: "bob", w.withCy.Id: "cy", w.withBoth.Id: "both"}
	for i, conversation := range []openapi.Conversation{w.notes, w.withBob, w.withCy, w.withBoth} {
		begun(t, d, conversation.Id, time.Hour-time.Duration(i)*time.Minute)
	}
	return w
}

// opens opens the direct message of ada with the given members.
func (w directs) opens(t *testing.T, members ...uuid.UUID) openapi.Conversation {
	t.Helper()
	conversation, _, err := open(t, w.Domain, w.ada.Principal(), w.acme, members...)
	if err != nil {
		t.Fatal(err)
	}
	return conversation
}

func (w directs) replies(t *testing.T, who *apptest.Person, root openapi.Message, text string, also bool) openapi.Message {
	t.Helper()
	reply, _, err := w.Chat.CreateReply(t.Context(), who.Principal(), w.acme.Id, root.ConversationId, root.Id,
		openapi.ReplyCreate{ClientId: uuid.New(), Body: text, AlsoInConversation: &also})
	if err != nil {
		t.Fatalf("%s replies %q: %v", who.Name, text, err)
	}
	return reply
}

func (w directs) deletes(t *testing.T, who *apptest.Person, message openapi.Message) {
	t.Helper()
	if err := w.Chat.DeleteMessage(t.Context(), who.Principal(), w.acme.Id, message.ConversationId, message.Id); err != nil {
		t.Fatalf("%s deletes %q: %v", who.Name, message.Body, err)
	}
}

func TestDirectMessagesComeWithWhatWasSaidLast(t *testing.T) {
	t.Parallel()
	w := newDirects(t)
	all := func() []openapi.DirectConversationEntry { return directPages(t, w.Domain, w.ada, w.acme, 0, nil) }

	// Without a message, a conversation stands at the time it was created.
	wantDirects(t, "without messages", all(), w.names, "both: -", "cy: -", "bob: -", "notes: -")

	first := w.Say(t, w.ada, w.acme, w.notes.Id, "a note")
	root := w.Say(t, w.bob, w.acme, w.withBob.Id, "hello")
	w.Say(t, w.ada, w.acme, w.MainChannel(t, w.ada, w.acme).Id, "in a channel")
	wantDirects(t, "with messages", all(), w.names, "bob: hello", "notes: a note", "both: -", "cy: -")

	// A reply counts if it was also sent to the conversation, and then has its place there.
	w.Say(t, w.cy, w.acme, w.withBoth.Id, "to both")
	w.replies(t, w.ada, root, "only in the thread", false)
	wantDirects(t, "after a reply in the thread", all(), w.names, "both: to both", "bob: hello", "notes: a note", "cy: -")
	also := w.replies(t, w.ada, root, "for everybody here", true)
	got := all()
	wantDirects(t, "after a reply that was also sent here", got, w.names, "bob: for everybody here", "both: to both", "notes: a note", "cy: -")
	if last := got[0].LastMessage; last.Id != also.Id || last.ConversationPlace == nil || last.Seq != last.ConversationPlace.Seq || last.Seq != 2 {
		t.Errorf("the reply stands at %d, its place is %+v", last.Seq, last.ConversationPlace)
	}

	// An edit moves nothing; a deleted message gives way to the one before it, and the conversation to its time.
	if _, err := w.Chat.UpdateMessage(t.Context(), w.ada.Principal(), w.acme.Id, w.notes.Id, first.Id, openapi.MessageUpdate{Body: "a better note"}); err != nil {
		t.Fatal(err)
	}
	w.deletes(t, w.ada, also)
	wantDirects(t, "after an edit and a deletion", all(), w.names, "both: to both", "bob: hello", "notes: a better note", "cy: -")
	w.deletes(t, w.ada, first)
	wantDirects(t, "after all of them were deleted", all(), w.names, "both: to both", "bob: hello", "cy: -", "notes: -")

	// Muted ones and those with somebody who is gone are in it; nobody has those of others.
	setLevel(t, w.Domain, w.ada, w.acme, w.withBoth.Id, openapi.Muted)
	if err := w.Spaces.RemoveMember(t.Context(), w.ada.Actor, w.acme.Id, w.cyMember.Id, false); err != nil {
		t.Fatal(err)
	}
	wantDirects(t, "with a muted one and somebody who left", all(), w.names, "both: to both", "bob: hello", "cy: -", "notes: -")
	bobs := directPages(t, w.Domain, w.bob, w.acme, 0, nil)
	if len(bobs) != 3 || saidLast(bobs, w.names)[0] != "both: to both" || saidLast(bobs, w.names)[1] != "bob: hello" ||
		w.names[bobs[2].ConversationId] != "" || bobs[2].LastMessage != nil {
		t.Errorf("bob's direct messages = %q, want the two with ada and the one with himself", saidLast(bobs, w.names))
	}
}

func TestTheOneWithABotIsAmongTheDirectMessages(t *testing.T) {
	t.Parallel()
	w := newDirects(t)
	bot, err := w.Spaces.CreateBot(t.Context(), w.ada.Actor, w.acme.Id, openapi.BotCreate{Name: "deploy"})
	if err != nil {
		t.Fatal(err)
	}
	withBot := w.opens(t, bot.Id)
	w.names[withBot.Id] = "deploy"
	if _, _, err := w.Chat.CreateMessage(t.Context(), spaces.Actor{Bot: bot.Id}.Principal(), w.acme.Id, withBot.Id,
		openapi.ConversationMessageCreate{ClientId: uuid.New(), Body: "deployed"}); err != nil {
		t.Fatal(err)
	}
	wantDirects(t, "with a bot", directPages(t, w.Domain, w.ada, w.acme, 0, nil), w.names, "deploy: deployed", "both: -", "cy: -", "bob: -", "notes: -")
}

func TestPagesOfDirectMessagesLeaveNoneOutAndRepeatNone(t *testing.T) {
	t.Parallel()
	w := newDirects(t)
	// Three in which something was said at the same moment, by their IDs, and one in which nothing was said.
	same := []openapi.Message{w.Say(t, w.ada, w.acme, w.notes.Id, "a note"), w.Say(t, w.bob, w.acme, w.withBob.Id, "hello"), w.Say(t, w.cy, w.acme, w.withBoth.Id, "to both")}
	moment := time.Now().Add(-time.Minute)
	for _, message := range same {
		w.SQL(t, "update messages set created_at = $2 where id = $1", message.Id, moment)
	}
	slices.SortFunc(same, func(a, b openapi.Message) int { return slices.Compare(b.ConversationId[:], a.ConversationId[:]) })
	want := []string{}
	for _, message := range same {
		want = append(want, w.names[message.ConversationId]+": "+message.Body)
	}
	want = append(want, "cy: -")
	for _, limit := range []int{0, 1, 2, 3, 4, 5} {
		wantDirects(t, fmt.Sprintf("in pages of %d", limit), directPages(t, w.Domain, w.ada, w.acme, limit, nil), w.names, want...)
	}

	// What is said, or begun, while the pages are being read moves nothing in them; the next reading has it.
	news := func() {
		w.Say(t, w.cy, w.acme, w.withCy.Id, "news")
		w.Say(t, w.ada, w.acme, same[2].ConversationId, "more")
	}
	wantDirects(t, "with news between two pages", directPages(t, w.Domain, w.ada, w.acme, 1, news), w.names, want...)
	wantDirects(t, "read again", directPages(t, w.Domain, w.ada, w.acme, 1, nil), w.names,
		w.names[same[2].ConversationId]+": more", "cy: news", want[0], want[1])

	for _, cursor := range []string{"nonsense", "e30x", "eyJ0IjoiMDAwMC0wMS0wMVQwMDowMDowMFoifQ"} {
		if _, err := w.Chat.ListDirectConversations(t.Context(), w.ada.AccountID, w.acme.Id, &cursor, nil); !apptest.Refused(err, apierror.CodeInvalidRequest, "cursor: invalid") {
			t.Errorf("the cursor %q: %v", cursor, err)
		}
	}
}

// What retention has removed no longer shows, also where a placeholder stays for the sake of its thread.
func TestDirectMessagesDoNotShowWhatRetentionRemoved(t *testing.T) {
	t.Parallel()
	w := newDirects(t)
	for _, conversation := range []openapi.Conversation{w.notes, w.withBob, w.withCy, w.withBoth} {
		begun(t, w.Domain, conversation.Id, 60*day)
	}
	root := w.Say(t, w.bob, w.acme, w.withBob.Id, "an old question")
	w.replies(t, w.ada, root, "a new answer", false)
	old := w.Say(t, w.cy, w.acme, w.withCy.Id, "old")
	kept := w.Say(t, w.cy, w.acme, w.withBoth.Id, "kept")
	saidBefore(t, w.Domain, 40*day, root, old)
	saidBefore(t, w.Domain, 20*day, kept)
	keeps(t, w.Domain, w.acme, 0, 30)
	expires(t, w.Domain, w.acme)

	if got := history(t, w.Domain, w.ada, w.acme, w.withBob.Id); !slices.Equal(got, []string{"-"}) {
		t.Fatalf("the history with bob = %q, want a placeholder", got)
	}
	got := directPages(t, w.Domain, w.ada, w.acme, 0, nil)
	if lines := saidLast(got, w.names); len(lines) != 4 || lines[0] != "both: kept" {
		t.Errorf("the direct messages = %q, want the one that kept its message first", lines)
	}
	for _, entry := range got[1:] {
		if entry.LastMessage != nil {
			t.Errorf("%s still shows %q", w.names[entry.ConversationId], entry.LastMessage.Body)
		}
	}
}

// A guest has their own, and of somebody a message names only what they see otherwise as well.
func TestAGuestHasTheirDirectMessages(t *testing.T) {
	t.Parallel()
	w := newDirects(t)
	gil := w.Person(t, "gil")
	plans := w.Channel(t, w.ada, w.acme, "plans")
	address, role := "gil@example.com", openapi.InvitedRoleGuest
	invitation, err := w.Spaces.CreateInvitation(t.Context(), w.ada.Actor, w.acme.Id, openapi.InvitationCreate{
		Kind: openapi.Email, Email: &address, Role: &role, ChannelIds: &[]uuid.UUID{plans.Id},
	})
	if err != nil {
		t.Fatal(err)
	}
	accepted, _, err := w.Spaces.AcceptAccountInvitation(t.Context(), gil.Actor, invitation.Id)
	if err != nil {
		t.Fatal(err)
	}
	withGil := w.opens(t, accepted.Member.Id)
	w.names[withGil.Id] = "gil"
	w.Say(t, w.ada, w.acme, w.withBob.Id, "not for gil")
	w.Say(t, w.ada, w.acme, withGil.Id, "ask "+at(w.bobMember))

	got := directPages(t, w.Domain, gil, w.acme, 0, nil)
	if len(got) != 2 || got[0].ConversationId != withGil.Id || got[0].LastMessage == nil || got[1].LastMessage != nil {
		t.Fatalf("gil's direct messages = %q, want the one with ada and the one with himself", saidLast(got, w.names))
	}
	if mentions := got[0].LastMessage.Mentions; len(mentions) != 0 {
		t.Errorf("gil learns whom the message names: %+v", mentions)
	}
}
