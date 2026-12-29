//go:build integration

// Package apptest puts an installation together for the integration tests: what the roles api and worker run on in
// production, with stand-ins for what lies outside the process. The tests of internal/api reach it through HTTP; those
// of the domain packages (internal/chat, internal/spaces, internal/workflows, internal/accounts) call their package
// themselves, without a server in between (Domain). Their files belong to the package with the suffix _test, because
// this one imports all of them.
package apptest

import (
	"bytes"
	"context"
	"net/url"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/clamav"
	"github.com/u-nik/nacho-chat/apps/server/internal/dnsproof"
	"github.com/u-nik/nacho-chat/apps/server/internal/dnsproof/dnstest"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/imaging/sandbox"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail/mailtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/media"
	"github.com/u-nik/nacho-chat/apps/server/internal/media/mediatest"
	"github.com/u-nik/nacho-chat/apps/server/internal/push"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

const (
	// Provider is the ID of the identity provider that App.IDP stands in for.
	Provider = "test"
	// CallPeople is how many people may be in one call in a test: few, so that a test fills a call.
	CallPeople = 3
	// PasskeyHost is the host name the passkeys of a test belong to: the server of a test listens on an IP address, which
	// passkeys do not work with.
	PasskeyHost = "chat.example"
	// proxies is how many proxies the installation of the tests names: a request without X-Forwarded-For has passed none
	// of them, and its address is not certain (httpx.ClientAddress).
	proxies = 1
)

// Everybody are the settings of most tests: anybody registers, and everybody creates spaces.
var Everybody = installation.Settings{
	Registration:  installation.Registration{Mode: installation.RegistrationOpen},
	SpaceCreation: installation.SpaceCreationEveryone,
}

// Main runs the tests of a package whose worker makes previews of images, called from its TestMain: the test binary is
// then also the decoder that worker starts in a process of its own, as the server's binary is. Started with
// "thumbnail", it serves as `nacho thumbnail` does.
func Main(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == "thumbnail" {
		os.Exit(sandbox.Serve(os.Args[2:], os.Stdin, os.Stdout, os.Stderr))
	}
	os.Exit(m.Run())
}

// App is an installation of one test: a database of its own, the servers of the test run, and stand-ins for the rest.
type App struct {
	Database *testenv.DB
	// Deps is what api is put together from.
	Deps api.Dependencies
	// IDP stands in for the provider Provider; where Deps names no provider, it stands for nothing.
	IDP *authtest.IdentityProvider
	// Outbox takes the e-mails of worker.
	Outbox *mailtest.Outbox
	// Pushes stands in for the push service of the browsers, Presence for who is at one.
	Pushes   *PushService
	Presence *Presence
	// Limits brakes frequent actions once a test puts rules in place; until then nothing is braked, as
	// many tests send long histories in a moment.
	Limits *Limits
	// Commands calls the systems of custom commands, the addresses of event subscriptions and of web request steps:
	// the client of production, only that it reaches the servers of a test.
	Commands *CommandCalls
	// Applications are the documents connected applications publish about themselves, by address.
	Applications *ApplicationDocuments
	// DNS stands in for the name servers of the cluster; Deps.DNS is how api and worker ask it.
	DNS *dnstest.Server
	// LiveKit stands in for the media server of calls; Deps.Calls is how api and worker reach it.
	LiveKit *mediatest.LiveKit
	// Thumbnails is the process worker decodes the images in whose header does not bound decoding.
	Thumbnails *CountingSandbox
	// Scanner is the virus scanner the worker hands files to: the clamd of the test run, unless a test
	// puts another in place before it starts the worker.
	Scanner chat.Scanner
	// UnscannedThumbnails is the installation's switch for thumbnails of images nobody scanned, off unless a test
	// sets it before it starts the worker.
	UnscannedThumbnails bool
	// Previews calls the pages of links for the worker; without one, worker leaves every link without a
	// preview, as where the installation switched them off.
	Previews chat.Fetcher

	owner *pgx.Conn
}

// New puts an installation together that browsers reach at origin. The options are on except the captcha, which no test
// solves, the set-up of the bucket, which testenv does, and a name for the app. It names no application of its own and
// has no build of the web client: api needs one (WebDir). change, if there is one, replaces what a test is about.
func New(t *testing.T, origin string, database *testenv.DB, change func(*api.Dependencies)) *App {
	t.Helper()
	public, err := url.Parse(origin)
	if err != nil {
		t.Fatal(err)
	}
	box, err := secret.NewBox([][]byte{bytes.Repeat([]byte{4}, 32)})
	if err != nil {
		t.Fatal(err)
	}
	passwords, err := auth.NewPasswords(auth.PasswordParams{Memory: 64, Passes: 1, Lanes: 1, SaltLen: 16, KeyLen: 32})
	if err != nil {
		t.Fatal(err)
	}
	passkeys, err := auth.NewPasskeys(urls.New(&url.URL{Scheme: "https", Host: PasskeyHost}))
	if err != nil {
		t.Fatal(err)
	}
	a := &App{
		Database: database, IDP: &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/auth"},
		Outbox: &mailtest.Outbox{}, Pushes: newPushService(t), Presence: &Presence{status: map[uuid.UUID]openapi.PresenceStatus{}},
		Limits: newLimits(), Commands: newCommandCalls(), Applications: &ApplicationDocuments{}, LiveKit: mediatest.New(t),
		DNS:     dnstest.New(t),
		Scanner: clamav.New(testenv.ClamdAddress(t)),
		Thumbnails: &CountingSandbox{
			Sandbox: sandbox.New(sandbox.Limits{Memory: sandbox.Memory, Time: sandbox.TimeLimit}, os.Args[0], "thumbnail"),
		},
	}
	// Any key will do: the stand-in for the push service does not check who signs.
	pusher, err := push.NewSender(push.Config{
		PrivateKey: bytes.Repeat([]byte{7}, 32), Subject: origin,
		Hosts: []string{PushHost}, Transport: a.Pushes.transport(),
	})
	if err != nil {
		t.Fatal(err)
	}
	a.Deps = api.Dependencies{
		Pool:         database.Pool,
		Bus:          testenv.NATS(t),
		Store:        testenv.ObjectStore(t, origin),
		Box:          box,
		Public:       urls.New(public),
		Installation: Everybody,
		Passwords:    passwords,
		Push:         pusher,
		Outbound:     calls{a.Commands, a.Applications},
		DNS:          dnsproof.With(a.DNS.Resolver()),
		Limits:       a.Limits,
		Metrics:      prometheus.NewRegistry(),
		// Trusted, for every address and following the session: a person signs in at once, with the provider's name,
		// and renews the session there.
		Providers: auth.NewProviders([]*auth.Provider{{
			ID: Provider, Name: "Test", EmailTrusted: true, Accounts: "all", FollowSession: true, IDP: a.IDP,
		}}),
		PasswordSignIn:       true,
		Passkeys:             passkeys,
		LinkPreviews:         true,
		OutboundIntegrations: true,
		TrustedProxies:       proxies,
		Calls: media.New(media.Config{
			PublicURL: &url.URL{Scheme: "https", Host: "calls.nacho.example"}, APIURL: a.LiveKit.URL,
			Key: mediatest.Key, Secret: mediatest.Secret,
		}),
		CallPeople:            CallPeople,
		ConnectedApplications: true,
		ClientErrorReports:    true,
	}
	if change != nil {
		change(&a.Deps)
	}
	return a
}

// StartWorker runs the role worker until the test ends. Jobs that are queued are worked from then on.
func (a *App) StartWorker(t *testing.T) {
	t.Helper()
	a.StartWorkerOn(t, a.Deps.Store)
}

// StartWorkerOn runs the role worker with the given object store, such as one that holds a job up at a
// moment the test wants to act in.
func (a *App) StartWorkerOn(t *testing.T, store chat.Store) {
	t.Helper()
	deps := worker.Dependencies{
		Providers: a.Deps.Providers, Box: a.Deps.Box, Public: a.Deps.Public, Mail: a.Outbox,
		Events: events.NewPublisher(a.Deps.Bus, prometheus.NewRegistry()), Store: store, Archives: a.Deps.Store, Marks: a.Deps.Store, WebAssets: a.Deps.Store,
		Presence: a.Presence, Push: a.Deps.Push, Scanner: a.Scanner, Installation: a.Deps.Installation, Previews: a.Previews,
		Sandbox: a.Thumbnails, CallPeople: CallPeople, DNS: a.Deps.DNS, UnscannedThumbnails: a.UnscannedThumbnails,
	}
	// A nil *media.Server in the interface would count as one.
	if a.Deps.Calls != nil {
		deps.Calls = a.Deps.Calls
	}
	if a.Deps.OutboundIntegrations {
		deps.Integrations = a.Commands
	}
	client, err := worker.NewClient(a.Database.Pool, deps)
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	stopped := make(chan error, 1)
	go func() { stopped <- worker.Run(ctx, client) }()
	t.Cleanup(func() {
		cancel()
		select {
		case err := <-stopped:
			if err != nil {
				t.Errorf("worker: %v", err)
			}
		case <-time.After(40 * time.Second):
			t.Error("the worker did not stop")
		}
	})
}

// Owner is a connection as the owner of the tables, past the rules that bind the application: the same one for the
// whole test.
func (a *App) Owner(t *testing.T) *pgx.Conn {
	t.Helper()
	if a.owner == nil {
		a.owner = a.Database.Owner(t)
	}
	return a.owner
}

// SQL runs a statement as the owner of the tables: to put a state in place that would take days to come about, or to
// look at what a request left behind.
func (a *App) SQL(t *testing.T, statement string, args ...any) {
	t.Helper()
	if _, err := a.Owner(t).Exec(context.Background(), statement, args...); err != nil {
		t.Fatalf("%s: %v", statement, err)
	}
}

// Count returns the number a statement selects as the owner of the tables.
func (a *App) Count(t *testing.T, statement string, args ...any) (n int) {
	t.Helper()
	if err := a.Owner(t).QueryRow(context.Background(), statement, args...).Scan(&n); err != nil {
		t.Fatalf("%s: %v", statement, err)
	}
	return n
}

// Eventually waits for something another goroutine brings about, such as a worked job.
func Eventually(t *testing.T, what string, done func() bool) {
	t.Helper()
	EventuallyWithin(t, 20*time.Second, what, done)
}

// EventuallyWithin is Eventually with a limit of its own, for work that takes long on a busy machine.
func EventuallyWithin(t *testing.T, limit time.Duration, what string, done func() bool) {
	t.Helper()
	deadline := time.Now().Add(limit)
	for !done() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(20 * time.Millisecond)
	}
}
