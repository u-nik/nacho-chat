//go:build integration

package api_test

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// says sends what a browser says over its connection: one of the signals of the API description.
func (b *tab) says(t *testing.T, signal object) {
	t.Helper()
	payload, err := json.Marshal(signal)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := b.conn.Write(ctx, websocket.MessageText, payload); err != nil {
		t.Fatalf("%s sends a signal: %v", b.who.name, err)
	}
}

// watches makes the tab watch the status of members of a space and returns the answer by member.
func (b *tab) watches(t *testing.T, space openapi.Space, members ...uuid.UUID) map[uuid.UUID]openapi.PresenceStatus {
	t.Helper()
	b.says(t, object{"type": "presence.watch", "spaceId": space.Id, "memberIds": members})
	return b.statuses(t, space)
}

// statuses reads the next event, which must be one about the status of members of the space.
func (b *tab) statuses(t *testing.T, space openapi.Space) map[uuid.UUID]openapi.PresenceStatus {
	t.Helper()
	got := b.hears(t, "presence")[0]
	if got.SpaceID != space.Id {
		t.Fatalf("%s heard of the status of members of %s, want %s", b.who.name, got.SpaceID, space.Id)
	}
	statuses := map[uuid.UUID]openapi.PresenceStatus{}
	for _, member := range got.Members {
		statuses[member.MemberId] = member.Status
	}
	return statuses
}

// settled waits until the pod has heeded what the tab said so far: signals are heeded in their order, and
// this one is answered.
func (b *tab) settled(t *testing.T, space openapi.Space) {
	t.Helper()
	if got := b.watches(t, space); len(got) != 0 {
		t.Fatalf("%s asked about nobody and heard of %v", b.who.name, got)
	}
}

func focus(space openapi.Space, conversation uuid.UUID) object {
	return object{"type": "focus", "spaceId": space.Id, "conversationId": conversation}
}

func typing(space openapi.Space, conversation uuid.UUID) object {
	return object{"type": "typing", "spaceId": space.Id, "conversationId": conversation}
}

func TestWhoTypesIsShownToWhoHasTheConversationInFrontAndNobodyElse(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "member")
	globex := a.space(t, eve, "globex")
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	a.joinChannel(t, ada, acme, secret.Id, bobMember.Id)
	// The name next to "is typing" is the one next to her messages.
	asAuthor := a.say(t, ada, acme, secret.Id, "hello").Author

	l := a.startRealtime(t)
	adaTab, bobTab, bobPhone, cyTab, eveTab := l.open(t, ada), l.open(t, bob), l.open(t, bob), l.open(t, cy), l.open(t, eve)
	all := []*tab{adaTab, bobTab, bobPhone, cyTab, eveTab}

	// Bob has the channel in front on one device. Cy and Eve say the same, and are not in it.
	bobTab.says(t, focus(acme, secret.Id))
	bobTab.settled(t, acme)
	cyTab.says(t, focus(acme, secret.Id))
	cyTab.settled(t, acme)
	eveTab.says(t, focus(acme, secret.Id))
	eveTab.settled(t, globex)

	root := uuid.New()
	signal := typing(acme, secret.Id)
	signal["threadRootId"] = root
	adaTab.says(t, signal)
	got := bobTab.hears(t, "typing")[0]
	if got.SpaceID != acme.Id || got.ConversationID != secret.Id || got.Member == nil || got.Member.Id != asAuthor.Id ||
		got.Member.Name != asAuthor.Name || got.Stopped || got.ThreadRootID == nil || *got.ThreadRootID != root {
		t.Fatalf("bob heard %+v (member %+v), want ada typing in the thread", got, got.Member)
	}
	signal = typing(acme, secret.Id)
	signal["stopped"] = true
	adaTab.says(t, signal)
	if got := bobTab.hears(t, "typing")[0]; !got.Stopped || got.ThreadRootID != nil {
		t.Fatalf("bob heard %+v, want that ada stopped", got)
	}
	l.quiet(t, all...)

	// Whoever is not in the channel cannot say that they type there, from this space or another.
	cyTab.says(t, typing(acme, secret.Id))
	cyTab.settled(t, acme)
	eveTab.says(t, typing(acme, secret.Id))
	eveTab.says(t, typing(globex, secret.Id))
	eveTab.settled(t, globex)
	l.quiet(t, all...)

	// Bob turns to another conversation: the signs from the channel stop reaching him.
	bobTab.says(t, object{"type": "focus"})
	bobTab.settled(t, acme)
	adaTab.says(t, typing(acme, secret.Id))
	adaTab.settled(t, acme)
	l.quiet(t, all...)

	// And who is taken out of the channel while looking at it hears no more of who types there.
	bobTab.says(t, focus(acme, secret.Id))
	bobTab.settled(t, acme)
	if got := a.call(t, ada, http.MethodDelete, conversationMemberPath(acme, secret.Id, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	adaTab.hears(t, "conversation.changed")
	bobTab.hears(t, "conversations.changed")
	bobPhone.hears(t, "conversations.changed")
	adaTab.says(t, typing(acme, secret.Id))
	adaTab.settled(t, acme)
	l.quiet(t, all...)
}

func TestTheStatusOfAMemberIsForTheMembersOfTheirSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	globex := a.space(t, eve, "globex")
	adaMember := acme.Membership.MemberId
	l := a.startRealtime(t)
	bobTab, eveTab := l.open(t, bob), l.open(t, eve)

	heard := func(when string, want openapi.PresenceStatus) {
		t.Helper()
		if got := bobTab.statuses(t, acme); len(got) != 1 || got[adaMember] != want {
			t.Fatalf("%s bob heard %v, want ada %s", when, got, want)
		}
	}
	if got := bobTab.watches(t, acme, adaMember); len(got) != 1 || got[adaMember] != openapi.Offline {
		t.Fatalf("before ada connects bob heard %v, want ada offline", got)
	}

	adaTab := l.open(t, ada)
	heard("once ada is connected,", openapi.Away)
	adaTab.says(t, object{"type": "activity"})
	heard("once somebody is at her browser,", openapi.Online)

	// Away by hand, and back: her own tab loads its spaces again, the others see the status.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, adaMember), object{"away": true}); got.status != http.StatusOK {
		t.Fatalf("away: status %d, body %q", got.status, got.body)
	}
	adaTab.hears(t, "memberships.changed")
	heard("once ada has set herself away,", openapi.Away)
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, adaMember), object{"away": false}); got.status != http.StatusOK {
		t.Fatalf("back: status %d, body %q", got.status, got.body)
	}
	adaTab.hears(t, "memberships.changed")
	heard("once ada is back,", openapi.Online)

	// Somebody from another space learns nothing: neither by naming the space of others, nor by asking
	// their own space about a member of another.
	eveTab.says(t, object{"type": "presence.watch", "spaceId": acme.Id, "memberIds": []uuid.UUID{adaMember}})
	if got := eveTab.watches(t, globex, adaMember); len(got) != 1 || got[adaMember] != openapi.Offline {
		t.Fatalf("eve heard %v about a member of another space, want offline", got)
	}
	// A second tab that asks hears what the first one knows.
	if got := l.open(t, bob).watches(t, acme, adaMember); got[adaMember] != openapi.Online {
		t.Fatalf("a second tab of bob heard %v, want ada online", got)
	}

	_ = adaTab.conn.Close(websocket.StatusNormalClosure, "")
	heard("once her browser is gone,", openapi.Offline)
	l.quiet(t, bobTab, eveTab)
}
