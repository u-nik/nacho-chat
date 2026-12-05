// Package authz answers the one question behind every action in a space: may this member do this? It
// knows the table of rights (docs/spezifikation.md 3.3) and nothing else; callers bring the member, the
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
}

// Settings are the parts of a space that widen or narrow what plain members may do.
type Settings struct {
	MembersMayInvite         bool
	MembersMayCreateChannels bool
	MembersMayMentionChannel bool
}

type Action int

const (
	// UpdateSpace changes name, icon and settings.
	UpdateSpace Action = iota
	// DeleteSpace deletes the space or takes the deletion back.
	DeleteSpace
	// Invite creates, lists, renews and revokes invitations.
	Invite
)

func (m Member) manages() bool {
	return m.Role == RoleOwner || m.Role == RoleAdmin
}

// Can answers for actions on the space as a whole.
func (m Member) Can(action Action, settings Settings) bool {
	switch action {
	case UpdateSpace:
		return m.manages()
	case DeleteSpace:
		return m.Role == RoleOwner
	case Invite:
		return m.manages() || (m.Role == RoleMember && settings.MembersMayInvite)
	default:
		return false
	}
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

// SeesEmail answers whether m may see the e-mail address of the member target.
func (m Member) SeesEmail(target uuid.UUID) bool {
	return m.manages() || m.ID == target
}
