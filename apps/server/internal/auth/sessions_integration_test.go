//go:build integration

package auth_test

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/nats-io/nats.go"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

type fixture struct {
	db      *testenv.DB
	idp     *authtest.IdentityProvider
	manager *auth.Manager
	ended   *nats.Subscription
	jobs    auth.Jobs
	conn    *nats.Conn
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	database := testenv.Database(t)
	conn := testenv.NATS(t)
	ended, err := conn.SubscribeSync(events.SessionEndedAll)
	if err != nil {
		t.Fatal(err)
	}
	box, err := secret.NewBox([][]byte{bytes.Repeat([]byte{3}, 32)})
	if err != nil {
		t.Fatal(err)
	}
	jobs, err := worker.NewInserter(database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	idp := &authtest.IdentityProvider{}
	return &fixture{db: database, idp: idp, manager: auth.NewManager(database.Pool, idp, box, conn, jobs), ended: ended, jobs: jobs, conn: conn}
}

// queuedLogouts counts the jobs that end a session at the provider.
func (f *fixture) queuedLogouts(t *testing.T) (n int) {
	t.Helper()
	err := f.db.Pool.QueryRow(context.Background(), "select count(*) from river.river_job where kind = $1",
		auth.ProviderLogoutArgs{}.Kind()).Scan(&n)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func requestWith(token string) *http.Request {
	request := httptest.NewRequest(http.MethodGet, "/", nil)
	request.AddCookie(&http.Cookie{Name: auth.SessionCookie, Value: token})
	return request
}

// expired returns an answer of the provider whose access token has already run out, so that the next
// request has to renew it.
func expired(subject, email, refreshToken string) auth.Tokens {
	tokens := authtest.Tokens(subject, email, refreshToken)
	tokens.AccessExpiry = time.Now().Add(-time.Second)
	return tokens
}

func (f *fixture) start(t *testing.T, tokens auth.Tokens) (string, auth.Identity) {
	t.Helper()
	token, err := f.manager.Start(context.Background(), tokens)
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	identity, err := f.manager.Lookup(context.Background(), requestWith(token))
	if err != nil {
		t.Fatalf("Lookup of a new session: %v", err)
	}
	return token, identity
}

func (f *fixture) email(t *testing.T, accountID uuid.UUID) string {
	t.Helper()
	var email string
	if err := f.db.Pool.QueryRow(context.Background(), "select email from accounts where id = $1", accountID).Scan(&email); err != nil {
		t.Fatal(err)
	}
	return email
}

// nextEnded returns whether an event for the session arrives within wait. The NATS server is shared with
// the tests of other packages, so events of their sessions pass by here as well and are skipped.
func (f *fixture) nextEnded(t *testing.T, sessionID uuid.UUID, wait time.Duration) bool {
	t.Helper()
	deadline := time.Now().Add(wait)
	for {
		msg, err := f.ended.NextMsg(time.Until(deadline))
		if err != nil {
			return false
		}
		if got, ok := events.SessionOfEnded(msg.Subject); ok && got == sessionID {
			return true
		}
	}
}

// expectEnded waits for the event that tells realtime to close the connections of the session.
func (f *fixture) expectEnded(t *testing.T, sessionID uuid.UUID) {
	t.Helper()
	if !f.nextEnded(t, sessionID, 5*time.Second) {
		t.Fatalf("no event for the ended session %s", sessionID)
	}
}

func (f *fixture) expectNotEnded(t *testing.T, sessionID uuid.UUID) {
	t.Helper()
	if f.nextEnded(t, sessionID, 200*time.Millisecond) {
		t.Fatalf("session %s was announced as ended", sessionID)
	}
}

func TestStartCreatesAccountOnceAndASessionPerSignIn(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()

	tokenA, first := f.start(t, authtest.Tokens("kc-1", "ada@example.com", "refresh-a"))
	tokenB, second := f.start(t, authtest.Tokens("kc-1", "ada@example.com", "refresh-b"))
	_, other := f.start(t, authtest.Tokens("kc-2", "grace@example.com", "refresh-c"))

	if first.AccountID != second.AccountID {
		t.Error("a second sign-in of the same person created a second account")
	}
	if first.SessionID == second.SessionID || tokenA == tokenB {
		t.Error("two sign-ins share a session")
	}
	if other.AccountID == first.AccountID {
		t.Error("two people share an account")
	}
	if got := f.email(t, first.AccountID); got != "ada@example.com" {
		t.Errorf("stored e-mail address = %q", got)
	}

	identity, err := f.manager.Authenticate(ctx, requestWith(tokenA))
	if err != nil || identity != first {
		t.Fatalf("Authenticate = %+v, %v", identity, err)
	}
	if len(f.idp.Refreshed()) != 0 {
		t.Error("a session with a valid token was renewed")
	}
}

// A copy of the database must hold nothing a browser or Keycloak would accept.
func TestDatabaseHoldsNeitherCookieNorRefreshTokenInTheClear(t *testing.T) {
	f := newFixture(t)
	token, identity := f.start(t, authtest.Tokens("kc-1", "ada@example.com", "refresh-token-in-the-clear"))

	var hash, sealed []byte
	err := f.db.Pool.QueryRow(context.Background(), "select token_hash, refresh_token from sessions where id = $1", identity.SessionID).Scan(&hash, &sealed)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(hash, []byte(token)) || bytes.Contains(sealed, []byte(token)) {
		t.Error("the session row contains the cookie value")
	}
	if bytes.Contains(sealed, []byte("refresh-token-in-the-clear")) {
		t.Error("the session row contains the refresh token unencrypted")
	}
}

func TestAuthenticateRejectsWhatIsNotASession(t *testing.T) {
	f := newFixture(t)
	f.start(t, authtest.Tokens("kc-1", "ada@example.com", "refresh"))
	unknown, _ := secret.NewToken()

	requests := map[string]*http.Request{
		"no cookie":     httptest.NewRequest(http.MethodGet, "/", nil),
		"empty cookie":  requestWith(""),
		"garbage":       requestWith("not-a-token"),
		"unknown token": requestWith(unknown),
	}
	for name, request := range requests {
		if _, err := f.manager.Authenticate(context.Background(), request); !errors.Is(err, auth.ErrNoSession) {
			t.Errorf("%s: err = %v, want ErrNoSession", name, err)
		}
	}
}

func TestSessionEndsWithItsRefreshToken(t *testing.T) {
	f := newFixture(t)
	tokens := authtest.Tokens("kc-1", "ada@example.com", "refresh")
	tokens.RefreshExpiry = time.Now().Add(-time.Minute)
	token, err := f.manager.Start(context.Background(), tokens)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.manager.Authenticate(context.Background(), requestWith(token)); !errors.Is(err, auth.ErrNoSession) {
		t.Fatalf("err = %v, want ErrNoSession for a session past its end", err)
	}
}

func TestAuthenticateRenewsExpiredTokenAndFollowsTheAddress(t *testing.T) {
	f := newFixture(t)
	token, identity := f.start(t, expired("kc-1", "ada@example.com", "refresh-1"))
	f.idp.OnRefresh = func(string) (auth.Tokens, error) {
		return authtest.Tokens("kc-1", "ada@new.example", "refresh-2"), nil
	}

	got, err := f.manager.Authenticate(context.Background(), requestWith(token))
	if err != nil || got != identity {
		t.Fatalf("Authenticate = %+v, %v", got, err)
	}
	if refreshed := f.idp.Refreshed(); len(refreshed) != 1 || refreshed[0] != "refresh-1" {
		t.Fatalf("refresh tokens presented = %v", refreshed)
	}
	if email := f.email(t, identity.AccountID); email != "ada@new.example" {
		t.Errorf("e-mail address after renewal = %q, want the one Keycloak reports", email)
	}

	// The renewed token is valid for minutes: the next request must not ask Keycloak again.
	if _, err := f.manager.Authenticate(context.Background(), requestWith(token)); err != nil {
		t.Fatal(err)
	}
	if n := len(f.idp.Refreshed()); n != 1 {
		t.Errorf("%d renewals, want 1", n)
	}
	f.expectNotEnded(t, identity.SessionID)
}

// platformAdmin reads the flag of a session from the database, as the next request finds it.
func (f *fixture) platformAdmin(t *testing.T, sessionID uuid.UUID) bool {
	t.Helper()
	var admin bool
	if err := f.db.Pool.QueryRow(context.Background(), "select platform_admin from sessions where id = $1", sessionID).Scan(&admin); err != nil {
		t.Fatal(err)
	}
	return admin
}

// The session takes from the ID token of the sign-in whether the person is a platform admin.
func TestStartNotesWhetherThePersonIsAPlatformAdmin(t *testing.T) {
	f := newFixture(t)
	admin := authtest.Tokens("kc-root", "root@example.com", "refresh-root")
	yes := true
	admin.PlatformAdmin = &yes

	_, root := f.start(t, admin)
	_, ada := f.start(t, authtest.Tokens("kc-ada", "ada@example.com", "refresh-ada"))
	// A stand-in that leaves the role out entirely signs in nobody as a platform admin.
	unknown := authtest.Tokens("kc-bob", "bob@example.com", "refresh-bob")
	unknown.PlatformAdmin = nil
	_, bob := f.start(t, unknown)

	if !root.PlatformAdmin || !f.platformAdmin(t, root.SessionID) {
		t.Errorf("session of a platform admin: identity %t, stored %t", root.PlatformAdmin, f.platformAdmin(t, root.SessionID))
	}
	for name, identity := range map[string]auth.Identity{"ada": ada, "bob": bob} {
		if identity.PlatformAdmin || f.platformAdmin(t, identity.SessionID) {
			t.Errorf("session of %s counts as a platform admin's", name)
		}
	}
}

// Every renewal that carries an ID token says anew whether the person is a platform admin, and the request
// that renews already goes by it. One without an ID token says nothing, and the session keeps what it knew.
func TestRenewalFollowsThePlatformAdminRole(t *testing.T) {
	f := newFixture(t)
	yes, no := true, false
	signIn := expired("kc-root", "root@example.com", "refresh-1")
	signIn.PlatformAdmin = &yes
	token, identity := f.start(t, signIn)

	for i, step := range []struct {
		name   string
		answer *bool
		want   bool
	}{
		{"without an ID token", nil, true},
		{"role taken away", &no, false},
		{"without an ID token again", nil, false},
		{"role given again", &yes, true},
	} {
		f.idp.OnRefresh = func(refreshToken string) (auth.Tokens, error) {
			tokens := expired("kc-root", "root@example.com", refreshToken+"+")
			tokens.PlatformAdmin = step.answer
			return tokens, nil
		}
		got, err := f.manager.Authenticate(context.Background(), requestWith(token))
		if err != nil {
			t.Fatalf("%s: %v", step.name, err)
		}
		if n := len(f.idp.Refreshed()); n != i+1 {
			t.Fatalf("%s: %d renewals, want %d", step.name, n, i+1)
		}
		if got.SessionID != identity.SessionID || got.PlatformAdmin != step.want {
			t.Errorf("%s: identity %+v, want platform admin %t", step.name, got, step.want)
		}
		if stored := f.platformAdmin(t, identity.SessionID); stored != step.want {
			t.Errorf("%s: stored %t, want %t", step.name, stored, step.want)
		}
		if looked, err := f.manager.Lookup(context.Background(), requestWith(token)); err != nil || looked.PlatformAdmin != step.want {
			t.Errorf("%s: Lookup = %+v, %v", step.name, looked, err)
		}
	}
}

func TestRenewalIgnoresUnverifiedAddress(t *testing.T) {
	f := newFixture(t)
	token, identity := f.start(t, expired("kc-1", "ada@example.com", "refresh-1"))
	f.idp.OnRefresh = func(string) (auth.Tokens, error) {
		tokens := authtest.Tokens("kc-1", "unverified@example.com", "refresh-2")
		tokens.EmailVerified = false
		return tokens, nil
	}

	if _, err := f.manager.Authenticate(context.Background(), requestWith(token)); err != nil {
		t.Fatal(err)
	}
	if email := f.email(t, identity.AccountID); email != "ada@example.com" {
		t.Errorf("e-mail address = %q: an unverified address replaced the verified one", email)
	}
}

func TestSessionEndsWhenTheProviderRefusesTheRefreshToken(t *testing.T) {
	f := newFixture(t)
	token, identity := f.start(t, expired("kc-1", "ada@example.com", "refresh-1"))
	// Without OnRefresh the provider answers that the session has ended.

	if _, err := f.manager.Authenticate(context.Background(), requestWith(token)); !errors.Is(err, auth.ErrNoSession) {
		t.Fatalf("err = %v, want ErrNoSession", err)
	}
	f.expectEnded(t, identity.SessionID)
	if active, err := f.manager.Active(context.Background(), identity.SessionID); err != nil || active {
		t.Fatalf("Active = %v, %v; the session must be gone", active, err)
	}
}

// A Keycloak outage must not sign everybody out.
func TestSessionSurvivesAnUnreachableProvider(t *testing.T) {
	f := newFixture(t)
	token, identity := f.start(t, expired("kc-1", "ada@example.com", "refresh-1"))
	f.idp.Fail = true

	for range 3 {
		got, err := f.manager.Authenticate(context.Background(), requestWith(token))
		if err != nil || got != identity {
			t.Fatalf("Authenticate during the outage = %+v, %v", got, err)
		}
	}
	if n := len(f.idp.Refreshed()); n != 1 {
		t.Errorf("%d attempts in a row, want 1 and then a pause", n)
	}
	f.expectNotEnded(t, identity.SessionID)
}

// Keycloak accepts the connection and never answers: the renewal gives up, and the time it spent waiting
// must not be missing when the session is told to try again later.
func TestSessionSurvivesAProviderThatDoesNotAnswer(t *testing.T) {
	f := newFixture(t)
	token, identity := f.start(t, expired("kc-1", "ada@example.com", "refresh-1"))
	f.idp.Hang = true
	f.manager.SetIdentityProviderTimeout(50 * time.Millisecond)

	for range 3 {
		got, err := f.manager.Authenticate(context.Background(), requestWith(token))
		if err != nil || got != identity {
			t.Fatalf("Authenticate while the provider hangs = %+v, %v", got, err)
		}
	}
	if n := len(f.idp.Refreshed()); n != 1 {
		t.Errorf("%d attempts in a row, want 1 and then a pause", n)
	}
	f.expectNotEnded(t, identity.SessionID)
}

func TestRequestsThatArriveTogetherRenewOnce(t *testing.T) {
	f := newFixture(t)
	token, _ := f.start(t, expired("kc-1", "ada@example.com", "refresh-1"))
	f.idp.OnRefresh = func(string) (auth.Tokens, error) {
		time.Sleep(100 * time.Millisecond)
		return authtest.Tokens("kc-1", "ada@example.com", "refresh-2"), nil
	}

	var wg sync.WaitGroup
	failures := make(chan error, 20)
	for range cap(failures) {
		wg.Go(func() {
			if _, err := f.manager.Authenticate(context.Background(), requestWith(token)); err != nil {
				failures <- err
			}
		})
	}
	wg.Wait()
	close(failures)
	for err := range failures {
		t.Errorf("Authenticate: %v", err)
	}
	if n := len(f.idp.Refreshed()); n != 1 {
		t.Errorf("%d renewals for one session, want 1", n)
	}
}

// The sign-out at the provider is a job of the same transaction; worker runs it (internal/worker).
func TestEndSignsOutHereAndQueuesTheSignOutAtTheProvider(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	token, identity := f.start(t, authtest.Tokens("kc-1", "ada@example.com", "refresh-1"))
	otherToken, _ := f.start(t, authtest.Tokens("kc-1", "ada@example.com", "refresh-2"))

	if err := f.manager.End(ctx, identity.SessionID); err != nil {
		t.Fatalf("End: %v", err)
	}
	if _, err := f.manager.Authenticate(ctx, requestWith(token)); !errors.Is(err, auth.ErrNoSession) {
		t.Errorf("the ended session still signs in: %v", err)
	}
	f.expectEnded(t, identity.SessionID)
	if n := f.queuedLogouts(t); n != 1 {
		t.Errorf("%d sign-outs queued for the provider, want 1", n)
	}
	if _, err := f.manager.Authenticate(ctx, requestWith(otherToken)); err != nil {
		t.Errorf("another session of the same person ended as well: %v", err)
	}

	// A second sign-out of the same session, e.g. from another tab, is not an error and does nothing.
	if err := f.manager.End(ctx, identity.SessionID); err != nil {
		t.Fatalf("second End: %v", err)
	}
	f.expectNotEnded(t, identity.SessionID)
	if n := f.queuedLogouts(t); n != 1 {
		t.Errorf("%d sign-outs queued for the provider after the second End, want 1", n)
	}
	if n := len(f.idp.LoggedOut()); n != 0 {
		t.Errorf("End itself called the provider %d times", n)
	}
}

func TestEndDoesNotDependOnTheProvider(t *testing.T) {
	f := newFixture(t)
	token, identity := f.start(t, authtest.Tokens("kc-1", "ada@example.com", "refresh-1"))
	f.idp.Fail = true

	if err := f.manager.End(context.Background(), identity.SessionID); err != nil {
		t.Fatalf("End while the provider is unreachable: %v", err)
	}
	if _, err := f.manager.Authenticate(context.Background(), requestWith(token)); !errors.Is(err, auth.ErrNoSession) {
		t.Errorf("the session survived the sign-out: %v", err)
	}
	f.expectEnded(t, identity.SessionID)
	if n := f.queuedLogouts(t); n != 1 {
		t.Errorf("%d sign-outs queued for the provider, want 1", n)
	}
}
