package auth

import "time"

// SetIdentityProviderTimeout shortens how long a renewal waits for Keycloak.
func (m *Manager) SetIdentityProviderTimeout(timeout time.Duration) { m.idpTimeout = timeout }

// SetNow replaces the clock of the handlers.
func (h *Handlers) SetNow(now func() time.Time) { h.now = now }

// SetNow replaces the clock of the manager.
func (m *Manager) SetNow(now func() time.Time) { m.now = now }
