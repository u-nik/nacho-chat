// Package authz answers the one question behind every action in a space: may this member do this? It
// knows the table of rights (docs/specification.md 3.3) and nothing else; callers bring the member, the
// settings of the space and, where it matters, the member the action is aimed at.
//
// What a member may beyond what everybody may is a set of permissions (permissions.go), which As resolves from their
// role, a built-in one or one the space made (roles.go). Nothing outside this package asks for a role to find out what
// somebody may do.
package authz

import "github.com/google/uuid"

type Role string

const (
	RoleOwner  Role = "owner"
	RoleAdmin  Role = "admin"
	RoleMember Role = "member"
	// RoleGuest takes part in the conversations it is put into and sees nothing else of the space
	// (docs/specification.md 3.3).
	RoleGuest Role = "guest"
)

// Valid reports whether role is one that can be given to a member.
func (r Role) Valid() bool {
	return r == RoleOwner || r == RoleAdmin || r == RoleMember || r == RoleGuest
}

// Member is somebody acting inside a space.
type Member struct {
	ID        uuid.UUID
	SpaceID   uuid.UUID
	AccountID uuid.UUID
	// Away says that the member has set themselves away by hand (docs/specification.md 3.13). No right
	// depends on it; it is here because it is part of how members see their own membership.
	Away bool
	// Bot says that the member is a bot acting through a token (docs/specification.md 3.22). Its role is
	// Member, and it has the rights of one; what only a person may do never reaches it.
	Bot bool
	// Colors are the member's colors of their own in the space as stored, nil without (3.16). Like Away, no
	// right depends on them.
	Colors *string
	// held is the role the member has, settings what the space allowed its members when it was resolved, may what the role
	// allows and connectsApps whether the space lets the member connect an application. Only As sets them, together. A
	// member put together without it may nothing beyond what everybody may, but is no guest either, who sees less than
	// everybody: nobody acts as one.
	held         Held
	settings     Settings
	may          set
	connectsApps bool
}

// As returns m with the role held and with what it allows in a space with these settings. It is the only way to a
// member with permissions, for whoever puts one together and for whoever changes the role of one or the settings.
func (m Member) As(held Held, settings Settings) Member {
	m.held, m.settings, m.may = held, settings, resolve(held, settings)
	m.connectsApps = !m.Bot && held.valid() && held.Role != RoleGuest && settings.MembersMayConnectApps
	if m.Bot {
		m.may &^= notForBots
	}
	return m
}

// Role returns the role As gave m, which is RoleMember for somebody with a role of the space. Whoever wants to know what m
// may do asks that instead.
func (m Member) Role() Role {
	return m.held.Role
}

// Permissions returns what m may do beyond what everybody in the space may, in the order of Permissions.
func (m Member) Permissions() []Permission {
	return m.may.list()
}

// Can answers for actions on the space as a whole.
func (m Member) Can(permission Permission) bool {
	return m.may.has(permission)
}

// OwnerAction is what only owners may do. No role can be given any of them.
type OwnerAction int

const (
	// DeleteSpace deletes the space or takes the deletion back.
	DeleteSpace OwnerAction = iota
	// ExportSpace takes everything in the space the member can read with them as a file, the audit log included.
	ExportSpace
	// CleanUpPrivateChannels lists the private channels the member does not belong to, without anything said
	// in them, and deletes those without an active member. It reaches past the promise of a private channel,
	// so it is for as few people as possible (docs/specification.md 3.5).
	CleanUpPrivateChannels
	// OpenToApps opens the space to connected applications or closes it (docs/specification.md 3.30). What everybody
	// writes then goes to providers that members choose, and the space answers for it.
	OpenToApps
	// ImportWorkspace brings the channels of a Slack workspace into the space (docs/specification.md 3.34). It writes in
	// the name of others and shows addresses of people outside.
	ImportWorkspace
	// SetRetention sets after how many days messages are deleted, for the space and for every one of its channels, those
	// the member does not belong to included (docs/specification.md 3.35). What it deletes does not come back.
	SetRetention
	// EditRoles makes, changes and deletes the roles of the space (docs/specification.md 3.3).
	EditRoles
	// ManageDomains names the domains whose addresses may join the space, and proves them (docs/specification.md 3.36).
	// Whoever does lets in people nobody has invited.
	ManageDomains
	// AllowSelfDeleting lets people send messages that delete themselves, or rules them out (docs/specification.md 3.7).
	// What the space has to keep, its owners answer for.
	AllowSelfDeleting
	// AllowFormulas has the formulas in messages drawn, or leaves them text (docs/specification.md 3.7). What draws them is
	// large, and everybody in the space loads it.
	AllowFormulas
)

// CanAsOwner answers for what is left to the owners.
func (m Member) CanAsOwner(action OwnerAction) bool {
	switch action {
	case DeleteSpace, ExportSpace, CleanUpPrivateChannels, OpenToApps, ImportWorkspace, SetRetention, EditRoles, ManageDomains,
		AllowSelfDeleting, AllowFormulas:
		return m.owns()
	default:
		return false
	}
}

// owns reports whether m is an owner whose role was resolved (As).
func (m Member) owns() bool {
	return m.held.Role == RoleOwner && m.may == everything
}

// CanConnectApps answers whether m may let an application act in the space as themselves (docs/specification.md 3.30).
// The provider of the application reads what it fetches, so the space decides it for everybody, its owners included, and
// no permission replaces that. A guest and a bot never do.
func (m Member) CanConnectApps() bool {
	return m.connectsApps
}

// SeesWholeSpace answers whether m sees what is everybody's in the space: all of its members, its user
// groups, the slash commands and workflows it has built for itself, and the events that go to the whole
// space. A guest sees only the conversations they belong to and whoever belongs to one of them as well, and
// uses none of the rest (docs/specification.md 3.3). Which channels m sees is BrowsesChannels.
func (m Member) SeesWholeSpace() bool {
	return m.held.Role != RoleGuest
}

// CanJoinChannels answers whether m may put themselves into a public channel: everybody except a guest, whom
// only whoever manages guests puts into one. A channel a guest or a bot is not in does not exist for them
// (BrowsesChannels); this answers for the one they are in already.
func (m Member) CanJoinChannels() bool {
	return m.held.Role != RoleGuest
}

// JoinsGroups answers whether somebody with the role role can belong to a user group: everybody except
// guests, for whom the groups of the space do not exist.
func JoinsGroups(role Role) bool {
	return role != RoleGuest
}

// JoinsDefaultChannels answers whether somebody with the role role belongs to the default channels and the
// main channel of the space: everybody except guests, who belong only to what they are put into.
func JoinsDefaultChannels(role Role) bool {
	return role != RoleGuest
}

// CanInvite answers whether m may invite somebody as a member or, with guest, as a guest, which also names the channels
// the guest gets to see: each is a permission of its own.
func (m Member) CanInvite(guest bool) bool {
	if guest {
		return m.Can(ManageGuests)
	}
	return m.Can(InviteMembers)
}

// SeesUsage answers whether m sees the numbers of the space, such as how many members and guests it has:
// whoever manages it.
func (m Member) SeesUsage() bool {
	return m.Can(ManageSpace)
}

// SeesDeletedSpace answers whether m still gets into a space that is deleted and can be restored. The list
// of spaces of an account applies the same rule in SQL (ListSpacesOfAccount).
func (m Member) SeesDeletedSpace() bool {
	return m.owns()
}

// CanSetRole answers whether m may change a member with the role current to the role next. Only owners
// appoint and demote owners; whoever manages the members takes and gives every other role that allows no more than they may
// themselves (covers). A guest becomes a plain member and a member a guest, by whoever manages both, and nothing else:
// nobody is owner or admin, or has a role of the space, while a guest.
func (m Member) CanSetRole(current, next Held) bool {
	if !next.valid() {
		return false
	}
	wasGuest, isGuest := current.Role == RoleGuest, next.Role == RoleGuest
	if (isGuest && !wasGuest && current.Role != RoleMember) || (wasGuest && !isGuest && next != BuiltIn(RoleMember)) {
		return false
	}
	if next.Role == RoleOwner {
		return m.owns()
	}
	if (wasGuest || isGuest) && !m.Can(ManageGuests) {
		return false
	}
	return m.CanManage(current) && m.covers(next)
}

// CanManage answers whether m may deactivate, reactivate or remove a member with the given role: whoever manages the
// members, unless the role allows more than they may themselves. An owner is only for owners.
func (m Member) CanManage(target Held) bool {
	if target.Role == RoleOwner {
		return m.owns()
	}
	return m.Can(ManageMembers) && m.covers(target)
}

// CanSetStatus answers whether m may deactivate or reactivate the member target with the given role. Nobody
// does that to themselves: whoever wants out leaves the space.
func (m Member) CanSetStatus(target uuid.UUID, held Held) bool {
	return m.ID != target && m.CanManage(held)
}

// CanRemove answers whether m may end the membership of target: one's own to leave, somebody else's with
// the right to manage them.
func (m Member) CanRemove(target uuid.UUID, held Held) bool {
	return m.ID == target || m.CanManage(held)
}

// CanRename answers whether m may change the name target goes by in the space: only one's own.
func (m Member) CanRename(target uuid.UUID) bool {
	return m.ID == target
}

// SeesEmail answers whether m may see the e-mail address of the member target. Every person in the space
// sees those of the others, as in a company's directory; a guest sees only their own. A bot sees none: its
// token sits in a script outside the application, and members:read was granted for names and roles
// (docs/specification.md 3.3, 3.22). Whether target has an address to show is the caller's question: a
// removed member, a bot and a deleted account have none.
func (m Member) SeesEmail(target uuid.UUID) bool {
	switch {
	case m.Bot:
		return false
	case m.held.Role == RoleGuest:
		return m.ID == target
	default:
		return true
	}
}

// SeesPhone answers whether m may see the phone number of the member target: whoever sees the address, since both are
// ways to reach somebody outside the application (docs/specification.md 3.3).
func (m Member) SeesPhone(target uuid.UUID) bool {
	return m.SeesEmail(target)
}

// SeesTimeZones answers whether m may see in which time zone the members it sees are, as far as they show it. A bot
// does not: members:read was granted for names and roles, not for where people are (docs/specification.md 3.3, 3.22).
func (m Member) SeesTimeZones() bool {
	return !m.Bot
}

// SeesImportedAddress answers whether m may see the address behind a stand-in of an imported workspace: only owners, who see
// by it whom they could still invite (docs/specification.md 3.34).
func (m Member) SeesImportedAddress() bool {
	return m.owns()
}

// SeesGuestUntil answers whether m may see when the membership of the guest target ends: whoever manages the
// guests and the guest themselves (docs/specification.md 3.3).
func (m Member) SeesGuestUntil(target uuid.UUID) bool {
	return m.Can(ManageGuests) || m.ID == target
}

// CanRenameChannel answers whether m may rename a channel or make it private: whoever manages the channels,
// and the member who created the channel. createdBy is nil for a channel nobody created.
func (m Member) CanRenameChannel(createdBy *uuid.UUID) bool {
	return m.Can(ManageChannels) || (m.held.Role == RoleMember && createdBy != nil && *createdBy == m.ID)
}

// CanRestrictChannel answers whether m may decide who posts in a channel: that only certain people may, whether that goes
// for its threads as well, and whom it names. Whoever may rename the channel does, as one of its members: from outside,
// nobody narrows what the people in it may do.
func (m Member) CanRestrictChannel(createdBy *uuid.UUID, inChannel bool) bool {
	return inChannel && m.CanRenameChannel(createdBy)
}

// Posting is what a conversation says about who may post in it (docs/specification.md 3.5). Its zero value lets everybody.
type Posting struct {
	// Restricted lets only certain people post: whoever manages the channels, and whom the channel names.
	Restricted bool
	// RepliesRestricted closes the threads to everybody else as well; it counts only together with Restricted.
	RepliesRestricted bool
	// Named says that the channel names the member who acts.
	Named bool
}

// CanPost answers whether m may post in a conversation they belong to: everybody, unless it is restricted.
func (m Member) CanPost(in Posting) bool {
	return !in.Restricted || m.Can(ManageChannels) || in.Named
}

// CanReply answers whether m may reply in the threads of a conversation they belong to: whoever may post there, and
// everybody else unless its threads are restricted as well.
func (m Member) CanReply(in Posting) bool {
	return !in.RepliesRestricted || m.CanPost(in)
}

// BrowsesChannels answers whether m sees the public channels they do not belong to, and may join one on their
// own. A bot does not: it sees only the conversations it belongs to, and somebody adds it
// (docs/specification.md 3.22). Neither does a guest, whom only whoever manages the guests puts into a
// channel (3.3).
func (m Member) BrowsesChannels() bool {
	return !m.Bot && m.held.Role != RoleGuest
}

// CanAddToChannel answers whether m may add somebody else to a channel: its members, and for a public
// channel also whoever manages the channels. A guest adds nobody, and only whoever manages the guests adds a
// guest, to a channel they are in or a public one: it widens what the guest sees. Joining a public channel oneself needs no right but BrowsesChannels.
func (m Member) CanAddToChannel(inChannel, public, guest bool) bool {
	if m.held.Role == RoleGuest {
		return false
	}
	if guest {
		return m.Can(ManageGuests) && (inChannel || public)
	}
	return inChannel || (public && m.Can(ManageChannels))
}

// CanDescribeChannel answers whether m may set the topic and description of a channel: whoever manages the
// channels, and its members except guests.
func (m Member) CanDescribeChannel(inChannel bool) bool {
	return m.Can(ManageChannels) || (inChannel && m.held.Role != RoleGuest)
}

// CanManageGroup answers whether m may change a group, delete it and add or take out its members: whoever
// manages the groups of others, and whoever may create groups their own.
func (m Member) CanManageGroup(createdBy uuid.UUID) bool {
	return m.Can(ManageGroups) || (m.Can(CreateGroups) && createdBy == m.ID)
}

// CanRemoveEmoji answers whether m may remove an emoji of the space: whoever manages the emoji, and whoever added it,
// whether or not they may still add one, as long as they are no guest.
func (m Member) CanRemoveEmoji(createdBy uuid.UUID) bool {
	return m.Can(ManageEmoji) || (!m.Bot && m.held.Role == RoleMember && createdBy == m.ID)
}

// CanEditMessage answers whether m may change the text of a message: only its author.
func (m Member) CanEditMessage(author uuid.UUID) bool {
	return m.ID == author
}

// CanReadVersions answers whether m reads what a message said before it was edited: only its author, whatever else m
// may do with it (docs/specification.md 3.7).
func (m Member) CanReadVersions(author uuid.UUID) bool {
	return m.ID == author
}

// CanDeleteMessage answers whether m may delete a message: its author, and whoever moderates the messages.
func (m Member) CanDeleteMessage(author uuid.UUID) bool {
	return m.ID == author || m.Can(ModerateMessages)
}
