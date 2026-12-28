//go:build integration

package chat_test

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// What becomes of a draft (docs/specification.md 3.7): whose it is, which of two devices wins, and what it goes with.
// The routes and the event have their tests in internal/api.

func ago(age time.Duration) *int64 {
	ms := age.Milliseconds()
	return &ms
}

// begin saves what who has begun to write, in a conversation or with root in a thread of it.
func begin(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation uuid.UUID, root *uuid.UUID, text string) openapi.Draft {
	t.Helper()
	draft, err := d.Chat.PutDraft(t.Context(), who.AccountID, space.Id, conversation, root, openapi.DraftUpdate{Text: text, Mentions: []openapi.DraftMention{}})
	if err != nil {
		t.Fatalf("%s begins %q: %v", who.Name, text, err)
	}
	return draft
}

// drafts returns the texts who has begun in the space, in the order they were begun.
func drafts(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space) []string {
	t.Helper()
	list, err := d.Chat.ListDrafts(t.Context(), who.AccountID, space.Id, nil, nil)
	if err != nil {
		t.Fatalf("drafts of %s: %v", who.Name, err)
	}
	texts := []string{}
	for _, draft := range list.Items {
		texts = append(texts, draft.Text)
	}
	return texts
}

func wantDrafts(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, when string, want ...string) {
	t.Helper()
	if got := drafts(t, d, who, space); strings.Join(got, "|") != strings.Join(want, "|") {
		t.Errorf("%s: the drafts of %s are %q, want %q", when, who.Name, got, want)
	}
}

func TestAConversationAndEachThreadHaveOneDraftOfTheirAuthorAlone(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	root := d.Say(t, ada, acme, general.Id, "lunch?")

	first := begin(t, d, bob, acme, general.Id, nil, "hel")
	inThread := begin(t, d, bob, acme, general.Id, &root.Id, "  yes,\n")
	begin(t, d, ada, acme, general.Id, nil, "a surprise for Bob")
	second := begin(t, d, bob, acme, general.Id, nil, "hello")
	if second.Version == first.Version {
		t.Error("a changed draft keeps its version")
	}
	if inThread.ThreadRootId == nil || *inThread.ThreadRootId != root.Id || second.ThreadRootId != nil {
		t.Errorf("places: %+v and %+v", inThread, second)
	}
	// The text stays as it was typed, with the space around it.
	wantDrafts(t, d, bob, acme, "after a change", "hello", "  yes,\n")
	wantDrafts(t, d, ada, acme, "her own", "a surprise for Bob")

	again := begin(t, d, bob, acme, general.Id, nil, "hello")
	if again.Version != second.Version || !again.ChangedAt.Equal(second.ChangedAt) {
		t.Errorf("the same text again = %+v, want %+v", again, second)
	}

	// What an owner has no draft of is not there for them, although Bob has one in the thread.
	if _, err := d.Chat.DeleteDraft(t.Context(), ada.AccountID, acme.Id, general.Id, &root.Id, chat.DraftChange{}); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("an owner deletes the draft of a member: %v", err)
	}
	if _, err := d.Chat.DeleteDraft(t.Context(), bob.AccountID, acme.Id, general.Id, nil, chat.DraftChange{}); err != nil {
		t.Fatal(err)
	}
	wantDrafts(t, d, bob, acme, "after deleting", "  yes,\n")
	wantDrafts(t, d, ada, acme, "after Bob deleted his", "a surprise for Bob")
}

func TestTheLaterChangeOfADraftWins(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	put := func(text string, age time.Duration, replaces *uuid.UUID) openapi.Draft {
		t.Helper()
		draft, err := d.Chat.PutDraft(t.Context(), ada.AccountID, acme.Id, general.Id, nil,
			openapi.DraftUpdate{Text: text, Mentions: []openapi.DraftMention{}, AgeMs: ago(age), Replaces: replaces})
		if err != nil {
			t.Fatalf("save %q: %v", text, err)
		}
		return draft
	}

	phone := put("from the phone", time.Minute, nil)
	// The laptop was offline when it was written on, before the phone: what it sends now is the earlier change.
	if got := put("from the laptop", time.Hour, nil); got.Text != "from the phone" || got.Version != phone.Version {
		t.Errorf("an earlier change = %+v, want the later one of the phone", got)
	}
	if got := put("from the laptop", time.Second, nil); got.Text != "from the laptop" {
		t.Errorf("a later change = %+v", got)
	}
	// Whoever goes on from the stored text changes it whatever the clocks say, and its time does not go back.
	laptop := put("from the laptop, on", 0, nil)
	went := put("from the laptop, on and on", time.Minute, &laptop.Version)
	if went.Text != "from the laptop, on and on" || went.ChangedAt.Before(laptop.ChangedAt) {
		t.Errorf("going on = %+v after %+v", went, laptop)
	}
	if got := put("from the phone", time.Minute, &phone.Version); got.Version != went.Version {
		t.Errorf("going on from a state that is no longer stored = %+v, want %+v", got, went)
	}

	// Emptying the composer is a change like any other.
	stays, err := d.Chat.DeleteDraft(t.Context(), ada.AccountID, acme.Id, general.Id, nil, chat.DraftChange{AgeMs: ago(time.Hour), Replaces: &phone.Version})
	if err != nil || stays == nil || stays.Version != went.Version {
		t.Errorf("deleting before the last change = %+v (%v), want it to stay", stays, err)
	}
	stays, err = d.Chat.DeleteDraft(t.Context(), ada.AccountID, acme.Id, general.Id, nil, chat.DraftChange{AgeMs: ago(time.Hour), Replaces: &went.Version})
	if err != nil || stays != nil {
		t.Errorf("deleting the stored state = %+v (%v), want it to go", stays, err)
	}
	wantDrafts(t, d, ada, acme, "after deleting")
}

func TestADraftHoldsWhatAComposerCanHold(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	general, town := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "town")
	reply := d.Say(t, ada, acme, general.Id, "lunch?")

	mention := openapi.DraftMention{Kind: openapi.DraftMentionKindMember, Id: uuid.New(), Name: "Bob", At: 3}
	longest := strings.Repeat("ü", chat.MaxMessageLength)
	stored, err := d.Chat.PutDraft(t.Context(), ada.AccountID, acme.Id, general.Id, nil,
		openapi.DraftUpdate{Text: longest, Mentions: []openapi.DraftMention{mention}, FileCount: 2})
	if err != nil {
		t.Fatal(err)
	}
	if stored.Text != longest || stored.FileCount != 2 || len(stored.Mentions) != 1 || stored.Mentions[0] != mention {
		t.Errorf("stored: %d files, mentions %+v", stored.FileCount, stored.Mentions)
	}

	many := make([]openapi.DraftMention, chat.MaxMentionsPerDraft+1)
	for i := range many {
		many[i] = mention
	}
	with := func(change func(*openapi.DraftMention)) []openapi.DraftMention {
		changed := mention
		change(&changed)
		return []openapi.DraftMention{changed}
	}
	negative, ancient := int64(-1), int64(400*24*time.Hour/time.Millisecond)
	for name, refused := range map[string]struct {
		body  openapi.DraftUpdate
		field string
	}{
		"nothing but space": {openapi.DraftUpdate{Text: " \n\t"}, "text: required"},
		"too long":          {openapi.DraftUpdate{Text: longest + "ü"}, "text: too_long"},
		"a NUL":             {openapi.DraftUpdate{Text: "a\x00b"}, "text: invalid"},
		"broken UTF-8":      {openapi.DraftUpdate{Text: "a\xff"}, "text: invalid"},
		"too many names":    {openapi.DraftUpdate{Text: "@Bob", Mentions: many}, "mentions: invalid"},
		"an unknown kind":   {openapi.DraftUpdate{Text: "@Bob", Mentions: with(func(m *openapi.DraftMention) { m.Kind = "bot" })}, "mentions: invalid"},
		"no name":           {openapi.DraftUpdate{Text: "@Bob", Mentions: with(func(m *openapi.DraftMention) { m.Name = "" })}, "mentions: invalid"},
		"a long name":       {openapi.DraftUpdate{Text: "@Bob", Mentions: with(func(m *openapi.DraftMention) { m.Name = strings.Repeat("a", 101) })}, "mentions: invalid"},
		"a place before":    {openapi.DraftUpdate{Text: "@Bob", Mentions: with(func(m *openapi.DraftMention) { m.At = -1 })}, "mentions: invalid"},
		"a place beyond":    {openapi.DraftUpdate{Text: "@Bob", Mentions: with(func(m *openapi.DraftMention) { m.At = 20001 })}, "mentions: invalid"},
		"fewer than none":   {openapi.DraftUpdate{Text: "a", FileCount: -1}, "fileCount: invalid"},
		"too many files":    {openapi.DraftUpdate{Text: "a", FileCount: chat.MaxAttachmentsPerMessage + 1}, "fileCount: invalid"},
		"from the future":   {openapi.DraftUpdate{Text: "a", AgeMs: &negative}, "ageMs: invalid"},
		"from long ago":     {openapi.DraftUpdate{Text: "a", AgeMs: &ancient}, "ageMs: invalid"},
	} {
		if _, err := d.Chat.PutDraft(t.Context(), ada.AccountID, acme.Id, general.Id, nil, refused.body); !apptest.Refused(err, apierror.CodeInvalidRequest, refused.field) {
			t.Errorf("%s: %v, want %s", name, err, refused.field)
		}
	}
	if _, err := d.Chat.DeleteDraft(t.Context(), ada.AccountID, acme.Id, general.Id, nil, chat.DraftChange{AgeMs: &negative}); !apptest.Refused(err, apierror.CodeInvalidRequest, "ageMs: invalid") {
		t.Errorf("deleting in the future: %v", err)
	}

	// Only where one writes: not in a channel one has not joined, and not below what takes no replies.
	some := openapi.DraftUpdate{Text: "a"}
	if _, err := d.Chat.PutDraft(t.Context(), bob.AccountID, acme.Id, town.Id, nil, some); !apptest.Refused(err, apierror.CodeForbidden) {
		t.Errorf("in a channel not joined: %v", err)
	}
	missing := uuid.New()
	for name, root := range map[string]*uuid.UUID{"no message": &missing, "a message elsewhere": &reply.Id} {
		if _, err := d.Chat.PutDraft(t.Context(), ada.AccountID, acme.Id, town.Id, root, some); !apptest.Refused(err, apierror.CodeNotFound) {
			t.Errorf("below %s: %v", name, err)
		}
	}
}

func TestAMemberHasALimitedNumberOfDrafts(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	root := d.Say(t, ada, acme, general.Id, "lunch?")
	begin(t, d, ada, acme, general.Id, nil, "the first")
	// The others in threads of their own.
	d.SQL(t, `with roots as (
	            insert into messages (space_id, id, conversation_id, seq, author_id, client_id, body)
	            select space_id, gen_random_uuid(), conversation_id, 1000 + n, author_id, gen_random_uuid(), 'root'
	            from messages, generate_series(1, $2::int) n where id = $1
	            returning space_id, id, conversation_id, author_id)
	          insert into drafts (space_id, id, member_id, conversation_id, thread_root_id, text, version, changed_at)
	          select space_id, gen_random_uuid(), author_id, conversation_id, id, 'one of many', gen_random_uuid(), now() from roots`,
		root.Id, chat.MaxDraftsPerMember-1)

	some := openapi.DraftUpdate{Text: "one too many"}
	if _, err := d.Chat.PutDraft(t.Context(), ada.AccountID, acme.Id, general.Id, &root.Id, some); !apptest.Refused(err, apierror.CodeLimitReached) {
		t.Errorf("one beyond the limit: %v", err)
	}
	// Those there are can be changed, others have a limit of their own, and what goes makes room.
	begin(t, d, ada, acme, general.Id, nil, "the first, changed")
	begin(t, d, bob, acme, general.Id, &root.Id, "yes")
	if _, err := d.Chat.DeleteDraft(t.Context(), ada.AccountID, acme.Id, general.Id, nil, chat.DraftChange{}); err != nil {
		t.Fatal(err)
	}
	begin(t, d, ada, acme, general.Id, &root.Id, "fits now")

	// Page by page they are all there, each once.
	seen, size := map[string]bool{}, 100
	var cursor *string
	for pages := 0; ; pages++ {
		list, err := d.Chat.ListDrafts(t.Context(), ada.AccountID, acme.Id, cursor, &size)
		if err != nil || pages > 2 {
			t.Fatalf("page %d: %v", pages, err)
		}
		for _, draft := range list.Items {
			seen[draft.Version.String()] = true
		}
		if cursor = list.NextCursor; cursor == nil {
			break
		}
	}
	if len(seen) != chat.MaxDraftsPerMember {
		t.Errorf("the pages hold %d drafts, want %d", len(seen), chat.MaxDraftsPerMember)
	}
}

func TestADraftGoesWithTheMessageItBecomes(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	general, town := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "town")
	root := d.Say(t, ada, acme, general.Id, "lunch?")
	begin(t, d, bob, acme, general.Id, nil, "Bob's")
	begin(t, d, ada, acme, town.Id, nil, "elsewhere")
	message := func(body string, keep *bool, files ...uuid.UUID) error {
		_, _, err := d.Chat.CreateMessage(t.Context(), ada.Principal(), acme.Id, general.Id,
			openapi.ConversationMessageCreate{ClientId: uuid.New(), Body: body, KeepDraft: keep, Attachments: &files})
		return err
	}
	reply := func(also bool) error {
		_, _, err := d.Chat.CreateReply(t.Context(), ada.Principal(), acme.Id, general.Id, root.Id,
			openapi.ReplyCreate{ClientId: uuid.New(), Body: "yes", AlsoInConversation: &also})
		return err
	}
	keep := true

	begin(t, d, ada, acme, general.Id, nil, "hello")
	begin(t, d, ada, acme, general.Id, &root.Id, "yes")
	// What is not stored takes nothing along.
	if err := message("hello", nil, uuid.New()); !apptest.Refused(err, apierror.CodeInvalidRequest, "attachments: invalid") {
		t.Fatalf("a file that is not there: %v", err)
	}
	wantDrafts(t, d, ada, acme, "after a message that was refused", "elsewhere", "hello", "yes")
	if err := message("an earlier one, tried again", &keep); err != nil {
		t.Fatal(err)
	}
	wantDrafts(t, d, ada, acme, "after a message that is not the draft", "elsewhere", "hello", "yes")
	// The comment of a forwarded message is written in the dialog: whatever the request says, it is not the draft.
	drop := false
	for _, keepDraft := range []*bool{nil, &drop, &keep} {
		for _, comment := range []string{"", "look"} {
			if _, _, err := d.Chat.CreateMessage(t.Context(), ada.Principal(), acme.Id, general.Id, openapi.ConversationMessageCreate{
				ClientId: uuid.New(), Body: comment, KeepDraft: keepDraft, Forward: &openapi.ForwardCreate{MessageId: root.Id},
			}); err != nil {
				t.Fatal(err)
			}
		}
	}
	wantDrafts(t, d, ada, acme, "after forwarding", "elsewhere", "hello", "yes")
	if err := message("hello", nil); err != nil {
		t.Fatal(err)
	}
	wantDrafts(t, d, ada, acme, "after the message", "elsewhere", "yes")
	// A reply that also goes to the channel is what the thread's composer held, not the channel's.
	begin(t, d, ada, acme, general.Id, nil, "the next one")
	if err := reply(true); err != nil {
		t.Fatal(err)
	}
	wantDrafts(t, d, ada, acme, "after the reply", "elsewhere", "the next one")

	// Handing it over for later is sending as well; what goes out at its time leaves the draft of then alone.
	later := openapi.ScheduledMessageCreate{ClientId: uuid.New(), Body: "the next one", SendAt: time.Now().Add(time.Hour)}
	if _, _, err := d.Chat.CreateScheduledMessage(t.Context(), ada.Principal(), acme.Id, general.Id, later); err != nil {
		t.Fatal(err)
	}
	wantDrafts(t, d, ada, acme, "after scheduling", "elsewhere")
	begin(t, d, ada, acme, general.Id, nil, "meanwhile")
	d.SQL(t, "update river.river_job set scheduled_at = now(), state = 'available' where kind = 'scheduled_message_send'")
	d.StartWorker(t)
	apptest.Eventually(t, "the scheduled message sent", func() bool {
		return d.Count(t, "select count(*) from messages where client_id = $1", later.ClientId) == 1
	})
	wantDrafts(t, d, ada, acme, "after the scheduled message went out", "elsewhere", "meanwhile")

	// What an application says for her is not what she was writing.
	connection := uuid.New()
	d.SQL(t, "update spaces set members_may_connect_apps = true where id = $1", acme.Id)
	d.SQL(t, `insert into app_connections (id, account_id, client_id, application, scopes, code_hash, expires_at)
	          values ($1, $2, 'assistant', 'Assistant', '{messages:write}', $3, now() + interval '1 day')`, connection, ada.AccountID, connection[:])
	d.SQL(t, "insert into app_connection_spaces (space_id, connection_id, account_id) values ($1, $2, $3)", acme.Id, connection, ada.AccountID)
	if _, _, err := d.Chat.CreateMessage(t.Context(), tenant.Application(ada.AccountID, connection), acme.Id, general.Id, openapi.ConversationMessageCreate{ClientId: uuid.New(), Body: "done"}); err != nil {
		t.Fatal(err)
	}
	wantDrafts(t, d, ada, acme, "after a message of an application", "elsewhere", "meanwhile")
	wantDrafts(t, d, bob, acme, "after all that Ada sent", "Bob's")
}

// Where only certain people may post (docs/specification.md 3.5), whoever is none of them loses nothing they had begun:
// their draft stays and is still saved, a message that is refused takes none along, and once they may post it goes with it.
func TestADraftStaysWhereItsAuthorMayNotPost(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	root := d.Say(t, ada, acme, general.Id, "lunch?")
	send := func() error {
		_, _, err := d.Chat.CreateMessage(t.Context(), bob.Principal(), acme.Id, general.Id,
			openapi.ConversationMessageCreate{ClientId: uuid.New(), Body: "hello"})
		return err
	}
	reply := func() error {
		_, _, err := d.Chat.CreateReply(t.Context(), bob.Principal(), acme.Id, general.Id, root.Id,
			openapi.ReplyCreate{ClientId: uuid.New(), Body: "yes"})
		return err
	}

	begin(t, d, bob, acme, general.Id, nil, "hel")
	mustRestrict(t, d, ada, acme, general.Id, true, true)
	wantDrafts(t, d, bob, acme, "after the channel was restricted", "hel")
	// The last keys before that arrive after it.
	begin(t, d, bob, acme, general.Id, nil, "hello")
	begin(t, d, bob, acme, general.Id, &root.Id, "yes")
	for what, err := range map[string]error{"a message": send(), "a reply": reply()} {
		if !apptest.Refused(err, apierror.CodePostingRestricted) {
			t.Errorf("%s of whoever may not post: %v", what, err)
		}
	}
	wantDrafts(t, d, bob, acme, "after what was refused", "hello", "yes")

	mustRestrict(t, d, ada, acme, general.Id, true, false)
	if err := reply(); err != nil {
		t.Fatal(err)
	}
	wantDrafts(t, d, bob, acme, "after a reply, once everybody may", "hello")
	name(t, d, ada, acme, general.Id, bobMember.Id)
	if err := send(); err != nil {
		t.Fatal(err)
	}
	wantDrafts(t, d, bob, acme, "after a message of whoever is named")
}

func TestADraftEndsWithItsAuthorsPlaceInTheConversation(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob).Id
	general, town, doomed := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "town"), d.Channel(t, ada, acme, "doomed")
	for _, channel := range []uuid.UUID{town.Id, doomed.Id} {
		if _, _, err := d.Chat.AddConversationMember(t.Context(), bob.Principal(), acme.Id, channel, bobMember); err != nil {
			t.Fatal(err)
		}
	}
	direct, _, err := open(t, d, bob.Principal(), acme, acme.Membership.MemberId)
	if err != nil {
		t.Fatal(err)
	}
	root := d.Say(t, ada, acme, town.Id, "lunch?")
	begin(t, d, ada, acme, town.Id, nil, "Ada's in town")
	begin(t, d, ada, acme, doomed.Id, nil, "Ada's in doomed")
	for text, place := range map[string]uuid.UUID{"in general": general.Id, "in town": town.Id, "in doomed": doomed.Id, "to Ada": direct.Id} {
		begin(t, d, bob, acme, place, nil, text)
	}
	begin(t, d, bob, acme, town.Id, &root.Id, "in a thread in town")
	left := func() int {
		return d.Count(t, "select count(*) from drafts where member_id = $1", bobMember)
	}

	// Leaving takes along what was begun there, in the threads as well.
	if err := d.Chat.RemoveConversationMember(t.Context(), bob.Principal(), acme.Id, town.Id, bobMember); err != nil {
		t.Fatal(err)
	}
	if n := left(); n != 3 {
		t.Errorf("after leaving town, %d drafts are left, want 3: %q", n, drafts(t, d, bob, acme))
	}
	wantDrafts(t, d, ada, acme, "after Bob left", "Ada's in town", "Ada's in doomed")

	// An archived channel shows its drafts, to copy and to delete them, and takes none.
	archived, etag := true, d.Conversation(t, ada, acme, doomed.Id).Etag
	if _, err := d.Chat.UpdateConversation(t.Context(), ada.Principal(), acme.Id, doomed.Id, &etag, openapi.ConversationUpdate{Archived: &archived}); err != nil {
		t.Fatal(err)
	}
	wantDrafts(t, d, ada, acme, "after archiving", "Ada's in town", "Ada's in doomed")
	if _, err := d.Chat.PutDraft(t.Context(), ada.AccountID, acme.Id, doomed.Id, nil, openapi.DraftUpdate{Text: "more"}); !apptest.Refused(err, apierror.CodeConversationArchived) {
		t.Errorf("saving in an archived channel: %v", err)
	}
	if _, err := d.Chat.DeleteDraft(t.Context(), ada.AccountID, acme.Id, doomed.Id, nil, chat.DraftChange{}); err != nil {
		t.Errorf("deleting in an archived channel: %v", err)
	}

	// A deleted channel takes them along at once.
	if err := d.Chat.DeleteConversation(t.Context(), ada.Principal(), acme.Id, doomed.Id); err != nil {
		t.Fatal(err)
	}
	if n := left(); n != 2 {
		t.Errorf("after the channel was deleted, %d drafts are left, want 2: %q", n, drafts(t, d, bob, acme))
	}

	// Deactivated is not gone: the drafts wait.
	deactivated := openapi.MemberUpdateStatusDeactivated
	if _, err := d.Spaces.UpdateMember(t.Context(), ada.Actor, acme.Id, bobMember, openapi.MemberUpdate{Status: &deactivated}); err != nil {
		t.Fatal(err)
	}
	if n := left(); n != 2 {
		t.Errorf("after deactivating, %d drafts are left, want 2", n)
	}
	// Removed is: also what was begun in a direct message, whose member they stay.
	if err := d.Spaces.RemoveMember(t.Context(), ada.Actor, acme.Id, bobMember, false); err != nil {
		t.Fatal(err)
	}
	if n := left(); n != 0 {
		t.Errorf("after the removal, %d drafts are left", n)
	}
	wantDrafts(t, d, ada, acme, "after all that", "Ada's in town")
}

// The draft goes in the transaction that stores the message: where it cannot go, nothing is said either.
func TestAMessageAndItsDraftShareATransaction(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	root := d.Say(t, ada, acme, general.Id, "lunch?")
	begin(t, d, ada, acme, general.Id, nil, "hello")
	begin(t, d, ada, acme, general.Id, &root.Id, "yes")
	d.SQL(t, `create function keep_drafts() returns trigger language plpgsql as $$
		begin raise exception 'the draft stays'; end $$`)
	d.SQL(t, "create trigger keep_drafts before delete on drafts for each row execute function keep_drafts()")
	for name, send := range map[string]func() error{
		"a message": func() error {
			_, _, err := d.Chat.CreateMessage(t.Context(), ada.Principal(), acme.Id, general.Id, openapi.ConversationMessageCreate{ClientId: uuid.New(), Body: "hello"})
			return err
		},
		"a reply": func() error {
			_, _, err := d.Chat.CreateReply(t.Context(), ada.Principal(), acme.Id, general.Id, root.Id, openapi.ReplyCreate{ClientId: uuid.New(), Body: "yes"})
			return err
		},
		"a scheduled message": func() error {
			_, _, err := d.Chat.CreateScheduledMessage(t.Context(), ada.Principal(), acme.Id, general.Id,
				openapi.ScheduledMessageCreate{ClientId: uuid.New(), Body: "hello", SendAt: time.Now().Add(time.Hour)})
			return err
		},
	} {
		if err := send(); err == nil || !strings.Contains(err.Error(), "the draft stays") {
			t.Errorf("%s whose draft cannot be deleted: %v", name, err)
		}
	}
	if n := d.Count(t, "select count(*) from messages where id <> $1", root.Id) + d.Count(t, "select count(*) from scheduled_messages"); n != 0 {
		t.Errorf("%d messages were stored without their draft being deleted", n)
	}
	wantDrafts(t, d, ada, acme, "after all that failed", "hello", "yes")
}

// Whoever is removed leaves no draft behind, also not one that is being saved at that moment. In a direct message only
// the lock of the member keeps the two apart: they stay in the conversation.
func TestSavingWhileBeingRemovedLeavesNoDraft(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	for i := range 6 {
		bob := d.Person(t, fmt.Sprintf("bob%d", i))
		member := d.Join(t, ada, acme, bob).Id
		direct, _, err := open(t, d, bob.Principal(), acme, acme.Membership.MemberId)
		if err != nil {
			t.Fatal(err)
		}
		saved := make(chan error)
		for j := range 3 {
			go func() {
				_, err := d.Chat.PutDraft(t.Context(), bob.AccountID, acme.Id, direct.Id, nil, openapi.DraftUpdate{Text: fmt.Sprintf("device %d", j)})
				saved <- err
			}()
		}
		if err := d.Spaces.RemoveMember(t.Context(), ada.Actor, acme.Id, member, false); err != nil {
			t.Errorf("remove: %v", err)
		}
		for range 3 {
			if err := <-saved; err != nil && !apptest.Refused(err, apierror.CodeNotFound) {
				t.Errorf("saving at the same time: %v", err)
			}
		}
	}
	if n := d.Count(t, "select count(*) from drafts"); n != 0 {
		t.Errorf("%d drafts of removed members are left", n)
	}
}

// Two devices that save at once leave one draft. Saving and sending at once is no conflict either: whichever comes
// first, there is one draft at the most afterwards, and the next message takes it along.
func TestDraftsSavedAtOnceAreOne(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	failed := make(chan error)
	for i := range 8 {
		go func() {
			_, err := d.Chat.PutDraft(t.Context(), ada.AccountID, acme.Id, general.Id, nil, openapi.DraftUpdate{Text: fmt.Sprintf("device %d", i)})
			failed <- err
		}()
	}
	for range 8 {
		if err := <-failed; err != nil {
			t.Errorf("saving at once: %v", err)
		}
	}
	if got := drafts(t, d, ada, acme); len(got) != 1 {
		t.Errorf("drafts = %q, want one", got)
	}
	for i := range 8 {
		go func() {
			var err error
			if i%2 == 0 {
				_, err = d.Chat.PutDraft(t.Context(), ada.AccountID, acme.Id, general.Id, nil, openapi.DraftUpdate{Text: fmt.Sprintf("round two, %d", i)})
			} else {
				_, _, err = d.Chat.CreateMessage(t.Context(), ada.Principal(), acme.Id, general.Id, openapi.ConversationMessageCreate{ClientId: uuid.New(), Body: "sent"})
			}
			failed <- err
		}()
	}
	for range 8 {
		if err := <-failed; err != nil {
			t.Errorf("saving and sending at once: %v", err)
		}
	}
	if got := drafts(t, d, ada, acme); len(got) > 1 {
		t.Errorf("drafts = %q, want one at the most", got)
	}
	if _, _, err := d.Chat.CreateMessage(t.Context(), ada.Principal(), acme.Id, general.Id, openapi.ConversationMessageCreate{ClientId: uuid.New(), Body: "sent"}); err != nil {
		t.Fatal(err)
	}
	wantDrafts(t, d, ada, acme, "after the last message")
}
