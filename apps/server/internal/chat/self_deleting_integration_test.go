//go:build integration

package chat_test

import (
	"errors"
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
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// Messages that delete themselves (docs/specification.md 3.7). The routes, the setting and what leaves the installation
// have their tests in internal/api.

// allowsSelfDeleting switches self-deleting messages on or off in a space, as an owner does.
func allowsSelfDeleting(t *testing.T, d *apptest.Domain, space openapi.Space, allowed bool) {
	t.Helper()
	d.SQL(t, "update spaces set self_deleting_messages = $2 where id = $1", space.Id, allowed)
}

func covering(text string, seconds openapi.ReadableSeconds) openapi.ConversationMessageCreate {
	return openapi.ConversationMessageCreate{ClientId: uuid.New(), Body: text, SelfDeleting: &openapi.SelfDeletingCreate{ReadableSeconds: seconds}}
}

// covers sends a message that deletes itself, readable for ten minutes.
func covers(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation uuid.UUID, text string) openapi.Message {
	t.Helper()
	message, created, err := d.Chat.CreateMessage(t.Context(), who.Principal(), space.Id, conversation, covering(text, openapi.ReadableForTenMinutes))
	if err != nil || !created {
		t.Fatalf("%s sends a self-deleting message: created %t, %v", who.Name, created, err)
	}
	return message
}

func opens(t *testing.T, d *apptest.Domain, who *apptest.Person, message openapi.Message, space openapi.Space) openapi.OpenedMessage {
	t.Helper()
	opened, err := d.Chat.OpenMessage(t.Context(), who.AccountID, space.Id, message.ConversationId, message.Id)
	if err != nil {
		t.Fatalf("%s opens the message: %v", who.Name, err)
	}
	return opened
}

// cannotOpen checks the code that who gets instead of the text.
func cannotOpen(t *testing.T, d *apptest.Domain, who *apptest.Person, message openapi.Message, space openapi.Space, code apierror.Code) {
	t.Helper()
	if opened, err := d.Chat.OpenMessage(t.Context(), who.AccountID, space.Id, message.ConversationId, message.Id); !apptest.Refused(err, code) {
		t.Errorf("%s opens the message: %+v, %v; want %s", who.Name, opened, err, code)
	}
}

// openedBefore moves what a member has opened into the past.
func openedBefore(t *testing.T, d *apptest.Domain, message openapi.Message, member uuid.UUID, ago time.Duration) {
	t.Helper()
	d.SQL(t, "update message_openings set opened_at = clock_timestamp() - $3::interval where message_id = $1 and member_id = $2", message.Id, member, ago)
}

// ends works the jobs that end a message, each as if its moment had come.
func ends(t *testing.T, d *apptest.Domain, message openapi.Message, space openapi.Space) {
	t.Helper()
	if err := endsAt(t, d, message, space, time.Now().Add(-time.Minute)); err != nil {
		t.Fatalf("end of the message: %v", err)
	}
}

func endsAt(t *testing.T, d *apptest.Domain, message openapi.Message, space openapi.Space, at time.Time) error {
	t.Helper()
	return chat.NewSelfDeletingEndWorker(d.Chat).Work(t.Context(), &river.Job[chat.SelfDeletingEndArgs]{
		JobRow: &rivertype.JobRow{}, Args: chat.SelfDeletingEndArgs{SpaceID: space.Id, MessageID: message.Id, At: at},
	})
}

// openedOf counts for the author who has opened a message.
func openedOf(t *testing.T, d *apptest.Domain, author *apptest.Person, message openapi.Message, space openapi.Space) [2]int {
	t.Helper()
	count, err := d.Chat.CountMessageOpenings(t.Context(), author.AccountID, space.Id, message.ConversationId, message.Id)
	if err != nil {
		t.Fatalf("%s counts the openings: %v", author.Name, err)
	}
	return [2]int{count.Opened, count.Readers}
}

// openings are what who has opened, the latest first, with the seconds left.
func openings(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space) []openapi.MessageOpening {
	t.Helper()
	list, err := d.Chat.ListMessageOpenings(t.Context(), who.AccountID, space.Id, nil, nil)
	if err != nil {
		t.Fatalf("openings of %s: %v", who.Name, err)
	}
	return list.Items
}

func TestTheTextOfASelfDeletingMessageComesOnlyToWhoeverOpensIt(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	d.Join(t, ada, acme, cy)
	general := d.MainChannel(t, ada, acme)
	allowsSelfDeleting(t, d, acme, true)

	create := covering("the door says 4711 to "+at(bobMember), openapi.ReadableForAnHour)
	sent, created, err := d.Chat.CreateMessage(t.Context(), ada.Principal(), acme.Id, general.Id, create)
	if err != nil || !created {
		t.Fatalf("created %t, %v", created, err)
	}
	// Covered for everybody, also in the answer to its author, and without a word about whom it names.
	covered := func(what string, message openapi.Message) {
		t.Helper()
		if message.Id != sent.Id || message.Body != "" || len(message.Mentions) != 0 || message.MentionsAll || message.SelfDeleting == nil ||
			message.SelfDeleting.ReadableSeconds != openapi.ReadableForAnHour || !message.SelfDeleting.EndsAt.Equal(message.CreatedAt.Add(7*day)) {
			t.Errorf("%s: %+v, %+v", what, message, message.SelfDeleting)
		}
	}
	covered("the answer", sent)
	for _, who := range []*apptest.Person{ada, bob} {
		list, err := d.Chat.ListMessages(t.Context(), who.Principal(), acme.Id, general.Id, nil, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		covered("the history of "+who.Name, list.Items[len(list.Items)-1])
		covered("the message by its ID for "+who.Name, shown(t, d, who, acme, sent))
	}
	// Sent once more, as after an answer that did not arrive: the one there is, also when an owner has closed the space
	// to them since.
	allowsSelfDeleting(t, d, acme, false)
	again, created, err := d.Chat.CreateMessage(t.Context(), ada.Principal(), acme.Id, general.Id, create)
	if err != nil || created {
		t.Fatalf("sent again: created %t, %v", created, err)
	}
	covered("the message sent again", again)

	if got := openedOf(t, d, ada, sent, acme); got != [2]int{0, 2} {
		t.Errorf("%v have opened it before anybody has", got)
	}
	// One that exists runs out, whatever the setting says now.
	first := opens(t, d, bob, sent, acme)
	if first.Body != create.Body || first.SecondsLeft != 3600 || len(first.Mentions) != 1 || first.Mentions[0].Id != bobMember.Id {
		t.Errorf("bob opens %+v", first)
	}
	covered("the message once it is opened", shown(t, d, bob, acme, sent))
	// Opening again does not start the time anew.
	openedBefore(t, d, sent, bobMember.Id, 50*time.Minute)
	if got := opens(t, d, bob, sent, acme); got.Body != create.Body || got.SecondsLeft < 590 || got.SecondsLeft > 600 {
		t.Errorf("bob opens it again: %+v", got)
	}
	if got := openings(t, d, bob, acme); len(got) != 1 || got[0].MessageId != sent.Id || got[0].SecondsLeft < 590 || got[0].SecondsLeft > 600 {
		t.Errorf("bob has opened %+v", got)
	}
	// The time of one reader says nothing about another, and only the author learns how many there are.
	if got := openings(t, d, cy, acme); len(got) != 0 {
		t.Errorf("cy has opened %+v", got)
	}
	if got := openedOf(t, d, ada, sent, acme); got != [2]int{1, 2} {
		t.Errorf("%v have opened it, want one of two", got)
	}
	for _, who := range []*apptest.Person{bob, cy} {
		if _, err := d.Chat.CountMessageOpenings(t.Context(), who.AccountID, acme.Id, general.Id, sent.Id); !apptest.Refused(err, apierror.CodeForbidden) {
			t.Errorf("%s asks how many have opened it: %v", who.Name, err)
		}
	}
	// To the moment, and without the job.
	openedBefore(t, d, sent, bobMember.Id, time.Hour)
	cannotOpen(t, d, bob, sent, acme, apierror.CodeOpeningEnded)
	if got := openings(t, d, bob, acme); len(got) != 1 || got[0].SecondsLeft != 0 {
		t.Errorf("bob has opened %+v", got)
	}
	if got := opens(t, d, cy, sent, acme); got.SecondsLeft != 3600 {
		t.Errorf("cy opens %+v", got)
	}
	// Its author reads it all the time, and is nobody who has opened it.
	if got := opens(t, d, ada, sent, acme); got.Body != create.Body || got.SecondsLeft < 7*86400-60 || got.SecondsLeft > 7*86400 {
		t.Errorf("ada reads %+v", got)
	}
	if got := openedOf(t, d, ada, sent, acme); got != [2]int{2, 2} {
		t.Errorf("%v have opened it, want both", got)
	}

	// What does not delete itself has nothing to open.
	plain := d.Say(t, ada, acme, general.Id, "in the open")
	cannotOpen(t, d, bob, plain, acme, apierror.CodeNotFound)
	if _, err := d.Chat.CountMessageOpenings(t.Context(), ada.AccountID, acme.Id, general.Id, plain.Id); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("ada counts who has opened a plain message: %v", err)
	}
	if plain.SelfDeleting != nil {
		t.Errorf("a plain message deletes itself: %+v", plain.SelfDeleting)
	}
}

// Only the text itself stands in the database, in one place, whatever hangs on the message; after the end, nothing does.
func TestNothingButItsOwnTableHoldsTheTextOfASelfDeletingMessage(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	allowsSelfDeleting(t, d, acme, true)
	if _, err := d.Chat.PutDraft(t.Context(), ada.AccountID, acme.Id, general.Id, nil, openapi.DraftUpdate{Text: "zucchini, half of it", Mentions: []openapi.DraftMention{}}); err != nil {
		t.Fatal(err)
	}
	if got := holding(t, d, "zucchini"); !slices.Contains(got, "drafts.text") {
		t.Fatalf("the draft stands in %q: the test shows nothing otherwise", got)
	}

	sent := covers(t, d, ada, acme, general.Id, "zucchini for "+at(bobMember)+", see https://zucchini.example/safe")
	notifies(t, d, acme, sent)
	reacts(t, d, bob, acme, sent, "👍")
	if got := opens(t, d, bob, sent, acme); !strings.Contains(got.Body, "zucchini") {
		t.Fatalf("bob reads %+v", got)
	}
	if got := holding(t, d, "zucchini"); !slices.Equal(got, []string{"self_deleting_messages.body"}) {
		t.Errorf("the text stands in %q", got)
	}
	// Nor does a search that only says what a message must not contain.
	for _, query := range []string{"zucchini", "-broccoli"} {
		if got := hits(t, d, bob, acme, general.Id, query, chat.SearchFilter{}); len(got) != 0 {
			t.Errorf("the search for %s finds %q", query, got)
		}
	}
	// The mention notifies bob, and what is told about it does not say what it says.
	if got := told(t, d, bob); len(got) != 1 || got[0].MessageId != sent.Id || got[0].Kind != openapi.NotificationKindMention {
		t.Errorf("bob is notified about %+v", got)
	}
	notification, err := d.Chat.GetNotification(t.Context(), bob.Principal(), acme.Id, sent.Id, "de")
	if err != nil || notification.Body != "Selbstlöschende Nachricht" {
		t.Errorf("the notification says %+v, %v", notification, err)
	}

	openedBefore(t, d, sent, bobMember.Id, 10*time.Minute)
	ends(t, d, sent, acme)
	if got := holding(t, d, "zucchini"); len(got) != 0 {
		t.Errorf("after the end, the text is left in %q", got)
	}
	if n := d.Count(t, "select count(*) from message_openings"); n != 0 {
		t.Errorf("%d openings are left", n)
	}
	if got := history(t, d, bob, acme, general.Id); !slices.Equal(got, []string{"-"}) {
		t.Errorf("the channel says %q", got)
	}
	if got := told(t, d, bob); len(got) != 0 {
		t.Errorf("bob is still notified about %+v", got)
	}
	for _, who := range []*apptest.Person{ada, bob} {
		cannotOpen(t, d, who, sent, acme, apierror.CodeNotFound)
	}
}

// The message goes for everybody once nobody is left who could open or read it, or after seven days, or with the period
// of the space; and before that whenever somebody deletes it who may.
func TestASelfDeletingMessageGoesWhenItsTimeHasCome(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy")
	acme := d.Space(t, ada, "acme")
	bobMember, cyMember := d.Join(t, ada, acme, bob), d.Join(t, ada, acme, cy)
	general := d.MainChannel(t, ada, acme)
	allowsSelfDeleting(t, d, acme, true)
	gone := func(message openapi.Message) bool {
		t.Helper()
		left := d.Count(t, "select count(*) from self_deleting_messages where message_id = $1", message.Id)
		_, err := d.Chat.GetMessage(t.Context(), ada.Principal(), acme.Id, general.Id, message.Id)
		if (left == 0) != apptest.Refused(err, apierror.CodeNotFound) {
			t.Fatalf("the message and its text do not go together: %d texts, %v", left, err)
		}
		return left == 0
	}
	jobs := func(message openapi.Message) int {
		t.Helper()
		return d.Count(t, "select count(*) from river.river_job where kind = 'self_deleting_end' and args->>'messageId' = $1::text", message.Id.String())
	}

	both := covers(t, d, ada, acme, general.Id, "for both")
	if n := jobs(both); n != 1 {
		t.Errorf("%d jobs wait for the end, want one", n)
	}
	ends(t, d, both, acme)
	opens(t, d, bob, both, acme)
	opens(t, d, bob, both, acme)
	if n := jobs(both); n != 2 {
		t.Errorf("%d jobs wait after bob has opened it twice, want one more", n)
	}
	// While somebody may still read it, and while somebody has not opened it.
	ends(t, d, both, acme)
	openedBefore(t, d, both, bobMember.Id, 10*time.Minute)
	ends(t, d, both, acme)
	opens(t, d, cy, both, acme)
	ends(t, d, both, acme)
	if gone(both) {
		t.Fatal("the message is gone while cy reads it")
	}
	openedBefore(t, d, both, cyMember.Id, 10*time.Minute)
	ends(t, d, both, acme)
	if !gone(both) {
		t.Error("the message is there although everybody has read it")
	}
	// Once more, as after a pod that died: nothing to do.
	ends(t, d, both, acme)

	// Whoever has left does not hold it.
	left := covers(t, d, ada, acme, general.Id, "bob alone")
	opens(t, d, bob, left, acme)
	openedBefore(t, d, left, bobMember.Id, 10*time.Minute)
	d.SQL(t, "update memberships set status = 'deactivated' where id = $1", cyMember.Id)
	ends(t, d, left, acme)
	if !gone(left) {
		t.Error("the message waits for somebody who is not active")
	}
	d.SQL(t, "update memberships set status = 'active' where id = $1", cyMember.Id)

	// Nobody has opened it: to the moment, whether or not a job has run.
	ignored := covers(t, d, ada, acme, general.Id, "for nobody")
	if !ignored.SelfDeleting.EndsAt.Equal(ignored.CreatedAt.Add(7 * day)) {
		t.Errorf("ends at %s, was sent at %s", ignored.SelfDeleting.EndsAt, ignored.CreatedAt)
	}
	d.SQL(t, "update self_deleting_messages set ends_at = clock_timestamp() where message_id = $1", ignored.Id)
	for _, who := range []*apptest.Person{ada, bob} {
		cannotOpen(t, d, who, ignored, acme, apierror.CodeOpeningEnded)
	}
	if n := d.Count(t, "select count(*) from message_openings where message_id = $1", ignored.Id); n != 0 {
		t.Error("an opening is noted after the end")
	}
	ends(t, d, ignored, acme)
	if !gone(ignored) {
		t.Error("the message is there after its end")
	}
	// A job that comes before its moment, by a clock that runs ahead, waits.
	early := covers(t, d, ada, acme, general.Id, "too early")
	d.SQL(t, "update self_deleting_messages set ends_at = clock_timestamp() + interval '1 minute' where message_id = $1", early.Id)
	var snooze *rivertype.JobSnoozeError
	if err := endsAt(t, d, early, acme, time.Now().Add(time.Minute)); !errors.As(err, &snooze) || snooze.Duration < 50*time.Second || snooze.Duration > 70*time.Second || gone(early) {
		t.Errorf("a job before its moment: %v", err)
	}

	// Its author deletes it at any time, and so does whoever moderates, without having read it.
	d.SQL(t, "update memberships set role = 'admin' where id = $1", bobMember.Id)
	for _, who := range []*apptest.Person{ada, bob} {
		deleted := covers(t, d, ada, acme, general.Id, "never mind")
		opens(t, d, cy, deleted, acme)
		if err := d.Chat.DeleteMessage(t.Context(), who.Principal(), acme.Id, general.Id, deleted.Id); err != nil {
			t.Fatal(err)
		}
		if !gone(deleted) {
			t.Errorf("the text is there after %s has deleted the message", who.Name)
		}
		cannotOpen(t, d, cy, deleted, acme, apierror.CodeNotFound)
	}
	// A pod of the release before deletes the message and knows nothing of its text: the job takes it along.
	forgotten := covers(t, d, ada, acme, general.Id, "left behind")
	d.SQL(t, "update messages set deleted_at = now() where id = $1", forgotten.Id)
	d.SQL(t, "update self_deleting_messages set ends_at = clock_timestamp() where message_id = $1", forgotten.Id)
	cannotOpen(t, d, bob, forgotten, acme, apierror.CodeNotFound)
	ends(t, d, forgotten, acme)
	if !gone(forgotten) {
		t.Error("the text of a deleted message is left")
	}

	// A shorter period of the space wins: it says so from the beginning, and nothing stays.
	keeps(t, d, acme, 3, 0)
	short := covers(t, d, ada, acme, general.Id, "until retention")
	if !short.SelfDeleting.EndsAt.Equal(short.CreatedAt.Add(3 * day)) {
		t.Errorf("ends at %s, was sent at %s", short.SelfDeleting.EndsAt, short.CreatedAt)
	}
	opens(t, d, bob, short, acme)
	saidBefore(t, d, 3*day, short)
	expires(t, d, acme)
	if !gone(short) || d.Count(t, "select count(*) from messages where id = $1", short.Id) != 0 {
		t.Error("retention has left something of the message")
	}
}

// Whoever belonged to the conversation when the message was sent opens it, as long as they do; whoever came later sees
// that it is there.
func TestOnlyWhoWasThereOpensASelfDeletingMessage(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy, dan, eve := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy"), d.Person(t, "dan"), d.Person(t, "eve")
	acme, globex := d.Space(t, ada, "acme"), d.Space(t, eve, "globex")
	bobMember := d.Join(t, ada, acme, bob)
	danMember := d.Join(t, ada, acme, dan)
	d.SQL(t, "update memberships set role = 'guest' where id = $1", danMember.Id)
	general, town := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "town")
	allowsSelfDeleting(t, d, acme, true)

	sent := covers(t, d, ada, acme, general.Id, "for those who are here, "+at(bobMember))
	d.Join(t, ada, acme, cy)
	if got := shown(t, d, cy, acme, sent); got.SelfDeleting == nil || got.Body != "" {
		t.Errorf("whoever comes later sees %+v", got)
	}
	cannotOpen(t, d, cy, sent, acme, apierror.CodeForbidden)
	// A guest is one of them.
	if got := opens(t, d, dan, sent, acme); !strings.HasPrefix(got.Body, "for those") {
		t.Errorf("the guest reads %+v", got)
	}
	if got := openedOf(t, d, ada, sent, acme); got != [2]int{1, 2} {
		t.Errorf("%v have opened it, want one of two", got)
	}
	// Not in the space, not in the channel, a message of another channel.
	if _, err := d.Chat.OpenMessage(t.Context(), eve.AccountID, acme.Id, general.Id, sent.Id); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("somebody outside: %v", err)
	}
	for _, path := range [][3]uuid.UUID{{globex.Id, general.Id, sent.Id}, {globex.Id, d.MainChannel(t, eve, globex).Id, sent.Id}} {
		if _, err := d.Chat.OpenMessage(t.Context(), eve.AccountID, path[0], path[1], path[2]); !apptest.Refused(err, apierror.CodeNotFound) {
			t.Errorf("from another space: %v", err)
		}
	}
	if _, err := d.Chat.OpenMessage(t.Context(), ada.AccountID, acme.Id, town.Id, sent.Id); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("through another channel: %v", err)
	}
	elsewhere := covers(t, d, ada, acme, town.Id, "for nobody else")
	cannotOpen(t, d, bob, elsewhere, acme, apierror.CodeForbidden)

	// Whoever leaves and comes back came later, also if they had opened it.
	if _, _, err := d.Chat.AddConversationMember(t.Context(), bob.Principal(), acme.Id, town.Id, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	second := covers(t, d, ada, acme, town.Id, "for bob")
	opens(t, d, bob, second, acme)
	if err := d.Chat.RemoveConversationMember(t.Context(), bob.Principal(), acme.Id, town.Id, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	cannotOpen(t, d, bob, second, acme, apierror.CodeForbidden)
	if got := openings(t, d, bob, acme); len(got) != 0 {
		t.Errorf("bob still lists %+v of a channel he has left", got)
	}
	if _, _, err := d.Chat.AddConversationMember(t.Context(), bob.Principal(), acme.Id, town.Id, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	cannotOpen(t, d, bob, second, acme, apierror.CodeForbidden)
	if got := openedOf(t, d, ada, second, acme); got != [2]int{1, 1} {
		t.Errorf("%v have opened it, want the one who has left", got)
	}
	// An archived channel is still read.
	closed := true
	current := d.Conversation(t, ada, acme, town.Id)
	third := covers(t, d, ada, acme, town.Id, "before the end of the channel")
	if _, err := d.Chat.UpdateConversation(t.Context(), ada.Principal(), acme.Id, town.Id, &current.Etag, openapi.ConversationUpdate{Archived: &closed}); err != nil {
		t.Fatal(err)
	}
	if got := opens(t, d, bob, third, acme); got.Body != "before the end of the channel" {
		t.Errorf("in an archived channel: %+v", got)
	}
	openedBefore(t, d, third, bobMember.Id, time.Hour)
	ends(t, d, third, acme)
	if n := d.Count(t, "select count(*) from self_deleting_messages where message_id = $1", third.Id); n != 0 {
		t.Error("in an archived channel, the text is left after the end")
	}
}

func TestOnlyAPersonSendsASelfDeletingMessageAndOnlyWhereItMayGo(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	d.SQL(t, "update memberships set role = 'admin' where id = $1", bobMember.Id)
	general := d.MainChannel(t, ada, acme)
	said := d.Say(t, ada, acme, general.Id, "in the open")
	send := func(who tenant.Principal, conversation uuid.UUID, change func(*openapi.ConversationMessageCreate)) error {
		t.Helper()
		body := covering("a secret", openapi.ReadableForAMinute)
		if change != nil {
			change(&body)
		}
		_, _, err := d.Chat.CreateMessage(t.Context(), who, acme.Id, conversation, body)
		return err
	}
	// Off by default, for an owner and an admin as well.
	for _, who := range []*apptest.Person{ada, bob} {
		if err := send(who.Principal(), general.Id, nil); !apptest.Refused(err, apierror.CodeForbidden) {
			t.Errorf("%s in a space that does not allow it: %v", who.Name, err)
		}
	}
	allowsSelfDeleting(t, d, acme, true)
	mine := own(t, d, ada, acme, acme.Membership.MemberId)
	for name, test := range map[string]struct {
		conversation uuid.UUID
		change       func(*openapi.ConversationMessageCreate)
		field        string
	}{
		"the chat with oneself": {mine.Id, nil, "selfDeleting: not_allowed"},
		"a time of one's own":   {general.Id, func(b *openapi.ConversationMessageCreate) { b.SelfDeleting.ReadableSeconds = 61 }, "selfDeleting: invalid"},
		"no time":               {general.Id, func(b *openapi.ConversationMessageCreate) { b.SelfDeleting.ReadableSeconds = 0 }, "selfDeleting: invalid"},
		"a file":                {general.Id, func(b *openapi.ConversationMessageCreate) { b.Attachments = &[]uuid.UUID{uuid.New()} }, "attachments: not_allowed"},
		"a forwarded message": {general.Id, func(b *openapi.ConversationMessageCreate) {
			b.Forward = &openapi.ForwardCreate{MessageId: said.Id}
		}, "forward: not_allowed"},
		"a request to acknowledge it": {general.Id, func(b *openapi.ConversationMessageCreate) {
			urgent, asks := openapi.Urgent, true
			b.Priority, b.AcknowledgementRequested = &urgent, &asks
		}, "acknowledgementRequested: not_allowed"},
		"no text": {general.Id, func(b *openapi.ConversationMessageCreate) { b.Body = " " }, "body: required"},
	} {
		if err := send(ada.Principal(), test.conversation, test.change); !apptest.Refused(err, apierror.CodeInvalidRequest, test.field) {
			t.Errorf("%s: %v", name, err)
		}
	}
	// A reply that asks for it is refused: it would stand in the open.
	_, _, err := d.Chat.CreateReply(t.Context(), ada.Principal(), acme.Id, general.Id, said.Id, openapi.ReplyCreate{
		ClientId: uuid.New(), Body: "a secret", SelfDeleting: &openapi.SelfDeletingCreate{ReadableSeconds: openapi.ReadableForAMinute},
	})
	if !apptest.Refused(err, apierror.CodeInvalidRequest, "selfDeleting: not_allowed") {
		t.Errorf("a reply: %v", err)
	}
	if got := holding(t, d, "a secret"); len(got) != 0 {
		t.Errorf("what was refused stands in %q", got)
	}
	if err := send(bob.Principal(), general.Id, nil); err != nil {
		t.Errorf("a member of a space that allows it: %v", err)
	}
	// Restricted posting counts as for every message.
	d.SQL(t, "update conversations set posting_restricted = true where id = $1", general.Id)
	d.SQL(t, "update memberships set role = 'member' where id = $1", bobMember.Id)
	if err := send(bob.Principal(), general.Id, nil); !apptest.Refused(err, apierror.CodePostingRestricted) {
		t.Errorf("where only certain people may post: %v", err)
	}
}

// Whatever would keep something of the message, or say something about its text, is refused; a reaction is not.
func TestWhatASelfDeletingMessageTakesNoPartIn(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	allowsSelfDeleting(t, d, acme, true)
	sent := covers(t, d, ada, acme, general.Id, "a secret")
	opens(t, d, bob, sent, acme)

	forbidden := map[string]error{}
	_, forbidden["edit"] = d.Chat.UpdateMessage(t.Context(), ada.Principal(), acme.Id, general.Id, sent.Id, openapi.MessageUpdate{Body: "another secret"})
	_, _, forbidden["reply"] = d.Chat.CreateReply(t.Context(), bob.Principal(), acme.Id, general.Id, sent.Id, openapi.ReplyCreate{ClientId: uuid.New(), Body: "thanks"})
	_, _, forbidden["scheduled reply"] = d.Chat.CreateScheduledMessage(t.Context(), bob.Principal(), acme.Id, general.Id, openapi.ScheduledMessageCreate{
		ClientId: uuid.New(), Body: "thanks", ThreadRootId: &sent.Id, SendAt: time.Now().Add(time.Hour),
	})
	_, forbidden["pin"] = d.Chat.PinMessage(t.Context(), bob.Principal(), acme.Id, general.Id, sent.Id)
	_, _, forbidden["save"] = d.Chat.PutSavedMessage(t.Context(), bob.AccountID, acme.Id, sent.Id, nil, openapi.SavedMessageUpdate{})
	for what, err := range forbidden {
		if !apptest.Refused(err, apierror.CodeForbidden) {
			t.Errorf("%s: %v", what, err)
		}
	}
	_, _, err := d.Chat.CreateMessage(t.Context(), bob.Principal(), acme.Id, general.Id, openapi.ConversationMessageCreate{
		ClientId: uuid.New(), Body: "look", Forward: &openapi.ForwardCreate{MessageId: sent.Id},
	})
	if !apptest.Refused(err, apierror.CodeInvalidRequest, "forward: invalid") {
		t.Errorf("forward: %v", err)
	}
	reacts(t, d, bob, acme, sent, "👍")
	if got := shown(t, d, ada, acme, sent); len(got.Reactions) != 1 || got.Body != "" || got.SelfDeleting == nil || got.Thread != nil || got.Pinned != nil || got.EditedAt != nil {
		t.Errorf("the message is %+v", got)
	}
	// Opening it says nothing about reading: bob has not read the channel, and the counter counts it.
	if got := d.Conversation(t, bob, acme, general.Id); got.Membership.UnreadCount != 1 {
		t.Errorf("bob has %d unread, want the message he has opened", got.Membership.UnreadCount)
	}
	if got := openedOf(t, d, ada, sent, acme); got != [2]int{1, 1} {
		t.Errorf("%v have opened it", got)
	}
}

// Whom the text names hears of it, everybody with @channel; whoever listens for a word it says does not.
func TestASelfDeletingMessageNotifiesWhomItNamesAndNobodyForAWord(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	d.Join(t, ada, acme, cy)
	general := d.MainChannel(t, ada, acme)
	allowsSelfDeleting(t, d, acme, true)
	listen(t, d, cy, acme, "password")
	named := covers(t, d, ada, acme, general.Id, "the password for "+at(bobMember))
	notifies(t, d, acme, named)
	if got := told(t, d, bob); len(got) != 1 || got[0].MessageId != named.Id || got[0].Kind != openapi.NotificationKindMention {
		t.Errorf("bob is told about %+v", got)
	}
	if got := told(t, d, cy); len(got) != 0 {
		t.Errorf("cy is told about %+v", got)
	}
	everybody := covers(t, d, ada, acme, general.Id, "the password, <@channel>")
	notifies(t, d, acme, everybody)
	for _, who := range []*apptest.Person{bob, cy} {
		if got := told(t, d, who); len(got) == 0 || got[0].MessageId != everybody.Id || got[0].Kind != openapi.NotificationKindMention {
			t.Errorf("%s is told about %+v", who.Name, got)
		}
	}
}

// A priority says nothing about the text: it goes with the covered message and in front of its notification, and is gone
// with it.
func TestASelfDeletingMessageKeepsItsPriorityUntilItGoes(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	allowsSelfDeleting(t, d, acme, true)
	urgent := openapi.Urgent
	body := covering("the code is 4711, "+at(bobMember), openapi.ReadableForTenMinutes)
	body.Priority = &urgent
	sent, _, err := d.Chat.CreateMessage(t.Context(), ada.Principal(), acme.Id, general.Id, body)
	if err != nil {
		t.Fatal(err)
	}
	for _, who := range []*apptest.Person{ada, bob} {
		if got := shown(t, d, who, acme, sent); got.Priority == nil || *got.Priority != urgent || got.Acknowledgement != nil || got.Body != "" || got.SelfDeleting == nil {
			t.Errorf("%s sees %+v with the priority %v", who.Name, got, got.Priority)
		}
	}
	notifies(t, d, acme, sent)
	titled(t, d, "an urgent self-deleting message", bob, acme, sent.Id, "en", "Urgent: Ada in #general (Acme)")
	if _, err := d.Chat.Acknowledge(t.Context(), bob.AccountID, acme.Id, general.Id, sent.Id); !apptest.Refused(err, apierror.CodeAcknowledgementNotAsked) {
		t.Errorf("bob acknowledges a message that asks nobody: %v", err)
	}
	opens(t, d, bob, sent, acme)
	openedBefore(t, d, sent, bobMember.Id, time.Hour)
	ends(t, d, sent, acme)
	if left := d.Count(t, "select count(*) from messages where id = $1 and deleted_at is not null and priority is null", sent.Id); left != 1 {
		t.Error("after its end the message is there, or keeps its priority")
	}
}

// What a member has opened is listed page by page, the latest first.
func TestOpeningsAreListedInPages(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	allowsSelfDeleting(t, d, acme, true)
	var want []uuid.UUID
	for range 5 {
		sent := covers(t, d, ada, acme, general.Id, "one of five")
		opens(t, d, bob, sent, acme)
		want = append([]uuid.UUID{sent.Id}, want...)
	}
	// Opened in the same moment: the ID decides.
	d.SQL(t, "update message_openings set opened_at = (select min(opened_at) from message_openings)")
	slices.SortFunc(want, func(a, b uuid.UUID) int { return strings.Compare(b.String(), a.String()) })
	var got []uuid.UUID
	var cursor *string
	size := 2
	for range 3 {
		list, err := d.Chat.ListMessageOpenings(t.Context(), bob.AccountID, acme.Id, cursor, &size)
		if err != nil {
			t.Fatal(err)
		}
		for _, item := range list.Items {
			got = append(got, item.MessageId)
		}
		if cursor = list.NextCursor; cursor == nil {
			break
		}
	}
	if !slices.Equal(got, want) || cursor != nil {
		t.Errorf("listed %v, want %v; next page %v", got, want, cursor)
	}
}
