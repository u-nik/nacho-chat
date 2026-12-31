//go:build integration

package chat_test

import (
	"fmt"
	"maps"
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

// Whom a word of a message notifies (docs/specification.md 3.14). Which words a message says is tested without a
// database (keywords_test.go), the routes in internal/api.

// listen makes these the words who listens for in a space.
func listen(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, keywords ...string) {
	t.Helper()
	list, err := d.Chat.GetKeywords(t.Context(), who.AccountID, space.Id)
	if err != nil {
		t.Fatalf("keywords of %s: %v", who.Name, err)
	}
	if _, err := d.Chat.PutKeywords(t.Context(), who.AccountID, space.Id, &list.Etag, openapi.KeywordListUpdate{Keywords: append([]string{}, keywords...)}); err != nil {
		t.Fatalf("%s listens for %q: %v", who.Name, keywords, err)
	}
}

// notifiesInPages is notifies with pageSize members at a time.
func notifiesInPages(t *testing.T, d *apptest.Domain, space openapi.Space, message openapi.Message, pageSize int32) {
	t.Helper()
	job := &river.Job[chat.NotifyArgs]{Args: chat.NotifyArgs{SpaceID: space.Id, MessageID: message.Id}}
	if err := chat.NewNotifyWorker(d.Chat, d.Presence, true).WithPageSize(pageSize).Work(t.Context(), job); err != nil {
		t.Fatalf("notify: %v", err)
	}
}

// says lets who write a message and works out whom it concerns.
func says(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation uuid.UUID, text string) openapi.Message {
	t.Helper()
	said := d.Say(t, who, space, conversation, text)
	notifies(t, d, space, said)
	return said
}

// replies is says for a reply; also sends it to the conversation as well.
func replies(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation, root uuid.UUID, text string, also bool) openapi.Message {
	t.Helper()
	reply, _, err := d.Chat.CreateReply(t.Context(), who.Principal(), space.Id, conversation, root,
		openapi.ReplyCreate{ClientId: uuid.New(), Body: text, AlsoInConversation: &also})
	if err != nil {
		t.Fatalf("%s replies: %v", who.Name, err)
	}
	notifies(t, d, space, reply)
	return reply
}

// edits gives a message of who one text after the other and returns it as the last one left it.
func edits(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, message openapi.Message, texts ...string) openapi.Message {
	t.Helper()
	for _, text := range texts {
		edited, err := d.Chat.UpdateMessage(t.Context(), who.Principal(), space.Id, message.ConversationId, message.Id, openapi.MessageUpdate{Body: text})
		if err != nil {
			t.Fatalf("%s edits %q to %q: %v", who.Name, message.Body, text, err)
		}
		message = edited
	}
	return message
}

// hears checks what who was told about and has not read: the reason by message.
func hears(t *testing.T, d *apptest.Domain, about string, who *apptest.Person, want map[uuid.UUID]openapi.NotificationKind) {
	t.Helper()
	got := map[uuid.UUID]openapi.NotificationKind{}
	for _, ref := range told(t, d, who) {
		got[ref.MessageId] = ref.Kind
	}
	if !maps.Equal(got, want) {
		t.Errorf("%s: %s was told %v, want %v", about, who.Name, got, want)
	}
}

type reasons = map[uuid.UUID]openapi.NotificationKind

// titled checks the title of the notification who got about a message; empty for none.
func titled(t *testing.T, d *apptest.Domain, about string, who *apptest.Person, space openapi.Space, message uuid.UUID, language, want string) {
	t.Helper()
	note, err := d.Chat.GetNotification(t.Context(), who.Principal(), space.Id, message, language)
	if want == "" {
		if !apptest.Refused(err, apierror.CodeNotFound) {
			t.Errorf("%s: %s sees %+v, %v, want no notification", about, who.Name, note, err)
		}
		return
	}
	if err != nil || note.Title != want {
		t.Errorf("%s: %s sees %q, %v, want %q", about, who.Name, note.Title, err, want)
	}
}

func TestAWordNotifiesWhoListensForIt(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy, dan := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy"), d.Person(t, "dan")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob).Id
	d.Join(t, ada, acme, cy)
	d.Join(t, ada, acme, dan)
	general, finance := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "finance")
	listen(t, d, ada, acme, "invoice")
	listen(t, d, bob, acme, "Invoice", "release notes")
	listen(t, d, dan, acme, "release notes")

	bill := says(t, d, ada, acme, general.Id, "The INVOICE is here")
	notes := says(t, d, ada, acme, general.Id, "The release\nnotes, and an invoice")
	says(t, d, ada, acme, general.Id, "Invoices and `invoice`, https://example.com/invoice")
	// Bob does not belong to the channel, though it is public.
	says(t, d, ada, acme, finance.Id, "an invoice")
	hears(t, d, "words in a channel", bob, reasons{bill.Id: openapi.NotificationKindKeyword, notes.Id: openapi.NotificationKindKeyword})
	hears(t, d, "words in a channel", dan, reasons{notes.Id: openapi.NotificationKindKeyword})
	hears(t, d, "without a word", cy, reasons{})
	hears(t, d, "own messages", ada, reasons{})
	// The notification names the word as its member typed it, the first the message says.
	titled(t, d, "a word", bob, acme, bill.Id, "en", "Ada in #general (Acme): Invoice")
	titled(t, d, "two words", bob, acme, notes.Id, "de", "Ada in #general (Acme): release notes")

	// It is no mention: neither the conversation nor the space counts one.
	if got := membership(t, d, bob, acme, general.Id); got.MentionCount != 0 || got.UnreadCount != 3 {
		t.Errorf("bob has %d unread mentions and %d unread messages, want 0 and 3", got.MentionCount, got.UnreadCount)
	}
	if got := unread(t, d, bob)[acme.Id]; got.MentionCount != 0 {
		t.Errorf("the space counts %d mentions for bob", got.MentionCount)
	}
	// Read is read.
	read(t, d, bob, acme, general.Id, notes.Seq)
	hears(t, d, "after reading", bob, reasons{})

	// Each message notifies once, for the first reason there is.
	named := says(t, d, ada, acme, general.Id, mention(bobMember)+" an invoice")
	everyone := says(t, d, ada, acme, general.Id, "<@channel> an invoice")
	setLevel(t, d, bob, acme, general.Id, openapi.All)
	loud := says(t, d, ada, acme, general.Id, "one more invoice")
	plain := says(t, d, ada, acme, general.Id, "nothing special")
	want := reasons{
		named.Id: openapi.NotificationKindMention, everyone.Id: openapi.NotificationKindMention,
		loud.Id: openapi.NotificationKindKeyword, plain.Id: openapi.NotificationKindMessage,
	}
	hears(t, d, "the order of the reasons", bob, want)
	titled(t, d, "named", bob, acme, named.Id, "en", "Ada in #general (Acme)")
	if n := d.Count(t, "select count(*) from notifications where member_id = $1 and message_id = $2", bobMember, named.Id); n != 1 {
		t.Errorf("%d notifications for one message", n)
	}

	// Nothing is written for those who asked for nothing, and nothing changes for messages from before.
	listen(t, d, cy, acme, "invoice")
	hears(t, d, "a word chosen later", cy, reasons{everyone.Id: openapi.NotificationKindMention})
	listen(t, d, bob, acme)
	hears(t, d, "a word given up later", bob, want)
	says(t, d, ada, acme, finance.Id, "the last invoice")
	later := says(t, d, ada, acme, general.Id, "the very last invoice")
	hears(t, d, "a word given up", bob, reasons{
		named.Id: openapi.NotificationKindMention, everyone.Id: openapi.NotificationKindMention,
		loud.Id: openapi.NotificationKindKeyword, plain.Id: openapi.NotificationKindMessage, later.Id: openapi.NotificationKindMessage,
	})
}

func TestAWordObeysTheLevelOfTheConversation(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob).Id
	general := d.MainChannel(t, ada, acme)
	direct, _, err := open(t, d, ada.Principal(), acme, bobMember)
	if err != nil {
		t.Fatal(err)
	}
	listen(t, d, bob, acme, "invoice")

	setLevel(t, d, bob, acme, general.Id, openapi.Muted)
	says(t, d, ada, acme, general.Id, "an invoice")
	hears(t, d, "muted", bob, reasons{})
	setLevel(t, d, bob, acme, general.Id, openapi.Mentions)
	heard := says(t, d, ada, acme, general.Id, "an invoice")
	hears(t, d, "mentions only", bob, reasons{heard.Id: openapi.NotificationKindKeyword})

	// A direct message stays one, as long as bob hears everything there.
	private := says(t, d, ada, acme, direct.Id, "an invoice")
	setLevel(t, d, bob, acme, direct.Id, openapi.Mentions)
	turnedDown := says(t, d, ada, acme, direct.Id, "another invoice")
	says(t, d, ada, acme, direct.Id, "never mind")
	hears(t, d, "in a direct message", bob, reasons{
		heard.Id: openapi.NotificationKindKeyword, private.Id: openapi.NotificationKindDirect, turnedDown.Id: openapi.NotificationKindKeyword,
	})
	titled(t, d, "in a direct message", bob, acme, turnedDown.Id, "en", "Ada (Acme): invoice")
}

func TestAWordInAReplyReachesWhoDoesNotFollowItsThread(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	d.Join(t, ada, acme, cy)
	general := d.MainChannel(t, ada, acme)
	root := d.Say(t, ada, acme, general.Id, "what about the numbers?")
	listen(t, d, bob, acme, "invoice")
	listen(t, d, cy, acme, "invoice")
	if _, err := d.Chat.FollowThread(t.Context(), cy.Principal(), acme.Id, general.Id, root.Id); err != nil {
		t.Fatal(err)
	}

	reply := replies(t, d, ada, acme, general.Id, root.Id, "see the invoice", false)
	hears(t, d, "a reply", bob, reasons{reply.Id: openapi.NotificationKindKeyword})
	hears(t, d, "a reply in a followed thread", cy, reasons{reply.Id: openapi.NotificationKindThread})
	titled(t, d, "a reply", bob, acme, reply.Id, "en", "Ada in a thread in #general (Acme): invoice")
	thread, err := d.Chat.GetThread(t.Context(), bob.Principal(), acme.Id, general.Id, root.Id)
	if err != nil || thread.Following || thread.NoticeSeq == nil || *thread.NoticeSeq != reply.Seq {
		t.Fatalf("the thread for bob: %+v, %v", thread, err)
	}
	// Reading the thread settles it; bob still does not follow.
	thread, err = d.Chat.SetThreadReadState(t.Context(), bob.Principal(), acme.Id, general.Id, root.Id, openapi.ReadStateUpdate{LastReadSeq: reply.Seq})
	if err != nil || thread.Following || thread.NoticeSeq != nil {
		t.Errorf("after reading: %+v, %v", thread, err)
	}
	hears(t, d, "after reading the thread", bob, reasons{})

	// A reply that was also sent to the conversation tells everybody once: there it concerns them first.
	both := replies(t, d, ada, acme, general.Id, root.Id, "the invoice, for everybody", true)
	plain := replies(t, d, ada, acme, general.Id, root.Id, "nothing special", true)
	hears(t, d, "a reply also in the conversation", bob, reasons{both.Id: openapi.NotificationKindKeyword})
	hears(t, d, "a reply also in the conversation, followed", cy, reasons{
		reply.Id: openapi.NotificationKindThread, both.Id: openapi.NotificationKindKeyword, plain.Id: openapi.NotificationKindThread,
	})
	if n := d.Count(t, "select count(*) from notifications where message_id = $1", both.Id); n != 2 {
		t.Errorf("%d notifications of a reply that concerns two", n)
	}
}

func TestAnEditTakesBackWhatOnlyAWordGave(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy, eve := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy"), d.Person(t, "eve")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob).Id
	d.Join(t, ada, acme, cy)
	d.Join(t, ada, acme, eve)
	general := d.MainChannel(t, ada, acme)
	listen(t, d, bob, acme, "invoice", "budget")
	listen(t, d, cy, acme, "invoice")
	setLevel(t, d, cy, acme, general.Id, openapi.All)

	said := says(t, d, ada, acme, general.Id, "an invoice")
	edits(t, d, ada, acme, said, "the invoice, corrected")
	hears(t, d, "an edit that leaves the word", bob, reasons{said.Id: openapi.NotificationKindKeyword})
	// Another word of bob's gives the reason now, and the title follows.
	edits(t, d, ada, acme, said, "the budget")
	hears(t, d, "an edit to another word", bob, reasons{said.Id: openapi.NotificationKindKeyword})
	titled(t, d, "an edit to another word", bob, acme, said.Id, "en", "Ada in #general (Acme): budget")
	// Cy listens for no word of it any more, and still wants to hear everything.
	hears(t, d, "an edit to another word", cy, reasons{said.Id: openapi.NotificationKindMessage})
	titled(t, d, "an edit to another word", cy, acme, said.Id, "en", "Ada in #general (Acme)")
	edits(t, d, ada, acme, said, "nothing")
	hears(t, d, "an edit that takes out the word", bob, reasons{})
	titled(t, d, "an edit that takes out the word", bob, acme, said.Id, "en", "")

	// A word that an edit adds notifies nobody.
	edits(t, d, ada, acme, said, "an invoice after all")
	notifies(t, d, acme, d.Say(t, ada, acme, general.Id, "unrelated"))
	hears(t, d, "an edit that adds a word", bob, reasons{})
	read(t, d, cy, acme, general.Id, d.Conversation(t, ada, acme, general.Id).LastSeq)

	// A mention the edit takes out leaves the word behind, and the other way round.
	named := says(t, d, ada, acme, general.Id, mention(bobMember)+" the invoice")
	hears(t, d, "named", bob, reasons{named.Id: openapi.NotificationKindMention})
	edits(t, d, ada, acme, named, "the invoice")
	hears(t, d, "a mention taken out", bob, reasons{named.Id: openapi.NotificationKindKeyword})
	titled(t, d, "a mention taken out", bob, acme, named.Id, "en", "Ada in #general (Acme): invoice")
	edits(t, d, ada, acme, named, mention(bobMember)+" have a look")
	hears(t, d, "a word taken out and a mention put in", bob, reasons{named.Id: openapi.NotificationKindMention})
	titled(t, d, "a word taken out and a mention put in", bob, acme, named.Id, "en", "Ada in #general (Acme)")

	// In a thread the word stands behind following it.
	root := d.Say(t, ada, acme, general.Id, "what now?")
	reply := replies(t, d, ada, acme, general.Id, root.Id, "an invoice", false)
	stays := replies(t, d, ada, acme, general.Id, root.Id, "another invoice", false)
	edits(t, d, ada, acme, reply, "nothing")
	hears(t, d, "a reply without its word", bob, reasons{named.Id: openapi.NotificationKindMention, stays.Id: openapi.NotificationKindKeyword})
	if _, err := d.Chat.FollowThread(t.Context(), cy.Principal(), acme.Id, general.Id, root.Id); err != nil {
		t.Fatal(err)
	}
	hears(t, d, "nobody else", eve, reasons{})
	if n := d.Count(t, "select count(*) from notifications where (kind = 'keyword') <> (keyword is not null)"); n != 0 {
		t.Errorf("%d notifications name a word without being about one, or the other way round", n)
	}
}

// An edit touches only what it changes: the words still in the text keep what they gave, whatever the list holds by now.
func TestAnEditLeavesWhatAWordStillGives(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob).Id
	general := d.MainChannel(t, ada, acme)
	version := func(message uuid.UUID) int {
		return d.Count(t, "select xmin::text::int from notifications where message_id = $1", message)
	}
	listen(t, d, bob, acme, "Invoice", "budget")

	said := says(t, d, ada, acme, general.Id, "the invoce, sorry: invoice")
	before := version(said.Id)
	listen(t, d, bob, acme, "budget")
	edits(t, d, ada, acme, said, "the invoice")
	hears(t, d, "an edit after the word was given up", bob, reasons{said.Id: openapi.NotificationKindKeyword})
	titled(t, d, "an edit after the word was given up", bob, acme, said.Id, "en", "Ada in #general (Acme): Invoice")
	if after := version(said.Id); after != before {
		t.Error("an edit that leaves the word wrote the notification again")
	}
	// Also a word that comes earlier in the text now changes nothing about it.
	edits(t, d, ada, acme, said, "budget and invoice")
	titled(t, d, "an edit that adds another word", bob, acme, said.Id, "en", "Ada in #general (Acme): Invoice")
	edits(t, d, ada, acme, said, "nothing")
	hears(t, d, "an edit without the word given up", bob, reasons{})

	// Whoever the edit names has a mention from then on, and is not told a second time.
	named := says(t, d, ada, acme, general.Id, "the budget")
	hears(t, d, "a word", bob, reasons{named.Id: openapi.NotificationKindKeyword})
	edits(t, d, ada, acme, named, mention(bobMember)+" the budget")
	hears(t, d, "a word and a mention put in", bob, reasons{named.Id: openapi.NotificationKindMention})
	titled(t, d, "a word and a mention put in", bob, acme, named.Id, "en", "Ada in #general (Acme)")
	edits(t, d, ada, acme, named, "nothing")

	// @here did not reach bob, who is not connected, and neither does @channel once an edit adds it: with the word goes
	// the notification.
	for before, after := range map[string]string{"<@here> the budget": "<@here> nothing", "the budget": "<@channel> nothing"} {
		addressed := says(t, d, ada, acme, general.Id, before)
		hears(t, d, before, bob, reasons{addressed.Id: openapi.NotificationKindKeyword})
		edits(t, d, ada, acme, addressed, after)
		hears(t, d, after, bob, reasons{})
	}
}

func TestAWordReachesOnlyWhoBelongsThere(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy")
	acme, globex := d.Space(t, ada, "acme"), d.Space(t, bob, "globex")
	bobMember, cyMember := d.Join(t, ada, acme, bob).Id, d.Join(t, ada, acme, cy).Id
	general := d.MainChannel(t, ada, acme)
	// Bob listens in his own space alone: the words of one space say nothing about another.
	listen(t, d, bob, globex, "invoice")
	listen(t, d, cy, acme, "invoice")
	says(t, d, ada, acme, general.Id, "an invoice")
	hears(t, d, "a word of another space", bob, reasons{})
	if list, err := d.Chat.GetKeywords(t.Context(), bob.AccountID, acme.Id); err != nil || len(list.Keywords) != 0 {
		t.Errorf("bob listens in acme for %q, %v", list.Keywords, err)
	}

	// Whoever is deactivated hears nothing and keeps the words; whoever leaves a channel hears nothing from there.
	status := openapi.MemberUpdateStatusDeactivated
	if _, err := d.Spaces.UpdateMember(t.Context(), ada.Actor, acme.Id, cyMember, openapi.MemberUpdate{Status: &status}); err != nil {
		t.Fatal(err)
	}
	away := says(t, d, ada, acme, general.Id, "an invoice while cy is deactivated")
	status = openapi.MemberUpdateStatusActive
	if _, err := d.Spaces.UpdateMember(t.Context(), ada.Actor, acme.Id, cyMember, openapi.MemberUpdate{Status: &status}); err != nil {
		t.Fatal(err)
	}
	if n := d.Count(t, "select count(*) from notifications where message_id = $1", away.Id); n != 0 {
		t.Errorf("%d notifications for a deactivated member", n)
	}
	if list, err := d.Chat.GetKeywords(t.Context(), cy.AccountID, acme.Id); err != nil || len(list.Keywords) != 1 {
		t.Errorf("after being deactivated cy listens for %q, %v", list.Keywords, err)
	}
	town := d.Channel(t, ada, acme, "town")
	if _, _, err := d.Chat.AddConversationMember(t.Context(), cy.Principal(), acme.Id, town.Id, cyMember); err != nil {
		t.Fatal(err)
	}
	if err := d.Chat.RemoveConversationMember(t.Context(), cy.Principal(), acme.Id, town.Id, cyMember); err != nil {
		t.Fatal(err)
	}
	left := says(t, d, ada, acme, town.Id, "an invoice in a channel cy left")
	if n := d.Count(t, "select count(*) from notifications where message_id = $1", left.Id); n != 0 {
		t.Errorf("%d notifications in a channel nobody else belongs to", n)
	}

	// Leaving the space takes the words along, and only those of this space.
	listen(t, d, bob, acme, "invoice")
	for _, leaving := range []struct {
		who    *apptest.Person
		member uuid.UUID
	}{{bob, bobMember}, {cy, cyMember}} {
		if err := d.Spaces.RemoveMember(t.Context(), leaving.who.Actor, acme.Id, leaving.member, false); err != nil {
			t.Fatal(err)
		}
		if n := d.Count(t, "select count(*) from notification_keywords where member_id = $1", leaving.member); n != 0 {
			t.Errorf("%s left and keeps %d keywords", leaving.who.Name, n)
		}
	}
	if list, err := d.Chat.GetKeywords(t.Context(), bob.AccountID, globex.Id); err != nil || len(list.Keywords) != 1 {
		t.Errorf("bob listens in globex for %q, %v", list.Keywords, err)
	}
	if _, err := d.Chat.GetKeywords(t.Context(), cy.AccountID, acme.Id); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("cy asks for keywords after leaving: %v", err)
	}
	says(t, d, ada, acme, general.Id, "an invoice for nobody")
	hears(t, d, "after leaving", bob, reasons{})
}

// Two queries find whom a message concerns, a page at a time: nobody is left out between them, and nobody told twice.
func TestWordsAndOtherReasonsShareThePages(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	const readers = 14
	people := make([]*apptest.Person, readers)
	for i := range people {
		people[i] = d.Person(t, fmt.Sprintf("reader%02d", i))
		d.Join(t, ada, acme, people[i])
		if i%2 == 0 {
			setLevel(t, d, people[i], acme, general.Id, openapi.All)
		}
		if i%3 == 0 {
			listen(t, d, people[i], acme, "invoice")
		}
	}
	for _, size := range []int32{1, 2, 3, 100} {
		said := d.Say(t, ada, acme, general.Id, fmt.Sprintf("an invoice in pages of %d", size))
		notifiesInPages(t, d, acme, said, size)
		for i, who := range people {
			want := openapi.NotificationKind("")
			switch {
			case i%3 == 0:
				want = openapi.NotificationKindKeyword
			case i%2 == 0:
				want = openapi.NotificationKindMessage
			}
			var got openapi.NotificationKind
			for _, ref := range told(t, d, who) {
				if ref.MessageId == said.Id {
					got = ref.Kind
				}
			}
			if got != want {
				t.Errorf("pages of %d: %s was told %q, want %q", size, who.Name, got, want)
			}
		}
	}
}

// 10,000 members with 20 keywords each: what a message costs depends on what it says and on who listens for that, and
// the job stays far within its time.
func TestTheJobKeepsItsTimeWithManyKeywords(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	const members = 10_000
	d.SQL(t, `insert into accounts (id, email, name) select md5('many' || i)::uuid, 'many' || i || '@example.com', 'Many ' || i from generate_series(1, $1::int) i`, members)
	d.SQL(t, `insert into memberships (space_id, id, account_id, role, status)
	          select $1, md5('member' || i)::uuid, md5('many' || i)::uuid, 'member', 'active' from generate_series(1, $2::int) i`, acme.Id, members)
	d.SQL(t, `insert into conversation_members (space_id, conversation_id, member_id)
	          select $1, $2, md5('member' || i)::uuid from generate_series(1, $3::int) i`, acme.Id, general.Id, members)
	// Everybody listens for "everywhere", and each for 19 words that few others share.
	d.SQL(t, `insert into notification_keywords (space_id, member_id, normalized, keyword, position)
	          select $1, md5('member' || i)::uuid, w, w, n
	          from generate_series(1, $2::int) i, generate_series(0, 19) n,
	               lateral (select case when n = 0 then 'everywhere' else 'word' || n || 'x' || i % 5000 end as w) words`, acme.Id, members)
	d.SQL(t, "analyze")
	listen(t, d, bob, acme, "invoice")

	long := strings.Repeat("lorem ipsum dolor sit amet ", 300) + "invoice"
	for _, tc := range []struct {
		name, text string
		concerns   int
		within     time.Duration
	}{
		{"a word of one member", "an invoice", 1, 5 * time.Second},
		{"a long message", long, 1, 5 * time.Second},
		{"a word of a few members", "about word7x42 and word8x42", 2, 5 * time.Second},
		{"a word of everybody", "it is everywhere", members, 60 * time.Second},
	} {
		said := d.Say(t, ada, acme, general.Id, tc.text)
		start := time.Now()
		notifies(t, d, acme, said)
		took := time.Since(start)
		t.Logf("%s: %v", tc.name, took)
		if n := d.Count(t, "select count(*) from notifications where message_id = $1", said.Id); n != tc.concerns {
			t.Errorf("%s concerns %d members, want %d", tc.name, n, tc.concerns)
		}
		if took > tc.within {
			t.Errorf("%s took %v, want at most %v", tc.name, took, tc.within)
		}
		// An edit settles it within the request, whether it leaves the word or takes it out.
		for _, edit := range []struct {
			text string
			left int
		}{{tc.text + ", really", tc.concerns}, {"nothing of that", 0}} {
			start = time.Now()
			edits(t, d, ada, acme, said, edit.text)
			took = time.Since(start)
			t.Logf("%s, edited: %v", tc.name, took)
			if n := d.Count(t, "select count(*) from notifications where message_id = $1", said.Id); n != edit.left || took > 5*time.Second {
				t.Errorf("%s: after an edit %d notifications, want %d, in %v", tc.name, n, edit.left, took)
			}
		}
	}
}

// A message that forwards another says what its comment says: the original has notified where it was written
// (docs/specification.md 3.14, 3.32).
func TestAWordInWhatIsForwardedNotifiesNobody(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	general, own := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "finance")
	listen(t, d, bob, acme, "invoice")

	original := says(t, d, ada, acme, own.Id, "the invoice")
	bare := forward(t, d, ada, acme, general.Id, original.Id, "")
	other := forward(t, d, ada, acme, general.Id, original.Id, "have a look")
	commented := forward(t, d, ada, acme, general.Id, original.Id, "an invoice again")
	notifies(t, d, acme, bare, other, commented)
	hears(t, d, "forwarded messages", bob, reasons{commented.Id: openapi.NotificationKindKeyword})
}

// The activity lists a message with a keyword as such, whether or not it has been read, until an edit takes the word
// out. The counter of mentions leaves it out.
func TestTheActivityListsMessagesWithAKeyword(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	listen(t, d, bob, acme, "invoice")

	word := says(t, d, ada, acme, general.Id, "the invoice")
	mention := says(t, d, ada, acme, general.Id, at(bobMember)+" the invoice")
	reply := replies(t, d, ada, acme, general.Id, word.Id, "another invoice", false)
	for i, message := range []openapi.Message{reply, mention, word} {
		ages(t, d, message, time.Duration(i+1)*time.Minute)
	}
	named := "mention " + at(bobMember) + " the invoice"
	wantActivity(t, "bob's activity", activityPages(t, d, bob, acme, activityQuery{}), "keyword another invoice *", named+" *", "keyword the invoice *")
	only := activityQuery{kinds: []openapi.ActivityKind{openapi.ActivityKeyword}}
	wantActivity(t, "messages with a keyword", activityPages(t, d, bob, acme, only), "keyword another invoice *", "keyword the invoice *")
	every := activityQuery{kinds: []openapi.ActivityKind{openapi.ActivityDirect, openapi.ActivityMention, openapi.ActivityThread, openapi.ActivityMessage, openapi.ActivityReaction, openapi.ActivityKeyword}}
	wantActivity(t, "all kinds by name", activityPages(t, d, bob, acme, every), "keyword another invoice *", named+" *", "keyword the invoice *")
	if got := unreadMentions(t, d, bob, acme); got != 1 {
		t.Errorf("bob's counter = %d, want the mention alone", got)
	}

	// Bob does not follow the thread: reading it settles the reply there, and the entry stays.
	reads(t, d, bob, acme, mention)
	wantActivity(t, "after reading the channel", activityPages(t, d, bob, acme, only), "keyword another invoice *", "keyword the invoice")
	if _, err := d.Chat.SetThreadReadState(t.Context(), bob.Principal(), acme.Id, general.Id, word.Id, openapi.ReadStateUpdate{LastReadSeq: reply.Seq}); err != nil {
		t.Fatal(err)
	}
	wantActivity(t, "after reading the thread", activityPages(t, d, bob, acme, only), "keyword another invoice", "keyword the invoice")
	edits(t, d, ada, acme, reply, "another one")
	edits(t, d, ada, acme, word, "the budget")
	wantActivity(t, "after edits that take the word out", activityPages(t, d, bob, acme, activityQuery{}), named)
}
