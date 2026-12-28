//go:build integration

package api_test

import (
	"encoding/base64"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail"
)

func memberPath(space openapi.Space, member uuid.UUID) string {
	return spacePath(space, "/members/", member.String())
}

func (a *app) member(t *testing.T, who *person, space openapi.Space, member uuid.UUID) openapi.Member {
	t.Helper()
	return into[openapi.Member](t, a.call(t, who, http.MethodGet, memberPath(space, member), nil), http.StatusOK)
}

// members reads the whole list, one entry per page, and so walks every cursor.
func (a *app) members(t *testing.T, who *person, space openapi.Space) []openapi.Member {
	t.Helper()
	var all []openapi.Member
	path := spacePath(space, "/members?limit=1")
	for range 100 {
		list := into[openapi.MemberList](t, a.call(t, who, http.MethodGet, path, nil), http.StatusOK)
		if len(list.Items) > 1 {
			t.Fatalf("a page of one holds %d members", len(list.Items))
		}
		all = append(all, list.Items...)
		if list.NextCursor == nil {
			return all
		}
		path = spacePath(space, "/members?limit=1&cursor=", *list.NextCursor)
	}
	t.Fatal("the list of members does not end")
	return nil
}

func names(members []openapi.Member) []string {
	found := []string{}
	for _, member := range members {
		found = append(found, member.Name)
	}
	return found
}

func TestMembersAreListedByNameInPages(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, dan, bob, cy := a.person(t, "ada"), a.person(t, "dan"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, dan, "member")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "admin")

	if got := names(a.members(t, cy, acme)); !slices.Equal(got, []string{"Ada", "Bob", "Cy", "Dan"}) {
		t.Errorf("members in pages of one = %v", got)
	}
	whole := into[openapi.MemberList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/members"), nil), http.StatusOK)
	if len(whole.Items) != 4 || whole.NextCursor != nil {
		t.Errorf("list without a limit: %d members, next cursor %v", len(whole.Items), whole.NextCursor)
	}

	// The name in the space decides, and upper and lower case do not.
	renamed := a.call(t, bob, http.MethodPatch, memberPath(acme, bobMember.Id), object{"displayName": "zoe"})
	if got := into[openapi.Member](t, renamed, http.StatusOK); got.Name != "zoe" || got.DisplayName != "zoe" {
		t.Fatalf("member after choosing a name = %+v", got)
	}
	if got := names(a.members(t, ada, acme)); !slices.Equal(got, []string{"Ada", "Cy", "Dan", "zoe"}) {
		t.Errorf("members after the rename = %v", got)
	}

	// Deactivated members stay in the list, removed ones leave it.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember.Id), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, cyMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	listed := a.members(t, ada, acme)
	if got := names(listed); !slices.Equal(got, []string{"Ada", "Dan", "zoe"}) {
		t.Errorf("members after one was deactivated and one removed = %v", got)
	}
	if listed[2].Status != openapi.MemberStatusDeactivated {
		t.Errorf("the deactivated member is listed as %s", listed[2].Status)
	}

	nul := base64.RawURLEncoding.EncodeToString([]byte(`{"n":"a\u0000b","i":"00000000-0000-0000-0000-000000000000"}`))
	for name, attempt := range map[string]struct{ query, field string }{
		"limit of zero":             {"limit=0", "limit: invalid"},
		"limit above the maximum":   {"limit=101", "limit: invalid"},
		"cursor nobody handed out":  {"cursor=AAAA", "cursor: invalid"},
		"cursor that is not base64": {"cursor=%25%25", "cursor: invalid"},
		"cursor with a zero byte":   {"cursor=" + nul, "cursor: invalid"},
	} {
		got := a.call(t, ada, http.MethodGet, spacePath(acme, "/members?", attempt.query), nil)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{attempt.field}) {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	if got := a.call(t, ada, http.MethodGet, spacePath(acme, "/members?limit=many"), nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("limit that is no number: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodGet, spacePath(acme, "/members?bots=some"), nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("bots neither true nor false: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodGet, spacePath(acme, "/members?limit=100"), nil); got.status != http.StatusOK {
		t.Errorf("limit at the maximum: status %d, body %q", got.status, got.body)
	}
}

// The pickers ask the server for whom they may offer: active members, and for a channel those not in it yet.
func TestThePickersFindWhomTheyMayOffer(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	a.join(t, ada, acme, dan, "member")
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	if got := a.call(t, ada, http.MethodPut, conversationPath(acme, secret.Id, "/members/", bobMember.Id.String()), nil); got.status != http.StatusCreated || into[openapi.ConversationMember](t, got, http.StatusCreated).Role != openapi.RoleMember {
		t.Fatalf("add bob: status %d, body %q", got.status, got.body)
	}
	open := a.channel(t, ada, acme, "open", nil)
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, cyMember.Id), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d, body %q", got.status, got.body)
	}

	list := func(who *person, query string) []string {
		t.Helper()
		return names(into[openapi.MemberList](t, a.call(t, who, http.MethodGet, spacePath(acme, "/members?", query), nil), http.StatusOK).Items)
	}
	for query, want := range map[string][]string{
		"status=active":                                    {"Ada", "Bob", "Dan"},
		"status=deactivated":                               {"Cy"},
		"outside=" + secret.Id.String():                    {"Cy", "Dan"},
		"outside=" + secret.Id.String() + "&status=active": {"Dan"},
		"outside=" + secret.Id.String() + "&query=D":       {"Dan"},
		"outside=" + open.Id.String() + "&status=active":   {"Bob", "Dan"},
		"inside=" + secret.Id.String():                     {"Ada", "Bob"},
		"inside=" + secret.Id.String() + "&query=B":        {"Bob"},
		"inside=" + open.Id.String() + "&status=active":    {"Ada"},
	} {
		if got := list(ada, query); !slices.Equal(got, want) {
			t.Errorf("%s = %v, want %v", query, got, want)
		}
	}
	// The members of a channel carry their role in the space: its list needs not the one of the space.
	inSecret := into[openapi.ConversationMemberList](t, a.call(t, ada, http.MethodGet, conversationPath(acme, secret.Id, "/members"), nil), http.StatusOK)
	roles := map[string]openapi.Role{}
	for _, entry := range inSecret.Items {
		roles[entry.Member.Name] = entry.Role
	}
	if len(roles) != 2 || roles["Ada"] != openapi.RoleOwner || roles["Bob"] != openapi.RoleMember {
		t.Errorf("roles in the channel = %v", roles)
	}
	// A public channel shows everybody in the space who is not in it; a private one only its members.
	if got := list(dan, "outside="+open.Id.String()+"&status=active"); !slices.Equal(got, []string{"Bob", "Dan"}) {
		t.Errorf("dan outside the open channel = %v", got)
	}
	for name, attempt := range map[string]struct {
		query  string
		status int
		code   string
	}{
		"private channel of others": {"outside=" + secret.Id.String(), http.StatusNotFound, "not_found"},
		"unknown conversation":      {"outside=" + uuid.NewString(), http.StatusNotFound, "not_found"},
		"not an id":                 {"outside=secret", http.StatusBadRequest, "invalid_request"},
		"members of a private one":  {"inside=" + secret.Id.String(), http.StatusNotFound, "not_found"},
		"members of an unknown one": {"inside=" + uuid.NewString(), http.StatusNotFound, "not_found"},
		"members of no id":          {"inside=secret", http.StatusBadRequest, "invalid_request"},
		"unknown status":            {"status=removed", http.StatusBadRequest, "invalid_request"},
	} {
		if got := a.call(t, dan, http.MethodGet, spacePath(acme, "/members?", attempt.query), nil); !got.failed(t, attempt.status, attempt.code) {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
}

// docs/specification.md 3.3: whoever shares a space with somebody sees their address there, as in a company's
// directory, also that of a deactivated member and of a guest. A guest sees only their own, a bot none (3.22),
// and a removed member and a deleted account have none. Nobody learns an address across spaces.
func TestMembersSeeTheAddressesOfTheirSpaceAndOfNoOther(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan")
	eve, gil, mia, zed := a.person(t, "eve"), a.person(t, "gil"), a.person(t, "mia"), a.person(t, "zed")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "admin")
	cyMember := a.join(t, ada, acme, cy, "member")
	danMember := a.join(t, ada, acme, dan, "member")
	eveMember := a.join(t, ada, acme, eve, "member")
	miaMember := a.join(t, ada, acme, mia, "member")
	lobby := a.channel(t, ada, acme, "lobby", nil)
	a.addTo(t, ada, acme, lobby.Id, cyMember.Id)
	invitation := into[openapi.Invitation](t, a.inviteGuest(t, ada, acme, gil.email, []uuid.UUID{lobby.Id}, object{"guestUntil": time.Now().Add(48 * time.Hour)}), http.StatusCreated)
	gilMember := into[openapi.InvitationAcceptance](t, a.acceptAsAccount(t, gil, invitation.Id), http.StatusCreated).Member
	deploy := a.bot(t, ada, acme, "Deploy")
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, eveMember.Id), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d, body %q", got.status, got.body)
	}
	// Zed shares no space with anybody in acme.
	globex := a.space(t, zed, "globex")

	emails := func(who *person) map[string]string {
		t.Helper()
		seen := map[string]string{}
		for _, member := range a.members(t, who, acme) {
			if member.Email != nil {
				seen[member.Name] = *member.Email
			}
		}
		return seen
	}
	all := map[string]string{"Ada": ada.email, "Bob": bob.email, "Cy": cy.email, "Dan": dan.email, "Eve": eve.email, "Gil": gil.email, "Mia": mia.email}
	for name, who := range map[string]*person{"owner": ada, "admin": bob, "member": cy} {
		if got := emails(who); fmt.Sprint(got) != fmt.Sprint(all) {
			t.Errorf("%s sees the addresses %v, want all of them", name, got)
		}
	}
	if got := a.member(t, cy, acme, danMember.Id); got.Email == nil || *got.Email != dan.email {
		t.Errorf("a member reads another member as %+v", got)
	}
	if got := a.member(t, cy, acme, eveMember.Id); got.Email == nil || *got.Email != eve.email || got.Status != openapi.MemberStatusDeactivated {
		t.Errorf("a member reads a deactivated member as %+v", got)
	}
	// The address of a guest is there for every member, the end of their membership only for those who manage
	// the space.
	if got := a.member(t, cy, acme, gilMember.Id); got.Email == nil || *got.Email != gil.email || got.GuestUntil != nil {
		t.Errorf("a member reads the guest as %+v", got)
	}
	if got := a.member(t, ada, acme, gilMember.Id); got.Email == nil || got.GuestUntil == nil {
		t.Errorf("the owner reads the guest as %+v", got)
	}
	if got := a.member(t, cy, acme, deploy.Id); got.Email != nil {
		t.Errorf("a member reads an address of the bot: %+v", got)
	}

	// A guest sees whom they share a conversation with, and only their own address.
	if got := emails(gil); fmt.Sprint(got) != fmt.Sprint(map[string]string{"Gil": gil.email}) {
		t.Errorf("the guest sees the addresses %v, want only their own", got)
	}
	if got := a.member(t, gil, acme, cyMember.Id); got.Email != nil || got.Name != "Cy" {
		t.Errorf("the guest reads a member as %+v", got)
	}

	// A token was given members:read for names and roles, not for addresses.
	token := a.token(t, ada, acme, deploy.Id, "members:read")
	listed := a.asBot(t, token.Secret, http.MethodGet, spacePath(acme, "/members?limit=100"), nil)
	if items := into[openapi.MemberList](t, listed, http.StatusOK).Items; len(items) != 8 {
		t.Errorf("the bot lists %d members, want 8", len(items))
	}
	read := a.asBot(t, token.Secret, http.MethodGet, memberPath(acme, danMember.Id), nil)
	if got := into[openapi.Member](t, read, http.StatusOK); got.Name != "Dan" {
		t.Errorf("the bot reads %+v", got)
	}
	for _, answer := range []answer{listed, read} {
		if strings.Contains(string(answer.body), "@example.com") {
			t.Errorf("the bot reads an address: %s", answer.body)
		}
	}

	// Once somebody is removed, the space has no business with their address any more.
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, danMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	// Nor once their account is deleted: from the moment the deletion begins, while the job has yet to take
	// them out of the space.
	if deleted := a.deleteAccount(t, mia, mia.email); deleted.status != http.StatusNoContent {
		t.Fatalf("delete the account: status %d, body %q", deleted.status, deleted.body)
	}
	if got := a.member(t, cy, acme, miaMember.Id); got.Email != nil || got.Status != openapi.MemberStatusActive {
		t.Errorf("a member reads the member whose deletion has begun as %+v", got)
	}
	if got := emails(ada); got["Mia"] != "" {
		t.Errorf("the owner lists the address %q of the member whose deletion has begun", got["Mia"])
	}
	if err := a.finishDeletion(t, mia); err != nil {
		t.Fatalf("finish the deletion: %v", err)
	}
	for name, who := range map[string]*person{"owner": ada, "admin": bob, "member": cy} {
		if got := a.member(t, who, acme, danMember.Id); got.Email != nil || got.Status != openapi.MemberStatusRemoved || got.Name != "Dan" || got.Role != openapi.RoleMember {
			t.Errorf("%s reads the removed member as %+v", name, got)
		}
		if got := a.member(t, who, acme, miaMember.Id); got.Email != nil || got.Name != "" {
			t.Errorf("%s reads the member whose account is deleted as %+v", name, got)
		}
	}

	// Across spaces: the members of another space do not exist for Cy, and neither does Zed's address.
	answers := []answer{a.call(t, cy, http.MethodGet, spacePath(acme, "/members?limit=100"), nil)}
	for name, path := range map[string]string{
		"the members of another space":         spacePath(globex, "/members"),
		"a member of another space":            memberPath(globex, globex.Membership.MemberId),
		"a member of another space under acme": memberPath(acme, globex.Membership.MemberId),
	} {
		got := a.call(t, cy, http.MethodGet, path, nil)
		if !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
		answers = append(answers, got)
	}
	for _, answer := range answers {
		if strings.Contains(string(answer.body), zed.email) {
			t.Errorf("Cy learns the address of Zed: %s", answer.body)
		}
	}

	if got := a.call(t, ada, http.MethodGet, memberPath(acme, uuid.New()), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a member that does not exist: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodGet, spacePath(acme, "/members/not-an-id"), nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("a member id that is none: status %d, body %q", got.status, got.body)
	}
}

// The rights of docs/specification.md 3.3 through the API: who may give which role, and who may deactivate
// or remove whom. Every refusal leaves the member as it was.
func TestRolesAndMembershipsAreChangedByThoseWhoMay(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	actors := map[string]*person{"owner": ada, "admin": a.person(t, "bob"), "member": a.person(t, "cy")}
	a.join(t, ada, acme, actors["admin"], "admin")
	a.join(t, ada, acme, actors["member"], "member")
	targets := map[string]*person{"owner": a.person(t, "olga"), "admin": a.person(t, "arne"), "member": a.person(t, "mia")}
	ids := map[string]uuid.UUID{}
	for role, who := range targets {
		ids[role] = a.join(t, ada, acme, who, role).Id
	}
	roles := []string{"owner", "admin", "member"}

	// restore puts the target back where the next case expects it.
	restore := func(role string) {
		t.Helper()
		current := a.member(t, ada, acme, ids[role])
		if current.Status == openapi.MemberStatusRemoved {
			if rejoined := a.join(t, ada, acme, targets[role], role); rejoined.Id != ids[role] {
				t.Fatalf("%s came back as member %s, was %s", role, rejoined.Id, ids[role])
			}
			return
		}
		got := a.call(t, ada, http.MethodPatch, memberPath(acme, ids[role]), object{"role": role, "status": "active"})
		if got.status != http.StatusOK {
			t.Fatalf("restore %s: status %d, body %q", role, got.status, got.body)
		}
	}
	check := func(what string, got answer, allowed bool, success int, target string) {
		t.Helper()
		if allowed {
			if got.status != success {
				t.Errorf("%s: status %d, body %q, want %d", what, got.status, got.body, success)
			}
			restore(target)
			return
		}
		if !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s: status %d, body %q, want 403 forbidden", what, got.status, got.body)
		}
		if now := a.member(t, ada, acme, ids[target]); string(now.Role) != target || now.Status != openapi.MemberStatusActive {
			t.Errorf("%s: refused, but the member is now %s and %s", what, now.Role, now.Status)
			restore(target)
		}
	}

	for _, actor := range roles {
		who := actors[actor]
		for _, target := range roles {
			path := memberPath(acme, ids[target])
			for _, next := range roles {
				allowed := actor == "owner" || (actor == "admin" && target != "owner" && next != "owner")
				got := a.call(t, who, http.MethodPatch, path, object{"role": next})
				check(fmt.Sprintf("%s makes %s %s", actor, target, next), got, allowed, http.StatusOK, target)
			}
			manages := actor == "owner" || (actor == "admin" && target != "owner")
			got := a.call(t, who, http.MethodPatch, path, object{"status": "deactivated"})
			check(fmt.Sprintf("%s deactivates %s", actor, target), got, manages, http.StatusOK, target)
			got = a.call(t, who, http.MethodDelete, path, nil)
			check(fmt.Sprintf("%s removes %s", actor, target), got, manages, http.StatusNoContent, target)
		}
	}

	// A field that is sent needs the right to change it, even with the value that is there already.
	if got := a.call(t, actors["member"], http.MethodPatch, memberPath(acme, ids["member"]), object{"role": "member"}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("member sends the role somebody has already: status %d, body %q", got.status, got.body)
	}
	for name, attempt := range map[string]struct {
		body   object
		fields []string
	}{
		"role nobody has":         {object{"role": "root"}, []string{"role: invalid"}},
		"status nobody sets":      {object{"status": "removed"}, []string{"status: invalid"}},
		"both wrong":              {object{"role": "root", "status": "gone"}, []string{"role: invalid", "status: invalid"}},
		"name longer than a line": {object{"displayName": strings.Repeat("a", 81)}, []string{"displayName: too_long"}},
	} {
		got := a.call(t, ada, http.MethodPatch, memberPath(acme, ids["member"]), attempt.body)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), attempt.fields) {
			t.Errorf("%s: status %d, fields %v, want %v", name, got.status, got.fields(t), attempt.fields)
		}
	}

	// Every change that went through is on record, with who made it.
	for action, atLeast := range map[string]int{"member.role_changed": 9, "member.deactivated": 5, "member.reactivated": 5, "member.removed": 5, "member.joined": 10} {
		if n := a.count(t, "select count(*) from audit_events where space_id = $1 and action = $2 and actor_id is not null", acme.Id, action); n < atLeast {
			t.Errorf("%d audit entries %s, want at least %d", n, action, atLeast)
		}
	}
}

func TestASpaceKeepsItsLastOwner(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	adaMember := acme.Membership.MemberId
	bobMember := a.join(t, ada, acme, bob, "member").Id
	lastOwner := func(what string, got answer) {
		t.Helper()
		if !got.failed(t, http.StatusConflict, "last_owner") {
			t.Errorf("%s: status %d, body %q, want 409 last_owner", what, got.status, got.body)
		}
	}

	lastOwner("the only owner becomes admin", a.call(t, ada, http.MethodPatch, memberPath(acme, adaMember), object{"role": "admin"}))
	lastOwner("the only owner leaves", a.call(t, ada, http.MethodDelete, memberPath(acme, adaMember), nil))
	// Nobody deactivates themselves, owner or not: who wants out, leaves.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, adaMember), object{"status": "deactivated"}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("owner deactivates themselves: status %d, body %q", got.status, got.body)
	}
	if got := a.member(t, ada, acme, adaMember); got.Role != openapi.RoleOwner || got.Status != openapi.MemberStatusActive {
		t.Fatalf("the refused changes left the owner as %+v", got)
	}

	// With a second owner the first can step down.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember), object{"role": "owner"}); got.status != http.StatusOK {
		t.Fatalf("appoint a second owner: status %d, body %q", got.status, got.body)
	}
	if got := into[openapi.Member](t, a.call(t, ada, http.MethodPatch, memberPath(acme, adaMember), object{"role": "admin"}), http.StatusOK); got.Role != openapi.RoleAdmin {
		t.Fatalf("owner after stepping down = %+v", got)
	}
	lastOwner("the owner who is left steps down", a.call(t, bob, http.MethodPatch, memberPath(acme, bobMember), object{"role": "member"}))
	lastOwner("the owner who is left leaves", a.call(t, bob, http.MethodDelete, memberPath(acme, bobMember), nil))

	// An owner who is deactivated does not count: the space needs one who can act.
	if got := a.call(t, bob, http.MethodPatch, memberPath(acme, adaMember), object{"role": "owner"}); got.status != http.StatusOK {
		t.Fatalf("appoint the first owner again: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, bob, http.MethodPatch, memberPath(acme, adaMember), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate the other owner: status %d, body %q", got.status, got.body)
	}
	lastOwner("the only active owner steps down", a.call(t, bob, http.MethodPatch, memberPath(acme, bobMember), object{"role": "admin"}))
	lastOwner("the only active owner leaves", a.call(t, bob, http.MethodDelete, memberPath(acme, bobMember), nil))
	// Removing the deactivated owner takes no active owner away.
	if got := a.call(t, bob, http.MethodDelete, memberPath(acme, adaMember), nil); got.status != http.StatusNoContent {
		t.Errorf("remove the deactivated owner: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from memberships where space_id = $1 and role = 'owner' and status = 'active'", acme.Id); n != 1 {
		t.Errorf("the space has %d active owners, want 1", n)
	}
}

func TestDeactivatedAndRemovedMembersAreOut(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "admin").Id
	cyMember := a.join(t, ada, acme, cy, "admin").Id
	out := func(what string, who *person) {
		t.Helper()
		if got := a.spaces(t, who); len(got) != 0 {
			t.Errorf("%s: the space is still in the list: %v", what, slugs(got))
		}
		for _, path := range []string{spacePath(acme), spacePath(acme, "/members"), spacePath(acme, "/invitations")} {
			if got := a.call(t, who, http.MethodGet, path, nil); !got.failed(t, http.StatusNotFound, "not_found") {
				t.Errorf("%s: GET %s: status %d, body %q", what, path, got.status, got.body)
			}
		}
	}
	if got := a.call(t, cy, http.MethodPatch, memberPath(acme, cyMember), object{"displayName": "Cyrus"}); got.status != http.StatusOK {
		t.Fatalf("choose a name: status %d, body %q", got.status, got.body)
	}

	// Deactivated: out at once, and no invitation leads back in.
	if got := into[openapi.Member](t, a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember), object{"status": "deactivated"}), http.StatusOK); got.Status != openapi.MemberStatusDeactivated || got.Role != openapi.RoleAdmin {
		t.Fatalf("deactivated member = %+v", got)
	}
	out("deactivated", bob)
	_, token := a.link(t, ada, acme, nil)
	if got := a.call(t, bob, http.MethodPut, "/api/v1/invitations/"+token+"/acceptance", nil); !got.failed(t, http.StatusForbidden, "member_deactivated") {
		t.Errorf("deactivated member accepts an invitation: status %d, body %q", got.status, got.body)
	}
	out("deactivated, after trying an invitation", bob)
	// Reactivated, they are back with the role they had.
	if got := into[openapi.Member](t, a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember), object{"status": "active"}), http.StatusOK); got.Status != openapi.MemberStatusActive || got.Role != openapi.RoleAdmin {
		t.Fatalf("reactivated member = %+v", got)
	}
	if got := into[openapi.Space](t, a.call(t, bob, http.MethodGet, spacePath(acme), nil), http.StatusOK); got.Membership.Role != openapi.RoleAdmin || got.Membership.MemberId != bobMember {
		t.Errorf("membership after the reactivation = %+v", got.Membership)
	}

	// Removed: out, and as far as managing members goes not there any more.
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, cyMember), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	out("removed", cy)
	for name, attempt := range map[string]struct {
		method string
		body   any
	}{
		"reactivate": {http.MethodPatch, object{"status": "active"}},
		"promote":    {http.MethodPatch, object{"role": "admin"}},
		"remove":     {http.MethodDelete, nil},
	} {
		if got := a.call(t, ada, attempt.method, memberPath(acme, cyMember), attempt.body); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s a removed member: status %d, body %q", name, got.status, got.body)
		}
	}
	// A new invitation brings them back as the member they were, with the name they chose, but without
	// the role: that went with the membership.
	_, token = a.link(t, ada, acme, nil)
	back := into[openapi.InvitationAcceptance](t, a.call(t, cy, http.MethodPut, "/api/v1/invitations/"+token+"/acceptance", nil), http.StatusCreated)
	if back.Member.Id != cyMember || back.Member.Role != openapi.RoleMember || back.Member.Name != "Cyrus" || back.Member.Status != openapi.MemberStatusActive {
		t.Errorf("member after coming back = %+v, want the id %s as plain member", back.Member, cyMember)
	}
	if back.Space.Membership.Role != openapi.RoleMember || back.Space.Membership.MemberId != cyMember {
		t.Errorf("space after coming back shows the membership %+v", back.Space.Membership)
	}

	// Leaving works like being removed, by one's own hand.
	if got := a.call(t, cy, http.MethodDelete, memberPath(acme, cyMember), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	out("left", cy)
	if n := a.count(t, "select count(*) from audit_events where space_id = $1 and action = 'member.left' and actor_id = $2", acme.Id, cyMember); n != 1 {
		t.Errorf("%d audit entries for leaving, want 1", n)
	}

	// The limit of 50 spaces bounds what an account does itself. Reactivating somebody who has filled their
	// 50 in the meantime works: a refusal would tell this space about the other spaces of the member.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d, body %q", got.status, got.body)
	}
	for i := range 50 {
		id := uuid.New()
		a.sql(t, "insert into spaces (id, slug, name, created_at) values ($1, $2, $2, now() - interval '2 days')", id, fmt.Sprintf("seeded-%d", i))
		a.sql(t, "insert into memberships (space_id, id, account_id, role, status) values ($1, $2, $3, 'member', 'active')", id, uuid.New(), bob.id)
	}
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember), object{"status": "active"}); got.status != http.StatusOK {
		t.Errorf("reactivation into space number 51: status %d, body %q", got.status, got.body)
	}
	if n := len(a.spaces(t, bob)); n != 51 {
		t.Errorf("bob is in %d spaces after the reactivation, want 51", n)
	}
	// What bob does himself is still bounded.
	if got := a.call(t, bob, http.MethodPost, "/api/v1/spaces", object{"name": "Too many", "slug": "too-many"}); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("space number 52, created by bob: status %d, body %q", got.status, got.body)
	}
}

func TestTheNameInASpaceBelongsToTheMember(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme, other := a.space(t, ada, "acme"), a.space(t, ada, "other")
	bobMember := a.join(t, ada, acme, bob, "member").Id
	bobElsewhere := a.join(t, ada, other, bob, "member").Id

	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember), object{"displayName": "Bobby"}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("owner names a member: status %d, body %q", got.status, got.body)
	}
	if got := into[openapi.Member](t, a.call(t, bob, http.MethodPatch, memberPath(acme, bobMember), object{"displayName": "  Robert  "}), http.StatusOK); got.DisplayName != "Robert" || got.Name != "Robert" {
		t.Fatalf("member after choosing a name = %+v", got)
	}
	// The name is for this space only.
	if got := a.member(t, ada, other, bobElsewhere); got.Name != "Bob" || got.DisplayName != "" {
		t.Errorf("the name chosen in one space shows in another: %+v", got)
	}
	// A new name of the account does not replace the one chosen for the space.
	account, _ := a.account(t, bob)
	if got := a.call(t, bob, http.MethodPatch, "/api/v1/account", object{"name": "Bob B."}, ifMatch(account.Etag)); got.status != http.StatusOK {
		t.Fatalf("rename the account: status %d, body %q", got.status, got.body)
	}
	if got := a.member(t, ada, acme, bobMember); got.Name != "Robert" {
		t.Errorf("member with a chosen name after the account was renamed: %q", got.Name)
	}
	if got := a.member(t, ada, other, bobElsewhere); got.Name != "Bob B." {
		t.Errorf("member without a chosen name after the account was renamed: %q", got.Name)
	}
	// Empty goes back to the name of the account.
	if got := into[openapi.Member](t, a.call(t, bob, http.MethodPatch, memberPath(acme, bobMember), object{"displayName": ""}), http.StatusOK); got.DisplayName != "" || got.Name != "Bob B." {
		t.Errorf("member after giving the name up = %+v", got)
	}
	if got := a.call(t, bob, http.MethodPatch, memberPath(acme, bobMember), object{"displayName": "B\nob"}); !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"displayName: invalid"}) {
		t.Errorf("name with a line break: status %d, body %q", got.status, got.body)
	}
	// No audit entry: a name is no change of rights.
	if n := a.count(t, "select count(*) from audit_events where space_id = $1 and action like 'member.%' and action <> 'member.joined'", acme.Id); n != 0 {
		t.Errorf("%d audit entries for changes of the name", n)
	}
}

// Nothing among owners happens unnoticed: every owner gets an e-mail when one is appointed or loses the role,
// and so does the one who just lost it.
func TestOwnersHearAboutChangesAmongOwners(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member").Id
	a.join(t, ada, acme, cy, "admin")
	// bob reads German, whatever the browser of the person acting asks for.
	account, _ := a.account(t, bob)
	if got := a.call(t, bob, http.MethodPatch, "/api/v1/account", object{"locale": "de"}, ifMatch(account.Etag)); got.status != http.StatusOK {
		t.Fatalf("choose a language: status %d, body %q", got.status, got.body)
	}
	english := map[string]string{"Accept-Language": "en-GB,en;q=0.9"}

	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember), object{"role": "owner"}, english); got.status != http.StatusOK {
		t.Fatalf("appoint: status %d, body %q", got.status, got.body)
	}
	toAda, toBob := a.mails(t, ada.email, 1)[0], a.mails(t, bob.email, 1)[0]
	if toAda.Subject != "New owner in the space “Acme”" || !strings.Contains(toAda.Body, "Ada made Bob an owner of the space “Acme”.") || !strings.Contains(toAda.Body, a.origin+"/s/acme") {
		t.Errorf("notice to the acting owner:\n%s\n%s", toAda.Subject, toAda.Body)
	}
	if toBob.Subject != "Neuer Owner im Space „Acme“" || !strings.Contains(toBob.Body, "Ada hat Bob im Space „Acme“ zum Owner gemacht.") {
		t.Errorf("notice to the new owner, who reads German:\n%s\n%s", toBob.Subject, toBob.Body)
	}

	// An owner who changes nothing about who is owner triggers nothing.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember), object{"role": "owner"}, english); got.status != http.StatusOK {
		t.Fatalf("appoint again: status %d, body %q", got.status, got.body)
	}

	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember), object{"role": "member"}, english); got.status != http.StatusOK {
		t.Fatalf("demote: status %d, body %q", got.status, got.body)
	}
	toAda, toBob = a.mails(t, ada.email, 2)[1], a.mails(t, bob.email, 2)[1]
	if !strings.Contains(toAda.Body, "Ada took the owner role in the space “Acme” away from Bob.") {
		t.Errorf("notice to the owner who is left:\n%s", toAda.Body)
	}
	if toBob.Subject != "Ein Owner weniger im Space „Acme“" || !strings.Contains(toBob.Body, "Ada hat Bob im Space „Acme“ die Owner-Rolle entzogen.") {
		t.Errorf("notice to the one who lost the role:\n%s\n%s", toBob.Subject, toBob.Body)
	}

	// Stepping down reads differently, and deactivating an owner takes the role's power as well.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember), object{"role": "owner"}, english); got.status != http.StatusOK {
		t.Fatalf("appoint: status %d, body %q", got.status, got.body)
	}
	a.mails(t, ada.email, 3)
	a.mails(t, bob.email, 3)
	if got := a.call(t, bob, http.MethodPatch, memberPath(acme, bobMember), object{"role": "admin"}); got.status != http.StatusOK {
		t.Fatalf("step down: status %d, body %q", got.status, got.body)
	}
	// ada has not chosen a language. She reads what bob, who caused the notice, has chosen for himself;
	// what his browser asks for only counts while he has chosen nothing.
	if got := a.mails(t, ada.email, 4)[3]; !strings.Contains(got.Body, "Bob hat die Owner-Rolle im Space „Acme“ abgegeben.") {
		t.Errorf("notice about stepping down:\n%s", got.Body)
	}
	a.mails(t, bob.email, 4)

	// An owner who is deactivated keeps the role, but not its power, and one who is let back in has it
	// again. Both is a change among the owners, and both reads as what it is.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember), object{"role": "owner"}, english); got.status != http.StatusOK {
		t.Fatalf("appoint: status %d, body %q", got.status, got.body)
	}
	a.mails(t, ada.email, 5)
	a.mails(t, bob.email, 5)
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember), object{"status": "deactivated"}, english); got.status != http.StatusOK {
		t.Fatalf("deactivate an owner: status %d, body %q", got.status, got.body)
	}
	toAda, toBob = a.mails(t, ada.email, 6)[5], a.mails(t, bob.email, 6)[5]
	if toAda.Subject != "An owner of the space “Acme” has been deactivated" || !strings.Contains(toAda.Body, "Ada deactivated Bob in the space “Acme”.") {
		t.Errorf("notice about the deactivation:\n%s\n%s", toAda.Subject, toAda.Body)
	}
	if toBob.Subject != "Ein Owner im Space „Acme“ ist deaktiviert" || !strings.Contains(toBob.Body, "Ada hat Bob im Space „Acme“ deaktiviert.") {
		t.Errorf("notice to the deactivated owner:\n%s\n%s", toBob.Subject, toBob.Body)
	}
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember), object{"status": "active"}, english); got.status != http.StatusOK {
		t.Fatalf("reactivate an owner: status %d, body %q", got.status, got.body)
	}
	toAda, toBob = a.mails(t, ada.email, 7)[6], a.mails(t, bob.email, 7)[6]
	if toAda.Subject != "An owner of the space “Acme” is active again" || !strings.Contains(toAda.Body, "Ada lifted the deactivation of Bob in the space “Acme”.") {
		t.Errorf("notice about the reactivation:\n%s\n%s", toAda.Subject, toAda.Body)
	}
	if toBob.Subject != "Ein Owner im Space „Acme“ ist wieder aktiv" {
		t.Errorf("notice to the reactivated owner:\n%s\n%s", toBob.Subject, toBob.Body)
	}
	// Deactivating somebody who is no owner is nobody's e-mail, and neither is the way back.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember), object{"role": "admin"}, english); got.status != http.StatusOK {
		t.Fatalf("demote: status %d, body %q", got.status, got.body)
	}
	a.mails(t, ada.email, 8)
	a.mails(t, bob.email, 8)
	for _, status := range []string{"deactivated", "active"} {
		if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember), object{"status": status}); got.status != http.StatusOK {
			t.Fatalf("set an admin %s: status %d, body %q", status, got.status, got.body)
		}
	}

	// Changes below the owners are nobody's e-mail.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember), object{"role": "member"}); got.status != http.StatusOK {
		t.Fatalf("demote an admin: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, bobMember), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove a member: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from river.river_job where kind = 'owner_notice'"); n != 16 {
		t.Errorf("%d notices queued, want the 16 of the eight changes among owners", n)
	}
	if got := a.outbox.To(cy.email); len(got) != 0 {
		t.Errorf("an admin got %d notices meant for owners", len(got))
	}
}

// An owner who is deactivated keeps the role and was told so. Taking the role or the membership away after
// that is a change among the owners like any other: the owners hear of it, and so does the one it is about.
func TestADeactivatedOwnerLosesTheRoleInTheOpen(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member").Id
	cyMember := a.join(t, ada, acme, cy, "member").Id
	english := map[string]string{"Accept-Language": "en-GB,en;q=0.9"}
	for _, member := range []uuid.UUID{bobMember, cyMember} {
		for _, change := range []object{{"role": "owner"}, {"status": "deactivated"}} {
			if got := a.call(t, ada, http.MethodPatch, memberPath(acme, member), change, english); got.status != http.StatusOK {
				t.Fatalf("%v: status %d, body %q", change, got.status, got.body)
			}
		}
	}
	// Two notices each so far: appointed, deactivated. ada got those about both.
	a.mails(t, ada.email, 4)
	a.mails(t, bob.email, 2)
	a.mails(t, cy.email, 2)

	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember), object{"role": "member"}, english); got.status != http.StatusOK {
		t.Fatalf("demote a deactivated owner: status %d, body %q", got.status, got.body)
	}
	toAda, toBob := a.mails(t, ada.email, 5)[4], a.mails(t, bob.email, 3)[2]
	for who, message := range map[string]mail.Message{"the owner who is left": toAda, "the one who lost the role": toBob} {
		if message.Subject != "One owner fewer in the space “Acme”" || !strings.Contains(message.Body, "Ada took the owner role in the space “Acme” away from Bob.") {
			t.Errorf("notice to %s:\n%s\n%s", who, message.Subject, message.Body)
		}
	}

	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, cyMember), nil, english); got.status != http.StatusNoContent {
		t.Fatalf("remove a deactivated owner: status %d, body %q", got.status, got.body)
	}
	toAda, toCy := a.mails(t, ada.email, 6)[5], a.mails(t, cy.email, 3)[2]
	for who, message := range map[string]mail.Message{"the owner who is left": toAda, "the one who was removed": toCy} {
		if message.Subject != "One owner fewer in the space “Acme”" || !strings.Contains(message.Body, "Ada took the owner role in the space “Acme” away from Cy.") {
			t.Errorf("notice to %s:\n%s\n%s", who, message.Subject, message.Body)
		}
	}

	// bob is a member now. Letting him back in is nobody's e-mail.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember), object{"status": "active"}, english); got.status != http.StatusOK {
		t.Fatalf("reactivate a member: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from river.river_job where kind = 'owner_notice'"); n != 12 {
		t.Errorf("%d notices queued, want the 12 of the six changes among owners", n)
	}
}

// Lists by name go as people read them, whatever the collation of the database: an umlaut beside its letter,
// numbers by their value, case aside. Every list is read in pages of one, so that the cursors follow the same
// order.
func TestListsByNameGoAsPeopleReadThem(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	town := a.channel(t, ada, acme, "town", object{"private": true})
	named := map[*person]string{ada: "Zora", bob: "Ärger", cy: "anton 10", dan: "Anton 2", eve: "Émile"}
	for who, name := range named {
		member := acme.Membership.MemberId
		if who != ada {
			member = a.join(t, ada, acme, who, "member").Id
			if got := a.call(t, ada, http.MethodPut, conversationPath(acme, town.Id, "/members/", member.String()), nil); got.status != http.StatusCreated {
				t.Fatalf("add %s to the channel: status %d, body %q", name, got.status, got.body)
			}
		}
		if got := a.call(t, who, http.MethodPatch, memberPath(acme, member), object{"displayName": name}); got.status != http.StatusOK {
			t.Fatalf("rename to %s: status %d, body %q", name, got.status, got.body)
		}
	}
	want := []string{"Anton 2", "anton 10", "Ärger", "Émile", "Zora"}
	if got := names(a.members(t, ada, acme)); !slices.Equal(got, want) {
		t.Errorf("members of the space = %v, want %v", got, want)
	}
	var inTown []string
	path := conversationPath(acme, town.Id, "/members?limit=1")
	for range 10 {
		page := into[openapi.ConversationMemberList](t, a.call(t, ada, http.MethodGet, path, nil), http.StatusOK)
		for _, item := range page.Items {
			inTown = append(inTown, item.Member.Name)
		}
		if page.NextCursor == nil {
			break
		}
		path = conversationPath(acme, town.Id, "/members?limit=1&cursor=", *page.NextCursor)
	}
	if !slices.Equal(inTown, want) {
		t.Errorf("members of the channel = %v, want %v", inTown, want)
	}

	channels := []string{"zebra", "kanal-10", "ärger", "kanal-2", "apfel"}
	for _, name := range channels {
		a.channel(t, ada, acme, name, nil)
	}
	var browsed []string
	for _, channel := range a.browse(t, ada, acme, "") {
		if slices.Contains(channels, channel.Name) {
			browsed = append(browsed, channel.Name)
		}
	}
	if want := []string{"apfel", "ärger", "kanal-2", "kanal-10", "zebra"}; !slices.Equal(browsed, want) {
		t.Errorf("public channels = %v, want %v", browsed, want)
	}

	for slug, name := range map[string]string{"zeta": "Zeta", "aehre": "Ähre"} {
		if got := a.call(t, ada, http.MethodPost, "/api/v1/spaces", object{"name": name, "slug": slug}); got.status != http.StatusCreated {
			t.Fatalf("create %s: status %d, body %q", name, got.status, got.body)
		}
	}
	var spaces []string
	for _, space := range a.spacesInPagesOf(t, ada, 1) {
		spaces = append(spaces, space.Name)
	}
	if want := []string{"Acme", "Ähre", "Zeta"}; !slices.Equal(spaces, want) {
		t.Errorf("spaces = %v, want %v", spaces, want)
	}
}
