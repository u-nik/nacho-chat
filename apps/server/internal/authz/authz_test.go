package authz_test

import (
	"slices"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
)

// member is somebody with the role in a space that allows its members nothing in particular.
func member(role authz.Role) authz.Member {
	return in(role, authz.Settings{})
}

// in is somebody with the role in a space with these settings.
func in(role authz.Role, settings authz.Settings) authz.Member {
	return authz.Member{ID: uuid.New()}.As(authz.BuiltIn(role), settings)
}

// allowed is a space that allows its members and guests everything it can allow.
var allowed = authz.Settings{
	MembersMayInvite: true, MembersMayCreateChannels: true, MembersMayMentionChannel: true, GuestsMayMentionChannel: true,
	MembersMayManageBots: true, MembersMayManageGroups: true, MembersMayAddEmoji: true, MembersMayConnectApps: true,
}

// The table of docs/specification.md 3.3, row by row.
func TestPermissionsOfTheBuiltInRoles(t *testing.T) {
	open := authz.Settings{MembersMayInvite: true, MembersMayCreateChannels: true}
	closed := authz.Settings{}
	cases := []struct {
		name                        string
		permission                  authz.Permission
		settings                    authz.Settings
		owner, admin, member, guest bool
	}{
		{"change settings", authz.ManageSpace, allowed, true, true, false, false},
		{"manage members", authz.ManageMembers, allowed, true, true, false, false},
		{"manage guests", authz.ManageGuests, allowed, true, true, false, false},
		{"read the audit log", authz.ReadAuditLog, allowed, true, false, false, false},
		{"invite, members may", authz.InviteMembers, open, true, true, true, false},
		{"invite, members may not", authz.InviteMembers, closed, true, true, false, false},
		{"create a channel, members may", authz.CreateChannels, open, true, true, true, false},
		{"create a channel, members may not", authz.CreateChannels, closed, true, true, false, false},
		{"create a channel, members may only invite", authz.CreateChannels, authz.Settings{MembersMayInvite: true}, true, true, false, false},
		{"invite, members may only create channels", authz.InviteMembers, authz.Settings{MembersMayCreateChannels: true}, true, true, false, false},
		{"manage channels", authz.ManageChannels, allowed, true, true, false, false},
		{"share channels with another space", authz.ShareChannels, allowed, true, true, false, false},
		{"address a whole channel, members may", authz.MentionAll, authz.Settings{MembersMayMentionChannel: true}, true, true, true, false},
		{"address a whole channel, members may not", authz.MentionAll, open, true, true, false, false},
		{"address a whole channel, members and guests may", authz.MentionAll, allowed, true, true, true, true},
		// The switch for guests widens the one for members and does nothing without it.
		{"address a whole channel, only guests may", authz.MentionAll, authz.Settings{GuestsMayMentionChannel: true}, true, true, false, false},
		{"delete messages of others", authz.ModerateMessages, allowed, true, true, false, false},
		{"create a group, members may", authz.CreateGroups, allowed, true, true, true, false},
		{"create a group, members may not", authz.CreateGroups, open, true, true, false, false},
		{"manage the groups of others", authz.ManageGroups, allowed, true, true, false, false},
		{"add an emoji, members may", authz.AddEmoji, allowed, true, true, true, false},
		{"add an emoji, members may not", authz.AddEmoji, open, true, true, false, false},
		{"remove the emoji of others", authz.ManageEmoji, allowed, true, true, false, false},
		{"manage bots, members may", authz.ManageIntegrations, allowed, true, true, true, false},
		{"manage bots, members may not", authz.ManageIntegrations, open, true, true, false, false},
		{"a permission that does not exist", "space.delete", allowed, false, false, false, false},
	}
	asked := map[authz.Permission]bool{}
	for _, tc := range cases {
		asked[tc.permission] = true
		t.Run(tc.name, func(t *testing.T) {
			for role, want := range map[authz.Role]bool{
				authz.RoleOwner: tc.owner, authz.RoleAdmin: tc.admin, authz.RoleMember: tc.member, authz.RoleGuest: tc.guest,
				// A role nobody assigns has no rights at all.
				"": false, "root": false,
			} {
				who := in(role, tc.settings)
				if got := who.Can(tc.permission); got != want {
					t.Errorf("%q: allowed = %t, want %t", role, got, want)
				}
				if got := slices.Contains(who.Permissions(), tc.permission); got != want {
					t.Errorf("%q: listed among their permissions = %t, want %t", role, got, want)
				}
				if got := slices.Contains(authz.RolesWith(tc.permission, tc.settings), string(role)); got != want {
					t.Errorf("%q: among the roles with the permission = %t, want %t", role, got, want)
				}
			}
		})
	}
	for _, permission := range authz.Permissions() {
		if !asked[permission] {
			t.Errorf("no row for the permission %s", permission)
		}
	}
}

var ownerActions = []authz.OwnerAction{
	authz.DeleteSpace, authz.ExportSpace, authz.CleanUpPrivateChannels, authz.OpenToApps, authz.EditRoles, authz.ImportWorkspace, authz.SetRetention,
	authz.ManageDomains, authz.AllowSelfDeleting, authz.AllowFormulas,
}

func TestWhatIsLeftToOwners(t *testing.T) {
	for _, action := range ownerActions {
		for _, role := range []authz.Role{authz.RoleOwner, authz.RoleAdmin, authz.RoleMember, authz.RoleGuest, "", "root"} {
			if got, want := in(role, allowed).CanAsOwner(action), role == authz.RoleOwner; got != want {
				t.Errorf("%q, action %d: allowed = %t, want %t", role, action, got, want)
			}
		}
	}
	if member(authz.RoleOwner).CanAsOwner(authz.OwnerAction(999)) {
		t.Error("an owner may do what nobody defined")
	}
}

// Closed is closed for everybody: the provider of the application would read along.
func TestApplicationsAreConnectedWhereTheSpaceIsOpen(t *testing.T) {
	for role, want := range map[authz.Role]bool{
		authz.RoleOwner: true, authz.RoleAdmin: true, authz.RoleMember: true, authz.RoleGuest: false, "": false, "root": false,
	} {
		if got := in(role, authz.Settings{MembersMayConnectApps: true}).CanConnectApps(); got != want {
			t.Errorf("%q connects an application to an open space: %t, want %t", role, got, want)
		}
		if in(role, authz.Settings{MembersMayInvite: true, MembersMayManageBots: true}).CanConnectApps() {
			t.Errorf("%q connects an application to a closed space", role)
		}
	}
}

// Whoever puts a member together without a role gets one who may nothing beyond what everybody may.
func TestAMemberWithoutPermissionsMayNothingBeyondEverybody(t *testing.T) {
	other := uuid.New()
	who := authz.Member{ID: uuid.New()}
	if got := who.Permissions(); len(got) != 0 {
		t.Errorf("a member without a role has %v", got)
	}
	for _, permission := range authz.Permissions() {
		if who.Can(permission) {
			t.Errorf("a member without a role has %s", permission)
		}
	}
	for _, action := range ownerActions {
		if who.CanAsOwner(action) {
			t.Errorf("a member without a role may do what is left to owners (%d)", action)
		}
	}
	for what, allowed := range map[string]bool{
		"gets into a deleted space":           who.SeesDeletedSpace(),
		"sees whom a stand-in stands for":     who.SeesImportedAddress(),
		"connects an application":             who.CanConnectApps(),
		"invites guests":                      who.CanInvite(true),
		"sees the numbers of the space":       who.SeesUsage(),
		"makes an owner a member":             who.CanSetRole(authz.BuiltIn(authz.RoleOwner), authz.BuiltIn(authz.RoleMember)),
		"makes a member an admin":             who.CanSetRole(authz.BuiltIn(authz.RoleMember), authz.BuiltIn(authz.RoleAdmin)),
		"manages an owner":                    who.CanManage(authz.BuiltIn(authz.RoleOwner)),
		"manages a member":                    who.CanManage(authz.BuiltIn(authz.RoleMember)),
		"sees the end of a guest":             who.SeesGuestUntil(other),
		"renames a channel of somebody else":  who.CanRenameChannel(&other),
		"posts where only certain people may": who.CanPost(authz.Posting{Restricted: true}),
		"adds to a channel from outside":      who.CanAddToChannel(false, true, false),
		"adds a guest":                        who.CanAddToChannel(true, true, true),
		"describes a channel from outside":    who.CanDescribeChannel(false),
		"manages a group of their own":        who.CanManageGroup(who.ID),
		"removes an emoji of somebody else":   who.CanRemoveEmoji(other),
		"deletes a message of somebody else":  who.CanDeleteMessage(other),
	} {
		if allowed {
			t.Errorf("a member without a role %s", what)
		}
	}
}

// Another role, or other settings of the space, replace what somebody had: nothing is left of it.
func TestAnotherRoleLeavesNothingOfTheOneBefore(t *testing.T) {
	who := in(authz.RoleOwner, allowed)
	if got := who.As(authz.BuiltIn(authz.RoleMember), authz.Settings{MembersMayInvite: true}); got.ID != who.ID || got.Role() != authz.RoleMember ||
		!slices.Equal(got.Permissions(), []authz.Permission{authz.InviteMembers}) || got.CanConnectApps() {
		t.Errorf("an owner as a member has %v", got.Permissions())
	}
}

func TestOnlyOwnersAppointAndDemoteOwners(t *testing.T) {
	roles := []authz.Role{authz.RoleOwner, authz.RoleAdmin, authz.RoleMember}
	for _, actor := range roles {
		for _, current := range roles {
			for _, next := range roles {
				want := actor == authz.RoleOwner ||
					(actor == authz.RoleAdmin && current != authz.RoleOwner && next != authz.RoleOwner)
				if got := member(actor).CanSetRole(authz.BuiltIn(current), authz.BuiltIn(next)); got != want {
					t.Errorf("%s changes %s to %s: allowed = %t, want %t", actor, current, next, got, want)
				}
			}
		}
		for _, invalid := range []authz.Role{"", "root"} {
			if member(actor).CanSetRole(authz.BuiltIn(authz.RoleMember), authz.BuiltIn(invalid)) {
				t.Errorf("%s may assign the role %q, which does not exist", actor, invalid)
			}
		}
	}
}

// docs/specification.md 3.3: a guest becomes a member and a member a guest, by whoever manages the space;
// nobody is owner or admin while a guest, and a guest changes no role.
func TestGuestsBecomeMembersAndBackOnly(t *testing.T) {
	for _, actor := range []authz.Role{authz.RoleOwner, authz.RoleAdmin, authz.RoleMember, authz.RoleGuest} {
		manages := actor == authz.RoleOwner || actor == authz.RoleAdmin
		for _, tc := range []struct {
			current, next authz.Role
			want          bool
		}{
			{authz.RoleMember, authz.RoleGuest, manages},
			{authz.RoleGuest, authz.RoleMember, manages},
			{authz.RoleGuest, authz.RoleGuest, manages},
			{authz.RoleGuest, authz.RoleAdmin, false},
			{authz.RoleGuest, authz.RoleOwner, false},
			{authz.RoleAdmin, authz.RoleGuest, false},
			{authz.RoleOwner, authz.RoleGuest, false},
		} {
			if got := member(actor).CanSetRole(authz.BuiltIn(tc.current), authz.BuiltIn(tc.next)); got != tc.want {
				t.Errorf("%s changes %s to %s: allowed = %t, want %t", actor, tc.current, tc.next, got, tc.want)
			}
		}
		if got := member(actor).CanInvite(true); got != manages {
			t.Errorf("%s invites guests: allowed = %t, want %t", actor, got, manages)
		}
		if got := member(actor).SeesUsage(); got != manages {
			t.Errorf("%s sees the numbers of the space: %t, want %t", actor, got, manages)
		}
	}
}

// A guest sees only what they belong to, joins nothing on their own and is put into no default channel.
func TestGuestsSeeOnlyWhatTheyBelongTo(t *testing.T) {
	for _, role := range []authz.Role{authz.RoleOwner, authz.RoleAdmin, authz.RoleMember, authz.RoleGuest} {
		guest := role == authz.RoleGuest
		actor := member(role)
		if actor.SeesWholeSpace() == guest || actor.BrowsesChannels() == guest || actor.CanJoinChannels() == guest ||
			authz.JoinsDefaultChannels(role) == guest || authz.JoinsGroups(role) == guest {
			t.Errorf("%s: sees the whole space = %t, browses channels = %t, joins channels = %t, joins default channels = %t, joins groups = %t",
				role, actor.SeesWholeSpace(), actor.BrowsesChannels(), actor.CanJoinChannels(), authz.JoinsDefaultChannels(role), authz.JoinsGroups(role))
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
		if got := member(tc.actor).CanManage(authz.BuiltIn(tc.target)); got != tc.want {
			t.Errorf("%s manages %s: allowed = %t, want %t", tc.actor, tc.target, got, tc.want)
		}
	}
}

// Nobody deactivates or reactivates themselves; everybody else is managed by the rule above.
func TestNobodySetsTheirOwnStatus(t *testing.T) {
	roles := []authz.Role{authz.RoleOwner, authz.RoleAdmin, authz.RoleMember}
	for _, role := range roles {
		actor := member(role)
		if actor.CanSetStatus(actor.ID, authz.BuiltIn(role)) {
			t.Errorf("%s may set their own status", role)
		}
		for _, target := range roles {
			if got, want := actor.CanSetStatus(uuid.New(), authz.BuiltIn(target)), actor.CanManage(authz.BuiltIn(target)); got != want {
				t.Errorf("%s sets the status of another %s: allowed = %t, want %t", role, target, got, want)
			}
		}
	}
}

// Everybody may leave; removing somebody else takes the right to manage them.
func TestEverybodyLeavesAndManagersRemove(t *testing.T) {
	roles := []authz.Role{authz.RoleOwner, authz.RoleAdmin, authz.RoleMember}
	for _, role := range roles {
		actor := member(role)
		if !actor.CanRemove(actor.ID, authz.BuiltIn(role)) {
			t.Errorf("%s may not leave", role)
		}
		for _, target := range roles {
			if got, want := actor.CanRemove(uuid.New(), authz.BuiltIn(target)), actor.CanManage(authz.BuiltIn(target)); got != want {
				t.Errorf("%s removes another %s: allowed = %t, want %t", role, target, got, want)
			}
		}
	}
}

func TestTheNameInASpaceIsOnesOwn(t *testing.T) {
	for _, role := range []authz.Role{authz.RoleOwner, authz.RoleAdmin, authz.RoleMember} {
		actor := member(role)
		if !actor.CanRename(actor.ID) {
			t.Errorf("%s may not choose their own name", role)
		}
		if actor.CanRename(uuid.New()) {
			t.Errorf("%s may name somebody else", role)
		}
	}
}

func TestADeletedSpaceIsLeftToItsOwners(t *testing.T) {
	for role, want := range map[authz.Role]bool{authz.RoleOwner: true, authz.RoleAdmin: false, authz.RoleMember: false, authz.RoleGuest: false} {
		if got := member(role).SeesDeletedSpace(); got != want {
			t.Errorf("%q sees a deleted space: %t, want %t", role, got, want)
		}
	}
}

// docs/specification.md 3.3: every person in the space sees the addresses and phone numbers of the others, a guest only
// their own; a bot none at all (3.22).
func TestEveryPersonInTheSpaceSeesTheAddressesOfTheOthers(t *testing.T) {
	other := uuid.New()
	for role, want := range map[authz.Role]bool{authz.RoleOwner: true, authz.RoleAdmin: true, authz.RoleMember: true, authz.RoleGuest: false} {
		actor := member(role)
		if got := actor.SeesEmail(other); got != want {
			t.Errorf("%s sees the address of somebody else: %t, want %t", role, got, want)
		}
		if got := actor.SeesPhone(other); got != want {
			t.Errorf("%s sees the phone number of somebody else: %t, want %t", role, got, want)
		}
		if !actor.SeesEmail(actor.ID) || !actor.SeesPhone(actor.ID) {
			t.Errorf("%s does not see their own address or phone number", role)
		}
	}
	bot := authz.Member{ID: uuid.New(), Bot: true}.As(authz.BuiltIn(authz.RoleMember), allowed)
	if bot.SeesEmail(other) || bot.SeesEmail(bot.ID) {
		t.Error("a bot sees an address")
	}
	if bot.SeesPhone(other) || bot.SeesPhone(bot.ID) {
		t.Error("a bot sees a phone number")
	}
}

// docs/specification.md 3.3: whoever sees a member sees their time zone, as far as the person shows it; a bot sees none.
func TestEverybodyButABotSeesTimeZones(t *testing.T) {
	for _, role := range []authz.Role{authz.RoleOwner, authz.RoleAdmin, authz.RoleMember, authz.RoleGuest} {
		if !member(role).SeesTimeZones() {
			t.Errorf("%s sees no time zones", role)
		}
	}
	if bot := (authz.Member{ID: uuid.New(), Bot: true}.As(authz.BuiltIn(authz.RoleMember), allowed)); bot.SeesTimeZones() {
		t.Error("a bot sees time zones")
	}
}

// docs/specification.md 3.3: when a guest's membership ends is for whoever manages the space and the guest.
func TestTheEndOfAGuestIsForManagersAndTheGuest(t *testing.T) {
	guest := uuid.New()
	for role, want := range map[authz.Role]bool{authz.RoleOwner: true, authz.RoleAdmin: true, authz.RoleMember: false, authz.RoleGuest: false} {
		if got := member(role).SeesGuestUntil(guest); got != want {
			t.Errorf("%s sees the end of a guest: %t, want %t", role, got, want)
		}
	}
	self := member(authz.RoleGuest)
	if !self.SeesGuestUntil(self.ID) {
		t.Error("a guest does not see their own end")
	}
	if bot := (authz.Member{ID: uuid.New(), Bot: true}.As(authz.BuiltIn(authz.RoleMember), allowed)); bot.SeesGuestUntil(guest) {
		t.Error("a bot sees the end of a guest")
	}
}

// docs/specification.md 3.5: who created a channel renames it and closes it off, next to who manages
// the space.
func TestChannelsAreRenamedByTheirCreatorAndByManagers(t *testing.T) {
	for role, manages := range map[authz.Role]bool{authz.RoleOwner: true, authz.RoleAdmin: true, authz.RoleMember: false, authz.RoleGuest: false} {
		actor := member(role)
		other := uuid.New()
		if got := actor.CanRenameChannel(&other); got != manages {
			t.Errorf("%q renames a channel of somebody else: allowed = %t, want %t", role, got, manages)
		}
		if got := actor.CanRenameChannel(nil); got != manages {
			t.Errorf("%q renames a channel nobody created: allowed = %t, want %t", role, got, manages)
		}
		if got, want := actor.CanRenameChannel(&actor.ID), role != authz.RoleGuest; got != want {
			t.Errorf("%q renames a channel of their own: allowed = %t, want %t", role, got, want)
		}
	}
}

// docs/specification.md 3.5: who posts in a channel is decided by whoever renames it, from inside.
func TestAChannelIsRestrictedFromInsideByWhoRenamesIt(t *testing.T) {
	for role, manages := range map[authz.Role]bool{authz.RoleOwner: true, authz.RoleAdmin: true, authz.RoleMember: false, authz.RoleGuest: false} {
		actor := member(role)
		other := uuid.New()
		for name, tc := range map[string]struct {
			createdBy *uuid.UUID
			want      bool
		}{
			"of somebody else": {&other, manages},
			"nobody created":   {nil, manages},
			"of their own":     {&actor.ID, role != authz.RoleGuest},
		} {
			if got := actor.CanRestrictChannel(tc.createdBy, true); got != tc.want {
				t.Errorf("%q restricts a channel %s: allowed = %t, want %t", role, name, got, tc.want)
			}
			if actor.CanRestrictChannel(tc.createdBy, false) {
				t.Errorf("%q restricts a channel %s from outside", role, name)
			}
		}
	}
}

func TestInARestrictedChannelOnlyManagersAndWhomItNamesPost(t *testing.T) {
	for role, manages := range map[authz.Role]bool{
		authz.RoleOwner: true, authz.RoleAdmin: true, authz.RoleMember: false, authz.RoleGuest: false, "": false,
	} {
		for _, tc := range []struct {
			in             authz.Posting
			posts, replies bool
		}{
			{authz.Posting{}, true, true},
			{authz.Posting{Named: true}, true, true},
			// Closed threads count only where not everybody may post.
			{authz.Posting{RepliesRestricted: true}, true, true},
			{authz.Posting{Restricted: true}, manages, true},
			{authz.Posting{Restricted: true, RepliesRestricted: true}, manages, manages},
			{authz.Posting{Restricted: true, Named: true}, true, true},
			{authz.Posting{Restricted: true, RepliesRestricted: true, Named: true}, true, true},
		} {
			if posts, replies := member(role).CanPost(tc.in), member(role).CanReply(tc.in); posts != tc.posts || replies != tc.replies {
				t.Errorf("%q in %+v: posts = %t, replies = %t, want %t and %t", role, tc.in, posts, replies, tc.posts, tc.replies)
			}
		}
	}
}

func TestMembersOfAChannelAddOthersAndManagersAddToPublicChannels(t *testing.T) {
	for role, manages := range map[authz.Role]bool{authz.RoleOwner: true, authz.RoleAdmin: true, authz.RoleMember: false} {
		actor := member(role)
		for _, tc := range []struct {
			name              string
			inChannel, public bool
			want              bool
		}{
			{"member of a public channel", true, true, true},
			{"member of a private channel", true, false, true},
			{"outside a public channel", false, true, manages},
			// Managing the space opens no private channel.
			{"outside a private channel", false, false, false},
		} {
			if got := actor.CanAddToChannel(tc.inChannel, tc.public, false); got != tc.want {
				t.Errorf("%q, %s: allowed = %t, want %t", role, tc.name, got, tc.want)
			}
			// A guest is added only by whoever manages the space, under the same rule otherwise.
			if got, want := actor.CanAddToChannel(tc.inChannel, tc.public, true), tc.want && manages; got != want {
				t.Errorf("%q adds a guest, %s: allowed = %t, want %t", role, tc.name, got, want)
			}
		}
	}
	// A guest adds nobody, wherever they are.
	guest := member(authz.RoleGuest)
	for _, inChannel := range []bool{true, false} {
		for _, public := range []bool{true, false} {
			for _, target := range []bool{true, false} {
				if guest.CanAddToChannel(inChannel, public, target) {
					t.Errorf("a guest adds somebody (in channel %t, public %t, guest %t)", inChannel, public, target)
				}
			}
		}
	}
}

func TestTopicsAreSetByMembersOfAChannelButNotByGuests(t *testing.T) {
	for role, manages := range map[authz.Role]bool{authz.RoleOwner: true, authz.RoleAdmin: true, authz.RoleMember: false, authz.RoleGuest: false} {
		actor := member(role)
		if got, want := actor.CanDescribeChannel(true), role != authz.RoleGuest; got != want {
			t.Errorf("%q describes a channel they belong to: allowed = %t, want %t", role, got, want)
		}
		if got := actor.CanDescribeChannel(false); got != manages {
			t.Errorf("%q describes a channel they do not belong to: allowed = %t, want %t", role, got, manages)
		}
	}
}

func TestMessagesAreEditedByTheirAuthorAndDeletedByManagersToo(t *testing.T) {
	for role, manages := range map[authz.Role]bool{authz.RoleOwner: true, authz.RoleAdmin: true, authz.RoleMember: false, authz.RoleGuest: false} {
		actor := member(role)
		other := uuid.New()
		if !actor.CanEditMessage(actor.ID) || !actor.CanDeleteMessage(actor.ID) {
			t.Errorf("%q may not edit or delete a message of their own", role)
		}
		// Nobody puts words into the mouth of somebody else.
		if actor.CanEditMessage(other) {
			t.Errorf("%q may edit a message of somebody else", role)
		}
		if got := actor.CanDeleteMessage(other); got != manages {
			t.Errorf("%q deletes a message of somebody else: allowed = %t, want %t", role, got, manages)
		}
	}
}

// Owners and admins manage every group; a member only one of their own, and only while the space lets members
// manage groups (docs/specification.md 3.21).
func TestManagingAGroup(t *testing.T) {
	open := authz.Settings{MembersMayManageGroups: true}
	closed := authz.Settings{}
	mia := uuid.New()
	cases := []struct {
		name      string
		role      authz.Role
		createdBy uuid.UUID
		settings  authz.Settings
		want      bool
	}{
		{"an owner, a group of somebody else", authz.RoleOwner, uuid.New(), closed, true},
		{"an admin, a group of somebody else", authz.RoleAdmin, uuid.New(), closed, true},
		{"a member, their own group, members may", authz.RoleMember, mia, open, true},
		{"a member, their own group, members may not", authz.RoleMember, mia, closed, false},
		{"a member, a group of somebody else", authz.RoleMember, uuid.New(), open, false},
		{"a guest who created it as a member", authz.RoleGuest, mia, open, false},
	}
	for _, tc := range cases {
		if got := (authz.Member{ID: mia}).As(authz.BuiltIn(tc.role), tc.settings).CanManageGroup(tc.createdBy); got != tc.want {
			t.Errorf("%s: allowed = %t, want %t", tc.name, got, tc.want)
		}
	}
}

// A bot sees only the conversations it belongs to; a person browses the public channels whatever their role,
// unless they are a guest (TestGuestsSeeOnlyWhatTheyBelongTo).
func TestABotDoesNotBrowseChannels(t *testing.T) {
	for _, role := range []authz.Role{authz.RoleOwner, authz.RoleAdmin, authz.RoleMember} {
		if !member(role).BrowsesChannels() {
			t.Errorf("%q does not browse channels", role)
		}
	}
	bot := authz.Member{ID: uuid.New(), Bot: true}.As(authz.BuiltIn(authz.RoleMember), allowed)
	if bot.BrowsesChannels() {
		t.Error("a bot browses channels")
	}
}

// A bot has none of these, whatever its role is allowed and even where it has the role of an admin by mistake: no token
// creates another, lets another company in or changes the emoji of the space (docs/specification.md 3.22).
func TestWhatNoBotMay(t *testing.T) {
	for _, role := range []authz.Role{authz.RoleOwner, authz.RoleAdmin, authz.RoleMember} {
		bot := authz.Member{ID: uuid.New(), Bot: true}.As(authz.BuiltIn(role), allowed)
		for _, permission := range []authz.Permission{authz.ManageIntegrations, authz.ShareChannels, authz.AddEmoji, authz.ManageEmoji} {
			if bot.Can(permission) {
				t.Errorf("a bot with the role %s has %s", role, permission)
			}
		}
		if bot.CanConnectApps() || bot.CanAsOwner(authz.ExportSpace) {
			t.Errorf("a bot with the role %s connects an application or exports the space", role)
		}
	}
	// The rest of what the space allows its members goes for its bots.
	bot := authz.Member{ID: uuid.New(), Bot: true}.As(authz.BuiltIn(authz.RoleMember), allowed)
	want := []authz.Permission{authz.InviteMembers, authz.CreateChannels, authz.MentionAll, authz.CreateGroups}
	if got := bot.Permissions(); !slices.Equal(got, want) {
		t.Errorf("a bot has %v, want %v", got, want)
	}
}

// Whoever added an emoji removes it, whatever the space allows its members now, and owners and admins remove every
// emoji; a guest and a bot remove none (docs/specification.md 3.28).
func TestRemovingAnEmoji(t *testing.T) {
	mia := member(authz.RoleMember)
	bot := authz.Member{ID: uuid.New(), Bot: true}.As(authz.BuiltIn(authz.RoleMember), allowed)
	cases := []struct {
		name      string
		who       authz.Member
		createdBy uuid.UUID
		want      bool
	}{
		{"an owner, an emoji of somebody else", member(authz.RoleOwner), uuid.New(), true},
		{"an admin, an emoji of somebody else", member(authz.RoleAdmin), uuid.New(), true},
		{"a member, their own emoji", mia, mia.ID, true},
		{"a member, an emoji of somebody else", mia, uuid.New(), false},
		{"a guest who added it as a member", mia.As(authz.BuiltIn(authz.RoleGuest), allowed), mia.ID, false},
		{"a bot, an emoji it is named for", bot, bot.ID, false},
	}
	for _, tc := range cases {
		if got := tc.who.CanRemoveEmoji(tc.createdBy); got != tc.want {
			t.Errorf("%s: allowed = %t, want %t", tc.name, got, tc.want)
		}
	}
}
