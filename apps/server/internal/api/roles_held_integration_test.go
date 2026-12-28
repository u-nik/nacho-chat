//go:build integration

package api_test

import (
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
)

// What somebody has with a role of the space, while they have it and once they do not any more (docs/specification.md 3.3,
// 5.4). Who makes and gives one is in roles_integration_test.go.

// may reads what who may in the space, as their client asks for it.
func (a *app) may(t *testing.T, who *person, space openapi.Space) []openapi.Permission {
	t.Helper()
	read := into[openapi.Space](t, a.call(t, who, http.MethodGet, spacePath(space), nil), http.StatusOK)
	if read.Membership.Permissions == nil {
		t.Fatalf("%s is not told what they may", who.name)
	}
	return *read.Membership.Permissions
}

// deleteRole deletes a role as who, whatever version it has.
func (a *app) deleteRole(t *testing.T, who *person, space openapi.Space, role uuid.UUID) {
	t.Helper()
	read := into[openapi.SpaceRole](t, a.call(t, who, http.MethodGet, rolePath(space, role), nil), http.StatusOK)
	if got := a.call(t, who, http.MethodDelete, rolePath(space, role), nil, ifMatch(read.Etag)); got.status != http.StatusNoContent {
		t.Fatalf("delete a role: status %d, body %q", got.status, got.body)
	}
}

// sendAs is what an application sends a message with.
func sendAs(channel uuid.UUID, text string) object {
	return object{"conversation": channel.String(), "text": text, "clientId": uuid.NewString()}
}

// A role that is changed, given or taken holds from the next request on, in the browser as through an application, and
// every open session hears that it has to ask again.
func TestWhatARoleAllowsHoldsAtOnce(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, max, mia := a.person(t, "ada"), a.person(t, "max"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	general := a.mainChannel(t, ada, acme)
	news := a.defaultChannel(t, ada, acme, "news")
	a.restrict(t, ada, acme, news.Id, true, true)
	maxMember := a.join(t, ada, acme, max, "member").Id
	miaMember := a.join(t, ada, acme, mia, "member").Id
	keeper := a.newRole(t, ada, acme, "Keeper", openapi.MessagesModerate, openapi.ChannelsManage)
	a.giveRole(t, ada, acme, maxMember, keeper.Id)
	assistant := a.application(t, a.connected(t, max, true, acme).AccessToken, "")

	l := a.startRealtime(t)
	maxTab, maxPhone, miaTab := l.open(t, max), l.open(t, max), l.open(t, mia)
	acts := func(when string, moderates, posts bool) {
		t.Helper()
		said := a.say(t, mia, acme, general.Id, "what mia says "+when)
		for _, b := range []*tab{maxTab, maxPhone, miaTab} {
			b.awaits(t, "message.created")
		}
		got := a.call(t, max, http.MethodDelete, messagePath(acme, general.Id, said.Id), nil)
		if moderates {
			if got.status != http.StatusNoContent {
				t.Errorf("%s: moderates: status %d, body %q", when, got.status, got.body)
			}
			for _, b := range []*tab{maxTab, maxPhone, miaTab} {
				b.awaits(t, "message.updated")
			}
		} else if !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s: may not moderate, but: status %d, body %q", when, got.status, got.body)
		}
		answer, code := assistant.use(t, "send_message", sendAs(news.Id, "news "+when))
		if posts {
			if code != "" {
				t.Errorf("%s: the application posts: %s", when, answer)
			}
			for _, b := range []*tab{maxTab, maxPhone, miaTab} {
				b.awaits(t, "message.created")
			}
		} else if code != "posting_restricted" {
			t.Errorf("%s: the application may not post, but: %s %q", when, answer, code)
		}
		if permissions := a.may(t, max, acme); slices.Contains(permissions, openapi.MessagesModerate) != moderates || slices.Contains(permissions, openapi.ChannelsManage) != posts {
			t.Errorf("%s: reads that he may %v", when, permissions)
		}
	}
	acts("with the role", true, true)

	a.allow(t, ada, acme, keeper.Id, openapi.MessagesModerate)
	for _, b := range []*tab{maxTab, maxPhone, miaTab} {
		// Without channels.manage, the lists of who may post in a channel are others as well.
		if got := b.hears(t, "space.changed", "members.changed")[0]; got.SpaceID != acme.Id {
			t.Errorf("%s hears of the space %s", b.who.name, got.SpaceID)
		}
	}
	acts("once the role allows less", true, false)
	a.allow(t, ada, acme, keeper.Id, openapi.ChannelsManage)
	for _, b := range []*tab{maxTab, maxPhone, miaTab} {
		b.hears(t, "space.changed", "members.changed")
	}
	acts("once the role allows something else", false, true)

	// Given and taken: everybody loads the members, and whom it is about what they may.
	a.giveRole(t, ada, acme, miaMember, keeper.Id)
	miaTab.hears(t, "members.changed", "memberships.changed")
	into[openapi.Member](t, a.call(t, ada, http.MethodPatch, memberPath(acme, maxMember), object{"role": "member"}), http.StatusOK)
	for _, b := range []*tab{maxTab, maxPhone} {
		b.hears(t, "members.changed", "members.changed", "memberships.changed")
	}
	miaTab.hears(t, "members.changed")
	acts("without the role", false, false)
	a.giveRole(t, ada, acme, maxMember, keeper.Id)
	for _, b := range []*tab{maxTab, maxPhone} {
		b.hears(t, "members.changed", "memberships.changed")
	}
	miaTab.hears(t, "members.changed")
	acts("with the role again", false, true)

	// The lists of members name it, so they are loaded again when it is called something else, and not for what they do
	// not show.
	into[openapi.SpaceRole](t, a.changeRole(t, ada, acme, keeper.Id, object{
		"description": "Keeps the channels", "permissions": []string{"channels.manage", "emoji.manage"},
	}), http.StatusOK)
	into[openapi.SpaceRole](t, a.changeRole(t, ada, acme, keeper.Id, object{"name": "Warden"}), http.StatusOK)
	for _, b := range []*tab{maxTab, maxPhone, miaTab} {
		b.hears(t, "space.changed", "space.changed", "members.changed")
	}

	// Making one changes what there is to give; deleting one, who has which.
	other := a.newRole(t, ada, acme, "Other")
	a.deleteRole(t, ada, acme, other.Id)
	a.deleteRole(t, ada, acme, keeper.Id)
	for _, b := range []*tab{maxTab, maxPhone, miaTab} {
		b.hears(t, "space.changed", "space.changed", "members.changed", "space.changed", "members.changed")
	}
	acts("after the role is deleted", false, false)
	l.quiet(t, maxTab, maxPhone, miaTab)
}

// Whoever has a role that is deleted is a plain member from then on, with what the space lets members do.
func TestARoleGoesWhileItIsHeld(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, max, mia, nora := a.person(t, "ada"), a.person(t, "max"), a.person(t, "mia"), a.person(t, "nora")
	acme := a.space(t, ada, "acme")
	a.spaceSettings(t, ada, acme, object{"membersMayCreateChannels": true, "membersMayInvite": false})
	maxMember := a.join(t, ada, acme, max, "member").Id
	miaMember := a.join(t, ada, acme, mia, "member").Id
	noraMember := a.join(t, ada, acme, nora, "member").Id
	helper := a.newRole(t, ada, acme, "Helper", openapi.MembersInvite)
	stays := a.newRole(t, ada, acme, "Stays", openapi.MessagesModerate)
	a.giveRole(t, ada, acme, maxMember, helper.Id)
	a.giveRole(t, ada, acme, miaMember, helper.Id)
	a.giveRole(t, ada, acme, noraMember, stays.Id)
	// A deactivated member keeps the role, and loses it with the others.
	a.setStatus(t, ada, acme, miaMember, "deactivated")

	with := func(role uuid.UUID) []uuid.UUID {
		t.Helper()
		return memberIDs(into[openapi.MemberList](t, a.call(t, max, http.MethodGet, spacePath(acme, "/members?roleId="+role.String()), nil), http.StatusOK).Items)
	}
	if got := with(helper.Id); !sameIDs(got, []uuid.UUID{maxMember, miaMember}) {
		t.Errorf("the role is that of %v", got)
	}
	if got := with(stays.Id); !sameIDs(got, []uuid.UUID{noraMember}) {
		t.Errorf("the other role is that of %v", got)
	}
	if got := a.may(t, max, acme); !slices.Equal(got, []openapi.Permission{openapi.MembersInvite}) {
		t.Errorf("max may %v with a role that only invites", got)
	}

	a.deleteRole(t, ada, acme, helper.Id)
	for _, member := range []uuid.UUID{maxMember, miaMember} {
		if got := a.member(t, ada, acme, member); got.Role != openapi.RoleMember || got.CustomRole != nil {
			t.Errorf("after the deletion: %s %+v", got.Role, got.CustomRole)
		}
	}
	if got := a.held(t, ada, acme, noraMember); got != "Stays" {
		t.Errorf("who had another role has %s", got)
	}
	if got := a.may(t, max, acme); slices.Contains(got, openapi.MembersInvite) || !slices.Contains(got, openapi.ChannelsCreate) {
		t.Errorf("max may %v as a plain member", got)
	}
	if got := a.call(t, max, http.MethodGet, spacePath(acme, "/members?roleId="+helper.Id.String()), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the members with a role that is gone: status %d, body %q", got.status, got.body)
	}
	list := a.roles(t, ada, acme)
	if len(list.Items) != 1 || list.Items[0].Id != stays.Id || list.BuiltIn[2].MemberCount != 2 {
		t.Errorf("the roles after the deletion: %+v", list)
	}
	a.setStatus(t, ada, acme, miaMember, "active")
	if got := a.held(t, ada, acme, miaMember); got != "member" {
		t.Errorf("mia comes back as %s", got)
	}
	// The name is free again.
	a.newRole(t, ada, acme, "HELPER")
}

// A role of the space is one of its members: it ends with the membership and with every other role, and does not come back
// with either; only a deactivation keeps it.
func TestARoleEndsWithTheMembership(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, max := a.person(t, "ada"), a.person(t, "max")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, max, "member").Id
	keeper := a.newRole(t, ada, acme, "Keeper", openapi.ChannelsManage)
	give := func(role string) {
		t.Helper()
		into[openapi.Member](t, a.call(t, ada, http.MethodPatch, memberPath(acme, member), object{"role": role}), http.StatusOK)
	}
	plain := func(when string) {
		t.Helper()
		if got := a.member(t, ada, acme, member); got.Role != openapi.RoleMember || got.CustomRole != nil {
			t.Errorf("%s: %s %+v", when, got.Role, got.CustomRole)
		}
		if got := a.may(t, max, acme); slices.Contains(got, openapi.ChannelsManage) {
			t.Errorf("%s: may %v", when, got)
		}
		if got := a.roles(t, ada, acme).Items[0].MemberCount; got != 0 {
			t.Errorf("%s: %d have the role", when, got)
		}
	}

	for _, role := range []string{"admin", "owner", "guest"} {
		a.giveRole(t, ada, acme, member, keeper.Id)
		give(role)
		if got := a.member(t, ada, acme, member); string(got.Role) != role || got.CustomRole != nil {
			t.Errorf("made %s: %s %+v", role, got.Role, got.CustomRole)
		}
		if n := a.count(t, "select count(*) from memberships where role_id is not null"); n != 0 {
			t.Errorf("made %s, the role is still there", role)
		}
		give("member")
		plain("back from " + role)
	}
	// A guest becomes a plain member first, as on the way to admin.
	give("guest")
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, member), object{"roleId": keeper.Id}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a guest gets a role: status %d, body %q", got.status, got.body)
	}
	give("member")

	a.giveRole(t, ada, acme, member, keeper.Id)
	a.setStatus(t, ada, acme, member, "deactivated")
	if got := a.member(t, ada, acme, member); got.CustomRole == nil {
		t.Errorf("deactivated, the role is gone")
	}
	a.setStatus(t, ada, acme, member, "active")
	if got := a.may(t, max, acme); !slices.Equal(got, []openapi.Permission{openapi.ChannelsManage}) {
		t.Errorf("reactivated, max may %v", got)
	}

	for what, by := range map[string]*person{"removed": ada, "gone": max} {
		a.giveRole(t, ada, acme, member, keeper.Id)
		a.goes(t, by, acme, member)
		if got := a.roles(t, ada, acme).Items[0].MemberCount; got != 0 {
			t.Errorf("%s: %d have the role", what, got)
		}
		_, token := a.link(t, ada, acme, object{"maxUses": 1})
		into[openapi.InvitationAcceptance](t, a.call(t, max, http.MethodPut, acceptance(token), nil), http.StatusCreated)
		plain(what + " and invited again")
	}
}

// What the database says about a role counts only as far as the server understands it: everything else allows nothing.
func TestAStoredRoleAllowsOnlyWhatIsUnderstood(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, max, mia := a.person(t, "ada"), a.person(t, "max"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	maxMember := a.joinWith(t, ada, acme, max, openapi.MembersManage, openapi.MessagesModerate)
	miaMember := a.join(t, ada, acme, mia, "member").Id
	newer := a.newRole(t, ada, acme, "Newer", openapi.MessagesModerate)
	a.sql(t, "update space_roles set permissions = '{messages.moderate,rockets.launch}' where id = $1", newer.Id)

	// A permission of a newer release is not shown and gives nothing; as nobody can say whether they have it, only an owner
	// gives the role and acts on whoever has it.
	for _, role := range a.roles(t, ada, acme).Items {
		if role.Id == newer.Id && !slices.Equal(role.Permissions, []openapi.Permission{openapi.MessagesModerate}) {
			t.Errorf("reads the permissions %v", role.Permissions)
		}
	}
	if got := a.call(t, max, http.MethodPatch, memberPath(acme, miaMember), object{"roleId": newer.Id}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("gives a role with a permission unknown: status %d, body %q", got.status, got.body)
	}
	a.giveRole(t, ada, acme, miaMember, newer.Id)
	if got := a.may(t, mia, acme); !slices.Equal(got, []openapi.Permission{openapi.MessagesModerate}) {
		t.Errorf("mia may %v", got)
	}
	for method, body := range map[string]any{http.MethodPatch: object{"role": "member"}, http.MethodDelete: nil} {
		if got := a.call(t, max, method, memberPath(acme, miaMember), body); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s for somebody with a permission unknown: status %d, body %q", method, got.status, got.body)
		}
	}
	// A new name leaves it where it is; whoever sends the permissions sends all there are to be.
	into[openapi.SpaceRole](t, a.changeRole(t, ada, acme, newer.Id, object{"name": "Newest"}), http.StatusOK)
	if n := a.count(t, "select count(*) from space_roles where id = $1 and 'rockets.launch' = any (permissions)", newer.Id); n != 1 {
		t.Error("a new name took a permission away")
	}
	a.allow(t, ada, acme, newer.Id, openapi.MessagesModerate)
	updated := entry(t, a.allAuditEvents(t, ada, acme, "", 100), audit.RoleUpdated)
	if got := a.count(t, "select cardinality(permissions) from space_roles where id = $1", newer.Id); got != 1 || !reflect.DeepEqual(updated.Data["removed"], []any{"rockets.launch"}) {
		t.Errorf("%d permissions left, the log has %v", got, updated.Data)
	}
	into[openapi.Member](t, a.call(t, max, http.MethodPatch, memberPath(acme, miaMember), object{"role": "member"}), http.StatusOK)

	// A role with nothing in it allows nothing, not what members may.
	a.sql(t, "update space_roles set permissions = '{}' where id = $1", newer.Id)
	a.giveRole(t, ada, acme, miaMember, newer.Id)
	if got := a.may(t, mia, acme); len(got) != 0 {
		t.Errorf("mia may %v with an empty role", got)
	}
	if got := a.call(t, mia, http.MethodPost, spacePath(acme, "/channels"), object{"name": "nothing"}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("mia creates a channel with an empty role: status %d, body %q", got.status, got.body)
	}

	// The previous release writes a role without knowing that there is another: what it says holds, and nothing of the role
	// comes back with it.
	for _, statement := range []string{
		"update memberships set role = 'admin' where id = $1", "update memberships set role = 'guest' where id = $1",
		"update memberships set status = 'removed' where id = $1",
	} {
		a.giveRole(t, ada, acme, maxMember, newer.Id)
		a.sql(t, statement, maxMember)
		if n := a.count(t, "select count(*) from memberships where id = $1 and role_id is not null", maxMember); n != 0 {
			t.Errorf("%s leaves the role", statement)
		}
		a.sql(t, "update memberships set role = 'member', status = 'active' where id = $1", maxMember)
		if got := a.held(t, ada, acme, maxMember); got != "member" {
			t.Errorf("%s, and back: %s", statement, got)
		}
	}
}

// No permission opens what somebody does not belong to, and none is what only owners may.
func TestEveryPermissionTogetherOpensNothingPrivate(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	w := a.world(t)
	max, bob := a.person(t, "max"), a.person(t, "bob")
	member := a.joinWith(t, w.owner, w.space, max, allPermissions()...)
	bobMember := a.join(t, w.owner, w.space, bob, "member").Id
	vault := a.channel(t, w.owner, w.space, "vault", object{"private": true})
	direct := a.direct(t, w.owner, w.space, bobMember)
	if got := a.may(t, max, w.space); !slices.Equal(got, allPermissions()) {
		t.Fatalf("max may %v", got)
	}

	for what, conversation := range map[string]uuid.UUID{"a private channel": vault.Id, "a direct conversation": direct.Id} {
		said := a.say(t, w.owner, w.space, conversation, "nobody else reads this")
		before := a.fingerprint(t)
		for _, attempt := range []struct {
			method, path string
			body         any
		}{
			{http.MethodGet, conversationPath(w.space, conversation), nil},
			{http.MethodPatch, conversationPath(w.space, conversation), object{"topic": "found"}},
			{http.MethodGet, conversationPath(w.space, conversation, "/messages"), nil},
			{http.MethodPost, conversationPath(w.space, conversation, "/messages"), object{"clientId": uuid.NewString(), "body": "found"}},
			{http.MethodGet, conversationPath(w.space, conversation, "/members"), nil},
			{http.MethodPut, conversationMemberPath(w.space, conversation, member), nil},
			{http.MethodPut, conversationMemberPath(w.space, conversation, bobMember), nil},
			{http.MethodDelete, messagePath(w.space, conversation, said.Id), nil},
			{http.MethodGet, conversationPath(w.space, conversation, "/webhooks"), nil},
		} {
			if got := a.call(t, max, attempt.method, attempt.path, attempt.body, ifMatch(vault.Etag)); !got.failed(t, http.StatusNotFound, "not_found") {
				t.Errorf("%s %s of %s: status %d, body %q", attempt.method, attempt.path, what, got.status, got.body)
			}
		}
		if own, found := a.found(t, w.owner, w.space, "nobody else reads"), a.found(t, max, w.space, "nobody else reads"); len(own) == 0 || len(found) != 0 {
			t.Errorf("the search in %s finds %v for who is there, %v for max", what, own, found)
		}
		if after := a.fingerprint(t); after != before {
			t.Errorf("what max was refused in %s changed something", what)
		}
	}

	refused, _ := a.refuses(t, w, max, w.member, allPermissions(), false)
	owners := 0
	for _, op := range api.LoadDescription(t).Operations {
		if strings.Contains(op.Path, "{spaceId}") && op.Permission.Is(forOwners) {
			owners++
		}
	}
	if refused != owners || owners == 0 {
		t.Errorf("%d operations refuse somebody with every permission, %d are for owners", refused, owners)
	}
}

// Which role of the space somebody has is not a guest's to see, like everything the space has built for itself: they read
// that somebody is a member.
func TestAGuestSeesNoRoleOfTheSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	g := a.guestWorld(t)
	keeper := a.member(t, g.ada, g.space, g.kimMember).CustomRole
	if keeper == nil || !slices.Contains(g.secrets, keeper.Name) {
		t.Fatalf("kim has the role %+v", keeper)
	}

	member := a.call(t, g.gil, http.MethodGet, memberPath(g.space, g.kimMember), nil)
	list := a.call(t, g.gil, http.MethodGet, spacePath(g.space, "/members"), nil)
	for what, got := range map[string]answer{"the member": member, "the list": list} {
		if got.status != http.StatusOK || strings.Contains(string(got.body), keeper.Id.String()) || strings.Contains(string(got.body), "customRole\":{") {
			t.Errorf("%s tells the guest of a role: status %d, body %q", what, got.status, got.body)
		}
	}
	if got := into[openapi.Member](t, member, http.StatusOK); got.Role != openapi.RoleMember || got.CustomRole != nil {
		t.Errorf("the guest reads %s %+v", got.Role, got.CustomRole)
	}
	kim := func(who *person) openapi.ConversationMember {
		t.Helper()
		for _, member := range a.channelMembers(t, who, g.space, g.shared.Id) {
			if member.Member.Id == g.kimMember {
				return member
			}
		}
		t.Fatalf("%s does not see kim in the channel", who.name)
		return openapi.ConversationMember{}
	}
	if got := kim(g.ada); got.CustomRole == nil || *got.CustomRole != *keeper {
		t.Errorf("in the channel, ada reads the role %+v of kim", got.CustomRole)
	}
	if got := kim(g.gil); got.Role != openapi.RoleMember || got.CustomRole != nil {
		t.Errorf("in the channel, the guest reads %s %+v", got.Role, got.CustomRole)
	}
	for _, role := range []uuid.UUID{keeper.Id, uuid.New()} {
		if got := a.call(t, g.gil, http.MethodGet, spacePath(g.space, "/members?roleId="+role.String()), nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("the guest filters by a role: status %d, body %q", got.status, got.body)
		}
	}
}

// The log says what became of a role and of whoever has it by the names of that moment, and the export has both.
func TestTheLogAndTheExportNameTheRoles(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, max, mia := a.person(t, "ada"), a.person(t, "max"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	maxMember := a.join(t, ada, acme, max, "member").Id
	miaMember := a.join(t, ada, acme, mia, "member").Id
	host := into[openapi.SpaceRole](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/roles"),
		object{"name": "Host", "description": "Welcomes everybody", "permissions": []string{"members.invite", "emoji.add"}}), http.StatusCreated)
	gone := a.newRole(t, ada, acme, "Gone", openapi.AuditRead)
	a.giveRole(t, ada, acme, maxMember, host.Id)
	a.giveRole(t, ada, acme, miaMember, gone.Id)

	into[openapi.SpaceRole](t, a.changeRole(t, ada, acme, host.Id, object{"name": "Greeter", "permissions": []string{"emoji.add", "messages.moderate"}}), http.StatusOK)
	a.giveRole(t, ada, acme, miaMember, host.Id)
	a.deleteRole(t, ada, acme, gone.Id)
	// Whoever goes loses the role along with the membership, and the entry is what is left of it.
	leaving := a.person(t, "leo")
	leo := a.join(t, ada, acme, leaving, "member").Id
	a.giveRole(t, ada, acme, leo, host.Id)
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, leo), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove leo: status %d, body %q", got.status, got.body)
	}

	type noted struct {
		action, target string
		data           map[string]any
	}
	var got []noted
	log := a.allAuditEvents(t, ada, acme, "", 100)
	slices.Reverse(log)
	for _, event := range log {
		action := string(event.Action)
		if !strings.HasPrefix(action, "role.") && action != audit.MemberRoleChanged && action != audit.MemberRemoved {
			continue
		}
		if event.Actor == nil || named(event.Actor) != "Ada" {
			t.Errorf("%s by %s", action, named(event.Actor))
		}
		if strings.HasPrefix(action, "role.") && event.Target.Type != audit.TargetRole {
			t.Errorf("%s is about a %s", action, event.Target.Type)
		}
		got = append(got, noted{action, named(event.Target), event.Data})
	}
	// The target goes by its name now, or by none once it is gone; the data keeps the one it had.
	want := []noted{
		{audit.RoleCreated, "Greeter", map[string]any{"name": "Host", "permissions": []any{"members.invite", "emoji.add"}}},
		{audit.RoleCreated, "(none)", map[string]any{"name": "Gone", "permissions": []any{"audit.read"}}},
		{audit.MemberRoleChanged, "Max", map[string]any{"from": "member", "to": "member", "toRole": "Host"}},
		{audit.MemberRoleChanged, "Mia", map[string]any{"from": "member", "to": "member", "toRole": "Gone"}},
		{audit.RoleUpdated, "Greeter", map[string]any{"name": "Greeter", "changed": []any{"name", "permissions"}, "added": []any{"messages.moderate"}, "removed": []any{"members.invite"}}},
		{audit.MemberRoleChanged, "Mia", map[string]any{"from": "member", "to": "member", "fromRole": "Gone", "toRole": "Greeter"}},
		{audit.RoleDeleted, "(none)", map[string]any{"name": "Gone", "permissions": []any{"audit.read"}, "members": float64(0)}},
		{audit.MemberRoleChanged, "Leo", map[string]any{"from": "member", "to": "member", "toRole": "Greeter"}},
		{audit.MemberRemoved, "Leo", map[string]any{"role": "member", "roleName": "Greeter"}},
	}
	if len(got) != len(want) {
		t.Fatalf("the log has %+v", got)
	}
	for i := range want {
		if got[i].action != want[i].action || got[i].target != want[i].target || !reflect.DeepEqual(got[i].data, want[i].data) {
			t.Errorf("entry %d is %+v, want %+v", i, got[i], want[i])
		}
	}
	// One can look for them.
	if filtered := a.auditActions(t, ada, acme, "?action=role.deleted"); !slices.Equal(filtered, []string{audit.RoleDeleted}) {
		t.Errorf("the deleted roles: %v", filtered)
	}

	file := exported[openapi.SpaceExport](t, a, ada, spacePath(acme, "/export"), "nacho-acme")
	if file.Roles == nil || len(*file.Roles) != 1 {
		t.Fatalf("the export has the roles %+v", file.Roles)
	}
	if role := (*file.Roles)[0]; role.Id != host.Id || role.Name != "Greeter" || role.Description != "Welcomes everybody" ||
		!slices.Equal(role.Permissions, []string{"messages.moderate", "emoji.add"}) {
		t.Errorf("the export has the role %+v", role)
	}
	for _, member := range file.Members {
		has := member.CustomRoleId != nil && *member.CustomRoleId == host.Id
		if wanted := member.Id == maxMember || member.Id == miaMember; has != wanted || (member.CustomRoleId != nil) != wanted {
			t.Errorf("the export has %s with the role %v", member.Name, member.CustomRoleId)
		}
	}
	for who, wanted := range map[*person]string{ada: "", max: "Greeter"} {
		own := exported[openapi.AccountExport](t, a, who, "/api/v1/account/export", "nacho-account").Spaces[0].Membership
		if (own.CustomRole == nil) != (wanted == "") || (own.CustomRole != nil && own.CustomRole.Name != wanted) {
			t.Errorf("the export of %s has the role %+v", who.name, own.CustomRole)
		}
	}

	// Whoever leaves by themselves, or with their account, leaves the name behind as well.
	for name, leaves := range map[string]func(who *person, member uuid.UUID){
		"kim": func(who *person, member uuid.UUID) {
			if got := a.call(t, who, http.MethodDelete, memberPath(acme, member), nil); got.status != http.StatusNoContent {
				t.Fatalf("%s leaves: status %d, body %q", who.name, got.status, got.body)
			}
		},
		"zoe": func(who *person, _ uuid.UUID) {
			if got := a.deleteAccount(t, who, who.email); got.status != http.StatusNoContent {
				t.Fatalf("%s deletes the account: status %d, body %q", who.name, got.status, got.body)
			}
			if err := a.finishDeletion(t, who); err != nil {
				t.Fatal(err)
			}
		},
	} {
		who := a.person(t, name)
		member := a.join(t, ada, acme, who, "member").Id
		a.giveRole(t, ada, acme, member, host.Id)
		leaves(who, member)
		left := entry(t, a.allAuditEvents(t, ada, acme, "?action=member.left&actor="+member.String(), 100), audit.MemberLeft)
		if left.Data["role"] != "member" || left.Data["roleName"] != "Greeter" {
			t.Errorf("%s left with the role %v", name, left.Data)
		}
	}

	// Deleted while somebody has it, the log says how many.
	a.deleteRole(t, ada, acme, host.Id)
	if last := entry(t, a.allAuditEvents(t, ada, acme, "", 100), audit.RoleDeleted); last.Data["members"] != float64(2) || last.Data["name"] != "Greeter" {
		t.Errorf("the last entry: %v", last.Data)
	}
}

// What is typed as a command, sent later, or sent by a webhook or a workflow asks for the same permission as the request a
// button sends.
func TestTheOtherWaysInAskTheRoleToo(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, only, but := a.person(t, "ada"), a.person(t, "only"), a.person(t, "but")
	acme := a.space(t, ada, "acme")
	onlyMember := a.joinWith(t, ada, acme, only)
	butMember := a.joinWith(t, ada, acme, but)
	mia := a.person(t, "mia")
	miaMember := a.join(t, ada, acme, mia, "member").Id
	general := a.mainChannel(t, ada, acme)
	onlyRole, butRole := a.member(t, ada, acme, onlyMember).CustomRole.Id, a.member(t, ada, acme, butMember).CustomRole.Id
	split := func(permissions ...openapi.Permission) {
		t.Helper()
		a.allow(t, ada, acme, onlyRole, permissions...)
		a.allow(t, ada, acme, butRole, allBut(permissions...)...)
	}
	refuses := func(what string, got answer) {
		t.Helper()
		if !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s without the permission: status %d, body %q", what, got.status, got.body)
		}
	}

	split(openapi.ChannelsManage)
	for name, command := range map[string]string{"archived": "/archive", "renamed": "/rename moved", "left": "/remove " + mention(miaMember), "described": "/topic Builds"} {
		channel := a.channel(t, ada, acme, name, nil)
		for _, member := range []uuid.UUID{onlyMember, butMember, miaMember} {
			a.addTo(t, ada, acme, channel.Id, member)
		}
		before := a.fingerprint(t)
		// The topic is everybody's to change, unlike the name (docs/specification.md 3.5).
		if name != "described" {
			refuses(command, a.run(t, but, acme, channel.Id, command))
			if a.fingerprint(t) != before {
				t.Errorf("%s: refused, but something changed", command)
			}
		}
		a.ran(t, only, acme, channel.Id, command)
	}
	if got := a.conversation(t, ada, acme, general.Id); got.ArchivedAt != nil {
		t.Errorf("the main channel is %+v", got)
	}

	// Sent later: by what the author may then, not by what they might when they wrote it.
	split(openapi.ChannelsMentionAll)
	refuses("a message with @channel", a.call(t, but, http.MethodPost, conversationPath(acme, general.Id, "/messages"), object{"clientId": uuid.NewString(), "body": "<@channel> lunch"}))
	later := a.schedule(t, only, acme, general.Id, object{"body": "<@channel> lunch"})
	stays := a.schedule(t, ada, acme, general.Id, object{"body": "<@channel> dinner"})
	a.allow(t, ada, acme, onlyRole, allBut(openapi.ChannelsMentionAll)...)
	a.startWorker(t)
	a.due(t)
	eventually(t, "both scheduled messages are dealt with", func() bool {
		return a.count(t, "select count(*) from scheduled_messages where state = 'pending'") == 0
	})
	listed := a.scheduledOf(t, only, acme)
	if len(listed) != 1 || listed[0].Id != later.Id || listed[0].Failure == nil || *listed[0].Failure != openapi.ScheduledMessageFailureMentionNotAllowed {
		t.Errorf("the scheduled message of who lost the permission: %+v", listed)
	}
	if n := a.count(t, "select count(*) from messages where body like '%dinner'"); n != 1 || stays.State != openapi.Pending {
		t.Errorf("%d messages of who may still", n)
	}

	// A webhook and a workflow mention a channel only if whoever says so may.
	hook := func(mentions bool) object {
		return object{"bot": object{"name": "Loud " + uuid.NewString()[:8]}, "mentionChannel": mentions}
	}
	flow := func(mentions bool) object {
		return object{"name": "Alarm " + uuid.NewString()[:8], "trigger": object{"kind": "manual"}, "steps": []object{sendStep("Alarm", nil)},
			"bot": object{"name": "Alarm " + uuid.NewString()[:8]}, "mentionChannel": mentions}
	}
	webhooks, flows := conversationPath(acme, general.Id, "/webhooks"), spacePath(acme, "/workflows")
	split(openapi.ChannelsMentionAll)
	a.allow(t, ada, acme, onlyRole, openapi.ChannelsMentionAll, openapi.IntegrationsManage)
	refuses("a webhook that mentions a channel", a.call(t, but, http.MethodPost, webhooks, hook(true)))
	refuses("a workflow that mentions a channel", a.call(t, but, http.MethodPost, flows, flow(true)))
	for _, who := range []*person{but, only} {
		into[openapi.CreatedIncomingWebhook](t, a.call(t, who, http.MethodPost, webhooks, hook(who == only)), http.StatusCreated)
		savedWorkflow(t, a.call(t, who, http.MethodPost, flows, flow(who == only)), http.StatusCreated)
	}
	split(openapi.IntegrationsManage)
	refuses("a webhook", a.call(t, but, http.MethodPost, webhooks, hook(false)))
	refuses("a workflow", a.call(t, but, http.MethodPost, flows, flow(false)))
	into[openapi.CreatedIncomingWebhook](t, a.call(t, only, http.MethodPost, webhooks, hook(false)), http.StatusCreated)
}

// Whom the server looks for by what they may, it finds with a role of the space as well, and leaves out whose role allows
// less than members may.
func TestWhoeverMayIsFoundByTheirRole(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, max, nora, mia := a.person(t, "ada"), a.person(t, "max"), a.person(t, "nora"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.spaceSettings(t, ada, acme, object{"membersMayInvite": true})
	maxMember := a.joinWith(t, ada, acme, max, openapi.MembersInvite, openapi.ChannelsManage)
	noraMember := a.joinWith(t, ada, acme, nora)
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)

	posters := into[openapi.ConversationMemberList](t, a.call(t, ada, http.MethodGet, conversationPath(acme, general.Id, "/members")+"?posters=true", nil), http.StatusOK)
	var found []string
	for _, one := range posters.Items {
		found = append(found, one.Member.Name)
	}
	if !slices.Equal(found, []string{"Ada", "Max"}) {
		t.Errorf("%v may post anywhere", found)
	}

	// Who sees the invitations hears of a new one: Max by his role, Mia as members may; Nora's role allows less.
	l := a.startRealtime(t)
	adaTab, maxTab, noraTab, miaTab := l.open(t, ada), l.open(t, max), l.open(t, nora), l.open(t, mia)
	a.invite(t, ada, acme, "new@example.com")
	for _, b := range []*tab{adaTab, maxTab, miaTab} {
		b.hears(t, "invitations.changed")
	}
	l.quiet(t, adaTab, maxTab, noraTab, miaTab)
	a.spaceSettings(t, ada, acme, object{"membersMayInvite": false})
	for _, b := range []*tab{adaTab, maxTab, noraTab, miaTab} {
		b.awaits(t, "space.changed")
	}
	a.giveRole(t, ada, acme, noraMember, a.member(t, ada, acme, maxMember).CustomRole.Id)
	for _, b := range []*tab{adaTab, maxTab, miaTab} {
		b.hears(t, "members.changed")
	}
	noraTab.hears(t, "members.changed", "memberships.changed")
	a.invite(t, ada, acme, "newer@example.com")
	for _, b := range []*tab{adaTab, maxTab, noraTab} {
		b.hears(t, "invitations.changed")
	}
	l.quiet(t, adaTab, maxTab, noraTab, miaTab)
}
