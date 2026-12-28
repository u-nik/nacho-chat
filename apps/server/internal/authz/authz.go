// Package authz answers the one question behind every action in a space: may this member do this? It
// knows the table of rights (docs/specification.md 3.3) and nothing else; callers bring the member, the
// settings of the space and, where it matters, the member the action is aimed at.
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
	Role      Role
	// Away says that the member has set themselves away by hand (docs/specification.md 3.13). No right
	// depends on it; it is here because it is part of how members see their own membership.
	Away bool
	// Bot says that the member is a bot acting through a token (docs/specification.md 3.22). Its role is
	// Member, and it has the rights of one; what only a person may do never reaches it.
	Bot bool
	// Colors are the member's colors of their own in the space as stored, nil without (3.16). Like Away, no
	// right depends on them.
	Colors *string
}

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
	// MembersMayConnectApps opens the space to connected applications, for owners and admins as well.
	MembersMayConnectApps bool
}

type Action int

const (
	// UpdateSpace changes name, icon and settings.
	UpdateSpace Action = iota
	// DeleteSpace deletes the space or takes the deletion back.
	DeleteSpace
	// ExportSpace takes everything in the space the member can read with them as a file.
	ExportSpace
	// ReadAuditLog reads who changed what in the space. The export contains the log as well, so it is for
	// whoever may export.
	ReadAuditLog
	// Invite creates, lists, renews and revokes invitations.
	Invite
	// CreateChannel creates a public or private channel.
	CreateChannel
	// ManageChannels archives and deletes channels, makes them default or main channels and takes members
	// out of them.
	ManageChannels
	// MentionChannel addresses everybody in a channel at once, with @channel or @here, or through a large group.
	MentionChannel
	// ManageBots creates, changes and removes bots and their tokens.
	ManageBots
	// CleanUpPrivateChannels lists the private channels the member does not belong to, without anything said
	// in them, and deletes those without an active member. It reaches past the promise of a private channel,
	// so it is for as few people as possible: owners only (docs/specification.md 3.5).
	CleanUpPrivateChannels
	// CreateGroup creates a user group.
	CreateGroup
	// ShareChannels invites another Space into a channel, accepts such an invitation for this Space, chooses who
	// of this Space takes part in a channel it shares and ends the connection (docs/specification.md 3.27). It
	// lets the people of another company read along, so it is for whoever manages the space, and never for a bot.
	ShareChannels
	// AddEmoji adds an emoji to the space (docs/specification.md 3.28).
	AddEmoji
	// ConnectApps lets an application act in the space as the member (docs/specification.md 3.30). The provider of the
	// application reads what it fetches, so the space decides it for everybody, whoever manages it included.
	ConnectApps
	// OpenToApps opens the space to connected applications or closes it (docs/specification.md 3.30). What everybody
	// writes then goes to providers that members choose, and the space answers for it: owners only.
	OpenToApps
	// ImportWorkspace brings the channels of a Slack workspace into the space (docs/specification.md 3.34). It writes in
	// the name of others and shows addresses of people outside: owners only.
	ImportWorkspace
	// SetRetention sets after how many days messages are deleted, for the space and for every one of its channels, those
	// the member does not belong to included (docs/specification.md 3.35). What it deletes does not come back: owners
	// only.
	SetRetention
	// ManageDomains names the domains whose addresses may join the space, and proves them (docs/specification.md 3.36).
	// Whoever does lets in people nobody has invited: owners only.
	ManageDomains
)

func (m Member) manages() bool {
	return m.Role == RoleOwner || m.Role == RoleAdmin
}

// Can answers for actions on the space as a whole.
func (m Member) Can(action Action, settings Settings) bool {
	switch action {
	case UpdateSpace:
		return m.manages()
	case DeleteSpace, ExportSpace, ReadAuditLog, CleanUpPrivateChannels, OpenToApps, ImportWorkspace, SetRetention, ManageDomains:
		return m.Role == RoleOwner
	case Invite:
		return m.manages() || (m.Role == RoleMember && settings.MembersMayInvite)
	case CreateChannel:
		return m.manages() || (m.Role == RoleMember && settings.MembersMayCreateChannels)
	case ManageChannels:
		return m.manages()
	case MentionChannel:
		switch m.Role {
		case RoleMember:
			return settings.MembersMayMentionChannel
		case RoleGuest:
			return settings.MembersMayMentionChannel && settings.GuestsMayMentionChannel
		default:
			return m.manages()
		}
	case ManageBots:
		// A bot never manages bots, whatever the space allows its members: no token creates another.
		return !m.Bot && (m.manages() || (m.Role == RoleMember && settings.MembersMayManageBots))
	case CreateGroup:
		return m.manages() || (m.Role == RoleMember && settings.MembersMayManageGroups)
	case ShareChannels:
		return !m.Bot && m.manages()
	case AddEmoji:
		return !m.Bot && (m.manages() || (m.Role == RoleMember && settings.MembersMayAddEmoji))
	case ConnectApps:
		return !m.Bot && (m.manages() || m.Role == RoleMember) && settings.MembersMayConnectApps
	default:
		return false
	}
}

// SeesWholeSpace answers whether m sees what is everybody's in the space: all of its members, its user
// groups, the slash commands and workflows it has built for itself, and the events that go to the whole
// space. A guest sees only the conversations they belong to and whoever belongs to one of them as well, and
// uses none of the rest (docs/specification.md 3.3). Which channels m sees is BrowsesChannels.
func (m Member) SeesWholeSpace() bool {
	return m.Role != RoleGuest
}

// CanJoinChannels answers whether m may put themselves into a public channel: everybody except a guest, whom
// only whoever manages the space puts into one. A channel a guest or a bot is not in does not exist for them
// (BrowsesChannels); this answers for the one they are in already.
func (m Member) CanJoinChannels() bool {
	return m.Role != RoleGuest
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

// CanInviteGuests answers whether m may invite somebody as a guest, which also names the channels the guest
// gets to see: only whoever manages the space.
func (m Member) CanInviteGuests() bool {
	return m.manages()
}

// SeesUsage answers whether m sees the numbers of the space, such as how many members and guests it has:
// whoever manages it.
func (m Member) SeesUsage() bool {
	return m.manages()
}

// SeesDeletedSpace answers whether m still gets into a space that is deleted and can be restored. The list
// of spaces of an account applies the same rule in SQL (ListSpacesOfAccount).
func (m Member) SeesDeletedSpace() bool {
	return m.Role == RoleOwner
}

// CanSetRole answers whether m may change a member with the role current to the role next. Only owners
// appoint and demote owners; admins hand out admin and member, but never touch an owner. A guest becomes a
// member and a member a guest, and nothing else: nobody is owner or admin while a guest.
func (m Member) CanSetRole(current, next Role) bool {
	if !next.Valid() {
		return false
	}
	if (current == RoleGuest || next == RoleGuest) && current != next && current != RoleMember && next != RoleMember {
		return false
	}
	if current == RoleOwner || next == RoleOwner {
		return m.Role == RoleOwner
	}
	return m.manages()
}

// CanManage answers whether m may deactivate, reactivate or remove a member with the given role.
func (m Member) CanManage(target Role) bool {
	if target == RoleOwner {
		return m.Role == RoleOwner
	}
	return m.manages()
}

// CanSetStatus answers whether m may deactivate or reactivate the member target with the given role. Nobody
// does that to themselves: whoever wants out leaves the space.
func (m Member) CanSetStatus(target uuid.UUID, role Role) bool {
	return m.ID != target && m.CanManage(role)
}

// CanRemove answers whether m may end the membership of target: one's own to leave, somebody else's with
// the right to manage them.
func (m Member) CanRemove(target uuid.UUID, role Role) bool {
	return m.ID == target || m.CanManage(role)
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
	case m.Role == RoleGuest:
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

// SeesGuestUntil answers whether m may see when the membership of the guest target ends: whoever manages the
// space and the guest themselves (docs/specification.md 3.3).
func (m Member) SeesGuestUntil(target uuid.UUID) bool {
	return m.manages() || m.ID == target
}

// CanRenameChannel answers whether m may rename a channel or make it private: whoever manages the space,
// and the member who created the channel. createdBy is nil for a channel nobody created.
func (m Member) CanRenameChannel(createdBy *uuid.UUID) bool {
	return m.manages() || (m.Role == RoleMember && createdBy != nil && *createdBy == m.ID)
}

// CanRestrictChannel answers whether m may decide who posts in a channel: that only certain people may, whether that goes
// for its threads as well, and whom it names. Whoever may rename the channel does, as one of its members: from outside,
// nobody narrows what the people in it may do.
func (m Member) CanRestrictChannel(createdBy *uuid.UUID, inChannel bool) bool {
	return inChannel && m.CanRenameChannel(createdBy)
}

// Posting is what a conversation says about who may post in it (docs/specification.md 3.5). Its zero value lets everybody.
type Posting struct {
	// Restricted lets only certain people post: whoever manages the space, and whom the channel names.
	Restricted bool
	// RepliesRestricted closes the threads to everybody else as well; it counts only together with Restricted.
	RepliesRestricted bool
	// Named says that the channel names the member who acts.
	Named bool
}

// CanPost answers whether m may post in a conversation they belong to: everybody, unless it is restricted.
func (m Member) CanPost(in Posting) bool {
	return !in.Restricted || m.manages() || in.Named
}

// CanReply answers whether m may reply in the threads of a conversation they belong to: whoever may post there, and
// everybody else unless its threads are restricted as well.
func (m Member) CanReply(in Posting) bool {
	return !in.RepliesRestricted || m.CanPost(in)
}

// BrowsesChannels answers whether m sees the public channels they do not belong to, and may join one on their
// own. A bot does not: it sees only the conversations it belongs to, and somebody adds it
// (docs/specification.md 3.22). Neither does a guest, whom only whoever manages the space puts into a
// channel (3.3).
func (m Member) BrowsesChannels() bool {
	return !m.Bot && m.Role != RoleGuest
}

// CanAddToChannel answers whether m may add somebody else to a channel: its members, and for a public
// channel also whoever manages the space. A guest adds nobody, and only whoever manages the space adds a
// guest: it widens what the guest sees. Joining a public channel oneself needs no right but BrowsesChannels.
func (m Member) CanAddToChannel(inChannel, public, guest bool) bool {
	if m.Role == RoleGuest {
		return false
	}
	if guest {
		return m.manages() && (inChannel || public)
	}
	return inChannel || (public && m.manages())
}

// CanDescribeChannel answers whether m may set the topic and description of a channel: whoever manages the
// space, and its members except guests.
func (m Member) CanDescribeChannel(inChannel bool) bool {
	return m.manages() || (inChannel && m.Role != RoleGuest)
}

// CanManageGroup answers whether m may change a group, delete it and add or take out its members: whoever
// manages the space, and a member the group of their own while the space lets members manage groups.
func (m Member) CanManageGroup(createdBy uuid.UUID, settings Settings) bool {
	return m.manages() || (m.Role == RoleMember && settings.MembersMayManageGroups && createdBy == m.ID)
}

// CanRemoveEmoji answers whether m may remove an emoji of the space: whoever manages the space, and whoever added it,
// whatever the space allows its members now, as long as they are no guest.
func (m Member) CanRemoveEmoji(createdBy uuid.UUID) bool {
	return !m.Bot && (m.manages() || (m.Role == RoleMember && createdBy == m.ID))
}

// CanEditMessage answers whether m may change the text of a message: only its author.
func (m Member) CanEditMessage(author uuid.UUID) bool {
	return m.ID == author
}

// CanDeleteMessage answers whether m may delete a message: its author, and whoever manages the space.
func (m Member) CanDeleteMessage(author uuid.UUID) bool {
	return m.ID == author || m.manages()
}
