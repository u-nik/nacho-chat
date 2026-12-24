//go:build integration

package api_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail"
	"github.com/u-nik/nacho-chat/apps/server/internal/realtime"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

const pushSubscriptionPath = "/api/v1/session/push-subscription"

// told waits until worker has worked out whom everything said so far concerns.
func (a *app) told(t *testing.T) {
	t.Helper()
	eventually(t, "the notifications of what was said", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind in ('message_notify', 'message_notify_named') and state <> 'completed'") == 0
	})
}

// heardOf returns what who was told about and has not read, across spaces: message and reason.
func (a *app) heardOf(t *testing.T, who *person) map[uuid.UUID]openapi.NotificationKind {
	t.Helper()
	list := into[openapi.NotificationRefList](t, a.call(t, who, http.MethodGet, "/api/v1/notifications?limit=100", nil), http.StatusOK)
	heard := map[uuid.UUID]openapi.NotificationKind{}
	for _, item := range list.Items {
		heard[item.MessageId] = item.Kind
	}
	return heard
}

// hears checks what who was told about and has not read.
func (a *app) hears(t *testing.T, who *person, want map[uuid.UUID]openapi.NotificationKind) {
	t.Helper()
	got := a.heardOf(t, who)
	if len(got) != len(want) {
		t.Errorf("%s was told about %d messages, want %d: %v", who.name, len(got), len(want), got)
		return
	}
	for message, kind := range want {
		if got[message] != kind {
			t.Errorf("%s was told about %s as %q, want %q", who.name, message, got[message], kind)
		}
	}
}

func notificationPath(space openapi.Space, message uuid.UUID) string {
	return spacePath(space, "/notifications/", message.String())
}

// level sets how much of a conversation who wants to hear of.
func (a *app) level(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, level string) answer {
	t.Helper()
	return a.call(t, who, http.MethodPut, conversationPath(space, conversation, "/notification-level"), object{"level": level})
}

func (a *app) leveled(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, level string) {
	t.Helper()
	if got := into[openapi.NotificationLevelState](t, a.level(t, who, space, conversation, level), http.StatusOK); string(got.Level) != level {
		t.Fatalf("%s set the level %q and got %q", who.name, level, got.Level)
	}
}

// channels changes through which channels the account of who wants to be notified.
func (a *app) channels(t *testing.T, who *person, change object) openapi.Account {
	t.Helper()
	account, _ := a.account(t, who)
	updated := a.call(t, who, http.MethodPatch, "/api/v1/account", object{"notifications": change}, ifMatch(account.Etag))
	return into[openapi.Account](t, updated, http.StatusOK)
}

// One message reaches people in different ways, by turns in the order in which they joined: their memberships are locked
// in that order all the same, which every transaction keeps to (testenv.Database).
func TestAMessageTellsPeopleInDifferentWaysAtOnce(t *testing.T) {
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	text := "to all of you:"
	var people []*person
	for i, name := range []string{"bob", "cy", "dan", "eve"} {
		who := a.person(t, name)
		text += " <@" + a.join(t, ada, acme, who, "member").Id.String() + ">"
		a.channels(t, who, object{"email": i%2 == 0})
		people = append(people, who)
	}
	a.startWorker(t)
	said := a.say(t, ada, acme, a.mainChannel(t, ada, acme).Id, text)
	a.told(t)
	for _, who := range people {
		a.hears(t, who, map[uuid.UUID]openapi.NotificationKind{said.Id: openapi.NotificationKindMention})
	}
	if n := a.count(t, "select count(*) from notifications where message_id = $1 and mail_pending", said.Id); n != 2 {
		t.Errorf("%d of them get an e-mail, want the two who want one", n)
	}
}

// A message concerns who asked to hear of it: everybody in a direct message, in a channel whoever it
// names, and whoever wants to hear everything. Whoever muted a conversation hears nothing of it, and
// nobody is told about what they wrote themselves.
func TestAMessageConcernsWhoAskedToHearOfIt(t *testing.T) {
	a := newApp(t)
	ada, bob, cy, dan := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "member")
	danMember := a.join(t, ada, acme, dan, "member")
	a.startWorker(t)
	general := a.mainChannel(t, ada, acme)

	// Nobody has chosen anything: a channel tells about mentions, a direct message about everything.
	if got := a.conversation(t, bob, acme, general.Id).Membership.NotificationLevel; got != openapi.Mentions {
		t.Errorf("a channel starts at the level %q, want mentions", got)
	}
	a.leveled(t, cy, acme, general.Id, "all")
	a.leveled(t, dan, acme, general.Id, "muted")
	for who, want := range map[*person]openapi.NotificationLevel{bob: openapi.Mentions, cy: openapi.All, dan: openapi.Muted} {
		if got := a.conversation(t, who, acme, general.Id).Membership.NotificationLevel; got != want {
			t.Errorf("%s reads the level %q, want %q", who.name, got, want)
		}
	}

	plain := a.say(t, ada, acme, general.Id, "good morning")
	named := a.say(t, ada, acme, general.Id, "ping "+mention(bobMember.Id)+" and "+mention(danMember.Id))
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{bobMember.Id}}), http.StatusCreated)
	if got := a.conversation(t, bob, acme, direct.Id).Membership.NotificationLevel; got != openapi.All {
		t.Errorf("a direct message starts at the level %q, want all", got)
	}
	whispered := a.say(t, ada, acme, direct.Id, "psst")
	a.told(t)

	a.hears(t, ada, nil)
	a.hears(t, bob, map[uuid.UUID]openapi.NotificationKind{named.Id: openapi.NotificationKindMention, whispered.Id: openapi.NotificationKindDirect})
	a.hears(t, cy, map[uuid.UUID]openapi.NotificationKind{plain.Id: openapi.NotificationKindMessage, named.Id: openapi.NotificationKindMessage})
	a.hears(t, dan, nil)

	// A direct message can be turned down to mentions, and muted.
	a.leveled(t, bob, acme, direct.Id, "mentions")
	a.say(t, ada, acme, direct.Id, "still there?")
	called := a.say(t, ada, acme, direct.Id, mention(bobMember.Id)+" hello?")
	a.told(t)
	a.hears(t, bob, map[uuid.UUID]openapi.NotificationKind{
		named.Id: openapi.NotificationKindMention, whispered.Id: openapi.NotificationKindDirect, called.Id: openapi.NotificationKindMention,
	})

	// Reading takes away what was read, and only that.
	if got := a.readState(t, bob, acme, direct.Id, called.Seq); got.status != http.StatusOK {
		t.Fatalf("read: status %d, body %q", got.status, got.body)
	}
	a.hears(t, bob, map[uuid.UUID]openapi.NotificationKind{named.Id: openapi.NotificationKindMention})
	// Unread again brings it back.
	if got := a.readState(t, bob, acme, direct.Id, 0); got.status != http.StatusOK {
		t.Fatalf("unread: status %d, body %q", got.status, got.body)
	}
	if got := a.heardOf(t, bob); len(got) != 3 {
		t.Errorf("after marking the direct message as unread bob is told about %d messages, want 3", len(got))
	}

	// A deleted message is nothing to be told about.
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, general.Id, named.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	a.hears(t, cy, map[uuid.UUID]openapi.NotificationKind{plain.Id: openapi.NotificationKindMessage})
	if n := a.count(t, "select count(*) from notifications where message_id = $1", named.Id); n != 0 {
		t.Errorf("%d notifications are left of a deleted message", n)
	}
}

// The level belongs to the member and is theirs to set, in conversations they belong to.
func TestTheLevelOfAConversationIsSetByItsMember(t *testing.T) {
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.space(t, eve, "globex")
	general := a.mainChannel(t, ada, acme)
	open := a.channel(t, ada, acme, "open", nil)
	secret := a.channel(t, ada, acme, "secret", object{"private": true})

	if got := a.level(t, bob, acme, general.Id, "loud"); !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"level: invalid"}) {
		t.Errorf("a level there is not: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, bob, http.MethodPut, conversationPath(acme, general.Id, "/notification-level"), object{}); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("no level: status %d, body %q", got.status, got.body)
	}
	if got := a.level(t, bob, acme, open.Id, "all"); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a public channel bob has not joined: status %d, body %q", got.status, got.body)
	}
	if got := a.level(t, bob, acme, secret.Id, "all"); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a private channel of others: status %d, body %q", got.status, got.body)
	}
	if got := a.level(t, eve, acme, general.Id, "all"); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("somebody from another space: status %d, body %q", got.status, got.body)
	}

	// The level of one member says nothing about the others, and the default is stored as no choice.
	a.leveled(t, bob, acme, general.Id, "all")
	if got := a.conversation(t, ada, acme, general.Id).Membership.NotificationLevel; got != openapi.Mentions {
		t.Errorf("after bob chose, ada reads the level %q", got)
	}
	a.leveled(t, bob, acme, general.Id, "mentions")
	if n := a.count(t, "select count(*) from conversation_members where member_id = $1 and notification_level is not null", bobMember.Id); n != 0 {
		t.Errorf("the default is stored as a choice in %d rows", n)
	}
	// The list of conversations says the same as the conversation.
	a.leveled(t, bob, acme, general.Id, "muted")
	for _, conversation := range a.conversations(t, bob, acme) {
		if conversation.Id == general.Id && conversation.Membership.NotificationLevel != openapi.Muted {
			t.Errorf("the list reads the level %q, want muted", conversation.Membership.NotificationLevel)
		}
	}
	for _, conversation := range a.browse(t, bob, acme, "") {
		if conversation.Id == general.Id && conversation.Membership.NotificationLevel != openapi.Muted {
			t.Errorf("the list of channels reads the level %q, want muted", conversation.Membership.NotificationLevel)
		}
	}

	// The other tabs of the member hear of it, nobody else does; the same level again changes nothing.
	l := a.startRealtime(t)
	adaTab, bobTab := l.open(t, ada), l.open(t, bob)
	a.leveled(t, bob, acme, general.Id, "all")
	if got := bobTab.hears(t, "conversation.changed")[0]; got.SpaceID != acme.Id || got.ConversationID != general.Id {
		t.Errorf("bob heard of %s in %s", got.ConversationID, got.SpaceID)
	}
	a.leveled(t, bob, acme, general.Id, "all")
	l.quiet(t, adaTab, bobTab)
}

// A muted conversation does not count towards what is unread in the space; what mentions the member does.
func TestAMutedConversationDoesNotCountAsUnread(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	one := a.say(t, ada, acme, general.Id, "one")
	a.say(t, ada, acme, general.Id, "two "+mention(bobMember.Id))
	// bob follows a thread there with an answer he has not read.
	a.reply(t, bob, acme, general.Id, one.Id, "me too")
	a.reply(t, ada, acme, general.Id, one.Id, "good")

	if got := a.unread(t, bob, acme); got.UnreadCount != 2 || got.MentionCount != 1 || got.ThreadCount != 1 {
		t.Fatalf("before muting: %d unread, %d mentions, %d threads, want 2, 1 and 1", got.UnreadCount, got.MentionCount, got.ThreadCount)
	}
	if got := a.unread(t, bob, acme); got.MutedCount != 0 {
		t.Fatalf("before muting: %d muted conversations", got.MutedCount)
	}
	a.ran(t, bob, acme, general.Id, "/mute")
	if got := a.unread(t, bob, acme); got.UnreadCount != 0 || got.MentionCount != 1 || got.MutedCount != 1 || got.ThreadCount != 0 {
		t.Errorf("muted: %d unread, %d mentions, %d muted, %d threads, want 0, 1, 1 and 0", got.UnreadCount, got.MentionCount, got.MutedCount, got.ThreadCount)
	}
	// The conversation itself still says how much there is to read.
	if got := a.conversation(t, bob, acme, general.Id).Membership; got.UnreadCount != 2 || got.MentionCount != 1 || got.NotificationLevel != openapi.Muted {
		t.Errorf("the muted conversation reads %d unread, %d mentions, level %q", got.UnreadCount, got.MentionCount, got.NotificationLevel)
	}
	if got := a.unread(t, ada, acme); got.UnreadCount != 0 {
		t.Errorf("ada, who wrote, has %d unread", got.UnreadCount)
	}

	// /unmute gives back the level of the kind of conversation, whatever was chosen before.
	a.ran(t, bob, acme, general.Id, "/unmute")
	if got := a.conversation(t, bob, acme, general.Id).Membership.NotificationLevel; got != openapi.Mentions {
		t.Errorf("/unmute in a channel leaves the level %q, want mentions", got)
	}
	if got := a.unread(t, bob, acme); got.UnreadCount != 2 || got.MutedCount != 0 || got.ThreadCount != 1 {
		t.Errorf("unmuted: %d unread, %d muted, %d threads, want 2, 0 and 1", got.UnreadCount, got.MutedCount, got.ThreadCount)
	}
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{bobMember.Id}}), http.StatusCreated)
	a.ran(t, bob, acme, direct.Id, "/mute")
	a.ran(t, bob, acme, direct.Id, "/unmute")
	if got := a.conversation(t, bob, acme, direct.Id).Membership.NotificationLevel; got != openapi.All {
		t.Errorf("/unmute in a direct message leaves the level %q, want all", got)
	}
	// A command is a second way to the route: it is refused where the route is.
	open := a.channel(t, ada, acme, "open", nil)
	if got := a.run(t, bob, acme, open.Id, "/mute"); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("/mute in a channel bob has not joined: status %d, body %q", got.status, got.body)
	}
}

// <@channel> addresses everybody in the conversation, <@here> those who are connected right now.
func TestHereAddressesOnlyWhoIsConnected(t *testing.T) {
	a := newApp(t)
	ada, bob, cy, dan, fay := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan"), a.person(t, "fay")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	danMember := a.join(t, ada, acme, dan, "member")
	fayMember := a.join(t, ada, acme, fay, "member")
	a.startWorker(t)
	general := a.mainChannel(t, ada, acme)
	a.presence.set(bobMember.Id, openapi.Online)
	a.presence.set(cyMember.Id, openapi.Away)
	a.leveled(t, fay, acme, general.Id, "muted")
	_ = fayMember

	here := a.say(t, ada, acme, general.Id, "<@here> lunch?")
	a.told(t)
	mentioned := map[uuid.UUID]openapi.NotificationKind{here.Id: openapi.NotificationKindMention}
	a.hears(t, bob, mentioned)
	a.hears(t, cy, mentioned)
	a.hears(t, dan, nil)
	a.hears(t, fay, nil)

	// Named next to <@here>, somebody hears of it wherever they are.
	both := a.say(t, ada, acme, general.Id, "<@here> and "+mention(danMember.Id))
	a.told(t)
	a.hears(t, dan, map[uuid.UUID]openapi.NotificationKind{both.Id: openapi.NotificationKindMention})

	everybody := a.say(t, ada, acme, general.Id, "<@channel> fire drill")
	a.told(t)
	a.hears(t, dan, map[uuid.UUID]openapi.NotificationKind{both.Id: openapi.NotificationKindMention, everybody.Id: openapi.NotificationKindMention})
	if got := a.heardOf(t, bob); len(got) != 3 || got[everybody.Id] != openapi.NotificationKindMention {
		t.Errorf("bob, who is online, was told %v", got)
	}
	// Muted stays muted, whoever is addressed.
	a.hears(t, fay, nil)

	// Without the store nobody is known to be here: <@here> reaches whom it names, <@channel> everybody.
	a.presence.fail(true)
	unknown := a.say(t, ada, acme, general.Id, "<@here> anybody?")
	a.told(t)
	if got := a.heardOf(t, bob); got[unknown.Id] != "" {
		t.Errorf("with the store down bob was told about <@here> as %q", got[unknown.Id])
	}
}

// An answer concerns who follows its thread and still belongs to the conversation.
func TestAnAnswerConcernsWhoFollowsItsThread(t *testing.T) {
	a := newApp(t)
	ada, bob, cy, dan := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	danMember := a.join(t, ada, acme, dan, "member")
	a.startWorker(t)
	team := a.channel(t, ada, acme, "team", nil)
	for _, member := range []uuid.UUID{bobMember.Id, cyMember.Id, danMember.Id} {
		a.joinChannel(t, ada, acme, team.Id, member)
	}
	root := a.say(t, ada, acme, team.Id, "where do we eat?")
	a.reply(t, bob, acme, team.Id, root.Id, "the usual")
	a.reply(t, cy, acme, team.Id, root.Id, "anything but the usual")
	a.told(t)
	// So far: ada follows as the author of the root, bob and cy since they answered. Each heard of the
	// answers of the others; dan, who only reads, of none.
	first := a.heardOf(t, ada)
	if len(first) != 2 {
		t.Fatalf("ada was told about %d answers to her message, want 2", len(first))
	}
	for message, kind := range first {
		if kind != openapi.NotificationKindThread {
			t.Errorf("ada was told about the answer %s as %q", message, kind)
		}
	}
	if got := a.heardOf(t, bob); len(got) != 1 {
		t.Errorf("bob was told about %d answers, want the one of cy", len(got))
	}
	a.hears(t, dan, nil)

	// Naming somebody in an answer makes them follow, and tells them as a mention.
	called := a.reply(t, ada, acme, team.Id, root.Id, mention(danMember.Id)+" you decide")
	a.told(t)
	a.hears(t, dan, map[uuid.UUID]openapi.NotificationKind{called.Id: openapi.NotificationKindMention})
	if got := a.heardOf(t, bob); got[called.Id] != openapi.NotificationKindThread {
		t.Errorf("bob was told about the answer as %q, want thread", got[called.Id])
	}

	// Reading the thread takes its answers away; reading the conversation does not.
	if got := a.readState(t, bob, acme, team.Id, root.Seq); got.status != http.StatusOK {
		t.Fatalf("read conversation: status %d", got.status)
	}
	if got := a.heardOf(t, bob); len(got) != 2 {
		t.Errorf("after reading the conversation bob is told about %d answers, want 2", len(got))
	}
	if got := a.call(t, bob, http.MethodPut, threadPath(acme, team.Id, root.Id, "/read-state"), object{"lastReadSeq": called.Seq}); got.status != http.StatusOK {
		t.Fatalf("read thread: status %d, body %q", got.status, got.body)
	}
	a.hears(t, bob, nil)

	// Who stops following, mutes the conversation or leaves it hears of no further answer.
	if got := a.call(t, bob, http.MethodDelete, threadPath(acme, team.Id, root.Id, "/subscription"), nil); got.status != http.StatusNoContent {
		t.Fatalf("unfollow: status %d, body %q", got.status, got.body)
	}
	a.leveled(t, cy, acme, team.Id, "muted")
	before := len(a.heardOf(t, cy))
	if got := a.call(t, dan, http.MethodDelete, conversationMemberPath(acme, team.Id, danMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	last := a.reply(t, ada, acme, team.Id, root.Id, "the usual it is")
	a.told(t)
	a.hears(t, bob, nil)
	if got := a.heardOf(t, cy); len(got) != before || got[last.Id] != "" {
		t.Errorf("cy, who muted the channel, was told about %d messages, before %d", len(got), before)
	}
	// What dan heard of before he left is gone with his membership.
	a.hears(t, dan, nil)
}

// <@channel> and <@here> in an answer reach whoever follows the thread and nobody else, whether they are
// connected or want to hear everything of the channel: answers do not count at the channel, and only who
// follows a thread has read it so far (docs/specification.md 3.14). Who may use them is checked all the same.
func TestChannelAndHereInAnAnswerReachOnlyWhoFollowsTheThread(t *testing.T) {
	a := newApp(t)
	ada, bob, cy, dan := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	danMember := a.join(t, ada, acme, dan, "member")
	a.startWorker(t)
	team := a.channel(t, ada, acme, "team", nil)
	for _, member := range []uuid.UUID{bobMember.Id, cyMember.Id, danMember.Id} {
		a.joinChannel(t, ada, acme, team.Id, member)
	}
	// cy is at a browser, dan wants to hear everything of the channel; neither follows the thread.
	a.presence.set(cyMember.Id, openapi.Online)
	a.leveled(t, dan, acme, team.Id, "all")
	root := a.say(t, ada, acme, team.Id, "where do we eat?")
	first := a.reply(t, bob, acme, team.Id, root.Id, "the usual")
	a.told(t)
	a.hears(t, ada, map[uuid.UUID]openapi.NotificationKind{first.Id: openapi.NotificationKindThread})
	a.hears(t, cy, nil)
	a.hears(t, dan, map[uuid.UUID]openapi.NotificationKind{root.Id: openapi.NotificationKindMessage})

	everybody := a.reply(t, ada, acme, team.Id, root.Id, "<@channel> decide by noon")
	here := a.reply(t, ada, acme, team.Id, root.Id, "<@here> anybody?")
	a.told(t)
	a.hears(t, bob, map[uuid.UUID]openapi.NotificationKind{everybody.Id: openapi.NotificationKindThread, here.Id: openapi.NotificationKindThread})
	a.hears(t, cy, nil)
	a.hears(t, dan, map[uuid.UUID]openapi.NotificationKind{root.Id: openapi.NotificationKindMessage})

	switched := a.call(t, ada, http.MethodPatch, spacePath(acme), object{"settings": object{"membersMayMentionChannel": false}},
		ifMatch(into[openapi.Space](t, a.call(t, ada, http.MethodGet, spacePath(acme), nil), http.StatusOK).Etag))
	if switched.status != http.StatusOK {
		t.Fatalf("switch off: status %d, body %q", switched.status, switched.body)
	}
	answer := a.call(t, bob, http.MethodPost, messagePath(acme, team.Id, root.Id)+"/replies", object{"clientId": uuid.NewString(), "body": "<@channel> me too"})
	if !answer.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("<@channel> in an answer by a member who may not: status %d, body %q", answer.status, answer.body)
	}
}

// The list of notifications runs across the spaces of the account in pages, the latest notification
// first: by when the job told of a message, not by when the message was sent.
func TestNotificationsAreListedAcrossSpacesInPages(t *testing.T) {
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	inAcme := a.join(t, ada, acme, bob, "member")
	inGlobex := a.join(t, eve, globex, bob, "member")
	type said struct {
		space   openapi.Space
		message openapi.Message
	}
	var all []said
	for i := range 3 {
		all = append(all, said{acme, a.say(t, ada, acme, a.mainChannel(t, ada, acme).Id, mention(inAcme.Id)+" acme "+string(rune('a'+i)))})
		all = append(all, said{globex, a.say(t, eve, globex, a.mainChannel(t, eve, globex).Id, mention(inGlobex.Id)+" globex "+string(rune('a'+i)))})
	}
	// The job gets to the first message last, the way a busy queue or a second attempt has it: of all
	// notifications this one is the latest.
	sent := append(slices.Clone(all[1:]), all[0])
	for _, one := range sent {
		a.notify(t, one.space, one.message.Id, 500)
	}

	var listed []uuid.UUID
	spaces := map[uuid.UUID]int{}
	path := "/api/v1/notifications?limit=4"
	for pages := 0; ; pages++ {
		list := into[openapi.NotificationRefList](t, a.call(t, bob, http.MethodGet, path, nil), http.StatusOK)
		for _, item := range list.Items {
			listed = append(listed, item.MessageId)
			spaces[item.SpaceId]++
			if item.Kind != openapi.NotificationKindMention || item.CreatedAt.IsZero() {
				t.Errorf("notification %+v", item)
			}
		}
		if list.NextCursor == nil {
			if pages != 1 {
				t.Errorf("six notifications came in %d pages of four, want 2", pages+1)
			}
			break
		}
		path = "/api/v1/notifications?limit=4&cursor=" + *list.NextCursor
	}
	var want []uuid.UUID
	for _, one := range slices.Backward(sent) {
		want = append(want, one.message.Id)
	}
	if !slices.Equal(listed, want) {
		t.Errorf("listed %v, want the latest notification first: %v", listed, want)
	}
	if spaces[acme.Id] != 3 || spaces[globex.Id] != 3 {
		t.Errorf("notifications by space: %v", spaces)
	}

	for _, query := range []string{"?cursor=nonsense", "?limit=0", "?limit=101"} {
		if got := a.call(t, bob, http.MethodGet, "/api/v1/notifications"+query, nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s: status %d, body %q", query, got.status, got.body)
		}
	}
	// Nobody reads the list of somebody else, and a space one has left is not in it.
	a.hears(t, ada, nil)
	if got := a.call(t, eve, http.MethodDelete, memberPath(globex, inGlobex.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	if got := a.heardOf(t, bob); len(got) != 3 {
		t.Errorf("after bob was removed from globex he is told about %d messages, want the 3 of acme", len(got))
	}
}

func uuidOrder(left, right uuid.UUID) int {
	return bytes.Compare(left[:], right[:])
}

// The installed app counts on its icon the direct messages and mentions only: the list gives just these
// kinds when asked, across pages, and refuses a kind it does not know.
func TestNotificationsAreListedByKind(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.startWorker(t)
	general := a.mainChannel(t, ada, acme)
	a.leveled(t, bob, acme, general.Id, "all")

	plain := a.say(t, ada, acme, general.Id, "good morning")
	named := a.say(t, ada, acme, general.Id, "ping "+mention(bobMember.Id))
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{bobMember.Id}}), http.StatusCreated)
	whispered := a.say(t, ada, acme, direct.Id, "psst")
	a.told(t)
	a.hears(t, bob, map[uuid.UUID]openapi.NotificationKind{
		plain.Id: openapi.NotificationKindMessage, named.Id: openapi.NotificationKindMention, whispered.Id: openapi.NotificationKindDirect,
	})

	listed := func(query string) []uuid.UUID {
		t.Helper()
		var ids []uuid.UUID
		path := "/api/v1/notifications?limit=1&" + query
		for {
			list := into[openapi.NotificationRefList](t, a.call(t, bob, http.MethodGet, path, nil), http.StatusOK)
			for _, item := range list.Items {
				ids = append(ids, item.MessageId)
			}
			if list.NextCursor == nil {
				return ids
			}
			path = "/api/v1/notifications?limit=1&" + query + "&cursor=" + *list.NextCursor
		}
	}
	for query, want := range map[string][]uuid.UUID{
		"kind=direct&kind=mention": {whispered.Id, named.Id},
		"kind=message":             {plain.Id},
		"kind=thread":              nil,
		// The same kind twice is the kind once.
		"kind=mention&kind=mention":                         {named.Id},
		"kind=direct&kind=mention&kind=thread&kind=message": {whispered.Id, named.Id, plain.Id},
	} {
		// The list is in the order of the jobs, which ran for the messages in any order.
		got := listed(query)
		slices.SortFunc(got, uuidOrder)
		slices.SortFunc(want, uuidOrder)
		if !slices.Equal(got, want) {
			t.Errorf("%s: listed %v, want %v", query, got, want)
		}
	}
	for _, query := range []string{"?kind=everything", "?kind=direct&kind=mention&kind=thread&kind=message&kind=direct"} {
		got := a.call(t, bob, http.MethodGet, "/api/v1/notifications"+query, nil)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"kind: invalid"}) {
			t.Errorf("%s: status %d, body %q", query, got.status, got.body)
		}
	}
	// Somebody else's notifications are not in it, whatever the kind.
	if got := into[openapi.NotificationRefList](t, a.call(t, ada, http.MethodGet, "/api/v1/notifications?kind=direct&kind=mention", nil), http.StatusOK); len(got.Items) != 0 {
		t.Errorf("ada sees %d notifications of bob", len(got.Items))
	}
}

// What a notification shows is written for the one who was told: who wrote where, and the beginning of
// the text with names in place of ids.
func TestANotificationShowsWhoWroteWhereAndTheBeginningOfTheText(t *testing.T) {
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	a.startWorker(t)
	general := a.mainChannel(t, ada, acme)
	open := a.channel(t, ada, acme, "open", nil)
	secret := a.channel(t, ada, acme, "secret", object{"private": true})

	shown := func(who *person, message uuid.UUID) openapi.Notification {
		t.Helper()
		return into[openapi.Notification](t, a.call(t, who, http.MethodGet, notificationPath(acme, message), nil), http.StatusOK)
	}
	text := "hi " + mention(bobMember.Id) + ",\nsee " + channelRef(open.Id) + " and " + channelRef(secret.Id) +
		", ask " + mention(uuid.New()) + " or <@here> about **this**"
	named := a.say(t, ada, acme, general.Id, text)
	a.told(t)
	got := shown(bob, named.Id)
	if got.Title != "Ada in #"+general.Name+" (Acme)" {
		t.Errorf("title = %q", got.Title)
	}
	if got.Body != "hi @Bob, see #open and #…, ask @… or @here about **this**" {
		t.Errorf("body = %q", got.Body)
	}
	if got.Permalink != named.Permalink || got.Kind != openapi.NotificationKindMention || got.SpaceId != acme.Id ||
		got.ConversationId != general.Id || got.MessageId != named.Id || got.CreatedAt.IsZero() {
		t.Errorf("notification = %+v", got)
	}
	// Marking it as read sets the read state of the conversation up to the message. Ada has no picture yet.
	if got.Seq != named.Seq || got.ThreadRootId != nil || got.AvatarUrl != nil {
		t.Errorf("seq %d (want %d), thread %v, picture %v", got.Seq, named.Seq, got.ThreadRootId, got.AvatarUrl)
	}

	// A long text is cut, an action reads as a sentence, files stand in for a text there is not.
	long := a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" "+strings.Repeat("ä", 300))
	action := a.ran(t, ada, acme, general.Id, "/me waves at "+mention(bobMember.Id))
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{bobMember.Id}}), http.StatusCreated)
	file := a.upload(t, ada, acme, direct.Id, "notes.txt", []byte("for bob alone"))
	attached := a.sayWith(t, ada, acme, direct.Id, "", file.Id)
	root := a.say(t, bob, acme, general.Id, "a question")
	answer := a.reply(t, ada, acme, general.Id, root.Id, "an answer")
	a.told(t)
	if got := shown(bob, long.Id).Body; len([]rune(got)) != 200 || !strings.HasSuffix(got, "ää…") || !strings.HasPrefix(got, "@Bob ää") {
		t.Errorf("a long text is shown in %d characters: %q", len([]rune(got)), got)
	}
	if action.Message == nil {
		t.Fatal("/me sent no message")
	}
	if got := shown(bob, action.Message.Id).Body; got != "Ada waves at @Bob" {
		t.Errorf("an action is shown as %q", got)
	}
	if got := shown(bob, attached.Id); got.Body != "File: notes.txt" || got.Title != "Ada (Acme)" || got.Kind != openapi.NotificationKindDirect {
		t.Errorf("a message of a file alone, in a direct message: %+v", got)
	}
	if got := shown(bob, answer.Id); got.Title != "Ada in a thread in #"+general.Name+" (Acme)" || got.Body != "an answer" || got.Kind != openapi.NotificationKindThread {
		t.Errorf("an answer: %+v", got)
	}
	// For a reply, the read state of its thread applies, counted there.
	if got := shown(bob, answer.Id); got.Seq != answer.Seq || got.ThreadRootId == nil || *got.ThreadRootId != root.Id {
		t.Errorf("an answer has seq %d (want %d) in the thread %v (want %s)", got.Seq, answer.Seq, got.ThreadRootId, root.Id)
	}
	// The notification shows the picture of whoever wrote, as next to the message.
	into[openapi.Account](t, a.setPicture(t, ada, "/api/v1/account/avatar", pngOf(t, 64, 64)), http.StatusOK)
	pictured := a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" with a picture")
	a.told(t)
	if got := shown(bob, pictured.Id).AvatarUrl; got == nil || pictured.Author.AvatarUrl == nil || *got != *pictured.Author.AvatarUrl {
		t.Errorf("the picture of the notification is %v, next to the message %v", got, pictured.Author.AvatarUrl)
	}

	// The language is the one the account chose, otherwise the one of the browser.
	german := map[string]string{"Accept-Language": "de-DE,de;q=0.9"}
	if got := into[openapi.Notification](t, a.call(t, bob, http.MethodGet, notificationPath(acme, answer.Id), nil, german), http.StatusOK); got.Title != "Ada im Thread in #"+general.Name+" (Acme)" {
		t.Errorf("for a German browser the title is %q", got.Title)
	}
	account, _ := a.account(t, bob)
	if got := a.call(t, bob, http.MethodPatch, "/api/v1/account", object{"locale": "de"}, ifMatch(account.Etag)); got.status != http.StatusOK {
		t.Fatalf("locale: status %d, body %q", got.status, got.body)
	}
	if got := shown(bob, attached.Id).Body; got != "Datei: notes.txt" {
		t.Errorf("for a German account the files read %q", got)
	}

	// Only who was told about a message is shown its notification: cy reads the channel and was not named.
	if got := a.call(t, cy, http.MethodGet, notificationPath(acme, named.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the notification of somebody else: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodGet, notificationPath(acme, named.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the notification about one's own message: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, bob, http.MethodGet, notificationPath(acme, uuid.New()), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a message there is not: status %d, body %q", got.status, got.body)
	}
	// It goes with the message, and with the membership in the conversation.
	inOpen := a.say(t, ada, acme, open.Id, "nobody here yet")
	a.joinChannel(t, ada, acme, open.Id, cyMember.Id)
	called := a.say(t, ada, acme, open.Id, mention(cyMember.Id)+" welcome")
	a.told(t)
	_ = inOpen
	if got := shown(cy, called.Id).Body; got != "@Cy welcome" {
		t.Errorf("cy is shown %q", got)
	}
	if got := a.call(t, cy, http.MethodDelete, conversationMemberPath(acme, open.Id, cyMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, cy, http.MethodGet, notificationPath(acme, called.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("after leaving the channel: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, general.Id, named.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, bob, http.MethodGet, notificationPath(acme, named.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("after the message was deleted: status %d, body %q", got.status, got.body)
	}
}

// The browsers of who is told hear of it over their connection: an event that names the message and
// carries nothing of it.
func TestANotificationReachesTheBrowsersOfWhoIsTold(t *testing.T) {
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "member")
	a.startWorker(t)
	general := a.mainChannel(t, ada, acme)
	l := a.startRealtime(t)
	adaTab, bobTab, bobPhone, cyTab := l.open(t, ada), l.open(t, bob), l.open(t, bob), l.open(t, cy)

	named := a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" a word?")
	adaTab.hears(t, "message.created")
	cyTab.hears(t, "message.created")
	for _, own := range []*tab{bobTab, bobPhone} {
		got := own.hears(t, "message.created", "notification.created")[1]
		if got.SpaceID != acme.Id || got.ConversationID != general.Id || got.MessageID != named.Id || got.Message != nil {
			t.Errorf("bob heard %+v", got)
		}
	}
	a.told(t)
	l.quiet(t, adaTab, bobTab, bobPhone, cyTab)
}

// Web Push wakes the browsers of an account nobody is connected for; what the push is about, they ask.
func TestAPushWakesTheBrowsersOfWhoIsNotConnected(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.startWorker(t)
	general := a.mainChannel(t, ada, acme)
	subscribe := func(who *person, name string) openapi.PushSubscription {
		t.Helper()
		put := a.call(t, who, http.MethodPut, pushSubscriptionPath, object{"endpoint": a.pushes.endpoint(name)})
		return into[openapi.PushSubscription](t, put, http.StatusOK)
	}
	// woken waits until every push that was queued has gone out.
	woken := func() {
		t.Helper()
		a.told(t)
		eventually(t, "the pushes", func() bool {
			return a.count(t, "select count(*) from river.river_job where kind = 'push_wake' and state <> 'completed'") == 0
		})
	}
	ping := func() {
		t.Helper()
		a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" ping")
		woken()
	}

	// Without a browser that signed up there is nothing to wake.
	ping()
	if n := a.count(t, "select count(*) from river.river_job where kind = 'push_wake'"); n != 0 {
		t.Fatalf("%d pushes queued for an account without a browser", n)
	}

	subscribe(bob, "laptop")
	ping()
	if got := a.pushes.pushed("laptop"); got != 1 {
		t.Fatalf("the laptop was woken %d times, want 1", got)
	}
	// Somebody who is connected hears of it there: at a browser, or away from it.
	for _, status := range []openapi.PresenceStatus{openapi.Online, openapi.Away} {
		a.presence.set(bobMember.Id, status)
		ping()
		if got := a.pushes.pushed("laptop"); got != 1 {
			t.Errorf("while bob is %s the laptop was woken %d times, want still 1", status, got)
		}
	}
	a.presence.set(bobMember.Id, openapi.Offline)

	// Switched off for the account, nothing goes out; switched on again, it does.
	if got := a.channels(t, bob, object{"push": false}); got.Notifications.Push || !got.Notifications.Browser || !got.Notifications.Email {
		t.Fatalf("notifications = %+v", got.Notifications)
	}
	ping()
	if got := a.pushes.pushed("laptop"); got != 1 {
		t.Errorf("with push switched off the laptop was woken %d times, want still 1", got)
	}
	a.channels(t, bob, object{"push": true})
	ping()
	if got := a.pushes.pushed("laptop"); got != 2 {
		t.Errorf("with push switched on again the laptop was woken %d times, want 2", got)
	}

	// Whoever wrote is not woken, nor is anybody the message does not concern.
	subscribe(ada, "ada-laptop")
	a.say(t, ada, acme, general.Id, "nothing for anybody")
	woken()
	if a.pushes.pushed("ada-laptop") != 0 || a.pushes.pushed("laptop") != 2 {
		t.Errorf("a message that concerns nobody woke somebody: ada %d, bob %d", a.pushes.pushed("ada-laptop"), a.pushes.pushed("laptop"))
	}

	// An address the push service no longer knows is forgotten; the other browsers are still woken.
	phone := a.browser(t)
	a.signInWith(t, phone, authtest.Tokens("kc-bob", bob.email, "refresh-bob-phone"))
	bobPhone := &person{name: "bob", email: bob.email, client: phone, id: bob.id}
	subscribe(bobPhone, "phone")
	a.pushes.forget("laptop")
	ping()
	if a.pushes.pushed("phone") != 1 || a.pushes.pushed("laptop") != 2 {
		t.Errorf("phone woken %d times, laptop %d, want 1 and 2", a.pushes.pushed("phone"), a.pushes.pushed("laptop"))
	}
	if n := a.count(t, "select count(*) from push_subscriptions where account_id = $1", bob.id); n != 1 {
		t.Errorf("bob has %d browsers signed up, want the phone alone", n)
	}

	// Signing out ends the session and with it the address of its browser.
	if got := a.call(t, bobPhone, http.MethodDelete, "/api/v1/session", nil); got.status != http.StatusNoContent {
		t.Fatalf("sign out: status %d, body %q", got.status, got.body)
	}
	ping()
	if a.pushes.pushed("phone") != 1 {
		t.Errorf("after signing out the phone was woken %d times, want still 1", a.pushes.pushed("phone"))
	}
	if states := a.jobs(t, "push_wake"); slices.Contains(states, "retryable") || slices.Contains(states, "discarded") {
		t.Errorf("pushes ended as %v", states)
	}
}

// A browser signs up with the address its push service gave it; the server takes only addresses of push
// services it knows and keeps one per session.
func TestABrowserSignsUpForPushWithTheAddressOfItsPushService(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")

	configuration := into[openapi.PushConfiguration](t, a.call(t, ada, http.MethodGet, "/api/v1/push-configuration", nil), http.StatusOK)
	if configuration.ApplicationServerKey == nil || *configuration.ApplicationServerKey != a.pusher.ApplicationServerKey() || len(*configuration.ApplicationServerKey) != 87 {
		t.Errorf("configuration = %+v, want the public key of the server", configuration)
	}

	for _, endpoint := range []any{
		"", "nonsense", "http://fcm.googleapis.com/fcm/send/abc", "https://evil.example/abc", "https://169.254.169.254/latest",
		"https://localhost:5432/", a.origin + "/api/v1/account", "https://" + pushHost + ":5432/abc",
		strings.Replace(a.pushes.endpoint("abc"), "https://", "https://user@", 1),
		a.pushes.endpoint(strings.Repeat("a", 1000)), nil, 7,
	} {
		got := a.call(t, ada, http.MethodPut, pushSubscriptionPath, object{"endpoint": endpoint})
		if !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("endpoint %.40v: status %d, body %q", endpoint, got.status, got.body)
		}
	}
	if n := a.count(t, "select count(*) from push_subscriptions"); n != 0 {
		t.Fatalf("%d addresses stored of refused requests", n)
	}

	put := func(who *person, name string) openapi.PushSubscription {
		t.Helper()
		got := a.call(t, who, http.MethodPut, pushSubscriptionPath, object{"endpoint": a.pushes.endpoint(name)})
		return into[openapi.PushSubscription](t, got, http.StatusOK)
	}
	owner := func(name string) (account uuid.UUID) {
		t.Helper()
		if a.owner == nil {
			a.owner = a.database.Owner(t)
		}
		if err := a.owner.QueryRow(t.Context(), "select account_id from push_subscriptions where endpoint = $1", a.pushes.endpoint(name)).Scan(&account); err != nil {
			t.Fatalf("who holds %s: %v", name, err)
		}
		return account
	}
	first := put(ada, "one")
	if first.Endpoint != a.pushes.endpoint("one") || first.CreatedAt.IsZero() {
		t.Errorf("subscription = %+v", first)
	}
	// The same address again changes nothing; a new one takes its place.
	if again := put(ada, "one"); !again.CreatedAt.Equal(first.CreatedAt) {
		t.Errorf("the same address again is from %s, the first from %s", again.CreatedAt, first.CreatedAt)
	}
	put(ada, "two")
	if n := a.count(t, "select count(*) from push_subscriptions"); n != 1 || owner("two") != ada.id {
		t.Errorf("%d addresses for one session, want the new one alone", n)
	}
	// The address belongs to the browser: somebody else who signs in there takes it over.
	put(bob, "two")
	if n := a.count(t, "select count(*) from push_subscriptions"); n != 1 || owner("two") != bob.id {
		t.Errorf("after bob signed up with the address of ada's browser there are %d addresses", n)
	}

	// Signing off is always fine, and only ever one's own browser.
	put(ada, "three")
	for range 2 {
		if got := a.call(t, ada, http.MethodDelete, pushSubscriptionPath, nil); got.status != http.StatusNoContent {
			t.Errorf("sign off: status %d, body %q", got.status, got.body)
		}
	}
	if n := a.count(t, "select count(*) from push_subscriptions"); n != 1 || owner("two") != bob.id {
		t.Errorf("after ada signed off there are %d addresses, want the one of bob", n)
	}

	// An account keeps the browsers that signed up last.
	for i := range 21 {
		browser := a.browser(t)
		a.signInWith(t, browser, authtest.Tokens("kc-ada", ada.email, "refresh-ada-"+string(rune('a'+i))))
		put(&person{name: "ada", email: ada.email, client: browser, id: ada.id}, "many-"+string(rune('a'+i)))
		// Addresses are told apart by when they came; the clock of the database moves on between them.
		a.sql(t, "update push_subscriptions set created_at = created_at - interval '1 minute' * $2 where endpoint = $1", a.pushes.endpoint("many-"+string(rune('a'+i))), 30-i)
	}
	if n := a.count(t, "select count(*) from push_subscriptions where account_id = $1", ada.id); n != 20 {
		t.Errorf("ada has %d browsers signed up, want 20", n)
	}
	if n := a.count(t, "select count(*) from push_subscriptions where endpoint = $1", a.pushes.endpoint("many-a")); n != 0 {
		t.Error("the browser that signed up first is still there")
	}
}

// digest runs the job that writes the e-mail about what a member has not read, the way worker does once
// its time has come.
func (a *app) digest(t *testing.T, space openapi.Space, member uuid.UUID) error {
	t.Helper()
	return a.digestThrough(t, a.outbox, space, member)
}

// digestThrough is digest with a mail server of the test's choosing.
func (a *app) digestThrough(t *testing.T, sender mail.Sender, space openapi.Space, member uuid.UUID) error {
	t.Helper()
	return a.digestAs(t, 1, sender, space, member)
}

// digestAs is digestThrough as the job with that id: two ids are two jobs of the member, the way two
// spans of time each have one.
func (a *app) digestAs(t *testing.T, job int64, sender mail.Sender, space openapi.Space, member uuid.UUID) error {
	t.Helper()
	return chat.NewDigestWorker(a.chat(t), a.presence, sender).Work(context.Background(), &river.Job[chat.DigestArgs]{
		JobRow: &rivertype.JobRow{ID: job}, Args: chat.DigestArgs{SpaceID: space.Id, MemberID: member},
	})
}

// notify runs the job that works out whom a message concerns, the way worker does, a page of pageSize
// members at a time. A test that calls it does not start worker: so it decides when the job runs.
func (a *app) notify(t *testing.T, space openapi.Space, message uuid.UUID, pageSize int32) {
	t.Helper()
	err := chat.NewNotifyWorker(a.chat(t), a.presence, true).WithPageSize(pageSize).Work(context.Background(),
		&river.Job[chat.NotifyArgs]{Args: chat.NotifyArgs{SpaceID: space.Id, MessageID: message}})
	if err != nil {
		t.Fatalf("notify: %v", err)
	}
}

// chat returns the service the way worker builds it.
func (a *app) chat(t *testing.T) *chat.Service {
	t.Helper()
	jobs, err := worker.NewInserter(a.database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	return chat.NewService(tenant.New(a.database.Pool, nil), jobs, a.public, a.store)
}

// earlyIn waits until the span of time the job client counts in has at least room left. Jobs that are
// unique per span are the same job only within one: a test that counts them must not straddle its end.
func earlyIn(span, room time.Duration) {
	for {
		now := time.Now()
		left := now.Truncate(span).Add(span).Sub(now)
		if left >= room {
			return
		}
		time.Sleep(left)
	}
}

// age makes the notifications of a space older than they are.
func (a *app) age(t *testing.T, space openapi.Space, by string) {
	t.Helper()
	a.sql(t, "update notifications set created_at = created_at - $2::interval where space_id = $1", space.Id, by)
}

// What stays unread for 15 minutes while its reader is away from the application is said by e-mail: one
// for the space, which counts and does not quote.
func TestWhatStaysUnreadIsSaidByEmail(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.startWorker(t)
	general := a.mainChannel(t, ada, acme)
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{bobMember.Id}}), http.StatusCreated)
	root := a.say(t, bob, acme, general.Id, "a question")

	earlyIn(chat.DigestDelay, 10*time.Second)
	a.say(t, ada, acme, direct.Id, "psst, a secret")
	a.say(t, ada, acme, direct.Id, "another secret")
	a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" confidential")
	a.reply(t, ada, acme, general.Id, root.Id, "an answer nobody else reads")
	a.told(t)

	// One job stands for all four, to run once the first is 15 minutes old.
	if states := a.jobs(t, "notification_digest"); !slices.Equal(states, []string{"scheduled"}) {
		t.Fatalf("jobs for the e-mail: %v, want one that waits", states)
	}
	// The server plans by the clock of its process, not by that of the database: The test compares with the
	// same one, as the clock in the container may be a second or two off.
	now := time.Now()
	if n := a.count(t, "select count(*) from river.river_job where kind = 'notification_digest' and scheduled_at between $1 and $2",
		now.Add(14*time.Minute), now.Add(15*time.Minute)); n != 1 {
		t.Error("the e-mail is not due 15 minutes after the first message")
	}
	// Before its time the job waits, without counting as failed.
	var snooze *rivertype.JobSnoozeError
	if err := a.digest(t, acme, bobMember.Id); !errors.As(err, &snooze) || snooze.Duration <= 14*time.Minute || snooze.Duration > 15*time.Minute {
		t.Fatalf("before its time the job returned %v, want it to wait for most of 15 minutes", err)
	}
	if got := a.outbox.To(bob.email); len(got) != 0 {
		t.Fatalf("%d e-mails before anything was unread for 15 minutes", len(got))
	}

	a.age(t, acme, "16 minutes")
	if err := a.digest(t, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	message := a.mails(t, bob.email, 1)[0]
	if message.Subject != "Unread in the space “Acme”" {
		t.Errorf("subject = %q", message.Subject)
	}
	for _, part := range []string{"– Ada: 2 messages\n", "– #" + general.Name + ": 1 mention\n", "– #" + general.Name + ": 1 reply in a thread\n", "To the space:\n" + a.origin + "/s/acme\n"} {
		if !strings.Contains(message.Body, part) {
			t.Errorf("the e-mail lacks %q:\n%s", part, message.Body)
		}
	}
	// Nothing that was written leaves the application by e-mail.
	for _, part := range []string{"secret", "confidential", "answer nobody"} {
		if strings.Contains(message.Body, part) || strings.Contains(message.HTML, part) {
			t.Errorf("the e-mail quotes %q:\n%s", part, message.Body)
		}
	}
	if !strings.Contains(message.HTML, "Ada: 2 messages") || !strings.Contains(message.HTML, `href="`+a.origin+`/s/acme"`) {
		t.Errorf("the HTML of the e-mail lacks the list or the link:\n%s", message.HTML)
	}
	// Said once is said: neither a second run nor a retry writes again.
	if err := a.digest(t, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	if got := a.outbox.To(bob.email); len(got) != 1 {
		t.Fatalf("%d e-mails about the same messages, want 1", len(got))
	}
	// Ada wrote all of it and is told nothing.
	if got := a.outbox.To(ada.email); len(got) != 0 {
		t.Errorf("%d e-mails to who wrote", len(got))
	}

	// What was read in time is not written about.
	read := a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" read me")
	a.told(t)
	a.age(t, acme, "16 minutes")
	if got := a.readState(t, bob, acme, general.Id, read.Seq); got.status != http.StatusOK {
		t.Fatalf("read: status %d, body %q", got.status, got.body)
	}
	if err := a.digest(t, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	if got := a.outbox.To(bob.email); len(got) != 1 {
		t.Fatalf("%d e-mails although the message was read", len(got))
	}

	// Somebody who is at a browser when the e-mail is due sees there what is unread; it is not sent later.
	a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" still there?")
	a.told(t)
	a.age(t, acme, "16 minutes")
	a.presence.set(bobMember.Id, openapi.Online)
	if err := a.digest(t, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	a.presence.set(bobMember.Id, openapi.Offline)
	if err := a.digest(t, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	if got := a.outbox.To(bob.email); len(got) != 1 {
		t.Fatalf("%d e-mails although bob was at a browser", len(got))
	}

	// Nor is anything noted for an e-mail while somebody is at a browser when the message comes. Away
	// from it, or with the store down, it is.
	pending := func() int {
		return a.count(t, "select count(*) from notifications where member_id = $1 and mail_pending", bobMember.Id)
	}
	a.presence.set(bobMember.Id, openapi.Online)
	a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" you are here")
	a.told(t)
	if n := pending(); n != 0 {
		t.Errorf("%d notifications wait for an e-mail although bob was at a browser", n)
	}
	a.presence.set(bobMember.Id, openapi.Away)
	a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" you are away")
	a.presence.fail(true)
	a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" who knows where you are")
	a.told(t)
	if n := pending(); n != 2 {
		t.Errorf("%d notifications wait for an e-mail, want the two from while bob was away or unknown", n)
	}
	// With the store down the e-mail goes out: it is the channel that must not get lost.
	a.age(t, acme, "16 minutes")
	if err := a.digest(t, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	second := a.mails(t, bob.email, 2)[1]
	if !strings.Contains(second.Body, "– #"+general.Name+": 2 mentions\n") {
		t.Errorf("the second e-mail:\n%s", second.Body)
	}
	a.presence.fail(false)
	a.presence.set(bobMember.Id, openapi.Offline)

	// Switched off for the account, nothing is noted, and what waited is settled without an e-mail.
	a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" before switching off")
	a.told(t)
	a.channels(t, bob, object{"email": false})
	a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" after switching off")
	a.told(t)
	if n := pending(); n != 1 {
		t.Errorf("%d notifications wait for an e-mail, want the one from before bob switched e-mails off", n)
	}
	a.age(t, acme, "16 minutes")
	if err := a.digest(t, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	if got := a.outbox.To(bob.email); len(got) != 2 || pending() != 0 {
		t.Fatalf("%d e-mails and %d notifications waiting after bob switched e-mails off", len(got), pending())
	}

	// The e-mail is written in the language of the account, and to nobody who has left the space.
	a.channels(t, bob, object{"email": true})
	account, _ := a.account(t, bob)
	if got := a.call(t, bob, http.MethodPatch, "/api/v1/account", object{"locale": "de"}, ifMatch(account.Etag)); got.status != http.StatusOK {
		t.Fatalf("locale: status %d, body %q", got.status, got.body)
	}
	a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" auf Deutsch")
	a.told(t)
	a.age(t, acme, "16 minutes")
	if err := a.digest(t, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	german := a.mails(t, bob.email, 3)[2]
	if german.Subject != "Ungelesenes im Space „Acme“" || !strings.Contains(german.Body, "– #"+general.Name+": 1 Erwähnung\n") || !strings.Contains(german.HTML, `lang="de"`) {
		t.Errorf("the German e-mail: %q\n%s", german.Subject, german.Body)
	}
	a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" goodbye")
	a.told(t)
	a.age(t, acme, "16 minutes")
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	if err := a.digest(t, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	if got := a.outbox.To(bob.email); len(got) != 3 {
		t.Errorf("%d e-mails, the last to somebody who was removed from the space", len(got))
	}
}

// A job that is repeated, because its pod died or the database hung, tells nobody twice: no second
// notification, no second push, no second job for the e-mail.
func TestAJobThatRunsTwiceTellsOnce(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	put := a.call(t, bob, http.MethodPut, pushSubscriptionPath, object{"endpoint": a.pushes.endpoint("laptop")})
	into[openapi.PushSubscription](t, put, http.StatusOK)

	named := a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" once")
	// Both pushes below fall into one span of time: only then is the second one a job that exists already.
	earlyIn(5*time.Second, 2*time.Second)
	for range 2 {
		a.notify(t, acme, named.Id, 500)
		a.hears(t, bob, map[uuid.UUID]openapi.NotificationKind{named.Id: openapi.NotificationKindMention})
		if n := a.count(t, "select count(*) from notifications where message_id = $1", named.Id); n != 1 {
			t.Fatalf("%d notifications of one message for one member", n)
		}
		if states := a.jobs(t, "push_wake"); len(states) != 1 {
			t.Fatalf("pushes queued: %v, want one", states)
		}
		if states := a.jobs(t, "notification_digest"); !slices.Equal(states, []string{"scheduled"}) {
			t.Fatalf("jobs for the e-mail: %v, want one that waits", states)
		}
	}

	// A job that runs may have woken the browsers before they could read what is new now. What comes then
	// gets a job of its own behind it, and a job that never finishes does not keep the account quiet.
	a.sql(t, "update river.river_job set state = 'running' where kind = 'push_wake'")
	again := a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" twice")
	a.notify(t, acme, again.Id, 500)
	if states := a.jobs(t, "push_wake"); !slices.Equal(states, []string{"running", "scheduled"}) {
		t.Fatalf("pushes while one runs: %v, want a second one that waits behind it", states)
	}
	now := time.Now()
	if n := a.count(t, "select count(*) from river.river_job where kind = 'push_wake' and state = 'scheduled' and scheduled_at between $1 and $2",
		now.Add(2*time.Second), now.Add(8*time.Second)); n != 1 {
		t.Error("the push behind the running one is not due a span of time later")
	}
}

// The job tells a page of members at a time. Whoever the message names comes first: the limit of what one
// job tells must not leave out somebody it addresses.
func TestAMessageForManyIsToldInPages(t *testing.T) {
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	// More readers than the job tells with a page of one: 20 pages.
	const readers = 22
	people := map[uuid.UUID]*person{}
	var members []uuid.UUID
	for i := range readers {
		who := a.person(t, fmt.Sprintf("reader%02d", i))
		member := a.join(t, ada, acme, who, "member").Id
		people[member] = who
		members = append(members, member)
	}
	a.sql(t, "update conversation_members set notification_level = 'all' where conversation_id = $1", general.Id)
	// The job goes through the members by ID. The one named is the last of them, behind the limit.
	slices.SortFunc(members, func(x, y uuid.UUID) int { return bytes.Compare(x[:], y[:]) })
	last := members[readers-1]

	plain := a.say(t, ada, acme, general.Id, "for everybody who listens")
	a.notify(t, acme, plain.Id, 5)
	for _, member := range members {
		a.hears(t, people[member], map[uuid.UUID]openapi.NotificationKind{plain.Id: openapi.NotificationKindMessage})
	}
	if n := a.count(t, "select count(*) from notifications where message_id = $1", plain.Id); n != readers {
		t.Fatalf("%d notifications over pages of 5, want %d", n, readers)
	}

	named := a.say(t, ada, acme, general.Id, "above all for "+mention(last))
	a.notify(t, acme, named.Id, 1)
	a.hears(t, people[last], map[uuid.UUID]openapi.NotificationKind{
		plain.Id: openapi.NotificationKindMessage, named.Id: openapi.NotificationKindMention,
	})
	// Of the others the first 20 are told, as one message among many.
	for i, member := range members[:readers-1] {
		want := map[uuid.UUID]openapi.NotificationKind{plain.Id: openapi.NotificationKindMessage}
		if i < 20 {
			want[named.Id] = openapi.NotificationKindMessage
		}
		a.hears(t, people[member], want)
	}
}

// What is gone by the time the job runs concerns nobody: a deleted message, a member who left the
// conversation or muted it.
func TestWhatIsGoneWhenTheJobRunsConcernsNobody(t *testing.T) {
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	general := a.mainChannel(t, ada, acme)

	deleted := a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" forget it")
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, general.Id, deleted.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	a.notify(t, acme, deleted.Id, 500)
	if n := a.count(t, "select count(*) from notifications where message_id = $1", deleted.Id); n != 0 {
		t.Errorf("%d notifications of a message that was deleted before the job ran", n)
	}

	// Muting takes away what was told before, too: in the list of a browser that is woken and in the e-mail.
	kept := a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" and "+mention(cyMember.Id)+" listen")
	a.notify(t, acme, kept.Id, 500)
	a.hears(t, bob, map[uuid.UUID]openapi.NotificationKind{kept.Id: openapi.NotificationKindMention})
	a.hears(t, cy, map[uuid.UUID]openapi.NotificationKind{kept.Id: openapi.NotificationKindMention})
	a.leveled(t, bob, acme, general.Id, "muted")
	a.hears(t, bob, nil)
	a.age(t, acme, "16 minutes")
	if err := a.digest(t, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	if got := a.outbox.To(bob.email); len(got) != 0 {
		t.Errorf("%d e-mails about a conversation bob muted", len(got))
	}
	muted := a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" hello?")
	a.notify(t, acme, muted.Id, 500)
	if n := a.count(t, "select count(*) from notifications where message_id = $1", muted.Id); n != 0 {
		t.Errorf("%d notifications of a message in a conversation its reader muted", n)
	}
}

// Somebody who is deactivated, and everybody once a space is deleted, is told nothing of it any more:
// neither by a browser that is woken nor by e-mail.
func TestNothingIsToldOfASpaceSomebodyIsNoLongerIn(t *testing.T) {
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	general := a.mainChannel(t, ada, acme)
	named := a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" and "+mention(cyMember.Id)+" a word")
	a.notify(t, acme, named.Id, 500)
	told := map[uuid.UUID]openapi.NotificationKind{named.Id: openapi.NotificationKindMention}
	a.hears(t, bob, told)
	a.hears(t, cy, told)
	a.age(t, acme, "16 minutes")

	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember.Id), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d, body %q", got.status, got.body)
	}
	a.hears(t, bob, nil)
	if got := a.call(t, bob, http.MethodGet, notificationPath(acme, named.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a deactivated member reads a notification: status %d, body %q", got.status, got.body)
	}
	if err := a.digest(t, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	if got := a.outbox.To(bob.email); len(got) != 0 {
		t.Errorf("%d e-mails to somebody who is deactivated", len(got))
	}
	a.hears(t, cy, told)

	if got := a.call(t, ada, http.MethodPut, spacePath(acme, "/deletion"), object{"slug": acme.Slug}); got.status != http.StatusCreated {
		t.Fatalf("delete the space: status %d, body %q", got.status, got.body)
	}
	a.hears(t, cy, nil)
	if got := a.call(t, cy, http.MethodGet, notificationPath(acme, named.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a notification of a deleted space is read: status %d, body %q", got.status, got.body)
	}
	if err := a.digest(t, acme, cyMember.Id); err != nil {
		t.Fatal(err)
	}
	if got := a.outbox.To(cy.email); len(got) != 0 {
		t.Errorf("%d e-mails about a deleted space", len(got))
	}
	// Nor does a message that was sent before concern anybody once the job gets to it.
	a.notify(t, acme, named.Id, 500)
}

// Whoever is removed from a space stays in their direct conversations. A job that tells of a message in
// one of them while the removal is under way waits for it and then tells nobody who is gone; the removal
// does not leave a notification behind that came in after it cleared them.
func TestARemovalUnderWayKeepsTheJobFromTellingWhoIsGone(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{bobMember.Id}}), http.StatusCreated)
	said := a.say(t, ada, acme, direct.Id, "a last word")

	// The removal in the order the API makes it, not committed yet: lock the member, mark them removed,
	// clear their notifications (ForgetMember).
	remover := a.database.Owner(t)
	tx, err := remover.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	for _, statement := range []string{
		"select id from memberships where space_id = $1 and id = $2 for no key update",
		"update memberships set status = 'removed' where space_id = $1 and id = $2",
		"delete from notifications where space_id = $1 and member_id = $2",
	} {
		if _, err := tx.Exec(t.Context(), statement, acme.Id, bobMember.Id); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}

	done := make(chan error, 1)
	go func() {
		done <- chat.NewNotifyWorker(a.chat(t), a.presence, true).Work(context.Background(),
			&river.Job[chat.NotifyArgs]{Args: chat.NotifyArgs{SpaceID: acme.Id, MessageID: said.Id}})
	}()
	// The job read bob as a member before the removal. Either it waits for the removal now, or it is
	// through already and the count below tells.
	var pid int32
	if err := remover.QueryRow(t.Context(), "select pg_backend_pid()").Scan(&pid); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the job waiting for the removal or being done", func() bool {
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
		t.Errorf("%d notifications of somebody who was removed while the job ran", n)
	}
}

// meanwhile is a mail server during whose work something else happens.
type meanwhile struct {
	mail.Sender
	then func()
}

func (m meanwhile) Send(ctx context.Context, message mail.Message) error {
	m.then()
	return m.Sender.Send(ctx, message)
}

// Only what the e-mail counted is said by it. A notification that is stored while the e-mail goes out
// waits for the next one, however old its message is by then.
func TestTheEmailSettlesOnlyWhatItSaid(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	first := a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" first")
	a.notify(t, acme, first.Id, 500)
	a.age(t, acme, "16 minutes")

	var late openapi.Message
	sender := meanwhile{Sender: a.outbox, then: func() {
		late = a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" late")
		a.notify(t, acme, late.Id, 500)
		// Stored by a transaction that began before the e-mail was written and ended after.
		a.age(t, acme, "16 minutes")
	}}
	if err := a.digestThrough(t, sender, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	message := a.mails(t, bob.email, 1)[0]
	if !strings.Contains(message.Body, "– #"+general.Name+": 1 mention\n") {
		t.Fatalf("the e-mail:\n%s", message.Body)
	}
	if n := a.count(t, "select count(*) from notifications where message_id = $1 and mail_pending", late.Id); n != 1 {
		t.Fatal("what was stored while the e-mail went out counts as said by it")
	}
	if n := a.count(t, "select count(*) from notifications where message_id = $1 and (mail_pending or mail_claim is not null)", first.Id); n != 0 {
		t.Error("what the e-mail said still waits for one")
	}
	if err := a.digest(t, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	second := a.mails(t, bob.email, 2)[1]
	if !strings.Contains(second.Body, "– #"+general.Name+": 1 mention\n") {
		t.Errorf("the second e-mail:\n%s", second.Body)
	}
}

// refusing is a mail server that takes nothing right now.
type refusing struct{}

func (refusing) Send(context.Context, mail.Message) error {
	return errors.New("the mail server does not answer")
}

// Two jobs of a member never write about the same: the one of the next span of time that runs while the
// first sends its e-mail finds nothing of its own. What a job leaves behind for good, another takes over.
func TestTwoJobsOfAMemberSayEverythingOnce(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	first := a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" first")
	a.notify(t, acme, first.Id, 500)
	a.age(t, acme, "16 minutes")

	sender := meanwhile{Sender: a.outbox, then: func() {
		if err := a.digestAs(t, 2, a.outbox, acme, bobMember.Id); err != nil {
			t.Errorf("the job beside the one that sends: %v", err)
		}
		if got := a.outbox.To(bob.email); len(got) != 0 {
			t.Errorf("the job beside the one that sends wrote %d e-mails about the same", len(got))
		}
	}}
	if err := a.digestAs(t, 1, sender, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	a.mails(t, bob.email, 1)
	if n := a.count(t, "select count(*) from notifications where mail_pending or mail_claim is not null"); n != 0 {
		t.Errorf("%d notifications still wait for an e-mail", n)
	}

	// A job whose e-mail the mail server does not take keeps what it marked, for its next attempt.
	second := a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" second")
	a.notify(t, acme, second.Id, 500)
	a.age(t, acme, "16 minutes")
	if err := a.digestAs(t, 3, refusing{}, acme, bobMember.Id); err == nil {
		t.Fatal("a job whose e-mail was not taken ended well")
	}
	if err := a.digestAs(t, 4, a.outbox, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	a.mails(t, bob.email, 1)
	// It never comes back: after a while another job of the member takes over what it left.
	a.sql(t, "update notifications set mail_claimed_at = mail_claimed_at - interval '11 minutes' where space_id = $1", acme.Id)
	if err := a.digestAs(t, 4, a.outbox, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	if got := a.mails(t, bob.email, 2)[1]; !strings.Contains(got.Body, "– #"+general.Name+": 1 mention\n") {
		t.Errorf("the e-mail of the job that took over:\n%s", got.Body)
	}
	// And the first one, should it come back after all, has nothing left to say.
	if err := a.digestAs(t, 3, a.outbox, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	a.mails(t, bob.email, 2)
}

// Notifications nobody will read any more are removed after 30 days, in every space.
func TestOldNotificationsAreRemoved(t *testing.T) {
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	inAcme := a.join(t, ada, acme, bob, "member")
	inGlobex := a.join(t, eve, globex, bob, "member")
	a.startWorker(t)
	old := a.say(t, ada, acme, a.mainChannel(t, ada, acme).Id, mention(inAcme.Id)+" long ago")
	a.say(t, eve, globex, a.mainChannel(t, eve, globex).Id, mention(inGlobex.Id)+" long ago too")
	a.told(t)
	a.age(t, acme, "31 days")
	a.age(t, globex, "31 days")
	kept := a.say(t, ada, acme, a.mainChannel(t, ada, acme).Id, mention(inAcme.Id)+" just now")
	a.told(t)
	a.age(t, acme, "29 days")

	err := chat.NewNotificationCleanupWorker(a.chat(t)).Work(context.Background(), &river.Job[chat.NotificationCleanupArgs]{})
	if err != nil {
		t.Fatal(err)
	}
	a.hears(t, bob, map[uuid.UUID]openapi.NotificationKind{kept.Id: openapi.NotificationKindMention})
	if n := a.count(t, "select count(*) from notifications"); n != 1 {
		t.Errorf("%d notifications are left, want the one of 29 days", n)
	}
	_ = old
}

// worker reads who is at a browser from where the pods of realtime write it.
func TestWorkerReadsWhoIsAtABrowser(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	reader := realtime.NewPresenceReader(events.OpenPresenceStore(testenv.NATS(t)), prometheus.NewRegistry())
	status := func(member uuid.UUID) openapi.PresenceStatus {
		got, err := reader.Status(context.Background(), acme.Id, member)
		if err != nil {
			return "unknown"
		}
		return got
	}

	l := a.startRealtime(t)
	bobTab := l.open(t, bob)
	eventually(t, "bob to be connected", func() bool { return status(bobMember.Id) == openapi.Away })
	bobTab.says(t, object{"type": "activity"})
	eventually(t, "bob to be at his browser", func() bool { return status(bobMember.Id) == openapi.Online })
	if got := status(acme.Membership.MemberId); got != openapi.Offline {
		t.Errorf("ada, who is not connected, is %s", got)
	}
	if got := status(uuid.New()); got != openapi.Offline {
		t.Errorf("somebody who does not exist is %s", got)
	}
}
