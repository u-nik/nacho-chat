//go:build integration

package chat_test

import (
	"fmt"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
)

// What counts as unread (docs/specification.md 3.13): in a conversation, and added up per space. The routes that set and
// read it have their tests in internal/api.

// membership is what a conversation says about the reading of who.
func membership(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation uuid.UUID) openapi.ConversationMembership {
	t.Helper()
	got := d.Conversation(t, who, space, conversation)
	if got.Membership == nil {
		t.Fatalf("%s is no member of %s", who.Name, got.Name)
	}
	return *got.Membership
}

// read notes that who has read a conversation up to seq.
func read(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation uuid.UUID, seq int64) openapi.ReadState {
	t.Helper()
	state, err := d.Chat.SetReadState(t.Context(), who.Principal(), space.Id, conversation, openapi.ReadStateUpdate{LastReadSeq: seq})
	if err != nil {
		t.Fatalf("%s reads up to %d: %v", who.Name, seq, err)
	}
	return state
}

// unread returns the counts of who by space.
func unread(t *testing.T, d *apptest.Domain, who *apptest.Person) map[uuid.UUID]openapi.UnreadCount {
	t.Helper()
	counts, err := d.Chat.Unread(t.Context(), who.Principal())
	if err != nil {
		t.Fatalf("unread of %s: %v", who.Name, err)
	}
	found := map[uuid.UUID]openapi.UnreadCount{}
	for _, entry := range counts.Spaces {
		if _, twice := found[entry.SpaceId]; twice {
			t.Errorf("space %s is counted twice", entry.SpaceId)
		}
		found[entry.SpaceId] = entry
	}
	return found
}

func mention(member uuid.UUID) string { return "<@" + member.String() + ">" }

func TestTheReadStateBelongsToTheMember(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	town := d.Channel(t, ada, acme, "town")
	for i := 1; i <= 3; i++ {
		d.Say(t, ada, acme, general.Id, fmt.Sprintf("m%d", i))
	}

	// Whoever says something has read up to there; everybody else has that much to read.
	if got := membership(t, d, ada, acme, general.Id); got.LastReadSeq != 3 || got.UnreadCount != 0 {
		t.Errorf("the one who spoke = %+v", got)
	}
	if got := membership(t, d, bob, acme, general.Id); got.LastReadSeq != 0 || got.UnreadCount != 3 {
		t.Errorf("the one who listened = %+v", got)
	}
	if got := read(t, d, bob, acme, general.Id, 2); got.LastReadSeq != 2 || got.UnreadCount != 1 {
		t.Errorf("after reading two = %+v", got)
	}
	if got := membership(t, d, bob, acme, general.Id); got.LastReadSeq != 2 || got.UnreadCount != 1 {
		t.Errorf("stored after reading two = %+v", got)
	}
	if got := membership(t, d, ada, acme, general.Id); got.LastReadSeq != 3 {
		t.Errorf("bob reading moved the read state of ada to %d", got.LastReadSeq)
	}
	// Marking as unread is going back, down to the beginning.
	if got := read(t, d, bob, acme, general.Id, 0); got.LastReadSeq != 0 || got.UnreadCount != 3 {
		t.Errorf("after marking everything unread = %+v", got)
	}
	if got := read(t, d, bob, acme, general.Id, 3); got.UnreadCount != 0 {
		t.Errorf("after reading everything = %+v", got)
	}

	// Nobody has read what was not said yet, and a channel one has not joined has no read state.
	refused := func(conversation uuid.UUID, seq int64) error {
		_, err := d.Chat.SetReadState(t.Context(), bob.Principal(), acme.Id, conversation, openapi.ReadStateUpdate{LastReadSeq: seq})
		return err
	}
	for _, seq := range []int64{4, -1} {
		if err := refused(general.Id, seq); !apptest.Refused(err, apierror.CodeInvalidRequest, "lastReadSeq: invalid") {
			t.Errorf("read up to %d: %v", seq, err)
		}
	}
	if err := refused(town.Id, 0); !apptest.Refused(err, apierror.CodeForbidden) {
		t.Errorf("read state in a channel not joined: %v", err)
	}
	if got := membership(t, d, bob, acme, general.Id); got.LastReadSeq != 3 {
		t.Errorf("refused changes moved the read state to %d", got.LastReadSeq)
	}

	// A deleted message was a message: it does not come back as unread, and the count does not shrink.
	said := d.Say(t, ada, acme, general.Id, "m4")
	if err := d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, general.Id, said.Id); err != nil {
		t.Fatal(err)
	}
	if got := membership(t, d, bob, acme, general.Id); got.UnreadCount != 1 {
		t.Errorf("unread after the only new message was deleted = %d, want 1: the place is still there", got.UnreadCount)
	}
}

// The counts per space add up what is unread in the conversations one belongs to.
func TestUnreadMessagesAddUpPerSpace(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy")
	acme, globex := d.Space(t, ada, "acme"), d.Space(t, bob, "globex")
	bobMember := d.Join(t, ada, acme, bob)
	d.Join(t, bob, globex, cy)
	general, town := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "town")
	expect := func(when string, who *apptest.Person, want map[uuid.UUID]int64) {
		t.Helper()
		got := unread(t, d, who)
		if len(got) != len(want) {
			t.Errorf("%s, %s has counts for %d spaces, want %d", when, who.Name, len(got), len(want))
		}
		for space, n := range want {
			if count, ok := got[space]; !ok || count.UnreadCount != n {
				t.Errorf("%s, %s has %d unread in %s (counted: %t), want %d", when, who.Name, count.UnreadCount, space, ok, n)
			}
		}
	}

	d.Say(t, ada, acme, general.Id, "ada speaks")
	d.Say(t, bob, acme, general.Id, "bob speaks, so he has read")
	if _, _, err := d.Chat.AddConversationMember(t.Context(), bob.Principal(), acme.Id, town.Id, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	expect("after bob spoke", ada, map[uuid.UUID]int64{acme.Id: 1})
	expect("after bob spoke", bob, map[uuid.UUID]int64{acme.Id: 0, globex.Id: 0})

	// From two conversations.
	d.Say(t, ada, acme, town.Id, "t1")
	d.Say(t, ada, acme, town.Id, "t2")
	d.Say(t, ada, acme, general.Id, "g3")
	expect("after ada spoke", bob, map[uuid.UUID]int64{acme.Id: 3, globex.Id: 0})
	expect("after ada spoke", ada, map[uuid.UUID]int64{acme.Id: 0})
	expect("after ada spoke", cy, map[uuid.UUID]int64{globex.Id: 0})

	// A space one is locked out of counts nothing, and neither does one that is suspended or deleted.
	d.SQL(t, "update spaces set suspended_at = now(), suspension_reason = 'reported' where id = $1", acme.Id)
	expect("while acme is suspended", bob, map[uuid.UUID]int64{globex.Id: 0})
	d.SQL(t, "update spaces set suspended_at = null, suspension_reason = null where id = $1", acme.Id)
	expect("after the suspension", bob, map[uuid.UUID]int64{acme.Id: 3, globex.Id: 0})
	deactivated := openapi.MemberUpdateStatusDeactivated
	if _, err := d.Spaces.UpdateMember(t.Context(), ada.Actor, acme.Id, bobMember.Id, openapi.MemberUpdate{Status: &deactivated}); err != nil {
		t.Fatal(err)
	}
	expect("while deactivated in acme", bob, map[uuid.UUID]int64{globex.Id: 0})
	if _, _, err := d.Spaces.Delete(t.Context(), bob.Actor, globex.Id, openapi.SpaceDeletionRequest{Slug: globex.Slug}); err != nil {
		t.Fatal(err)
	}
	expect("without any space", bob, nil)
}

// A mention counts for whom it names or addresses, while the message is unread for them, and once per message.
func TestMentionsCountForWhoIsMeant(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy")
	acme := d.Space(t, ada, "acme")
	bobMember, cyMember := d.Join(t, ada, acme, bob), d.Join(t, ada, acme, cy)
	general := d.MainChannel(t, ada, acme)
	expect := func(when string, want map[*apptest.Person]int64) {
		t.Helper()
		for who, n := range want {
			if got := membership(t, d, who, acme, general.Id).MentionCount; got != n {
				t.Errorf("%s, %s is mentioned in %d unread messages, want %d", when, who.Name, got, n)
			}
			if got := unread(t, d, who)[acme.Id].MentionCount; got != n {
				t.Errorf("%s, the counter of the space says %d mentions for %s, want %d", when, got, who.Name, n)
			}
		}
	}

	d.Say(t, ada, acme, general.Id, "hi "+mention(bobMember.Id)+" and "+mention(uuid.New())+", again "+mention(bobMember.Id))
	expect("named twice", map[*apptest.Person]int64{ada: 0, bob: 1, cy: 0})
	// Everybody at once, with either word; one's own message never counts.
	all := d.Say(t, bob, acme, general.Id, "lunch <@channel>")
	here := d.Say(t, bob, acme, general.Id, "anyone <@here>?")
	expect("with everybody addressed", map[*apptest.Person]int64{ada: 2, bob: 0, cy: 2})
	// A message that names somebody and everybody counts once.
	d.Say(t, ada, acme, general.Id, mention(cyMember.Id)+" <@channel> standup")
	expect("named and addressed at once", map[*apptest.Person]int64{cy: 3})

	// Reading takes them off the counter, marking unread puts them back.
	if got := read(t, d, cy, acme, general.Id, 3); got.MentionCount != 1 || got.UnreadCount != 1 {
		t.Errorf("after reading up to the third message: %+v", got)
	}
	if got := read(t, d, cy, acme, general.Id, 0); got.MentionCount != 3 {
		t.Errorf("after marking everything unread: %+v", got)
	}

	// An edit can add and take away mentions; a deleted message mentions nobody. Ada has read everything by writing; she
	// looks at it as unread again.
	if got := read(t, d, ada, acme, general.Id, 1); got.MentionCount != 2 {
		t.Fatalf("ada, with everything after her first message unread: %+v", got)
	}
	if _, err := d.Chat.UpdateMessage(t.Context(), bob.Principal(), acme.Id, general.Id, all.Id, openapi.MessageUpdate{Body: "lunch " + mention(cyMember.Id)}); err != nil {
		t.Fatal(err)
	}
	expect("after the edit", map[*apptest.Person]int64{ada: 1, cy: 3})
	if err := d.Chat.DeleteMessage(t.Context(), bob.Principal(), acme.Id, general.Id, here.Id); err != nil {
		t.Fatal(err)
	}
	expect("after the deletion", map[*apptest.Person]int64{ada: 0, cy: 2})
}

// A muted conversation does not count towards what is unread in the space; what mentions the member does.
func TestAMutedConversationDoesNotCountAsUnread(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	one := d.Say(t, ada, acme, general.Id, "one")
	d.Say(t, ada, acme, general.Id, "two "+mention(bobMember.Id))
	// bob follows a thread there with an answer he has not read.
	for _, who := range []*apptest.Person{bob, ada} {
		if _, _, err := d.Chat.CreateReply(t.Context(), who.Principal(), acme.Id, general.Id, one.Id, openapi.ReplyCreate{ClientId: uuid.New(), Body: "an answer"}); err != nil {
			t.Fatal(err)
		}
	}
	level := func(level openapi.NotificationLevel) {
		t.Helper()
		if _, err := d.Chat.SetNotificationLevel(t.Context(), bob.Principal(), acme.Id, general.Id, openapi.NotificationLevelUpdate{Level: level}); err != nil {
			t.Fatal(err)
		}
	}
	expect := func(when string, unreadCount, mentions, threads, muted int64) {
		t.Helper()
		want := openapi.UnreadCount{SpaceId: acme.Id, UnreadCount: unreadCount, MentionCount: mentions, ThreadCount: threads, MutedCount: muted}
		if got := unread(t, d, bob)[acme.Id]; got != want {
			t.Errorf("%s: %+v, want %+v", when, got, want)
		}
	}

	expect("before muting", 2, 1, 1, 0)
	level(openapi.Muted)
	expect("muted", 0, 1, 0, 1)
	// The conversation itself still says how much there is to read.
	if got := membership(t, d, bob, acme, general.Id); got.UnreadCount != 2 || got.MentionCount != 1 || got.NotificationLevel != openapi.Muted {
		t.Errorf("the muted conversation reads %d unread, %d mentions, level %q", got.UnreadCount, got.MentionCount, got.NotificationLevel)
	}
	if got := unread(t, d, ada)[acme.Id]; got.UnreadCount != 0 {
		t.Errorf("ada, who wrote, has %d unread", got.UnreadCount)
	}
	level(openapi.Mentions)
	expect("unmuted", 2, 1, 1, 0)
}

// A reply that was also sent to its conversation counts there like every message: as unread and with whom it mentions.
// Whoever writes it in the thread has not read the conversation by that.
func TestAReplyAlsoSentToTheConversationCountsThere(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	cyMember := d.Join(t, ada, acme, cy)
	general := d.MainChannel(t, ada, acme)
	root := d.Say(t, ada, acme, general.Id, "ideas?")
	reply := func(who *apptest.Person, text string, also bool) openapi.Message {
		t.Helper()
		sent, _, err := d.Chat.CreateReply(t.Context(), who.Principal(), acme.Id, general.Id, root.Id,
			openapi.ReplyCreate{ClientId: uuid.New(), Body: text, AlsoInConversation: &also})
		if err != nil {
			t.Fatalf("%s replies: %v", who.Name, err)
		}
		return sent
	}
	edit := func(message openapi.Message, text string) {
		t.Helper()
		if _, err := d.Chat.UpdateMessage(t.Context(), bob.Principal(), acme.Id, general.Id, message.Id, openapi.MessageUpdate{Body: text}); err != nil {
			t.Fatal(err)
		}
	}
	mentioned := func(when string, want int64) {
		t.Helper()
		if got := membership(t, d, cy, acme, general.Id).MentionCount; got != want {
			t.Errorf("%s, the channel counts %d mentions for cy, want %d", when, got, want)
		}
	}

	// Nothing before it was unread for bob: neither is what he says.
	read(t, d, bob, acme, general.Id, 1)
	first := reply(bob, "one", true)
	if got := membership(t, d, bob, acme, general.Id); got.UnreadCount != 0 || got.LastReadSeq != 2 {
		t.Errorf("bob has read up to %d with %d unread, want 2 and 0", got.LastReadSeq, got.UnreadCount)
	}
	// cy has read nothing, and replying in the thread does not change that.
	reply(cy, "two", true)
	if got := membership(t, d, cy, acme, general.Id); got.UnreadCount != 3 || got.LastReadSeq != 0 {
		t.Errorf("cy has read up to %d with %d unread, want 0 and 3", got.LastReadSeq, got.UnreadCount)
	}

	edit(first, "one for "+mention(cyMember.Id))
	mentioned("after the edit names cy", 1)
	reply(bob, mention(cyMember.Id)+" and "+mention(cyMember.Id), true)
	mentioned("after a reply that names cy twice", 2)
	if got := unread(t, d, cy)[acme.Id]; got.MentionCount != 2 {
		t.Errorf("the space counts %d mentions for cy, want 2", got.MentionCount)
	}
	reply(bob, mention(cyMember.Id)+" only here", false)
	mentioned("after a mention in the thread alone", 2)
	read(t, d, cy, acme, general.Id, 2)
	mentioned("after reading up to the first", 1)
	edit(first, "one")
	read(t, d, cy, acme, general.Id, 0)
	mentioned("after the first mention was taken back", 1)
}
