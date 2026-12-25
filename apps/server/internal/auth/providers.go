package auth

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
)

// Provider is an identity provider of the built-in sign-in, over OpenID Connect (docs/specification.md 5.3).
type Provider struct {
	ID   string
	Name string
	// EmailTrusted: an address the provider reports as confirmed counts as confirmed.
	EmailTrusted bool
	// Accounts is "all" or "registration": whether the provider creates an account for every new address or only for
	// one that the installation's registration allows.
	Accounts string
	// FollowSession: the session keeps the provider's refresh token and ends with the provider's session.
	FollowSession bool
	IDP           IdentityProvider
}

// ProvidersOnlyForRegistration is Provider.Accounts for a provider that creates accounts only where the registration
// allows the address.
const ProvidersOnlyForRegistration = "registration"

// Providers are the providers of the built-in sign-in, in the order of the values. A nil *Providers has none.
type Providers struct {
	list []*Provider
	byID map[string]*Provider
}

func NewProviders(list []*Provider) *Providers {
	providers := &Providers{list: list, byID: make(map[string]*Provider, len(list))}
	for _, provider := range list {
		providers.byID[provider.ID] = provider
	}
	return providers
}

// Get returns the provider with this ID.
func (p *Providers) Get(id string) (*Provider, bool) {
	if p == nil {
		return nil, false
	}
	provider, ok := p.byID[id]
	return provider, ok
}

// List returns the providers in their order.
func (p *Providers) List() []*Provider {
	if p == nil {
		return nil
	}
	return p.list
}

// WithProviders sets the providers of the built-in sign-in, whose sessions the manager renews and ends, and returns m.
func (m *Manager) WithProviders(providers *Providers) *Manager {
	m.providers = providers
	return m
}

// providerSignInName is the name of a sign-in at a provider in keycloak_session_id, by which the provider's report of
// its end and the desktop app's copy end with it. A provider ID never begins as ownSignInPrefix: "nacho" is reserved.
func providerSignInName(provider, sid string) string {
	if sid = claimedIdentifier(sid); sid == "" {
		// Without a session ID, the sign-in gets a name of its own: only the report by subject ends it.
		sid = uuid.NewString()
	}
	return provider + ":" + sid
}

// startProvider starts the session of a sign-in through a provider in queries: one the provider follows keeps its
// refresh token; otherwise the session is Nacho's own, and only names the provider.
func (m *Manager) startProvider(ctx context.Context, queries *dbgen.Queries, accountID uuid.UUID, provider *Provider, tokens Tokens) (string, error) {
	if !provider.FollowSession || tokens.RefreshToken == "" {
		return m.startOwnThrough(ctx, queries, accountID, provider.ID)
	}
	sessionID, err := uuid.NewV7()
	if err != nil {
		return "", err
	}
	token, hash := secret.NewToken()
	_, err = queries.CreateProviderSession(ctx, dbgen.CreateProviderSessionParams{
		ID:                sessionID,
		TokenHash:         hash,
		AccountID:         accountID,
		RefreshToken:      m.box.Seal(purposeRefreshToken, []byte(tokens.RefreshToken)),
		TokenExpiresAt:    tokens.AccessExpiry,
		ExpiresAt:         tokens.RefreshExpiry,
		IdentityProvider:  provider.ID,
		KeycloakSessionID: providerSignInName(provider.ID, tokens.SessionID),
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrAccountDeleted
	}
	if err != nil {
		return "", fmt.Errorf("store session: %w", err)
	}
	return token, nil
}

// EndByIdentityProvider ends the sessions a provider of the built-in sign-in follows, on its back-channel report: the
// sessions of its sign-in, or every one of the person's, and then also the applications they connected in a sign-in
// through it (docs/specification.md 3.30).
func (m *Manager) EndByIdentityProvider(ctx context.Context, provider string, token LogoutToken) error {
	var ended []uuid.UUID
	err := db.InTx(ctx, m.pool, func(tx pgx.Tx) error {
		var err error
		sid := claimedIdentifier(token.SessionID)
		if sid == "" {
			ended, err = m.endIdentityTx(ctx, tx, provider, token.Subject)
			return err
		}
		queries, name := m.queries.WithTx(tx), provider+":"+sid
		if _, err := queries.LockSessionsOfProviderSession(ctx, name); err != nil {
			return err
		}
		if ended, err = queries.DeleteSessionsOfProviderSession(ctx, name); err != nil {
			return err
		}
		return chat.LeaveCallsOfSessions(ctx, tx, m.jobs, ended)
	})
	if err != nil {
		return fmt.Errorf("delete sessions ended at identity provider: %w", err)
	}
	for _, sessionID := range ended {
		m.announceEnd(ctx, sessionID)
	}
	return nil
}

// endIdentityTx ends everything a person has through an identity of provider: the sessions, with the calls joined in
// them, and the connected applications of its account.
func (m *Manager) endIdentityTx(ctx context.Context, tx pgx.Tx, provider, subject string) ([]uuid.UUID, error) {
	queries := m.queries.WithTx(tx)
	account, err := queries.GetIdentityAccount(ctx, dbgen.GetIdentityAccountParams{Provider: provider, Subject: subject})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	// The account before its sessions: a confirmation under way (Connections.Allow) comes first and is found.
	if err := queries.LockAccountLinks(ctx, account.ID); err != nil {
		return nil, err
	}
	params := dbgen.LockSessionsOfIdentityParams{Provider: provider, Subject: subject}
	if _, err := queries.LockSessionsOfIdentity(ctx, params); err != nil {
		return nil, err
	}
	ended, err := queries.DeleteSessionsOfIdentity(ctx, dbgen.DeleteSessionsOfIdentityParams(params))
	if err != nil {
		return nil, err
	}
	if err := chat.LeaveCallsOfSessions(ctx, tx, m.jobs, ended); err != nil {
		return nil, err
	}
	return ended, endConnectionsTx(ctx, tx, account.ID, &provider, false)
}

// endThroughTx ends the sessions of an account signed in through provider, but keep, in tx, as endOthersTx does.
func (m *Manager) endThroughTx(ctx context.Context, tx pgx.Tx, accountID uuid.UUID, provider string, keep uuid.UUID) ([]uuid.UUID, error) {
	queries := m.queries.WithTx(tx)
	if _, err := queries.LockSessionsOfAccountThrough(ctx, dbgen.LockSessionsOfAccountThroughParams{AccountID: accountID, Provider: provider, Keep: keep}); err != nil {
		return nil, fmt.Errorf("lock sessions: %w", err)
	}
	ended, err := queries.DeleteSessionsOfAccountThrough(ctx, dbgen.DeleteSessionsOfAccountThroughParams{AccountID: accountID, Provider: provider, Keep: keep})
	if err != nil {
		return nil, fmt.Errorf("delete sessions: %w", err)
	}
	ids := make([]uuid.UUID, 0, len(ended))
	for _, row := range ended {
		ids = append(ids, row.ID)
		if ownSession(row.RefreshToken) {
			continue
		}
		if _, err := m.jobs.InsertTx(ctx, tx, ProviderLogoutArgs{RefreshToken: row.RefreshToken, Provider: row.IdentityProvider}, nil); err != nil {
			return nil, fmt.Errorf("queue sign-out at identity provider: %w", err)
		}
	}
	if err := chat.LeaveCallsOfSessions(ctx, tx, m.jobs, ids); err != nil {
		return nil, err
	}
	return ids, nil
}
