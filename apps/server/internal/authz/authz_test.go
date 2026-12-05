package authz_test

import (
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
)

func member(role authz.Role) authz.Member {
	return authz.Member{ID: uuid.New(), Role: role}
}

// The table of docs/spezifikation.md 3.3, row by row.
func TestActionsOnTheSpace(t *testing.T) {
	open := authz.Settings{MembersMayInvite: true}
	closed := authz.Settings{}
	cases := []struct {
		name                 string
		action               authz.Action
		settings             authz.Settings
		owner, admin, member bool
	}{
		{"change settings", authz.UpdateSpace, open, true, true, false},
		{"delete the space", authz.DeleteSpace, open, true, false, false},
		{"invite, members may", authz.Invite, open, true, true, true},
		{"invite, members may not", authz.Invite, closed, true, true, false},
		{"an action nobody defined", authz.Action(999), open, false, false, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			for role, want := range map[authz.Role]bool{
				authz.RoleOwner: tc.owner, authz.RoleAdmin: tc.admin, authz.RoleMember: tc.member,
				// A role v1 never assigns has no rights at all.
				"guest": false, "": false,
			} {
				if got := member(role).Can(tc.action, tc.settings); got != want {
					t.Errorf("%q: allowed = %t, want %t", role, got, want)
				}
			}
		})
	}
}

func TestOnlyOwnersAppointAndDemoteOwners(t *testing.T) {
	roles := []authz.Role{authz.RoleOwner, authz.RoleAdmin, authz.RoleMember}
	for _, actor := range roles {
		for _, current := range roles {
			for _, next := range roles {
				want := actor == authz.RoleOwner ||
					(actor == authz.RoleAdmin && current != authz.RoleOwner && next != authz.RoleOwner)
				if got := member(actor).CanSetRole(current, next); got != want {
					t.Errorf("%s changes %s to %s: allowed = %t, want %t", actor, current, next, got, want)
				}
			}
		}
		for _, invalid := range []authz.Role{"guest", "", "root"} {
			if member(actor).CanSetRole(authz.RoleMember, invalid) {
				t.Errorf("%s may assign the role %q, which v1 does not have", actor, invalid)
			}
		}
	}
}

func TestAdminsManageEverybodyButOwners(t *testing.T) {
	cases := []struct {
		actor, target authz.Role
		want          bool
	}{
		{authz.RoleOwner, authz.RoleOwner, true},
		{authz.RoleOwner, authz.RoleAdmin, true},
		{authz.RoleOwner, authz.RoleMember, true},
		{authz.RoleAdmin, authz.RoleOwner, false},
		{authz.RoleAdmin, authz.RoleAdmin, true},
		{authz.RoleAdmin, authz.RoleMember, true},
		{authz.RoleMember, authz.RoleOwner, false},
		{authz.RoleMember, authz.RoleAdmin, false},
		{authz.RoleMember, authz.RoleMember, false},
	}
	for _, tc := range cases {
		if got := member(tc.actor).CanManage(tc.target); got != tc.want {
			t.Errorf("%s manages %s: allowed = %t, want %t", tc.actor, tc.target, got, tc.want)
		}
	}
}

func TestMembersSeeOnlyTheirOwnAddress(t *testing.T) {
	other := uuid.New()
	for role, want := range map[authz.Role]bool{authz.RoleOwner: true, authz.RoleAdmin: true, authz.RoleMember: false} {
		actor := member(role)
		if got := actor.SeesEmail(other); got != want {
			t.Errorf("%s sees the address of somebody else: %t, want %t", role, got, want)
		}
		if !actor.SeesEmail(actor.ID) {
			t.Errorf("%s does not see their own address", role)
		}
	}
}
