//go:build integration

package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/nats-io/nats.go"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/accounts"
	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/clamav"
	"github.com/u-nik/nacho-chat/apps/server/internal/commands"
	"github.com/u-nik/nacho-chat/apps/server/internal/config"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
	"github.com/u-nik/nacho-chat/apps/server/internal/imaging"
	"github.com/u-nik/nacho-chat/apps/server/internal/imaging/sandbox"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail/mailtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/mcpserver"
	"github.com/u-nik/nacho-chat/apps/server/internal/media"
	"github.com/u-nik/nacho-chat/apps/server/internal/media/mediatest"
	"github.com/u-nik/nacho-chat/apps/server/internal/outbound"
	"github.com/u-nik/nacho-chat/apps/server/internal/push"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
	"github.com/u-nik/nacho-chat/apps/server/internal/workflows"
)

// The test binary is also the decoder of images that worker starts in a process of its own, as the
// server's binary is: started with "thumbnail", it serves as `nacho thumbnail` does.
func TestMain(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == "thumbnail" {
		os.Exit(sandbox.Serve(os.Args[2:], os.Stdin, os.Stdout, os.Stderr))
	}
	os.Exit(m.Run())
}

// app is the role api as cmd/nacho wires it, with a stand-in for an identity provider that the sessions follow, as a
// company's Keycloak does (testProvider). Tests that follow a change all the way to an e-mail also start the role
// worker (startWorker), with an outbox instead of a mail server.
type app struct {
	origin string
	// idp stands in for the provider testProvider, which signs in every person a test makes (person); an app of
	// newBuiltInApp has no provider, and idp stands for nothing.
	idp       *authtest.IdentityProvider
	providers *auth.Providers
	database  *testenv.DB
	server    *httptest.Server
	// internal serves what api offers on its internal port.
	internal http.Handler
	outbox   *mailtest.Outbox
	box      *secret.Box
	public   *urls.Public
	owner    *pgx.Conn
	// bus is the connection to NATS the events of the API go out on.
	bus *nats.Conn
	// store is the bucket files go into, in a real object store.
	store *storage.Store
	// pushes stands in for the push service of the browsers, presence for who is at one.
	pushes   *pushService
	pusher   *push.Sender
	presence *presence
	// scanner is the virus scanner the worker hands files to: the clamd of the test run, unless a test
	// puts another in place before it starts the worker.
	scanner chat.Scanner
	// limits brakes frequent actions once a test puts rules in place; until then nothing is braked, as
	// many tests send long histories in a moment.
	limits *testLimits
	// chats is the service of conversations and calls, as api runs it.
	chats *chat.Service
	// installation is who may register and who may create spaces, for api and worker alike.
	installation installation.Settings
	// applications are the documents connected applications publish about themselves, by address; the installation
	// itself names one application, namedApplication.
	applications *applicationDocuments
	// secondPod is another pod of api for the same installation.
	secondPod *httptest.Server
	// previews calls the pages of links for the worker; without one, worker leaves every link without a
	// preview, as where the installation switched them off.
	previews chat.Fetcher
	// commands calls the systems of custom commands, the addresses of event subscriptions and of web request steps,
	// as cmd/nacho wires it, only that it reaches the servers of a test (commandReceiver, eventReceiver).
	commands *commandCalls
	// integrations is false where the installation switched outbound integrations off.
	integrations bool
	// thumbnails is the process worker decodes the images in whose header does not bound decoding.
	thumbnails *countingSandbox
	// livekit stands in for the media server of calls, media is how api and worker reach it.
	livekit *mediatest.LiveKit
	media   *media.Server
}

// testCallPeople is how many people may be in one call in a test: few, so that a test fills a call.
const testCallPeople = 3

// countingSandbox is worker's sandbox as cmd/nacho wires it, and counts the images it gets.
type countingSandbox struct {
	*sandbox.Sandbox
	images atomic.Int32
}

func (s *countingSandbox) MakePreview(ctx context.Context, data []byte, maxWidth, maxHeight int) (imaging.Preview, error) {
	s.images.Add(1)
	return s.Sandbox.MakePreview(ctx, data, maxWidth, maxHeight)
}

// commandCalls is the outbound client of custom commands in a test: it reaches localhost at the ports of the
// receivers a test started, and nothing else.
type commandCalls struct {
	mu     sync.Mutex
	ports  []string
	client *outbound.Client
}

func newCommandCalls() *commandCalls {
	return &commandCalls{client: outbound.New(outbound.Config{InternalHosts: []string{"localhost"}})}
}

func (c *commandCalls) current() *outbound.Client {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.client
}

func (c *commandCalls) open(port string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.ports = append(c.ports, port)
	c.client = outbound.New(outbound.Config{InternalHosts: []string{"localhost"}, ExtraPorts: c.ports})
}

func (c *commandCalls) Post(ctx context.Context, request outbound.PostRequest) (outbound.Answer, error) {
	return c.current().Post(ctx, request)
}

func (c *commandCalls) Allowed(address *url.URL) error {
	return c.current().Allowed(address)
}

// testLimits are the rate limits of the API in a test: none, or a set the test puts in place.
type testLimits struct {
	set atomic.Pointer[ratelimit.Set]
}

func (l *testLimits) Allow(class ratelimit.Class, key string) (bool, time.Duration) {
	set := l.set.Load()
	if set == nil {
		return true, 0
	}
	return set.Allow(class, key)
}

func (l *testLimits) AllowToken(class ratelimit.Class, key string) (bool, time.Duration) {
	set := l.set.Load()
	if set == nil {
		return true, 0
	}
	return set.AllowToken(class, key)
}

// pushService is a push service of a test: it notes which addresses were woken and answers what the test
// tells it to.
type pushService struct {
	server *httptest.Server
	mu     sync.Mutex
	woken  []string
	// gone are the addresses the service says it no longer knows.
	gone map[string]bool
}

// pushHost is the name the stand-in for a push service goes by: the one the certificate of httptest is
// made out to. The server only calls push services at the port of HTTPS, so the transport leads there.
const pushHost = "example.com"

func newPushService(t *testing.T) *pushService {
	t.Helper()
	p := &pushService{gone: map[string]bool{}}
	p.server = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p.mu.Lock()
		defer p.mu.Unlock()
		if p.gone[r.URL.Path] {
			w.WriteHeader(http.StatusGone)
			return
		}
		p.woken = append(p.woken, r.URL.Path)
		w.WriteHeader(http.StatusCreated)
	}))
	t.Cleanup(p.server.Close)
	return p
}

// endpoint is the address of a browser at the service.
func (p *pushService) endpoint(name string) string {
	return "https://" + pushHost + "/" + name
}

// transport reaches the service under its name.
func (p *pushService) transport() http.RoundTripper {
	transport := p.server.Client().Transport.(*http.Transport).Clone()
	transport.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, p.server.Listener.Addr().String())
	}
	return transport
}

// pushed returns how often the browser behind an address was woken.
func (p *pushService) pushed(name string) (n int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, path := range p.woken {
		if path == "/"+name {
			n++
		}
	}
	return n
}

// forget makes the service answer that it no longer knows the address.
func (p *pushService) forget(name string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.gone["/"+name] = true
}

// presence says where members are, for the jobs that ask before they send a push or an e-mail. Nobody is
// anywhere until a test says so.
type presence struct {
	mu     sync.Mutex
	status map[uuid.UUID]openapi.PresenceStatus
	// down makes the store fail, as it does without NATS.
	down bool
}

func (p *presence) Status(_ context.Context, _, memberID uuid.UUID) (openapi.PresenceStatus, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.down {
		return openapi.Offline, events.ErrStoreUnavailable
	}
	if status, ok := p.status[memberID]; ok {
		return status, nil
	}
	return openapi.Offline, nil
}

func (p *presence) set(member uuid.UUID, status openapi.PresenceStatus) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.status[member] = status
}

func (p *presence) fail(down bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.down = down
}

func newApp(t *testing.T) *app {
	t.Helper()
	return newAppWith(t, installation.Settings{
		Registration:  installation.Registration{Mode: installation.RegistrationOpen},
		SpaceCreation: installation.SpaceCreationEveryone,
	})
}

// newAppWith runs api with the settings of an installation other than the default.
func newAppWith(t *testing.T, settings installation.Settings) *app {
	t.Helper()
	return newAppFrom(t, settings, true)
}

// newAppFrom runs api with the settings of an installation; integrations false switches outbound integrations off,
// as NACHO_OUTBOUND_INTEGRATIONS=false does.
func newAppFrom(t *testing.T, settings installation.Settings, integrations bool) *app {
	t.Helper()
	return newAppOf(t, settings, integrations, true)
}

// newBuiltInApp runs api as an installation that signs people in with passwords only, without a provider
// (docs/specification.md 5.3), and without a captcha.
func newBuiltInApp(t *testing.T, settings installation.Settings) *app {
	t.Helper()
	return newAppOf(t, settings, true, false)
}

// testProvider is the ID of the stand-in provider of newApp, which person and signIn sign in through.
const testProvider = "test"

// passkeyHost is the host name the passkeys of a test belong to.
const passkeyHost = "chat.example"

// newLimitedApp runs api, and what a test starts of worker, with a pool and timeouts of their own.
func newLimitedApp(t *testing.T, poolSize int32, timeouts config.DatabaseTimeouts) *app {
	t.Helper()
	return newAppOf(t, installation.Settings{
		Registration:  installation.Registration{Mode: installation.RegistrationOpen},
		SpaceCreation: installation.SpaceCreationEveryone,
	}, true, true, func(cfg *config.Database) { cfg.PoolSize, cfg.Timeouts = poolSize, timeouts })
}

func newAppOf(t *testing.T, settings installation.Settings, integrations, withProvider bool, configure ...func(*config.Database)) *app {
	t.Helper()
	database := testenv.Database(t, configure...)
	idp := &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/auth"}
	var providers *auth.Providers
	if withProvider {
		// Trusted, for every address and following the session: a person signs in at once, with the provider's name,
		// and renews the session there.
		providers = auth.NewProviders([]*auth.Provider{{
			ID: testProvider, Name: "Test", EmailTrusted: true, Accounts: "all", FollowSession: true, IDP: idp,
		}})
	}

	// The public origin is only known once the server listens; the session cookie needs HTTPS.
	var handler http.Handler
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		handler.ServeHTTP(w, r)
	}))
	server.StartTLS()
	t.Cleanup(server.Close)

	base, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	public := urls.New(base)
	box, err := secret.NewBox([][]byte{bytes.Repeat([]byte{4}, 32)})
	if err != nil {
		t.Fatal(err)
	}
	jobs, err := worker.NewInserter(database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	bus := testenv.NATS(t)
	sessions := auth.NewManager(database.Pool, box, bus, jobs).WithPlatformAdmins(settings.PlatformAdmins).WithProviders(providers)
	passwords, err := auth.NewPasswords(auth.PasswordParams{Memory: 64, Passes: 1, Lanes: 1, SaltLen: 16, KeyLen: 32})
	if err != nil {
		t.Fatal(err)
	}
	// The server listens on an IP address, which passkeys do not work with: they belong to a host name of their own here.
	passkeys, err := auth.NewPasskeys(urls.New(&url.URL{Scheme: "https", Host: passkeyHost}))
	if err != nil {
		t.Fatal(err)
	}
	signInBuiltIn := auth.NewBuiltIn(database.Pool, sessions, passwords, nil, box, jobs, settings.Registration).
		WithProviders(providers, true).WithPasskeys(passkeys)
	tenants := tenant.New(database.Pool, events.NewPublisher(bus, prometheus.NewRegistry()))
	store := testenv.ObjectStore(t, server.URL)
	chatService := chat.NewService(tenants, jobs, public, store)
	// As in every installation that does not switch them off.
	chatService.LinkPreviews(nil)
	livekit := mediatest.New(t)
	mediaServer := media.New(media.Config{
		PublicURL: &url.URL{Scheme: "https", Host: "calls.nacho.example"}, APIURL: livekit.URL,
		Key: mediatest.Key, Secret: mediatest.Secret,
	})
	chatService.UseMedia(mediaServer, testCallPeople)
	spaceService := spaces.NewService(tenants, jobs, box, public, chatService, settings)
	calls := newCommandCalls()
	spaceService.CustomCommands(calls, integrations, commands.Builtin)
	spaceService.EventSubscriptions(calls, integrations)
	tenants.Subscribe(spaceService)
	var caller commands.Caller
	if integrations {
		caller = calls
	}
	signIn := auth.NewHandlers(sessions, box, public, func(ctx context.Context, token string) (string, bool, bool, error) {
		address, ok, err := spaceService.AddressOf(ctx, token)
		return address.Email, address.Registered, ok, err
	}, settings.Registration).WithProviders(providers, signInBuiltIn)
	pushes := newPushService(t)
	// Any key will do: the stand-in for the push service does not check who signs.
	pusher, err := push.NewSender(push.Config{
		PrivateKey: bytes.Repeat([]byte{7}, 32), Subject: server.URL,
		Hosts: []string{pushHost}, Transport: pushes.transport(),
	})
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	signIn.Register(mux)
	limits := &testLimits{}
	workflowService := workflows.NewService(tenants, jobs, chatService, public)
	tenants.Subscribe(workflowService)
	workflowService.WebRequests(calls, box, integrations)
	documents := &applicationDocuments{}
	connections := auth.NewConnections(tenants, signInBuiltIn)
	authorization := auth.NewAuthorization(signIn, connections,
		auth.NewApplications([]auth.Application{namedApplication}, documents), limits, "Nacho")
	authorization.Register(mux)
	// Every pod of api puts its routes together like this, from the same database and nothing else they share.
	pod := func() *http.ServeMux {
		mux := http.NewServeMux()
		connected := api.Register(mux, sessions, signInBuiltIn, authorization, box, auth.NewBotTokens(tenants), public, limits, accounts.NewService(database.Pool, tenants, pusher, settings.SpaceCreation, jobs), spaceService, chatService, caller, workflowService)
		mux.Handle(urls.MCPPath, mcpserver.New(connections, connected, public, "Nacho", prometheus.NewRegistry()))
		return mux
	}
	mux.Handle("/", pod())
	secondPod := httptest.NewServer(httpx.Wrap(pod(), httpx.NewMetrics(prometheus.NewRegistry(), "api"), http.NotFound))
	t.Cleanup(secondPod.Close)
	onPanic := func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusInternalServerError) }
	metrics := httpx.NewMetrics(prometheus.NewRegistry(), "api")
	handler = httpx.Wrap(mux, metrics, onPanic)

	internal := http.NewServeMux()
	internal.Handle("POST "+auth.ProviderBackchannelLogoutPath+"{provider}", httpx.Wrap(signIn.ProviderBackchannelLogout(), metrics, onPanic))
	internal.Handle("POST "+api.CallEventsPath, httpx.Wrap(api.CallEvents(mediaServer, chatService), metrics, onPanic))
	return &app{
		origin: server.URL, idp: idp, providers: providers, database: database, server: server, internal: internal,
		outbox: &mailtest.Outbox{}, box: box, public: public, bus: bus, store: store,
		pushes: pushes, pusher: pusher, presence: &presence{status: map[uuid.UUID]openapi.PresenceStatus{}},
		scanner: clamav.New(testenv.ClamdAddress(t)), limits: limits, installation: settings, commands: calls,
		applications: documents, secondPod: secondPod, integrations: integrations, livekit: livekit, media: mediaServer, chats: chatService,
		thumbnails: &countingSandbox{
			Sandbox: sandbox.New(sandbox.Limits{Memory: sandbox.Memory, Time: sandbox.TimeLimit}, os.Args[0], "thumbnail"),
		},
	}
}

// startWorker runs the role worker until the test ends. Jobs the API has queued are worked from then on.
func (a *app) startWorker(t *testing.T) {
	t.Helper()
	a.startWorkerOn(t, a.store)
}

// startWorkerOn runs the role worker with the given object store, such as one that holds a job up at a
// moment the test wants to act in.
func (a *app) startWorkerOn(t *testing.T, store chat.Store) {
	t.Helper()
	deps := worker.Dependencies{
		Providers: a.providers, Box: a.box, Public: a.public, Mail: a.outbox,
		Events: events.NewPublisher(a.bus, prometheus.NewRegistry()), Store: store, Marks: a.store, WebAssets: a.store,
		Presence: a.presence, Push: a.pusher, Scanner: a.scanner, Installation: a.installation, Previews: a.previews,
		Sandbox: a.thumbnails, Calls: a.media, CallPeople: testCallPeople,
	}
	if a.integrations {
		deps.Integrations = a.commands
	}
	client, err := worker.NewClient(a.database.Pool, deps)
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

// sql runs a statement as the owner of the tables, past the rules that bind the application: to put a
// state in place that would take days to come about, or to look at what a request left behind.
func (a *app) sql(t *testing.T, statement string, args ...any) {
	t.Helper()
	if a.owner == nil {
		a.owner = a.database.Owner(t)
	}
	if _, err := a.owner.Exec(context.Background(), statement, args...); err != nil {
		t.Fatalf("%s: %v", statement, err)
	}
}

func (a *app) count(t *testing.T, statement string, args ...any) (n int) {
	t.Helper()
	if a.owner == nil {
		a.owner = a.database.Owner(t)
	}
	if err := a.owner.QueryRow(context.Background(), statement, args...).Scan(&n); err != nil {
		t.Fatalf("%s: %v", statement, err)
	}
	return n
}

// eventually waits for something another goroutine brings about, such as a worked job.
func eventually(t *testing.T, what string, done func() bool) {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for !done() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// mails waits until n e-mails to address have gone out and returns them.
func (a *app) mails(t *testing.T, address string, n int) []mail.Message {
	t.Helper()
	eventually(t, "e-mail to "+address, func() bool { return len(a.outbox.To(address)) >= n })
	messages := a.outbox.To(address)
	if len(messages) != n {
		t.Fatalf("%d e-mails to %s, want %d", len(messages), address, n)
	}
	return messages
}

var invitationLink = regexp.MustCompile(`https://\S+/invitations/([A-Za-z0-9_-]{43})`)

// tokenIn returns the token of the invitation link in an e-mail.
func (a *app) tokenIn(t *testing.T, message mail.Message) string {
	t.Helper()
	match := invitationLink.FindStringSubmatch(message.Body)
	if match == nil || !strings.HasPrefix(match[0], a.origin+"/invitations/") {
		t.Fatalf("e-mail carries no invitation link of this application:\n%s", message.Body)
	}
	return match[1]
}

// browser returns a client that keeps cookies like a browser and shows redirects instead of following.
func (a *app) browser(t *testing.T) *http.Client {
	t.Helper()
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	// The server hands out one client; every browser needs its own cookies and shares only the transport,
	// which trusts the certificate of the test server.
	return &http.Client{
		Transport:     a.server.Client().Transport,
		Jar:           jar,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

type answer struct {
	status int
	header http.Header
	body   []byte
}

func (a answer) errorCode(t *testing.T) string {
	t.Helper()
	var body struct {
		Code      string `json:"code"`
		Error     string `json:"error"`
		RequestID string `json:"requestId"`
	}
	if err := json.Unmarshal(a.body, &body); err != nil {
		t.Fatalf("error response is not JSON: %q", a.body)
	}
	if body.Error == "" || body.RequestID == "" || body.RequestID != a.header.Get("X-Request-Id") {
		t.Errorf("error response %q lacks a message or the request id of the header", a.body)
	}
	return body.Code
}

// fields returns the field errors of an invalid_request as "field: code".
func (a answer) fields(t *testing.T) []string {
	t.Helper()
	var body struct {
		Fields []struct{ Field, Code string } `json:"fields"`
	}
	if err := json.Unmarshal(a.body, &body); err != nil {
		t.Fatalf("error response is not JSON: %q", a.body)
	}
	var fields []string
	for _, field := range body.Fields {
		fields = append(fields, field.Field+": "+field.Code)
	}
	return fields
}

// failed reports whether the answer is the error with this status and code.
func (a answer) failed(t *testing.T, status int, code string) bool {
	t.Helper()
	return a.status == status && a.errorCode(t) == code
}

func (a *app) request(t *testing.T, client *http.Client, method, path string, header map[string]string, body io.Reader) answer {
	t.Helper()
	request, err := http.NewRequestWithContext(context.Background(), method, a.origin+path, body)
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range header {
		request.Header.Set(name, value)
	}
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	defer func() { _ = response.Body.Close() }()
	payload, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	return answer{status: response.StatusCode, header: response.Header, body: payload}
}

func (a *app) do(t *testing.T, client *http.Client, method, path string, header map[string]string) answer {
	t.Helper()
	return a.request(t, client, method, path, header, nil)
}

// signIn takes the browser through the sign-in at the provider testProvider and its answer.
func (a *app) signIn(t *testing.T, client *http.Client, subject, email string) answer {
	t.Helper()
	return a.signInWith(t, client, authtest.Tokens(subject, email, "refresh-"+subject))
}

func (a *app) signInWith(t *testing.T, client *http.Client, tokens auth.Tokens) answer {
	t.Helper()
	code := "code-" + tokens.Subject + "-" + tokens.RefreshToken
	a.idp.AddCode(code, tokens)
	if started := a.do(t, client, http.MethodGet, auth.ProviderLoginPath+testProvider, nil); started.status != http.StatusSeeOther {
		t.Fatalf("sign-in at the provider: status %d", started.status)
	}
	finished := a.do(t, client, http.MethodGet, auth.ProviderCallbackPath+testProvider+"?code="+url.QueryEscape(code)+"&state="+url.QueryEscape(a.idp.LastAuth().State), nil)
	if finished.status != http.StatusSeeOther || finished.header.Get("Location") != "/" {
		t.Fatalf("callback of the provider: status %d, Location %q", finished.status, finished.header.Get("Location"))
	}
	return finished
}

func (a *app) writing() map[string]string {
	return map[string]string{"X-Nacho-Csrf": "1", "Origin": a.origin}
}

func (a *app) sessionCount(t *testing.T) (n int) {
	t.Helper()
	if err := a.database.Pool.QueryRow(context.Background(), "select count(*) from sessions").Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// person is somebody with an account and a browser that is signed in.
type person struct {
	name   string
	email  string
	client *http.Client
	id     uuid.UUID
}

// person signs somebody in whose account carries name, with the address <name>@example.com.
func (a *app) person(t *testing.T, name string) *person {
	t.Helper()
	p := &person{name: name, email: name + "@example.com", client: a.browser(t)}
	tokens := authtest.Tokens("kc-"+name, p.email, "refresh-"+name)
	tokens.Name = strings.ToUpper(name[:1]) + name[1:]
	a.signInWith(t, p.client, tokens)
	p.id = into[openapi.Account](t, a.call(t, p, http.MethodGet, "/api/v1/account", nil), http.StatusOK).Id
	return p
}

// call sends a request of the web client: a JSON body if there is one, and on writing requests the
// header and origin the server demands. extra adds headers such as If-Match.
func (a *app) call(t *testing.T, who *person, method, path string, body any, extra ...map[string]string) answer {
	t.Helper()
	header := map[string]string{}
	if method != http.MethodGet {
		header = a.writing()
	}
	var payload io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		payload = bytes.NewReader(encoded)
		header["Content-Type"] = "application/json"
	}
	for _, more := range extra {
		for name, value := range more {
			header[name] = value
		}
	}
	return a.request(t, who.client, method, path, header, payload)
}

// into decodes the body of an answer that must have the given status.
func into[T any](t *testing.T, got answer, status int) T {
	t.Helper()
	var value T
	if got.status != status {
		t.Fatalf("status %d, want %d; body %q", got.status, status, got.body)
	}
	decoder := json.NewDecoder(bytes.NewReader(got.body))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&value); err != nil {
		t.Fatalf("body %q does not fit %T: %v", got.body, value, err)
	}
	return value
}

func ifMatch(etag string) map[string]string {
	return map[string]string{"If-Match": etag}
}

type object = map[string]any

func spacePath(space openapi.Space, rest ...string) string {
	return "/api/v1/spaces/" + space.Id.String() + strings.Join(rest, "")
}

// space creates a space owned by who.
func (a *app) space(t *testing.T, who *person, slug string) openapi.Space {
	t.Helper()
	created := a.call(t, who, http.MethodPost, "/api/v1/spaces", object{"name": strings.ToUpper(slug[:1]) + slug[1:], "slug": slug})
	return into[openapi.Space](t, created, http.StatusCreated)
}

// link creates an invitation link for the space and returns its token.
func (a *app) link(t *testing.T, who *person, space openapi.Space, body object) (openapi.Invitation, string) {
	t.Helper()
	if body == nil {
		body = object{}
	}
	body["kind"] = "link"
	invitation := into[openapi.Invitation](t, a.call(t, who, http.MethodPost, spacePath(space, "/invitations"), body), http.StatusCreated)
	if invitation.Url == nil || !strings.HasPrefix(*invitation.Url, a.origin+"/invitations/") {
		t.Fatalf("link invitation carries the address %v", invitation.Url)
	}
	return invitation, strings.TrimPrefix(*invitation.Url, a.origin+"/invitations/")
}

// join makes who a member of the space through a fresh link of inviter, with the given role. The link is
// for this one use, so that it leaves no open invitation behind.
func (a *app) join(t *testing.T, inviter *person, space openapi.Space, who *person, role string) openapi.Member {
	t.Helper()
	_, token := a.link(t, inviter, space, object{"maxUses": 1})
	accepted := into[openapi.InvitationAcceptance](t, a.call(t, who, http.MethodPut, "/api/v1/invitations/"+token+"/acceptance", nil), http.StatusCreated)
	if role == "member" {
		return accepted.Member
	}
	updated := a.call(t, inviter, http.MethodPatch, spacePath(space, "/members/", accepted.Member.Id.String()), object{"role": role})
	return into[openapi.Member](t, updated, http.StatusOK)
}

func authTokens(subject, email string) auth.Tokens {
	return authtest.Tokens(subject, email, "refresh-"+subject)
}

// conversations returns the conversations who belongs to in the space.
func (a *app) conversations(t *testing.T, who *person, space openapi.Space) []openapi.Conversation {
	t.Helper()
	return into[openapi.ConversationList](t, a.call(t, who, http.MethodGet, spacePath(space, "/conversations"), nil), http.StatusOK).Items
}

// mainChannel returns the channel every member of the space belongs to.
func (a *app) mainChannel(t *testing.T, who *person, space openapi.Space) openapi.Conversation {
	t.Helper()
	for _, conversation := range a.conversations(t, who, space) {
		if conversation.IsMain {
			return conversation
		}
	}
	t.Fatalf("%s is in no main channel of %s", who.name, space.Slug)
	return openapi.Conversation{}
}

func conversationPath(space openapi.Space, conversation uuid.UUID, rest ...string) string {
	return spacePath(space, "/conversations/", conversation.String()) + strings.Join(rest, "")
}

// conversation returns a conversation as who sees it now.
func (a *app) conversation(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID) openapi.Conversation {
	t.Helper()
	return into[openapi.Conversation](t, a.call(t, who, http.MethodGet, conversationPath(space, conversation), nil), http.StatusOK)
}

// channel creates a channel in the space; body may add to or replace what is sent.
func (a *app) channel(t *testing.T, who *person, space openapi.Space, name string, body object) openapi.Conversation {
	t.Helper()
	request := object{"name": name}
	for key, value := range body {
		request[key] = value
	}
	return into[openapi.Conversation](t, a.call(t, who, http.MethodPost, spacePath(space, "/channels"), request), http.StatusCreated)
}

// say sends a message as who.
func (a *app) say(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, text string) openapi.Message {
	t.Helper()
	sent := a.call(t, who, http.MethodPost, conversationPath(space, conversation, "/messages"), object{"clientId": uuid.NewString(), "body": text})
	return into[openapi.Message](t, sent, http.StatusCreated)
}

// history returns what who can read of a conversation, oldest first; query narrows it down.
func (a *app) history(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, query string) []openapi.Message {
	t.Helper()
	listed := a.call(t, who, http.MethodGet, conversationPath(space, conversation, "/messages")+query, nil)
	return into[openapi.MessageList](t, listed, http.StatusOK).Items
}
