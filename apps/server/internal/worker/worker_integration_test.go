//go:build integration

package worker_test

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail/mailtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/push"
	"github.com/u-nik/nacho-chat/apps/server/internal/realtime"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

// fixture signs people in through a provider that the sessions follow; idp stands in for it.
type fixture struct {
	database  *testenv.DB
	idp       *authtest.IdentityProvider
	provider  *auth.Provider
	providers *auth.Providers
	box       *secret.Box
	manager   *auth.Manager
	signIn    *auth.BuiltIn
	outbox    *mailtest.Outbox
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	database := testenv.Database(t)
	box, err := secret.NewBox([][]byte{bytes.Repeat([]byte{6}, 32)})
	if err != nil {
		t.Fatal(err)
	}
	jobs, err := worker.NewInserter(database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	idp := &authtest.IdentityProvider{}
	provider := &auth.Provider{ID: "company", Name: "Company", EmailTrusted: true, Accounts: "all", FollowSession: true, IDP: idp}
	providers := auth.NewProviders([]*auth.Provider{provider})
	manager := auth.NewManager(database.Pool, box, testenv.NATS(t), jobs).WithProviders(providers)
	passwords, err := auth.NewPasswords(auth.PasswordParams{Memory: 64, Passes: 1, Lanes: 1, SaltLen: 16, KeyLen: 32})
	if err != nil {
		t.Fatal(err)
	}
	return &fixture{
		database:  database,
		idp:       idp,
		provider:  provider,
		providers: providers,
		box:       box,
		manager:   manager,
		signIn:    auth.NewBuiltIn(database.Pool, manager, passwords, nil, box, jobs, installation.Registration{}).WithProviders(providers, true),
		outbox:    &mailtest.Outbox{},
	}
}

// start signs in through the provider with its answer tokens, as its callback does, and returns the session's token.
func (f *fixture) start(t *testing.T, tokens auth.Tokens) string {
	t.Helper()
	result, err := f.signIn.SignInThrough(context.Background(), f.provider, tokens, "", "en")
	if err != nil || result.SessionToken == "" {
		t.Fatalf("SignInThrough: %+v, %v", result, err)
	}
	return result.SessionToken
}

// run starts the worker role and returns the function that stops it and waits for the end.
func (f *fixture) run(t *testing.T) (stop func()) {
	t.Helper()
	origin, err := url.Parse("https://app.nacho.example")
	if err != nil {
		t.Fatal(err)
	}
	// As in an environment without a key for Web Push: the sender is there and switched off.
	pusher, err := push.NewSender(push.Config{Subject: origin.String()})
	if err != nil {
		t.Fatal(err)
	}
	store := testenv.ObjectStore(t, origin.String())
	client, err := worker.NewClient(f.database.Pool, worker.Dependencies{
		Providers: f.providers,
		Box:       f.box,
		Public:    urls.New(origin),
		Mail:      f.outbox,
		Store:     store,
		Marks:     store,
		WebAssets: store,
		Presence:  realtime.NewPresenceReader(events.OpenPresenceStore(testenv.NATS(t)), prometheus.NewRegistry()),
		Push:      pusher,
	})
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	runCtx, cancel := context.WithCancel(context.Background())
	stopped := make(chan error, 1)
	go func() { stopped <- worker.Run(runCtx, client) }()
	return func() {
		t.Helper()
		cancel()
		select {
		case err := <-stopped:
			if err != nil {
				t.Fatalf("Run: %v", err)
			}
		case <-time.After(40 * time.Second):
			t.Fatal("the worker did not stop")
		}
	}
}

func eventually(t *testing.T, what string, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(30 * time.Second)
	for !condition() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting until %s", what)
		}
		time.Sleep(100 * time.Millisecond)
	}
}

// The worker role starts with the rights of the application role, runs the cleanup once at start and
// stops when asked to.
func TestWorkerRemovesExpiredSessions(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	ctx := context.Background()

	over := authtest.Tokens("kc-1", "ada@example.com", "refresh-1")
	over.RefreshExpiry = time.Now().Add(-time.Hour)
	f.start(t, over)
	f.start(t, authtest.Tokens("kc-1", "ada@example.com", "refresh-2"))

	count := func() (n int) {
		t.Helper()
		if err := f.database.Pool.QueryRow(ctx, "select count(*) from sessions").Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	stop := f.run(t)
	eventually(t, "only the valid session is left", func() bool { return count() == 1 })
	stop()
	if n := count(); n != 1 {
		t.Fatalf("%d sessions after the run: the valid session must stay", n)
	}
}

// A sign-out ends the session at the provider that follows it as well, also when the provider does not answer at that
// moment: the job waits and is tried again.
func TestWorkerEndsSignedOutSessionsAtTheProvider(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	ctx := context.Background()
	token := f.start(t, authtest.Tokens("kc-1", "ada@example.com", "refresh-1"))
	request := httptest.NewRequest(http.MethodGet, "/", nil)
	request.AddCookie(&http.Cookie{Name: auth.SessionCookie, Value: token})
	identity, err := f.manager.Lookup(ctx, request)
	if err != nil {
		t.Fatal(err)
	}

	f.idp.SetFail(true)
	if err := f.manager.End(ctx, identity.SessionID); err != nil {
		t.Fatalf("End: %v", err)
	}
	stop := f.run(t)
	defer stop()

	failedOnce := func() bool {
		var attempts int
		err := f.database.Pool.QueryRow(ctx, "select coalesce(max(attempt), 0) from river.river_job where kind = $1 and state = 'retryable'",
			auth.ProviderLogoutArgs{}.Kind()).Scan(&attempts)
		if err != nil {
			t.Fatal(err)
		}
		return attempts >= 1
	}
	eventually(t, "the job has failed once and waits for its next attempt", failedOnce)
	if out := f.idp.LoggedOut(); len(out) != 0 {
		t.Fatalf("sessions ended at an unreachable provider: %v", out)
	}

	f.idp.SetFail(false)
	eventually(t, "the session is ended at the provider", func() bool { return len(f.idp.LoggedOut()) == 1 })
	if out := f.idp.LoggedOut(); out[0] != "refresh-1" {
		t.Fatalf("sessions ended at the provider = %v", out)
	}
}

// A pod died while it sent an email of the sign-in. Another takes the job up once it stands for longer than such a job
// may take, and the email goes out well within the five minutes that docs/specification.md 5.9 names.
func TestAnEmailOfTheSignInGoesOutAfterACrash(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	ctx := context.Background()
	if err := f.signIn.Register(ctx, "grace@example.com", "", "en"); err != nil {
		t.Fatal(err)
	}
	tag, err := f.database.Pool.Exec(ctx, `
		update river.river_job set state = 'running', attempt = 1, attempted_at = now() - interval '3 minutes',
		       attempted_by = array['a pod that died']
		where kind = $1`, auth.SignInLinkArgs{}.Kind())
	if err != nil || tag.RowsAffected() != 1 {
		t.Fatalf("leave the job behind: %d jobs, %v", tag.RowsAffected(), err)
	}
	stop := f.run(t)
	defer stop()
	eventually(t, "the email goes out", func() bool { return len(f.outbox.To("grace@example.com")) == 1 })
}
