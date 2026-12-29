//go:build integration

package api_test

import (
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// The sections "Favorites", "Channels" and "Direct messages" of one's sidebar collapse like a channel group
// (docs/specification.md 3.24).

func sidebarSectionPath(space openapi.Space, member uuid.UUID, section string) string {
	return memberPath(space, member) + "/sidebar-sections/" + section
}

// sidebarSections returns how the list of groups of member, as who reads it, shows the sections:
// "favorites channels directs" with "(collapsed)" after a collapsed one.
func (a *app) sidebarSections(t *testing.T, who *person, space openapi.Space, member uuid.UUID) string {
	t.Helper()
	list := into[openapi.ChannelGroupList](t, a.call(t, who, http.MethodGet, channelGroupsPath(space, member), nil), http.StatusOK)
	if list.Sections == nil {
		t.Fatal("the list of groups leaves out the sections")
	}
	return sectionsLayout(*list.Sections)
}

func sectionsLayout(sections []openapi.SidebarSection) string {
	var parts []string
	for _, section := range sections {
		part := string(section.Section)
		if section.Collapsed {
			part += " (collapsed)"
		}
		parts = append(parts, part)
	}
	return strings.Join(parts, " ")
}

// collapse sets a section of member as who and returns the answer.
func (a *app) collapse(t *testing.T, who *person, space openapi.Space, member uuid.UUID, section string, collapsed bool) answer {
	t.Helper()
	return a.call(t, who, http.MethodPut, sidebarSectionPath(space, member, section), object{"collapsed": collapsed})
}

// A member collapses and expands every section; every tab of theirs hears each change and nobody else, and the same
// state again tells nobody.
func TestAMemberCollapsesTheSectionsOfTheirSidebar(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	adaMember := acme.Membership.MemberId
	l := a.startRealtime(t)
	adaTab, adaPhone, bobTab := l.open(t, ada), l.open(t, ada), l.open(t, bob)
	heard := func() {
		t.Helper()
		for _, device := range []*tab{adaTab, adaPhone} {
			if got := device.hears(t, "channel-groups.changed")[0]; got.SpaceID != acme.Id {
				t.Errorf("%s heard %+v", device.who.name, got)
			}
		}
		l.quiet(t, adaTab, adaPhone, bobTab)
	}

	if got := a.sidebarSections(t, ada, acme, adaMember); got != "favorites channels directs" {
		t.Fatalf("sections of a new membership = %s", got)
	}
	got := into[openapi.SidebarSection](t, a.collapse(t, ada, acme, adaMember, "channels", true), http.StatusOK)
	if got.Section != openapi.Channels || !got.Collapsed {
		t.Errorf("answer = %+v", got)
	}
	heard()
	if got := a.sidebarSections(t, ada, acme, adaMember); got != "favorites channels (collapsed) directs" {
		t.Errorf("after collapsing channels: %s", got)
	}
	// It is there before the first favorite is, which the client shows it with.
	a.collapse(t, ada, acme, adaMember, "favorites", true)
	heard()
	if got := a.sidebarSections(t, ada, acme, adaMember); got != "favorites (collapsed) channels (collapsed) directs" {
		t.Errorf("after collapsing favorites: %s", got)
	}
	a.collapse(t, ada, acme, adaMember, "favorites", false)
	heard()
	// The same again changes nothing and tells nobody.
	if got := into[openapi.SidebarSection](t, a.collapse(t, ada, acme, adaMember, "channels", true), http.StatusOK); !got.Collapsed {
		t.Errorf("answer to the same state = %+v", got)
	}
	l.quiet(t, adaTab, adaPhone, bobTab)
	a.collapse(t, ada, acme, adaMember, "directs", true)
	heard()
	a.collapse(t, ada, acme, adaMember, "channels", false)
	heard()
	if got := a.sidebarSections(t, ada, acme, adaMember); got != "favorites channels directs (collapsed)" {
		t.Errorf("after expanding channels again: %s", got)
	}
	// Expanding what is expanded, also without a row, tells nobody either.
	if got := into[openapi.SidebarSection](t, a.collapse(t, bob, acme, bobMember.Id, "channels", false), http.StatusOK); got.Collapsed {
		t.Errorf("answer to expanding = %+v", got)
	}
	l.quiet(t, adaTab, adaPhone, bobTab)
	// Bob's sidebar is his own.
	if got := a.sidebarSections(t, bob, acme, bobMember.Id); got != "favorites channels directs" {
		t.Errorf("bob's sections = %s", got)
	}

	before := a.fingerprint(t)
	for name, request := range map[string]struct {
		section string
		body    any
	}{
		"another section":            {"threads", object{"collapsed": true}},
		"a section in capitals":      {"Channels", object{"collapsed": true}},
		"a state that is no boolean": {"channels", object{"collapsed": "yes"}},
		"no state":                   {"channels", object{}},
		"no body":                    {"channels", nil},
	} {
		got := a.call(t, ada, http.MethodPut, sidebarSectionPath(acme, adaMember, request.section), request.body)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	if after := a.fingerprint(t); after != before {
		t.Error("refused requests changed something in the database")
	}
	l.quiet(t, adaTab, adaPhone, bobTab)
}

// Only the member collapses their sections: not another member, not an owner or admin; and nobody from another space
// reaches them, not even with their own membership there.
func TestTheSectionsOfASidebarAreTheirsAlone(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	globex := a.space(t, eve, "globex")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "admin")
	a.collapse(t, bob, acme, bobMember.Id, "directs", true)
	l := a.startRealtime(t)
	adaTab, bobTab, cyTab, eveTab := l.open(t, ada), l.open(t, bob), l.open(t, cy), l.open(t, eve)

	before := a.fingerprint(t)
	for _, attempt := range []struct {
		name   string
		who    *person
		member uuid.UUID
	}{
		{"a member on the owner's", bob, acme.Membership.MemberId},
		{"the owner on a member's", ada, bobMember.Id},
		{"an admin on a member's", cy, bobMember.Id},
		{"an admin on the owner's", cy, acme.Membership.MemberId},
	} {
		for _, section := range []string{"favorites", "channels", "directs"} {
			if got := a.collapse(t, attempt.who, acme, attempt.member, section, false); !got.failed(t, http.StatusForbidden, "forbidden") {
				t.Errorf("%s, %s: status %d, body %q", attempt.name, section, got.status, got.body)
			}
		}
	}
	// Eve is no member of acme: her own membership in globex and bob's in acme find nothing there, and acme's
	// members find nothing of hers in globex.
	for _, member := range []uuid.UUID{globex.Membership.MemberId, bobMember.Id} {
		if got := a.collapse(t, eve, acme, member, "channels", true); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("eve on acme with member %s: status %d, body %q", member, got.status, got.body)
		}
	}
	if got := a.collapse(t, bob, globex, globex.Membership.MemberId, "channels", true); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("bob on globex: status %d, body %q", got.status, got.body)
	}
	if after := a.fingerprint(t); after != before {
		t.Error("refused requests changed something in the database")
	}
	l.quiet(t, adaTab, bobTab, cyTab, eveTab)
	if got := a.sidebarSections(t, bob, acme, bobMember.Id); got != "favorites channels directs (collapsed)" {
		t.Errorf("bob's sections = %s", got)
	}
	if got := a.sidebarSections(t, eve, globex, globex.Membership.MemberId); got != "favorites channels directs" {
		t.Errorf("eve's sections in her own space = %s", got)
	}
}

// The sections belong to the membership like the groups: being deactivated keeps them and changes nothing meanwhile,
// leaving, being removed and the deletion of the account take them away.
func TestTheSectionsOfASidebarGoWithTheMembership(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan")
	acme := a.space(t, ada, "acme")
	members := map[*person]uuid.UUID{}
	for _, who := range []*person{bob, cy, dan} {
		members[who] = a.join(t, ada, acme, who, "member").Id
		a.collapse(t, who, acme, members[who], "channels", true)
		a.collapse(t, who, acme, members[who], "favorites", true)
	}
	rows := func(who *person) int {
		t.Helper()
		return a.count(t, "select count(*) from sidebar_sections where space_id = $1 and member_id = $2", acme.Id, members[who])
	}

	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, members[bob]), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d, body %q", got.status, got.body)
	}
	before := a.fingerprint(t)
	if got := a.collapse(t, bob, acme, members[bob], "directs", true); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("deactivated: status %d, body %q", got.status, got.body)
	}
	if after := a.fingerprint(t); after != before {
		t.Error("a deactivated member changed something")
	}
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, members[bob]), object{"status": "active"}); got.status != http.StatusOK {
		t.Fatalf("reactivate: status %d, body %q", got.status, got.body)
	}
	if got := a.sidebarSections(t, bob, acme, members[bob]); got != "favorites (collapsed) channels (collapsed) directs" {
		t.Errorf("after being deactivated and back: %s", got)
	}

	if got := a.call(t, bob, http.MethodDelete, memberPath(acme, members[bob]), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, members[cy]), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	if got := a.deleteAccount(t, dan, dan.email); got.status != http.StatusNoContent {
		t.Fatalf("delete account: status %d, body %q", got.status, got.body)
	}
	if err := a.finishDeletion(t, dan); err != nil {
		t.Fatalf("finish the deletion: %v", err)
	}
	for _, who := range []*person{bob, cy, dan} {
		if n := rows(who); n != 0 {
			t.Errorf("%s keeps %d sections after the membership ended", who.name, n)
		}
	}
	a.join(t, ada, acme, bob, "member")
	if got := a.sidebarSections(t, bob, acme, members[bob]); got != "favorites channels directs" {
		t.Errorf("bob came back with %s", got)
	}
}

// The information an account is owed holds the sections in each space; the export of a space does not.
func TestTheAccessRequestHoldsTheSectionsOfTheSidebarAndTheSpaceExportDoesNot(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.collapse(t, ada, acme, acme.Membership.MemberId, "directs", true)
	a.collapse(t, bob, acme, bobMember.Id, "channels", true)

	export := exported[openapi.AccountExport](t, a, ada, "/api/v1/account/export", "nacho-account")
	if len(export.Spaces) != 1 {
		t.Fatalf("%d spaces in the export", len(export.Spaces))
	}
	want := []openapi.SidebarSection{{Section: openapi.Favorites}, {Section: openapi.Channels}, {Section: openapi.Directs, Collapsed: true}}
	if got := export.Spaces[0].Membership.SidebarSections; !slices.Equal(got, want) {
		t.Errorf("sections in the export = %+v, want %+v", got, want)
	}

	_, raw := exportedWithBody[openapi.SpaceExport](t, a, ada, spacePath(acme, "/export"), "nacho-acme")
	if strings.Contains(string(raw), "sidebarSections") {
		t.Error("the export of the space holds the sections of a sidebar")
	}
}
