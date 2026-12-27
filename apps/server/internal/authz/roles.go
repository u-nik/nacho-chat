package authz

import (
	"slices"

	"github.com/google/uuid"
)

// SpaceRole is a role a space made for itself (docs/specification.md 3.3), as it is stored: a permission this release does
// not know may be among its permissions, and counts for nothing.
type SpaceRole struct {
	ID          uuid.UUID
	Name        string
	Permissions []string
}

// Held is the one role somebody has in a space: a built-in one, or one the space made.
type Held struct {
	Role Role
	// Own is the role of the space; nil for whoever has a built-in one. Role is RoleMember then: what the server asks of
	// owners and guests as such, it asks of Role alone.
	Own *SpaceRole
}

// Roles returns the four roles every space has, in the order they are listed everywhere.
func Roles() []Role {
	return []Role{RoleOwner, RoleAdmin, RoleMember, RoleGuest}
}

// BuiltIn is somebody with one of the four roles every space has.
func BuiltIn(role Role) Held {
	return Held{Role: role}
}

// Stored is the role of a membership as the database has it: its role, and the ID, the name and the permissions of the role
// of the space, all nil without one. The role of the space counts only for a member; what a membership with another role
// has left of one says nothing. An ID whose role could not be read is a role that allows nothing.
func Stored(role string, id *uuid.UUID, name *string, permissions []string) Held {
	held := BuiltIn(Role(role))
	if id == nil || held.Role != RoleMember {
		return held
	}
	held.Own = &SpaceRole{ID: *id, Permissions: permissions}
	if name != nil {
		held.Own.Name = *name
	}
	return held
}

// valid reports whether somebody can have the role: one of the four, and one of the space only as a member.
func (h Held) valid() bool {
	return h.Role.Valid() && (h.Own == nil || h.Role == RoleMember)
}

// known reports whether this release knows everything the role allows. It does not of a role of the space that could not be
// read: that one allows nothing to whoever has it, and nobody but an owner says it is harmless.
func (h Held) known() bool {
	if h.Own == nil {
		return true
	}
	return h.Own.Permissions != nil && !slices.ContainsFunc(h.Own.Permissions, func(name string) bool { return bit(Permission(name)) == 0 })
}

// resolve is the one place that says what a role allows in a space with these settings. A role nobody gives allows nothing,
// and the settings say nothing about a role of the space: it may less than Member as well as more.
func resolve(held Held, settings Settings) set {
	switch held.Role {
	case RoleOwner:
		return everything
	case RoleAdmin:
		return ofAdmins
	case RoleMember:
		if held.Own == nil {
			return settings.ofMembers()
		}
		var allowed set
		for _, name := range held.Own.Permissions {
			allowed |= bit(Permission(name))
		}
		return allowed
	case RoleGuest:
		if settings.GuestsMayMentionChannel {
			return settings.ofMembers() & setOf(MentionAll)
		}
		return 0
	default:
		return 0
	}
}

// PermissionsOf returns what a role allows in a space with these settings, in the order of Permissions: for whoever shows
// the role and not somebody who has it.
func PermissionsOf(held Held, settings Settings) []Permission {
	return resolve(held, settings).list()
}

// RolesWith returns the built-in roles that have the permission in a space with these settings: for a query that looks for
// the members who have it, so that no query repeats the rule. The query is given the permission as well, and asks the
// stored permissions of whoever has a role of the space.
func RolesWith(permission Permission, settings Settings) []string {
	roles := []string{}
	for _, role := range Roles() {
		if resolve(BuiltIn(role), settings).has(permission) {
			roles = append(roles, string(role))
		}
	}
	return roles
}

// covers answers whether m has everything the role allows beyond what the role Member does in the space right now. It is
// what keeps anybody from giving more than they have (docs/specification.md 3.3): whoever manages the members acts only on
// a role they cover, and gives no other, to themselves neither. A permission this release does not know is one m cannot be
// shown to have, so only an owner covers a role with it.
func (m Member) covers(held Held) bool {
	if m.owns() {
		return true
	}
	beyond := resolve(held, m.settings) &^ resolve(BuiltIn(RoleMember), m.settings)
	return held.known() && beyond&^m.may == 0
}

// CanSwitch answers whether m may change what the space allows everybody with the role Member, and its guests, from one
// state to the other: whoever manages the space, as far as they have themselves what they give or take away. Otherwise a
// setting would lead past covers. Whether the space is open to applications is OpenToApps.
func (m Member) CanSwitch(from, to Settings) bool {
	switched := from.ofMembers() ^ to.ofMembers()
	if from.GuestsMayMentionChannel != to.GuestsMayMentionChannel {
		switched |= setOf(MentionAll)
	}
	return m.Can(ManageSpace) && switched&^m.may == 0
}
