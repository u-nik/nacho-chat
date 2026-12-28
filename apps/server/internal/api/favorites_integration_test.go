//go:build integration

package api_test

import (
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// The routes of the favorites (docs/specification.md 3.24); who has a star to give and what takes it away is tested in
// internal/chat.

func favoritePath(space openapi.Space, conversation uuid.UUID) string {
	return conversationPath(space, conversation, "/favorite")
}

func (a *app) starred(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID) {
	t.Helper()
	if got := a.call(t, who, http.MethodPut, favoritePath(space, conversation), nil); got.status != http.StatusNoContent {
		t.Fatalf("%s marks a conversation: status %d, body %q", who.name, got.status, got.body)
	}
}

// Every tab of the member hears of a star given or taken back, nobody else does, and the same state again changes nothing
// and tells nobody.
func TestAStarReachesEveryTabOfItsMemberAlone(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	globex := a.space(t, eve, "globex")
	general, open := a.mainChannel(t, ada, acme), a.channel(t, ada, acme, "open", nil)
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{bobMember.Id}}), http.StatusCreated)
	l := a.startRealtime(t)
	adaTab, bobTab, bobPhone := l.open(t, ada), l.open(t, bob), l.open(t, bob)

	for _, conversation := range []uuid.UUID{general.Id, direct.Id} {
		for _, step := range []struct {
			method   string
			favorite bool
		}{{http.MethodPut, true}, {http.MethodDelete, false}} {
			// The second time, it is so already.
			for again := range 2 {
				if got := a.call(t, bob, step.method, favoritePath(acme, conversation), nil); got.status != http.StatusNoContent || len(got.body) != 0 {
					t.Fatalf("%s: status %d, body %q", step.method, got.status, got.body)
				}
				if again == 0 {
					for _, device := range []*tab{bobTab, bobPhone} {
						if got := device.hears(t, "conversation.changed")[0]; got.SpaceID != acme.Id || got.ConversationID != conversation {
							t.Errorf("after %s, a tab of bob heard %+v", step.method, got)
						}
					}
				}
				l.quiet(t, adaTab, bobTab, bobPhone)
				if got := a.conversation(t, bob, acme, conversation).Membership.Favorite; got == nil || *got != step.favorite {
					t.Errorf("after %s, bob reads %v, want %t", step.method, got, step.favorite)
				}
				if got := a.conversation(t, ada, acme, conversation).Membership.Favorite; got == nil || *got {
					t.Errorf("after %s of bob, ada reads %v", step.method, got)
				}
			}
		}
	}

	a.starred(t, ada, acme, secret.Id)
	a.starred(t, bob, acme, general.Id)
	before := a.fingerprint(t)
	for _, attempt := range []struct {
		name   string
		who    *person
		path   string
		status int
		code   string
	}{
		{"a public channel bob has not joined", bob, favoritePath(acme, open.Id), http.StatusForbidden, "forbidden"},
		{"a private channel of others", bob, favoritePath(acme, secret.Id), http.StatusNotFound, "not_found"},
		{"somebody from another space", eve, favoritePath(acme, general.Id), http.StatusNotFound, "not_found"},
		{"a channel of another space in one's own", eve, favoritePath(globex, general.Id), http.StatusNotFound, "not_found"},
	} {
		for _, method := range []string{http.MethodPut, http.MethodDelete} {
			if got := a.call(t, attempt.who, method, attempt.path, nil); !got.failed(t, attempt.status, attempt.code) {
				t.Errorf("%s, %s: status %d, body %q", attempt.name, method, got.status, got.body)
			}
		}
	}
	if after := a.fingerprint(t); after != before {
		t.Error("refused requests changed something in the database")
	}
}

// The information an account is owed says what it marked; the export of a space does not, not even about the owner who
// asks for it.
func TestTheAccessRequestHoldsTheFavoritesAndTheSpaceExportDoesNot(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general, plans := a.mainChannel(t, ada, acme), a.channel(t, ada, acme, "plans", nil)
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{bobMember.Id}}), http.StatusCreated)
	a.starred(t, ada, acme, plans.Id)
	a.starred(t, ada, acme, direct.Id)
	a.starred(t, bob, acme, general.Id)

	export := exported[openapi.AccountExport](t, a, ada, "/api/v1/account/export", "nacho-account")
	if len(export.Spaces) != 1 {
		t.Fatalf("%d spaces in the export", len(export.Spaces))
	}
	want := map[uuid.UUID]bool{general.Id: false, plans.Id: true, direct.Id: true}
	for _, conversation := range export.Spaces[0].Conversations {
		if conversation.Favorite == nil || *conversation.Favorite != want[conversation.Id] {
			t.Errorf("the export says of %s %v: favorite = %v", conversation.Kind, conversation.Name, conversation.Favorite)
		}
		delete(want, conversation.Id)
	}
	if len(want) != 0 {
		t.Errorf("missing from the export: %v", want)
	}

	_, raw := exportedWithBody[openapi.SpaceExport](t, a, ada, spacePath(acme, "/export"), "nacho-acme")
	if strings.Contains(string(raw), "favorite") {
		t.Error("the export of the space holds somebody's favorites")
	}
}
