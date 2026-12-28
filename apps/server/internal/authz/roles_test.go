package authz_test

import (
	"slices"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
)

// own is a role of the space with these permissions, as somebody has it.
func own(permissions ...authz.Permission) authz.Held {
	id, name := uuid.New(), "Moderator"
	stored := []string{}
	for _, permission := range permissions {
		stored = append(stored, string(permission))
	}
	return authz.Stored("member", &id, &name, stored)
}

// with is somebody with a role of the space with these permissions, in a space with these settings.
func with(settings authz.Settings, permissions ...authz.Permission) authz.Member {
	return authz.Member{ID: uuid.New()}.As(own(permissions...), settings)
}

// A role of the space allows what is stored and nothing else, whatever the space allows everybody with the role Member:
// less than that as well as more.
func TestARoleOfTheSpaceAllowsWhatIsStored(t *testing.T) {
	for name, settings := range map[string]authz.Settings{"closed": {}, "open": allowed} {
		if got := with(settings).Permissions(); len(got) != 0 {
			t.Errorf("%s: a role without a permission has %v", name, got)
		}
		for _, permission := range authz.Permissions() {
			who := with(settings, permission)
			if got := who.Permissions(); !slices.Equal(got, []authz.Permission{permission}) {
				t.Errorf("%s: the role with %s has %v", name, permission, got)
			}
			for _, action := range ownerActions {
				if who.CanAsOwner(action) {
					t.Errorf("%s: the role with %s may do what is left to owners (%d)", name, permission, action)
				}
			}
			if who.SeesDeletedSpace() || who.SeesImportedAddress() || !who.SeesWholeSpace() || who.Role() != authz.RoleMember {
				t.Errorf("%s: the role with %s is not taken for a member", name, permission)
			}
		}
	}
	all := with(allowed, authz.Permissions()...)
	if !slices.Equal(all.Permissions(), authz.Permissions()) {
		t.Errorf("a role with everything has %v", all.Permissions())
	}
	for _, action := range ownerActions {
		if all.CanAsOwner(action) {
			t.Errorf("a role with every permission may do what is left to owners (%d)", action)
		}
	}
	if all.CanManage(authz.BuiltIn(authz.RoleOwner)) || all.CanSetRole(authz.BuiltIn(authz.RoleMember), authz.BuiltIn(authz.RoleOwner)) {
		t.Error("a role with every permission touches owners")
	}
}

// docs/specification.md 5.4: a permission this release does not know counts for nothing, and neither does a role that could
// not be read, or one a membership with another role has left.
func TestStoredRolesFailClosed(t *testing.T) {
	id, name := uuid.New(), "Moderator"
	unknown := authz.Stored("member", &id, &name, []string{"roles.manage", "messages.moderate", "", "MESSAGES.MODERATE"})
	if got := (authz.Member{}).As(unknown, allowed).Permissions(); !slices.Equal(got, []authz.Permission{authz.ModerateMessages}) {
		t.Errorf("with unknown permissions stored: %v", got)
	}
	if got := (authz.Member{}).As(authz.Stored("member", &id, nil, nil), allowed).Permissions(); len(got) != 0 {
		t.Errorf("a role that could not be read allows %v", got)
	}
	for _, role := range []string{"owner", "admin", "guest"} {
		left := authz.Stored(role, &id, &name, []string{"messages.moderate", "audit.read"})
		if left != authz.BuiltIn(authz.Role(role)) {
			t.Errorf("%s with a role of the space left behind = %+v", role, left)
		}
	}
	// Nobody can say that a role that could not be read is one they cover, though it allows nothing.
	manager := (authz.Member{ID: uuid.New()}).As(own(authz.ManageMembers), allowed)
	if !manager.CanManage(own()) || manager.CanManage(authz.Stored("member", &id, &name, nil)) {
		t.Error("whoever manages members reaches a role that could not be read, or not one that allows nothing")
	}
	if got := authz.Stored("member", nil, nil, nil); got != authz.BuiltIn(authz.RoleMember) {
		t.Errorf("a plain member = %+v", got)
	}
}

// docs/specification.md 3.3, nobody gives more than they have: who may act on somebody, and give a role, is decided by what
// the role allows beyond what Member does right now.
func TestNobodyGivesMoreThanTheyHave(t *testing.T) {
	plain, admin, owner, guest := authz.BuiltIn(authz.RoleMember), authz.BuiltIn(authz.RoleAdmin), authz.BuiltIn(authz.RoleOwner), authz.BuiltIn(authz.RoleGuest)
	hr, moderator, it := own(authz.ManageMembers, authz.InviteMembers), own(authz.ModerateMessages), own(authz.ManageIntegrations)
	auditor, inviter := own(authz.ReadAuditLog), own(authz.InviteMembers)
	closed, bots := authz.Settings{}, authz.Settings{MembersMayManageBots: true}
	as := func(held authz.Held, settings authz.Settings) authz.Member {
		return authz.Member{ID: uuid.New()}.As(held, settings)
	}
	for name, tc := range map[string]struct {
		actor   authz.Member
		target  authz.Held
		manages bool
		// gives is whether the actor makes a plain member one with the role of target.
		gives bool
	}{
		"HR, a plain member":                                      {as(hr, closed), plain, true, true},
		"HR, somebody with the same role":                         {as(hr, closed), hr, true, true},
		"HR, a role with less":                                    {as(hr, closed), inviter, true, true},
		"HR, a role with something else":                          {as(hr, closed), moderator, false, false},
		"HR, IT":                                                  {as(hr, closed), it, false, false},
		"HR, IT where members may do what IT may":                 {as(hr, bots), it, true, true},
		"HR, an admin":                                            {as(hr, closed), admin, false, false},
		"HR, an owner":                                            {as(hr, closed), owner, false, false},
		"HR, a guest":                                             {as(hr, closed), guest, true, false},
		"HR, a role without a permission":                         {as(hr, closed), own(), true, true},
		"somebody who manages no members, a plain member":         {as(moderator, closed), plain, false, false},
		"somebody who manages no members, their own role":         {as(moderator, closed), moderator, false, false},
		"an admin, a moderator":                                   {as(admin, closed), moderator, true, true},
		"an admin, an admin":                                      {as(admin, closed), admin, true, true},
		"an admin, somebody who reads the log":                    {as(admin, closed), auditor, false, false},
		"an admin, an owner":                                      {as(admin, closed), owner, false, false},
		"a copy of Admin, an admin":                               {as(own(authz.PermissionsOf(authz.BuiltIn(authz.RoleAdmin), authz.Settings{})...), closed), admin, true, true},
		"everything but one of what an admin may, an admin":       {as(own(slices.DeleteFunc(authz.PermissionsOf(authz.BuiltIn(authz.RoleAdmin), authz.Settings{}), func(p authz.Permission) bool { return p == authz.ManageEmoji })...), closed), admin, false, false},
		"an owner, somebody who reads the log":                    {as(owner, closed), auditor, true, true},
		"an owner, an owner":                                      {as(owner, closed), owner, true, true},
		"a plain member, a plain member":                          {as(plain, allowed), plain, false, false},
		"every permission, an owner":                              {as(own(authz.Permissions()...), closed), owner, false, false},
		"every permission, a role with a permission nobody knows": {as(own(authz.Permissions()...), closed), unknown(), false, false},
		"an owner, a role with a permission nobody knows":         {as(owner, closed), unknown(), true, true},
	} {
		if got := tc.actor.CanManage(tc.target); got != tc.manages {
			t.Errorf("%s: manages = %t, want %t", name, got, tc.manages)
		}
		if got := tc.actor.CanSetStatus(uuid.New(), tc.target); got != tc.manages {
			t.Errorf("%s: sets the status = %t, want %t", name, got, tc.manages)
		}
		if got := tc.actor.CanRemove(uuid.New(), tc.target); got != tc.manages {
			t.Errorf("%s: removes = %t, want %t", name, got, tc.manages)
		}
		if got := tc.actor.CanSetRole(plain, tc.target); got != tc.gives {
			t.Errorf("%s: gives = %t, want %t", name, got, tc.gives)
		}
		// Taking the role away takes what giving it does, except that a guest becomes nothing but a member, by whoever
		// manages the guests as well.
		if tc.target != guest {
			if got := tc.actor.CanSetRole(tc.target, plain); got != tc.manages {
				t.Errorf("%s: takes = %t, want %t", name, got, tc.manages)
			}
		}
	}
}

// unknown is a role with everything this release knows and something it does not.
func unknown() authz.Held {
	id, name := uuid.New(), "From tomorrow"
	return authz.Stored("member", &id, &name, []string{"messages.moderate", "roles.manage"})
}

// Nobody climbs by giving themselves another role: one's own is a role like that of anybody else.
func TestNobodyClimbs(t *testing.T) {
	hr := with(authz.Settings{}, authz.ManageMembers, authz.InviteMembers)
	mine := own(authz.ManageMembers, authz.InviteMembers)
	for name, next := range map[string]authz.Held{
		"admin": authz.BuiltIn(authz.RoleAdmin), "owner": authz.BuiltIn(authz.RoleOwner),
		"a role with one permission more": own(authz.ManageMembers, authz.InviteMembers, authz.ManageGuests),
	} {
		if hr.CanSetRole(mine, next) {
			t.Errorf("HR makes themselves %s", name)
		}
	}
	if !hr.CanSetRole(mine, authz.BuiltIn(authz.RoleMember)) {
		t.Error("HR may not step down")
	}
}

// Being a guest is no role of the space: a guest gets one only after becoming a member, and whoever has one becomes a guest
// by whoever covers it and manages the guests.
func TestAGuestHasNoRoleOfTheSpace(t *testing.T) {
	guest, plain, moderator := authz.BuiltIn(authz.RoleGuest), authz.BuiltIn(authz.RoleMember), own(authz.ModerateMessages)
	owner := in(authz.RoleOwner, authz.Settings{})
	if owner.CanSetRole(guest, moderator) {
		t.Error("a guest gets a role of the space")
	}
	id := uuid.New()
	if owner.CanSetRole(plain, authz.Held{Role: authz.RoleGuest, Own: &authz.SpaceRole{ID: id}}) || owner.CanSetRole(plain, authz.Held{Role: authz.RoleAdmin, Own: &authz.SpaceRole{ID: id}}) {
		t.Error("somebody has a role of the space next to another one")
	}
	if !owner.CanSetRole(moderator, guest) || !in(authz.RoleAdmin, authz.Settings{}).CanSetRole(moderator, guest) {
		t.Error("a member with a role of the space does not become a guest")
	}
	both := with(authz.Settings{}, authz.ManageMembers, authz.ManageGuests)
	if !both.CanSetRole(plain, guest) || !both.CanSetRole(guest, plain) || both.CanSetRole(moderator, guest) {
		t.Error("whoever manages members and guests turns a member into a guest and back, and nobody they do not cover")
	}
	for _, one := range []authz.Permission{authz.ManageMembers, authz.ManageGuests} {
		if who := with(authz.Settings{}, one); who.CanSetRole(plain, guest) || who.CanSetRole(guest, plain) {
			t.Errorf("%s alone turns a member into a guest or back", one)
		}
	}
}

// A setting of the space gives everybody with the role Member a permission, or takes it: whoever does not have it
// themselves switches it in neither direction.
func TestASettingIsNoWayAroundTheRule(t *testing.T) {
	settings := map[authz.Permission]authz.Settings{
		authz.InviteMembers:      {MembersMayInvite: true},
		authz.CreateChannels:     {MembersMayCreateChannels: true},
		authz.ManageIntegrations: {MembersMayManageBots: true},
		authz.CreateGroups:       {MembersMayManageGroups: true},
		authz.AddEmoji:           {MembersMayAddEmoji: true},
	}
	closed := authz.Settings{}
	for permission, on := range settings {
		lacks, has := with(closed, authz.ManageSpace), with(closed, authz.ManageSpace, permission)
		if lacks.CanSwitch(closed, on) || lacks.CanSwitch(on, closed) {
			t.Errorf("whoever lacks %s switches it for all members", permission)
		}
		if !has.CanSwitch(closed, on) || !has.CanSwitch(on, closed) {
			t.Errorf("whoever has %s does not switch it for all members", permission)
		}
		if with(closed, permission).CanSwitch(closed, on) {
			t.Errorf("%s alone switches a setting", permission)
		}
	}
	lacks, has := with(closed, authz.ManageSpace), with(closed, authz.ManageSpace, authz.MentionAll)
	members := authz.Settings{MembersMayMentionChannel: true}
	guests := authz.Settings{MembersMayMentionChannel: true, GuestsMayMentionChannel: true}
	for _, change := range [][2]authz.Settings{{closed, members}, {members, guests}, {guests, members}, {closed, {GuestsMayMentionChannel: true}}} {
		if lacks.CanSwitch(change[0], change[1]) || !has.CanSwitch(change[0], change[1]) {
			t.Errorf("from %+v to %+v: without %t, with %t", change[0], change[1], lacks.CanSwitch(change[0], change[1]), has.CanSwitch(change[0], change[1]))
		}
	}
	// What is no matter of a role is none of this rule either.
	if !lacks.CanSwitch(closed, closed) || !lacks.CanSwitch(closed, authz.Settings{MembersMayConnectApps: true}) {
		t.Error("whoever manages the space changes nothing of it")
	}
	if admin := in(authz.RoleAdmin, closed); !admin.CanSwitch(closed, allowed) || !admin.CanSwitch(allowed, closed) {
		t.Error("an admin no longer switches what members may")
	}
}

// Whoever made something keeps what everybody has over their own, also with a role that allows less than Member.
func TestWhatIsOnesOwnStaysOnesOwn(t *testing.T) {
	who := with(allowed)
	if !who.CanRenameChannel(&who.ID) || !who.CanRemoveEmoji(who.ID) || !who.CanDeleteMessage(who.ID) || !who.CanEditMessage(who.ID) ||
		!who.CanJoinChannels() || !who.BrowsesChannels() || !who.CanPost(authz.Posting{}) || !who.CanConnectApps() || !who.CanRemove(who.ID, own()) {
		t.Error("a role without a permission takes away what everybody may")
	}
	if who.CanManageGroup(who.ID) {
		t.Error("whoever may not create groups manages one they created")
	}
}
