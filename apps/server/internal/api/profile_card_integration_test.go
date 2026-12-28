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

// What a profile card says about a member beyond name and address (docs/specification.md 3.3): title, phone number,
// the name of the account and the time zone, which the person can keep to themselves (3.1).

// describes changes what who says about themselves in the space.
func (a *app) describes(t *testing.T, who *person, space openapi.Space, member uuid.UUID, change object) openapi.Member {
	t.Helper()
	return into[openapi.Member](t, a.call(t, who, http.MethodPatch, memberPath(space, member), change), http.StatusOK)
}

// cardOf is what a card shows beyond name and address, in one line; a dash stands for what the answer does not have.
func cardOf(member openapi.Member) string {
	shown := func(value *string) string {
		if value == nil {
			return "-"
		}
		return *value
	}
	return strings.Join([]string{shown(member.AccountName), shown(member.Title), shown(member.Phone), shown(member.TimeZone)}, " | ")
}

// Whoever sees the member reads the title and the time zone, in the entry and in the list alike. The phone number goes
// the way of the address: a guest has only their own. A bot's token reads the title alone.
func TestWhatAMemberSaysAboutThemselvesIsShownToWhoeverSeesThem(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, gil := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "gil")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member").Id
	cyMember := a.join(t, ada, acme, cy, "member").Id
	lobby := a.channel(t, ada, acme, "lobby", nil)
	a.addTo(t, ada, acme, lobby.Id, bobMember)
	gilMember := a.guest(t, ada, acme, gil, lobby.Id).Id
	deploy := a.bot(t, ada, acme, "Deploy")
	token := a.token(t, ada, acme, deploy.Id, "members:read")

	if got := cardOf(a.member(t, ada, acme, bobMember)); got != "- | - | - | -" {
		t.Fatalf("a new member is shown as %q", got)
	}
	a.settles(t, bob, object{"timeZone": "America/New_York"})
	a.settles(t, gil, object{"timeZone": "Asia/Tokyo"})
	own := a.describes(t, bob, acme, bobMember, object{"title": "  Design, Team Apollo ", "phone": "+49 30 / 123-45 (ext. 6)", "displayName": "Bobby"})
	const all = "Bob | Design, Team Apollo | +49 30 / 123-45 (ext. 6) | America/New_York"
	if got := cardOf(own); got != all {
		t.Fatalf("the answer shows %q, want %q", got, all)
	}
	a.describes(t, gil, acme, gilMember, object{"phone": "555 0100"})
	a.describes(t, cy, acme, cyMember, object{"title": "Not for guests"})

	read := func(who *person, member uuid.UUID) string {
		t.Helper()
		entry := cardOf(a.member(t, who, acme, member))
		for _, listed := range a.members(t, who, acme) {
			if listed.Id == member && cardOf(listed) != entry {
				t.Errorf("%s reads %q in the list and %q in the entry", who.name, cardOf(listed), entry)
			}
		}
		return entry
	}
	for _, who := range []*person{ada, bob, cy} {
		if got := read(who, bobMember); got != all {
			t.Errorf("%s reads %q, want %q", who.name, got, all)
		}
		if got := read(who, gilMember); got != "- | - | 555 0100 | Asia/Tokyo" {
			t.Errorf("%s reads the guest as %q", who.name, got)
		}
	}
	if got := read(gil, bobMember); got != "Bob | Design, Team Apollo | - | America/New_York" {
		t.Errorf("the guest reads %q", got)
	}
	if got := read(gil, gilMember); got != "- | - | 555 0100 | Asia/Tokyo" {
		t.Errorf("the guest reads themselves as %q", got)
	}
	// Whom a guest does not see does not exist for them, and nothing of them is in what they read.
	if got := a.call(t, gil, http.MethodGet, memberPath(acme, cyMember), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the guest on somebody they do not see: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, gil, http.MethodGet, spacePath(acme, "/members"), nil); strings.Contains(string(got.body), "Not for guests") {
		t.Errorf("the guest's list says %s", got.body)
	}

	listed := a.asBot(t, token.Secret, http.MethodGet, spacePath(acme, "/members"), nil)
	entry := a.asBot(t, token.Secret, http.MethodGet, memberPath(acme, bobMember), nil)
	if got := cardOf(into[openapi.Member](t, entry, http.StatusOK)); got != "Bob | Design, Team Apollo | - | -" {
		t.Errorf("the bot reads %q", got)
	}
	for _, answer := range []answer{listed, entry} {
		for _, hidden := range []string{"123-45", "555 0100", "New_York", "Asia/Tokyo", `"phone"`, `"timeZone"`} {
			if answer.status != http.StatusOK || strings.Contains(string(answer.body), hidden) {
				t.Errorf("the bot reads %s: status %d, body %s", hidden, answer.status, answer.body)
			}
		}
	}

	// An empty field takes it away; the other one stays.
	if got := cardOf(a.describes(t, bob, acme, bobMember, object{"title": ""})); got != "Bob | - | +49 30 / 123-45 (ext. 6) | America/New_York" {
		t.Errorf("without the title: %q", got)
	}
	// Without a name of their own in the space, the name of the account is the only one.
	if got := cardOf(a.describes(t, bob, acme, bobMember, object{"displayName": ""})); !strings.HasPrefix(got, "- | ") {
		t.Errorf("without a display name: %q", got)
	}
}

// While the person keeps their local time to themselves, no answer holds the zone: not the entry, not the list, not
// their own entry. It is a setting of the account and counts in every space.
func TestTheTimeZoneIsInNoAnswerWithoutTheSwitch(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, gil := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "gil")
	acme, globex := a.space(t, ada, "acme"), a.space(t, ada, "globex")
	inAcme, inGlobex := a.join(t, ada, acme, bob, "member").Id, a.join(t, ada, globex, bob, "member").Id
	lobby := a.channel(t, ada, acme, "lobby", nil)
	a.addTo(t, ada, acme, lobby.Id, inAcme)
	a.guest(t, ada, acme, gil, lobby.Id)
	const zone = "Pacific/Auckland"

	account := a.settles(t, bob, object{"timeZone": zone})
	if account.ShowLocalTime == nil || !*account.ShowLocalTime {
		t.Fatalf("the switch of a new account is %v, want on", account.ShowLocalTime)
	}
	shown := func(when string, want bool) {
		t.Helper()
		for name, read := range map[string]struct {
			who  *person
			path string
		}{
			"the entry":             {ada, memberPath(acme, inAcme)},
			"the list":              {ada, spacePath(acme, "/members")},
			"their own entry":       {bob, memberPath(acme, inAcme)},
			"the entry for a guest": {gil, memberPath(acme, inAcme)},
			"the list for a guest":  {gil, spacePath(acme, "/members")},
			"another space":         {ada, memberPath(globex, inGlobex)},
			"the list there":        {ada, spacePath(globex, "/members")},
		} {
			got := a.call(t, read.who, http.MethodGet, read.path, nil)
			if got.status != http.StatusOK || strings.Contains(string(got.body), zone) != want {
				t.Errorf("%s, %s: status %d, want the zone %t: %s", when, name, got.status, want, got.body)
			}
		}
	}
	shown("at first", true)

	off := a.settles(t, bob, object{"showLocalTime": false})
	if off.ShowLocalTime == nil || *off.ShowLocalTime || off.Etag == account.Etag || off.TimeZone == nil || *off.TimeZone != zone {
		t.Fatalf("switched off, the account is %+v", off)
	}
	shown("switched off", false)
	if same := a.settles(t, bob, object{"showLocalTime": false}); same.Etag != off.Etag {
		t.Errorf("a change without effect moved the etag from %s to %s", off.Etag, same.Etag)
	}
	// Another field leaves the switch alone, and the answer to a change of the membership holds no zone either.
	if kept := a.settles(t, bob, object{"name": "Robert"}); kept.ShowLocalTime == nil || *kept.ShowLocalTime {
		t.Errorf("another field moved the switch to %v", kept.ShowLocalTime)
	}
	if got := a.describes(t, bob, acme, inAcme, object{"title": "Design"}); got.TimeZone != nil {
		t.Errorf("the answer to a change holds the zone %q", *got.TimeZone)
	}
	a.settles(t, bob, object{"showLocalTime": true})
	shown("switched on again", true)

	// Somebody who is not active is not there to be reached.
	a.describes(t, ada, acme, inAcme, object{"status": "deactivated"})
	if got := a.member(t, ada, acme, inAcme); got.TimeZone != nil || got.Title == nil {
		t.Errorf("deactivated, the member is shown as %q", cardOf(got))
	}
}

// Once the deletion of an account has begun, a member is a name, also while the job has yet to take it out of the space.
func TestAnAccountBeingDeletedLeavesTheProfileCard(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member").Id
	a.settles(t, bob, object{"timeZone": "UTC"})
	a.describes(t, bob, acme, bobMember, object{"title": "Design", "phone": "1", "displayName": "Bobby"})
	if got := cardOf(a.member(t, ada, acme, bobMember)); got != "Bob | Design | 1 | UTC" {
		t.Errorf("before, the member is shown as %q", got)
	}

	if got := a.deleteAccount(t, bob, bob.email); got.status != http.StatusNoContent {
		t.Fatalf("delete the account: status %d, body %q", got.status, got.body)
	}
	if kept := a.count(t, "select count(*) from memberships where id = $1 and status = 'active' and title = 'Design'", bobMember); kept != 1 {
		t.Fatal("the job has already run: the test asks for nothing")
	}
	listed := into[openapi.MemberList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/members"), nil), http.StatusOK)
	for _, got := range append(listed.Items, a.member(t, ada, acme, bobMember)) {
		if got.Id == bobMember && (got.Name != "Bobby" || cardOf(got) != "- | - | - | -") {
			t.Errorf("being deleted, the member is shown as %q: %q", got.Name, cardOf(got))
		}
	}
	for _, member := range exported[openapi.SpaceExport](t, a, ada, spacePath(acme, "/export"), "nacho-acme").Members {
		if member.Id == bobMember && member.Title+member.Phone != "" {
			t.Errorf("being deleted, the member says %q and %q in the export", member.Title, member.Phone)
		}
	}
}

// Only the member writes them; owners and admins do not either. The other tabs of the account hear of a change, once,
// and nobody else does.
func TestNobodySetsTheTitleOfSomebodyElse(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member").Id
	a.join(t, ada, acme, cy, "admin")
	before := a.fingerprint(t)
	for _, attempt := range []struct {
		name   string
		who    *person
		member uuid.UUID
	}{
		{"a member for the owner", bob, acme.Membership.MemberId},
		{"the owner for a member", ada, bobMember},
		{"an admin for a member", cy, bobMember},
	} {
		// The empty one is what is stored: the right is asked all the same.
		for _, change := range []object{{"title": "Boss"}, {"phone": "1"}, {"title": ""}, {"phone": ""}} {
			got := a.call(t, attempt.who, http.MethodPatch, memberPath(acme, attempt.member), change)
			if !got.failed(t, http.StatusForbidden, "forbidden") {
				t.Errorf("%s (%v): status %d, body %q", attempt.name, change, got.status, got.body)
			}
		}
	}
	if after := a.fingerprint(t); after != before {
		t.Error("refused requests changed something in the database")
	}

	l := a.startRealtime(t)
	adaTab, bobTab := l.open(t, ada), l.open(t, bob)
	a.describes(t, bob, acme, bobMember, object{"title": "Design", "phone": "1"})
	bobTab.hears(t, "memberships.changed")
	a.describes(t, bob, acme, bobMember, object{"title": "Design", "phone": "1"})
	l.quiet(t, adaTab, bobTab)
}

func TestTitleAndPhoneAreLinesOfText(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	path := memberPath(acme, acme.Membership.MemberId)
	for name, test := range map[string]struct {
		body   object
		fields []string
	}{
		"a title that is too long":  {object{"title": strings.Repeat("ä", 101)}, []string{"title: too_long"}},
		"a number that is too long": {object{"phone": strings.Repeat("1", 41)}, []string{"phone: too_long"}},
		"two lines":                 {object{"title": "Design\nApollo"}, []string{"title: invalid"}},
		"something nobody sees":     {object{"title": "De\u202esign", "phone": "1\u200b2"}, []string{"title: invalid", "phone: invalid"}},
	} {
		got := a.call(t, ada, http.MethodPatch, path, test.body)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), test.fields) {
			t.Errorf("%s: status %d, fields %v, want %v", name, got.status, got.fields(t), test.fields)
		}
	}
	longest := a.describes(t, ada, acme, acme.Membership.MemberId, object{"title": strings.Repeat("ä", 100), "phone": strings.Repeat("1", 40)})
	if longest.Title == nil || longest.Phone == nil {
		t.Errorf("the longest ones are shown as %q", cardOf(longest))
	}
}

// Title and phone number belong to the membership: being deactivated keeps them, and they are gone once it ends,
// however it ends. Of a former member the name is left.
func TestTitleAndPhoneGoWithTheMembership(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan")
	acme := a.space(t, ada, "acme")
	members := map[*person]uuid.UUID{}
	for _, who := range []*person{bob, cy, dan} {
		members[who] = a.join(t, ada, acme, who, "member").Id
		a.settles(t, who, object{"timeZone": "UTC"})
		a.describes(t, who, acme, members[who], object{"title": "Design", "phone": "1", "displayName": "D"})
	}

	a.describes(t, ada, acme, members[bob], object{"status": "deactivated"})
	if got := cardOf(a.member(t, ada, acme, members[bob])); got != "Bob | Design | 1 | -" {
		t.Errorf("deactivated, the member is shown as %q", got)
	}
	a.describes(t, ada, acme, members[bob], object{"status": "active"})
	if got := cardOf(a.member(t, ada, acme, members[bob])); got != "Bob | Design | 1 | UTC" {
		t.Errorf("back again, the member is shown as %q", got)
	}

	if got := a.call(t, bob, http.MethodDelete, memberPath(acme, members[bob]), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, members[cy]), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	if got := a.deleteAccount(t, dan, dan.email); got.status != http.StatusNoContent {
		t.Fatalf("delete the account: status %d, body %q", got.status, got.body)
	}
	if err := a.finishDeletion(t, dan); err != nil {
		t.Fatalf("finish the deletion: %v", err)
	}
	for who, member := range members {
		if got := a.member(t, ada, acme, member); cardOf(got) != "- | - | - | -" || got.Status != openapi.MemberStatusRemoved {
			t.Errorf("%s, who is gone, is shown as %q", who.name, cardOf(got))
		}
	}
	if left := a.count(t, `select count(*) from memberships where space_id = $1 and (title <> '' or phone <> '')`, acme.Id); left != 0 {
		t.Errorf("%d memberships that ended keep a title or a phone number", left)
	}
	// A pod of a release that does not know the two leaves them behind.
	a.sql(t, "update memberships set title = 'Old', phone = '2' where space_id = $1 and status = 'removed'", acme.Id)
	if got := cardOf(a.member(t, ada, acme, members[bob])); got != "- | - | - | -" {
		t.Errorf("taken out by such a pod, the member is shown as %q", got)
	}
	for _, member := range exported[openapi.SpaceExport](t, a, ada, spacePath(acme, "/export"), "nacho-acme").Members {
		if member.Title+member.Phone != "" {
			t.Errorf("a former member says %q and %q in the export", member.Title, member.Phone)
		}
	}
	if again := a.join(t, ada, acme, bob, "member"); again.Title != nil || again.Phone != nil {
		t.Errorf("back through an invitation, the member is shown as %q", cardOf(again))
	}
}

// A member of another space does not exist, to read or to write.
func TestTheProfileCardIsClosedToOtherSpaces(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, eve := a.person(t, "ada"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	a.settles(t, ada, object{"timeZone": "Asia/Tokyo"})
	a.describes(t, ada, acme, acme.Membership.MemberId, object{"title": "Secret work", "phone": "555 0199"})
	before := a.fingerprint(t)
	for _, attempt := range []struct {
		method string
		path   string
		body   any
	}{
		{http.MethodGet, memberPath(acme, acme.Membership.MemberId), nil},
		{http.MethodGet, memberPath(globex, acme.Membership.MemberId), nil},
		{http.MethodGet, spacePath(acme, "/members"), nil},
		{http.MethodPatch, memberPath(acme, acme.Membership.MemberId), object{"title": "Mine"}},
		{http.MethodPatch, memberPath(acme, globex.Membership.MemberId), object{"phone": "1"}},
		{http.MethodPatch, memberPath(globex, acme.Membership.MemberId), object{"title": "Mine"}},
	} {
		if got := a.call(t, eve, attempt.method, attempt.path, attempt.body); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s %s: status %d, body %q", attempt.method, attempt.path, got.status, got.body)
		}
	}
	if after := a.fingerprint(t); after != before {
		t.Error("requests from another space changed something in the database")
	}
}

// Whoever stands for somebody of another space carries what the shared channel does, name and picture: nothing of what
// the person says about themselves at home, nor their time zone. A bot has nothing of it either.
func TestSomebodyOfAnotherSpaceAndABotHaveNoDetails(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	a.settles(t, s.tim, object{"timeZone": "Asia/Tokyo"})
	a.describes(t, s.tim, s.globex, s.timMember, object{"title": "Globex design", "phone": "555 0111"})
	var tim openapi.MemberRef
	eventually(t, "tim's stand-in in acme", func() bool {
		found := false
		tim, found = a.standIn(t, s.ada, s.acme, s.launch.Id, "Tim")
		return found
	})
	deploy := a.bot(t, s.ada, s.acme, "Deploy")
	for name, member := range map[string]uuid.UUID{"the stand-in": tim.Id, "the bot": deploy.Id} {
		if got := cardOf(a.member(t, s.mia, s.acme, member)); got != "- | - | - | -" {
			t.Errorf("%s is shown as %q", name, got)
		}
		// Nobody writes it for them.
		if got := a.call(t, s.ada, http.MethodPatch, memberPath(s.acme, member), object{"title": "Mine"}); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("a title for %s: status %d, body %q", name, got.status, got.body)
		}
	}
	list := string(a.call(t, s.mia, http.MethodGet, spacePath(s.acme, "/members"), nil).body)
	for _, hidden := range []string{"Globex design", "555 0111", "Asia/Tokyo"} {
		if strings.Contains(list, hidden) {
			t.Errorf("the list of acme says %q: %s", hidden, list)
		}
	}
}
