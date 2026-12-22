// Package auth signs people in through Keycloak and keeps their web sessions. The browser only ever
// holds a cookie; tokens stay on the server (docs/specification.md 5.3).
package auth

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
	"golang.org/x/sync/singleflight"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
)

const (
	// SessionCookie carries the __Host- prefix: browsers accept it only as Secure, for Path=/ and without
	// Domain, so it is bound to exactly one host name (docs/specification.md 5.13).
	SessionCookie = "__Host-nacho-session"

	// The cookie outlives every session at Keycloak; whether it is still valid is decided on the server.
	sessionCookieLifetime = 180 * 24 * time.Hour

	purposeRefreshToken = "refresh-token"
	idpTimeout          = 10 * time.Second
	// storeTimeout bounds the database work of a renewal, which runs detached from its request.
	storeTimeout = 10 * time.Second
	// refreshRetryDelay is how long a session goes on without renewal after Keycloak failed to answer.
	refreshRetryDelay = 30 * time.Second

	// A session of Nacho's own, which no provider renews (docs/specification.md 5.3), ends after ownSessionIdle
	// without activity and ownSessionMax after it began, the realm's values. Its end moves forward at most once per
	// ownSessionStep.
	ownSessionIdle = 30 * 24 * time.Hour
	ownSessionMax  = 90 * 24 * time.Hour
	ownSessionStep = time.Hour
	// ownSignInPrefix marks the name of a sign-in of Nacho's own in keycloak_session_id; Keycloak's names are UUIDs.
	ownSignInPrefix = "nacho:"
)

// ErrNoSession means the request carries no session that is still valid.
var ErrNoSession = errors.New("auth: no valid session")

// Identity is who a request comes from: a person through their session, or a bot through one of its
// tokens (Token). A request never has both.
type Identity struct {
	SessionID uuid.UUID
	AccountID uuid.UUID
	// PlatformAdmin says whether the account is a platform admin: its address is in the list of the installation
	// (installation.PlatformAdmins), or the session last heard from Keycloak that it has the realm role
	// PlatformAdminRole.
	PlatformAdmin bool
	// Token is set, and the fields above are empty, when a bot's token authenticated the request.
	Token *Token
}

type identityKey struct{}

func WithIdentity(ctx context.Context, identity Identity) context.Context {
	return context.WithValue(ctx, identityKey{}, identity)
}

// IdentityFrom returns who is signed in; ok is false outside of an authenticated request.
func IdentityFrom(ctx context.Context) (Identity, bool) {
	identity, ok := ctx.Value(identityKey{}).(Identity)
	return identity, ok
}

// Store reads sessions. realtime uses it as it is; api uses Manager, which also renews and ends them.
type Store struct {
	queries *dbgen.Queries
}

func NewStore(pool *pgxpool.Pool) *Store {
	return &Store{queries: dbgen.New(pool)}
}

func (s *Store) find(ctx context.Context, r *http.Request) (dbgen.GetSessionByTokenHashRow, []byte, error) {
	cookie, err := r.Cookie(SessionCookie)
	if err != nil {
		return dbgen.GetSessionByTokenHashRow{}, nil, ErrNoSession
	}
	hash, ok := secret.HashToken(cookie.Value)
	if !ok {
		return dbgen.GetSessionByTokenHashRow{}, nil, ErrNoSession
	}
	row, err := s.queries.GetSessionByTokenHash(ctx, hash)
	if errors.Is(err, pgx.ErrNoRows) {
		return dbgen.GetSessionByTokenHashRow{}, nil, ErrNoSession
	}
	if err != nil {
		return dbgen.GetSessionByTokenHashRow{}, nil, fmt.Errorf("load session: %w", err)
	}
	return row, hash, nil
}

// Lookup returns the identity behind the session cookie without renewing anything.
func (s *Store) Lookup(ctx context.Context, r *http.Request) (Identity, error) {
	row, _, err := s.find(ctx, r)
	if err != nil {
		return Identity{}, err
	}
	return Identity{SessionID: row.ID, AccountID: row.AccountID, PlatformAdmin: row.PlatformAdmin}, nil
}

func (s *Store) Active(ctx context.Context, sessionID uuid.UUID) (bool, error) {
	return s.queries.SessionIsActive(ctx, sessionID)
}

// Publisher is the part of the NATS connection the manager needs.
type Publisher interface {
	Publish(subject string, data []byte) error
}

// Jobs is the part of the job client the manager needs.
type Jobs interface {
	InsertTx(ctx context.Context, tx pgx.Tx, args river.JobArgs, opts *river.InsertOpts) (*rivertype.JobInsertResult, error)
}

type Manager struct {
	*Store
	admins     installation.PlatformAdmins
	pool       *pgxpool.Pool
	idp        IdentityProvider
	providers  *Providers
	box        *secret.Box
	publisher  Publisher
	jobs       Jobs
	refreshes  singleflight.Group
	now        func() time.Time
	idpTimeout time.Duration
}

func NewManager(pool *pgxpool.Pool, idp IdentityProvider, box *secret.Box, publisher Publisher, jobs Jobs) *Manager {
	return &Manager{
		Store:      NewStore(pool),
		pool:       pool,
		idp:        idp,
		box:        box,
		publisher:  publisher,
		jobs:       jobs,
		now:        time.Now,
		idpTimeout: idpTimeout,
	}
}

// WithPlatformAdmins sets the addresses of the platform admins (docs/specification.md 5.3) and returns m.
func (m *Manager) WithPlatformAdmins(admins installation.PlatformAdmins) *Manager {
	m.admins = admins
	return m
}

// Lookup returns the identity behind the session cookie without renewing anything.
func (m *Manager) Lookup(ctx context.Context, r *http.Request) (Identity, error) {
	row, _, err := m.find(ctx, r)
	if err != nil {
		return Identity{}, err
	}
	return Identity{SessionID: row.ID, AccountID: row.AccountID, PlatformAdmin: row.PlatformAdmin || m.admins.Includes(row.Email)}, nil
}

// Authenticate returns the identity behind the session cookie. When the token of the session has run
// out, it is renewed at Keycloak first; that is also the moment the session ends if Keycloak says so. A session of
// Nacho's own is never renewed: its end without activity moves forward instead.
func (m *Manager) Authenticate(ctx context.Context, r *http.Request) (Identity, error) {
	row, hash, err := m.find(ctx, r)
	if err != nil {
		return Identity{}, err
	}
	listed := m.admins.Includes(row.Email)
	identity := Identity{SessionID: row.ID, AccountID: row.AccountID, PlatformAdmin: row.PlatformAdmin || listed}
	if ownSession(row.RefreshToken) {
		m.extend(ctx, row)
		return identity, nil
	}
	if m.now().Before(row.TokenExpiresAt) {
		return identity, nil
	}
	// Requests of one session that arrive together share one renewal; it finishes even if the request
	// that started it is cancelled.
	renewed, err, _ := m.refreshes.Do(row.ID.String(), func() (any, error) {
		return m.refresh(context.WithoutCancel(ctx), hash)
	})
	if err != nil {
		return Identity{}, err
	}
	// The renewal may have brought news about the role; the request already goes by it.
	identity.PlatformAdmin = renewed.(bool) || listed
	return identity, nil
}

// ownSession reports whether a session is Nacho's own: no provider renews it, so it keeps no refresh token
// (docs/specification.md 5.3).
func ownSession(refreshToken []byte) bool {
	return len(refreshToken) == 0
}

// ownSessionEnd returns when a session of Nacho's own that began at start ends if it is used at now.
func ownSessionEnd(start, now time.Time) time.Time {
	idle, latest := now.Add(ownSessionIdle), start.Add(ownSessionMax)
	if idle.Before(latest) {
		return idle
	}
	return latest
}

// extend moves the end of a session of Nacho's own forward, at most once per ownSessionStep. A failed write only costs
// the extension: the request goes on, and the next one tries again.
func (m *Manager) extend(ctx context.Context, row dbgen.GetSessionByTokenHashRow) {
	end := ownSessionEnd(row.CreatedAt, m.now())
	if end.Sub(row.ExpiresAt) < ownSessionStep {
		return
	}
	err := m.queries.ExtendOwnSession(ctx, dbgen.ExtendOwnSessionParams{ID: row.ID, ExpiresAt: end})
	if err != nil {
		slog.WarnContext(ctx, "extend session", "sessionId", row.ID, "error", err)
	}
}

// refresh renews the token of a session and returns whether the session belongs to a platform admin
// afterwards. Two pods may do this for the same session at once: both get valid tokens and the later write
// wins. That holds only while the realm does not rotate refresh tokens (revokeRefreshToken stays off,
// .infra/templates/keycloak-realm.yaml).
func (m *Manager) refresh(ctx context.Context, tokenHash []byte) (bool, error) {
	// Keycloak and the database each get their own time: a provider that used up its share must not take
	// away the time to record that.
	loadCtx, cancel := context.WithTimeout(ctx, storeTimeout)
	defer cancel()

	// Read again: a renewal that just finished has already stored a fresh token.
	row, err := m.queries.GetSessionByTokenHash(loadCtx, tokenHash)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, ErrNoSession
	}
	if err != nil {
		return false, fmt.Errorf("load session: %w", err)
	}
	if m.now().Before(row.TokenExpiresAt) {
		return row.PlatformAdmin, nil
	}

	idp := m.idp
	var provider *Provider
	if idp == nil {
		if found, ok := m.providers.Get(row.IdentityProvider); ok && found.FollowSession {
			provider, idp = found, found.IDP
		}
	}
	if idp == nil {
		// A session that a provider renews, where that provider is not configured, or no longer follows it: it ends.
		if err := m.remove(loadCtx, row.ID); err != nil {
			return false, err
		}
		return false, ErrNoSession
	}
	refreshToken, err := m.box.Open(purposeRefreshToken, row.RefreshToken)
	if err != nil {
		slog.ErrorContext(ctx, "refresh token of session cannot be opened; ending session", "sessionId", row.ID)
		if err := m.remove(loadCtx, row.ID); err != nil {
			return false, err
		}
		return false, ErrNoSession
	}

	idpCtx, cancel := context.WithTimeout(ctx, m.idpTimeout)
	tokens, err := idp.Refresh(idpCtx, string(refreshToken))
	cancel()

	ctx, cancel = context.WithTimeout(ctx, storeTimeout)
	defer cancel()
	if errors.Is(err, ErrSessionEnded) {
		if err := m.remove(ctx, row.ID); err != nil {
			return false, err
		}
		return false, ErrNoSession
	}
	if err != nil {
		// Keycloak did not answer. The session stays valid so that a Keycloak outage does not sign
		// everybody out; the next attempt follows shortly.
		slog.WarnContext(ctx, "token renewal failed; session stays valid", "sessionId", row.ID, "error", err)
		return row.PlatformAdmin, m.queries.PostponeSessionRefresh(ctx, dbgen.PostponeSessionRefreshParams{
			ID:             row.ID,
			TokenExpiresAt: m.now().Add(refreshRetryDelay),
		})
	}

	tx, err := m.pool.Begin(ctx)
	if err != nil {
		return false, fmt.Errorf("store renewed session: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	queries := m.queries.WithTx(tx)
	err = queries.UpdateSessionTokens(ctx, dbgen.UpdateSessionTokensParams{
		ID:             row.ID,
		RefreshToken:   m.box.Seal(purposeRefreshToken, []byte(tokens.RefreshToken)),
		TokenExpiresAt: tokens.AccessExpiry,
		ExpiresAt:      tokens.RefreshExpiry,
		// Nil without an ID token: the session keeps what it knew.
		PlatformAdmin: tokens.PlatformAdmin,
	})
	if err != nil {
		return false, fmt.Errorf("store renewed session: %w", err)
	}
	followAddress := provider != nil && provider.EmailTrusted && tokens.EmailVerified && tokens.Email != "" &&
		!strings.EqualFold(tokens.Email, row.Email) && ConfirmableAddress(tokens.Email)
	if provider == nil && tokens.Email != "" && tokens.EmailVerified && tokens.Email != row.Email {
		// The copy of the e-mail address follows Keycloak, but only an address Keycloak has verified. Another account
		// whose copy still carries it gives it up first: an address belongs to one account.
		err = queries.ReleaseEmailOfOthers(ctx, dbgen.ReleaseEmailOfOthersParams{Email: tokens.Email, KeycloakID: tokens.Subject})
		if err != nil {
			return false, fmt.Errorf("release e-mail address: %w", err)
		}
		err = queries.UpdateAccountEmail(ctx, dbgen.UpdateAccountEmailParams{ID: row.AccountID, Email: tokens.Email})
		if err != nil {
			return false, fmt.Errorf("store e-mail address: %w", err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return false, fmt.Errorf("store renewed session: %w", err)
	}
	if followAddress {
		// A provider of the built-in sign-in that the session follows: its address, trusted and confirmed, becomes the
		// account's if no other account carries it, as a change of address does. A failure costs only the address.
		if err := m.followProviderAddress(ctx, row.AccountID, tokens.Email); err != nil {
			slog.WarnContext(ctx, "follow the address of a provider", "sessionId", row.ID, "error", err)
		}
	}
	if tokens.PlatformAdmin != nil {
		return *tokens.PlatformAdmin, nil
	}
	return row.PlatformAdmin, nil
}

// followProviderAddress makes email the account's address as ConfirmEmailChange does: under the lock of the account's
// links, which go, with a notice to the old address. Nothing if another account carries it.
func (m *Manager) followProviderAddress(ctx context.Context, accountID uuid.UUID, email string) error {
	err := pgx.BeginFunc(ctx, m.pool, func(tx pgx.Tx) error {
		queries := m.queries.WithTx(tx)
		if err := queries.LockAccountLinks(ctx, accountID); err != nil {
			return fmt.Errorf("lock links: %w", err)
		}
		// Another renewal of the sign-in, such as that of the desktop app's copy, followed it meanwhile.
		current, err := queries.GetAccountEmail(ctx, accountID)
		if err != nil || strings.EqualFold(current, email) {
			return err
		}
		previous, err := queries.ChangeAccountEmail(ctx, dbgen.ChangeAccountEmailParams{ID: accountID, Email: email})
		if errors.Is(err, pgx.ErrNoRows) {
			return errAddressTaken
		}
		if err != nil {
			return err
		}
		if err := queries.DeleteAccountLinks(ctx, &accountID); err != nil {
			return fmt.Errorf("remove links: %w", err)
		}
		if previous == "" {
			// An account that carried no address has nowhere to send the notice.
			return nil
		}
		id, err := uuid.NewV7()
		if err != nil {
			return err
		}
		if err := queries.QueueEmailNotice(ctx, dbgen.QueueEmailNoticeParams{ID: id, AccountID: accountID, Email: previous, Kind: NoticeEmailChanged}); err != nil {
			return fmt.Errorf("queue notice: %w", err)
		}
		_, err = m.jobs.InsertTx(ctx, tx, EmailNoticeArgs{NoticeID: id}, nil)
		return err
	})
	if errors.Is(err, errAddressTaken) || takenMeanwhile(err) {
		return nil
	}
	return err
}

// errAddressTaken means another account carries the address a provider reported.
var errAddressTaken = errors.New("auth: another account carries the address")

// ErrAccountDeleted means the account of a sign-in is being deleted (docs/specification.md 3.1).
var ErrAccountDeleted = errors.New("auth: the account is being deleted")

// Start creates the account on first sign-in, opens a session and returns the token for the cookie.
func (m *Manager) Start(ctx context.Context, tokens Tokens) (string, error) {
	accountID, err := uuid.NewV7()
	if err != nil {
		return "", err
	}
	sessionID, err := uuid.NewV7()
	if err != nil {
		return "", err
	}
	token, hash := secret.NewToken()

	tx, err := m.pool.Begin(ctx)
	if err != nil {
		return "", fmt.Errorf("start session: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	queries := m.queries.WithTx(tx)
	// Keycloak has confirmed the address for this person: an account whose copy still carries it gives it up.
	err = queries.ReleaseEmailOfOthers(ctx, dbgen.ReleaseEmailOfOthersParams{Email: tokens.Email, KeycloakID: tokens.Subject})
	if err != nil {
		return "", fmt.Errorf("release e-mail address: %w", err)
	}
	// UpsertAccount returns the id of the account that existed already, if one did, and none for an
	// account that is being deleted.
	accountID, err = queries.UpsertAccount(ctx, dbgen.UpsertAccountParams{
		ID:         accountID,
		KeycloakID: tokens.Subject,
		Email:      tokens.Email,
		Name:       claimedName(tokens.Name),
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrAccountDeleted
	}
	if err != nil {
		return "", fmt.Errorf("store account: %w", err)
	}
	err = queries.CreateSession(ctx, dbgen.CreateSessionParams{
		ID:                sessionID,
		TokenHash:         hash,
		AccountID:         accountID,
		RefreshToken:      m.box.Seal(purposeRefreshToken, []byte(tokens.RefreshToken)),
		TokenExpiresAt:    tokens.AccessExpiry,
		ExpiresAt:         tokens.RefreshExpiry,
		IdentityProvider:  claimedIdentifier(tokens.IdentityProvider),
		KeycloakSessionID: claimedIdentifier(tokens.SessionID),
		// A sign-in always carries an ID token (OIDC.Exchange); nil only where a stand-in leaves it out.
		PlatformAdmin: tokens.PlatformAdmin != nil && *tokens.PlatformAdmin,
	})
	if err != nil {
		return "", fmt.Errorf("store session: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return "", fmt.Errorf("start session: %w", err)
	}
	return token, nil
}

// StartOwn opens a session of Nacho's own for an account the built-in sign-in signed in (docs/specification.md 5.3)
// and returns the token for the cookie. It ends 30 days after its last use and 90 days after now at the latest.
func (m *Manager) StartOwn(ctx context.Context, accountID uuid.UUID) (string, error) {
	return m.startOwn(ctx, m.queries, accountID)
}

func (m *Manager) startOwn(ctx context.Context, queries *dbgen.Queries, accountID uuid.UUID) (string, error) {
	return m.startOwnThrough(ctx, queries, accountID, "")
}

// startOwnThrough starts a session of Nacho's own after a sign-in through provider, or "" for the password.
func (m *Manager) startOwnThrough(ctx context.Context, queries *dbgen.Queries, accountID uuid.UUID, provider string) (string, error) {
	sessionID, err := uuid.NewV7()
	if err != nil {
		return "", err
	}
	token, hash := secret.NewToken()
	end := ownSessionEnd(m.now(), m.now())
	_, err = queries.CreateOwnSession(ctx, dbgen.CreateOwnSessionParams{
		ID: sessionID, TokenHash: hash, AccountID: accountID, ExpiresAt: end,
		// The sign-in's own name, by which its copies end with it (LockSessionWithCopies).
		KeycloakSessionID: ownSignInPrefix + uuid.NewString(),
		IdentityProvider:  provider,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrAccountDeleted
	}
	if err != nil {
		return "", fmt.Errorf("store session: %w", err)
	}
	return token, nil
}

// endAllTx ends every session of an account in tx, the desktop app's copies among them, and queues the sign-out at a
// provider for each that has a sign-in there. The caller announces the returned sessions once tx is committed
// (announceEnded).
func (m *Manager) endAllTx(ctx context.Context, tx pgx.Tx, accountID uuid.UUID) ([]uuid.UUID, error) {
	return m.endOthersTx(ctx, tx, accountID, uuid.Nil)
}

// endOthersTx ends every session of an account but keep in tx, as endAllTx does: a new password ends the others.
func (m *Manager) endOthersTx(ctx context.Context, tx pgx.Tx, accountID, keep uuid.UUID) ([]uuid.UUID, error) {
	queries := m.queries.WithTx(tx)
	// First the lock, then the deletion in a statement of its own, as in End.
	if _, err := queries.LockSessionsOfAccount(ctx, dbgen.LockSessionsOfAccountParams{AccountID: accountID, Keep: keep}); err != nil {
		return nil, fmt.Errorf("lock sessions: %w", err)
	}
	ended, err := queries.DeleteSessionsOfAccountForEnd(ctx, dbgen.DeleteSessionsOfAccountForEndParams{AccountID: accountID, Keep: keep})
	if err != nil {
		return nil, fmt.Errorf("delete sessions: %w", err)
	}
	ids := make([]uuid.UUID, 0, len(ended))
	for _, row := range ended {
		ids = append(ids, row.ID)
		if ownSession(row.RefreshToken) {
			continue
		}
		if _, err := m.jobs.InsertTx(ctx, tx, ProviderLogoutArgs{RefreshToken: row.RefreshToken, Provider: m.logoutProvider(row.IdentityProvider)}, nil); err != nil {
			return nil, fmt.Errorf("queue sign-out at identity provider: %w", err)
		}
	}
	return ids, nil
}

// announceEnded tells realtime about sessions whose end is committed.
func (m *Manager) announceEnded(ctx context.Context, sessions []uuid.UUID) {
	for _, sessionID := range sessions {
		m.announceEnd(ctx, sessionID)
	}
}

// EndReplaced ends the session that the browser of r holds, if it holds one: a new sign-in replaces it
// (docs/specification.md 5.3). Without a session, or if it cannot be ended, nothing happens but a note in the log.
func (m *Manager) EndReplaced(ctx context.Context, r *http.Request) {
	previous, err := m.Store.Lookup(ctx, r)
	if err != nil {
		return
	}
	if err := m.End(ctx, previous.SessionID); err != nil {
		slog.WarnContext(ctx, "end replaced session", "sessionId", previous.SessionID, "error", err)
	}
}

// announceEnd tells realtime to close the connections of a session whose end is committed. A lost event
// is caught by realtime, which re-checks the sessions of its connections.
func (m *Manager) announceEnd(ctx context.Context, sessionID uuid.UUID) {
	if err := m.publisher.Publish(events.SessionEnded(sessionID), nil); err != nil {
		slog.WarnContext(ctx, "publish end of session", "sessionId", sessionID, "error", err)
	}
}

// remove deletes a session that Keycloak has ended already or that is being replaced within the same
// sign-in at Keycloak. A session that is gone already is not an error.
func (m *Manager) remove(ctx context.Context, sessionID uuid.UUID) error {
	_, err := m.queries.DeleteSession(ctx, sessionID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("delete session: %w", err)
	}
	m.announceEnd(ctx, sessionID)
	return nil
}

// EndByProvider ends the sessions Keycloak has ended on its side: an admin signed the person out or the
// person did so in the account console. A session that merely runs out there is not reported; it ends
// here when its token can no longer be renewed. Nothing is sent back to Keycloak.
//
// The sessions are locked first and deleted in a statement after it: a copy for the desktop app that is under
// way (StartFromAppCode) is committed by then and ends with them.
func (m *Manager) EndByProvider(ctx context.Context, token LogoutToken) error {
	tx, err := m.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("delete sessions ended at identity provider: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	queries := m.queries.WithTx(tx)
	var ended []uuid.UUID
	if sessionID := claimedIdentifier(token.SessionID); sessionID != "" {
		if _, err = queries.LockSessionsOfProviderSession(ctx, sessionID); err == nil {
			ended, err = queries.DeleteSessionsOfProviderSession(ctx, sessionID)
		}
	} else {
		if _, err = queries.LockSessionsOfAccountByProviderID(ctx, token.Subject); err == nil {
			ended, err = queries.DeleteSessionsOfAccountByProviderID(ctx, token.Subject)
		}
	}
	if err != nil {
		return fmt.Errorf("delete sessions ended at identity provider: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("delete sessions ended at identity provider: %w", err)
	}
	for _, sessionID := range ended {
		m.announceEnd(ctx, sessionID)
	}
	return nil
}

// End signs the session out. Here it ends at once, and with it the sessions on the same sign-in at Keycloak, the
// desktop app's copy among them (StartFromAppCode); the sign-out at Keycloak is a job in the same transaction, so it
// is neither lost nor does it depend on Keycloak answering right now.
func (m *Manager) End(ctx context.Context, sessionID uuid.UUID) error {
	tx, err := m.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("end session: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	queries := m.queries.WithTx(tx)
	// First the lock, then the deletion in a statement of its own, as in EndByProvider: a copy for the app that is
	// under way holds the session it copies, and only a statement after the wait sees the copy.
	if _, err := queries.LockSessionWithCopies(ctx, sessionID); err != nil {
		return fmt.Errorf("lock session: %w", err)
	}
	ended, err := queries.DeleteSessionWithCopies(ctx, sessionID)
	if err != nil {
		return fmt.Errorf("delete session: %w", err)
	}
	own := slices.IndexFunc(ended, func(row dbgen.DeleteSessionWithCopiesRow) bool { return row.Own })
	if own < 0 {
		return nil
	}
	// A session of Nacho's own has no sign-in at a provider to end.
	if !ownSession(ended[own].RefreshToken) {
		if _, err := m.jobs.InsertTx(ctx, tx, ProviderLogoutArgs{RefreshToken: ended[own].RefreshToken, Provider: m.logoutProvider(ended[own].IdentityProvider)}, nil); err != nil {
			return fmt.Errorf("queue sign-out at identity provider: %w", err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("end session: %w", err)
	}
	for _, row := range ended {
		m.announceEnd(ctx, row.ID)
	}
	return nil
}

func sessionCookie(value string, maxAge int) *http.Cookie {
	return &http.Cookie{
		Name:     SessionCookie,
		Value:    value,
		Path:     "/",
		MaxAge:   maxAge,
		Secure:   true,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
	}
}

// NewSessionCookie returns the cookie for a token from Start.
func NewSessionCookie(token string) *http.Cookie {
	return sessionCookie(token, int(sessionCookieLifetime.Seconds()))
}

// ExpiredSessionCookie makes the browser drop the session cookie.
func ExpiredSessionCookie() *http.Cookie {
	return sessionCookie("", -1)
}

// logoutProvider names the provider of the built-in sign-in whose sign-in a sign-out ends, or "" for Keycloak.
func (m *Manager) logoutProvider(identityProvider string) string {
	if m.idp != nil {
		return ""
	}
	return identityProvider
}
