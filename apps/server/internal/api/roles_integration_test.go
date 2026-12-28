//go:build integration

package api_test

import (
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
)

func rolePath(space openapi.Space, role uuid.UUID) string {
	return spacePath(space, "/roles/", role.String())
}

// allPermissions are the permissions there are, in the order they are listed everywhere.
func allPermissions() []openapi.Permission {
	all := make([]openapi.Permission, 0)
	for _, permission := range authz.Permissions() {
		all = append(all, openapi.Permission(permission))
	}
	return all
}

// allBut are all permissions without these.
func allBut(missing ...openapi.Permission) []openapi.Permission {
	return slices.DeleteFunc(allPermissions(), func(one openapi.Permission) bool { return slices.Contains(missing, one) })
}

// newRole makes a role of the space with these permissions, as who.
func (a *app) newRole(t *testing.T, who *person, space openapi.Space, name string, permissions ...openapi.Permission) openapi.SpaceRole {
	t.Helper()
	if permissions == nil {
		permissions = []openapi.Permission{}
	}
	return into[openapi.SpaceRole](t, a.call(t, who, http.MethodPost, spacePath(space, "/roles"), object{"name": name, "permissions": permissions}), http.StatusCreated)
}

// giveRole gives a member a role of the space, as who.
func (a *app) giveRole(t *testing.T, who *person, space openapi.Space, member, role uuid.UUID) openapi.Member {
	t.Helper()
	return into[openapi.Member](t, a.call(t, who, http.MethodPatch, memberPath(space, member), object{"roleId": role}), http.StatusOK)
}

// allow changes what a role allows, as who, whatever version it has.
func (a *app) allow(t *testing.T, who *person, space openapi.Space, role uuid.UUID, permissions ...openapi.Permission) openapi.SpaceRole {
	t.Helper()
	if permissions == nil {
		permissions = []openapi.Permission{}
	}
	return into[openapi.SpaceRole](t, a.changeRole(t, who, space, role, object{"permissions": permissions}), http.StatusOK)
}

// changeRole sends a change to a role as who, based on the version it has now.
func (a *app) changeRole(t *testing.T, who *person, space openapi.Space, role uuid.UUID, body object) answer {
	t.Helper()
	read := into[openapi.SpaceRole](t, a.call(t, who, http.MethodGet, rolePath(space, role), nil), http.StatusOK)
	return a.call(t, who, http.MethodPatch, rolePath(space, role), body, ifMatch(read.Etag))
}

// joinWith lets who into the space, with a role of the space of their own that allows exactly these permissions.
func (a *app) joinWith(t *testing.T, owner *person, space openapi.Space, who *person, permissions ...openapi.Permission) uuid.UUID {
	t.Helper()
	member := a.join(t, owner, space, who, "member")
	role := a.newRole(t, owner, space, "Role of "+who.name, permissions...)
	a.giveRole(t, owner, space, member.Id, role.Id)
	return member.Id
}

// roles reads the roles of the space as who.
func (a *app) roles(t *testing.T, who *person, space openapi.Space) openapi.SpaceRoleList {
	t.Helper()
	return into[openapi.SpaceRoleList](t, a.call(t, who, http.MethodGet, spacePath(space, "/roles"), nil), http.StatusOK)
}

// held is the role a member has, as who sees it: the name of a role of the space, or that of the built-in one.
func (a *app) held(t *testing.T, who *person, space openapi.Space, member uuid.UUID) string {
	t.Helper()
	read := a.member(t, who, space, member)
	if read.CustomRole != nil {
		return read.CustomRole.Name
	}
	return string(read.Role)
}

// Owners make the roles of a space; everybody but a guest reads them, with what each of them allows and how many have it.
func TestOwnersMakeTheRolesOfASpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, sam, mia, gil := a.person(t, "ada"), a.person(t, "sam"), a.person(t, "mia"), a.person(t, "gil")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, sam, "admin")
	miaMember := a.join(t, ada, acme, mia, "member").Id
	a.guest(t, ada, acme, gil, a.channel(t, ada, acme, "lobby", nil).Id)
	a.bot(t, ada, acme, "Deploy")
	a.spaceSettings(t, ada, acme, object{"membersMayInvite": false, "membersMayAddEmoji": false, "guestsMayMentionChannel": true})

	made := a.call(t, ada, http.MethodPost, spacePath(acme, "/roles"), object{
		"name": "  Moderator ", "description": "Keeps order", "permissions": []string{"messages.moderate", "channels.create", "messages.moderate"},
	})
	role := into[openapi.SpaceRole](t, made, http.StatusCreated)
	if role.Name != "Moderator" || role.Description != "Keeps order" || role.MemberCount != 0 ||
		!slices.Equal(role.Permissions, []openapi.Permission{openapi.ChannelsCreate, openapi.MessagesModerate}) {
		t.Errorf("created: %+v", role)
	}
	if made.header.Get("Location") != rolePath(acme, role.Id) || made.header.Get("ETag") != role.Etag {
		t.Errorf("created with Location %q and ETag %q", made.header.Get("Location"), made.header.Get("ETag"))
	}
	a.giveRole(t, ada, acme, miaMember, role.Id)
	other := a.newRole(t, ada, acme, "Archivist")

	for _, who := range []*person{ada, sam, mia} {
		list := a.roles(t, who, acme)
		var builtIn []string
		for _, one := range list.BuiltIn {
			builtIn = append(builtIn, fmt.Sprint(one.Role, " ", one.MemberCount, " ", len(one.Permissions)))
		}
		// Members may create channels and use @channel here, guests the latter; the bot is nobody to give a role to.
		if want := []string{"owner 1 15", "admin 1 14", "member 0 2", "guest 1 1"}; !slices.Equal(builtIn, want) {
			t.Errorf("%s reads the built-in roles %q, want %q", who.name, builtIn, want)
		}
		if len(list.Items) != 2 || list.Items[0].Id != other.Id || list.Items[1].Id != role.Id || list.Items[1].MemberCount != 1 {
			t.Errorf("%s reads the roles %+v", who.name, list.Items)
		}
		if got := into[openapi.SpaceRole](t, a.call(t, who, http.MethodGet, rolePath(acme, role.Id), nil), http.StatusOK); got.MemberCount != 1 || got.Etag != role.Etag {
			t.Errorf("%s reads the role %+v", who.name, got)
		}
	}
	for _, path := range []string{spacePath(acme, "/roles"), rolePath(acme, role.Id)} {
		if got := a.call(t, gil, http.MethodGet, path, nil); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("a guest reads %s: status %d, body %q", path, got.status, got.body)
		}
	}

	// Changed by whoever has read what is there.
	if got := a.call(t, ada, http.MethodPatch, rolePath(acme, role.Id), object{"name": "Host"}); !got.failed(t, http.StatusPreconditionRequired, "precondition_required") {
		t.Errorf("changed without a version: status %d, body %q", got.status, got.body)
	}
	changed := into[openapi.SpaceRole](t, a.call(t, ada, http.MethodPatch, rolePath(acme, role.Id), object{"name": "Host"}, ifMatch(role.Etag)), http.StatusOK)
	if changed.Name != "Host" || changed.Description != "Keeps order" || len(changed.Permissions) != 2 || changed.Etag == role.Etag || changed.MemberCount != 1 {
		t.Errorf("changed: %+v", changed)
	}
	for method, body := range map[string]any{http.MethodPatch: object{"name": "Late"}, http.MethodDelete: nil} {
		if got := a.call(t, ada, method, rolePath(acme, role.Id), body, ifMatch(role.Etag)); !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
			t.Errorf("%s with the version from before: status %d, body %q", method, got.status, got.body)
		}
	}
	// What is there already changes nothing, and is no entry of the log.
	same := into[openapi.SpaceRole](t, a.call(t, ada, http.MethodPatch, rolePath(acme, role.Id), object{"name": "Host", "permissions": changed.Permissions}, ifMatch(changed.Etag)), http.StatusOK)
	if n := a.audits(t, acme, "role.updated"); same.Etag != changed.Etag || n != 1 {
		t.Errorf("the same once more: version %s after %s, %d entries of the log", same.Etag, changed.Etag, n)
	}
}

func TestARoleIsCheckedBeforeItIsMade(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	globex := a.space(t, ada, "globex")
	host := a.newRole(t, ada, acme, "Äußerer Host")
	other := a.newRole(t, ada, acme, "Other")

	for name, attempt := range map[string]struct {
		body   object
		fields []string
	}{
		"no name":              {object{"name": " ", "permissions": []string{}}, []string{"name: required"}},
		"a long name":          {object{"name": strings.Repeat("ä", 41), "permissions": []string{}}, []string{"name: too_long"}},
		"a long description":   {object{"name": "Host", "description": strings.Repeat("a", 251), "permissions": []string{}}, []string{"description: too_long"}},
		"no permissions":       {object{"name": "Host"}, []string{"permissions: required"}},
		"a permission unknown": {object{"name": "Host", "permissions": []string{"messages.moderate", "space.delete"}}, []string{"permissions: invalid"}},
		"called like Owner":    {object{"name": "OWNER", "permissions": []string{}}, []string{"name: reserved"}},
		"called like Mitglied": {object{"name": "mitglied", "permissions": []string{}}, []string{"name: reserved"}},
		"called like Gast":     {object{"name": "Gast", "permissions": []string{}}, []string{"name: reserved"}},
	} {
		got := a.call(t, ada, http.MethodPost, spacePath(acme, "/roles"), attempt.body)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), attempt.fields) {
			t.Errorf("%s: status %d, fields %v, want %v", name, got.status, got.fields(t), attempt.fields)
		}
	}
	if got := a.changeRole(t, ada, acme, other.Id, object{"name": "Admin"}); !slices.Equal(got.fields(t), []string{"name: reserved"}) {
		t.Errorf("renamed like a built-in role: status %d, body %q", got.status, got.body)
	}

	// A name is there once per space, however it is written.
	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/roles"), object{"name": "äUSSERER host", "permissions": []string{}}); got.status != http.StatusCreated {
		t.Errorf("a name that only reads alike: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/roles"), object{"name": "äUßERER HOST", "permissions": []string{}}); !got.failed(t, http.StatusConflict, "role_name_taken") {
		t.Errorf("a name that is there: status %d, body %q", got.status, got.body)
	}
	if got := a.changeRole(t, ada, acme, other.Id, object{"name": "ÄUßERER HOST"}); !got.failed(t, http.StatusConflict, "role_name_taken") {
		t.Errorf("renamed to a name that is there: status %d, body %q", got.status, got.body)
	}
	into[openapi.SpaceRole](t, a.changeRole(t, ada, acme, host.Id, object{"name": "ÄUßERER HOST"}), http.StatusOK)
	a.newRole(t, ada, globex, "Other")

	// Fifty, and no more.
	a.sql(t, `insert into space_roles (space_id, id, name) select $1, gen_random_uuid(), 'Role ' || n from generate_series(1, $2::integer) n`, acme.Id, 50-3)
	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/roles"), object{"name": "One more", "permissions": []string{}}); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("the 51st role: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, rolePath(acme, other.Id), nil, ifMatch(other.Etag)); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	a.newRole(t, ada, acme, "One more")
}

// Nobody gives more than they have (docs/specification.md 3.3): who manages the members acts only on somebody whose role
// allows nothing they lack, and gives no other role, to others as little as to themselves.
func TestNobodyGivesMoreThanTheyHave(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, max, sam := a.person(t, "ada"), a.person(t, "max"), a.person(t, "sam")
	acme := a.space(t, ada, "acme")
	globex := a.space(t, ada, "globex")
	// Members may invite here, so a role that allows it is nothing more than they have, also for Max, who may not himself.
	a.spaceSettings(t, ada, acme, object{"membersMayInvite": true, "membersMayManageBots": false})
	maxMember := a.join(t, ada, acme, max, "member").Id
	a.join(t, ada, acme, sam, "admin")
	manager := a.newRole(t, ada, acme, "Manager", openapi.MembersManage, openapi.MessagesModerate)
	a.giveRole(t, ada, acme, maxMember, manager.Id)
	covered := map[string]uuid.UUID{
		"nothing":        a.newRole(t, ada, acme, "Nothing").Id,
		"moderates":      a.newRole(t, ada, acme, "Moderates", openapi.MessagesModerate).Id,
		"like a member":  a.newRole(t, ada, acme, "Invites", openapi.MembersInvite, openapi.EmojiAdd).Id,
		"the same as he": manager.Id,
	}
	stronger := map[string]uuid.UUID{
		"manages channels": a.newRole(t, ada, acme, "Channels", openapi.ChannelsManage).Id,
		"manages bots too": a.newRole(t, ada, acme, "Bots", openapi.MessagesModerate, openapi.IntegrationsManage).Id,
		"reads the log":    a.newRole(t, ada, acme, "Auditor", openapi.AuditRead).Id,
		"everything":       a.newRole(t, ada, acme, "Everything", allPermissions()...).Id,
	}
	refused := func(what string, who *person, method, path string, body any) {
		t.Helper()
		before := a.fingerprint(t)
		if got := a.call(t, who, method, path, body); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s: status %d, body %q", what, got.status, got.body)
		}
		if a.fingerprint(t) != before {
			t.Errorf("%s: refused, but something changed", what)
		}
	}
	done := func(what string, who *person, method, path string, body any) {
		t.Helper()
		if got := a.call(t, who, method, path, body); got.status >= 300 {
			t.Errorf("%s: status %d, body %q", what, got.status, got.body)
		}
	}

	mia := a.person(t, "mia")
	miaMember := a.join(t, ada, acme, mia, "member").Id
	path := memberPath(acme, miaMember)
	for name, role := range covered {
		done("gives a role that is "+name, max, http.MethodPatch, path, object{"roleId": role})
		done("takes a role that is "+name, max, http.MethodPatch, path, object{"role": "member"})
	}
	for name, role := range stronger {
		refused("gives a role that "+name, max, http.MethodPatch, path, object{"roleId": role})
		refused("gives himself a role that "+name, max, http.MethodPatch, memberPath(acme, maxMember), object{"roleId": role})

		// And whoever has such a role is out of his reach.
		a.giveRole(t, ada, acme, miaMember, role)
		refused("takes a role that "+name, max, http.MethodPatch, path, object{"role": "member"})
		refused("replaces a role that "+name, max, http.MethodPatch, path, object{"roleId": covered["nothing"]})
		refused("deactivates somebody who "+name, max, http.MethodPatch, path, object{"status": "deactivated"})
		refused("removes somebody who "+name, max, http.MethodDelete, path, nil)
		a.setStatus(t, ada, acme, miaMember, "deactivated")
		refused("reactivates somebody who "+name, max, http.MethodPatch, path, object{"status": "active"})
		a.setStatus(t, ada, acme, miaMember, "active")
		done("the owner takes it", ada, http.MethodPatch, path, object{"role": "member"})
	}
	for _, role := range []string{"admin", "owner"} {
		refused("makes somebody "+role, max, http.MethodPatch, path, object{"role": role})
		refused("makes himself "+role, max, http.MethodPatch, memberPath(acme, maxMember), object{"role": role})
	}
	// A guest is made by who also manages the guests.
	refused("makes somebody a guest", max, http.MethodPatch, path, object{"role": "guest"})

	// An admin reads no audit log, and gives nobody a role that does.
	refused("an admin gives a role that reads the log", sam, http.MethodPatch, path, object{"roleId": stronger["reads the log"]})
	refused("an admin gives a role with everything", sam, http.MethodPatch, path, object{"roleId": stronger["everything"]})
	done("an admin gives a role that manages bots", sam, http.MethodPatch, path, object{"roleId": stronger["manages bots too"]})
	done("and takes it", sam, http.MethodPatch, path, object{"role": "member"})

	// What members may is nobody's to protect, until the space takes it from them: then the role is stronger than Max.
	a.giveRole(t, max, acme, miaMember, covered["like a member"])
	a.spaceSettings(t, ada, acme, object{"membersMayInvite": false})
	refused("takes a role that invites where members do not", max, http.MethodPatch, path, object{"role": "member"})
	done("the owner takes it", ada, http.MethodPatch, path, object{"role": "member"})

	// Two roles at once leave open which; one of another space, or none, is not there.
	if got := a.call(t, ada, http.MethodPatch, path, object{"role": "admin", "roleId": manager.Id}); !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"roleId: invalid"}) {
		t.Errorf("two roles at once: status %d, body %q", got.status, got.body)
	}
	// null names no role, and is not taken for a change that asks for none.
	a.giveRole(t, ada, acme, miaMember, covered["nothing"])
	for _, body := range []object{{"roleId": nil}, {"roleId": nil, "role": "member"}, {"roleId": nil, "displayName": "Mia"}, {"roleId": "none"}} {
		before := a.fingerprint(t)
		if got := a.call(t, ada, http.MethodPatch, path, body); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%v: status %d, body %q", body, got.status, got.body)
		}
		if a.fingerprint(t) != before {
			t.Errorf("%v changed something", body)
		}
	}
	done("the owner takes it", ada, http.MethodPatch, path, object{"role": "member"})
	foreign := a.newRole(t, ada, globex, "Foreign")
	for what, role := range map[string]uuid.UUID{"of another space": foreign.Id, "that does not exist": uuid.New()} {
		for _, who := range []*person{ada, max} {
			if got := a.call(t, who, http.MethodPatch, path, object{"roleId": role}); !got.failed(t, http.StatusNotFound, "not_found") {
				t.Errorf("%s gives a role %s: status %d, body %q", who.name, what, got.status, got.body)
			}
		}
		refused("a member asks for a role "+what, mia, http.MethodPatch, path, object{"roleId": role})
		if got := a.call(t, ada, http.MethodGet, spacePath(acme, "/members?roleId="+role.String()), nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("the members with a role %s: status %d, body %q", what, got.status, got.body)
		}
	}
	if got := a.held(t, ada, acme, miaMember); got != "member" {
		t.Errorf("mia ends as %s", got)
	}
	// What goes along with a member is told only to whoever may remove them.
	into[openapi.SpaceRole](t, a.changeRole(t, ada, acme, manager.Id, object{"permissions": []string{"members.manage", "members.invite"}}), http.StatusOK)
	for name, role := range stronger {
		for _, reach := range []bool{true, false} {
			if reach {
				done("mia is a plain member", ada, http.MethodPatch, path, object{"role": "member"})
			} else {
				a.giveRole(t, ada, acme, miaMember, role)
			}
			got := a.member(t, max, acme, miaMember)
			for what, number := range map[string]*int{
				"channels as the only member": got.PrivateChannelsAsOnlyMember, "channels as the only active one": got.PrivateChannelsAsOnlyActiveMember,
				"invitations": got.OpenInvitations,
			} {
				if told := number != nil; told != reach {
					t.Errorf("max reads the %s that go along with mia (%s: %t): %t", what, name, !reach, told)
				}
			}
		}
		done("the owner takes it", ada, http.MethodPatch, path, object{"role": "member"})
	}
	// Max may give up what he has, and has nothing left to give it back with.
	done("gives up his role", max, http.MethodPatch, memberPath(acme, maxMember), object{"role": "member"})
	refused("takes it again", max, http.MethodPatch, memberPath(acme, maxMember), object{"roleId": manager.Id})
}

// Whoever manages the space switches a permission of everybody only if they have it themselves: a setting would otherwise
// lead past what they may give (docs/specification.md 3.3, 3.15).
func TestASettingGivesNothingWhoeverSwitchesItLacks(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, max, sam := a.person(t, "ada"), a.person(t, "max"), a.person(t, "sam")
	acme := a.space(t, ada, "acme")
	a.spaceSettings(t, ada, acme, closedToMembers)
	maxMember := a.joinWith(t, ada, acme, max, openapi.SpaceManage)
	a.join(t, ada, acme, sam, "admin")
	role := a.member(t, ada, acme, maxMember).CustomRole.Id
	change := func(who *person, body object) answer {
		t.Helper()
		current := into[openapi.Space](t, a.call(t, who, http.MethodGet, spacePath(acme), nil), http.StatusOK)
		return a.call(t, who, http.MethodPatch, spacePath(acme), body, ifMatch(current.Etag))
	}
	for setting, permission := range map[string]openapi.Permission{
		"membersMayInvite": openapi.MembersInvite, "membersMayCreateChannels": openapi.ChannelsCreate,
		"membersMayMentionChannel": openapi.ChannelsMentionAll, "membersMayManageBots": openapi.IntegrationsManage,
		"membersMayManageGroups": openapi.GroupsCreate, "membersMayAddEmoji": openapi.EmojiAdd,
		"guestsMayMentionChannel": openapi.ChannelsMentionAll,
	} {
		for _, on := range []bool{true, false} {
			a.allow(t, ada, acme, role, allBut(permission)...)
			before := a.fingerprint(t)
			if got := change(max, object{"name": "Mine", "settings": object{setting: on}}); !got.failed(t, http.StatusForbidden, "forbidden") {
				t.Errorf("%s = %t by somebody without %s: status %d, body %q", setting, on, permission, got.status, got.body)
			}
			if a.fingerprint(t) != before {
				t.Errorf("%s = %t was refused and changed something", setting, on)
			}
			// What is there already is no change, and the rest of the form goes through.
			into[openapi.Space](t, change(max, object{"name": fmt.Sprint(setting, on), "settings": object{setting: !on}}), http.StatusOK)
			a.allow(t, ada, acme, role, openapi.SpaceManage, permission)
			into[openapi.Space](t, change(max, object{"settings": object{setting: on}}), http.StatusOK)
		}
	}
	// Whether the space is open to applications is for its owners, whatever a role allows.
	a.allow(t, ada, acme, role, allPermissions()...)
	for _, who := range []*person{max, sam} {
		if got := change(who, object{"settings": object{"membersMayConnectApps": true}}); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s opens the space to applications: status %d, body %q", who.name, got.status, got.body)
		}
	}
	into[openapi.Space](t, change(sam, object{"settings": openToMembers}), http.StatusOK)
}

// A role gets stronger, or goes, while somebody who may no longer give it does so: whoever comes second goes by what is
// there then.
func TestARoleIsGivenAsItIsAtThatMoment(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, max, mia := a.person(t, "ada"), a.person(t, "max"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	maxMember := a.joinWith(t, ada, acme, max, openapi.MembersManage)
	miaMember := a.join(t, ada, acme, mia, "member").Id
	light := a.newRole(t, ada, acme, "Light")
	give := func() answer {
		return a.call(t, max, http.MethodPatch, memberPath(acme, miaMember), object{"roleId": light.Id})
	}
	const strengthen = "update space_roles set permissions = '{space.manage}', version = version + 1 where id = $1"
	if got := a.whileLocked(t, "spaces", acme.Id, give, strengthen, light.Id); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("given while an owner strengthens it: status %d, body %q", got.status, got.body)
	}
	a.allow(t, ada, acme, light.Id)
	const weaken = "update space_roles set permissions = '{}' where id = (select role_id from memberships where id = $1)"
	if got := a.whileLocked(t, "spaces", acme.Id, give, weaken, maxMember); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("given while an owner takes the right to give it: status %d, body %q", got.status, got.body)
	}
	a.allow(t, ada, acme, a.member(t, ada, acme, maxMember).CustomRole.Id, openapi.MembersManage)
	if got := a.whileLocked(t, "spaces", acme.Id, give, "delete from space_roles where id = $1", light.Id); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("given while an owner deletes it: status %d, body %q", got.status, got.body)
	}
	if got := a.held(t, ada, acme, miaMember); got != "member" {
		t.Errorf("mia ends as %s", got)
	}
}

// Making a role waits for whoever is changing the space: of two at once, the second goes by how many there are then, and by
// what they still are.
func TestARoleIsMadeByWhoIsAnOwnerAtThatMoment(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, eve := a.person(t, "ada"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	eveMember := a.join(t, ada, acme, eve, "owner").Id
	a.sql(t, `insert into space_roles (space_id, id, name)
		select $1, gen_random_uuid(), 'Role ' || n from generate_series(1, 49) n`, acme.Id)
	count := func() int {
		return a.count(t, "select count(*) from space_roles where space_id = $1", acme.Id)
	}
	create := func(name string) func() answer {
		return func() answer {
			return a.call(t, eve, http.MethodPost, spacePath(acme, "/roles"), object{"name": name, "permissions": []string{}})
		}
	}
	const another = "insert into space_roles (space_id, id, name) values ($1, gen_random_uuid(), 'Role 50')"
	if got := a.whileLocked(t, "spaces", acme.Id, create("One too many"), another, acme.Id); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("made while somebody makes the last one: status %d, body %q", got.status, got.body)
	}
	a.sql(t, "delete from space_roles where space_id = $1 and name = 'Role 50'", acme.Id)
	const demote = "update memberships set role = 'admin' where id = $1"
	if got := a.whileLocked(t, "spaces", acme.Id, create("Hers"), demote, eveMember); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("made while she is demoted: status %d, body %q", got.status, got.body)
	}
	if got := count(); got != 49 {
		t.Errorf("the space has %d roles", got)
	}
}

// The members of a group come with the role of the space, as in the list of members.
func TestAGroupNamesTheRolesOfItsMembers(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member").Id
	host := a.newRole(t, ada, acme, "Host")
	a.giveRole(t, ada, acme, miaMember, host.Id)
	group := a.group(t, ada, acme, "crew", nil)
	path := groupPath(acme, group.Id, "/members/", miaMember.String())
	named := openapi.CustomRole{Id: host.Id, Name: "Host"}
	if added := into[openapi.GroupMember](t, a.call(t, ada, http.MethodPut, path, nil), http.StatusCreated); added.CustomRole == nil || *added.CustomRole != named {
		t.Errorf("added with the role %+v", added.CustomRole)
	}
	list := into[openapi.GroupMemberList](t, a.call(t, mia, http.MethodGet, groupPath(acme, group.Id, "/members"), nil), http.StatusOK)
	if len(list.Items) != 1 || list.Items[0].Role != openapi.RoleMember || list.Items[0].CustomRole == nil || *list.Items[0].CustomRole != named {
		t.Errorf("the group has %+v", list.Items)
	}
}

// Inviting an address again renews its open invitation, whoever sent it: that takes what sending one again does, not only
// what the new invitation needs. Otherwise somebody who may only invite guests would make a guest of whom others invited as
// a member.
func TestWhoeverInvitesOnlyGuestsRenewsNoInvitation(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, max, kim := a.person(t, "ada"), a.person(t, "max"), a.person(t, "kim")
	acme := a.space(t, ada, "acme")
	a.spaceSettings(t, ada, acme, object{"membersMayInvite": false})
	channel := a.channel(t, ada, acme, "project", nil)
	a.joinWith(t, ada, acme, max, openapi.GuestsManage)
	a.joinWith(t, ada, acme, kim, openapi.GuestsManage, openapi.MembersInvite)
	asGuest := func(who *person, email string) answer {
		return a.inviteGuest(t, who, acme, email, []uuid.UUID{channel.Id}, nil)
	}

	invited := a.invite(t, ada, acme, "new@example.com")
	into[openapi.Invitation](t, asGuest(max, "guest@example.com"), http.StatusCreated)
	for what, email := range map[string]string{"a member": "new@example.com", "a member, in capitals": "NEW@Example.com", "his own guest": "guest@example.com"} {
		before := a.fingerprint(t)
		if got := asGuest(max, email); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("max renews the invitation of %s: status %d, body %q", what, got.status, got.body)
		}
		if a.fingerprint(t) != before {
			t.Errorf("max was refused to renew the invitation of %s, but something changed", what)
		}
	}
	// Whoever may invite members as well renews it, and the address has one invitation as before.
	if renewed := into[openapi.Invitation](t, asGuest(kim, "new@example.com"), http.StatusCreated); renewed.Id != invited.Id || renewed.Role != openapi.InvitedRoleGuest {
		t.Errorf("kim's invitation = %+v, want %s renewed for a guest", renewed, invited.Id)
	}
	// One that has ended is nobody's any more.
	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/invitations/", invited.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("revoke: status %d, body %q", got.status, got.body)
	}
	into[openapi.Invitation](t, asGuest(max, "new@example.com"), http.StatusCreated)
	a.sql(t, "update invitations set expires_at = now() - interval '1 minute' where space_id = $1", acme.Id)
	into[openapi.Invitation](t, asGuest(max, "new@example.com"), http.StatusCreated)
}
