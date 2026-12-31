//go:build integration

package api_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/realtime"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

// live is the role realtime next to the API, as production runs it (realtime.New): another process there, with a
// connection to NATS of its own.
type live struct {
	app     *app
	url     string
	markers int
}

func (a *app) startRealtime(t *testing.T) *live {
	t.Helper()
	role, err := realtime.New(realtime.Dependencies{
		Pool: a.database.Pool, Bus: testenv.NATS(t), PresenceReplicas: 1, Public: a.public, Metrics: prometheus.NewRegistry(),
	})
	if err != nil {
		t.Fatalf("put realtime together: %v", err)
	}
	t.Cleanup(role.Close)
	// The tests wait for single events.
	role.Connections.SetSpread(0, 0)
	role.Connections.SetPresenceTiming(50*time.Millisecond, 200*time.Millisecond, 20*time.Millisecond)
	if err := role.Start(); err != nil {
		t.Fatalf("start realtime: %v", err)
	}
	listener := httptest.NewServer(role.Handler)
	t.Cleanup(listener.Close)
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		role.Shutdown(ctx)
	})
	return &live{app: a, url: "ws" + strings.TrimPrefix(listener.URL, "http") + realtime.Path}
}

// event is what a browser reads from the connection: the fields of all event schemas at once.
type event struct {
	Type           string           `json:"type"`
	SpaceID        uuid.UUID        `json:"spaceId"`
	ConversationID uuid.UUID        `json:"conversationId"`
	Message        *openapi.Message `json:"message"`
	LastReadSeq    *int64           `json:"lastReadSeq"`
	MentionCount   *int64           `json:"mentionCount"`
	// MessageID names the root of a thread in threads.changed.
	MessageID uuid.UUID               `json:"messageId"`
	Reaction  *openapi.ReactionChange `json:"reaction"`
	// Acknowledgement belongs to message.updated like the reaction before it.
	Acknowledgement *openapi.AcknowledgementChange `json:"acknowledgement"`
	Pin             *openapi.PinChange             `json:"pin"`
	Marker          int                            `json:"marker"`
	// Member, ThreadRootID and Stopped belong to typing, Members to presence.
	Member       *openapi.TypingMember    `json:"member"`
	ThreadRootID *uuid.UUID               `json:"threadRootId"`
	Stopped      bool                     `json:"stopped"`
	Members      []openapi.MemberPresence `json:"members"`
	// MemberID belongs to member.updated and seen.updated, LastSeenSeq to the latter.
	MemberID    uuid.UUID `json:"memberId"`
	LastSeenSeq *int64    `json:"lastSeenSeq"`
	// FileID belongs to file.blocked. Name catches a name it must not carry: an event says what to load,
	// the name comes with the file.
	FileID uuid.UUID `json:"fileId"`
	Name   string    `json:"name"`
	// CallID belongs to call.changed.
	CallID uuid.UUID `json:"callId"`
	// Version belongs to drafts.changed; Text catches a text it must not carry.
	Version *uuid.UUID `json:"version"`
	Text    *string    `json:"text"`
	// Opened and Readers belong to message.opened, which its author alone hears; MessageID names the message.
	Opened  *int `json:"opened"`
	Readers *int `json:"readers"`
}

// tab is one browser tab of a person with its connection.
type tab struct {
	who  *person
	conn *websocket.Conn
}

// open connects a tab with the session of the person, the way the page of the application does, and
// reads the greeting. From then on the tab hears what is meant for the account.
func (l *live) open(t *testing.T, who *person) *tab {
	t.Helper()
	origin, err := url.Parse(l.app.origin)
	if err != nil {
		t.Fatal(err)
	}
	var cookies []string
	for _, cookie := range who.client.Jar.Cookies(origin) {
		cookies = append(cookies, cookie.Name+"="+cookie.Value)
	}
	ctx, cancel := context.WithTimeout(context.Background(), receiveWait)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, l.url, &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": {l.app.origin}, "Cookie": {strings.Join(cookies, "; ")}},
	})
	if err != nil {
		t.Fatalf("%s connects: %v", who.name, err)
	}
	t.Cleanup(func() { _ = conn.CloseNow() })
	// A browser takes messages of any size; the longest message is longer than what this client takes
	// unless told.
	conn.SetReadLimit(1 << 20)
	opened := &tab{who: who, conn: conn}
	if got := opened.next(t); got.Type != "hello" {
		t.Fatalf("%s is greeted with %q", who.name, got.Type)
	}
	return opened
}

func (b *tab) next(t *testing.T) event {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), receiveWait)
	defer cancel()
	_, payload, err := b.conn.Read(ctx)
	if err != nil {
		t.Fatalf("%s waits for an event: %v", b.who.name, err)
	}
	var got event
	if err := json.Unmarshal(payload, &got); err != nil {
		t.Fatalf("%s received %q, which is no event: %v", b.who.name, payload, err)
	}
	return got
}

// hears reads as many events as it is given types and checks that it is these, in this order.
func (b *tab) hears(t *testing.T, types ...string) []event {
	t.Helper()
	var got []event
	var names []string
	for range types {
		heard := b.next(t)
		got = append(got, heard)
		names = append(names, heard.Type)
	}
	if !slices.Equal(names, types) {
		t.Fatalf("%s heard %v, want %v", b.who.name, names, types)
	}
	return got
}

// quiet checks that the tabs have heard nothing they were not asked about: the next thing each reads is
// a marker sent now, one per person for all their tabs. It goes out on the connection the events of the
// API go out on, so it cannot overtake any of them.
func (l *live) quiet(t *testing.T, tabs ...*tab) {
	t.Helper()
	sent := map[uuid.UUID]int{}
	for _, b := range tabs {
		marker, ok := sent[b.who.id]
		if !ok {
			l.markers++
			marker = l.markers
			sent[b.who.id] = marker
			payload := fmt.Sprintf(`{"type":"marker","marker":%d}`, marker)
			if err := l.app.bus.Publish(events.ToAccount(b.who.id), []byte(payload)); err != nil {
				t.Fatal(err)
			}
		}
		if got := b.next(t); got.Type != "marker" || got.Marker != marker {
			t.Fatalf("%s heard %s (conversation %s), which was not meant for them", b.who.name, got.Type, got.ConversationID)
		}
	}
}

func TestWhatIsSaidReachesTheMembersOfTheConversationAndNobodyElse(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "member")
	a.space(t, eve, "globex")
	general := a.mainChannel(t, ada, acme)
	l := a.startRealtime(t)
	adaTab, bobTab, bobPhone, cyTab, eveTab := l.open(t, ada), l.open(t, bob), l.open(t, bob), l.open(t, cy), l.open(t, eve)
	all := []*tab{adaTab, bobTab, bobPhone, cyTab, eveTab}

	// Everybody in the conversation gets the message as the API answered it, on every device, the sender
	// too: a tab learns of what another tab of the same person sent.
	said := a.say(t, ada, acme, general.Id, "hello *everybody*")
	for _, b := range []*tab{adaTab, bobTab, bobPhone, cyTab} {
		got := b.hears(t, "message.created")[0]
		if got.SpaceID != acme.Id || got.ConversationID != general.Id || got.Message == nil || !reflect.DeepEqual(*got.Message, said) {
			t.Errorf("%s received %+v with message %+v, want %+v", b.who.name, got, got.Message, said)
		}
	}
	l.quiet(t, all...)

	// A private channel: the one who creates it hears that they belong to it, the others nothing at all.
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	adaTab.hears(t, "conversations.changed")
	l.quiet(t, all...)
	// Whoever is added hears it on every device and listens from then on; the members hear that the
	// channel has changed.
	if got := a.call(t, ada, http.MethodPut, conversationMemberPath(acme, secret.Id, bobMember.Id), nil); got.status != http.StatusCreated {
		t.Fatalf("add: status %d, body %q", got.status, got.body)
	}
	if got := adaTab.hears(t, "conversation.changed")[0]; got.ConversationID != secret.Id || got.SpaceID != acme.Id {
		t.Errorf("ada heard of a change to %s in %s", got.ConversationID, got.SpaceID)
	}
	for _, b := range []*tab{bobTab, bobPhone} {
		if got := b.hears(t, "conversations.changed")[0]; got.SpaceID != acme.Id {
			t.Errorf("%s heard of new conversations in %s", b.who.name, got.SpaceID)
		}
	}
	whispered := a.say(t, bob, acme, secret.Id, "between us")
	for _, b := range []*tab{adaTab, bobTab, bobPhone} {
		if got := b.hears(t, "message.created")[0]; got.Message == nil || got.Message.Body != "between us" || got.ConversationID != secret.Id {
			t.Errorf("%s received %+v", b.who.name, got.Message)
		}
	}
	l.quiet(t, all...)

	// An edit and a deletion are the message again, as it is now.
	edited := into[openapi.Message](t, a.call(t, bob, http.MethodPatch, messagePath(acme, secret.Id, whispered.Id), object{"body": "between the two of us"}), http.StatusOK)
	for _, b := range []*tab{adaTab, bobTab, bobPhone} {
		if got := b.hears(t, "message.updated")[0]; got.Message == nil || !reflect.DeepEqual(*got.Message, edited) || got.Message.EditedAt == nil {
			t.Errorf("%s received the edit as %+v, want %+v", b.who.name, got.Message, edited)
		}
	}
	if got := a.call(t, bob, http.MethodDelete, messagePath(acme, secret.Id, whispered.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d", got.status)
	}
	for _, b := range []*tab{adaTab, bobTab, bobPhone} {
		got := b.hears(t, "message.updated")[0]
		if got.Message == nil || got.Message.Id != whispered.Id || got.Message.Body != "" || got.Message.DeletedAt == nil || got.Message.Seq != whispered.Seq {
			t.Errorf("%s received the deletion as %+v", b.who.name, got.Message)
		}
	}
	l.quiet(t, all...)

	// What changes nothing makes no noise: the same message sent again, an edit that leaves the text, a
	// deletion of what is deleted, and everything that is refused.
	for name, got := range map[string]answer{
		"sent again":       a.post(t, ada, acme, general.Id, said.ClientId, "hello *everybody*"),
		"saved unchanged":  a.call(t, ada, http.MethodPatch, messagePath(acme, general.Id, said.Id), object{"body": "hello *everybody*"}),
		"deleted twice":    a.call(t, bob, http.MethodDelete, messagePath(acme, secret.Id, whispered.Id), nil),
		"refused as empty": a.post(t, ada, acme, general.Id, uuid.New(), "  "),
		"refused to cy":    a.post(t, cy, acme, secret.Id, uuid.New(), "let me in"),
		"refused to eve":   a.post(t, eve, acme, general.Id, uuid.New(), "hello from outside"),
	} {
		if got.status >= http.StatusInternalServerError {
			t.Fatalf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	l.quiet(t, all...)
}

func TestTheReadStateFollowsThePersonToTheirOtherDevices(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	for i := 1; i <= 3; i++ {
		a.say(t, ada, acme, general.Id, fmt.Sprintf("m%d", i))
	}
	l := a.startRealtime(t)
	adaTab, bobTab, bobPhone := l.open(t, ada), l.open(t, bob), l.open(t, bob)

	if got := a.readState(t, bob, acme, general.Id, 2); got.status != http.StatusOK {
		t.Fatalf("read: status %d, body %q", got.status, got.body)
	}
	for _, b := range []*tab{bobTab, bobPhone} {
		got := b.hears(t, "read.updated")[0]
		if got.SpaceID != acme.Id || got.ConversationID != general.Id || got.LastReadSeq == nil || *got.LastReadSeq != 2 {
			t.Errorf("%s heard of the read state as %+v", b.who.name, got)
		}
	}
	// Nobody else learns what somebody has read, and reading up to where one is already is no news.
	if got := a.readState(t, bob, acme, general.Id, 2); got.status != http.StatusOK {
		t.Fatalf("read again: status %d", got.status)
	}
	if got := a.readState(t, bob, acme, general.Id, 4); got.status != http.StatusBadRequest {
		t.Fatalf("read beyond the end: status %d", got.status)
	}
	l.quiet(t, adaTab, bobTab, bobPhone)

	// Marking as unread travels the same way.
	if got := a.readState(t, bob, acme, general.Id, 0); got.status != http.StatusOK {
		t.Fatalf("mark unread: status %d", got.status)
	}
	for _, b := range []*tab{bobTab, bobPhone} {
		if got := b.hears(t, "read.updated")[0]; got.LastReadSeq == nil || *got.LastReadSeq != 0 {
			t.Errorf("%s heard of the read state as %+v", b.who.name, got)
		}
	}
	// Saying something moves one's own read state; the message itself tells the other devices.
	a.say(t, bob, acme, general.Id, "caught up")
	for _, b := range []*tab{adaTab, bobTab, bobPhone} {
		b.hears(t, "message.created")
	}
	l.quiet(t, adaTab, bobTab, bobPhone)
}

func TestAConnectionFollowsItsAccountIntoAndOutOfChannels(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	l := a.startRealtime(t)
	adaTab, bobTab, cyTab := l.open(t, ada), l.open(t, bob), l.open(t, cy)
	all := []*tab{adaTab, bobTab, cyTab}
	said := func(who *person, conversation uuid.UUID, text string, listeners ...*tab) {
		t.Helper()
		a.say(t, who, acme, conversation, text)
		for _, b := range listeners {
			if got := b.hears(t, "message.created")[0]; got.Message == nil || got.Message.Body != text {
				t.Fatalf("%s received %+v, want %q", b.who.name, got.Message, text)
			}
		}
		l.quiet(t, all...)
	}

	// A new public channel shows up for everybody in the space; what is said in it is for who joined.
	town := a.channel(t, ada, acme, "town", nil)
	adaTab.hears(t, "conversation.changed", "conversations.changed")
	bobTab.hears(t, "conversation.changed")
	cyTab.hears(t, "conversation.changed")
	said(ada, town.Id, "anybody here?", adaTab)

	if got := a.call(t, bob, http.MethodPut, conversationMemberPath(acme, town.Id, bobMember.Id), nil); got.status != http.StatusCreated {
		t.Fatalf("join: status %d", got.status)
	}
	// Who comes and goes is news for those who are in the channel, public or not: the rest of the space
	// is not asked to load a channel again each time somebody moves.
	adaTab.hears(t, "conversation.changed")
	bobTab.hears(t, "conversations.changed")
	// From the moment the browser hears that it belongs, it misses nothing.
	said(ada, town.Id, "welcome bob", adaTab, bobTab)

	if got := a.call(t, bob, http.MethodDelete, conversationMemberPath(acme, town.Id, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d", got.status)
	}
	// Whoever goes hears that, and nothing of what it caused in the channel.
	adaTab.hears(t, "conversation.changed")
	bobTab.hears(t, "conversations.changed")
	said(ada, town.Id, "bob has left", adaTab)

	// Made a default channel with everybody in it: the whole space hears it at once and listens.
	fresh := a.conversation(t, ada, acme, town.Id)
	if got := a.patchChannel(t, ada, acme, fresh, object{"default": true, "addExistingMembers": true}); got.status != http.StatusOK {
		t.Fatalf("make default: status %d, body %q", got.status, got.body)
	}
	for _, b := range all {
		b.hears(t, "conversation.changed", "conversations.changed")
	}
	said(cy, town.Id, "now we are all here", adaTab, bobTab, cyTab)
	// Changes to a channel are news for everybody who can see it; the answer is the same for all of them:
	// load it again.
	fresh = a.conversation(t, ada, acme, town.Id)
	if got := a.patchChannel(t, ada, acme, fresh, object{"topic": "Everything"}); got.status != http.StatusOK {
		t.Fatalf("set topic: status %d", got.status)
	}
	for _, b := range all {
		if got := b.hears(t, "conversation.changed")[0]; got.ConversationID != town.Id {
			t.Errorf("%s heard of a change to %s", b.who.name, got.ConversationID)
		}
	}
	// Saving what is there is no change.
	fresh = a.conversation(t, ada, acme, town.Id)
	if got := a.patchChannel(t, ada, acme, fresh, object{"topic": "Everything"}); got.status != http.StatusOK {
		t.Fatalf("set the same topic: status %d", got.status)
	}
	l.quiet(t, all...)

	// A channel that is closed off: those who are not in it hear one last time, so that they can drop it.
	club := a.channel(t, ada, acme, "club", nil)
	adaTab.hears(t, "conversation.changed", "conversations.changed")
	bobTab.hears(t, "conversation.changed")
	cyTab.hears(t, "conversation.changed")
	if got := a.patchChannel(t, ada, acme, club, object{"private": true}); got.status != http.StatusOK {
		t.Fatalf("close off: status %d", got.status)
	}
	for _, b := range all {
		if got := b.hears(t, "conversation.changed")[0]; got.ConversationID != club.Id {
			t.Errorf("%s heard of a change to %s", b.who.name, got.ConversationID)
		}
	}
	fresh = a.conversation(t, ada, acme, club.Id)
	if got := a.patchChannel(t, ada, acme, fresh, object{"topic": "Members only"}); got.status != http.StatusOK {
		t.Fatalf("set topic: status %d", got.status)
	}
	adaTab.hears(t, "conversation.changed")
	said(ada, club.Id, "just me", adaTab)
	// Whoever leaves a channel that is closed off hears that they left and nothing of what it caused there.
	if got := a.call(t, ada, http.MethodPut, conversationMemberPath(acme, club.Id, bobMember.Id), nil); got.status != http.StatusCreated {
		t.Fatalf("add to the club: status %d", got.status)
	}
	adaTab.hears(t, "conversation.changed")
	bobTab.hears(t, "conversations.changed")
	said(ada, club.Id, "the two of us", adaTab, bobTab)
	if got := a.call(t, bob, http.MethodDelete, conversationMemberPath(acme, club.Id, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave the club: status %d", got.status)
	}
	adaTab.hears(t, "conversation.changed")
	bobTab.hears(t, "conversations.changed")
	said(ada, club.Id, "just me again", adaTab)

	// A direct conversation appears for all its people, whoever opened it.
	direct := into[openapi.Conversation](t, a.call(t, bob, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{cyMember.Id}}), http.StatusCreated)
	bobTab.hears(t, "conversations.changed")
	cyTab.hears(t, "conversations.changed")
	said(cy, direct.Id, "psst", bobTab, cyTab)
	// Opening it again opens nothing.
	if got := a.call(t, cy, http.MethodPost, spacePath(acme, "/direct-conversations"), object{"memberIds": []uuid.UUID{bobMember.Id}}); got.status != http.StatusOK {
		t.Fatalf("open again: status %d", got.status)
	}
	l.quiet(t, all...)

	// A deleted channel is a change like any other: whoever loads it again finds it gone.
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, club.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d", got.status)
	}
	adaTab.hears(t, "conversation.changed")
	l.quiet(t, all...)
}

func TestAConnectionFollowsItsAccountIntoAndOutOfSpaces(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	cyMember := a.join(t, ada, acme, cy, "member")
	general := a.mainChannel(t, ada, acme)
	l := a.startRealtime(t)
	adaTab, bobTab, cyTab, eveTab := l.open(t, ada), l.open(t, bob), l.open(t, cy), l.open(t, eve)
	all := []*tab{adaTab, bobTab, cyTab, eveTab}
	said := func(text string, listeners ...*tab) {
		t.Helper()
		a.say(t, ada, acme, general.Id, text)
		for _, b := range listeners {
			if got := b.hears(t, "message.created")[0]; got.Message == nil || got.Message.Body != text {
				t.Fatalf("%s received %+v, want %q", b.who.name, got.Message, text)
			}
		}
		l.quiet(t, all...)
	}

	// Somebody joins: the space hears of a new member, once and not again for every default channel that
	// grew; the one who came hears that they belong somewhere new, on a connection that was open before,
	// and listens. The owner also hears of the link that was created and used for it.
	bobMember := a.join(t, ada, acme, bob, "member")
	adaTab.hears(t, "invitations.changed", "invitations.changed", "members.changed")
	cyTab.hears(t, "members.changed")
	bobTab.hears(t, "memberships.changed")
	said("welcome bob", adaTab, bobTab, cyTab)

	// A new role is news for the space and for the account it changes.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember.Id), object{"role": "admin"}); got.status != http.StatusOK {
		t.Fatalf("promote: status %d, body %q", got.status, got.body)
	}
	adaTab.hears(t, "members.changed")
	cyTab.hears(t, "members.changed")
	bobTab.hears(t, "members.changed", "memberships.changed")
	// The settings of the space reach everybody in it.
	fresh := into[openapi.Space](t, a.call(t, ada, http.MethodGet, spacePath(acme), nil), http.StatusOK)
	if got := a.call(t, ada, http.MethodPatch, spacePath(acme), object{"settings": object{"membersMayCreateChannels": false}}, ifMatch(fresh.Etag)); got.status != http.StatusOK {
		t.Fatalf("change settings: status %d, body %q", got.status, got.body)
	}
	for _, b := range []*tab{adaTab, bobTab, cyTab} {
		if got := b.hears(t, "space.changed")[0]; got.SpaceID != acme.Id {
			t.Errorf("%s heard of a change to space %s", b.who.name, got.SpaceID)
		}
	}
	l.quiet(t, all...)

	// Somebody is locked out: they hear that and nothing else, not even what it changed in the space,
	// until they are let in again.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, cyMember.Id), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d", got.status)
	}
	adaTab.hears(t, "members.changed")
	bobTab.hears(t, "members.changed")
	cyTab.hears(t, "memberships.changed")
	said("cy is locked out", adaTab, bobTab)
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, cyMember.Id), object{"status": "active"}); got.status != http.StatusOK {
		t.Fatalf("reactivate: status %d", got.status)
	}
	adaTab.hears(t, "members.changed")
	bobTab.hears(t, "members.changed")
	cyTab.hears(t, "memberships.changed")
	said("cy is back", adaTab, bobTab, cyTab)

	// Somebody is removed: the same.
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d", got.status)
	}
	adaTab.hears(t, "members.changed")
	cyTab.hears(t, "members.changed")
	bobTab.hears(t, "memberships.changed")
	said("bob is gone", adaTab, cyTab)

	// A space of one's own: the tab that was open before it existed hears what happens in it.
	globex := a.space(t, eve, "globex")
	eveTab.hears(t, "memberships.changed")
	a.say(t, eve, globex, a.mainChannel(t, eve, globex).Id, "first!")
	if got := eveTab.hears(t, "message.created")[0]; got.SpaceID != globex.Id {
		t.Errorf("eve heard a message of space %s", got.SpaceID)
	}
	l.quiet(t, all...)
}

// The connection carries the longest message there can be, in characters that take the most room.
func TestTheLongestMessageFitsThroughTheConnection(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	l := a.startRealtime(t)
	adaTab := l.open(t, ada)

	for name, text := range map[string]string{
		"emoji":                  strings.Repeat("🎉", 10000),
		"characters JSON spells": strings.Repeat(" ", 5000) + strings.Repeat("<", 4999) + "x",
	} {
		said := a.say(t, ada, acme, general.Id, text)
		if got := adaTab.hears(t, "message.created")[0]; got.Message == nil || got.Message.Body != said.Body || got.Message.Body != text {
			t.Errorf("%s: the message arrived changed, %d bytes instead of %d", name, len(got.Message.Body), len(text))
		}
	}
}
