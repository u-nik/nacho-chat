//go:build integration

package chat_test

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
)

// What a member saves for later, and the reminders of it (docs/specification.md 3.31). The routes have their tests in
// internal/api.

// save saves a message for who; a time asks for a reminder.
func save(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, message uuid.UUID, at ...time.Time) openapi.SavedMessage {
	t.Helper()
	body := openapi.SavedMessageUpdate{}
	if len(at) > 0 {
		body.RemindAt = openapi.SetReminder(at[0])
	}
	saved, created, err := d.Chat.PutSavedMessage(t.Context(), who.AccountID, space.Id, message, nil, body)
	if err != nil || !created {
		t.Fatalf("%s saves a message: created %t, %v", who.Name, created, err)
	}
	return saved
}

// change sets the reminder of an entry that is there.
func change(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, saved openapi.SavedMessage, to openapi.ReminderUpdate) openapi.SavedMessage {
	t.Helper()
	changed, created, err := d.Chat.PutSavedMessage(t.Context(), who.AccountID, space.Id, saved.Message.Id, &saved.Etag, openapi.SavedMessageUpdate{RemindAt: to})
	if err != nil || created {
		t.Fatalf("%s changes a reminder: created %t, %v", who.Name, created, err)
	}
	return changed
}

// savedBy returns the messages who has saved, the latest entry first; with due, only the due ones or only the others.
func savedBy(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, due *bool) []uuid.UUID {
	t.Helper()
	list, err := d.Chat.ListSavedMessages(t.Context(), who.AccountID, space.Id, due, nil, nil)
	if err != nil {
		t.Fatalf("saved messages of %s: %v", who.Name, err)
	}
	ids := []uuid.UUID{}
	for _, item := range list.Items {
		ids = append(ids, item.Message.Id)
	}
	return ids
}

// reminderJob returns the job an entry waits for, 0 if there is none.
func reminderJob(t *testing.T, d *apptest.Domain, member, message uuid.UUID) int64 {
	t.Helper()
	return int64(d.Count(t, "select coalesce(max(job_id), 0) from saved_messages where member_id = $1 and message_id = $2", member, message))
}

// passes lets the time of a reminder come and works its job, as worker does then.
func passes(t *testing.T, d *apptest.Domain, space openapi.Space, member, message uuid.UUID) {
	t.Helper()
	job := reminderJob(t, d, member, message)
	d.SQL(t, "update saved_messages set remind_at = now() - interval '1 second' where member_id = $1 and message_id = $2", member, message)
	works(t, d, space, member, message, job)
}

// works runs the job of a reminder with that id.
func works(t *testing.T, d *apptest.Domain, space openapi.Space, member, message uuid.UUID, job int64) {
	t.Helper()
	worker := chat.NewSavedReminderWorker(chat.NewNotifyWorker(d.Chat, d.Presence, true))
	err := worker.Work(t.Context(), &river.Job[chat.SavedReminderArgs]{
		JobRow: &rivertype.JobRow{ID: job}, Args: chat.SavedReminderArgs{SpaceID: space.Id, MemberID: member, MessageID: message},
	})
	if err != nil {
		t.Fatalf("remind: %v", err)
	}
}

// told returns what who was notified about and still is, in the order of the list.
func told(t *testing.T, d *apptest.Domain, who *apptest.Person) []openapi.NotificationRef {
	t.Helper()
	list, err := d.Chat.ListNotifications(t.Context(), who.AccountID, nil, nil, nil)
	if err != nil {
		t.Fatalf("notifications of %s: %v", who.Name, err)
	}
	return list.Items
}

// reminders counts the jobs that still wait to remind somebody.
func reminders(t *testing.T, d *apptest.Domain) int {
	t.Helper()
	return d.Count(t, "select count(*) from river.river_job where kind = 'saved_message_reminder'")
}

func TestAnyMessageOneCanReadCanBeSavedOnce(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	general, town, old := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "town"), d.Channel(t, ada, acme, "old")
	if _, _, err := d.Chat.AddConversationMember(t.Context(), bob.Principal(), acme.Id, old.Id, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	said, elsewhere, archived := d.Say(t, ada, acme, general.Id, "read me later"), d.Say(t, ada, acme, town.Id, "not for bob"), d.Say(t, ada, acme, old.Id, "long ago")
	reply, _, err := d.Chat.CreateReply(t.Context(), ada.Principal(), acme.Id, general.Id, said.Id, openapi.ReplyCreate{ClientId: uuid.New(), Body: "a reply"})
	if err != nil {
		t.Fatal(err)
	}
	closed := true
	if _, err := d.Chat.UpdateConversation(t.Context(), ada.Principal(), acme.Id, old.Id, &old.Etag, openapi.ConversationUpdate{Archived: &closed}); err != nil {
		t.Fatal(err)
	}

	saved := save(t, d, bob, acme, said.Id)
	if saved.Message.Body != said.Body || saved.RemindAt != nil || saved.Due || saved.Etag == "" {
		t.Errorf("saved = %+v", saved)
	}
	save(t, d, bob, acme, reply.Id)
	save(t, d, bob, acme, archived.Id)
	// Once more is no other entry and no other place in the list.
	again, created, err := d.Chat.PutSavedMessage(t.Context(), bob.AccountID, acme.Id, said.Id, nil, openapi.SavedMessageUpdate{})
	if err != nil || created || again.Etag != saved.Etag || !again.SavedAt.Equal(saved.SavedAt) {
		t.Errorf("saved again = %+v, created %t, %v", again, created, err)
	}
	if got := savedBy(t, d, bob, acme, nil); !slices.Equal(got, []uuid.UUID{archived.Id, reply.Id, said.Id}) {
		t.Errorf("bob has saved %v, want the latest entry first", got)
	}

	gone := d.Say(t, ada, acme, general.Id, "never mind")
	if err := d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, general.Id, gone.Id); err != nil {
		t.Fatal(err)
	}
	for name, message := range map[string]uuid.UUID{"a channel not joined": elsewhere.Id, "a deleted message": gone.Id, "no message": uuid.New()} {
		if _, _, err := d.Chat.PutSavedMessage(t.Context(), bob.AccountID, acme.Id, message, nil, openapi.SavedMessageUpdate{}); !apptest.Refused(err, apierror.CodeNotFound) {
			t.Errorf("%s: %v", name, err)
		}
	}

	// Nobody else learns of it, not even who owns the space and wrote the message.
	if got := savedBy(t, d, ada, acme, nil); len(got) != 0 {
		t.Errorf("ada lists %v", got)
	}
	if _, err := d.Chat.GetSavedMessage(t.Context(), ada.AccountID, acme.Id, said.Id); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("ada reads bob's entry: %v", err)
	}
	if err := d.Chat.DeleteSavedMessage(t.Context(), ada.AccountID, acme.Id, said.Id); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("ada removes bob's entry: %v", err)
	}
	// Both can have saved it, and one being done says nothing about the other.
	save(t, d, ada, acme, said.Id)
	if err := d.Chat.DeleteSavedMessage(t.Context(), bob.AccountID, acme.Id, said.Id); err != nil {
		t.Fatal(err)
	}
	if got := savedBy(t, d, bob, acme, nil); !slices.Equal(got, []uuid.UUID{archived.Id, reply.Id}) {
		t.Errorf("after one is done bob has saved %v", got)
	}
	if got := savedBy(t, d, ada, acme, nil); !slices.Equal(got, []uuid.UUID{said.Id}) {
		t.Errorf("after bob is done ada has saved %v", got)
	}
}

func TestAReminderStandsBesideWhatTheMessageGave(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	said := d.Say(t, ada, acme, general.Id, mention(bobMember.Id)+" the numbers, please")
	if err := chat.NewNotifyWorker(d.Chat, d.Presence, true).Work(t.Context(), &river.Job[chat.NotifyArgs]{Args: chat.NotifyArgs{SpaceID: acme.Id, MessageID: said.Id}}); err != nil {
		t.Fatal(err)
	}
	in := func(ahead time.Duration) time.Time { return time.Now().Add(ahead).UTC().Truncate(time.Microsecond) }
	saved := save(t, d, bob, acme, said.Id, in(time.Hour))
	if saved.RemindAt == nil || saved.Due {
		t.Fatalf("saved = %+v", saved)
	}
	yes, no := true, false
	if got := savedBy(t, d, bob, acme, &yes); len(got) != 0 {
		t.Errorf("before the time %v are due", got)
	}
	remind := func() (openapi.Notification, error) {
		return d.Chat.GetReminderNotification(t.Context(), bob.Principal(), acme.Id, said.Id, "en")
	}
	if _, err := remind(); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("the reminder before its time: %v", err)
	}

	// Read, and in a muted conversation: the message itself says nothing any more, the reminder does.
	read(t, d, bob, acme, general.Id, said.Seq)
	if _, err := d.Chat.SetNotificationLevel(t.Context(), bob.Principal(), acme.Id, general.Id, openapi.NotificationLevelUpdate{Level: openapi.Muted}); err != nil {
		t.Fatal(err)
	}
	if got := told(t, d, bob); len(got) != 0 {
		t.Fatalf("read and muted, bob is still told %+v", got)
	}
	passes(t, d, acme, bobMember.Id, said.Id)
	got := told(t, d, bob)
	if len(got) != 1 || got[0].MessageId != said.Id || got[0].ConversationId != general.Id || got[0].Kind != openapi.NotificationKindReminder {
		t.Fatalf("bob is told %+v, want the reminder", got)
	}
	shown, err := remind()
	if err != nil || shown.Title != "Reminder: Ada in #general (Acme)" || shown.Body != "@Bob the numbers, please" ||
		shown.Kind != openapi.NotificationKindReminder || !shown.CreatedAt.Equal(got[0].CreatedAt) {
		t.Errorf("the reminder shows %+v, %v", shown, err)
	}
	if note, err := d.Chat.GetNotification(t.Context(), bob.Principal(), acme.Id, said.Id, "en"); err != nil || note.Kind != openapi.NotificationKindMention {
		t.Errorf("beside it the mention shows %+v, %v", note, err)
	}
	// A pod of the previous release that takes back the mention gives every row of the message another kind.
	d.SQL(t, "update notifications set kind = 'message' where message_id = $1 and reminder", said.Id)
	if got := told(t, d, bob); len(got) != 1 || got[0].Kind != openapi.NotificationKindReminder {
		t.Errorf("with another kind in the row bob is told %+v, want the reminder", got)
	}
	if shown, err := remind(); err != nil || shown.Kind != openapi.NotificationKindReminder || shown.Title != "Reminder: Ada in #general (Acme)" {
		t.Errorf("with another kind in the row the reminder shows %+v, %v", shown, err)
	}
	if due, waiting := savedBy(t, d, bob, acme, &yes), savedBy(t, d, bob, acme, &no); !slices.Equal(due, []uuid.UUID{said.Id}) || len(waiting) != 0 {
		t.Errorf("due are %v, not due %v", due, waiting)
	}
	// Loud again and unread again, both stand. An edit that no longer names bob takes only the mention.
	if _, err := d.Chat.SetNotificationLevel(t.Context(), bob.Principal(), acme.Id, general.Id, openapi.NotificationLevelUpdate{Level: openapi.Mentions}); err != nil {
		t.Fatal(err)
	}
	read(t, d, bob, acme, general.Id, 0)
	if got := told(t, d, bob); len(got) != 2 {
		t.Errorf("unread again, bob is told %+v, want the mention and the reminder", got)
	}
	if _, err := d.Chat.UpdateMessage(t.Context(), ada.Principal(), acme.Id, general.Id, said.Id, openapi.MessageUpdate{Body: "the numbers, please"}); err != nil {
		t.Fatal(err)
	}
	if got := told(t, d, bob); len(got) != 1 || got[0].Kind != openapi.NotificationKindReminder {
		t.Errorf("without the mention bob is told %+v, want the reminder alone", got)
	}

	// A new time settles the reminder that was due, and so do none and being done.
	saved.Etag = reread(t, d, bob, acme, said.Id).Etag
	saved = change(t, d, bob, acme, saved, openapi.SetReminder(in(2*time.Hour)))
	if saved.Due || len(told(t, d, bob)) != 0 {
		t.Errorf("after a new time: %+v, told %+v", saved, told(t, d, bob))
	}
	passes(t, d, acme, bobMember.Id, said.Id)
	if entry := reread(t, d, bob, acme, said.Id); !entry.Due || len(told(t, d, bob)) != 1 {
		t.Errorf("at the new time: %+v, told %+v", entry, told(t, d, bob))
	}
	saved = change(t, d, bob, acme, saved, openapi.ClearReminder())
	if saved.RemindAt != nil || saved.Due || len(told(t, d, bob)) != 0 {
		t.Errorf("without a reminder: %+v, told %+v", saved, told(t, d, bob))
	}
	change(t, d, bob, acme, saved, openapi.SetReminder(in(time.Hour)))
	passes(t, d, acme, bobMember.Id, said.Id)
	if err := d.Chat.DeleteSavedMessage(t.Context(), bob.AccountID, acme.Id, said.Id); err != nil {
		t.Fatal(err)
	}
	if got := told(t, d, bob); len(got) != 0 {
		t.Errorf("done, bob is still told %+v", got)
	}
}

func reread(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, message uuid.UUID) openapi.SavedMessage {
	t.Helper()
	saved, err := d.Chat.GetSavedMessage(t.Context(), who.AccountID, space.Id, message)
	if err != nil {
		t.Fatalf("%s reads an entry: %v", who.Name, err)
	}
	return saved
}

// A reply is spoken of as one in a thread, and one that was also sent to the channel as standing there, where its link
// leads.
func TestTheReminderOfAReplySaysWhereItStands(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	root := d.Say(t, ada, acme, general.Id, "a question")
	also := true
	for title, inConversation := range map[string]*bool{"Reminder: Ada in a thread in #general (Acme)": nil, "Reminder: Ada in #general (Acme)": &also} {
		reply, _, err := d.Chat.CreateReply(t.Context(), ada.Principal(), acme.Id, general.Id, root.Id,
			openapi.ReplyCreate{ClientId: uuid.New(), Body: "an answer", AlsoInConversation: inConversation})
		if err != nil {
			t.Fatal(err)
		}
		save(t, d, ada, acme, reply.Id, time.Now().Add(time.Hour))
		passes(t, d, acme, reply.Author.Id, reply.Id)
		shown, err := d.Chat.GetReminderNotification(t.Context(), ada.Principal(), acme.Id, reply.Id, "en")
		if err != nil || shown.Title != title || shown.Permalink != reply.Permalink || (shown.ThreadRootId == nil) != (inConversation != nil) {
			t.Errorf("the reminder shows %+v, %v; want the title %q and the link %s", shown, err, title, reply.Permalink)
		}
	}
}

// The entry names the job that reminds: whatever runs besides reminds nobody, and the one that does reminds once.
func TestAReminderComesOnceWhateverItsJobsDo(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	said := d.Say(t, ada, acme, d.MainChannel(t, ada, acme).Id, "later")
	member := said.Author
	saved := save(t, d, ada, acme, said.Id, time.Now().Add(time.Hour))
	first := reminderJob(t, d, member.Id, said.Id)
	change(t, d, ada, acme, saved, openapi.SetReminder(time.Now().Add(2*time.Hour)))
	second := reminderJob(t, d, member.Id, said.Id)
	if first == second || reminders(t, d) != 1 {
		t.Fatalf("jobs %d and %d, %d of them wait; want the new one alone", first, second, reminders(t, d))
	}
	// The old one, had it been running when the time changed.
	works(t, d, acme, member.Id, said.Id, first)
	if got := told(t, d, ada); len(got) != 0 {
		t.Fatalf("the old job reminded: %+v", got)
	}
	passes(t, d, acme, member.Id, said.Id)
	got := told(t, d, ada)
	if len(got) != 1 {
		t.Fatalf("the new job reminded %d times", len(got))
	}
	works(t, d, acme, member.Id, said.Id, second)
	if again := told(t, d, ada); len(again) != 1 || !again[0].CreatedAt.Equal(got[0].CreatedAt) {
		t.Errorf("the same job once more: %+v, want %+v", again, got)
	}
}

// The job of a reminder that waits runs right at the end of a quiet time. Clients leave out what came before that, so the
// reminder is said to come after it, also where its transaction began a moment earlier.
func TestAReminderAtTheVeryEndOfAQuietTimeComesAfterIt(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	said := d.Say(t, ada, acme, d.MainChannel(t, ada, acme).Id, "later")
	member := said.Author.Id
	save(t, d, ada, acme, said.Id, time.Now().Add(time.Hour))
	job := reminderJob(t, d, member, said.Id)
	d.SQL(t, "update saved_messages set remind_at = now() where message_id = $1", said.Id)

	holder := d.Owner(t)
	tx, err := holder.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	if _, err := tx.Exec(t.Context(), "select 1 from saved_messages where message_id = $1 for update", said.Id); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		worker := chat.NewSavedReminderWorker(chat.NewNotifyWorker(d.Chat, d.Presence, true))
		done <- worker.Work(context.Background(), &river.Job[chat.SavedReminderArgs]{
			JobRow: &rivertype.JobRow{ID: job}, Args: chat.SavedReminderArgs{SpaceID: acme.Id, MemberID: member, MessageID: said.Id},
		})
	}()
	for deadline := time.Now().Add(10 * time.Second); d.Count(t, "select count(*) from pg_stat_activity where $1 = any (pg_blocking_pids(pid))", holder.PgConn().PID()) == 0; {
		if len(done) > 0 || time.Now().After(deadline) {
			t.Fatal("the job does not wait for the entry")
		}
		time.Sleep(10 * time.Millisecond)
	}
	// The pause ends while the job waits: its transaction has begun before that.
	ended := time.Now().Add(10 * time.Millisecond).UTC().Truncate(time.Millisecond)
	d.SQL(t, "update accounts set quiet = jsonb_build_object('pausedUntil', $2::text) where id = $1", ada.AccountID, ended.Format(time.RFC3339Nano))
	time.Sleep(time.Until(ended))
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatalf("remind: %v", err)
	}
	if got := told(t, d, ada); len(got) != 1 || !got[0].CreatedAt.After(ended) {
		t.Errorf("ada is told %+v, want the reminder, after %v", got, ended)
	}
}

// Whoever ended the quiet time did so on a pod whose clock is ahead of that of the worker and the database: the reminder
// comes after it all the same.
func TestAReminderComesAfterAnEndThatAnotherClockNoted(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	said := d.Say(t, ada, acme, d.MainChannel(t, ada, acme).Id, "later")
	save(t, d, ada, acme, said.Id, time.Now().Add(time.Hour))
	ended := time.Now().Add(5 * time.Second).UTC().Truncate(time.Millisecond)
	d.SQL(t, "update accounts set quiet = jsonb_build_object('endedAt', $2::text) where id = $1", ada.AccountID, ended.Format(time.RFC3339Nano))
	passes(t, d, acme, said.Author.Id, said.Id)
	if got := told(t, d, ada); len(got) != 1 || !got[0].CreatedAt.After(ended) {
		t.Errorf("ada is told %+v, want the reminder, after %v", got, ended)
	}
}

func TestTheReminderOfWhoIsNotActiveIsNotSignalled(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	said := d.Say(t, ada, acme, d.MainChannel(t, ada, acme).Id, "later")
	save(t, d, bob, acme, said.Id, time.Now().Add(time.Hour))
	be := func(status openapi.MemberUpdateStatus) {
		t.Helper()
		if _, err := d.Spaces.UpdateMember(t.Context(), ada.Actor, acme.Id, bobMember.Id, openapi.MemberUpdate{Status: &status}); err != nil {
			t.Fatal(err)
		}
	}
	be(openapi.MemberUpdateStatusDeactivated)
	passes(t, d, acme, bobMember.Id, said.Id)
	be(openapi.MemberUpdateStatusActive)
	if got := told(t, d, bob); len(got) != 0 {
		t.Errorf("back again, bob is told %+v", got)
	}
	if entry := reread(t, d, bob, acme, said.Id); !entry.Due {
		t.Errorf("back again, the entry is %+v, want it due", entry)
	}
}

// Whatever ends the access to a message ends what was saved of it, with the job, and nothing else.
func TestAnEntryGoesWithTheAccessToItsMessage(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy")
	acme := d.Space(t, ada, "acme")
	bobMember, cyMember := d.Join(t, ada, acme, bob), d.Join(t, ada, acme, cy)
	general, town, doomed := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "town"), d.Channel(t, ada, acme, "doomed")
	for _, channel := range []openapi.Conversation{town, doomed} {
		for who, member := range map[*apptest.Person]openapi.Member{bob: bobMember, cy: cyMember} {
			if _, _, err := d.Chat.AddConversationMember(t.Context(), who.Principal(), acme.Id, channel.Id, member.Id); err != nil {
				t.Fatal(err)
			}
		}
	}
	direct, _, err := d.Chat.OpenDirectConversation(t.Context(), ada.Principal(), acme.Id, openapi.DirectConversationOpen{MemberIds: []uuid.UUID{bobMember.Id}})
	if err != nil {
		t.Fatal(err)
	}
	stays, deleted := d.Say(t, ada, acme, general.Id, "stays"), d.Say(t, ada, acme, general.Id, "goes")
	inTown, inDoomed, whispered := d.Say(t, ada, acme, town.Id, "in town"), d.Say(t, ada, acme, doomed.Id, "in doomed"), d.Say(t, ada, acme, direct.Id, "psst")
	at := time.Now().Add(time.Hour)
	for _, who := range []*apptest.Person{bob, cy} {
		for _, message := range []openapi.Message{stays, deleted, inTown, inDoomed} {
			save(t, d, who, acme, message.Id, at)
		}
	}
	save(t, d, bob, acme, whispered.Id, at)
	left := func(when string, jobs int, bobs, cys []uuid.UUID) {
		t.Helper()
		if got := savedBy(t, d, bob, acme, nil); !slices.Equal(got, bobs) {
			t.Errorf("%s, bob has saved %v, want %v", when, got, bobs)
		}
		if got := savedBy(t, d, cy, acme, nil); !slices.Equal(got, cys) {
			t.Errorf("%s, cy has saved %v, want %v", when, got, cys)
		}
		if entries := d.Count(t, "select count(*) from saved_messages"); entries != jobs || reminders(t, d) != jobs {
			t.Errorf("%s, %d entries and %d jobs are left, want %d", when, entries, reminders(t, d), jobs)
		}
	}

	// One of them is due already: its notification goes as well.
	passes(t, d, acme, bobMember.Id, deleted.Id)
	d.SQL(t, "delete from river.river_job where kind = 'saved_message_reminder' and args->>'memberId' = $1 and args->>'messageId' = $2", bobMember.Id.String(), deleted.Id.String())
	if err := d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, general.Id, deleted.Id); err != nil {
		t.Fatal(err)
	}
	left("after the message was deleted", 7, []uuid.UUID{whispered.Id, inDoomed.Id, inTown.Id, stays.Id}, []uuid.UUID{inDoomed.Id, inTown.Id, stays.Id})
	if n := d.Count(t, "select count(*) from notifications where reminder"); n != 0 {
		t.Errorf("%d reminders of the deleted message are left", n)
	}

	if err := d.Chat.RemoveConversationMember(t.Context(), bob.Principal(), acme.Id, town.Id, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	left("after bob left the channel", 6, []uuid.UUID{whispered.Id, inDoomed.Id, stays.Id}, []uuid.UUID{inDoomed.Id, inTown.Id, stays.Id})

	if err := d.Chat.DeleteConversation(t.Context(), ada.Principal(), acme.Id, doomed.Id); err != nil {
		t.Fatal(err)
	}
	left("after the channel was deleted", 4, []uuid.UUID{whispered.Id, stays.Id}, []uuid.UUID{inTown.Id, stays.Id})

	// Whoever leaves the space keeps their place in the direct messages, but nothing they saved from them.
	if err := d.Spaces.RemoveMember(t.Context(), bob.Actor, acme.Id, bobMember.Id, false); err != nil {
		t.Fatal(err)
	}
	if n := d.Count(t, "select count(*) from saved_messages where member_id = $1", bobMember.Id); n != 0 || reminders(t, d) != 2 {
		t.Errorf("after bob left the space %d of his entries and %d jobs are left, want none and cy's two", n, reminders(t, d))
	}
	if got := savedBy(t, d, cy, acme, nil); !slices.Equal(got, []uuid.UUID{inTown.Id, stays.Id}) {
		t.Errorf("after bob left the space cy has saved %v", got)
	}
}

func TestSavingKeepsToTheLimit(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	first := d.Say(t, ada, acme, general.Id, "one")
	one, two := save(t, d, bob, acme, first.Id), d.Say(t, ada, acme, general.Id, "two")
	d.SQL(t, `
		with said as (
			insert into messages (space_id, id, conversation_id, seq, author_id, client_id, body)
			select m.space_id, gen_random_uuid(), m.conversation_id, 1000 + n, m.author_id, gen_random_uuid(), 'more'
			from messages m, generate_series(1, $2) n
			where m.id = $1
			returning space_id, id, conversation_id)
		insert into saved_messages (space_id, member_id, message_id, conversation_id)
		select space_id, $3, id, conversation_id from said`, first.Id, chat.MaxSavedMessagesPerMember-1, bobMember.Id)
	put := func(who *apptest.Person, message uuid.UUID) error {
		_, _, err := d.Chat.PutSavedMessage(t.Context(), who.AccountID, acme.Id, message, nil, openapi.SavedMessageUpdate{})
		return err
	}
	if err := put(bob, two.Id); !apptest.Refused(err, apierror.CodeLimitReached) {
		t.Errorf("one more than allowed: %v", err)
	}
	marks, err := d.Chat.ListSavedMessageMarks(t.Context(), bob.AccountID, acme.Id)
	if err != nil || len(marks.Items) != chat.MaxSavedMessagesPerMember {
		t.Errorf("%d marks, %v, want all entries at once", len(marks.Items), err)
	}
	// What is there already stays within reach, and the limit is each member's own.
	change(t, d, bob, acme, one, openapi.SetReminder(time.Now().Add(time.Hour)))
	if err := put(bob, first.Id); err != nil {
		t.Errorf("saving one that is there again: %v", err)
	}
	if err := put(ada, two.Id); err != nil {
		t.Errorf("ada saves her first: %v", err)
	}
	if err := d.Chat.DeleteSavedMessage(t.Context(), bob.AccountID, acme.Id, first.Id); err != nil {
		t.Fatal(err)
	}
	if err := put(bob, two.Id); err != nil {
		t.Errorf("after one is done: %v", err)
	}
}

// Who is not at a browser when the reminder comes gets it by e-mail, if it still stands 15 minutes later.
func TestAReminderIsSaidByEmail(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	said := d.Say(t, ada, acme, general.Id, "a secret")
	read(t, d, bob, acme, general.Id, said.Seq)
	saved := save(t, d, bob, acme, said.Id, time.Now().Add(time.Hour))
	digest := func() {
		t.Helper()
		d.SQL(t, "update notifications set created_at = created_at - interval '16 minutes'")
		err := chat.NewDigestWorker(d.Chat, d.Presence, d.Outbox).Work(t.Context(), &river.Job[chat.DigestArgs]{
			JobRow: &rivertype.JobRow{ID: 1}, Args: chat.DigestArgs{SpaceID: acme.Id, MemberID: bobMember.Id},
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	passes(t, d, acme, bobMember.Id, said.Id)
	if n := d.Count(t, "select count(*) from river.river_job where kind = 'notification_digest'"); n != 1 {
		t.Fatalf("%d jobs for the e-mail, want one", n)
	}
	digest()
	sent := d.Outbox.To("bob@example.com")
	if len(sent) != 1 || !strings.Contains(sent[0].Body, "– #general: 1 reminder\n") || strings.Contains(sent[0].Body, "secret") {
		t.Fatalf("e-mails = %+v, want one that counts the reminder and quotes nothing", sent)
	}
	// The message is read: the e-mail does not claim otherwise.
	if sent[0].Subject != "Reminder in the space “Acme”" || strings.Contains(sent[0].Body, "not read") {
		t.Errorf("e-mail = %q\n%s", sent[0].Subject, sent[0].Body)
	}
	// Said once is said, and what the member dealt with in time is not said at all; nor is it to who was there.
	digest()
	saved = change(t, d, bob, acme, saved, openapi.SetReminder(time.Now().Add(time.Hour)))
	passes(t, d, acme, bobMember.Id, said.Id)
	change(t, d, bob, acme, saved, openapi.SetReminder(time.Now().Add(time.Hour)))
	digest()
	d.Presence.Set(bobMember.Id, openapi.Online)
	passes(t, d, acme, bobMember.Id, said.Id)
	d.Presence.Set(bobMember.Id, openapi.Offline)
	digest()
	if got := d.Outbox.To("bob@example.com"); len(got) != 1 {
		t.Errorf("%d e-mails, want still one", len(got))
	}
}

// A note to oneself can be saved as well. Nobody else is in that conversation, so the e-mail names it after its reader, as
// the web client does.
func TestTheReminderOfANoteToOneself(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	note := d.Say(t, bob, acme, own(t, d, bob, acme, bobMember.Id).Id, "buy cheese")
	save(t, d, bob, acme, note.Id, time.Now().Add(time.Hour))
	passes(t, d, acme, bobMember.Id, note.Id)
	if refs := told(t, d, bob); len(refs) != 1 || refs[0].MessageId != note.Id || refs[0].Kind != openapi.NotificationKindReminder {
		t.Fatalf("notifications = %+v, want the reminder of the note", refs)
	}
	d.SQL(t, "update notifications set created_at = created_at - interval '16 minutes'")
	err := chat.NewDigestWorker(d.Chat, d.Presence, d.Outbox).Work(t.Context(), &river.Job[chat.DigestArgs]{
		JobRow: &rivertype.JobRow{ID: 1}, Args: chat.DigestArgs{SpaceID: acme.Id, MemberID: bobMember.Id},
	})
	if err != nil {
		t.Fatal(err)
	}
	want := "– " + bobMember.Name + " (you): 1 reminder\n"
	if sent := d.Outbox.To("bob@example.com"); len(sent) != 1 || !strings.Contains(sent[0].Body, want) {
		t.Errorf("e-mails = %+v, want one with %q", sent, want)
	}
}

// Changes need the version that was read; a call that asks for what is there finds it done.
func TestAChangedReminderNeedsTheVersionThatWasRead(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	said := d.Say(t, ada, acme, d.MainChannel(t, ada, acme).Id, "later")
	at := time.Now().Add(time.Hour).UTC().Truncate(time.Microsecond)
	saved := save(t, d, ada, acme, said.Id, at)
	put := func(ifMatch *string, to openapi.ReminderUpdate) (openapi.SavedMessage, error) {
		got, _, err := d.Chat.PutSavedMessage(t.Context(), ada.AccountID, acme.Id, said.Id, ifMatch, openapi.SavedMessageUpdate{RemindAt: to})
		return got, err
	}
	later := openapi.SetReminder(at.Add(time.Hour))
	if _, err := put(nil, later); !apptest.Refused(err, apierror.CodePreconditionRequired) {
		t.Errorf("without a version: %v", err)
	}
	if got, err := put(nil, openapi.SetReminder(at)); err != nil || got.Etag != saved.Etag {
		t.Errorf("the same time again = %+v, %v", got, err)
	}
	change(t, d, ada, acme, saved, later)
	if _, err := put(&saved.Etag, openapi.ClearReminder()); !apptest.Refused(err, apierror.CodePreconditionFailed) {
		t.Errorf("with an old version: %v", err)
	}
	for name, ahead := range map[string]time.Duration{"30 seconds": 30 * time.Second, "the past": -time.Hour, "121 days": 121 * 24 * time.Hour} {
		if _, err := put(&saved.Etag, openapi.SetReminder(time.Now().Add(ahead))); !apptest.Refused(err, apierror.CodeInvalidRequest, "remindAt: invalid") {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, err := put(&saved.Etag, openapi.ReminderUpdate(`"tomorrow"`)); !apptest.Refused(err, apierror.CodeInvalidRequest, "remindAt: invalid") {
		t.Errorf("no time: %v", err)
	}
	if err := d.Chat.DeleteSavedMessage(t.Context(), ada.AccountID, acme.Id, said.Id); err != nil {
		t.Fatal(err)
	}
	if _, err := put(&saved.Etag, later); !apptest.Refused(err, apierror.CodePreconditionFailed) {
		t.Errorf("a version of an entry that is gone: %v", err)
	}
	// Saved again elsewhere, it is another entry: who saw only the old one does not change its reminder.
	again := save(t, d, ada, acme, said.Id, at)
	if _, err := put(&saved.Etag, later); !apptest.Refused(err, apierror.CodePreconditionFailed) {
		t.Errorf("a version of the entry before this one: %v", err)
	}
	if got := reread(t, d, ada, acme, said.Id); got.Etag != again.Etag || !got.RemindAt.Equal(at) {
		t.Errorf("after that the entry is %+v, want %+v", got, again)
	}
	// A time just far enough ahead when it was set: the call repeated a moment later still finds its result.
	d.SQL(t, "update saved_messages set remind_at = date_trunc('second', now()) + interval '30 seconds' where message_id = $1", said.Id)
	soon := reread(t, d, ada, acme, said.Id)
	if got, err := put(&again.Etag, openapi.SetReminder(*soon.RemindAt)); err != nil || !got.RemindAt.Equal(*soon.RemindAt) {
		t.Errorf("the time it has already = %+v, %v", got, err)
	}
}
