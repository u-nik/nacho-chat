//go:build integration

package api_test

import (
	"context"
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
)

// edit changes the text of a message of who and returns it as the API answers.
func (a *app) edit(t *testing.T, who *person, space openapi.Space, conversation, message uuid.UUID, text string) openapi.Message {
	t.Helper()
	return into[openapi.Message](t, a.call(t, who, http.MethodPatch, messagePath(space, conversation, message), object{"body": text}), http.StatusOK)
}

// An edit that changes whom a message mentions tells exactly those whose count of unread mentions changes,
// each on their own devices: whom it names anew or no longer, and everybody it addresses anew or no longer
// with <@channel> or <@here>. Who has read the message, who wrote it and whom it addresses before and after
// hear nothing beyond the edit itself.
func TestAnEditTellsWhoseMentionsItChanges(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	a.join(t, ada, acme, dan, "member")
	general := a.mainChannel(t, ada, acme)
	said := a.say(t, ada, acme, general.Id, "hello")
	l := a.startRealtime(t)
	adaTab, bobTab, bobPhone, cyTab, danTab := l.open(t, ada), l.open(t, bob), l.open(t, bob), l.open(t, cy), l.open(t, dan)
	everybody := []*tab{adaTab, bobTab, bobPhone, cyTab, danTab}
	mentions := func(who *person) int64 {
		t.Helper()
		return a.conversation(t, who, acme, general.Id).Membership.MentionCount
	}
	// edit changes the message, checks that everybody hears the edit and the given tabs after it that their
	// conversations changed, and that nobody hears more.
	edit := func(text string, told ...*tab) {
		t.Helper()
		a.edit(t, ada, acme, general.Id, said.Id, text)
		for _, b := range everybody {
			b.hears(t, "message.updated")
		}
		for _, b := range told {
			if got := b.hears(t, "conversations.changed")[0]; got.SpaceID != acme.Id {
				t.Errorf("%s heard that conversations changed in %s", b.who.name, got.SpaceID)
			}
		}
		l.quiet(t, everybody...)
	}

	edit("hello "+mention(bobMember.Id), bobTab, bobPhone)
	if got := mentions(bob); got != 1 {
		t.Errorf("bob is mentioned in %d unread messages after the edit names him, want 1", got)
	}
	// Bob for the name taken away, cy for the one given.
	edit("hello "+mention(cyMember.Id), bobTab, bobPhone, cyTab)
	if got, cys := mentions(bob), mentions(cy); got != 0 || cys != 1 {
		t.Errorf("after the names changed: bob %d, cy %d mentions, want 0 and 1", got, cys)
	}
	// Another word changes nobody's count.
	edit("hello again " + mention(cyMember.Id))
	// Everybody: all but cy, who counted it already, and ada, who wrote it.
	edit("hello again <@channel>", bobTab, bobPhone, danTab)
	for who, want := range map[*person]int64{ada: 0, bob: 1, cy: 1, dan: 1} {
		if got := mentions(who); got != want {
			t.Errorf("after <@channel> came in, %s is mentioned in %d unread messages, want %d", who.name, got, want)
		}
	}
	// Everybody before and after: a name changes nothing.
	edit("hello again <@here> " + mention(bobMember.Id))
	// Dan has read it; taking everybody away concerns only bob, cy is named no longer.
	if got := a.readState(t, dan, acme, general.Id, said.Seq); got.status != http.StatusOK {
		t.Fatalf("read: status %d, body %q", got.status, got.body)
	}
	danTab.hears(t, "read.updated")
	edit("hello again "+mention(bobMember.Id), cyTab)
	for who, want := range map[*person]int64{bob: 1, cy: 0, dan: 0} {
		if got := mentions(who); got != want {
			t.Errorf("after <@here> went, %s is mentioned in %d unread messages, want %d", who.name, got, want)
		}
	}
	if got := a.unread(t, bob, acme).MentionCount; got != 1 {
		t.Errorf("the counter of the space says %d mentions for bob, want 1", got)
	}
}

// Beyond 500 members whose count an edit changes, the conversation hears it once instead of each of them.
func TestAnEditThatChangesTheMentionsOfManyTellsTheConversationOnce(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	// 500 more members without an account of their own: nobody connects as them.
	a.sql(t, `insert into memberships (space_id, id, account_id, role, status)
		select $1, gen_random_uuid(), null, 'member', 'active' from generate_series(1, 500)`, acme.Id)
	a.sql(t, `insert into conversation_members (space_id, conversation_id, member_id)
		select space_id, $2, id from memberships where space_id = $1 and account_id is null`, acme.Id, general.Id)
	said := a.say(t, ada, acme, general.Id, "lunch <@channel>")
	l := a.startRealtime(t)
	adaTab, bobTab := l.open(t, ada), l.open(t, bob)

	a.edit(t, ada, acme, general.Id, said.Id, "lunch")
	for _, b := range []*tab{adaTab, bobTab} {
		if got := b.hears(t, "message.updated", "conversations.changed")[1]; got.SpaceID != acme.Id {
			t.Errorf("%s heard that conversations changed in %s", b.who.name, got.SpaceID)
		}
	}
	l.quiet(t, adaTab, bobTab)
	if got := a.conversation(t, bob, acme, general.Id).Membership.MentionCount; got != 0 {
		t.Errorf("bob is mentioned in %d unread messages, want 0", got)
	}
}

// An edit notifies whom it names anew, if the message is unread for them, and nobody else: <@channel> and
// <@here> added by an edit ring nobody. Whom it no longer names loses the notification the mention alone
// gave them; another reason keeps it, as that reason.
func TestAnEditNotifiesWhomItNamesAnew(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	danMember := a.join(t, ada, acme, dan, "member")
	eveMember := a.join(t, ada, acme, eve, "member")
	general := a.mainChannel(t, ada, acme)
	a.leveled(t, eve, acme, general.Id, "all")
	a.startWorker(t)
	mentioned := map[uuid.UUID]openapi.NotificationKind{}

	said := a.say(t, ada, acme, general.Id, "hello "+mention(eveMember.Id))
	a.told(t)
	a.hears(t, bob, nil)
	a.hears(t, eve, map[uuid.UUID]openapi.NotificationKind{said.Id: openapi.NotificationKindMention})

	a.edit(t, ada, acme, general.Id, said.Id, "hello "+mention(eveMember.Id)+" "+mention(bobMember.Id))
	a.told(t)
	mentioned[said.Id] = openapi.NotificationKindMention
	a.hears(t, bob, mentioned)

	// <@channel> added by an edit notifies nobody; bob keeps what he has.
	a.edit(t, ada, acme, general.Id, said.Id, "hello <@channel> "+mention(eveMember.Id)+" "+mention(bobMember.Id))
	a.told(t)
	a.hears(t, cy, nil)
	a.hears(t, dan, nil)
	// Bob and eve are named no longer but still addressed.
	a.edit(t, ada, acme, general.Id, said.Id, "hello <@channel>")
	a.told(t)
	a.hears(t, bob, mentioned)
	a.hears(t, eve, mentioned)
	// Without <@channel> and the name, nothing concerns bob any more; eve still wants to hear everything.
	// Dan has read the message: the edit that names him tells him nothing, cy it does.
	if got := a.readState(t, dan, acme, general.Id, said.Seq); got.status != http.StatusOK {
		t.Fatalf("read: status %d, body %q", got.status, got.body)
	}
	a.edit(t, ada, acme, general.Id, said.Id, "hello "+mention(cyMember.Id)+" "+mention(danMember.Id))
	a.told(t)
	a.hears(t, bob, nil)
	a.hears(t, cy, mentioned)
	if n := a.count(t, "select count(*) from notifications where member_id = $1", danMember.Id); n != 0 {
		t.Errorf("dan, who had read the message, got %d notifications", n)
	}
	a.hears(t, eve, map[uuid.UUID]openapi.NotificationKind{said.Id: openapi.NotificationKindMessage})

	// In a thread the name made bob follow: taking it away leaves him a reader of the thread.
	answer := a.reply(t, ada, acme, general.Id, said.Id, "and "+mention(bobMember.Id))
	a.told(t)
	a.hears(t, bob, map[uuid.UUID]openapi.NotificationKind{answer.Id: openapi.NotificationKindMention})
	a.edit(t, ada, acme, general.Id, answer.Id, "and nobody")
	a.hears(t, bob, map[uuid.UUID]openapi.NotificationKind{answer.Id: openapi.NotificationKindThread})

	// In a direct message everybody hears everything.
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{cyMember.Id}}), http.StatusCreated)
	whispered := a.say(t, ada, acme, direct.Id, "psst "+mention(cyMember.Id))
	a.told(t)
	a.edit(t, ada, acme, direct.Id, whispered.Id, "psst")
	a.hears(t, cy, map[uuid.UUID]openapi.NotificationKind{said.Id: openapi.NotificationKindMention, whispered.Id: openapi.NotificationKindDirect})
}

// An edit takes no more names than a message.
func TestAnEditNamesAtMostFiftyMembers(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	said := a.say(t, ada, acme, general.Id, "hello")
	crowd := ""
	for range 50 {
		crowd += mention(uuid.New()) + " "
	}
	a.edit(t, ada, acme, general.Id, said.Id, crowd)
	got := a.call(t, ada, http.MethodPatch, messagePath(acme, general.Id, said.Id), object{"body": crowd + mention(uuid.New())})
	if !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("51 mentions in an edit: status %d, body %q", got.status, got.body)
	}
}

// A notify run that read whom a message names before an edit took a name out, and stores only after the
// edit, reads the message anew. The edit cleared the notifications its mentions no longer give before the
// run stored any; a mention stored after it would come back. Whom the edit still names hears of it all the
// same: no other job would tell them.
func TestANotifyRunThatAnEditOvertakesReadsTheMessageAnew(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cem := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cem")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cemMember := a.join(t, ada, acme, cem, "member")
	general := a.mainChannel(t, ada, acme)
	said := a.say(t, ada, acme, general.Id, "hello "+mention(bobMember.Id)+" "+mention(cemMember.Id))

	// The edit in the order the API makes it, not committed yet: lock the conversation and the message,
	// change the text, take bob's mention out. There is no notification yet that it could clear.
	editor := a.database.Owner(t)
	tx, err := editor.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	for _, step := range []struct {
		statement string
		args      []any
	}{
		{"select id from conversations where space_id = $1 and id = $2 for update", []any{acme.Id, general.Id}},
		{"select id from messages where space_id = $1 and id = $2 for update", []any{acme.Id, said.Id}},
		{"update messages set body = $3, edited_at = now(), revision = revision + 1 where space_id = $1 and id = $2", []any{acme.Id, said.Id, "hello " + mention(cemMember.Id)}},
		{"delete from mentions where space_id = $1 and message_id = $2 and member_id = $3", []any{acme.Id, said.Id, bobMember.Id}},
	} {
		if _, err := tx.Exec(t.Context(), step.statement, step.args...); err != nil {
			t.Fatalf("%s: %v", step.statement, err)
		}
	}

	done := make(chan error, 1)
	go func() {
		done <- chat.NewNotifyWorker(a.chat(t), a.presence, true).Work(context.Background(),
			&river.Job[chat.NotifyArgs]{Args: chat.NotifyArgs{SpaceID: acme.Id, MessageID: said.Id}})
	}()
	// The job read the text before the edit, with bob and cem named, and waits for the edit to store.
	var pid int32
	if err := editor.QueryRow(t.Context(), "select pg_backend_pid()").Scan(&pid); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the job waiting for the edit or being done", func() bool {
		return len(done) > 0 ||
			a.count(t, "select count(*) from pg_locks where not granted and $1 = any (pg_blocking_pids(pid))", pid) > 0
	})
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatalf("notify: %v", err)
	}
	if n := a.count(t, "select count(*) from notifications where space_id = $1 and member_id = $2", acme.Id, bobMember.Id); n != 0 {
		t.Errorf("%d notifications of a mention an edit took out while the job ran", n)
	}
	if n := a.count(t, "select count(*) from notifications where space_id = $1 and member_id = $2 and kind = 'mention'", acme.Id, cemMember.Id); n != 1 {
		t.Errorf("cem, still named, has %d mention notifications, want 1", n)
	}
}
