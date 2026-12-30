//go:build integration

package chat_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/nats-io/nats.go"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
)

// What retention deletes, and what it leaves (docs/specification.md 3.35). How owners set a period has its tests in
// internal/spaces, the routes in internal/api.

const day = 24 * time.Hour

// keeps puts periods of a space into effect, in days; 0 keeps forever.
func keeps(t *testing.T, d *apptest.Domain, space openapi.Space, channels, direct int) {
	t.Helper()
	d.SQL(t, `update spaces set channel_retention_days = nullif($2::integer, 0), direct_retention_days = nullif($3::integer, 0),
		channel_retention_from = now() - interval '1 hour', direct_retention_from = now() - interval '1 hour' where id = $1`,
		space.Id, channels, direct)
}

// keepsOwn puts a period of a channel of its own into effect; 0 keeps forever.
func keepsOwn(t *testing.T, d *apptest.Domain, channel uuid.UUID, days int) {
	t.Helper()
	d.SQL(t, "update conversations set retention_own = true, retention_days = nullif($2::integer, 0) where id = $1", channel, days)
}

// saidBefore moves messages into the past.
func saidBefore(t *testing.T, d *apptest.Domain, ago time.Duration, messages ...openapi.Message) {
	t.Helper()
	for _, message := range messages {
		d.SQL(t, "update messages set created_at = now() - $2::interval where id = $1", message.Id, ago)
	}
}

// expiry runs the job of a space once, as worker does.
func expiry(ctx context.Context, d *apptest.Domain, worker *chat.SpaceRetentionWorker, space openapi.Space) error {
	return worker.Work(ctx, &river.Job[chat.SpaceRetentionArgs]{JobRow: &rivertype.JobRow{Attempt: 1}, Args: chat.SpaceRetentionArgs{SpaceID: space.Id}})
}

func expires(t *testing.T, d *apptest.Domain, space openapi.Space) {
	t.Helper()
	if err := expiry(t.Context(), d, chat.NewSpaceRetentionWorker(d.Chat), space); err != nil {
		t.Fatalf("retention of %s: %v", space.Slug, err)
	}
}

// history is what who reads in a conversation, the oldest message first; "-" stands for a placeholder.
func history(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation uuid.UUID) []string {
	t.Helper()
	list, err := d.Chat.ListMessages(t.Context(), who.Principal(), space.Id, conversation, nil, nil, nil)
	if err != nil {
		t.Fatalf("%s reads the history: %v", who.Name, err)
	}
	return bodies(list.Items)
}

func bodies(messages []openapi.Message) []string {
	said := []string{}
	for _, message := range messages {
		if message.DeletedAt != nil {
			said = append(said, "-")
			continue
		}
		said = append(said, message.Body)
	}
	return said
}

// holding returns the columns of the whole database, jobs included, in which word occurs.
func holding(t *testing.T, d *apptest.Domain, word string) []string {
	t.Helper()
	rows, err := d.Owner(t).Query(t.Context(), `
		select quote_ident(c.table_schema) || '.' || quote_ident(c.table_name), quote_ident(c.column_name)
		from information_schema.columns c
		join information_schema.tables t using (table_schema, table_name)
		where t.table_type = 'BASE TABLE' and c.table_schema not in ('pg_catalog', 'information_schema')
		order by 1, 2`)
	if err != nil {
		t.Fatal(err)
	}
	columns, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (column [2]string, err error) {
		err = row.Scan(&column[0], &column[1])
		return column, err
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(columns) < 100 {
		t.Fatalf("only %d columns are looked through", len(columns))
	}
	found := []string{}
	for _, column := range columns {
		if d.Count(t, fmt.Sprintf("select count(*) from %s where %s::text ilike '%%' || $1 || '%%'", column[0], column[1]), word) > 0 {
			found = append(found, strings.TrimPrefix(column[0], "public.")+"."+column[1])
		}
	}
	return found
}

// Everything goes with a message whose period is over, wherever it stood: its text, what hung on it, what others noted
// about it, and the copies in messages that passed it on. What counts is when it was sent, and nothing protects it.
func TestNothingIsLeftOfAMessageWhosePeriodIsOver(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	general, town := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "town")
	keeps(t, d, acme, 90, 0)

	said := marks(t, d, ada, acme, general.Id, "the harvest is in "+at(bobMember)+" https://harvest.example/barn", openapi.Urgent, true)
	stays := d.Say(t, ada, acme, general.Id, "still here")
	file, _ := attach(t, d, acme, said, "cellar.txt", "text/plain")
	d.SQL(t, `update link_previews set state = 'ready', title = 'harvest', image_key = 'previews/harvest-preview.png', image_width = 1, image_height = 1
		where message_id = $1`, said.Id)
	reacts(t, d, bob, acme, said, "👍")
	acknowledges(t, d, bob, acme, said)
	if _, err := d.Chat.PinMessage(t.Context(), bob.Principal(), acme.Id, general.Id, said.Id); err != nil {
		t.Fatal(err)
	}
	notifies(t, d, acme, said)
	save(t, d, bob, acme, said.Id, time.Now().Add(time.Hour))
	d.SQL(t, `insert into message_actions (space_id, message_id, buttons, expires_at) values ($1, $2, '[{"id": "00000000-0000-0000-0000-000000000001", "label": "harvest"}]', now() + interval '1 hour')`,
		acme.Id, said.Id)
	passedOn := forward(t, d, ada, acme, town.Id, said.Id, "remember")
	d.SQL(t, "update files set status = 'released' where message_id = $1", passedOn.Id)
	saidBefore(t, d, 91*day, said)
	// An edit today does not make it younger.
	if _, err := d.Chat.UpdateMessage(t.Context(), ada.Principal(), acme.Id, general.Id, said.Id, openapi.MessageUpdate{Body: "the great harvest " + at(bobMember)}); err != nil {
		t.Fatal(err)
	}
	if got := holding(t, d, "harvest"); !slices.Contains(got, "messages.body") || !slices.Contains(got, "message_forwards.body") || !slices.Contains(got, "message_search.search") {
		t.Fatalf("the text stands in %q before: the test shows nothing otherwise", got)
	}

	expires(t, d, acme)
	for _, job := range clearings(t, d) {
		if err := chat.NewForwardsClearWorker(d.Chat).Work(t.Context(), &river.Job[chat.ForwardsClearArgs]{JobRow: &rivertype.JobRow{}, Args: job}); err != nil {
			t.Fatal(err)
		}
	}
	// The picture of the preview is an object that goes later, like that of a message somebody deletes.
	if got := holding(t, d, "harvest"); !slices.Equal(got, []string{"link_preview_images_removed.object_key"}) {
		t.Errorf("the text of the message is left in %q", got)
	}
	// Of the file the entry stays until its object goes, and of the copy where it came from.
	if got := holding(t, d, said.Id.String()); !slices.Equal(got, []string{"message_forwards.original_id", "river.river_job.args"}) {
		t.Errorf("the message is named in %q", got)
	}
	if n := d.Count(t, "select count(*) from files where id = $1 and deleted_at is not null", file); n != 1 {
		t.Error("the file of the message is not deleted")
	}
	if got := history(t, d, bob, acme, general.Id); !slices.Equal(got, []string{stays.Body}) {
		t.Errorf("the channel says %q", got)
	}
	if n := d.Count(t, "select count(*) from messages where priority is not null or acknowledgement_requested"); n != 0 {
		t.Error("what is left of the message says how it was marked")
	}
	if got := shown(t, d, ada, acme, passedOn); got.Body != "remember" || !got.Forwarded.OriginalDeleted || got.Forwarded.Body != "" {
		t.Errorf("the message that passed it on is %+v with %+v", got, got.Forwarded)
	}
	if got := hits(t, d, bob, acme, general.Id, "harvest", chat.SearchFilter{}); len(got) != 0 {
		t.Errorf("the search finds %q", got)
	}
	if got := savedBy(t, d, bob, acme, nil); len(got) != 0 || reminders(t, d) != 0 {
		t.Errorf("bob has saved %v, with %d reminders to come", got, reminders(t, d))
	}
	if got := told(t, d, bob); len(got) != 0 {
		t.Errorf("bob is notified about %+v", got)
	}
	// A link to it leads nowhere, like one to a message that never was.
	if _, err := d.Chat.GetMessage(t.Context(), bob.Principal(), acme.Id, general.Id, said.Id); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("the message by its ID: %v", err)
	}
	if got := d.Conversation(t, bob, acme, general.Id); got.LastSeq != 2 || *got.ExpiredSeq != 1 || *got.Membership.PinCount != 0 {
		t.Errorf("the channel ends at %d, is empty up to %d and has %d pins", got.LastSeq, *got.ExpiredSeq, *got.Membership.PinCount)
	}
}

// clearings are the jobs that wait to clear copies of messages that are gone.
func clearings(t *testing.T, d *apptest.Domain) []chat.ForwardsClearArgs {
	t.Helper()
	rows, err := d.Owner(t).Query(t.Context(), "select args from river.river_job where kind = 'forwards_clear' order by id")
	if err != nil {
		t.Fatal(err)
	}
	jobs, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (args chat.ForwardsClearArgs, err error) {
		var raw []byte
		if err = row.Scan(&raw); err == nil {
			err = json.Unmarshal(raw, &args)
		}
		return args, err
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(jobs) == 0 {
		t.Error("nobody clears the copies")
	}
	return jobs
}

// A message goes once its period is over to the moment, and not before. The periods of channels, of direct messages, of a
// channel with one of its own and of another space have nothing to do with each other, and only a space in which
// something is due gets a job.
func TestEveryMessageGoesByThePeriodOfWhereItWasSaid(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme, globex, quiet := d.Space(t, ada, "acme"), d.Space(t, bob, "globex"), d.Space(t, bob, "quiet")
	bobMember := d.Join(t, ada, acme, bob)
	keeps(t, d, acme, 30, 90)
	keeps(t, d, globex, 365, 0)
	general, kept, short := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "kept"), d.Channel(t, ada, acme, "short")
	keepsOwn(t, d, kept.Id, 0)
	keepsOwn(t, d, short.Id, 7)
	direct, _, err := open(t, d, ada.Principal(), acme, bobMember.Id)
	if err != nil {
		t.Fatal(err)
	}
	elsewhere, silent := d.MainChannel(t, bob, globex), d.MainChannel(t, bob, quiet)
	ages := func(who *apptest.Person, space openapi.Space, conversation uuid.UUID, days ...time.Duration) {
		t.Helper()
		for _, age := range days {
			saidBefore(t, d, age*day, d.Say(t, who, space, conversation, fmt.Sprintf("%d just due", age)))
			saidBefore(t, d, age*day-time.Minute, d.Say(t, who, space, conversation, fmt.Sprintf("%d not yet", age)))
		}
	}
	ages(ada, acme, general.Id, 90, 30, 7)
	ages(ada, acme, kept.Id, 3650)
	ages(ada, acme, short.Id, 30, 7)
	ages(ada, acme, direct.Id, 90, 30)
	ages(bob, globex, elsewhere.Id, 365, 30)
	ages(bob, quiet, silent.Id, 3650)

	queued := func() []uuid.UUID {
		t.Helper()
		// Pages of one: what lies behind the first page is found as well.
		worker := chat.NewRetentionWorker(d.Chat).WithPageSize(1)
		if err := worker.Work(t.Context(), &river.Job[chat.RetentionArgs]{JobRow: &rivertype.JobRow{}}); err != nil {
			t.Fatal(err)
		}
		rows, err := d.Owner(t).Query(t.Context(), "select (args->>'spaceId')::uuid from river.river_job where kind = 'space_retention' order by 1")
		if err != nil {
			t.Fatal(err)
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
		if err != nil {
			t.Fatal(err)
		}
		return ids
	}
	want := []uuid.UUID{acme.Id, globex.Id}
	slices.SortFunc(want, func(a, b uuid.UUID) int { return strings.Compare(a.String(), b.String()) })
	for range 2 {
		if got := queued(); !slices.Equal(got, want) {
			t.Errorf("the spaces %v have a job, want one each for %v", got, want)
		}
	}

	expires(t, d, acme)
	expect := func(when string, who *apptest.Person, space openapi.Space, conversation uuid.UUID, want ...string) {
		t.Helper()
		if got := history(t, d, who, space, conversation); !slices.Equal(got, want) {
			t.Errorf("%s: %q is left, want %q", when, got, want)
		}
	}
	expect("the channel that follows the space", ada, acme, general.Id, "30 not yet", "7 just due", "7 not yet")
	expect("the channel that keeps everything", ada, acme, kept.Id, "3650 just due", "3650 not yet")
	expect("the channel with a short period", ada, acme, short.Id, "7 not yet")
	expect("the direct message", ada, acme, direct.Id, "90 not yet", "30 just due", "30 not yet")
	expect("another space, before its own job", bob, globex, elsewhere.Id, "365 just due", "365 not yet", "30 just due", "30 not yet")
	expires(t, d, globex)
	expires(t, d, quiet)
	expect("another space", bob, globex, elsewhere.Id, "365 not yet", "30 just due", "30 not yet")
	expect("a space without a period", bob, quiet, silent.Id, "3650 just due", "3650 not yet")

	d.SQL(t, "delete from river.river_job")
	if got := queued(); len(got) != 0 {
		t.Errorf("the spaces %v have a job although nothing is due", got)
	}
}

// Until a new period applies nothing goes by it, and the one before goes on.
func TestAPeriodThatWaitsDeletesNothing(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general, own := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "own")
	for _, channel := range []uuid.UUID{general.Id, own.Id} {
		for _, age := range []time.Duration{100, 40, 10} {
			saidBefore(t, d, age*day, d.Say(t, ada, acme, channel, fmt.Sprintf("%d days old", age)))
		}
	}
	expect := func(when string, channel uuid.UUID, want ...string) {
		t.Helper()
		expires(t, d, acme)
		if got := history(t, d, ada, acme, channel); !slices.Equal(got, want) {
			t.Errorf("%s: %q is left, want %q", when, got, want)
		}
	}
	d.SQL(t, "update spaces set channel_retention_days = 30, channel_retention_from = now() + interval '1 minute' where id = $1", acme.Id)
	expect("a first period waits", general.Id, "100 days old", "40 days old", "10 days old")
	d.SQL(t, "update spaces set channel_retention_before_days = 90 where id = $1", acme.Id)
	d.SQL(t, "update conversations set retention_own = true, retention_days = 7, retention_before_days = null, retention_from = now() + interval '1 minute' where id = $1", own.Id)
	expect("the period before goes on", general.Id, "40 days old", "10 days old")
	expect("a channel whose own period waits keeps what it kept", own.Id, "100 days old", "40 days old", "10 days old")
	d.SQL(t, "update spaces set channel_retention_from = now() where id = $1", acme.Id)
	d.SQL(t, "update conversations set retention_from = now() where id = $1", own.Id)
	expect("the new period applies", general.Id, "10 days old")
	expect("the new period of the channel applies", own.Id)
}

// A message whose thread goes on stays as a placeholder, as after a deletion by hand, until the last reply goes. A reply
// somebody has scheduled holds it as well.
func TestAPlaceholderStaysUntilItsThreadIsOver(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	keeps(t, d, acme, 30, 0)
	root := d.Say(t, ada, acme, general.Id, "the harvest "+at(bobMember))
	first := answers(t, d, bob, acme, root, "the first harvest")
	second := answers(t, d, ada, acme, root, "young")
	erased := d.Say(t, ada, acme, general.Id, "deleted by hand")
	answers(t, d, bob, acme, erased, "still talking")
	planned := d.Say(t, ada, acme, general.Id, "an answer to this harvest is on its way")
	over := d.Say(t, ada, acme, general.Id, "a thread that is over")
	gone := []openapi.Message{answers(t, d, bob, acme, over, "one"), answers(t, d, ada, acme, over, "two")}
	last := d.Say(t, ada, acme, general.Id, "young")
	scheduled, _, err := d.Chat.CreateScheduledMessage(t.Context(), bob.Principal(), acme.Id, general.Id, openapi.ScheduledMessageCreate{
		ClientId: uuid.New(), Body: "later", SendAt: time.Now().Add(time.Hour), ThreadRootId: &planned.Id,
	})
	if err != nil {
		t.Fatal(err)
	}
	reacts(t, d, bob, acme, root, "👍")
	save(t, d, bob, acme, root.Id)
	notifies(t, d, acme, root)
	if _, err := d.Chat.PinMessage(t.Context(), bob.Principal(), acme.Id, general.Id, root.Id); err != nil {
		t.Fatal(err)
	}
	if err := d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, general.Id, erased.Id); err != nil {
		t.Fatal(err)
	}
	saidBefore(t, d, 40*day, append(gone, root, first, erased, planned, over)...)

	expires(t, d, acme)
	if got := history(t, d, ada, acme, general.Id); !slices.Equal(got, []string{"-", "-", "-", last.Body}) {
		t.Errorf("the channel says %q, want three placeholders and what is young", got)
	}
	if got := holding(t, d, "harvest"); len(got) != 0 {
		t.Errorf("the text is left in %q", got)
	}
	thread, err := d.Chat.GetThread(t.Context(), bob.Principal(), acme.Id, general.Id, root.Id)
	if err != nil {
		t.Fatal(err)
	}
	if got := thread.Root; got.DeletedAt == nil || got.Pinned != nil || len(got.Reactions) != 0 || got.Thread.ReplyCount != 1 || len(got.Thread.Participants) != 1 ||
		got.Thread.Participants[0].Id != root.Author.Id || got.Thread.LastReplySeq != second.Seq {
		t.Errorf("the placeholder is %+v with the thread %+v", got, got.Thread)
	}
	replies, err := d.Chat.ListReplies(t.Context(), bob.Principal(), acme.Id, general.Id, root.Id, nil, nil, nil)
	if err != nil || !slices.Equal(bodies(replies.Items), []string{second.Body}) {
		t.Errorf("the replies are %q, %v", bodies(replies.Items), err)
	}
	if got := savedBy(t, d, bob, acme, nil); len(got) != 0 {
		t.Errorf("bob has saved %v", got)
	}
	// Bob had read his own reply; of the thread one is left to read, and none of what is gone.
	if thread.UnreadCount != 1 {
		t.Errorf("%d replies are unread, want 1", thread.UnreadCount)
	}

	// Nothing is left to do, and nothing changes.
	expires(t, d, acme)
	if got := history(t, d, ada, acme, general.Id); len(got) != 4 {
		t.Errorf("once more, the channel says %q", got)
	}
	saidBefore(t, d, 40*day, second)
	if err := d.Chat.DeleteScheduledMessage(t.Context(), bob.AccountID, acme.Id, scheduled.Id); err != nil {
		t.Fatal(err)
	}
	expires(t, d, acme)
	if got := history(t, d, ada, acme, general.Id); !slices.Equal(got, []string{"-", last.Body}) {
		t.Errorf("without their replies, the channel says %q, want only the placeholder with a young reply", got)
	}
	if n := d.Count(t, "select count(*) from messages where thread_root_id is null"); n != 2 {
		t.Errorf("%d messages are stored, want 2", n)
	}
}

// A young reply holds the message it answers also in a run in which no reply at all is due.
func TestAYoungReplyHoldsItsThreadWithNothingElseDue(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	keeps(t, d, acme, 30, 0)
	root := d.Say(t, ada, acme, general.Id, "old")
	reply := answers(t, d, ada, acme, root, "young")
	saidBefore(t, d, 40*day, root, d.Say(t, ada, acme, general.Id, "old as well"))
	for _, run := range []string{"the first run", "the next one"} {
		expires(t, d, acme)
		if got := history(t, d, ada, acme, general.Id); !slices.Equal(got, []string{"-"}) {
			t.Errorf("after %s the channel says %q, want the placeholder", run, got)
		}
		replies, err := d.Chat.ListReplies(t.Context(), ada.Principal(), acme.Id, general.Id, root.Id, nil, nil, nil)
		if err != nil || !slices.Equal(bodies(replies.Items), []string{reply.Body}) {
			t.Fatalf("after %s the replies are %q, %v", run, bodies(replies.Items), err)
		}
	}
}

// What is gone is not unread, and what is left counts as before: in the conversation, in the thread, in the space. The
// history goes on behind the gap in both directions, and new messages follow the old numbers.
func TestCountersAndHistoryAreRightBehindTheGap(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	d.Join(t, ada, acme, cy)
	general := d.MainChannel(t, ada, acme)
	keeps(t, d, acme, 30, 0)
	said := []openapi.Message{}
	for i := 1; i <= 8; i++ {
		text := fmt.Sprintf("m%d", i)
		if i == 2 || i == 7 {
			text += at(bobMember)
		}
		said = append(said, d.Say(t, ada, acme, general.Id, text))
	}
	read(t, d, bob, acme, general.Id, 1)
	read(t, d, cy, acme, general.Id, 7)
	// The third was said late, by a clock of its own: it keeps its place although what follows it goes.
	saidBefore(t, d, 40*day, said[0], said[1], said[3], said[4])
	if got := membership(t, d, bob, acme, general.Id); got.UnreadCount != 7 || got.MentionCount != 2 {
		t.Fatalf("before, bob = %+v", got)
	}

	expires(t, d, acme)
	expect := func(when string, who *apptest.Person, seq, count, mentions int64) {
		t.Helper()
		got := membership(t, d, who, acme, general.Id)
		if got.LastReadSeq != seq || got.UnreadCount != count || got.MentionCount != mentions {
			t.Errorf("%s, %s has read up to %d with %d unread and %d mentions, want %d, %d and %d", when, who.Name, got.LastReadSeq, got.UnreadCount, got.MentionCount, seq, count, mentions)
		}
		if sum := unread(t, d, who)[acme.Id]; sum.UnreadCount != count || sum.MentionCount != mentions {
			t.Errorf("%s, %s has %+v in the space, want %d and %d", when, who.Name, sum, count, mentions)
		}
	}
	// The third is left, so everything up to the second is gone; the places of the fourth and fifth stay unread like those
	// of messages somebody deletes.
	expect("behind a gap", bob, 2, 6, 1)
	expect("behind a gap", cy, 7, 1, 0)
	saidBefore(t, d, 40*day, said[2])
	expires(t, d, acme)
	expect("behind the beginning", bob, 5, 3, 1)
	expect("behind the beginning", cy, 7, 1, 0)

	pages := func(before, after *int64) []string {
		t.Helper()
		two := 2
		list, err := d.Chat.ListMessages(t.Context(), bob.Principal(), acme.Id, general.Id, before, after, &two)
		if err != nil {
			t.Fatal(err)
		}
		return bodies(list.Items)
	}
	from := func(seq int64) *int64 { return &seq }
	for _, page := range []struct {
		before, after *int64
		want          []string
	}{
		{nil, nil, []string{said[6].Body, said[7].Body}},
		{from(7), nil, []string{said[5].Body}},
		{from(6), nil, []string{}},
		{nil, from(0), []string{said[5].Body, said[6].Body}},
		{nil, from(3), []string{said[5].Body, said[6].Body}},
		{nil, from(7), []string{said[7].Body}},
	} {
		if got := pages(page.before, page.after); !slices.Equal(got, page.want) {
			t.Errorf("before %v after %v: %q, want %q", page.before, page.after, got, page.want)
		}
	}

	// Marking as unread goes back to what is left, no further.
	if got := read(t, d, bob, acme, general.Id, 0); got.LastReadSeq != 5 || got.UnreadCount != 3 {
		t.Errorf("after marking everything unread = %+v", got)
	}
	expect("after marking everything unread", bob, 5, 3, 1)
	next := d.Say(t, bob, acme, general.Id, "m9")
	if next.Seq != 9 {
		t.Errorf("the next message has the number %d, want 9", next.Seq)
	}
	expect("after speaking", bob, 9, 0, 0)

	// A channel that is empty has nothing to read, and goes on where it was.
	saidBefore(t, d, 40*day, append(said[5:], next)...)
	expires(t, d, acme)
	expect("in an empty channel", cy, 9, 0, 0)
	if got := d.Say(t, bob, acme, general.Id, "m10"); got.Seq != 10 {
		t.Errorf("the first message in an empty channel has the number %d, want 10", got.Seq)
	}
	expect("after a message in an empty channel", cy, 9, 1, 0)
}

// Whoever follows a thread has nothing unread of the replies that are gone, also in the list of threads.
func TestAThreadCountsOnlyTheRepliesThatAreLeft(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	keeps(t, d, acme, 30, 0)
	root := d.Say(t, bob, acme, general.Id, "what do you think")
	replies := []openapi.Message{}
	for i := 1; i <= 4; i++ {
		replies = append(replies, answers(t, d, ada, acme, root, fmt.Sprintf("r%d", i)))
	}
	saidBefore(t, d, 40*day, root, replies[0], replies[1], replies[2])
	expires(t, d, acme)
	threads, err := d.Chat.ListThreads(t.Context(), bob.Principal(), acme.Id, nil, nil, nil)
	if err != nil || len(threads.Items) != 1 || threads.Items[0].UnreadCount != 1 || threads.Items[0].Root.Thread.ReplyCount != 1 {
		t.Fatalf("bob's threads are %+v, %v", threads.Items, err)
	}
	if next := answers(t, d, bob, acme, root, "r5"); next.Seq != 5 {
		t.Errorf("the next reply has the number %d, want 5", next.Seq)
	}
	thread, err := d.Chat.GetThread(t.Context(), ada.Principal(), acme.Id, general.Id, root.Id)
	if err != nil || thread.UnreadCount != 1 {
		t.Errorf("ada has %d replies to read, %v, want the new one", thread.UnreadCount, err)
	}
	if thread, err = d.Chat.SetThreadReadState(t.Context(), ada.Principal(), acme.Id, general.Id, root.Id, openapi.ReadStateUpdate{LastReadSeq: 0}); err != nil || thread.UnreadCount != 2 {
		t.Errorf("with everything unread ada has %d replies to read, %v, want the two that are left", thread.UnreadCount, err)
	}

	// A thread without any reply left stands for one that somebody has scheduled, and has nothing to read until it comes.
	if _, err := d.Chat.SetThreadReadState(t.Context(), bob.Principal(), acme.Id, general.Id, root.Id, openapi.ReadStateUpdate{LastReadSeq: 5}); err != nil {
		t.Fatal(err)
	}
	quiet := d.Say(t, bob, acme, general.Id, "and of this")
	reply := answers(t, d, ada, acme, quiet, "wait")
	if _, _, err := d.Chat.CreateScheduledMessage(t.Context(), ada.Principal(), acme.Id, general.Id, openapi.ScheduledMessageCreate{
		ClientId: uuid.New(), Body: "later", SendAt: time.Now().Add(time.Hour), ThreadRootId: &quiet.Id,
	}); err != nil {
		t.Fatal(err)
	}
	if got := unread(t, d, bob)[acme.Id].ThreadCount; got != 1 {
		t.Fatalf("%d threads are unread before, want the one with the reply", got)
	}
	saidBefore(t, d, 40*day, quiet, reply)
	expires(t, d, acme)
	if thread, err := d.Chat.GetThread(t.Context(), bob.Principal(), acme.Id, general.Id, quiet.Id); err != nil || thread.Root.DeletedAt == nil || thread.UnreadCount != 0 {
		t.Errorf("the thread is %+v with %d unread, %v, want a placeholder with nothing to read", thread.Root, thread.UnreadCount, err)
	}
	if got := unread(t, d, bob)[acme.Id].ThreadCount; got != 0 {
		t.Errorf("%d threads are unread although no reply is left", got)
	}
}

// Marking everything as read reads what is left. Where all that was unread is gone, nothing was unread (5.7): the devices
// of the member hear nothing.
func TestMarkingAllAsReadGoesByWhatIsLeft(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	keeps(t, d, acme, 30, 0)
	// marks has bob mark everything as read, and returns what his devices hear of it.
	marks := func() []string {
		t.Helper()
		listening, err := d.Deps.Bus.SubscribeSync(events.ToMember(acme.Id, bobMember.Id))
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = listening.Unsubscribe() }()
		if err := d.Deps.Bus.Flush(); err != nil {
			t.Fatal(err)
		}
		readAll(t, d, bob, acme)
		if err := d.Deps.Bus.Flush(); err != nil {
			t.Fatal(err)
		}
		heard := []string{}
		for {
			message, err := listening.NextMsg(100 * time.Millisecond)
			if errors.Is(err, nats.ErrTimeout) {
				return heard
			}
			if err != nil {
				t.Fatal(err)
			}
			var event struct{ Type string }
			if err := json.Unmarshal(message.Data, &event); err != nil {
				t.Fatal(err)
			}
			heard = append(heard, event.Type)
		}
	}
	const behind = `select (select count(*) from conversation_members cm join conversations c on c.id = cm.conversation_id
			where cm.member_id = $1 and cm.last_read_seq < c.last_seq)
		+ (select count(*) from thread_subscriptions ts join messages r on r.id = ts.root_id
			where ts.member_id = $1 and ts.last_read_seq < r.last_reply_seq)`

	// The parent message stays as a placeholder because of a reply that is scheduled.
	root := d.Say(t, bob, acme, general.Id, "ideas?")
	reply := answers(t, d, ada, acme, root, "one")
	if _, _, err := d.Chat.CreateScheduledMessage(t.Context(), ada.Principal(), acme.Id, general.Id, openapi.ScheduledMessageCreate{
		ClientId: uuid.New(), Body: "later", SendAt: time.Now().Add(time.Hour), ThreadRootId: &root.Id,
	}); err != nil {
		t.Fatal(err)
	}
	asked := d.Say(t, ada, acme, general.Id, "hi "+at(bobMember))
	if got, want := unread(t, d, bob)[acme.Id], counts(acme, 1, 1, 1); got != want {
		t.Fatalf("before, bob has %+v, want %+v", got, want)
	}
	saidBefore(t, d, 40*day, root, reply, asked)
	expires(t, d, acme)
	if n := d.Count(t, behind, bobMember.Id); n != 2 {
		t.Fatalf("%d stored read states are behind, want that of the channel and that of the thread: the test shows nothing otherwise", n)
	}
	if heard := marks(); len(heard) != 0 {
		t.Errorf("with nothing left to read, bob's devices hear %q", heard)
	}
	if got, want := unread(t, d, bob)[acme.Id], counts(acme, 0, 0, 0); got != want {
		t.Errorf("with nothing left to read, bob has %+v, want %+v", got, want)
	}

	// With something left, it reaches the end, over the gap before it.
	root = d.Say(t, bob, acme, general.Id, "and now?")
	reply = answers(t, d, ada, acme, root, "one")
	answers(t, d, ada, acme, root, "two")
	asked = d.Say(t, ada, acme, general.Id, "hi "+at(bobMember))
	left := d.Say(t, ada, acme, general.Id, "still here")
	saidBefore(t, d, 40*day, root, reply, asked)
	expires(t, d, acme)
	if got, want := unread(t, d, bob)[acme.Id], counts(acme, 1, 0, 1); got != want {
		t.Fatalf("with one message and one reply left, bob has %+v, want %+v", got, want)
	}
	if heard, want := marks(), []string{string(openapi.ConversationsChanged), string(openapi.ThreadsChanged)}; !slices.Equal(heard, want) {
		t.Errorf("with something left to read, bob's devices hear %q, want %q", heard, want)
	}
	if got, want := unread(t, d, bob)[acme.Id], counts(acme, 0, 0, 0); got != want {
		t.Errorf("after marking all as read, bob has %+v, want %+v", got, want)
	}
	if got := membership(t, d, bob, acme, general.Id); got.LastReadSeq != left.Seq {
		t.Errorf("bob has read up to %d, want %d", got.LastReadSeq, left.Seq)
	}
}

// The link of a message that is gone is no longer one of the messages that passed it on (3.12, 3.32): the search does not
// find them by it, whether the original is gone or stands as the placeholder of a thread. Until the job that clears the
// copies has come by, the filter finds none of them (5.11), and after it those that have a link themselves.
func TestTheLinkOfAnExpiredMessageGoesFromItsCopies(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general, town := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "town")
	keeps(t, d, acme, 30, 0)
	gone := d.Say(t, ada, acme, general.Id, "the harvest, see https://example.com/barn")
	stands := d.Say(t, ada, acme, general.Id, "the harvest, see https://example.com/field")
	answers(t, d, ada, acme, stands, "thanks")
	ofGone := forward(t, d, ada, acme, town.Id, gone.Id, "remember")
	ofStands := forward(t, d, ada, acme, town.Id, stands.Id, "remember")
	own := forward(t, d, ada, acme, town.Id, gone.Id, "remember https://example.com/market")

	finds := func(when, query string, withLink bool, want ...openapi.Message) {
		t.Helper()
		expected := []string{}
		for _, message := range want {
			expected = append(expected, message.Id.String()+" "+query)
		}
		if got := hits(t, d, ada, acme, town.Id, query, chat.SearchFilter{HasLink: withLink}); !slices.Equal(got, expected) {
			t.Errorf("%s the search for %q (with a link: %t) finds %q, want %q", when, query, withLink, got, expected)
		}
	}
	indexed := func() int {
		t.Helper()
		return d.Count(t, "select count(*) from message_search where has_link and message_id = any ($1)", []uuid.UUID{ofGone.Id, ofStands.Id, own.Id})
	}
	finds("before", "remember", true, own, ofStands, ofGone)
	finds("before", "harvest", true, own, ofStands, ofGone)

	saidBefore(t, d, 40*day, gone, stands)
	expires(t, d, acme)
	if n := indexed(); n != 3 {
		t.Fatalf("the index knows %d links before the job, want 3: the test shows nothing otherwise", n)
	}
	finds("before the job", "harvest", false)
	finds("before the job", "harvest", true)
	finds("before the job", "remember", true)
	finds("before the job", "remember", false, own, ofStands, ofGone)
	for _, job := range clearings(t, d) {
		if err := chat.NewForwardsClearWorker(d.Chat).Work(t.Context(), &river.Job[chat.ForwardsClearArgs]{JobRow: &rivertype.JobRow{}, Args: job}); err != nil {
			t.Fatal(err)
		}
	}
	finds("after the job", "harvest", false)
	finds("after the job", "harvest", true)
	finds("after the job", "remember", true, own)
	finds("after the job", "remember", false, own, ofStands, ofGone)
	if n := indexed(); n != 1 {
		t.Errorf("the index knows %d links after the job, want the one of the comment", n)
	}
}

// expiredEvents listens to what a conversation tells open clients, and returns the events of retention since the last call.
func expiredEvents(t *testing.T, d *apptest.Domain, space openapi.Space, conversation uuid.UUID) func() []openapi.MessagesExpiredEvent {
	t.Helper()
	listening, err := d.Deps.Bus.SubscribeSync(events.ToConversation(space.Id, conversation))
	if err != nil {
		t.Fatal(err)
	}
	return func() []openapi.MessagesExpiredEvent {
		t.Helper()
		if err := d.Deps.Bus.Flush(); err != nil {
			t.Fatal(err)
		}
		found := []openapi.MessagesExpiredEvent{}
		for {
			message, err := listening.NextMsg(100 * time.Millisecond)
			if errors.Is(err, nats.ErrTimeout) {
				return found
			}
			if err != nil {
				t.Fatal(err)
			}
			var event openapi.MessagesExpiredEvent
			if err := json.Unmarshal(message.Data, &event); err != nil {
				t.Fatal(err)
			}
			switch {
			case event.Type == openapi.MessagesExpired:
				found = append(found, event)
			case strings.HasPrefix(string(event.Type), "message.deleted"), strings.HasPrefix(string(event.Type), "message.updated"):
				t.Errorf("clients hear of a single message: %s", message.Data)
			}
		}
	}
}

// A run deletes in batches, one transaction each, and tells open clients once. One whose time is up, whose pod stops or
// that fails keeps what it has done; the next one goes on, and nothing is counted twice.
func TestARunThatIsInterruptedGoesOn(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	keeps(t, d, acme, 30, 0)
	root := d.Say(t, ada, acme, general.Id, "long ago")
	saidBefore(t, d, 40*day, root)
	for i := range 6 {
		saidBefore(t, d, 40*day-time.Duration(i)*time.Second, answers(t, d, bob, acme, root, fmt.Sprintf("r%d", i)))
	}
	young := answers(t, d, bob, acme, root, "young")
	for i := range 5 {
		saidBefore(t, d, 35*day, d.Say(t, ada, acme, general.Id, fmt.Sprintf("m%d", i)))
	}
	last := d.Say(t, ada, acme, general.Id, "today")
	left := func() int {
		return d.Count(t, "select count(*) from messages where expired_at is null and created_at < now() - interval '30 days'")
	}
	happened := expiredEvents(t, d, acme, general.Id)

	// The time of the run is up after its first batch.
	short := chat.NewSpaceRetentionWorker(d.Chat).WithBatches(4, time.Nanosecond)
	var snoozed *river.JobSnoozeError
	if err := expiry(t.Context(), d, short, acme); !errors.As(err, &snoozed) {
		t.Fatalf("a run without the time for everything ends with %v, want it to come back", err)
	}
	if n := left(); n != 8 {
		t.Errorf("%d messages are left after one batch of four, want 8", n)
	}
	if got := happened(); len(got) != 1 || got[0].PinCount != 0 || got[0].Seq != 1 {
		t.Errorf("after a run that comes back clients hear %+v, want once up to the first message", got)
	}
	if thread, err := d.Chat.GetThread(t.Context(), ada.Principal(), acme.Id, general.Id, root.Id); err != nil || thread.Root.Thread.ReplyCount != 4 || thread.Root.DeletedAt == nil {
		t.Errorf("in between the thread is %+v, %v, want a placeholder with four replies", thread.Root.Thread, err)
	}

	// The pod stops while a run waits between two batches.
	ctx, stop := context.WithCancel(t.Context())
	stopped := make(chan error, 1)
	go func() {
		stopped <- expiry(ctx, d, chat.NewSpaceRetentionWorker(d.Chat).WithBatches(1, time.Minute), acme)
	}()
	apptest.Eventually(t, "another batch", func() bool { return left() < 8 })
	stop()
	if err := <-stopped; err == nil && left() > 0 {
		t.Error("a run that was stopped reports that it is done")
	}
	happened()

	expires(t, d, acme)
	if n := left(); n != 0 {
		t.Errorf("%d messages are left", n)
	}
	if got := history(t, d, bob, acme, general.Id); !slices.Equal(got, []string{"-", last.Body}) {
		t.Errorf("the channel says %q", got)
	}
	thread, err := d.Chat.GetThread(t.Context(), ada.Principal(), acme.Id, general.Id, root.Id)
	if err != nil || thread.Root.Thread.ReplyCount != 1 || thread.Root.Thread.LastReplySeq != young.Seq || thread.UnreadCount != 1 {
		t.Errorf("the thread is %+v with %d unread, %v, want the one young reply", thread.Root.Thread, thread.UnreadCount, err)
	}
	if got := d.Conversation(t, bob, acme, general.Id); *got.ExpiredSeq != last.Seq-1 || got.Membership.UnreadCount != 1 {
		t.Errorf("the channel is empty up to %d, with %d unread for bob", *got.ExpiredSeq, got.Membership.UnreadCount)
	}
	expires(t, d, acme)
	if got := happened(); len(got) > 1 {
		t.Errorf("a run without anything to do is told: %+v", got)
	}

	// The last batch finds nothing any more, because the one before was just as large as what was left.
	waits := d.Say(t, ada, acme, general.Id, "an answer is on its way")
	scheduled, _, err := d.Chat.CreateScheduledMessage(t.Context(), bob.Principal(), acme.Id, general.Id, openapi.ScheduledMessageCreate{
		ClientId: uuid.New(), Body: "later", SendAt: time.Now().Add(time.Hour), ThreadRootId: &waits.Id,
	})
	if err != nil {
		t.Fatal(err)
	}
	saidBefore(t, d, 40*day, last, waits)
	expires(t, d, acme)
	if err := d.Chat.DeleteScheduledMessage(t.Context(), bob.AccountID, acme.Id, scheduled.Id); err != nil {
		t.Fatal(err)
	}
	next := d.Say(t, ada, acme, general.Id, "the last one")
	saidBefore(t, d, 40*day, next)
	happened()
	if err := expiry(t.Context(), d, chat.NewSpaceRetentionWorker(d.Chat).WithBatches(1, time.Minute), acme); err != nil {
		t.Fatal(err)
	}
	if got := happened(); len(got) != 1 || got[0].Seq != next.Seq {
		t.Errorf("clients hear %+v, want once up to the last message", got)
	}
	if got := history(t, d, bob, acme, general.Id); !slices.Equal(got, []string{"-"}) {
		t.Errorf("the channel says %q, want the placeholder with the young reply", got)
	}
}

// Whoever changes the period of the space while messages go by the old one is waited for: what they take back deletes
// nothing any more.
func TestAPeriodTakenBackDuringARunDeletesNothing(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	keeps(t, d, acme, 30, 0)
	said := d.Say(t, ada, acme, general.Id, "long ago")
	saidBefore(t, d, 40*day, said)
	owner := d.Database.Owner(t)
	tx, err := owner.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	if _, err := tx.Exec(t.Context(), "update spaces set channel_retention_days = null where id = $1", acme.Id); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- expiry(context.Background(), d, chat.NewSpaceRetentionWorker(d.Chat), acme) }()
	apptest.Eventually(t, "the run waiting for the owner", func() bool {
		return d.Count(t, "select count(*) from pg_locks where not granted and $1 = any (pg_blocking_pids(pid))", owner.PgConn().PID()) > 0
	})
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if got := history(t, d, ada, acme, general.Id); !slices.Equal(got, []string{said.Body}) {
		t.Errorf("the channel says %q", got)
	}
}

// The entry of a call goes with its time, but not while the call runs.
func TestTheEntryOfACallGoesOnceTheCallIsOver(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	keeps(t, d, acme, 1, 0)
	call, _, err := d.Chat.StartCall(t.Context(), ada.Principal(), acme.Id, general.Id)
	if err != nil {
		t.Fatal(err)
	}
	d.SQL(t, "update messages set created_at = now() - interval '2 days'")
	expires(t, d, acme)
	if n := d.Count(t, "select count(*) from calls where id = $1 and ended_at is null", call.Id); n != 1 {
		t.Fatal("retention ends a call")
	}
	d.SQL(t, "update calls set ended_at = now()")
	expires(t, d, acme)
	if n := d.Count(t, "select (select count(*) from calls) + (select count(*) from messages)"); n != 0 {
		t.Errorf("%d rows are left of a call that is over", n)
	}

	// Who took part goes with it as well where the entry stays for a reply.
	call, _, err = d.Chat.StartCall(t.Context(), ada.Principal(), acme.Id, general.Id)
	if err != nil {
		t.Fatal(err)
	}
	d.SQL(t, `insert into call_participants (space_id, call_id, member_id, session, present, joined_at, changed_at)
		select space_id, id, $2, 'one', false, now(), now() from calls where id = $1`, call.Id, acme.Membership.MemberId)
	list, err := d.Chat.ListMessages(t.Context(), ada.Principal(), acme.Id, general.Id, nil, nil, nil)
	if err != nil || len(list.Items) != 1 || list.Items[0].Call == nil {
		t.Fatalf("the channel holds %+v, %v, want the entry of the call", list.Items, err)
	}
	young := answers(t, d, ada, acme, list.Items[0], "that was good")
	d.SQL(t, "update calls set ended_at = now()")
	d.SQL(t, "update messages set created_at = now() - interval '2 days' where id <> $1", young.Id)
	expires(t, d, acme)
	if n := d.Count(t, "select (select count(*) from calls) + (select count(*) from call_participants)"); n != 0 {
		t.Errorf("%d rows are left of a call under a placeholder", n)
	}
	if got := history(t, d, ada, acme, general.Id); !slices.Equal(got, []string{"-"}) {
		t.Errorf("the channel says %q, want a placeholder with the reply", got)
	}
}

// A deleted channel is removed by a job of its own, and an archived one keeps to the period like any other. A channel
// itself, its members and the audit log stay.
func TestOnlyMessagesGo(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	general, old := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "old")
	keeps(t, d, acme, 30, 0)
	saidBefore(t, d, 40*day, d.Say(t, ada, acme, general.Id, "one"), d.Say(t, ada, acme, old.Id, "two"))
	archive(t, d, ada, acme, old.Id)
	rows := func() string {
		t.Helper()
		var counts string
		if err := d.Owner(t).QueryRow(t.Context(), `select concat_ws(' ', (select count(*) from conversations where deleted_at is null),
			(select count(*) from conversation_members), (select count(*) from memberships), (select count(*) from audit_events))`).Scan(&counts); err != nil {
			t.Fatal(err)
		}
		return counts
	}
	before := rows()
	expires(t, d, acme)
	if n := d.Count(t, "select count(*) from messages"); n != 0 {
		t.Errorf("%d messages are left", n)
	}
	if after := rows(); after != before {
		t.Errorf("channels, their members, those of the space and the audit log: %s, before %s", after, before)
	}
}

// draftsGone listens to what a member is told on their devices, and returns the threads whose draft has gone since the
// last call, sorted.
func draftsGone(t *testing.T, d *apptest.Domain, space openapi.Space, member uuid.UUID) func() []string {
	t.Helper()
	listening, err := d.Deps.Bus.SubscribeSync(events.ToMember(space.Id, member))
	if err != nil {
		t.Fatal(err)
	}
	return func() []string {
		t.Helper()
		if err := d.Deps.Bus.Flush(); err != nil {
			t.Fatal(err)
		}
		found := []string{}
		for {
			message, err := listening.NextMsg(100 * time.Millisecond)
			if errors.Is(err, nats.ErrTimeout) {
				slices.Sort(found)
				return found
			}
			if err != nil {
				t.Fatal(err)
			}
			var event openapi.DraftsChangedEvent
			if err := json.Unmarshal(message.Data, &event); err != nil {
				t.Fatal(err)
			}
			// One that was saved has a version.
			if event.Type != openapi.DraftsChanged || event.Version != nil {
				continue
			}
			if event.ThreadRootId == nil {
				t.Errorf("the member hears %s, want that the draft of a thread is gone", message.Data)
				continue
			}
			found = append(found, event.ThreadRootId.String())
		}
	}
}

// What somebody has begun to write is no message: its age does not matter, and it keeps none. The draft of a reply goes
// with the message its thread begins with, not before, and its author hears of it on every device.
func TestTheDraftOfAReplyGoesWithItsThread(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	keeps(t, d, acme, 30, 0)
	over, lone := d.Say(t, ada, acme, general.Id, "a thread that is over"), d.Say(t, ada, acme, general.Id, "nobody has answered")
	answer := answers(t, d, ada, acme, over, "old as well")
	lasting := d.Say(t, ada, acme, general.Id, "a thread that goes on")
	young := answers(t, d, ada, acme, lasting, "young")
	begin(t, d, bob, acme, general.Id, nil, "in the channel")
	begin(t, d, bob, acme, general.Id, &over.Id, "too late")
	begin(t, d, bob, acme, general.Id, &lone.Id, "the first answer")
	begin(t, d, bob, acme, general.Id, &lasting.Id, "still in time")
	begin(t, d, ada, acme, general.Id, &over.Id, "one more thing")
	d.SQL(t, "update drafts set changed_at = now() - interval '100 days'")
	saidBefore(t, d, 40*day, over, answer, lone, lasting)
	bobHears, adaHears := draftsGone(t, d, acme, bobMember.Id), draftsGone(t, d, acme, acme.Membership.MemberId)

	expires(t, d, acme)
	if got := history(t, d, bob, acme, general.Id); !slices.Equal(got, []string{"-"}) {
		t.Errorf("the channel says %q, want only the placeholder with a young reply", got)
	}
	wantDrafts(t, d, bob, acme, "after two threads are gone", "in the channel", "still in time")
	wantDrafts(t, d, ada, acme, "after her thread is gone")
	want := []string{over.Id.String(), lone.Id.String()}
	slices.Sort(want)
	if got := bobHears(); !slices.Equal(got, want) {
		t.Errorf("bob hears that his drafts in %q are gone, want %q", got, want)
	}
	if got := adaHears(); !slices.Equal(got, []string{over.Id.String()}) {
		t.Errorf("ada hears that her drafts in %q are gone, want only %s", got, over.Id)
	}
	// Whoever goes on typing there cannot save it any more; in the thread that goes on they can.
	body := openapi.DraftUpdate{Text: "but", Mentions: []openapi.DraftMention{}}
	if _, err := d.Chat.PutDraft(t.Context(), bob.AccountID, acme.Id, general.Id, &over.Id, body); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("a draft in a thread that is gone: %v", err)
	}
	begin(t, d, bob, acme, general.Id, &lasting.Id, "in time")

	// The placeholder waits for no draft either.
	saidBefore(t, d, 40*day, young)
	expires(t, d, acme)
	if n := d.Count(t, "select count(*) from messages"); n != 0 {
		t.Errorf("%d messages are left", n)
	}
	wantDrafts(t, d, bob, acme, "after the last thread is gone", "in the channel")
	if got := bobHears(); !slices.Equal(got, []string{lasting.Id.String()}) {
		t.Errorf("bob hears that his drafts in %q are gone, want only %s", got, lasting.Id)
	}
}
