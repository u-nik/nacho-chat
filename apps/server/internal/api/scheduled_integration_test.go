//go:build integration

package api_test

import (
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func scheduledPath(space openapi.Space, rest ...string) string {
	return spacePath(space, "/scheduled-messages"+strings.Join(rest, ""))
}

// schedule asks the server to send a message later and returns what it stored. Without a time it is in an hour.
func (a *app) schedule(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, body object) openapi.ScheduledMessage {
	t.Helper()
	request := object{"clientId": uuid.NewString(), "sendAt": time.Now().Add(time.Hour)}
	for key, value := range body {
		request[key] = value
	}
	created := a.call(t, who, http.MethodPost, conversationPath(space, conversation, "/scheduled-messages"), request)
	return into[openapi.ScheduledMessage](t, created, http.StatusCreated)
}

// scheduledOf returns all of who's scheduled messages in the space, page by page, as the sidebar loads them.
func (a *app) scheduledOf(t *testing.T, who *person, space openapi.Space) []openapi.ScheduledMessage {
	t.Helper()
	var all []openapi.ScheduledMessage
	query := "?limit=100"
	for {
		listed := into[openapi.ScheduledMessageList](t, a.call(t, who, http.MethodGet, scheduledPath(space)+query, nil), http.StatusOK)
		all = append(all, listed.Items...)
		if listed.NextCursor == nil {
			return all
		}
		query = "?limit=100&cursor=" + url.QueryEscape(*listed.NextCursor)
	}
}

// due brings the time of every scheduled message that waits, as a clock would: the worker sends them now.
func (a *app) due(t *testing.T) {
	t.Helper()
	a.sql(t, "update river.river_job set scheduled_at = now(), state = 'available' where kind = 'scheduled_message_send' and state = 'scheduled'")
}

// awaits reads events until one of the type arrives; what comes before it is not this test's business.
func (b *tab) awaits(t *testing.T, kind string) event {
	t.Helper()
	for range 20 {
		if got := b.next(t); got.Type == kind {
			return got
		}
	}
	t.Fatalf("%s did not hear %s", b.who.name, kind)
	return event{}
}

func TestAScheduledMessageIsSentAtItsTimeAsIfItsAuthorSentItThen(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	plan := a.upload(t, ada, acme, general.Id, "plan.txt", []byte("the plan"))
	root := a.say(t, ada, acme, general.Id, "lunch?")
	l := a.startRealtime(t)
	adaTab, adaPhone, bobTab := l.open(t, ada), l.open(t, ada), l.open(t, bob)

	at := time.Now().Add(2 * time.Hour).UTC().Truncate(time.Second)
	request := object{
		"clientId": uuid.NewString(), "body": "<@" + bobMember.Id.String() + "> here is the plan", "sendAt": at,
		"attachments": []uuid.UUID{plan.Id},
	}
	created := a.call(t, ada, http.MethodPost, conversationPath(acme, general.Id, "/scheduled-messages"), request)
	scheduled := into[openapi.ScheduledMessage](t, created, http.StatusCreated)
	if got, want := created.header.Get("Location"), scheduledPath(acme, "/", scheduled.Id.String()); got != want {
		t.Errorf("Location = %q, want %q", got, want)
	}
	if got := created.header.Get("ETag"); got == "" || got != scheduled.Etag {
		t.Errorf("ETag = %q, the body says %q", got, scheduled.Etag)
	}
	if scheduled.State != openapi.Pending || scheduled.Failure != nil || !scheduled.SendAt.Equal(at) || scheduled.ConversationId != general.Id ||
		scheduled.ThreadRootId != nil || len(scheduled.Attachments) != 1 || scheduled.Attachments[0].Id != plan.Id ||
		len(scheduled.Mentions) != 1 || scheduled.Mentions[0].Id != bobMember.Id || scheduled.MentionsAll {
		t.Fatalf("scheduled = %+v", scheduled)
	}
	// Every device of the author learns of it, nobody else.
	for _, device := range []*tab{adaTab, adaPhone} {
		if got := device.hears(t, "scheduled.changed")[0]; got.SpaceID != acme.Id || got.ConversationID != uuid.Nil {
			t.Errorf("%s heard %+v", device.who.name, got)
		}
	}
	l.quiet(t, adaTab, adaPhone, bobTab)
	// The same request again, as after an answer that did not arrive: the one there is, and nothing new.
	again := into[openapi.ScheduledMessage](t, a.call(t, ada, http.MethodPost, conversationPath(acme, general.Id, "/scheduled-messages"), request), http.StatusOK)
	if again.Id != scheduled.Id || again.Etag != scheduled.Etag {
		t.Errorf("the same client id again = %+v, want %+v", again, scheduled)
	}
	l.quiet(t, adaTab, adaPhone, bobTab)
	answer := a.schedule(t, ada, acme, general.Id, object{"body": "yes", "threadRootId": root.Id, "sendAt": at.Add(-time.Hour)})
	adaTab.hears(t, "scheduled.changed")
	adaPhone.hears(t, "scheduled.changed")

	if got := a.scheduledOf(t, ada, acme); len(got) != 2 || got[0].Id != answer.Id || got[1].Id != scheduled.Id {
		t.Errorf("ada's list = %+v, want the reply first, the earlier one", got)
	}
	shown := into[openapi.ScheduledMessage](t, a.call(t, ada, http.MethodGet, scheduledPath(acme, "/", scheduled.Id.String()), nil), http.StatusOK)
	if shown.Id != scheduled.Id || shown.Body != scheduled.Body || shown.Etag != scheduled.Etag {
		t.Errorf("ada's scheduled message = %+v", shown)
	}
	// Until then nobody reads it.
	if got := a.history(t, bob, acme, general.Id, ""); len(got) != 1 {
		t.Fatalf("bob reads %d messages before the time, want 1", len(got))
	}

	a.startWorker(t)
	before := time.Now().Add(-time.Second)
	a.due(t)
	eventually(t, "both messages sent", func() bool {
		return a.count(t, "select count(*) from scheduled_messages") == 0
	})
	adaTab.awaits(t, "scheduled.changed")

	history := a.history(t, bob, acme, general.Id, "")
	if len(history) != 2 {
		t.Fatalf("bob reads %d messages, want 2", len(history))
	}
	sent := history[1]
	if sent.Body != scheduled.Body || sent.CreatedAt.Before(before) ||
		len(sent.Attachments) != 1 || sent.Attachments[0].Id != plan.Id || len(sent.Mentions) != 1 || sent.Mentions[0].Id != bobMember.Id {
		t.Errorf("sent = %+v; want the scheduled one by ada, sent now", sent)
	}
	if sent.Author.Name != "Ada" {
		t.Errorf("the message is by %q, want Ada", sent.Author.Name)
	}
	if n := a.count(t, "select count(*) from mentions where message_id = $1 and member_id = $2", sent.Id, bobMember.Id); n != 1 {
		t.Errorf("%d mentions of bob stored, want 1", n)
	}
	if n := a.count(t, "select count(*) from files where id = $1 and message_id = $2 and scheduled_message_id is null and deleted_at is null", plan.Id, sent.Id); n != 1 {
		t.Error("the file did not go with the message")
	}
	replies := a.replies(t, bob, acme, general.Id, root.Id, "")
	if len(replies) != 1 || replies[0].Body != "yes" || replies[0].Author.Name != "Ada" {
		t.Errorf("replies = %+v, want ada's", replies)
	}
	if got := a.scheduledOf(t, ada, acme); len(got) != 0 {
		t.Errorf("ada's list after sending = %+v", got)
	}
	eventually(t, "both jobs completed", func() bool {
		return slices.Equal(a.jobs(t, "scheduled_message_send"), []string{"completed", "completed"})
	})
}

// What sending checks, it checks at the time: whatever changed meanwhile fails the message with the reason,
// on every device of its author, and nothing tries again on its own.
func TestAScheduledMessageThatCannotBeSentAtItsTimeFailsAndSaysWhy(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	general := a.mainChannel(t, ada, acme)
	lounge := a.channel(t, ada, acme, "lounge", nil)
	old := a.channel(t, ada, acme, "old", nil)
	for _, channel := range []openapi.Conversation{lounge, old} {
		if got := a.call(t, bob, http.MethodPut, conversationMemberPath(acme, channel.Id, bobMember.Id), nil); got.status != http.StatusCreated {
			t.Fatalf("join: status %d, body %q", got.status, got.body)
		}
	}
	root := a.say(t, ada, acme, general.Id, "lunch?")
	blocked := a.upload(t, bob, acme, general.Id, "bad.bin", []byte("bad"))

	byCase := map[openapi.ScheduledMessageFailure]openapi.ScheduledMessage{
		openapi.ScheduledMessageFailureNotMember:         a.schedule(t, cy, acme, general.Id, object{"body": "from cy"}),
		openapi.ScheduledMessageFailureNoAccess:          a.schedule(t, bob, acme, lounge.Id, object{"body": "to the lounge"}),
		openapi.ScheduledMessageFailureArchived:          a.schedule(t, bob, acme, old.Id, object{"body": "to the old channel"}),
		openapi.ScheduledMessageFailureMentionNotAllowed: a.schedule(t, bob, acme, general.Id, object{"body": "<@channel> lunch"}),
		openapi.ScheduledMessageFailureThreadGone:        a.schedule(t, bob, acme, general.Id, object{"body": "yes", "threadRootId": root.Id}),
		openapi.ScheduledMessageFailureInvalid:           a.schedule(t, bob, acme, general.Id, object{"body": "see", "attachments": []uuid.UUID{blocked.Id}}),
	}
	// Deactivated, not removed: the message stays, and fails.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, cyMember.Id), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, bob, http.MethodDelete, conversationMemberPath(acme, lounge.Id, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	if got := a.patchChannel(t, ada, acme, a.conversation(t, ada, acme, old.Id), object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}
	current := into[openapi.Space](t, a.call(t, ada, http.MethodGet, spacePath(acme), nil), http.StatusOK)
	if got := a.call(t, ada, http.MethodPatch, spacePath(acme), object{"settings": object{"membersMayMentionChannel": false}}, ifMatch(current.Etag)); got.status != http.StatusOK {
		t.Fatalf("settings: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, general.Id, root.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete root: status %d, body %q", got.status, got.body)
	}
	a.sql(t, "update files set status = 'blocked' where id = $1", blocked.Id)
	if n := a.count(t, "select count(*) from scheduled_messages"); n != len(byCase) {
		t.Fatalf("%d scheduled messages left before their time, want %d", n, len(byCase))
	}

	l := a.startRealtime(t)
	bobTab, bobPhone, adaTab := l.open(t, bob), l.open(t, bob), l.open(t, ada)
	a.startWorker(t)
	a.due(t)
	eventually(t, "all scheduled messages failed", func() bool {
		return a.count(t, "select count(*) from scheduled_messages where state = 'failed'") == len(byCase)
	})
	for _, device := range []*tab{bobTab, bobPhone} {
		device.hears(t, "scheduled.changed", "scheduled.changed", "scheduled.changed", "scheduled.changed", "scheduled.changed")
	}
	l.quiet(t, bobTab, bobPhone, adaTab)

	listed := map[uuid.UUID]openapi.ScheduledMessage{}
	for _, item := range a.scheduledOf(t, bob, acme) {
		listed[item.Id] = item
	}
	for want, scheduled := range byCase {
		if want == openapi.ScheduledMessageFailureNotMember {
			if n := a.count(t, "select count(*) from scheduled_messages where id = $1 and failure = 'not_member'", scheduled.Id); n != 1 {
				t.Errorf("cy's message did not fail as not_member")
			}
			continue
		}
		got, ok := listed[scheduled.Id]
		if !ok || got.State != openapi.Failed || got.Failure == nil || *got.Failure != want || got.Etag == scheduled.Etag {
			t.Errorf("%s: listed as %+v", want, got)
		}
	}
	if n := a.count(t, "select count(*) from messages where author_id = any($1) and kind = 'text'", []uuid.UUID{bobMember.Id, cyMember.Id}); n != 0 {
		t.Errorf("%d messages went out", n)
	}
	// Nothing tries again on its own.
	eventually(t, "all jobs completed", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'scheduled_message_send' and state = 'completed'") == len(byCase)
	})
	if n := a.count(t, "select count(*) from files where id = $1 and deleted_at is null", blocked.Id); n != 1 {
		t.Error("the file of the failed message is gone")
	}

	// Changing only the text leaves the message failed; a new time makes it wait again, and once the channel is
	// open again it goes out.
	archived := listed[byCase[openapi.ScheduledMessageFailureArchived].Id]
	rewritten := into[openapi.ScheduledMessage](t, a.call(t, bob, http.MethodPatch, scheduledPath(acme, "/", archived.Id.String()),
		object{"body": "to the old channel, again"}, ifMatch(archived.Etag)), http.StatusOK)
	if rewritten.State != openapi.Failed || rewritten.Failure == nil || *rewritten.Failure != openapi.ScheduledMessageFailureArchived {
		t.Errorf("after a new text = %+v, want still failed", rewritten)
	}
	if got := a.patchChannel(t, ada, acme, a.conversation(t, ada, acme, old.Id), object{"archived": false}); got.status != http.StatusOK {
		t.Fatalf("unarchive: status %d, body %q", got.status, got.body)
	}
	retried := into[openapi.ScheduledMessage](t, a.call(t, bob, http.MethodPatch, scheduledPath(acme, "/", archived.Id.String()),
		object{"sendAt": time.Now()}, ifMatch(rewritten.Etag)), http.StatusOK)
	if retried.State != openapi.Pending || retried.Failure != nil {
		t.Errorf("after a new time = %+v, want pending", retried)
	}
	eventually(t, "the message sent after all", func() bool {
		return a.count(t, "select count(*) from messages where conversation_id = $1 and body = 'to the old channel, again'", old.Id) == 1
	})
}

// A new time hands the message to a new job; the job of the old time does nothing, however often it runs.
// So does the job of a message that is sent.
func TestAScheduledMessageGoesOutOnceWhateverItsJobsDo(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	l := a.startRealtime(t)
	adaTab := l.open(t, ada)

	scheduled := a.schedule(t, ada, acme, general.Id, object{"body": "hello"})
	adaTab.hears(t, "scheduled.changed")
	firstJob := a.count(t, "select job_id from scheduled_messages where id = $1", scheduled.Id)
	later := time.Now().Add(3 * time.Hour).UTC().Truncate(time.Second)
	path := scheduledPath(acme, "/", scheduled.Id.String())
	for name, got := range map[string]answer{
		"without If-Match":  a.call(t, ada, http.MethodPatch, path, object{"sendAt": later}),
		"an old version":    a.call(t, ada, http.MethodPatch, path, object{"sendAt": later}, ifMatch(`"7"`)),
		"nothing to change": a.call(t, ada, http.MethodPatch, path, object{}, ifMatch(scheduled.Etag)),
		"too far ahead":     a.call(t, ada, http.MethodPatch, path, object{"sendAt": time.Now().AddDate(0, 0, 121)}, ifMatch(scheduled.Etag)),
	} {
		status, code := map[string]int{"without If-Match": 428, "an old version": 412}[name], map[string]string{
			"without If-Match": "precondition_required", "an old version": "precondition_failed",
		}[name]
		if status == 0 {
			status, code = http.StatusBadRequest, "invalid_request"
		}
		if !got.failed(t, status, code) {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	moved := into[openapi.ScheduledMessage](t, a.call(t, ada, http.MethodPatch, path,
		object{"sendAt": later, "body": "hello <@" + bobMember.Id.String() + ">"}, ifMatch(scheduled.Etag)), http.StatusOK)
	if !moved.SendAt.Equal(later) || moved.Etag == scheduled.Etag || len(moved.Mentions) != 1 || moved.Mentions[0].Id != bobMember.Id {
		t.Errorf("moved = %+v", moved)
	}
	adaTab.hears(t, "scheduled.changed")
	if got := a.jobs(t, "scheduled_message_send"); len(got) != 1 || got[0] != "scheduled" {
		t.Errorf("jobs after a new time = %v, want only the new one", got)
	}
	// The old job, had it been running, comes back once more: it is not the one the message waits for.
	a.sql(t, `insert into river.river_job (id, kind, args, queue, max_attempts, priority, state)
		values ($1, 'scheduled_message_send', $2::jsonb, 'default', 5, 1, 'available')`, firstJob,
		`{"spaceId":"`+acme.Id.String()+`","scheduledMessageId":"`+scheduled.Id.String()+`","accountId":"`+ada.id.String()+`"}`)
	a.startWorker(t)
	eventually(t, "the old job done", func() bool {
		return a.count(t, "select count(*) from river.river_job where id = $1 and state = 'completed'", firstJob) == 1
	})
	if n := a.count(t, "select count(*) from messages where conversation_id = $1", general.Id); n != 0 {
		t.Fatalf("the old job sent %d messages", n)
	}
	l.quiet(t, adaTab)

	// "Send now": a time closer than a minute, the past too.
	now := into[openapi.ScheduledMessage](t, a.call(t, ada, http.MethodPatch, path, object{"sendAt": time.Now().Add(-time.Hour)}, ifMatch(moved.Etag)), http.StatusOK)
	if now.SendAt.After(time.Now()) {
		t.Errorf("send now is due at %v", now.SendAt)
	}
	eventually(t, "the message sent", func() bool {
		return a.count(t, "select count(*) from scheduled_messages") == 0
	})
	// Its job once more, as after a crash before River noted the end: the message is gone, nothing happens.
	a.sql(t, "update river.river_job set state = 'available', finalized_at = null, scheduled_at = now() where kind = 'scheduled_message_send'")
	eventually(t, "the jobs done again", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'scheduled_message_send' and state <> 'completed'") == 0
	})
	history := a.history(t, bob, acme, general.Id, "")
	if len(history) != 1 || history[0].Body != moved.Body || len(history[0].Mentions) != 1 {
		t.Errorf("history = %+v, want the message once, with the new text and its mention", history)
	}
	if got := a.call(t, ada, http.MethodGet, path, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a sent scheduled message: status %d", got.status)
	}
}

// What the server refuses when a message is scheduled: a time too close or too far, what a message may not
// carry, a conversation that takes no message from the member, and more than the limit.
func TestSchedulingChecksWhatSendingWouldAndKeepsToTheLimit(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	town := a.channel(t, ada, acme, "town", nil)
	old := a.channel(t, ada, acme, "old", nil)
	if got := a.patchChannel(t, ada, acme, old, object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d", got.status)
	}
	root := a.say(t, ada, acme, general.Id, "lunch?")
	reply := a.reply(t, ada, acme, general.Id, root.Id, "yes")
	current := into[openapi.Space](t, a.call(t, ada, http.MethodGet, spacePath(acme), nil), http.StatusOK)
	if got := a.call(t, ada, http.MethodPatch, spacePath(acme), object{"settings": object{"membersMayMentionChannel": false}}, ifMatch(current.Etag)); got.status != http.StatusOK {
		t.Fatalf("settings: status %d", got.status)
	}
	adasFile := a.upload(t, ada, acme, general.Id, "ada.txt", []byte("ada's"))

	post := func(who *person, conversation uuid.UUID, body object) answer {
		t.Helper()
		request := object{"clientId": uuid.NewString(), "body": "hello", "sendAt": time.Now().Add(time.Hour)}
		for key, value := range body {
			request[key] = value
		}
		return a.call(t, who, http.MethodPost, conversationPath(acme, conversation, "/scheduled-messages"), request)
	}
	for name, test := range map[string]struct {
		got    answer
		status int
		code   string
		field  string
	}{
		"in 30 seconds":           {post(bob, general.Id, object{"sendAt": time.Now().Add(30 * time.Second)}), 400, "invalid_request", "sendAt: invalid"},
		"in the past":             {post(bob, general.Id, object{"sendAt": time.Now().Add(-time.Hour)}), 400, "invalid_request", "sendAt: invalid"},
		"in 121 days":             {post(bob, general.Id, object{"sendAt": time.Now().AddDate(0, 0, 121)}), 400, "invalid_request", "sendAt: invalid"},
		"empty":                   {post(bob, general.Id, object{"body": " "}), 400, "invalid_request", "body: required"},
		"without client id":       {post(bob, general.Id, object{"clientId": nil}), 400, "invalid_request", ""},
		"somebody else's file":    {post(bob, general.Id, object{"attachments": []uuid.UUID{adasFile.Id}}), 400, "invalid_request", "attachments: invalid"},
		"not joined":              {post(bob, town.Id, nil), 403, "forbidden", ""},
		"archived":                {post(ada, old.Id, nil), 409, "conversation_archived", ""},
		"everybody, not allowed":  {post(bob, general.Id, object{"body": "<@channel> lunch"}), 403, "forbidden", ""},
		"a reply to a reply":      {post(bob, general.Id, object{"threadRootId": reply.Id}), 404, "not_found", ""},
		"a reply to nothing":      {post(bob, general.Id, object{"threadRootId": uuid.New()}), 404, "not_found", ""},
		"a conversation not seen": {post(bob, uuid.New(), nil), 404, "not_found", ""},
	} {
		if !test.got.failed(t, test.status, test.code) {
			t.Errorf("%s: status %d, body %q", name, test.got.status, test.got.body)
			continue
		}
		if test.field != "" && !slices.Equal(test.got.fields(t), []string{test.field}) {
			t.Errorf("%s: fields %v, want %s", name, test.got.fields(t), test.field)
		}
	}
	late := into[openapi.ScheduledMessage](t, post(bob, general.Id, object{"sendAt": time.Now().AddDate(0, 0, 119)}), http.StatusCreated)
	// A change is checked as scheduling is.
	path := scheduledPath(acme, "/", late.Id.String())
	if got := a.call(t, bob, http.MethodPatch, path, object{"body": "<@channel> lunch"}, ifMatch(late.Etag)); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("everybody, not allowed, as a change: status %d, body %q", got.status, got.body)
	}
	got := a.call(t, bob, http.MethodPatch, path, object{"sendAt": time.Now().AddDate(0, 0, 121)}, ifMatch(late.Etag))
	if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"sendAt: invalid"}) {
		t.Errorf("in 121 days, as a change: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from files where id = $1 and scheduled_message_id is null", adasFile.Id); n != 1 {
		t.Error("a refused request took ada's file")
	}

	for range 99 {
		a.schedule(t, bob, acme, general.Id, object{"body": "again"})
	}
	full := post(bob, general.Id, nil)
	if !full.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("the 101st: status %d, body %q", full.status, full.body)
	}
	// The limit is per member: ada schedules as before.
	a.schedule(t, ada, acme, general.Id, object{"body": "mine"})
	mine := a.scheduledOf(t, bob, acme)
	if len(mine) != 100 {
		t.Fatalf("bob lists %d, want 100", len(mine))
	}
	if got := a.call(t, bob, http.MethodDelete, scheduledPath(acme, "/", mine[0].Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d", got.status)
	}
	if got := post(bob, general.Id, nil); got.status != http.StatusCreated {
		t.Errorf("after deleting one: status %d, body %q", got.status, got.body)
	}
}

// One's scheduled messages are one's own: nobody else in the space sees them, changes them or deletes them,
// not even who owns the space.
func TestScheduledMessagesAreTheirAuthorsAlone(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	scheduled := a.schedule(t, bob, acme, general.Id, object{"body": "a surprise"})

	if got := a.scheduledOf(t, ada, acme); len(got) != 0 {
		t.Errorf("ada lists %+v", got)
	}
	path := scheduledPath(acme, "/", scheduled.Id.String())
	nowhere := scheduledPath(acme, "/", uuid.NewString())
	for name, got := range map[string][2]answer{
		"read":   {a.call(t, ada, http.MethodGet, path, nil), a.call(t, ada, http.MethodGet, nowhere, nil)},
		"change": {a.call(t, ada, http.MethodPatch, path, object{"body": "spoiled"}, ifMatch(scheduled.Etag)), a.call(t, ada, http.MethodPatch, nowhere, object{"body": "spoiled"}, ifMatch(scheduled.Etag))},
		"delete": {a.call(t, ada, http.MethodDelete, path, nil), a.call(t, ada, http.MethodDelete, nowhere, nil)},
	} {
		if !got[0].failed(t, http.StatusNotFound, "not_found") || withoutRequestID(t, got[0].body) != withoutRequestID(t, got[1].body) {
			t.Errorf("%s by ada: status %d, body %q, want what nothing answers: %q", name, got[0].status, got[0].body, got[1].body)
		}
	}
	shown := into[openapi.ScheduledMessage](t, a.call(t, bob, http.MethodGet, path, nil), http.StatusOK)
	if shown.Body != "a surprise" || shown.Etag != scheduled.Etag {
		t.Errorf("bob's message after ada's attempts = %+v", shown)
	}
}

// Deleting a scheduled message deletes its files with it. While it waits, the files are not taken back after a day
// like files nobody sent, and cannot be taken back on their own.
func TestTheFilesOfAScheduledMessageWaitWithIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	waiting := a.upload(t, ada, acme, general.Id, "waiting.txt", []byte("later"))
	forgotten := a.upload(t, ada, acme, general.Id, "forgotten.txt", []byte("never"))
	scheduled := a.schedule(t, ada, acme, general.Id, object{"body": "", "attachments": []uuid.UUID{waiting.Id}, "sendAt": time.Now().AddDate(0, 0, 30)})
	if got := a.call(t, ada, http.MethodDelete, filePath(acme, waiting.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("take back a file that waits with a scheduled message: status %d", got.status)
	}
	// Sent now, the file is not taken along: it belongs to the scheduled message.
	sent := a.call(t, ada, http.MethodPost, conversationPath(acme, general.Id, "/messages"),
		object{"clientId": uuid.NewString(), "body": "now", "attachments": []uuid.UUID{waiting.Id}})
	if !sent.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("send the file of a scheduled message now: status %d, body %q", sent.status, sent.body)
	}
	// Without its file the text may not be empty.
	path := scheduledPath(acme, "/", scheduled.Id.String())
	emptied := into[openapi.ScheduledMessage](t, a.call(t, ada, http.MethodPatch, path, object{"body": ""}, ifMatch(scheduled.Etag)), http.StatusOK)
	if emptied.Body != "" || len(emptied.Attachments) != 1 {
		t.Errorf("emptied = %+v", emptied)
	}

	a.sql(t, "update files set created_at = now() - interval '25 hours' where id = any($1)", []uuid.UUID{waiting.Id, forgotten.Id})
	a.startWorker(t)
	eventually(t, "the forgotten file taken back", func() bool {
		return a.count(t, "select count(*) from files where id = $1 and deleted_at is not null", forgotten.Id) == 1
	})
	if n := a.count(t, "select count(*) from files where id = $1 and deleted_at is null", waiting.Id); n != 1 {
		t.Fatal("the file of the scheduled message was taken back")
	}

	if got := a.call(t, ada, http.MethodDelete, path, nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from files where id = $1 and deleted_at is not null", waiting.Id); n != 1 {
		t.Error("the file outlived its scheduled message")
	}
	if got := a.call(t, ada, http.MethodDelete, path, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("delete again: status %d", got.status)
	}
	if got := a.jobs(t, "scheduled_message_send"); len(got) != 0 {
		t.Errorf("jobs after deleting = %v, want none", got)
	}
}

// Whoever leaves the space or is removed takes their scheduled messages and their files along: nothing is sent
// in their name any more. A channel that is deleted takes along what was to be sent there.
func TestScheduledMessagesEndWithTheirAuthorsMembershipAndTheirChannel(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	general := a.mainChannel(t, ada, acme)
	doomed := a.channel(t, ada, acme, "doomed", nil)
	bobsFile := a.upload(t, bob, acme, general.Id, "bob.txt", []byte("bob's"))
	a.schedule(t, bob, acme, general.Id, object{"body": "from bob", "attachments": []uuid.UUID{bobsFile.Id}})
	a.schedule(t, cy, acme, general.Id, object{"body": "from cy"})
	adasOwn := a.schedule(t, ada, acme, general.Id, object{"body": "stays"})
	a.schedule(t, ada, acme, doomed.Id, object{"body": "goes with the channel"})
	l := a.startRealtime(t)
	adaTab := l.open(t, ada)

	if got := a.call(t, bob, http.MethodDelete, memberPath(acme, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, cyMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	for name, member := range map[string]uuid.UUID{"who left": bobMember.Id, "who was removed": cyMember.Id} {
		if n := a.count(t, "select count(*) from scheduled_messages where author_id = $1", member); n != 0 {
			t.Errorf("%d scheduled messages of %s are left", n, name)
		}
	}
	if n := a.count(t, "select count(*) from files where id = $1 and deleted_at is not null", bobsFile.Id); n != 1 {
		t.Error("the file of bob's scheduled message is not deleted")
	}
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, doomed.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete channel: status %d, body %q", got.status, got.body)
	}
	adaTab.awaits(t, "scheduled.changed")
	if got := a.scheduledOf(t, ada, acme); len(got) != 1 || got[0].Id != adasOwn.Id {
		t.Errorf("ada's list = %+v, want only the one in general", got)
	}
}

// An account whose deletion has begun sends nothing more, although its memberships last until account_delete
// takes them.
func TestADeletedAccountSendsNoScheduledMessage(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	scheduled := a.schedule(t, bob, acme, general.Id, object{"body": "from beyond"})
	// Without the job that would delete the account's scheduled messages with its memberships.
	a.sql(t, "update accounts set deleted_at = now() where id = (select account_id from memberships where id = $1)", bobMember.Id)

	a.startWorker(t)
	a.due(t)
	eventually(t, "bob's message failed", func() bool {
		return a.count(t, "select count(*) from scheduled_messages where id = $1 and failure = 'not_member'", scheduled.Id) == 1
	})
	if n := a.count(t, "select count(*) from messages where author_id = $1 and kind = 'text'", bobMember.Id); n != 0 {
		t.Errorf("%d messages went out", n)
	}
}

// The export of an account has what its owner scheduled and has not been sent, with the reason of a failure.
func TestTheExportOfAnAccountHasItsScheduledMessages(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	file := a.upload(t, ada, acme, general.Id, "later.txt", []byte("later"))
	scheduled := a.schedule(t, ada, acme, general.Id, object{"body": "later", "attachments": []uuid.UUID{file.Id}})

	export := exported[openapi.AccountExport](t, a, ada, "/api/v1/account/export", "nacho-account")
	if len(export.Spaces) != 1 {
		t.Fatalf("export has %d spaces", len(export.Spaces))
	}
	got := export.Spaces[0].ScheduledMessages
	if len(got) != 1 || got[0].Id != scheduled.Id || got[0].Body != "later" || got[0].State != "pending" || got[0].Failure != nil ||
		len(got[0].Files) != 1 || got[0].Files[0].Id != file.Id || !got[0].SendAt.Equal(scheduled.SendAt) {
		t.Errorf("scheduled messages in the export = %+v", got)
	}
}
