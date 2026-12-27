//go:build integration

package spaces_test

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail/mailtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// How owners set the period after which messages are deleted (docs/specification.md 3.35). What the job then deletes has
// its tests in internal/chat, the routes in internal/api.

func days(n int32) *int32 {
	if n == 0 {
		return nil
	}
	return &n
}

func number(days *int32) int32 {
	if days == nil {
		return 0
	}
	return *days
}

// role makes a member an owner, an admin or whatever else.
func role(t *testing.T, d *apptest.Domain, by *apptest.Person, space openapi.Space, member openapi.Member, to openapi.Role) {
	t.Helper()
	if _, err := d.Spaces.UpdateMember(t.Context(), by.Actor, space.Id, member.Id, openapi.MemberUpdate{Role: &to}); err != nil {
		t.Fatalf("make %s %s: %v", member.Name, to, err)
	}
}

// keeps sets the periods of a space as who, on the state as it is now; 0 keeps forever.
func keeps(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, channels, direct int32) openapi.Space {
	t.Helper()
	current, err := d.Spaces.Get(t.Context(), who.Actor, space.Id)
	if err != nil {
		t.Fatal(err)
	}
	set, err := d.Spaces.PutRetention(t.Context(), who.Actor, space.Id, &current.Etag, openapi.SpaceRetentionUpdate{Channels: days(channels), DirectMessages: days(direct)})
	if err != nil {
		t.Fatalf("%s keeps channels for %d and direct messages for %d days: %v", who.Name, channels, direct, err)
	}
	return set
}

// applied lets the week of every period that waits pass.
func applied(t *testing.T, d *apptest.Domain) {
	t.Helper()
	d.SQL(t, "update spaces set channel_retention_from = channel_retention_from - interval '7 days', direct_retention_from = direct_retention_from - interval '7 days'")
	d.SQL(t, "update conversations set retention_from = retention_from - interval '7 days'")
}

// periodIs checks what applies and what comes next, in days; next is -1 without a change ahead.
func periodIs(t *testing.T, what string, got openapi.RetentionPeriod, now, next int32) {
	t.Helper()
	ahead := int32(-1)
	if got.Next != nil {
		ahead = number(got.Next.Days)
		if wait := time.Until(got.Next.From); wait < 7*24*time.Hour-time.Minute || wait > 7*24*time.Hour {
			t.Errorf("%s: applies in %s, want in seven days", what, wait)
		}
	}
	if number(got.Days) != now || ahead != next {
		t.Errorf("%s: %d days, then %d, want %d, then %d", what, number(got.Days), ahead, now, next)
	}
}

// recorded returns the entries of the audit log about periods, the oldest first, each as its action and data without
// the moment a change applies, for which "waits" stands.
func recorded(t *testing.T, d *apptest.Domain) []string {
	t.Helper()
	rows, err := d.Owner(t).Query(t.Context(), "select action, target_id, data from audit_events where action like '%retention_changed' order by id")
	if err != nil {
		t.Fatal(err)
	}
	entries, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (string, error) {
		var action string
		var target uuid.UUID
		var data map[string]any
		if err := row.Scan(&action, &target, &data); err != nil {
			return "", err
		}
		if _, waits := data["from"]; waits {
			data["from"] = "waits"
		}
		encoded, err := json.Marshal(data)
		return action + " " + string(encoded), err
	})
	if err != nil {
		t.Fatal(err)
	}
	return entries
}

func TestOwnersSetHowLongTheSpaceKeepsMessages(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy, eve := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy"), d.Person(t, "eve")
	acme := d.Space(t, ada, "acme")
	role(t, d, ada, acme, d.Join(t, ada, acme, bob), openapi.RoleAdmin)
	d.Join(t, ada, acme, cy)
	d.Space(t, eve, "globex")

	set := func(who *apptest.Person, ifMatch *string, channels, direct *int32) error {
		_, err := d.Spaces.PutRetention(t.Context(), who.Actor, acme.Id, ifMatch, openapi.SpaceRetentionUpdate{Channels: channels, DirectMessages: direct})
		return err
	}
	if err := set(bob, &acme.Etag, days(90), nil); !apptest.Refused(err, apierror.CodeForbidden) {
		t.Errorf("an admin sets the period: %v", err)
	}
	if err := set(cy, &acme.Etag, days(90), nil); !apptest.Refused(err, apierror.CodeForbidden) {
		t.Errorf("a member sets the period: %v", err)
	}
	if err := set(eve, &acme.Etag, days(90), nil); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("the owner of another space sets the period: %v", err)
	}
	if err := set(ada, nil, days(90), nil); !apptest.Refused(err, apierror.CodePreconditionRequired) {
		t.Errorf("without the state it is based on: %v", err)
	}
	none, tooLong := int32(0), int32(3651)
	if err := set(ada, &acme.Etag, &none, &tooLong); !apptest.Refused(err, apierror.CodeInvalidRequest, "channels: invalid", "directMessages: invalid") {
		t.Errorf("periods out of bounds: %v", err)
	}
	periodIs(t, "a new space keeps everything", acme.Retention.Channels, 0, -1)
	periodIs(t, "a new space keeps everything", acme.Retention.DirectMessages, 0, -1)
	if got := recorded(t, d); len(got) != 0 {
		t.Errorf("refused changes are recorded: %q", got)
	}

	heard, err := d.Deps.Bus.SubscribeSync(events.ToSpace(acme.Id))
	if err != nil {
		t.Fatal(err)
	}
	first := keeps(t, d, ada, acme, 90, 0)
	periodIs(t, "a first period waits", first.Retention.Channels, 0, 90)
	periodIs(t, "the other one stays", first.Retention.DirectMessages, 0, -1)
	if message, err := heard.NextMsg(5 * time.Second); err != nil || !strings.Contains(string(message.Data), string(openapi.SpaceChanged)) {
		t.Errorf("the space hears %v, %v", message, err)
	}
	if first.Etag == acme.Etag {
		t.Error("the change does not move the etag")
	}
	if err := set(ada, &acme.Etag, days(30), nil); !apptest.Refused(err, apierror.CodePreconditionFailed) {
		t.Errorf("based on the replaced state: %v", err)
	}
	if same := keeps(t, d, ada, acme, 90, 0); same.Etag != first.Etag || !same.Retention.Channels.Next.From.Equal(first.Retention.Channels.Next.From) {
		t.Errorf("the same once more is a change: %+v", same.Retention)
	}
	// Everybody in the space sees what applies and what comes.
	seen, err := d.Spaces.Get(t.Context(), cy.Actor, acme.Id)
	if err != nil {
		t.Fatal(err)
	}
	periodIs(t, "a member sees it", seen.Retention.Channels, 0, 90)

	back := keeps(t, d, ada, acme, 0, 0)
	periodIs(t, "taken back", back.Retention.Channels, 0, -1)
	keeps(t, d, ada, acme, 90, 365)
	applied(t, d)
	passed := keeps(t, d, ada, acme, 365, 30)
	periodIs(t, "a longer one applies at once", passed.Retention.Channels, 365, -1)
	periodIs(t, "a shorter one waits", passed.Retention.DirectMessages, 365, 30)

	want := []string{
		`space.retention_changed {"days":90,"daysBefore":null,"from":"waits","of":"channels"}`,
		`space.retention_changed {"days":null,"daysBefore":null,"of":"channels"}`,
		`space.retention_changed {"days":90,"daysBefore":null,"from":"waits","of":"channels"}`,
		`space.retention_changed {"days":365,"daysBefore":null,"from":"waits","of":"directMessages"}`,
		`space.retention_changed {"days":365,"daysBefore":90,"of":"channels"}`,
		`space.retention_changed {"days":30,"daysBefore":365,"from":"waits","of":"directMessages"}`,
	}
	if got := recorded(t, d); !slices.Equal(got, want) {
		t.Errorf("the audit log has\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

func TestAChannelHasAPeriodOfItsOwn(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, eve := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "eve")
	acme, globex := d.Space(t, ada, "acme"), d.Space(t, eve, "globex")
	bobMember := d.Join(t, ada, acme, bob)
	role(t, d, ada, acme, bobMember, openapi.RoleAdmin)
	keeps(t, d, ada, acme, 90, 0)
	applied(t, d)
	private := true
	// Ada does not belong to the hideout, and sees it only in the list of private channels (3.3).
	hideout, err := d.Chat.CreateChannel(t.Context(), bob.Principal(), acme.Id, openapi.ChannelCreate{Name: "hideout", Private: &private})
	if err != nil {
		t.Fatal(err)
	}
	direct, _, err := d.Chat.OpenDirectConversation(t.Context(), ada.Principal(), acme.Id, openapi.DirectConversationOpen{MemberIds: []uuid.UUID{bobMember.Id}})
	if err != nil {
		t.Fatal(err)
	}
	listed := func() openapi.PrivateChannel {
		t.Helper()
		list, err := d.Chat.ListPrivateChannels(t.Context(), ada.AccountID, acme.Id, nil, nil)
		if err != nil || len(list.Items) != 1 {
			t.Fatalf("private channels: %+v, %v", list.Items, err)
		}
		return list.Items[0]
	}
	set := func(who *apptest.Person, space openapi.Space, channel uuid.UUID, ifMatch *string, own bool, days *int32) (openapi.ConversationRetentionState, error) {
		return d.Spaces.PutChannelRetention(t.Context(), who.Actor, space.Id, channel, ifMatch, openapi.ConversationRetentionUpdate{Own: own, Days: days})
	}
	etag := listed().Etag
	for name, refused := range map[string]struct {
		who     *apptest.Person
		space   openapi.Space
		channel uuid.UUID
		code    apierror.Code
	}{
		"an admin in the channel":          {bob, acme, hideout.Id, apierror.CodeForbidden},
		"the owner of another space":       {eve, acme, hideout.Id, apierror.CodeNotFound},
		"a channel of another space":       {eve, globex, hideout.Id, apierror.CodeNotFound},
		"a direct message":                 {ada, acme, direct.Id, apierror.CodeNotFound},
		"a channel that never was":         {ada, acme, uuid.New(), apierror.CodeNotFound},
		"an admin, for one that never was": {bob, acme, uuid.New(), apierror.CodeForbidden},
		"an admin, for a direct message":   {bob, acme, direct.Id, apierror.CodeForbidden},
	} {
		if _, err := set(refused.who, refused.space, refused.channel, etag, true, days(30)); !apptest.Refused(err, refused.code) {
			t.Errorf("%s: %v, want %s", name, err, refused.code)
		}
	}
	if _, err := set(ada, acme, hideout.Id, nil, true, days(30)); !apptest.Refused(err, apierror.CodePreconditionRequired) {
		t.Errorf("without the state it is based on: %v", err)
	}
	if _, err := set(ada, acme, hideout.Id, etag, true, days(3651)); !apptest.Refused(err, apierror.CodeInvalidRequest, "days: invalid") {
		t.Errorf("more than ten years: %v", err)
	}
	if _, err := set(ada, acme, hideout.Id, etag, false, days(30)); !apptest.Refused(err, apierror.CodeInvalidRequest, "days: not_allowed") {
		t.Errorf("the period of the space, and days of its own: %v", err)
	}

	short, err := set(ada, acme, hideout.Id, etag, true, days(30))
	if err != nil {
		t.Fatal(err)
	}
	if got := short.Retention; got == nil || got.Own || number(got.Days) != 90 || got.Next == nil || !got.Next.Own || number(got.Next.Days) != 30 {
		t.Fatalf("a shorter period of its own: %+v", got)
	}
	if got := listed(); *got.Etag != short.Etag || got.Retention == nil || number(got.Retention.Next.Days) != 30 {
		t.Errorf("the list of private channels has %+v", got)
	}
	// Whoever belongs to the channel sees it there.
	if got := d.Conversation(t, bob, acme, hideout.Id); got.Etag != short.Etag || got.Retention == nil || number(got.Retention.Days) != 90 || number(got.Retention.Next.Days) != 30 {
		t.Errorf("bob sees %+v", got.Retention)
	}
	if _, err := set(ada, acme, hideout.Id, etag, true, days(7)); !apptest.Refused(err, apierror.CodePreconditionFailed) {
		t.Errorf("based on the replaced state: %v", err)
	}
	forever, err := set(ada, acme, hideout.Id, &short.Etag, true, nil)
	if err != nil || forever.Retention == nil || !forever.Retention.Own || forever.Retention.Days != nil || forever.Retention.Next != nil {
		t.Fatalf("a channel that keeps everything: %+v, %v", forever.Retention, err)
	}
	back, err := set(ada, acme, hideout.Id, &forever.Etag, false, nil)
	if err != nil || back.Retention == nil || !back.Retention.Own || back.Retention.Days != nil || back.Retention.Next == nil || back.Retention.Next.Own {
		t.Fatalf("back to the period of the space: %+v, %v", back.Retention, err)
	}
	// Taken back, it is what it was.
	if again, err := set(ada, acme, hideout.Id, &back.Etag, true, nil); err != nil || again.Retention == nil || !again.Retention.Own || again.Retention.Days != nil || again.Retention.Next != nil {
		t.Fatalf("the return is taken back: %+v, %v", again.Retention, err)
	}
	if _, err := set(ada, acme, hideout.Id, listed().Etag, false, nil); err != nil {
		t.Fatal(err)
	}
	applied(t, d)
	if got := listed(); got.Retention != nil {
		t.Errorf("a channel that follows the space has %+v", got.Retention)
	}
	want := []string{
		`channel.retention_changed {"days":30,"daysBefore":90,"from":"waits","own":true}`,
		`channel.retention_changed {"days":null,"daysBefore":90,"own":true}`,
		`channel.retention_changed {"daysBefore":null,"from":"waits","own":false}`,
		`channel.retention_changed {"days":null,"daysBefore":null,"own":true}`,
		`channel.retention_changed {"daysBefore":null,"from":"waits","own":false}`,
	}
	if got := recorded(t, d)[1:]; !slices.Equal(got, want) {
		t.Errorf("the audit log has\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

// Before a period is saved, an owner learns how many messages it would delete at once, and nothing else about them.
func TestAPeriodSaysHowMuchItWouldDelete(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, eve := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "eve")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	role(t, d, ada, acme, bobMember, openapi.RoleAdmin)
	other := d.Space(t, eve, "globex")
	general, own := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "own")
	direct, _, err := d.Chat.OpenDirectConversation(t.Context(), ada.Principal(), acme.Id, openapi.DirectConversationOpen{MemberIds: []uuid.UUID{bobMember.Id}})
	if err != nil {
		t.Fatal(err)
	}
	for _, at := range []struct {
		conversation uuid.UUID
		n            int
	}{{general.Id, 4}, {own.Id, 2}, {direct.Id, 3}} {
		for range at.n {
			d.Say(t, ada, acme, at.conversation, "hello")
		}
	}
	// All but the last one of each conversation are 100 days old.
	d.SQL(t, "update messages m set created_at = now() - interval '100 days' where exists (select 1 from messages later where later.conversation_id = m.conversation_id and later.seq > m.seq)")
	erased := d.Say(t, ada, acme, general.Id, "never mind")
	if err := d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, general.Id, erased.Id); err != nil {
		t.Fatal(err)
	}
	d.SQL(t, "update messages set created_at = now() - interval '100 days' where id = $1", erased.Id)

	count := func(who *apptest.Person, space openapi.Space, channel *uuid.UUID, channels bool, days int32) (int64, error) {
		got, err := d.Spaces.CountRetention(t.Context(), who.Actor, space.Id, channel, channels, days)
		if err == nil && got.More {
			t.Errorf("%d messages are not all", got.Messages)
		}
		return got.Messages, err
	}
	expect := func(what string, channel *uuid.UUID, channels bool, days int32, want int64) {
		t.Helper()
		if got, err := count(ada, acme, channel, channels, days); err != nil || got != want {
			t.Errorf("%s: %d messages, %v, want %d", what, got, err, want)
		}
	}
	expect("channels", nil, true, 90, 4)
	expect("direct messages", nil, false, 90, 2)
	expect("one channel", &own.Id, true, 90, 1)
	expect("channels, a longer period", nil, true, 101, 0)
	current := d.Conversation(t, ada, acme, own.Id)
	if _, err := d.Spaces.PutChannelRetention(t.Context(), ada.Actor, acme.Id, own.Id, &current.Etag, openapi.ConversationRetentionUpdate{Own: true}); err != nil {
		t.Fatal(err)
	}
	expect("channels without the one that has a period of its own", nil, true, 90, 3)

	if _, err := count(bob, acme, nil, true, 90); !apptest.Refused(err, apierror.CodeForbidden) {
		t.Errorf("an admin counts: %v", err)
	}
	if _, err := count(bob, acme, &general.Id, true, 90); !apptest.Refused(err, apierror.CodeForbidden) {
		t.Errorf("an admin counts in a channel: %v", err)
	}
	if _, err := count(eve, acme, nil, true, 90); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("the owner of another space counts: %v", err)
	}
	if _, err := count(eve, other, &general.Id, true, 90); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("a channel of another space is counted: %v", err)
	}
	if _, err := count(ada, acme, &direct.Id, true, 90); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("a direct message is counted by itself: %v", err)
	}
	if _, err := count(ada, acme, nil, true, 0); !apptest.Refused(err, apierror.CodeInvalidRequest, "days: invalid") {
		t.Errorf("a period of no day: %v", err)
	}
}

// Every active owner gets an e-mail about a period that deletes sooner, in their language, and about no other. One that
// is taken back before the e-mail went out is not told.
func TestOwnersAreToldAboutAShorterPeriod(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy, dan := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy"), d.Person(t, "dan")
	acme := d.Space(t, ada, "acme")
	role(t, d, ada, acme, d.Join(t, ada, acme, bob), openapi.RoleOwner)
	d.Join(t, ada, acme, cy)
	danMember := d.Join(t, ada, acme, dan)
	role(t, d, ada, acme, danMember, openapi.RoleOwner)
	off := openapi.MemberUpdateStatusDeactivated
	if _, err := d.Spaces.UpdateMember(t.Context(), ada.Actor, acme.Id, danMember.Id, openapi.MemberUpdate{Status: &off}); err != nil {
		t.Fatal(err)
	}
	d.SQL(t, "update accounts set locale = case email when 'bob@example.com' then 'de' else 'en' end")
	own := d.Channel(t, ada, acme, "own")
	d.SQL(t, "delete from river.river_job")

	// told works the notices that wait and returns the e-mails they make.
	told := func() []string {
		t.Helper()
		outbox := &mailtest.Outbox{}
		worker := spaces.NewOwnerNoticeWorker(tenant.New(d.Database.Pool, events.NewPublisher(d.Deps.Bus, prometheus.NewRegistry())), d.Deps.Public, outbox)
		rows, err := d.Owner(t).Query(t.Context(), "delete from river.river_job where kind = 'owner_notice' returning args")
		if err != nil {
			t.Fatal(err)
		}
		notices, err := pgx.CollectRows(rows, pgx.RowTo[spaces.OwnerNoticeArgs])
		if err != nil {
			t.Fatal(err)
		}
		for _, notice := range notices {
			if err := worker.Work(t.Context(), &river.Job[spaces.OwnerNoticeArgs]{JobRow: &rivertype.JobRow{Attempt: 1}, Args: notice}); err != nil {
				t.Fatal(err)
			}
		}
		mails := []string{}
		for _, message := range outbox.Messages() {
			mails = append(mails, message.To+": "+message.Subject+"\n"+message.Body)
		}
		slices.Sort(mails)
		return mails
	}
	expect := func(what string, got []string, to ...[]string) {
		t.Helper()
		if len(got) != len(to) {
			t.Fatalf("%s: %d e-mails, want %d:\n%s", what, len(got), len(to), strings.Join(got, "\n\n"))
		}
		for i, parts := range to {
			for _, part := range parts {
				if !strings.Contains(got[i], part) {
					t.Errorf("%s: the e-mail lacks %q:\n%s", what, part, got[i])
				}
			}
		}
	}
	from := time.Now().UTC().AddDate(0, 0, 7)
	german, english := from.Format("02.01.2006"), from.Format("2 January 2006")

	keeps(t, d, ada, acme, 90, 1)
	expect("a first period", told(),
		[]string{"ada@example.com", "Ada decided that messages in the channels of the space “Acme” are deleted after 90 days.", english},
		[]string{"ada@example.com", "Ada decided that messages in the direct messages of the space “Acme” are deleted after 1 day.", english},
		[]string{"bob@example.com", "Ada hat festgelegt, dass Nachrichten in den Channels des Space „Acme“ nach 90 Tagen gelöscht werden.", german},
		[]string{"bob@example.com", "Ada hat festgelegt, dass Nachrichten in den Direktnachrichten des Space „Acme“ nach 1 Tag gelöscht werden.", german},
	)
	keeps(t, d, ada, acme, 60, 1)
	keeps(t, d, ada, acme, 0, 1)
	expect("a period taken back before the e-mail", told())
	keeps(t, d, ada, acme, 60, 1)
	applied(t, d)
	expect("a period that applies before the e-mail", told())
	keeps(t, d, ada, acme, 0, 365)
	expect("a longer period", told())

	set := func(ownPeriod bool, days *int32) {
		t.Helper()
		current := d.Conversation(t, ada, acme, own.Id)
		if _, err := d.Spaces.PutChannelRetention(t.Context(), bob.Actor, acme.Id, own.Id, &current.Etag, openapi.ConversationRetentionUpdate{Own: ownPeriod, Days: days}); err != nil {
			t.Fatal(err)
		}
	}
	set(true, days(30))
	expect("a channel", told(),
		[]string{"ada@example.com", "Bob decided that messages in the channel “#own” of the space “Acme” are deleted after 30 days.", english},
		[]string{"bob@example.com", "im Channel „#own“ des Space „Acme“ nach 30 Tagen gelöscht werden.", german},
	)
	keeps(t, d, ada, acme, 10, 365)
	applied(t, d)
	told()
	set(true, nil)
	set(false, nil)
	expect("a channel that returns to the period of the space", told(),
		[]string{"ada@example.com", "Bob decided that the period of the space applies again to messages in the channel “#own” of the space “Acme”.", english},
		[]string{"bob@example.com", "dass für Nachrichten im Channel „#own“ des Space „Acme“ wieder die Frist des Space gilt.", german},
	)
	if fmt.Sprint(told()) != "[]" {
		t.Error("a notice goes out twice")
	}
}
