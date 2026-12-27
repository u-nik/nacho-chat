//go:build integration

package api_test

import (
	"context"
	"net/http"
	"slices"
	"testing"

	"github.com/google/uuid"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

// The routes of retention (docs/specification.md 3.35), and what it does where several spaces and applications take
// part. The rules have their tests in internal/spaces, what goes with a message in internal/chat.

// work puts a job into the queue and waits until the worker of the test has done it.
func (a *app) work(t *testing.T, args river.JobArgs) {
	t.Helper()
	jobs, err := worker.NewInserter(a.database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	inserted, err := jobs.Insert(context.Background(), args, nil)
	if err != nil {
		t.Fatalf("queue %s: %v", args.Kind(), err)
	}
	eventually(t, "the job "+args.Kind(), func() bool {
		return a.count(t, "select count(*) from river.river_job where id = $1 and state = 'completed'", inserted.Job.ID) == 1
	})
}

// monthOld gives a space a period of 30 days for its channels, and lets these messages be older than that.
func (a *app) monthOld(t *testing.T, space openapi.Space, messages ...uuid.UUID) {
	t.Helper()
	a.sql(t, "update spaces set channel_retention_days = 30 where id = $1", space.Id)
	a.sql(t, "update messages set created_at = now() - interval '40 days' where id = any ($1)", messages)
}

func TestTheRoutesOfRetention(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, gus := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "gus")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "admin")
	a.join(t, ada, acme, cy, "member")
	town := a.channel(t, ada, acme, "town", nil)
	a.guest(t, ada, acme, gus, town.Id)
	old := a.say(t, ada, acme, town.Id, "long ago")
	a.sql(t, "update messages set created_at = now() - interval '40 days' where id = $1", old.Id)
	ofSpace, ofTown := spacePath(acme, "/retention"), conversationPath(acme, town.Id, "/retention")

	for name, who := range map[string]*person{"an admin": bob, "a member": cy, "a guest": gus} {
		for what, got := range map[string]answer{
			"sets the period of the space": a.call(t, who, http.MethodPut, ofSpace, object{"channels": 30, "directMessages": nil}, ifMatch(acme.Etag)),
			"counts in the space":          a.call(t, who, http.MethodGet, ofSpace+"/due?of=channels&days=30", nil),
			"sets the period of a channel": a.call(t, who, http.MethodPut, ofTown, object{"own": true, "days": 30}, ifMatch(town.Etag)),
			"counts in a channel":          a.call(t, who, http.MethodGet, ofTown+"/due?days=30", nil),
		} {
			if !got.failed(t, http.StatusForbidden, "forbidden") {
				t.Errorf("%s %s: status %d, body %q", name, what, got.status, got.body)
			}
		}
	}

	for path, want := range map[string]openapi.RetentionCount{
		ofSpace + "/due?of=channels&days=30":       {Messages: 1},
		ofSpace + "/due?of=channels&days=41":       {},
		ofSpace + "/due?of=directMessages&days=30": {},
		ofTown + "/due?days=30":                    {Messages: 1},
	} {
		if got := into[openapi.RetentionCount](t, a.call(t, ada, http.MethodGet, path, nil), http.StatusOK); got != want {
			t.Errorf("%s = %+v, want %+v", path, got, want)
		}
	}
	for path, field := range map[string]string{"/due?of=everything&days=30": "of: invalid", "/due?of=channels&days=0": "days: invalid"} {
		if got := a.call(t, ada, http.MethodGet, ofSpace+path, nil); !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{field}) {
			t.Errorf("%s: status %d, body %q", path, got.status, got.body)
		}
	}

	got := a.call(t, ada, http.MethodPut, ofSpace, object{"channels": 30, "directMessages": 90}, ifMatch(acme.Etag))
	space := into[openapi.Space](t, got, http.StatusOK)
	if got.header.Get("ETag") != space.Etag || space.Etag == acme.Etag || space.Retention.Channels.Days != nil || *space.Retention.Channels.Next.Days != 30 || *space.Retention.DirectMessages.Next.Days != 90 {
		t.Errorf("ETag %q for %+v with %+v", got.header.Get("ETag"), space, space.Retention)
	}
	got = a.call(t, ada, http.MethodPut, ofTown, object{"own": true, "days": nil}, ifMatch(town.Etag))
	state := into[openapi.ConversationRetentionState](t, got, http.StatusOK)
	if got.header.Get("ETag") != state.Etag || state.Retention == nil || state.Retention.Days != nil {
		t.Errorf("ETag %q for %+v", got.header.Get("ETag"), state)
	}
	// Everybody in the channel sees by what it goes, the guest as well.
	if shown := a.conversation(t, gus, acme, town.Id); shown.Etag != state.Etag || shown.Retention == nil || shown.ExpiredSeq == nil {
		t.Errorf("the guest sees %+v", shown)
	}
	if shown := into[openapi.Space](t, a.call(t, gus, http.MethodGet, spacePath(acme), nil), http.StatusOK); shown.Retention == nil || *shown.Retention.Channels.Next.Days != 30 {
		t.Errorf("the guest sees the space with %+v", shown.Retention)
	}
	log := a.auditLog(t, ada, acme, "?action=space.retention_changed&action=channel.retention_changed")
	if len(log.Items) != 3 {
		t.Errorf("the audit log has %d entries about periods, want 3", len(log.Items))
	}
}

// Each space applies its own period to its own conversation (3.27): what one deletes, the other keeps, and what it
// deleted does not come back with a change in the other. A thread that goes on gets a placeholder to stand under.
func TestASharedChannelKeepsToThePeriodOfEachSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	saidHere := a.say(t, s.ada, s.acme, s.launch.Id, "from acme")
	copyThere := a.copied(t, s.tim, s.globex, s.copy.Id, "the message of acme in globex", saying("from acme"))
	saidThere := a.say(t, s.tim, s.globex, s.copy.Id, "from globex")
	copyHere := a.copied(t, s.ada, s.acme, s.launch.Id, "the message of globex in acme", saying("from globex"))
	a.copiesWorked(t, saidHere.Id)
	a.copiesWorked(t, saidThere.Id)

	// Acme deletes both, its own and the copy.
	a.monthOld(t, s.acme, saidHere.Id, copyHere.Id, copyThere.Id, saidThere.Id)
	before := a.count(t, "select count(*) from river.river_job where kind = $1", chat.SharedMessageArgs{}.Kind())
	a.work(t, chat.SpaceRetentionArgs{SpaceID: s.acme.Id})
	if got := a.history(t, s.ada, s.acme, s.launch.Id, ""); len(got) != 0 {
		t.Errorf("acme still has %+v", got)
	}
	if n := a.count(t, "select count(*) from river.river_job where kind = $1", chat.SharedMessageArgs{}.Kind()); n != before {
		t.Errorf("%d jobs tell globex of what acme deleted", n-before)
	}
	// A job that comes late reads nothing that it could copy as a deletion.
	a.copyAgain(t, s.acme, saidHere.Id)
	if got := a.history(t, s.tim, s.globex, s.copy.Id, ""); len(got) != 2 || got[0].Body != "from acme" || got[1].Body != "from globex" || got[0].DeletedAt != nil || got[1].DeletedAt != nil {
		t.Errorf("globex has %+v, want both messages", got)
	}

	// An edit and a reaction there do not bring the copy back here.
	a.edit(t, s.tim, s.globex, s.copy.Id, saidThere.Id, "from globex, better")
	a.copyAgain(t, s.globex, saidThere.Id)
	if got := a.history(t, s.ada, s.acme, s.launch.Id, ""); len(got) != 0 {
		t.Errorf("a change in globex brings back %+v", got)
	}
	// The conversation goes on there under both, and here under a placeholder of each.
	a.reply(t, s.tim, s.globex, s.copy.Id, saidThere.Id, "an answer to globex")
	a.reply(t, s.tim, s.globex, s.copy.Id, copyThere.Id, "an answer to acme")
	for _, test := range []struct {
		answer string
		author uuid.UUID
	}{{"an answer to globex", copyHere.Author.Id}, {"an answer to acme", s.adaMember}} {
		var placeholder openapi.Message
		eventually(t, "a placeholder with "+test.answer, func() bool {
			return slices.ContainsFunc(a.history(t, s.ada, s.acme, s.launch.Id, ""), func(message openapi.Message) bool {
				if message.DeletedAt == nil || message.Body != "" || message.Thread == nil {
					return false
				}
				replies := a.replies(t, s.ada, s.acme, s.launch.Id, message.Id, "")
				placeholder = message
				return len(replies) == 1 && replies[0].Body == test.answer
			})
		})
		if placeholder.Author.Id != test.author {
			t.Errorf("the placeholder with %q is by %+v, want %s", test.answer, placeholder.Author, test.author)
		}
	}
	// An answer from here still finds the message there.
	a.reply(t, s.mia, s.acme, s.launch.Id, saidHere.Id, "an answer from here")
	eventually(t, "the answer from acme under the message in globex", func() bool {
		return slices.ContainsFunc(a.replies(t, s.tim, s.globex, s.copy.Id, copyThere.Id, ""), saying("an answer from here"))
	})
	if got := a.history(t, s.tim, s.globex, s.copy.Id, ""); len(got) != 2 || got[0].DeletedAt != nil || got[1].DeletedAt != nil {
		t.Errorf("globex has %+v, want both messages as they were", got)
	}
}

// Retention empties the copies that messages of its own space carry of what is gone. What a message brought into another
// space stays there until that one deletes it.
func TestWhatRetentionTakesFromAForwardedMessageStaysInTheOtherSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	secret := a.channel(t, s.ada, s.acme, "merger", object{"private": true})
	plan := a.upload(t, s.ada, s.acme, secret.Id, "plan.txt", []byte("the plan"))
	original := a.sayWith(t, s.ada, s.acme, secret.Id, "we buy", plan.Id)
	a.released(t, s.ada, s.acme, plan.Id)
	sent := a.forward(t, s.ada, s.acme, s.launch.Id, original.Id, "for you")
	there := a.copied(t, s.tim, s.globex, s.copy.Id, "the forwarded message in globex", func(message openapi.Message) bool {
		return message.Body == "for you" && message.Forwarded != nil && message.Forwarded.Body == "we buy" &&
			len(message.Forwarded.Attachments) == 1 && message.Forwarded.Attachments[0].Status == openapi.Released
	})
	a.monthOld(t, s.acme, original.Id)
	a.work(t, chat.SpaceRetentionArgs{SpaceID: s.acme.Id})
	eventually(t, "the end of the copy in acme", func() bool {
		return a.count(t, "select count(*) from message_forwards where message_id = $1 and cleared_at is not null and body = ''", sent.Id) == 1
	})
	emptied(t, "acme", a.message(t, s.ada, s.acme, s.launch.Id, sent.Id), "Ada", original.CreatedAt)
	// The comment is edited, which copies the message once more.
	a.edit(t, s.ada, s.acme, s.launch.Id, sent.Id, "for both of you")
	a.copied(t, s.tim, s.globex, s.copy.Id, "the edit of the comment", func(message openapi.Message) bool {
		return message.Id == there.Id && message.Body == "for both of you"
	})
	a.copiesWorked(t, sent.Id)
	kept := a.message(t, s.tim, s.globex, s.copy.Id, there.Id)
	if kept.Forwarded == nil || kept.Forwarded.OriginalDeleted || kept.Forwarded.Body != "we buy" || len(kept.Forwarded.Attachments) != 1 {
		t.Fatalf("globex has %+v", kept.Forwarded)
	}
	if _, got := a.download(t, s.tim, filePath(s.globex, kept.Forwarded.Attachments[0].Id, "/content")); string(got) != "the plan" {
		t.Errorf("tim downloads %q from globex", got)
	}
}

// What somebody has deleted by hand goes in the other space as well, also if its period is over before that one hears of
// it.
func TestADeletionByHandReachesTheOtherSpaceBehindRetention(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	said := a.say(t, s.ada, s.acme, s.launch.Id, "a mistake")
	there := a.copied(t, s.tim, s.globex, s.copy.Id, "the message in globex", saying("a mistake"))
	a.reply(t, s.ada, s.acme, s.launch.Id, said.Id, "really")
	eventually(t, "the reply in globex", func() bool { return len(a.replies(t, s.tim, s.globex, s.copy.Id, there.Id, "")) == 1 })
	a.copiesWorked(t, said.Id)
	// The job that copies the deletion still waits.
	a.sql(t, "update messages set body = '', deleted_at = now() where id = $1", said.Id)
	a.monthOld(t, s.acme, said.Id)
	a.work(t, chat.SpaceRetentionArgs{SpaceID: s.acme.Id})
	if n := a.count(t, "select count(*) from messages where id = $1 and expired_at is not null", said.Id); n != 1 {
		t.Fatal("no placeholder of retention is left in acme")
	}
	a.copyAgain(t, s.acme, said.Id)
	if got := a.history(t, s.tim, s.globex, s.copy.Id, ""); len(got) != 1 || got[0].Id != there.Id || got[0].DeletedAt == nil || got[0].Body != "" {
		t.Errorf("globex has %+v, want a placeholder", got)
	}
}

// A connected application pages back to the first message that is left, and is not told of older ones that are gone.
func TestAnApplicationStopsWhereRetentionHasDeleted(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	general := a.mainChannel(t, ada, acme)
	var sent []openapi.Message
	for i := range 6 {
		sent = append(sent, a.say(t, ada, acme, general.Id, "message "+string(rune('a'+i))))
	}
	thread := sent[0]
	var replies []openapi.Message
	for i := range 4 {
		replies = append(replies, a.reply(t, ada, acme, general.Id, thread.Id, "reply "+string(rune('a'+i))))
	}
	a.startWorker(t)
	a.monthOld(t, acme, sent[0].Id, sent[1].Id, sent[2].Id, replies[0].Id)
	a.work(t, chat.SpaceRetentionArgs{SpaceID: acme.Id})
	assistant := a.application(t, a.connected(t, ada, false, acme).AccessToken, "")
	for _, test := range []struct {
		older     int64
		first     int64
		size      int
		hasBefore bool
	}{{7, 5, 2, true}, {5, 1, 2, false}, {7, 4, 3, true}, {4, 1, 1, false}} {
		page := ask[messagesAnswer](t, assistant, "read_messages", object{"conversation": general.Id.String(), "olderThan": test.older, "limit": test.size})
		if len(page.Messages) != test.size || page.Messages[0].Position != test.first || page.HasOlder != test.hasBefore {
			t.Errorf("before %d: %+v, older %t", test.older, page.Messages, page.HasOlder)
		}
	}
	page := ask[messagesAnswer](t, assistant, "read_thread", object{"message": thread.Permalink, "limit": 2})
	if len(page.Replies) != 2 || !page.HasOlder {
		t.Errorf("the newest replies: %+v, older %t", page.Replies, page.HasOlder)
	}
	page = ask[messagesAnswer](t, assistant, "read_thread", object{"message": thread.Permalink, "olderThan": page.Replies[0].Position})
	if len(page.Replies) != 1 || page.Replies[0].Position != 2 || page.HasOlder {
		t.Errorf("the replies before them: %+v, older %t", page.Replies, page.HasOlder)
	}
}
