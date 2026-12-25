//go:build integration

package api_test

import (
	"context"
	"image/color"
	"maps"
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// hearsUpdated reads one member.updated per space in want, in any order, and checks that each names the
// member want has for its space.
func (b *tab) hearsUpdated(t *testing.T, want map[uuid.UUID]uuid.UUID) {
	t.Helper()
	got := map[uuid.UUID]uuid.UUID{}
	for range want {
		heard := b.next(t)
		if heard.Type != "member.updated" {
			t.Fatalf("%s heard %s, want member.updated", b.who.name, heard.Type)
		}
		got[heard.SpaceID] = heard.MemberID
	}
	if !maps.Equal(got, want) {
		t.Fatalf("%s heard of the members %v, want %v", b.who.name, got, want)
	}
}

// hearsInvitations reads invitations.changed and checks which list it names: the invitations of the space, or
// with uuid.Nil those addressed to the account.
func (b *tab) hearsInvitations(t *testing.T, space uuid.UUID) {
	t.Helper()
	if got := b.hears(t, "invitations.changed")[0]; got.SpaceID != space {
		t.Fatalf("%s heard of the invitations of space %s, want %s", b.who.name, got.SpaceID, space)
	}
}

// rename gives the account of who another name through the profile form.
func (a *app) rename(t *testing.T, who *person, name string) {
	t.Helper()
	account := into[openapi.Account](t, a.call(t, who, http.MethodGet, "/api/v1/account", nil), http.StatusOK)
	if got := a.call(t, who, http.MethodPatch, "/api/v1/account", object{"name": name}, ifMatch(account.Etag)); got.status != http.StatusOK {
		t.Fatalf("%s renames: status %d, body %q", who.name, got.status, got.body)
	}
}

// A new name or picture reaches every space the account is an active member of, as one event per space
// that names the member there. Nobody who shares no space with the person hears of it, nor does a space in
// which the person is locked out.
func TestANewNameOrPictureReachesTheSpacesOfThePerson(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	bobInAcme := a.join(t, ada, acme, bob, "member")
	cyco := a.space(t, cy, "cyco")
	bobInCyco := a.join(t, cy, cyco, bob, "member")
	a.space(t, eve, "globex")
	l := a.startRealtime(t)
	adaTab, bobTab, cyTab, eveTab := l.open(t, ada), l.open(t, bob), l.open(t, cy), l.open(t, eve)
	all := []*tab{adaTab, bobTab, cyTab, eveTab}
	both := map[uuid.UUID]uuid.UUID{acme.Id: bobInAcme.Id, cyco.Id: bobInCyco.Id}

	a.rename(t, bob, "Robert")
	adaTab.hearsUpdated(t, map[uuid.UUID]uuid.UUID{acme.Id: bobInAcme.Id})
	cyTab.hearsUpdated(t, map[uuid.UUID]uuid.UUID{cyco.Id: bobInCyco.Id})
	bobTab.hearsUpdated(t, both)
	l.quiet(t, all...)

	// Language and notifications are nobody else's business.
	account := into[openapi.Account](t, a.call(t, bob, http.MethodGet, "/api/v1/account", nil), http.StatusOK)
	if got := a.call(t, bob, http.MethodPatch, "/api/v1/account", object{"locale": "de"}, ifMatch(account.Etag)); got.status != http.StatusOK {
		t.Fatalf("change language: status %d, body %q", got.status, got.body)
	}
	l.quiet(t, all...)

	// A picture, set or taken away, travels like a name.
	picture := asPNG(t, plain(64, 64, color.NRGBA{G: 180, A: 255}))
	if got := a.setPicture(t, bob, "/api/v1/account/avatar", picture); got.status != http.StatusOK {
		t.Fatalf("set avatar: status %d, body %q", got.status, got.body)
	}
	adaTab.hearsUpdated(t, map[uuid.UUID]uuid.UUID{acme.Id: bobInAcme.Id})
	cyTab.hearsUpdated(t, map[uuid.UUID]uuid.UUID{cyco.Id: bobInCyco.Id})
	bobTab.hearsUpdated(t, both)
	if got := a.call(t, bob, http.MethodDelete, "/api/v1/account/avatar", nil); got.status != http.StatusOK {
		t.Fatalf("remove avatar: status %d, body %q", got.status, got.body)
	}
	adaTab.hearsUpdated(t, map[uuid.UUID]uuid.UUID{acme.Id: bobInAcme.Id})
	cyTab.hearsUpdated(t, map[uuid.UUID]uuid.UUID{cyco.Id: bobInCyco.Id})
	bobTab.hearsUpdated(t, both)
	l.quiet(t, all...)

	// A display name changes the member in one space only; members.changed still comes along for the tabs of
	// the previous release.
	if got := a.call(t, bob, http.MethodPatch, memberPath(acme, bobInAcme.Id), object{"displayName": "Bobby"}); got.status != http.StatusOK {
		t.Fatalf("display name: status %d, body %q", got.status, got.body)
	}
	for _, b := range []*tab{adaTab, bobTab} {
		if got := b.hears(t, "members.changed", "member.updated")[1]; got.SpaceID != acme.Id || got.MemberID != bobInAcme.Id {
			t.Errorf("%s heard of member %s in space %s", b.who.name, got.MemberID, got.SpaceID)
		}
	}
	l.quiet(t, all...)

	// Locked out of cyco, bob is nobody there whose name anyone needs.
	if got := a.call(t, cy, http.MethodPatch, memberPath(cyco, bobInCyco.Id), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d, body %q", got.status, got.body)
	}
	cyTab.hears(t, "members.changed")
	bobTab.hears(t, "memberships.changed")
	a.rename(t, bob, "Rob")
	adaTab.hearsUpdated(t, map[uuid.UUID]uuid.UUID{acme.Id: bobInAcme.Id})
	bobTab.hearsUpdated(t, map[uuid.UUID]uuid.UUID{acme.Id: bobInAcme.Id})
	l.quiet(t, all...)
}

// Whoever may see the invitations of a space hears when they change, on their own subject: an ordinary member
// who may not invite learns nothing about who is being invited. The account an invitation by e-mail is for
// hears of it too, and nobody with another address.
func TestInvitationsReachWhoMaySeeThemAndWhomTheyAreFor(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, eve, fay, gus := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "eve"), a.person(t, "fay"), a.person(t, "gus")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "admin")
	a.join(t, ada, acme, cy, "member")
	a.space(t, eve, "globex")
	l := a.startRealtime(t)
	adaTab, adaPhone, bobTab, cyTab, eveTab, fayTab, gusTab := l.open(t, ada), l.open(t, ada), l.open(t, bob), l.open(t, cy), l.open(t, eve), l.open(t, fay), l.open(t, gus)
	all := []*tab{adaTab, adaPhone, bobTab, cyTab, eveTab, fayTab, gusTab}
	managers := []*tab{adaTab, adaPhone, bobTab}
	managersHear := func() {
		t.Helper()
		for _, b := range managers {
			b.hearsInvitations(t, acme.Id)
		}
	}

	// An invitation to the address of an account: the managers and that account hear of it.
	invitation := a.invite(t, ada, acme, "fay@example.com")
	managersHear()
	fayTab.hearsInvitations(t, uuid.Nil)
	l.quiet(t, all...)

	// Renewed, by inviting again or by sending again: the same.
	a.invite(t, bob, acme, "FAY@example.com")
	managersHear()
	fayTab.hearsInvitations(t, uuid.Nil)
	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/invitations/", invitation.Id.String(), "/deliveries"), nil); got.status != http.StatusOK {
		t.Fatalf("send again: status %d, body %q", got.status, got.body)
	}
	managersHear()
	fayTab.hearsInvitations(t, uuid.Nil)
	l.quiet(t, all...)

	// An address without an account, and a link: only the managers.
	nobody := a.invite(t, ada, acme, "nobody@example.com")
	managersHear()
	if got := a.call(t, bob, http.MethodDelete, spacePath(acme, "/invitations/", nobody.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("revoke: status %d, body %q", got.status, got.body)
	}
	managersHear()
	link, token := a.link(t, ada, acme, nil)
	managersHear()
	l.quiet(t, all...)

	// Accepted: the managers hear it before they hear of the new member, and the one who accepts hears it
	// before they hear that they belong to the space.
	if got := a.call(t, fay, http.MethodPut, "/api/v1/account/invitations/"+invitation.Id.String()+"/acceptance", nil); got.status != http.StatusCreated {
		t.Fatalf("accept: status %d, body %q", got.status, got.body)
	}
	for _, b := range managers {
		if got := b.hears(t, "invitations.changed", "members.changed")[0]; got.SpaceID != acme.Id {
			t.Errorf("%s heard of the invitations of space %s", b.who.name, got.SpaceID)
		}
	}
	cyTab.hears(t, "members.changed")
	if got := fayTab.hears(t, "invitations.changed", "memberships.changed")[0]; got.SpaceID != uuid.Nil {
		t.Errorf("fay heard of the invitations of space %s", got.SpaceID)
	}
	l.quiet(t, all...)

	// A link used by somebody: one use more in the list of the managers.
	if got := a.call(t, gus, http.MethodPut, acceptance(token), nil); got.status != http.StatusCreated {
		t.Fatalf("accept link: status %d, body %q", got.status, got.body)
	}
	for _, b := range managers {
		b.hears(t, "invitations.changed", "members.changed")
	}
	cyTab.hears(t, "members.changed")
	fayTab.hears(t, "members.changed")
	gusTab.hears(t, "memberships.changed")
	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/invitations/", link.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("revoke link: status %d, body %q", got.status, got.body)
	}
	managersHear()
	l.quiet(t, all...)

	// Where members may invite, every member sees the invitations and hears of them.
	fresh := into[openapi.Space](t, a.call(t, ada, http.MethodGet, spacePath(acme), nil), http.StatusOK)
	if got := a.call(t, ada, http.MethodPatch, spacePath(acme), object{"settings": object{"membersMayInvite": true}}, ifMatch(fresh.Etag)); got.status != http.StatusOK {
		t.Fatalf("let members invite: status %d, body %q", got.status, got.body)
	}
	members := []*tab{adaTab, adaPhone, bobTab, cyTab, fayTab, gusTab}
	for _, b := range members {
		b.hears(t, "space.changed")
	}
	a.invite(t, cy, acme, "eve@example.com")
	for _, b := range members {
		b.hearsInvitations(t, acme.Id)
	}
	eveTab.hearsInvitations(t, uuid.Nil)
	l.quiet(t, all...)
}

// notifyRestore runs the job that tells the members of a restored space, the way worker does, a page of
// pageSize members at a time. A test that calls it does not start worker: so it decides when the job runs.
func (a *app) notifyRestore(t *testing.T, space openapi.Space, restoredBy uuid.UUID, pageSize int32) {
	t.Helper()
	tenants := tenant.New(a.database.Pool, events.NewPublisher(a.bus, prometheus.NewRegistry()))
	err := spaces.NewRestoreNotifyWorker(tenants).WithPageSize(pageSize).Work(context.Background(),
		&river.Job[spaces.RestoreNotifyArgs]{Args: spaces.RestoreNotifyArgs{SpaceID: space.Id, RestoredBy: restoredBy}})
	if err != nil {
		t.Fatalf("notify restore: %v", err)
	}
}

// A restored space comes back for every active member, not only for the owner who restored it: their accounts
// hear of it through worker, and their connections listen to the space again.
func TestARestoredSpaceComesBackForItsMembers(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, bob, cy, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, cyMember.Id), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d, body %q", got.status, got.body)
	}
	a.space(t, eve, "globex")
	general := a.mainChannel(t, ada, acme)
	l := a.startRealtime(t)
	adaTab, bobTab, cyTab, eveTab := l.open(t, ada), l.open(t, bob), l.open(t, cy), l.open(t, eve)
	all := []*tab{adaTab, bobTab, cyTab, eveTab}

	if got := a.call(t, ada, http.MethodPut, spacePath(acme, "/deletion"), object{"slug": acme.Slug}); got.status != http.StatusCreated {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	adaTab.hears(t, "space.changed")
	bobTab.hears(t, "space.changed")
	l.quiet(t, all...)

	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/deletion"), nil); got.status != http.StatusNoContent {
		t.Fatalf("restore: status %d, body %q", got.status, got.body)
	}
	adaTab.hears(t, "memberships.changed")
	bobTab.hears(t, "memberships.changed")
	eventually(t, "the job is done", func() bool {
		states := a.jobs(t, "space_restore_notify")
		return len(states) == 1 && states[0] == "completed"
	})
	l.quiet(t, all...)

	a.say(t, ada, acme, general.Id, "we are back")
	adaTab.hears(t, "message.created")
	bobTab.hears(t, "message.created")
	l.quiet(t, all...)
}

// The job goes through the members a page at a time and leaves out whoever restored the space, who heard of it
// already. A space that has been deleted again has nobody to tell.
func TestTheMembersOfARestoredSpaceHearOfItAPageAtATime(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	for _, who := range []*person{bob, cy, dan} {
		a.join(t, ada, acme, who, "member")
	}
	a.space(t, eve, "globex")
	l := a.startRealtime(t)
	adaTab, bobTab, cyTab, danTab, eveTab := l.open(t, ada), l.open(t, bob), l.open(t, cy), l.open(t, dan), l.open(t, eve)
	all := []*tab{adaTab, bobTab, cyTab, danTab, eveTab}
	members := []*tab{bobTab, cyTab, danTab}

	if got := a.call(t, ada, http.MethodPut, spacePath(acme, "/deletion"), object{"slug": acme.Slug}); got.status != http.StatusCreated {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	for _, b := range append([]*tab{adaTab}, members...) {
		b.hears(t, "space.changed")
	}
	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/deletion"), nil); got.status != http.StatusNoContent {
		t.Fatalf("restore: status %d, body %q", got.status, got.body)
	}
	adaTab.hears(t, "memberships.changed")
	l.quiet(t, all...)
	// The restore queued the job; nobody else has heard anything until it runs.
	if got := a.jobs(t, "space_restore_notify"); len(got) != 1 || got[0] != "available" {
		t.Fatalf("jobs after the restore: %v", got)
	}

	// Four members in pages of one end on a page that is full, in pages of three on one that is not.
	for _, size := range []int32{1, 3} {
		a.notifyRestore(t, acme, ada.id, size)
		for _, b := range members {
			b.hears(t, "memberships.changed")
		}
		l.quiet(t, all...)
	}

	if got := a.call(t, ada, http.MethodPut, spacePath(acme, "/deletion"), object{"slug": acme.Slug}); got.status != http.StatusCreated {
		t.Fatalf("delete again: status %d, body %q", got.status, got.body)
	}
	for _, b := range append([]*tab{adaTab}, members...) {
		b.hears(t, "space.changed")
	}
	a.notifyRestore(t, acme, ada.id, 2)
	l.quiet(t, all...)
}
