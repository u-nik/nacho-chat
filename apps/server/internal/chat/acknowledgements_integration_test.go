//go:build integration

package chat_test

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// The priority of a message and the request to acknowledge it (docs/specification.md 3.7). Who may call the routes, and
// what a browser hears, has its tests in internal/api.

// marks sends a message with a priority, empty for none, and with or without the request.
func marks(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation uuid.UUID, text string, priority openapi.MessagePriority, asks bool) openapi.Message {
	t.Helper()
	body := openapi.ConversationMessageCreate{ClientId: uuid.New(), Body: text, AcknowledgementRequested: &asks}
	if priority != "" {
		body.Priority = &priority
	}
	sent, created, err := d.Chat.CreateMessage(t.Context(), who.Principal(), space.Id, conversation, body)
	if err != nil || !created {
		t.Fatalf("%s sends %q: created %t, %v", who.Name, text, created, err)
	}
	return sent
}

// acknowledges confirms a message as who and returns it.
func acknowledges(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, message openapi.Message) openapi.Message {
	t.Helper()
	after, err := d.Chat.Acknowledge(t.Context(), who.AccountID, space.Id, message.ConversationId, message.Id)
	if err != nil {
		t.Fatalf("%s acknowledges %q: %v", who.Name, message.Body, err)
	}
	return after
}

// acknowledgements lists who has acknowledged a message, or who has not, in pages of size.
func acknowledgements(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, message openapi.Message, state openapi.AcknowledgementState, size int) []openapi.MemberAcknowledgement {
	t.Helper()
	var all []openapi.MemberAcknowledgement
	for cursor := (*string)(nil); ; {
		list, err := d.Chat.ListAcknowledgements(t.Context(), who.Principal(), space.Id, message.ConversationId, message.Id, state, cursor, &size)
		if err != nil {
			t.Fatalf("%s lists the acknowledgements: %v", who.Name, err)
		}
		all = append(all, list.Items...)
		if list.NextCursor == nil {
			return all
		}
		if len(list.Items) != size {
			t.Fatalf("a page of %d with more to come, want %d", len(list.Items), size)
		}
		cursor = list.NextCursor
	}
}

func acknowledgedBy(entries []openapi.MemberAcknowledgement) string {
	names := make([]string, len(entries))
	for i, entry := range entries {
		names[i] = entry.Member.Name
	}
	return strings.Join(names, " ")
}

func TestAMessageKeepsThePriorityItWasSentWith(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	for _, priority := range []openapi.MessagePriority{"", openapi.Important, openapi.Urgent} {
		for _, asks := range []bool{false, true} {
			said := marks(t, d, ada, acme, general.Id, "the plan "+string(priority), priority, asks)
			edits(t, d, ada, acme, said, "the new plan")
			for _, got := range []openapi.Message{said, shown(t, d, bob, acme, said)} {
				if priority == "" && got.Priority != nil {
					t.Errorf("without a priority the message has %q", *got.Priority)
				}
				if priority != "" && (got.Priority == nil || *got.Priority != priority) {
					t.Errorf("sent as %q the message has %v", priority, got.Priority)
				}
				if asks != (got.Acknowledgement != nil) {
					t.Errorf("asking %t, the message says %+v", asks, got.Acknowledgement)
				}
				if asks && (got.Acknowledgement.Count != 0 || *got.Acknowledgement.Acknowledged || got.Acknowledgement.AcknowledgedAt != nil) {
					t.Errorf("before anybody acknowledged: %+v", got.Acknowledgement)
				}
			}
		}
	}
	unknown := openapi.MessagePriority("extreme")
	_, _, err := d.Chat.CreateMessage(t.Context(), ada.Principal(), acme.Id, general.Id, openapi.ConversationMessageCreate{ClientId: uuid.New(), Body: "x", Priority: &unknown})
	if !apptest.Refused(err, apierror.CodeInvalidRequest, "priority: invalid") {
		t.Errorf("a priority nobody knows: %v", err)
	}

	// An application sets neither, in a message sent now as in one for later.
	connection := uuid.New()
	d.SQL(t, `insert into app_connections (id, account_id, client_id, application, scopes, code_hash, expires_at)
		values ($1, $2, 'assistant', 'Assistant', '{messages:write}', $3, now() + interval '30 days')`, connection, ada.AccountID, connection[:])
	d.SQL(t, "insert into app_connection_spaces (space_id, connection_id, account_id) values ($1, $2, $3)", acme.Id, connection, ada.AccountID)
	d.SQL(t, "update spaces set members_may_connect_apps = true where id = $1", acme.Id)
	application, urgent, asks := tenant.Application(ada.AccountID, connection), openapi.Urgent, true
	for what, body := range map[string]openapi.ConversationMessageCreate{
		"a priority": {ClientId: uuid.New(), Body: "x", Priority: &urgent},
		"a request":  {ClientId: uuid.New(), Body: "x", AcknowledgementRequested: &asks},
	} {
		if _, _, err := d.Chat.CreateMessage(t.Context(), application, acme.Id, general.Id, body); !apptest.Refused(err, apierror.CodeForbidden) {
			t.Errorf("%s from an application: %v", what, err)
		}
		later := openapi.ScheduledMessageCreate{ClientId: uuid.New(), Body: "x", SendAt: time.Now().Add(time.Hour), Priority: body.Priority, AcknowledgementRequested: body.AcknowledgementRequested}
		if _, _, err := d.Chat.CreateScheduledMessage(t.Context(), application, acme.Id, general.Id, later); !apptest.Refused(err, apierror.CodeForbidden) {
			t.Errorf("%s from an application, for later: %v", what, err)
		}
	}
	if _, _, err := d.Chat.CreateMessage(t.Context(), application, acme.Id, general.Id, openapi.ConversationMessageCreate{ClientId: uuid.New(), Body: "x"}); err != nil {
		t.Errorf("neither, from an application: %v", err)
	}
}

func TestEverybodySeesWhoAcknowledgedAMessageAndWhoHasNot(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy, dan := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy"), d.Person(t, "dan")
	acme := d.Space(t, ada, "acme")
	bobMember, cyMember, danMember := d.Join(t, ada, acme, bob), d.Join(t, ada, acme, cy), d.Join(t, ada, acme, dan)
	town := d.Channel(t, ada, acme, "town")
	for _, member := range []openapi.Member{bobMember, cyMember, danMember} {
		joined(t, d, ada, acme, town.Id, member.Id)
	}
	d.SQL(t, `insert into memberships (space_id, id, role, status, kind, display_name) values ($1, $2, 'member', 'active', 'bot', 'Robot')`, acme.Id, uuid.New())
	d.SQL(t, `insert into conversation_members (space_id, conversation_id, member_id) select $1, $2, id from memberships where display_name = 'Robot'`, acme.Id, town.Id)
	said := marks(t, d, ada, acme, town.Id, "read this", openapi.Urgent, true)
	before := membership(t, d, bob, acme, town.Id)

	if got := acknowledgedBy(acknowledgements(t, d, bob, acme, said, openapi.Missing, 1)); got != "Bob Cy Dan" {
		t.Errorf("before anybody acknowledged %q are missing", got)
	}
	// Cy is the first though the last by name.
	acknowledges(t, d, cy, acme, said)
	first := acknowledges(t, d, bob, acme, said)
	if first.Acknowledgement.Count != 2 || !*first.Acknowledgement.Acknowledged || first.Acknowledgement.AcknowledgedAt == nil {
		t.Fatalf("after two acknowledgements: %+v", first.Acknowledgement)
	}
	// The same once more keeps the first time and changes nothing.
	d.SQL(t, "update message_acknowledgements set acknowledged_at = acknowledged_at - interval '1 minute'")
	again := acknowledges(t, d, bob, acme, said)
	if again.Revision != first.Revision || again.Acknowledgement.Count != 2 || !again.Acknowledgement.AcknowledgedAt.Equal(first.Acknowledgement.AcknowledgedAt.Add(-time.Minute)) {
		t.Errorf("acknowledging twice: revision %d after %d, %+v", again.Revision, first.Revision, again.Acknowledgement)
	}
	if got := shown(t, d, dan, acme, said).Acknowledgement; got.Count != 2 || *got.Acknowledged || got.AcknowledgedAt != nil {
		t.Errorf("dan, who has not acknowledged, sees %+v", got)
	}
	for _, who := range []*apptest.Person{ada, bob, dan} {
		given := acknowledgements(t, d, who, acme, said, openapi.Given, 1)
		if got := acknowledgedBy(given); got != "Cy Bob" || given[0].AcknowledgedAt == nil {
			t.Errorf("%s sees that %q acknowledged: %+v", who.Name, got, given)
		}
		missing := acknowledgements(t, d, who, acme, said, openapi.Missing, 1)
		if got := acknowledgedBy(missing); got != "Dan" || missing[0].AcknowledgedAt != nil {
			t.Errorf("%s sees that %q are missing", who.Name, got)
		}
	}
	// A click is no reading.
	if after := membership(t, d, bob, acme, town.Id); after.LastReadSeq != before.LastReadSeq {
		t.Errorf("acknowledging moved the read state from %d to %d", before.LastReadSeq, after.LastReadSeq)
	}

	// Who leaves keeps what they gave, and is missing no longer; who comes is.
	for _, member := range []openapi.Member{cyMember, danMember} {
		if err := d.Chat.RemoveConversationMember(t.Context(), ada.Principal(), acme.Id, town.Id, member.Id); err != nil {
			t.Fatal(err)
		}
	}
	eve := d.Person(t, "eve")
	joined(t, d, ada, acme, town.Id, d.Join(t, ada, acme, eve).Id)
	if got := acknowledgedBy(acknowledgements(t, d, ada, acme, said, openapi.Given, 50)); got != "Cy Bob" {
		t.Errorf("after cy left, %q acknowledged", got)
	}
	if got := acknowledgedBy(acknowledgements(t, d, ada, acme, said, openapi.Missing, 50)); got != "Eve" {
		t.Errorf("after dan left and eve came, %q are missing", got)
	}
	d.SQL(t, "update memberships set status = 'deactivated' where account_id = $1", eve.AccountID)
	if got := acknowledgements(t, d, ada, acme, said, openapi.Missing, 50); len(got) != 0 {
		t.Errorf("somebody who is deactivated is missing: %+v", got)
	}

	// An edit keeps them. The times say which text they were given to.
	edits(t, d, ada, acme, said, "read this now")
	edited := shown(t, d, ada, acme, said)
	if given := acknowledgements(t, d, ada, acme, said, openapi.Given, 50); edited.Acknowledgement.Count != 2 || len(given) != 2 || !given[0].AcknowledgedAt.Before(*edited.EditedAt) {
		t.Errorf("after an edit: %+v, %+v", edited.Acknowledgement, given)
	}
	// What the message was before, no list tells.
	plain := d.Say(t, ada, acme, town.Id, "nothing to confirm")
	for _, state := range []openapi.AcknowledgementState{openapi.Given, openapi.Missing} {
		if got := acknowledgements(t, d, ada, acme, plain, state, 50); len(got) != 0 {
			t.Errorf("a message that asks for nothing lists %+v as %s", got, state)
		}
	}
	for what, cursor := range map[string]string{"a zero byte": `{"n":"a\u0000"}`, "a year nobody knows": `{"t":"0000-01-01T00:00:00Z"}`} {
		if _, err := d.Chat.ListAcknowledgements(t.Context(), ada.Principal(), acme.Id, town.Id, said.Id, openapi.Given, encoded(cursor), nil); !apptest.Refused(err, apierror.CodeInvalidRequest, "cursor: invalid") {
			t.Errorf("a cursor with %s: %v", what, err)
		}
	}
}

func TestAnAcknowledgementCanBeTakenBackForFiveMinutes(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	said := marks(t, d, ada, acme, general.Id, "read this", "", true)
	takesBack := func() error {
		return d.Chat.TakeBackAcknowledgement(t.Context(), bob.AccountID, acme.Id, general.Id, said.Id)
	}
	if err := takesBack(); err != nil {
		t.Errorf("taking back what nobody gave: %v", err)
	}
	given := *acknowledges(t, d, bob, acme, said).Acknowledgement.AcknowledgedAt
	now := given.Add(chat.AcknowledgementUndoMinutes * time.Minute)
	d.Chat.SetNow(func() time.Time { return now })
	if err := takesBack(); err != nil {
		t.Fatalf("after five minutes: %v", err)
	}
	if got := shown(t, d, bob, acme, said).Acknowledgement; got.Count != 0 || *got.Acknowledged || got.AcknowledgedAt != nil {
		t.Errorf("taken back: %+v", got)
	}
	// Whoever acknowledges again has five minutes again.
	now = acknowledges(t, d, bob, acme, said).Acknowledgement.AcknowledgedAt.Add(chat.AcknowledgementUndoMinutes*time.Minute + time.Second)
	if err := takesBack(); !apptest.Refused(err, apierror.CodeAcknowledgementFinal) {
		t.Errorf("after more than five minutes: %v", err)
	}
	if got := shown(t, d, bob, acme, said).Acknowledgement; got.Count != 1 {
		t.Errorf("an acknowledgement that stays: %+v", got)
	}
}

func TestOnlyWhoIsAskedAcknowledges(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	d.Join(t, ada, acme, cy)
	town := d.Channel(t, ada, acme, "town")
	joined(t, d, ada, acme, town.Id, bobMember.Id)
	urgent := marks(t, d, ada, acme, town.Id, "urgent, and asks nobody", openapi.Urgent, false)
	said := marks(t, d, ada, acme, town.Id, "read this", "", true)
	kept := marks(t, d, ada, acme, town.Id, "read that", "", true)
	gone := marks(t, d, ada, acme, town.Id, "a mistake", openapi.Important, true)
	acknowledges(t, d, bob, acme, kept)
	acknowledges(t, d, bob, acme, gone)
	refuses := func(what string, who *apptest.Person, message openapi.Message, code apierror.Code) {
		t.Helper()
		if _, err := d.Chat.Acknowledge(t.Context(), who.AccountID, acme.Id, message.ConversationId, message.Id); !apptest.Refused(err, code) {
			t.Errorf("%s: %v, want %s", what, err, code)
		}
		if err := d.Chat.TakeBackAcknowledgement(t.Context(), who.AccountID, acme.Id, message.ConversationId, message.Id); !apptest.Refused(err, code) {
			t.Errorf("%s, taking back: %v, want %s", what, err, code)
		}
	}
	refuses("the author", ada, said, apierror.CodeForbidden)
	refuses("a message that asks for nothing", bob, urgent, apierror.CodeAcknowledgementNotAsked)
	refuses("a public channel one has not joined", cy, said, apierror.CodeForbidden)

	// Nobody acknowledges a message that is deleted, or lists who has.
	if err := d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, town.Id, gone.Id); err != nil {
		t.Fatal(err)
	}
	refuses("a deleted message", bob, gone, apierror.CodeNotFound)
	if _, err := d.Chat.ListAcknowledgements(t.Context(), ada.Principal(), acme.Id, town.Id, gone.Id, openapi.Given, nil, nil); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("the list of a deleted message: %v", err)
	}
	messages, err := d.Chat.ListMessages(t.Context(), bob.Principal(), acme.Id, town.Id, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	place := slices.IndexFunc(messages.Items, func(message openapi.Message) bool { return message.Id == gone.Id })
	if place < 0 || messages.Items[place].Priority != nil || messages.Items[place].Acknowledgement != nil {
		t.Errorf("the placeholder of a deleted message in %+v", messages.Items)
	}

	// In an archived channel everything stays as it is.
	archive(t, d, ada, acme, town.Id)
	refuses("an archived channel", bob, kept, apierror.CodeConversationArchived)
	if got := acknowledgedBy(acknowledgements(t, d, bob, acme, kept, openapi.Given, 50)); got != "Bob" {
		t.Errorf("in an archived channel %q acknowledged", got)
	}
}

// Once a message is deleted, by whatever way, nothing says who confirmed it: by hand, by retention with a placeholder and
// without, and by a pod of the previous release, which does not know the table.
func TestNoAcknowledgementOutlivesItsMessage(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	keeps(t, d, acme, 30, 0)
	confirmed := func(text string) openapi.Message {
		t.Helper()
		message := marks(t, d, ada, acme, general.Id, text, openapi.Urgent, true)
		acknowledges(t, d, bob, acme, message)
		return message
	}
	left := func(when string, want ...openapi.Message) {
		t.Helper()
		if n := d.Count(t, "select count(*) from message_acknowledgements"); n != len(want) {
			t.Errorf("%s: %d acknowledgements are left, want %d", when, n, len(want))
		}
		for _, message := range want {
			if got := acknowledgedBy(acknowledgements(t, d, ada, acme, message, openapi.Given, 50)); got != "Bob" {
				t.Errorf("%s: %q acknowledged %q, want Bob", when, got, message.Body)
			}
		}
	}
	byHand, before, over, answered, stays := confirmed("by hand"), confirmed("before"), confirmed("over"), confirmed("answered"), confirmed("stays")
	answers(t, d, bob, acme, answered, "still talking")

	if err := d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, general.Id, byHand.Id); err != nil {
		t.Fatal(err)
	}
	left("deleted by hand", before, over, answered, stays)
	d.SQL(t, "update messages set body = '', deleted_at = now(), edited_at = null where id = $1", before.Id)
	left("deleted by the previous release", over, answered, stays)
	saidBefore(t, d, 40*day, over, answered)
	expires(t, d, acme)
	left("retention", stays)
}

func TestAReplyHasNoPriorityAndAsksNobody(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	root := marks(t, d, ada, acme, general.Id, "the plan", openapi.Urgent, true)
	for _, also := range []bool{false, true} {
		reply := replies(t, d, bob, acme, general.Id, root.Id, "fine", also)
		if reply.Priority != nil || reply.Acknowledgement != nil {
			t.Errorf("the reply says %v, %+v", reply.Priority, reply.Acknowledgement)
		}
		titled(t, d, "a reply to an urgent message", ada, acme, reply.Id, "en", "Bob in a thread in #general (Acme)")
		urgent, asks := openapi.Urgent, true
		later := openapi.ScheduledMessageCreate{ClientId: uuid.New(), Body: "fine", SendAt: time.Now().Add(time.Hour), ThreadRootId: &root.Id, AlsoInConversation: &also}
		withPriority, asking := later, later
		withPriority.Priority, asking.AcknowledgementRequested = &urgent, &asks
		if _, _, err := d.Chat.CreateScheduledMessage(t.Context(), bob.Principal(), acme.Id, general.Id, withPriority); !apptest.Refused(err, apierror.CodeInvalidRequest, "priority: not_allowed") {
			t.Errorf("a scheduled reply with a priority: %v", err)
		}
		if _, _, err := d.Chat.CreateScheduledMessage(t.Context(), bob.Principal(), acme.Id, general.Id, asking); !apptest.Refused(err, apierror.CodeInvalidRequest, "acknowledgementRequested: not_allowed") {
			t.Errorf("a scheduled reply that asks: %v", err)
		}
		if _, _, err := d.Chat.Send(t.Context(), bob.Principal(), acme.Id, general.Id, chat.Post{
			ClientID: uuid.New(), Body: "fine", ThreadRootID: &root.Id, AlsoInConversation: also, Priority: &urgent,
		}); !apptest.Refused(err, apierror.CodeInvalidRequest, "priority: not_allowed") {
			t.Errorf("a reply with a priority: %v", err)
		}
	}
}

func TestAScheduledMessageCarriesItsPriorityAndItsRequest(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	urgent, asks := openapi.Urgent, true
	stored, _, err := d.Chat.CreateScheduledMessage(t.Context(), ada.Principal(), acme.Id, general.Id, openapi.ScheduledMessageCreate{
		ClientId: uuid.New(), Body: "the harvest", SendAt: time.Now().Add(time.Hour), Priority: &urgent, AcknowledgementRequested: &asks,
	})
	if err != nil {
		t.Fatal(err)
	}
	text := "the great harvest"
	changed, err := d.Chat.UpdateScheduledMessage(t.Context(), ada.AccountID, acme.Id, stored.Id, &stored.Etag, openapi.ScheduledMessageUpdate{Body: &text})
	if err != nil {
		t.Fatal(err)
	}
	for _, got := range []openapi.ScheduledMessage{stored, changed} {
		if got.Priority == nil || *got.Priority != urgent || !*got.AcknowledgementRequested {
			t.Errorf("the scheduled message says %v, %v", got.Priority, got.AcknowledgementRequested)
		}
	}
	job := int64(d.Count(t, "select job_id from scheduled_messages where id = $1", stored.Id))
	if err := chat.NewScheduledSendWorker(d.Chat).Work(t.Context(), &river.Job[chat.ScheduledSendArgs]{
		JobRow: &rivertype.JobRow{ID: job, Attempt: 1, MaxAttempts: 1},
		Args:   chat.ScheduledSendArgs{SpaceID: acme.Id, ScheduledMessageID: stored.Id, AccountID: ada.AccountID},
	}); err != nil {
		t.Fatal(err)
	}
	messages, err := d.Chat.ListMessages(t.Context(), bob.Principal(), acme.Id, general.Id, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(messages.Items) != 1 || messages.Items[0].Body != text || messages.Items[0].Priority == nil || *messages.Items[0].Priority != urgent || messages.Items[0].Acknowledgement == nil {
		t.Errorf("sent at its time: %+v", messages.Items)
	}
}

func TestNeitherGoesAlongWithAMessageThatIsPassedOn(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, mia := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "mia")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	globex := d.Space(t, mia, "globex")
	town := d.Channel(t, ada, acme, "town")
	joined(t, d, ada, acme, town.Id, bobMember.Id)
	said := marks(t, d, ada, acme, town.Id, "read this", openapi.Urgent, true)
	acknowledges(t, d, bob, acme, said)
	passedOn := forward(t, d, ada, acme, d.MainChannel(t, ada, acme).Id, said.Id, "look")
	if passedOn.Priority != nil || passedOn.Acknowledgement != nil {
		t.Errorf("forwarded, the message says %v, %+v", passedOn.Priority, passedOn.Acknowledgement)
	}

	// The copy in the other space of a shared channel looks the same and asks nobody there.
	copied := share(t, d, ada, acme, town, mia, globex)
	for _, asks := range []bool{true, false} {
		original := marks(t, d, ada, acme, town.Id, "read that", openapi.Important, asks)
		if err := copyMessage(t, d, d.Deps.Store, acme, original.Id); err != nil {
			t.Fatal(err)
		}
		messages, err := d.Chat.ListMessages(t.Context(), mia.Principal(), globex.Id, copied.Id, nil, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		there := messages.Items[len(messages.Items)-1]
		if there.Body != original.Body || there.Priority == nil || *there.Priority != openapi.Important || there.Acknowledgement != nil {
			t.Fatalf("the copy is %+v", there)
		}
		if _, err := d.Chat.Acknowledge(t.Context(), mia.AccountID, globex.Id, copied.Id, there.Id); !apptest.Refused(err, apierror.CodeAcknowledgementNotAsked) {
			t.Errorf("acknowledging the copy: %v", err)
		}
		if !asks {
			continue
		}
		// Who confirms here is no news for the other space.
		jobs := func() int {
			return d.Count(t, "select count(*) from river.river_job where kind = 'shared_message' and args->>'messageId' = $1", original.Id.String())
		}
		before := jobs()
		acknowledges(t, d, bob, acme, original)
		if after := jobs(); before == 0 || after != before {
			t.Errorf("%d jobs copy the message after the acknowledgement, %d before", after, before)
		}
		// The stand-ins of the other space are not asked either.
		if got := acknowledgements(t, d, ada, acme, original, openapi.Missing, 50); slices.ContainsFunc(got, func(entry openapi.MemberAcknowledgement) bool { return entry.Member.Kind != openapi.MemberKindPerson }) {
			t.Errorf("missing are %+v", got)
		}
	}
}

func TestAPriorityNotifiesNobodyItWouldNotNotifyWithout(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy, dan := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy"), d.Person(t, "dan")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	d.Join(t, ada, acme, cy)
	d.Join(t, ada, acme, dan)
	general := d.MainChannel(t, ada, acme)
	setLevel(t, d, cy, acme, general.Id, openapi.Muted)
	setLevel(t, d, dan, acme, general.Id, openapi.All)
	hits := func(message openapi.Message) []string {
		rows, err := d.Owner(t).Query(t.Context(), `select a.email || ' ' || n.kind from notifications n join memberships m on m.space_id = n.space_id and m.id = n.member_id
			join accounts a on a.id = m.account_id where n.message_id = $1 order by 1`, message.Id)
		if err != nil {
			t.Fatal(err)
		}
		found, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			t.Fatal(err)
		}
		return found
	}
	for what, text := range map[string]string{"a message": "the plan", "a message to bob": "the plan, " + at(bobMember)} {
		standard := says(t, d, ada, acme, general.Id, text)
		want := hits(standard)
		if len(want) == 0 {
			t.Fatalf("%s notifies nobody: the test shows nothing", what)
		}
		for _, priority := range []openapi.MessagePriority{"", openapi.Important, openapi.Urgent} {
			for _, asks := range []bool{false, true} {
				marked := marks(t, d, ada, acme, general.Id, text, priority, asks)
				notifies(t, d, acme, marked)
				if got := hits(marked); !slices.Equal(got, want) {
					t.Errorf("%s with priority %q, asking %t, notifies %q, want %q as without", what, priority, asks, got, want)
				}
				beginning := map[openapi.MessagePriority]string{openapi.Important: "Important: ", openapi.Urgent: "Urgent: "}[priority]
				titled(t, d, what, dan, acme, marked.Id, "en", beginning+"Ada in #general (Acme)")
			}
		}
		before := d.Count(t, "select count(*) from notifications")
		asked := marks(t, d, ada, acme, general.Id, "confirm", openapi.Urgent, true)
		acknowledges(t, d, bob, acme, asked)
		if after := d.Count(t, "select count(*) from notifications"); after != before {
			t.Errorf("an acknowledgement notifies somebody: %d rows after %d", after, before)
		}
	}
	// A reminder of an urgent message names the priority first as well.
	urgent := marks(t, d, ada, acme, general.Id, "later", openapi.Urgent, false)
	save(t, d, bob, acme, urgent.Id, time.Now().Add(time.Hour))
	passes(t, d, acme, bobMember.Id, urgent.Id)
	reminder, err := d.Chat.GetReminderNotification(t.Context(), bob.Principal(), acme.Id, urgent.Id, "de")
	if want := "Dringend: Erinnerung: Ada in #general (Acme)"; err != nil || reminder.Title != want {
		t.Errorf("the reminder of an urgent message shows %q, %v, want %q", reminder.Title, err, want)
	}
}
