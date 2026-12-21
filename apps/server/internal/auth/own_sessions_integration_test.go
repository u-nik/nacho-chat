//go:build integration

package auth_test

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
)

// ownSession writes a session of Nacho's own, as the built-in sign-in makes it (docs/specification.md 5.3): an empty
// refresh token and token_expires_at equal to expires_at, begun at start and ending at end. It returns the cookie.
func (f *fixture) ownSession(t *testing.T, accountID uuid.UUID, start, end time.Time) (string, uuid.UUID) {
	t.Helper()
	token, hash := secret.NewToken()
	sessionID := uuid.New()
	_, err := f.db.Pool.Exec(context.Background(), `
		insert into sessions (id, token_hash, account_id, refresh_token, token_expires_at, expires_at, created_at)
		values ($1, $2, $3, '', $4, $4, $5)`, sessionID, hash, accountID, end, start)
	if err != nil {
		t.Fatal(err)
	}
	return token, sessionID
}

// account writes an account as the built-in sign-in will: without a user at Keycloak.
func (f *fixture) account(t *testing.T, email string) uuid.UUID {
	t.Helper()
	id := uuid.New()
	if _, err := f.db.Pool.Exec(context.Background(), "insert into accounts (id, email) values ($1, $2)", id, email); err != nil {
		t.Fatal(err)
	}
	return id
}

func (f *fixture) sessionTimes(t *testing.T, sessionID uuid.UUID) (tokenExpiresAt, expiresAt time.Time) {
	t.Helper()
	err := f.db.Pool.QueryRow(context.Background(), "select token_expires_at, expires_at from sessions where id = $1",
		sessionID).Scan(&tokenExpiresAt, &expiresAt)
	if err != nil {
		t.Fatal(err)
	}
	return tokenExpiresAt, expiresAt
}

func near(got, want time.Time) bool {
	return got.Sub(want).Abs() < time.Minute
}

// A session of Nacho's own ends after 30 days without activity and after 90 days at the latest. Its end moves forward
// at most once an hour, and nothing asks a provider for it.
func TestTheEndOfASessionOfNachosOwnMovesForwardAtMostHourly(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	now := time.Now()
	accountID := f.account(t, "own@example.com")

	// Ten days old, last used a day and a half ago: the end moves to 30 days from now.
	token, sessionID := f.ownSession(t, accountID, now.Add(-10*24*time.Hour), now.Add(28*24*time.Hour+12*time.Hour))
	identity, err := f.manager.Authenticate(ctx, requestWith(token))
	if err != nil || identity.SessionID != sessionID || identity.AccountID != accountID {
		t.Fatalf("Authenticate: %+v, %v", identity, err)
	}
	tokenEnd, end := f.sessionTimes(t, sessionID)
	if !near(end, now.Add(30*24*time.Hour)) || !tokenEnd.Equal(end) {
		t.Errorf("after use: ends %v, token %v; want both 30 days from now", end, tokenEnd)
	}

	// Used again within the hour: no write. A changed end shows that one happened.
	if _, err := f.db.Pool.Exec(ctx, "update sessions set expires_at = expires_at - interval '30 minutes', token_expires_at = expires_at - interval '30 minutes' where id = $1", sessionID); err != nil {
		t.Fatal(err)
	}
	_, before := f.sessionTimes(t, sessionID)
	if _, err := f.manager.Authenticate(ctx, requestWith(token)); err != nil {
		t.Fatal(err)
	}
	if _, after := f.sessionTimes(t, sessionID); !after.Equal(before) {
		t.Errorf("the end moved by %v within the hour", after.Sub(before))
	}

	// 89 days old: the end stops at 90 days after the start, however recent the use.
	start := now.Add(-89 * 24 * time.Hour)
	token, sessionID = f.ownSession(t, accountID, start, now.Add(time.Hour))
	if _, err := f.manager.Authenticate(ctx, requestWith(token)); err != nil {
		t.Fatal(err)
	}
	if _, end := f.sessionTimes(t, sessionID); !near(end, start.Add(90*24*time.Hour)) {
		t.Errorf("an old session ends %v, want 90 days after its start", end)
	}

	// Run out: gone, and nobody asked a provider.
	token, _ = f.ownSession(t, accountID, now.Add(-31*24*time.Hour), now.Add(-time.Minute))
	if _, err := f.manager.Authenticate(ctx, requestWith(token)); !errors.Is(err, auth.ErrNoSession) {
		t.Errorf("a session that ran out: %v, want ErrNoSession", err)
	}
	if refreshed := f.idp.Refreshed(); len(refreshed) != 0 {
		t.Errorf("a session of Nacho's own was renewed at the provider: %v", refreshed)
	}
}

// Signing out a session of Nacho's own ends it at once and queues nothing for a provider; a job that a pod of the
// previous release queues for it all the same does nothing.
func TestSigningOutASessionOfNachosOwnEndsNothingAtAProvider(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	accountID := f.account(t, "leaving@example.com")
	token, sessionID := f.ownSession(t, accountID, time.Now(), time.Now().Add(30*24*time.Hour))

	if err := f.manager.End(ctx, sessionID); err != nil {
		t.Fatalf("End: %v", err)
	}
	f.expectEnded(t, sessionID)
	if _, err := f.manager.Authenticate(ctx, requestWith(token)); !errors.Is(err, auth.ErrNoSession) {
		t.Errorf("after signing out: %v", err)
	}
	if n := f.queuedLogouts(t); n != 0 {
		t.Errorf("%d sign-outs at a provider queued", n)
	}
}

// The platform admins are the addresses in the values (docs/specification.md 5.3): decided with every request, in any
// case, and next to Keycloak's realm role as long as Keycloak runs.
func TestPlatformAdminsAreTheAddressesInTheValues(t *testing.T) {
	f := newFixture(t)
	f.manager.WithPlatformAdmins(installation.PlatformAdmins{"admin@example.com"})
	ctx := context.Background()
	end := time.Now().Add(30 * 24 * time.Hour)

	admin, _ := f.ownSession(t, f.account(t, "Admin@Example.com"), time.Now(), end)
	member, _ := f.ownSession(t, f.account(t, "member@example.com"), time.Now(), end)
	for name, check := range map[string]func(string) (auth.Identity, error){
		"Authenticate": func(token string) (auth.Identity, error) { return f.manager.Authenticate(ctx, requestWith(token)) },
		"Lookup":       func(token string) (auth.Identity, error) { return f.manager.Lookup(ctx, requestWith(token)) },
	} {
		if identity, err := check(admin); err != nil || !identity.PlatformAdmin {
			t.Errorf("%s of the listed address: %+v, %v", name, identity, err)
		}
		if identity, err := check(member); err != nil || identity.PlatformAdmin {
			t.Errorf("%s of another address: %+v, %v", name, identity, err)
		}
	}

	// The list follows the address: once it changes, the account is no platform admin any more.
	if _, err := f.db.Pool.Exec(ctx, "update accounts set email = 'former@example.com' where lower(email) = 'admin@example.com'"); err != nil {
		t.Fatal(err)
	}
	if identity, err := f.manager.Authenticate(ctx, requestWith(admin)); err != nil || identity.PlatformAdmin {
		t.Errorf("after the address changed: %+v, %v", identity, err)
	}

	// Keycloak's role still counts while it runs, without the address in the list.
	tokens := authtest.Tokens("kc-role", "role@example.com", "refresh-role")
	role := true
	tokens.PlatformAdmin = &role
	if _, identity := f.start(t, tokens); !identity.PlatformAdmin {
		t.Error("the realm role no longer counts")
	}
}

// An address belongs to one account, without regard to case, among those not deleted (docs/specification.md 5.3).
// A deleted account frees its address for a new one.
func TestAnAddressBelongsToOneAccount(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	first := f.account(t, "jörg@example.org")

	_, err := f.db.Pool.Exec(ctx, "insert into accounts (id, email) values ($1, 'JÖRG@example.org')", uuid.New())
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "23505" || pgErr.ConstraintName != "accounts_email_key" {
		t.Fatalf("a second account with the address in another case: %v", err)
	}
	if _, err := f.db.Pool.Exec(ctx, "update accounts set deleted_at = now() where id = $1", first); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Pool.Exec(ctx, "insert into accounts (id, email) values ($1, 'JÖRG@example.org')", uuid.New()); err != nil {
		t.Errorf("an account with the address of a deleted one: %v", err)
	}

	// An account the built-in sign-in creates names no user at Keycloak.
	var keycloakID string
	if err := f.db.Pool.QueryRow(ctx, "select keycloak_id from accounts where id = $1", first).Scan(&keycloakID); err != nil {
		t.Fatal(err)
	}
	if len(keycloakID) < len("built-in:")+36 || keycloakID[:len("built-in:")] != "built-in:" {
		t.Errorf("keycloak_id of an account without a user at Keycloak: %q", keycloakID)
	}
}

// The copy of the address follows Keycloak. An account whose copy still carries an address that Keycloak now confirms
// for somebody else gives it up and carries none until Keycloak tells it its own: at a sign-in, at a renewal.
func TestAnAddressGoesToTheAccountKeycloakConfirmsItFor(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	_, stale := f.start(t, authtest.Tokens("kc-stale", "moved@example.com", "refresh-stale"))

	// Somebody else has the address at Keycloak now and signs in for the first time.
	_, newcomer := f.start(t, authtest.Tokens("kc-new", "Moved@example.com", "refresh-new"))
	if email := f.email(t, newcomer.AccountID); email != "Moved@example.com" {
		t.Errorf("the newcomer's address %q", email)
	}
	if email := f.email(t, stale.AccountID); email != "" {
		t.Errorf("the stale copy still carries %q", email)
	}

	// The same at a renewal: the newcomer's copy moves on, a third account takes the old address.
	_, third := f.start(t, authtest.Tokens("kc-third", "third@example.com", "refresh-third"))
	token, renewed := f.start(t, expired("kc-renew", "renew@example.com", "refresh-renew"))
	f.idp.SetOnRefresh(func(string) (auth.Tokens, error) {
		return authtest.Tokens("kc-renew", "THIRD@example.com", "refresh-renew-2"), nil
	})
	if _, err := f.manager.Authenticate(ctx, requestWith(token)); err != nil {
		t.Fatalf("renewal onto another account's address: %v", err)
	}
	if email := f.email(t, renewed.AccountID); email != "THIRD@example.com" {
		t.Errorf("renewed copy %q", email)
	}
	if email := f.email(t, third.AccountID); email != "" {
		t.Errorf("the third account still carries %q", email)
	}
}

// The desktop app's copy of a session of Nacho's own keeps the start of the sign-in: copying again and again does not
// carry it past 90 days (docs/specification.md 5.3).
func TestACopyForTheDesktopAppKeepsTheStartOfTheSignIn(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	start := time.Now().Add(-89 * 24 * time.Hour).Truncate(time.Second)
	_, sessionID := f.ownSession(t, f.account(t, "app@example.com"), start, time.Now().Add(time.Hour))
	verifier := strings.Repeat("v", 43)
	sum := sha256.Sum256([]byte(verifier))
	code, _, err := f.manager.IssueAppCode(ctx, sessionID, base64.RawURLEncoding.EncodeToString(sum[:]))
	if err != nil {
		t.Fatal(err)
	}
	copied, err := f.manager.StartFromAppCode(ctx, code, verifier)
	if err != nil {
		t.Fatal(err)
	}
	hash, _ := secret.HashToken(copied)
	var created time.Time
	if err := f.db.Pool.QueryRow(ctx, "select created_at from sessions where token_hash = $1", hash).Scan(&created); err != nil {
		t.Fatal(err)
	}
	if !created.Equal(start) {
		t.Errorf("the copy began %v, want the sign-in's start %v", created, start)
	}
	if _, err := f.manager.Authenticate(ctx, requestWith(copied)); err != nil {
		t.Fatal(err)
	}
	var end time.Time
	if err := f.db.Pool.QueryRow(ctx, "select expires_at from sessions where token_hash = $1", hash).Scan(&end); err != nil {
		t.Fatal(err)
	}
	if !near(end, start.Add(90*24*time.Hour)) {
		t.Errorf("the copy ends %v, want 90 days after the sign-in", end)
	}
}
