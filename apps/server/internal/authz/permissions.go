package authz

import "slices"

// Permission is one thing a role may do beyond what everybody in a space may (docs/specification.md 3.3). Its value is the
// name it has in the API and wherever it is stored: an existing one never changes.
type Permission string

const (
	// ManageSpace changes name, icon and settings of the space and sees its numbers.
	ManageSpace Permission = "space.manage"
	// ManageMembers gives roles, and deactivates, reactivates and removes members.
	ManageMembers Permission = "members.manage"
	// InviteMembers creates, lists, renews and revokes invitations.
	InviteMembers Permission = "members.invite"
	// ManageGuests invites guests, puts them into channels and sees when their membership ends. Together with
	// ManageMembers it turns a member into a guest and back.
	ManageGuests Permission = "guests.manage"
	// CreateChannels creates public and private channels.
	CreateChannels Permission = "channels.create"
	// ManageChannels renames, describes, archives and deletes channels, makes them default or main channels, adds others
	// to public ones from outside, takes people out, posts where only certain people may, and decides who may.
	ManageChannels Permission = "channels.manage"
	// ShareChannels invites another space into a channel, accepts such an invitation for this one, chooses who of this
	// space takes part in a channel it shares and ends the connection (docs/specification.md 3.27). It lets the people of
	// another company read along, so a bot never has it.
	ShareChannels Permission = "channels.share"
	// MentionAll addresses everybody in a channel at once, with @channel or @here, or through a large group.
	MentionAll Permission = "channels.mention_all"
	// ModerateMessages deletes messages of others and removes their files.
	ModerateMessages Permission = "messages.moderate"
	// CreateGroups creates user groups and manages those one created.
	CreateGroups Permission = "groups.create"
	// ManageGroups changes and deletes the groups of others as well.
	ManageGroups Permission = "groups.manage"
	// AddEmoji adds an emoji to the space (docs/specification.md 3.28).
	AddEmoji Permission = "emoji.add"
	// ManageEmoji removes the emoji others added.
	ManageEmoji Permission = "emoji.manage"
	// ManageIntegrations manages bots, their tokens and webhooks, commands, event subscriptions and workflows
	// (docs/specification.md, decision 39).
	ManageIntegrations Permission = "integrations.manage"
	// ReadAuditLog reads who changed what in the space.
	ReadAuditLog Permission = "audit.read"
)

// permissions are all of them, in the order they are listed everywhere.
var permissions = []Permission{
	ManageSpace, ManageMembers, InviteMembers, ManageGuests,
	CreateChannels, ManageChannels, ShareChannels, MentionAll,
	ModerateMessages,
	CreateGroups, ManageGroups, AddEmoji, ManageEmoji,
	ManageIntegrations, ReadAuditLog,
}

// Permissions returns all of them, in the order they are listed everywhere.
func Permissions() []Permission {
	return slices.Clone(permissions)
}

// set is a number of permissions: one bit for each, by its place in the list. The zero value has none.
type set uint32

// bit is the place of a permission in a set; one that does not exist has none.
func bit(permission Permission) set {
	i := slices.Index(permissions, permission)
	if i < 0 {
		return 0
	}
	return 1 << i
}

func setOf(some ...Permission) set {
	var s set
	for _, permission := range some {
		s |= bit(permission)
	}
	return s
}

func (s set) has(permission Permission) bool {
	return s&bit(permission) != 0
}

func (s set) list() []Permission {
	list := make([]Permission, 0, len(permissions))
	for _, permission := range permissions {
		if s.has(permission) {
			list = append(list, permission)
		}
	}
	return list
}

var (
	everything = setOf(permissions...)
	// What an admin has is fixed. A permission added later belongs here if owners are not to keep it for themselves.
	ofAdmins = everything &^ setOf(ReadAuditLog)
	// What a bot never has, whatever its role is allowed: no token creates another, lets another company in, or changes
	// the emoji of the space.
	notForBots = setOf(ManageIntegrations, ShareChannels, AddEmoji, ManageEmoji)
)

// Settings are the parts of a space that widen or narrow what plain members and guests may do.
type Settings struct {
	MembersMayInvite         bool
	MembersMayCreateChannels bool
	MembersMayMentionChannel bool
	// GuestsMayMentionChannel counts only together with MembersMayMentionChannel.
	GuestsMayMentionChannel bool
	MembersMayManageBots    bool
	MembersMayManageGroups  bool
	MembersMayAddEmoji      bool
	// MembersMayConnectApps opens the space to connected applications, for owners and admins as well: it is no
	// permission of a role.
	MembersMayConnectApps bool
}

// ofMembers is what the space allows everybody with the role Member.
func (s Settings) ofMembers() set {
	var some []Permission
	for permission, allowed := range map[Permission]bool{
		InviteMembers:      s.MembersMayInvite,
		CreateChannels:     s.MembersMayCreateChannels,
		MentionAll:         s.MembersMayMentionChannel,
		ManageIntegrations: s.MembersMayManageBots,
		CreateGroups:       s.MembersMayManageGroups,
		AddEmoji:           s.MembersMayAddEmoji,
	} {
		if allowed {
			some = append(some, permission)
		}
	}
	return setOf(some...)
}

// resolve is the one place that says what a role may do in a space with these settings. A role nobody gives has nothing.
func resolve(role Role, settings Settings) set {
	switch role {
	case RoleOwner:
		return everything
	case RoleAdmin:
		return ofAdmins
	case RoleMember:
		return settings.ofMembers()
	case RoleGuest:
		if settings.GuestsMayMentionChannel {
			return settings.ofMembers() & setOf(MentionAll)
		}
		return 0
	default:
		return 0
	}
}

// RolesWith returns the roles that have the permission in a space with these settings: for a query that looks for the
// members who have it, so that no query repeats the rule.
func RolesWith(permission Permission, settings Settings) []string {
	roles := []string{}
	for _, role := range []Role{RoleOwner, RoleAdmin, RoleMember, RoleGuest} {
		if resolve(role, settings).has(permission) {
			roles = append(roles, string(role))
		}
	}
	return roles
}
