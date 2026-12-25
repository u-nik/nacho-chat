//go:build integration

package api_test

import (
	"context"
	"encoding/json"
	"image/color"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func (a *app) offered(t *testing.T, who *person) []openapi.AccountInvitation {
	t.Helper()
	return into[openapi.AccountInvitationList](t, a.call(t, who, http.MethodGet, "/api/v1/account/invitations", nil), http.StatusOK).Items
}

func (a *app) goes(t *testing.T, by *person, space openapi.Space, member uuid.UUID) {
	t.Helper()
	if got := a.call(t, by, http.MethodDelete, memberPath(space, member), nil); got.status != http.StatusNoContent {
		t.Fatalf("%s ends the membership: status %d, body %q", by.name, got.status, got.body)
	}
}

// staysOut checks that a link neither shows its space to who nor brings them back into it, and that nothing says
// which space it is.
func (a *app) staysOut(t *testing.T, what string, who *person, space openapi.Space, token string) {
	t.Helper()
	for method, path := range map[string]string{http.MethodGet: "/api/v1/invitations/" + token, http.MethodPut: acceptance(token)} {
		if got := a.call(t, who, method, path, nil); !got.failed(t, http.StatusForbidden, "membership_ended") || strings.Contains(string(got.body), space.Name) {
			t.Errorf("%s: %s: status %d, body %q, want 403 membership_ended without the space", what, method, got.status, got.body)
		}
	}
	if got := a.call(t, who, http.MethodGet, "/api/v1/invitations/"+token+"/icon", nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("%s: the picture of the space: status %d, body %q, want 404 not_found", what, got.status, got.body)
	}
	if got := a.spaces(t, who); slices.Contains(slugs(got), space.Slug) {
		t.Errorf("%s: the space is in the list again", what)
	}
}

// docs/specification.md 3.4: whoever was removed or left comes back only through an invitation made after that, by
// link or by e-mail, whoever made the older one. The end in one space means nothing for another.
func TestWhoWentComesBackOnlyThroughANewerInvitation(t *testing.T) {
	t.Parallel()
	for name, ends := range map[string]func(ada, bob *person) *person{
		"removed": func(ada, _ *person) *person { return ada },
		"left":    func(_, bob *person) *person { return bob },
	} {
		t.Run(name, func(t *testing.T) {
			a := newApp(t)
			ada, bob, dan, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "dan"), a.person(t, "eve")
			acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
			into[openapi.Space](t, a.setPicture(t, ada, spacePath(acme, "/icon"), asPNG(t, plain(48, 48, color.NRGBA{B: 200, A: 255}))), http.StatusOK)
			bobMember := a.join(t, ada, acme, bob, "admin").Id

			older, olderToken := a.link(t, ada, acme, nil)
			_, ownToken := a.link(t, bob, acme, nil)
			_, globexToken := a.link(t, eve, globex, nil)
			toBob := a.invite(t, ada, acme, bob.email)
			a.goes(t, ends(ada, bob), acme, bobMember)

			a.staysOut(t, "an older link", bob, acme, olderToken)
			a.staysOut(t, "a link of their own", bob, acme, ownToken)
			if got := a.offered(t, bob); len(got) != 0 {
				t.Errorf("an older invitation by e-mail is offered: %+v", got)
			}
			if got := a.acceptAsAccount(t, bob, toBob.Id); !got.failed(t, http.StatusForbidden, "membership_ended") {
				t.Errorf("accept an older invitation by e-mail: status %d, body %q", got.status, got.body)
			}
			if got := a.call(t, bob, http.MethodGet, "/api/v1/account/invitations/"+toBob.Id.String()+"/icon", nil); !got.failed(t, http.StatusNotFound, "not_found") {
				t.Errorf("the picture behind an older invitation by e-mail: status %d, body %q", got.status, got.body)
			}
			if got := a.member(t, ada, acme, bobMember); got.Status != openapi.MemberStatusRemoved {
				t.Errorf("after trying, bob is %s", got.Status)
			}
			if n := a.count(t, "select count(*) from invitations where space_id = $1 and id in ($2, $3) and uses > 0", acme.Id, older.Id, toBob.Id); n != 0 {
				t.Errorf("%d refused invitations count as used", n)
			}

			// The same link is as good as before for somebody who never was a member, and a link of another space
			// from before the end for bob.
			if got := a.call(t, dan, http.MethodPut, acceptance(olderToken), nil); got.status != http.StatusCreated {
				t.Errorf("the older link for somebody else: status %d, body %q", got.status, got.body)
			}
			if got := a.call(t, bob, http.MethodPut, acceptance(globexToken), nil); got.status != http.StatusCreated {
				t.Errorf("a link into another space: status %d, body %q", got.status, got.body)
			}

			// Sent again, the invitation by e-mail counts from then on.
			if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/invitations/", toBob.Id.String(), "/deliveries"), nil); got.status != http.StatusOK {
				t.Fatalf("send again: status %d, body %q", got.status, got.body)
			}
			if got := a.offered(t, bob); len(got) != 1 || got[0].Id != toBob.Id {
				t.Errorf("the renewed invitation is not offered: %+v", got)
			}
			back := into[openapi.InvitationAcceptance](t, a.acceptAsAccount(t, bob, toBob.Id), http.StatusCreated)
			if back.Member.Id != bobMember || back.Member.Role != openapi.RoleMember {
				t.Errorf("came back as %+v, want the member %s", back.Member, bobMember)
			}
			if n := a.count(t, "select count(*) from memberships where id = $1 and ended_at is null", bobMember); n != 1 {
				t.Error("the end of the membership is still noted after the return")
			}
			// For a member, the older link leads into the space like any other.
			if got := a.call(t, bob, http.MethodPut, acceptance(olderToken), nil); got.status != http.StatusOK {
				t.Errorf("the older link for a member: status %d, body %q", got.status, got.body)
			}

			// Gone once more: what brought bob back is older now. Inviting the address again brings a newer one,
			// and so does a new link.
			again := a.invite(t, ada, acme, bob.email)
			a.goes(t, ends(ada, bob), acme, bobMember)
			a.staysOut(t, "an older link after the second end", bob, acme, olderToken)
			if got := a.invite(t, ada, acme, bob.email); got.Id != again.Id {
				t.Fatalf("inviting again made the invitation %s, want %s renewed", got.Id, again.Id)
			}
			if got := a.offered(t, bob); len(got) != 1 || got[0].Id != again.Id {
				t.Errorf("the invitation renewed by inviting again is not offered: %+v", got)
			}
			_, newerToken := a.link(t, ada, acme, nil)
			if got := into[openapi.InvitationPreview](t, a.call(t, bob, http.MethodGet, "/api/v1/invitations/"+newerToken, nil), http.StatusOK); got.AlreadyMember || got.Space.Name != acme.Name {
				t.Errorf("preview of a newer link = %+v", got)
			}
			if got := a.call(t, bob, http.MethodPut, acceptance(newerToken), nil); got.status != http.StatusCreated {
				t.Errorf("a newer link: status %d, body %q", got.status, got.body)
			}
		})
	}
}

// During a rollout a pod of the previous release ends memberships without noting when: updated_at is the end then,
// also where an older end is still noted because such a pod brought the member back.
func TestAnEndByThePreviousReleaseCountsAsWell(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member").Id
	for what, noted := range map[string]string{"nothing noted": "null", "an older end noted": "now() - interval '1 day'"} {
		_, older := a.link(t, ada, acme, nil)
		a.sql(t, "update memberships set status = 'removed', updated_at = now(), ended_at = "+noted+" where id = $1", bobMember)
		a.staysOut(t, what, bob, acme, older)
		_, newer := a.link(t, ada, acme, nil)
		if got := a.call(t, bob, http.MethodPut, acceptance(newer), nil); got.status != http.StatusCreated {
			t.Errorf("%s: a newer link: status %d, body %q", what, got.status, got.body)
		}
	}
}

// A removal waits for its turn in the space. An invitation that somebody makes meanwhile is older than the end, even
// though the removal began first.
func TestAnInvitationMadeWhileARemovalWaitsIsOlderThanTheEnd(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member").Id
	link, token := a.link(t, ada, acme, nil)

	ctx := context.Background()
	tx, err := a.database.Owner(t).Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, "select 1 from spaces where id = $1 for update", acme.Id); err != nil {
		t.Fatal(err)
	}
	pid := tx.Conn().PgConn().PID()
	removed := make(chan answer, 1)
	go func() { removed <- a.call(t, ada, http.MethodDelete, memberPath(acme, bobMember), nil) }()
	eventually(t, "the removal to wait for the space", func() bool {
		return a.count(t, "select count(*) from pg_locks where not granted and $1 = any (pg_blocking_pids(pid))", pid) > 0
	})
	// The link stands for one that whoever holds the space makes now.
	if _, err := tx.Exec(ctx, "update invitations set created_at = clock_timestamp() where id = $1", link.Id); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if got := <-removed; got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	a.staysOut(t, "a link made while the removal waited", bob, acme, token)
}

// The other way round: a link made and an invitation renewed by requests that waited for the removal are from after the
// end, although their transactions began before it.
func TestAnInvitationThatWaitsForARemovalIsNewerThanTheEnd(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member").Id
	cyMember := a.join(t, ada, acme, cy, "member").Id
	toBob := a.invite(t, ada, acme, bob.email)

	ctx := context.Background()
	tx, err := a.database.Owner(t).Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, "select 1 from spaces where id = $1 for update", acme.Id); err != nil {
		t.Fatal(err)
	}
	// Both removals wait for the space first, and only then whoever invites: PostgreSQL serves them in that order.
	var waiting int
	send := func(method, path string, body any) chan answer {
		got := make(chan answer, 1)
		go func() { got <- a.call(t, ada, method, path, body) }()
		waiting++
		eventually(t, path+" to wait for the space", func() bool {
			return a.count(t, "select count(distinct pid) from pg_locks join pg_stat_activity using (pid) where not granted and datname = current_database()") == waiting
		})
		return got
	}
	removals := []chan answer{
		send(http.MethodDelete, memberPath(acme, bobMember), nil),
		send(http.MethodDelete, memberPath(acme, cyMember), nil),
	}
	renewed := send(http.MethodPost, spacePath(acme, "/invitations/", toBob.Id.String(), "/deliveries"), nil)
	created := send(http.MethodPost, spacePath(acme, "/invitations"), object{"kind": "link"})
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	for _, removal := range removals {
		if got := <-removal; got.status != http.StatusNoContent {
			t.Fatalf("remove: status %d, body %q", got.status, got.body)
		}
	}
	into[openapi.Invitation](t, <-renewed, http.StatusOK)
	link := into[openapi.Invitation](t, <-created, http.StatusCreated)
	if got := into[openapi.InvitationAcceptance](t, a.acceptAsAccount(t, bob, toBob.Id), http.StatusCreated).Member; got.Id != bobMember {
		t.Errorf("the renewed invitation makes bob the member %s, want %s", got.Id, bobMember)
	}
	token := strings.TrimPrefix(*link.Url, a.origin+"/invitations/")
	if got := into[openapi.InvitationAcceptance](t, a.call(t, cy, http.MethodPut, acceptance(token), nil), http.StatusCreated).Member; got.Id != cyMember {
		t.Errorf("the link makes cy the member %s, want %s", got.Id, cyMember)
	}
}

// The end date of a guest deactivates them and opens no way back of its own: no invitation helps a deactivated
// member, and once they are removed the rule for everybody applies.
func TestTheEndDateOfAGuestOpensNoWayBack(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, gil := a.person(t, "ada"), a.person(t, "gil")
	acme := a.space(t, ada, "acme")
	lobby := a.channel(t, ada, acme, "lobby", nil)
	first := into[openapi.Invitation](t, a.inviteGuest(t, ada, acme, gil.email, []uuid.UUID{lobby.Id}, object{"guestUntil": time.Now().Add(time.Hour)}), http.StatusCreated)
	gilMember := into[openapi.InvitationAcceptance](t, a.acceptAsAccount(t, gil, first.Id), http.StatusCreated).Member.Id
	_, older := a.link(t, ada, acme, nil)
	a.sql(t, "update memberships set guest_until = now() - interval '1 minute' where id = $1", gilMember)
	a.expireGuests(t)

	_, newer := a.link(t, ada, acme, nil)
	for what, token := range map[string]string{"older": older, "newer": newer} {
		if got := a.call(t, gil, http.MethodPut, acceptance(token), nil); !got.failed(t, http.StatusForbidden, "member_deactivated") {
			t.Errorf("a link %s than the end date: status %d, body %q", what, got.status, got.body)
		}
	}
	a.goes(t, ada, acme, gilMember)
	a.staysOut(t, "a link from before the end date", gil, acme, older)
	a.staysOut(t, "a link from before the removal", gil, acme, newer)
	invitation := into[openapi.Invitation](t, a.inviteGuest(t, ada, acme, gil.email, []uuid.UUID{lobby.Id}, nil), http.StatusCreated)
	if got := into[openapi.InvitationAcceptance](t, a.acceptAsAccount(t, gil, invitation.Id), http.StatusCreated).Member; got.Id != gilMember || got.Role != openapi.RoleGuest {
		t.Errorf("came back as %+v, want the guest %s", got, gilMember)
	}
}

// Whoever removes a member learns how many open invitations that member created and can revoke them along with it, all
// or nothing, each on record like one revoked by hand (docs/specification.md 3.4).
func TestRemovingAMemberCanRevokeWhatTheyInvited(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan, fay, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan"), a.person(t, "fay"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	adaMember := acme.Membership.MemberId
	bobMember := a.join(t, ada, acme, bob, "admin").Id
	cyMember := a.join(t, ada, acme, cy, "member").Id
	a.join(t, eve, globex, bob, "admin")

	first, firstToken := a.link(t, bob, acme, nil)
	second, _ := a.link(t, bob, acme, object{"maxUses": 5})
	toFay := a.invite(t, bob, acme, fay.email)
	// What is over already does not count: used up, revoked, run out.
	a.join(t, bob, acme, dan, "member")
	revoked, _ := a.link(t, bob, acme, nil)
	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/invitations/", revoked.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("revoke: status %d, body %q", got.status, got.body)
	}
	expired, _ := a.link(t, bob, acme, nil)
	a.sql(t, "update invitations set expires_at = now() - interval '1 second' where id = $1", expired.Id)
	// Nor does what others made, what somebody else sent again, and what bob made in another space.
	ofAda, _ := a.link(t, ada, acme, nil)
	toGus := a.invite(t, bob, acme, "gus@example.com")
	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/invitations/", toGus.Id.String(), "/deliveries"), nil); got.status != http.StatusOK {
		t.Fatalf("send again: status %d, body %q", got.status, got.body)
	}
	inGlobex, _ := a.link(t, bob, globex, nil)

	want := []uuid.UUID{first.Id, second.Id, toFay.Id}
	for name, reader := range map[string]struct {
		who    *person
		member uuid.UUID
		count  *int
	}{
		"the owner":                   {ada, bobMember, new(3)},
		"the admin themselves":        {bob, bobMember, new(3)},
		"a member of another":         {cy, bobMember, nil},
		"an admin of an owner":        {bob, adaMember, nil},
		"a member who may not invite": {cy, cyMember, nil},
		"the owner of a plain member": {ada, cyMember, new(0)},
	} {
		got := a.member(t, reader.who, acme, reader.member).OpenInvitations
		if (got == nil) != (reader.count == nil) || (got != nil && *got != *reader.count) {
			t.Errorf("%s reads %v open invitations, want %v", name, got, reader.count)
		}
	}
	var list struct {
		Items []map[string]json.RawMessage `json:"items"`
	}
	if err := json.Unmarshal(a.call(t, ada, http.MethodGet, spacePath(acme, "/members"), nil).body, &list); err != nil {
		t.Fatal(err)
	}
	for _, item := range list.Items {
		if _, ok := item["openInvitations"]; ok {
			t.Errorf("the member list carries the number: %s", item["id"])
		}
	}

	open := func(space openapi.Space, who *person) []uuid.UUID {
		t.Helper()
		var ids []uuid.UUID
		for _, invitation := range a.invitations(t, who, space) {
			ids = append(ids, invitation.Id)
		}
		slices.SortFunc(ids, func(x, y uuid.UUID) int { return slices.Compare(x[:], y[:]) })
		return ids
	}
	before := open(acme, ada)
	if len(before) != 5 {
		t.Fatalf("%d open invitations, want 5", len(before))
	}
	// Refused, nothing happens: a member who may not revoke invitations, not even on leaving, an owner of another
	// space, a value that is none.
	for name, attempt := range map[string]struct {
		who    *person
		member uuid.UUID
		value  string
		status int
		code   string
	}{
		"a member removes an admin":        {cy, bobMember, "true", http.StatusForbidden, "forbidden"},
		"a member who may not invite goes": {cy, cyMember, "true", http.StatusForbidden, "forbidden"},
		"an owner of another space":        {eve, bobMember, "true", http.StatusNotFound, "not_found"},
		"neither true nor false":           {ada, bobMember, "maybe", http.StatusBadRequest, "invalid_request"},
	} {
		got := a.call(t, attempt.who, http.MethodDelete, memberPath(acme, attempt.member)+"?revokeInvitations="+attempt.value, nil)
		if !got.failed(t, attempt.status, attempt.code) {
			t.Errorf("%s: status %d, body %q, want %d %s", name, got.status, got.body, attempt.status, attempt.code)
		}
		if member := a.member(t, ada, acme, attempt.member); member.Status != openapi.MemberStatusActive {
			t.Fatalf("%s: refused, but the member is %s", name, member.Status)
		}
	}
	if got := open(acme, ada); !slices.Equal(got, before) {
		t.Fatalf("refused, but the open invitations are %v, were %v", got, before)
	}
	if got := a.offered(t, fay); len(got) != 1 {
		t.Fatalf("fay is offered %+v, want the invitation of bob", got)
	}

	l := a.startRealtime(t)
	adaTab, fayTab := l.open(t, ada), l.open(t, fay)
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, bobMember)+"?revokeInvitations=true", nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	for _, id := range open(acme, ada) {
		if slices.Contains(want, id) || !slices.Contains([]uuid.UUID{ofAda.Id, toGus.Id}, id) {
			t.Errorf("still open: %s", id)
		}
	}
	if got := open(globex, eve); !slices.Contains(got, inGlobex.Id) {
		t.Errorf("open invitations of the other space: %v, want the link %s of bob among them", got, inGlobex.Id)
	}
	if got := a.offered(t, fay); len(got) != 0 {
		t.Errorf("fay is still offered %+v", got)
	}
	if got := a.call(t, eve, http.MethodPut, acceptance(firstToken), nil); !got.failed(t, http.StatusGone, "invitation_gone") {
		t.Errorf("a link of the removed member: status %d, body %q", got.status, got.body)
	}
	for _, id := range want {
		n := a.count(t, `select count(*) from audit_events where space_id = $1 and action = 'invitation.revoked' and target_type = 'invitation'
			and target_id = $2 and actor_id = $3 and data = '{}'`, acme.Id, id, adaMember)
		if n != 1 {
			t.Errorf("%d audit entries for revoking %s, want 1", n, id)
		}
	}
	if n := a.count(t, "select count(*) from audit_events where space_id = $1 and action = 'invitation.revoked'", acme.Id); n != 4 {
		t.Errorf("%d audit entries for revoked invitations, want 4: three with the removal and the one by hand", n)
	}
	// Whoever sees the invitations hears of it once, and so does the account one of them went to.
	if got := adaTab.awaits(t, "invitations.changed"); got.SpaceID != acme.Id {
		t.Errorf("ada heard of the invitations of space %s", got.SpaceID)
	}
	fayTab.hearsInvitations(t, uuid.Nil)
	l.quiet(t, fayTab)

	// A removed member has none to show, and without the wish the invitations stay.
	if got := a.member(t, ada, acme, bobMember).OpenInvitations; got != nil {
		t.Errorf("a removed member carries %d open invitations", *got)
	}
	bobMember = a.join(t, ada, acme, bob, "admin").Id
	kept, _ := a.link(t, bob, acme, nil)
	a.goes(t, ada, acme, bobMember)
	if got := open(acme, ada); !slices.Contains(got, kept.Id) {
		t.Errorf("removing without the wish revoked the link %s: %v", kept.Id, got)
	}
}
