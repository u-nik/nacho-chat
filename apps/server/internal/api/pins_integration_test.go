//go:build integration

package api_test

import (
	"net/http"
	"net/url"
	"slices"
	"sync"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
)

func pinPath(space openapi.Space, conversation, message uuid.UUID) string {
	return conversationPath(space, conversation, "/pins/", message.String())
}

// pins returns the pinned messages of a conversation as who sees them, newest pin first; query narrows
// them down.
func (a *app) pins(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, query string) openapi.PinList {
	t.Helper()
	return into[openapi.PinList](t, a.call(t, who, http.MethodGet, conversationPath(space, conversation, "/pins")+query, nil), http.StatusOK)
}

func pinCount(conversation openapi.Conversation) int {
	if conversation.Membership == nil || conversation.Membership.PinCount == nil {
		return -1
	}
	return *conversation.Membership.PinCount
}

func pinnedBy(message openapi.Message) string {
	if message.Pinned == nil {
		return ""
	}
	return message.Pinned.By.Name
}

func TestMembersPinMessagesForEverybodyInTheConversation(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "member")
	general := a.mainChannel(t, ada, acme)
	message := a.say(t, ada, acme, general.Id, "the plan")
	reply := a.reply(t, cy, acme, general.Id, message.Id, "the details")

	pin := func(who *person, target uuid.UUID) answer {
		return a.call(t, who, http.MethodPut, pinPath(acme, general.Id, target), nil)
	}
	// Whoever belongs to the conversation pins, also somebody else's message; the answer is the message with
	// who pinned it, one revision on.
	before := a.history(t, ada, acme, general.Id, "")[0]
	first := pin(bob, message.Id)
	pinned := into[openapi.Message](t, first, http.StatusOK)
	if pinnedBy(pinned) != "Bob" || pinned.Pinned.By.Id != bobMember.Id || pinned.Revision != before.Revision+1 {
		t.Fatalf("after pinning: pinned %+v, revision %d", pinned.Pinned, pinned.Revision)
	}
	// Pinning again changes nothing, not even who pinned it: the same answer.
	again := pin(bob, message.Id)
	if again.status != http.StatusOK || string(again.body) != string(first.body) {
		t.Errorf("pinning again: status %d, body %q, the first time %q", again.status, again.body, first.body)
	}
	if got := into[openapi.Message](t, pin(ada, message.Id), http.StatusOK); pinnedBy(got) != "Bob" || got.Revision != pinned.Revision {
		t.Errorf("pinned again by somebody else: pinned %+v, revision %d", got.Pinned, got.Revision)
	}
	// Everybody sees the mark in the history, and the count on the conversation.
	for _, who := range []*person{ada, bob, cy} {
		if got := a.history(t, who, acme, general.Id, ""); len(got) != 1 || pinnedBy(got[0]) != "Bob" {
			t.Errorf("%s sees the history %+v", who.name, got)
		}
		if got := pinCount(a.conversation(t, who, acme, general.Id)); got != 1 {
			t.Errorf("%s sees %d pins on the conversation, want 1", who.name, got)
		}
	}
	listed := false
	for _, conversation := range a.conversations(t, cy, acme) {
		if conversation.Id == general.Id {
			listed = pinCount(conversation) == 1
		}
	}
	if !listed {
		t.Error("the list of conversations does not count the pin")
	}

	// An answer is pinned like a message; the list goes by the newest pin first, page by page.
	if got := into[openapi.Message](t, pin(ada, reply.Id), http.StatusOK); pinnedBy(got) != "Ada" || got.ThreadRootId == nil {
		t.Errorf("pinned answer: %+v", got)
	}
	if got := a.replies(t, bob, acme, general.Id, message.Id, ""); len(got) != 1 || pinnedBy(got[0]) != "Ada" {
		t.Errorf("the thread shows %+v", got)
	}
	all := a.pins(t, cy, acme, general.Id, "")
	if got := bodies(all.Items); !slices.Equal(got, []string{"the details", "the plan"}) || all.NextCursor != nil {
		t.Errorf("pins %v, cursor %v", got, all.NextCursor)
	}
	if pinnedBy(all.Items[0]) != "Ada" || pinnedBy(all.Items[1]) != "Bob" || !all.Items[1].Pinned.At.Before(all.Items[0].Pinned.At) {
		t.Errorf("who pinned and when: %+v, %+v", all.Items[0].Pinned, all.Items[1].Pinned)
	}
	page := a.pins(t, cy, acme, general.Id, "?limit=1")
	if len(page.Items) != 1 || page.Items[0].Id != reply.Id || page.NextCursor == nil {
		t.Fatalf("first page of pins = %+v", page)
	}
	rest := a.pins(t, cy, acme, general.Id, "?limit=1&cursor="+url.QueryEscape(*page.NextCursor))
	if len(rest.Items) != 1 || rest.Items[0].Id != message.Id || rest.NextCursor != nil {
		t.Errorf("second page of pins = %+v", rest)
	}
	if got := a.call(t, cy, http.MethodGet, conversationPath(acme, general.Id, "/pins?cursor=nonsense"), nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("a cursor the server never handed out: status %d, body %q", got.status, got.body)
	}

	// Anybody there takes any pin off; taking off what is not pinned is no error.
	if got := a.call(t, cy, http.MethodDelete, pinPath(acme, general.Id, message.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("unpin: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, cy, http.MethodDelete, pinPath(acme, general.Id, message.Id), nil); got.status != http.StatusNoContent {
		t.Errorf("unpinning twice: status %d, body %q", got.status, got.body)
	}
	after := a.history(t, ada, acme, general.Id, "")[0]
	if after.Pinned != nil || after.Revision != pinned.Revision+1 {
		t.Errorf("after unpinning: pinned %+v, revision %d", after.Pinned, after.Revision)
	}
	if got := bodies(a.pins(t, ada, acme, general.Id, "").Items); !slices.Equal(got, []string{"the details"}) {
		t.Errorf("pins after unpinning %v", got)
	}

	// Deleting a pinned message takes the pin with it; a deleted message takes none.
	if got := a.call(t, cy, http.MethodDelete, messagePath(acme, general.Id, reply.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from pinned_messages where message_id = $1", reply.Id); n != 0 {
		t.Errorf("a deleted message keeps %d pins", n)
	}
	if got := a.pins(t, ada, acme, general.Id, ""); len(got.Items) != 0 || pinCount(a.conversation(t, ada, acme, general.Id)) != 0 {
		t.Errorf("pins after deleting the pinned answer: %+v", got.Items)
	}
	if got := pin(ada, reply.Id); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("pinning a deleted message: status %d, body %q", got.status, got.body)
	}
	if got := pin(ada, uuid.New()); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("pinning a message that does not exist: status %d, body %q", got.status, got.body)
	}

	// Pinning is no message: nothing is said in the conversation, and nobody is told.
	if got := a.history(t, bob, acme, general.Id, ""); len(got) != 1 {
		t.Errorf("pinning added to the history: %v", bodies(got))
	}
	if n := a.count(t, "select count(*) from river.river_job where kind = 'message_notify'"); n != 2 {
		t.Errorf("%d notification jobs, want the 2 of what was said", n)
	}
}

func TestOnlyMembersOfAConversationPinThere(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	side := a.channel(t, ada, acme, "side", nil)
	aside := a.say(t, ada, acme, side.Id, "psst")
	into[openapi.Message](t, a.call(t, ada, http.MethodPut, pinPath(acme, side.Id, aside.Id), nil), http.StatusOK)

	// A public channel shows itself, its messages and pins only to who has joined.
	for _, method := range []string{http.MethodPut, http.MethodDelete} {
		if got := a.call(t, bob, method, pinPath(acme, side.Id, aside.Id), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s of a pin in a channel one has not joined: status %d, body %q", method, got.status, got.body)
		}
	}
	if got := a.call(t, bob, http.MethodGet, conversationPath(acme, side.Id, "/pins"), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("listing pins in a channel one has not joined: status %d, body %q", got.status, got.body)
	}
	// Nor their number: it belongs to the membership, for the channel on its own and among all channels.
	if got := a.conversation(t, bob, acme, side.Id); got.Membership != nil {
		t.Errorf("a channel one has not joined shows the membership %+v", got.Membership)
	}
	browse := func(who *person) openapi.Conversation {
		t.Helper()
		browsed := into[openapi.ConversationList](t, a.call(t, who, http.MethodGet, spacePath(acme, "/channels"), nil), http.StatusOK)
		for _, channel := range browsed.Items {
			if channel.Id == side.Id {
				return channel
			}
		}
		t.Fatalf("%s does not find side among all channels", who.name)
		return openapi.Conversation{}
	}
	if got := pinCount(browse(ada)); got != 1 {
		t.Errorf("among all channels, its member sees %d pins in side, want 1", got)
	}
	if got := browse(bob); got.Membership != nil {
		t.Errorf("among all channels, who has not joined side sees the membership %+v", got.Membership)
	}
	// A message is found only under its own conversation.
	general := a.mainChannel(t, ada, acme)
	if got := a.call(t, bob, http.MethodPut, pinPath(acme, general.Id, aside.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("pinning a message under another conversation: status %d, body %q", got.status, got.body)
	}

	// A direct conversation is pinned in by its people.
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{bobMember.Id}}), http.StatusCreated)
	told := a.say(t, ada, acme, direct.Id, "just you")
	if got := into[openapi.Message](t, a.call(t, bob, http.MethodPut, pinPath(acme, direct.Id, told.Id), nil), http.StatusOK); pinnedBy(got) != "Bob" {
		t.Errorf("pinned in a direct conversation by %q", pinnedBy(got))
	}

	// In an archived channel everything stays as it is; its pins can still be read.
	a.joinChannel(t, bob, acme, side.Id, bobMember.Id)
	other := a.say(t, bob, acme, side.Id, "noted")
	current := a.conversation(t, ada, acme, side.Id)
	if got := a.call(t, ada, http.MethodPatch, conversationPath(acme, side.Id), object{"archived": true}, ifMatch(current.Etag)); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}
	for _, target := range []uuid.UUID{aside.Id, other.Id} {
		for _, method := range []string{http.MethodPut, http.MethodDelete} {
			if got := a.call(t, bob, method, pinPath(acme, side.Id, target), nil); !got.failed(t, http.StatusConflict, "conversation_archived") {
				t.Errorf("%s of a pin in an archived channel: status %d, body %q", method, got.status, got.body)
			}
		}
	}
	if got := a.pins(t, bob, acme, side.Id, ""); !slices.Equal(bodies(got.Items), []string{"psst"}) {
		t.Errorf("pins of an archived channel: %v", bodies(got.Items))
	}
}

// Every route of a Space is closed to outsiders (isolation_integration_test.go); here a member of another
// Space aims at the pins with what they know of their own and of the other one.
func TestAMemberOfAnotherSpaceReachesNoPin(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, eve := a.person(t, "ada"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	general := a.mainChannel(t, ada, acme)
	message := a.say(t, ada, acme, general.Id, "internal")
	into[openapi.Message](t, a.call(t, ada, http.MethodPut, pinPath(acme, general.Id, message.Id), nil), http.StatusOK)
	own := a.mainChannel(t, eve, globex)

	before := a.fingerprint(t)
	for name, path := range map[string]string{
		"the other space":                               pinPath(acme, general.Id, message.Id),
		"the own space with the other's ids":            pinPath(globex, general.Id, message.Id),
		"the own conversation with the other's message": pinPath(globex, own.Id, message.Id),
	} {
		for _, method := range []string{http.MethodPut, http.MethodDelete} {
			if got := a.call(t, eve, method, path, nil); !got.failed(t, http.StatusNotFound, "not_found") {
				t.Errorf("%s of a pin through %s: status %d, body %q", method, name, got.status, got.body)
			}
		}
	}
	for name, path := range map[string]string{
		"the other space":                    conversationPath(acme, general.Id, "/pins"),
		"the own space with the other's ids": conversationPath(globex, general.Id, "/pins"),
	} {
		if got := a.call(t, eve, http.MethodGet, path, nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("pins through %s: status %d, body %q", name, got.status, got.body)
		}
	}
	if got := a.pins(t, eve, globex, own.Id, ""); len(got.Items) != 0 {
		t.Errorf("the own conversation lists the other's pins: %+v", got.Items)
	}
	if after := a.fingerprint(t); after != before {
		t.Error("a member of another space changed something")
	}
}

func TestAConversationTakesAHundredPins(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	elsewhere := a.channel(t, ada, acme, "elsewhere", nil)
	var said []uuid.UUID
	for range chat.MaxPinsPerConversation + 3 {
		said = append(said, a.say(t, ada, acme, general.Id, "point").Id)
	}
	for _, id := range said[:chat.MaxPinsPerConversation-1] {
		if got := a.call(t, ada, http.MethodPut, pinPath(acme, general.Id, id), nil); got.status != http.StatusOK {
			t.Fatalf("pin: status %d, body %q", got.status, got.body)
		}
	}

	// Two pin the hundredth at once, each another message: one gets it, the other hears of the limit. The
	// limit is counted under the lock of the conversation, so neither counts before the other is through.
	for round := range 8 {
		contenders := []uuid.UUID{said[chat.MaxPinsPerConversation-1], said[chat.MaxPinsPerConversation]}
		answers := make([]answer, len(contenders))
		var wg sync.WaitGroup
		for i, who := range []*person{ada, bob} {
			wg.Add(1)
			go func() {
				defer wg.Done()
				answers[i] = a.call(t, who, http.MethodPut, pinPath(acme, general.Id, contenders[i]), nil)
			}()
		}
		wg.Wait()
		won := -1
		for i, got := range answers {
			switch {
			case got.status == http.StatusOK && won == -1:
				won = i
			case got.failed(t, http.StatusTooManyRequests, "limit_reached"):
			default:
				t.Fatalf("round %d: status %d, body %q", round, got.status, got.body)
			}
		}
		if won == -1 {
			t.Fatalf("round %d: nobody got the hundredth pin", round)
		}
		if n := a.count(t, "select count(*) from pinned_messages where conversation_id = $1", general.Id); n != chat.MaxPinsPerConversation {
			t.Fatalf("round %d: %d pins, want %d", round, n, chat.MaxPinsPerConversation)
		}
		if got := a.call(t, ada, http.MethodDelete, pinPath(acme, general.Id, contenders[won]), nil); got.status != http.StatusNoContent {
			t.Fatalf("round %d: unpin: status %d, body %q", round, got.status, got.body)
		}
	}

	into[openapi.Message](t, a.call(t, ada, http.MethodPut, pinPath(acme, general.Id, said[chat.MaxPinsPerConversation-1]), nil), http.StatusOK)
	if got := a.call(t, bob, http.MethodPut, pinPath(acme, general.Id, said[chat.MaxPinsPerConversation+1]), nil); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("the hundred and first pin: status %d, body %q", got.status, got.body)
	}
	// What is pinned already comes back as it is; another conversation counts on its own.
	if got := a.call(t, bob, http.MethodPut, pinPath(acme, general.Id, said[0]), nil); got.status != http.StatusOK {
		t.Errorf("pinning a pinned message of a full conversation: status %d, body %q", got.status, got.body)
	}
	there := a.say(t, ada, acme, elsewhere.Id, "here")
	if got := a.call(t, ada, http.MethodPut, pinPath(acme, elsewhere.Id, there.Id), nil); got.status != http.StatusOK {
		t.Errorf("a pin in another conversation: status %d, body %q", got.status, got.body)
	}
	// A deleted pinned message makes room.
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, general.Id, said[0]), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, bob, http.MethodPut, pinPath(acme, general.Id, said[chat.MaxPinsPerConversation+1]), nil); got.status != http.StatusOK {
		t.Errorf("a pin after deleting a pinned message: status %d, body %q", got.status, got.body)
	}
	if got := pinCount(a.conversation(t, bob, acme, general.Id)); got != chat.MaxPinsPerConversation {
		t.Errorf("the conversation counts %d pins, want %d", got, chat.MaxPinsPerConversation)
	}
	// The whole list in pages of the largest size.
	page := a.pins(t, bob, acme, general.Id, "?limit=100")
	if len(page.Items) != chat.MaxPinsPerConversation || page.NextCursor != nil {
		t.Errorf("a full list: %d pins, cursor %v", len(page.Items), page.NextCursor)
	}
}

func TestPinsReachWhoIsInTheConversation(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "member")
	side := a.channel(t, ada, acme, "side", nil)
	a.joinChannel(t, bob, acme, side.Id, bobMember.Id)
	message := a.say(t, ada, acme, side.Id, "remember")
	l := a.startRealtime(t)
	adaTab, bobTab, bobPhone, cyTab := l.open(t, ada), l.open(t, bob), l.open(t, bob), l.open(t, cy)
	inside := []*tab{adaTab, bobTab, bobPhone}

	// Everybody in the channel hears the message with its pin, who pinned it and how many pins there are;
	// whoever is not in it hears nothing.
	if got := a.call(t, bob, http.MethodPut, pinPath(acme, side.Id, message.Id), nil); got.status != http.StatusOK {
		t.Fatalf("pin: status %d, body %q", got.status, got.body)
	}
	for _, b := range inside {
		got := b.hears(t, "message.updated")[0]
		if got.Message == nil || got.Message.Id != message.Id || pinnedBy(*got.Message) != "Bob" {
			t.Errorf("%s heard the message as %+v", b.who.name, got.Message)
		}
		if got.Pin == nil || got.Pin.MemberId != bobMember.Id || !got.Pin.Added || got.Pin.PinCount != 1 || got.Reaction != nil {
			t.Errorf("%s heard of the pin as %+v", b.who.name, got.Pin)
		}
	}
	// Pinning again is no news; unpinning is, and so is deleting a pinned message.
	a.call(t, ada, http.MethodPut, pinPath(acme, side.Id, message.Id), nil)
	if got := a.call(t, ada, http.MethodDelete, pinPath(acme, side.Id, message.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("unpin: status %d", got.status)
	}
	adaMember := acme.Membership.MemberId
	for _, b := range inside {
		got := b.hears(t, "message.updated")[0]
		if got.Pin == nil || got.Pin.Added || got.Pin.PinCount != 0 || got.Pin.MemberId != adaMember || got.Message.Pinned != nil {
			t.Errorf("%s heard of the unpinning as %+v, %+v", b.who.name, got.Pin, got.Message)
		}
	}
	a.call(t, ada, http.MethodDelete, pinPath(acme, side.Id, message.Id), nil)
	l.quiet(t, append(inside, cyTab)...)

	into[openapi.Message](t, a.call(t, bob, http.MethodPut, pinPath(acme, side.Id, message.Id), nil), http.StatusOK)
	for _, b := range inside {
		b.hears(t, "message.updated")
	}
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, side.Id, message.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	for _, b := range inside {
		got := b.hears(t, "message.updated")[0]
		if got.Message == nil || got.Message.DeletedAt == nil || got.Message.Pinned != nil {
			t.Errorf("%s heard the deleted message as %+v", b.who.name, got.Message)
		}
		if got.Pin == nil || got.Pin.Added || got.Pin.PinCount != 0 || got.Pin.MemberId != adaMember {
			t.Errorf("%s heard of the pin of the deleted message as %+v", b.who.name, got.Pin)
		}
	}
	// Deleting a message that was not pinned names no pin.
	plain := a.say(t, ada, acme, side.Id, "nothing special")
	for _, b := range inside {
		b.hears(t, "message.created")
	}
	a.call(t, ada, http.MethodDelete, messagePath(acme, side.Id, plain.Id), nil)
	for _, b := range inside {
		if got := b.hears(t, "message.updated")[0]; got.Pin != nil {
			t.Errorf("%s heard of a pin with an unpinned message deleted: %+v", b.who.name, got.Pin)
		}
	}
	l.quiet(t, append(inside, cyTab)...)
}
