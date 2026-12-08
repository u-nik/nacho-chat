// Package installation holds what differs from one installation to the next: who may register and who may
// create Spaces (docs/specification.md 3.17). The code has no separate paths for the hosted service; it reads
// these settings. Keycloak enforces registration itself; the application only stops offering what would fail
// there.
package installation

import (
	"slices"
	"strings"
)

// Settings are the settings of an installation. The zero value is the default: open registration, and every
// account creates Spaces.
type Settings struct {
	Registration  Registration
	SpaceCreation SpaceCreation
}

// RegistrationMode says who may register.
type RegistrationMode string

const (
	RegistrationOpen RegistrationMode = "open"
	// RegistrationDomains lets only addresses of the listed email domains register.
	RegistrationDomains RegistrationMode = "domains"
	// RegistrationOff lets nobody register: whoever runs the installation creates accounts in Keycloak, and
	// invitations reach only existing accounts.
	RegistrationOff RegistrationMode = "off"
)

// Registration is who may register.
type Registration struct {
	Mode RegistrationMode
	// Domains are the email domains, in lower case, whose addresses may register under RegistrationDomains.
	Domains []string
}

// Offered reports whether anybody may register at all.
func (r Registration) Offered() bool {
	return r.Mode != RegistrationOff
}

// Allows reports whether somebody with this address may register: the domain after the last @ counts, in
// any case.
func (r Registration) Allows(email string) bool {
	switch r.Mode {
	case RegistrationOff:
		return false
	case RegistrationDomains:
		at := strings.LastIndexByte(email, '@')
		return at >= 0 && slices.Contains(r.Domains, strings.ToLower(email[at+1:]))
	default:
		return true
	}
}

// SpaceCreation says who may create Spaces.
type SpaceCreation string

const (
	// SpaceCreationEveryone lets every account create Spaces; every account has a confirmed address, the
	// sign-in takes no other (docs/specification.md 3.2).
	SpaceCreationEveryone SpaceCreation = "everyone"
	// SpaceCreationPlatformAdmins lets only platform admins create Spaces: people with the realm role
	// platform-admin in Keycloak (docs/specification.md 5.4).
	SpaceCreationPlatformAdmins SpaceCreation = "platform-admins"
)

// Allows reports whether an account may create Spaces; platformAdmin is what its session knows of the role.
func (s SpaceCreation) Allows(platformAdmin bool) bool {
	return s != SpaceCreationPlatformAdmins || platformAdmin
}
