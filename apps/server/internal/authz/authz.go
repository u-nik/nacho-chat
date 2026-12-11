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
)

// Valid reports whether role is one that can be given to a member. The data model also knows "guest",
// which v1 never assigns.
func (r Role) Valid() bool {
	return r == RoleOwner || r == RoleAdmin || r == RoleMember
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

// Settings are the parts of a space that widen or narrow what plain members may do.
type Settings struct {
	MembersMayInvite         bool
	MembersMayCreateChannels bool
	MembersMayMentionChannel bool
	MembersMayManageBots     bool
	MembersMayManageGroups   bool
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
)

func (m Member) manages() bool {
	return m.Role == RoleOwner || m.Role == RoleAdmin
}

// Can answers for actions on the space as a whole.
func (m Member) Can(action Action, settings Settings) bool {
	switch action {
	case UpdateSpace:
		return m.manages()
	case DeleteSpace, ExportSpace, ReadAuditLog, CleanUpPrivateChannels:
		return m.Role == RoleOwner
	case Invite:
		return m.manages() || (m.Role == RoleMember && settings.MembersMayInvite)
	case CreateChannel:
		return m.manages() || (m.Role == RoleMember && settings.MembersMayCreateChannels)
	case ManageChannels:
		return m.manages()
	case MentionChannel:
		return m.manages() || (m.Role == RoleMember && settings.MembersMayMentionChannel)
	case ManageBots:
		// A bot never manages bots, whatever the space allows its members: no token creates another.
		return !m.Bot && (m.manages() || (m.Role == RoleMember && settings.MembersMayManageBots))
	case CreateGroup:
		return m.manages() || (m.Role == RoleMember && settings.MembersMayManageGroups)
	default:
		return false
	}
}

// SeesDeletedSpace answers whether m still gets into a space that is deleted and can be restored. The list
// of spaces of an account applies the same rule in SQL (ListSpacesOfAccount).
func (m Member) SeesDeletedSpace() bool {
	return m.Role == RoleOwner
}

// CanSetRole answers whether m may change a member with the role current to the role next. Only owners
// appoint and demote owners; admins hand out admin and member, but never touch an owner.
func (m Member) CanSetRole(current, next Role) bool {
	if !next.Valid() {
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

// SeesEmail answers whether m may see the e-mail address of the member target.
func (m Member) SeesEmail(target uuid.UUID) bool {
	return m.manages() || m.ID == target
}

// CanRenameChannel answers whether m may rename a channel or make it private: whoever manages the space,
// and the member who created the channel. createdBy is nil for a channel nobody created.
func (m Member) CanRenameChannel(createdBy *uuid.UUID) bool {
	return m.manages() || (m.Role == RoleMember && createdBy != nil && *createdBy == m.ID)
}

// BrowsesChannels answers whether m sees the public channels they do not belong to, and may join one on their
// own. A bot does not: it sees only the conversations it belongs to, and somebody adds it
// (docs/specification.md 3.22).
func (m Member) BrowsesChannels() bool {
	return !m.Bot
}

// CanAddToChannel answers whether m may add somebody else to a channel: its members, and for a public
// channel also whoever manages the space. Joining a public channel oneself needs no right.
func (m Member) CanAddToChannel(inChannel, public bool) bool {
	return inChannel || (public && m.manages())
}

// CanManageGroup answers whether m may change a group, delete it and add or take out its members: whoever
// manages the space, and a member the group of their own while the space lets members manage groups.
func (m Member) CanManageGroup(createdBy uuid.UUID, settings Settings) bool {
	return m.manages() || (m.Role == RoleMember && settings.MembersMayManageGroups && createdBy == m.ID)
}

// CanEditMessage answers whether m may change the text of a message: only its author.
func (m Member) CanEditMessage(author uuid.UUID) bool {
	return m.ID == author
}

// CanDeleteMessage answers whether m may delete a message: its author, and whoever manages the space.
func (m Member) CanDeleteMessage(author uuid.UUID) bool {
	return m.ID == author || m.manages()
}
