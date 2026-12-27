//go:build integration

package api_test

import (
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func (a *app) readAll(t *testing.T, who *person, space openapi.Space, body object) {
	t.Helper()
	if got := a.call(t, who, http.MethodPost, spacePath(space, "/read-all"), body); got.status != http.StatusNoContent {
		t.Fatalf("%s marks all as read: status %d, body %q", who.name, got.status, got.body)
	}
}

// Every device of the member hears one event for the lists and one for the threads, however much was unread, and
// nobody else hears anything.
func TestMarkingAllAsReadReachesTheDevicesOfTheMemberOnce(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	town := a.channel(t, ada, acme, "town", nil)
	a.joinChannel(t, ada, acme, town.Id, bobMember.Id)
	for _, channel := range []uuid.UUID{general.Id, town.Id} {
		root := a.say(t, ada, acme, channel, "ideas?")
		a.reply(t, bob, acme, channel, root.Id, "one")
		a.reply(t, ada, acme, channel, root.Id, "two")
	}
	l := a.startRealtime(t)
	adaTab, bobTab, bobPhone := l.open(t, ada), l.open(t, bob), l.open(t, bob)

	a.readAll(t, bob, acme, object{})
	for _, b := range []*tab{bobTab, bobPhone} {
		heard := b.hears(t, "conversations.changed", "threads.changed")
		for _, got := range heard {
			// About all of them: neither a conversation nor a thread is named.
			if got.SpaceID != acme.Id || got.ConversationID != uuid.Nil || got.MessageID != uuid.Nil {
				t.Errorf("%s heard %+v", b.who.name, got)
			}
		}
	}
	if got := a.unread(t, bob, acme); got.UnreadCount != 0 || got.MentionCount != 0 || got.ThreadCount != 0 {
		t.Errorf("after marking all as read bob has %+v", got)
	}
	l.quiet(t, adaTab, bobTab, bobPhone)

	// With everything read there is no news.
	a.readAll(t, bob, acme, object{})
	a.readAll(t, bob, acme, object{"conversationIds": []uuid.UUID{general.Id, town.Id}})
	l.quiet(t, adaTab, bobTab, bobPhone)
}

// A group mentions the member in a thread, and they follow it: everything in it is read by that. There is no news then
// either.
func TestMarkingAllAsReadTellsNothingOfAMentionInAThreadFollowedSince(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.startWorker(t)
	general := a.mainChannel(t, ada, acme)
	design := a.group(t, ada, acme, "design", nil)
	a.addToGroup(t, ada, acme, design.Id, bobMember.Id)
	root := a.say(t, ada, acme, general.Id, "the new logo")
	answered := a.reply(t, ada, acme, general.Id, root.Id, groupMention(design.Id)+" what do you think?")
	a.told(t)
	a.readAll(t, bob, acme, object{"conversationIds": []uuid.UUID{general.Id}})
	again := a.reply(t, ada, acme, general.Id, root.Id, groupMention(design.Id)+" and now?")
	a.told(t)
	a.hears(t, bob, map[uuid.UUID]openapi.NotificationKind{again.Id: openapi.NotificationKindMention})
	if got := a.call(t, bob, http.MethodPut, threadPath(acme, general.Id, root.Id, "/subscription"), nil); got.status != http.StatusOK {
		t.Fatalf("follow: status %d, body %q", got.status, got.body)
	}
	a.hears(t, bob, nil)

	l := a.startRealtime(t)
	bobTab := l.open(t, bob)
	a.readAll(t, bob, acme, object{})
	l.quiet(t, bobTab)
	if got := activityMessages(a.activityOf(t, bob, acme, "")); !slices.Equal(got, []uuid.UUID{again.Id, answered.Id}) {
		t.Errorf("bob's activity = %v, want both mentions", got)
	}
}

// What notified the member is read with the messages: in conversations, in threads they follow and, through a group,
// in threads they do not follow. All of it stays in their activity. The reminder of a message they saved stays as well: it
// has nothing to do with reading.
func TestMarkingAllAsReadEndsTheNotifications(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	a.startWorker(t)
	general, team := a.mainChannel(t, ada, acme), a.channel(t, ada, acme, "team", nil)
	for _, member := range []uuid.UUID{bobMember.Id, cyMember.Id} {
		a.joinChannel(t, ada, acme, team.Id, member)
	}
	design := a.group(t, ada, acme, "design", nil)
	a.addToGroup(t, ada, acme, design.Id, bobMember.Id, cyMember.Id)
	mentioned := map[uuid.UUID]openapi.NotificationKind{}
	inTeam := map[uuid.UUID]openapi.NotificationKind{}
	remindedOf := map[uuid.UUID]openapi.NotificationKind{}
	for _, channel := range []uuid.UUID{general.Id, team.Id} {
		said := a.say(t, ada, acme, channel, "hi "+groupMention(design.Id))
		root := a.say(t, ada, acme, channel, "the new logo")
		answered := a.reply(t, ada, acme, channel, root.Id, groupMention(design.Id)+" what do you think?")
		for _, message := range []uuid.UUID{said.Id, answered.Id} {
			mentioned[message] = openapi.NotificationKindMention
			if channel == team.Id {
				inTeam[message] = openapi.NotificationKindMention
				remindedOf[message] = openapi.NotificationKindReminder
			}
		}
	}
	a.told(t)
	a.hears(t, bob, mentioned)
	a.hears(t, cy, mentioned)
	// The activity lists every mention, read or not, and its counter the unread ones.
	listed := func(who *person, unread map[uuid.UUID]openapi.NotificationKind) {
		t.Helper()
		entries := a.activityOf(t, who, acme, "").Items
		if len(entries) != len(mentioned) {
			t.Errorf("%s's activity has %d entries, want %d", who.name, len(entries), len(mentioned))
		}
		for _, entry := range entries {
			if _, want := unread[entry.Message.Id]; entry.Unread != want {
				t.Errorf("%s's activity has %q unread: %t, want %t", who.name, entry.Message.Body, entry.Unread, want)
			}
		}
		if got := a.activityCounter(t, who, acme); got != int64(len(unread)) {
			t.Errorf("%s's activity counts %d, want %d", who.name, got, len(unread))
		}
	}
	listed(bob, mentioned)

	// Of one conversation, what is in it.
	a.readAll(t, bob, acme, object{"conversationIds": []uuid.UUID{general.Id}})
	a.hears(t, bob, inTeam)
	listed(bob, inTeam)

	for message := range remindedOf {
		a.saves(t, bob, acme, message, object{"remindAt": time.Now().Add(time.Hour)})
	}
	a.comesDue(t)
	told := func() int {
		return a.count(t, "select count(*) from notifications where member_id = $1 and reminder", bobMember.Id)
	}
	eventually(t, "the reminders", func() bool { return told() == len(remindedOf) })
	a.readAll(t, bob, acme, object{})
	a.hears(t, bob, remindedOf)
	listed(bob, nil)
	a.hears(t, cy, mentioned)
	listed(cy, mentioned)
}
