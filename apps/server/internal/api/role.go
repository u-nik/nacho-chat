package api

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/accounts"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/clienterrors"
	"github.com/u-nik/nacho-chat/apps/server/internal/commands"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
	"github.com/u-nik/nacho-chat/apps/server/internal/imports"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/mcpserver"
	"github.com/u-nik/nacho-chat/apps/server/internal/media"
	"github.com/u-nik/nacho-chat/apps/server/internal/ops"
	"github.com/u-nik/nacho-chat/apps/server/internal/push"
	"github.com/u-nik/nacho-chat/apps/server/internal/searchengine"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/web"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
	"github.com/u-nik/nacho-chat/apps/server/internal/workflows"
)

// bucketRetry is how long api waits before it tries again to set up the bucket.
const bucketRetry = 15 * time.Second

// Outbound calls the addresses that come from users: the systems of custom commands, the challenges of event
// subscriptions and the documents of connected applications. It also checks an address before it is saved, and counts
// its calls (outbound.Client).
type Outbound interface {
	workflows.Caller
	auth.MetadataFetcher
	prometheus.Collector
}

// CountedLimits are Limits that count what they refuse (ratelimit.Set).
type CountedLimits interface {
	Limits
	prometheus.Collector
}

// Dependencies is what the role api is put together from: what lies outside the process, and what the installation
// decides. cmd/nacho fills it from the configuration, the integration tests with stand-ins; everything between them is
// the same code (New).
type Dependencies struct {
	// Required: without one of these, New fails.

	// Pool is connected with the login of the application.
	Pool *pgxpool.Pool
	// Bus carries the events of committed changes to realtime.
	Bus *nats.Conn
	// Store holds the files of the Spaces and those of the builds of the web client.
	Store *storage.Store
	// Box seals what only the application may read, with its keys.
	Box *secret.Box
	// Public is the address under which browsers reach the application.
	Public *urls.Public
	// WebDir holds the build of the web client.
	WebDir string
	// Installation is who may register and who may create Spaces; its platform admins may be nobody.
	Installation installation.Settings
	// Passwords hashes the passwords of the built-in sign-in. A test takes parameters that cost less.
	Passwords *auth.Passwords
	// Push names the key browsers sign up with and checks their addresses; worker sends. A sender without a key offers
	// no Web Push.
	Push *push.Sender
	// Outbound is needed also where OutboundIntegrations is off: it checks addresses when they are saved, and reads the
	// documents of connected applications.
	Outbound Outbound
	// DNS looks up the records that prove the domains of a space.
	DNS spaces.DomainProof
	// Limits brakes frequent actions.
	Limits CountedLimits
	// Metrics takes what the parts of the role count.
	Metrics prometheus.Registerer

	// Optional: off, or without effect, at the zero value.

	// AppName is the name under which browsers install the app, and which a new password must not be with digits; empty
	// keeps the product name of the build.
	AppName string
	// TrustedProxies is how many proxies stand between browsers and api, each of which adds the address it was called
	// from to X-Forwarded-For; 0, and too many failures before sign-in only hold an address up (docs/specification.md
	// 5.3).
	TrustedProxies int
	// PasswordSignIn lets people sign in with a password of Nacho's own; false, and only Providers do.
	PasswordSignIn bool
	// Passkeys checks passkeys, the second factor next to one-time codes; nil where Public has no host name that they
	// could belong to, and nobody adds or uses one.
	Passkeys *auth.Passkeys
	// Providers are the identity providers of the built-in sign-in; nil for none.
	Providers *auth.Providers
	// Captcha guards the registration; nil, and there is none.
	Captcha *auth.Captcha
	// LinkPreviews notes the links of a message that wait for their preview; worker fetches them. False, and no link
	// gets one.
	LinkPreviews bool
	// OutboundIntegrations runs the custom commands of a Space, queues the calls of its event subscriptions and lets
	// its workflows call out; false, and api refuses all three.
	OutboundIntegrations bool
	// Calls is the media server of audio and video calls; nil, and the installation has none.
	Calls *media.Server
	// CallPeople is how many people may be in one call at once; required with Calls, without effect otherwise.
	CallPeople int
	// SearchEngine is the search engine beside PostgreSQL (docs/specification.md 5.11); nil, and PostgreSQL alone
	// searches, for whole words and the beginning of the last one.
	SearchEngine *searchengine.Engine
	// ConnectedApplications lets people connect applications (docs/specification.md 3.30); false, and nothing of it
	// exists.
	ConnectedApplications bool
	// ClientErrorReports takes the errors browsers report of the web client (docs/specification.md 4.4); false, and the
	// client reports none.
	ClientErrorReports bool
	// Applications are the applications the installation names itself; without effect where ConnectedApplications is
	// false.
	Applications []auth.Application
	// ManageBucket sets up the bucket of Store: that of the chart's own object store, not one that somebody else
	// manages.
	ManageBucket bool
	// UploadOrigins may upload into the bucket besides the application itself; without effect where ManageBucket is
	// false.
	UploadOrigins []string
}

// check names what is required and missing.
func (d Dependencies) check() error {
	var missing []string
	for _, required := range []struct {
		name  string
		given bool
	}{
		{"Pool", d.Pool != nil},
		{"Bus", d.Bus != nil},
		{"Store", d.Store != nil},
		{"Box", d.Box != nil},
		{"Public", d.Public != nil},
		{"WebDir", d.WebDir != ""},
		{"Installation", d.Installation.Registration.Mode != "" && d.Installation.SpaceCreation != ""},
		{"Passwords", d.Passwords != nil},
		{"Push", d.Push != nil},
		{"Outbound", d.Outbound != nil},
		{"DNS", d.DNS != nil},
		{"Limits", d.Limits != nil},
		{"Metrics", d.Metrics != nil},
		{"CallPeople", d.Calls == nil || d.CallPeople > 0},
	} {
		if !required.given {
			missing = append(missing, required.name)
		}
	}
	if len(missing) > 0 {
		return fmt.Errorf("api: cannot be put together without %s", strings.Join(missing, ", "))
	}
	return nil
}

// Role is api put together: what its process serves, and what it runs beside that.
type Role struct {
	// Handler answers the public port.
	Handler http.Handler
	// Internal are the calls that only come from inside the cluster; they are not on the public port.
	Internal []ops.Route

	site       *web.Site
	background []func(ctx context.Context)
}

// Start begins what runs beside the requests and returns; all of it ends with ctx.
func (r *Role) Start(ctx context.Context) {
	for _, run := range r.background {
		go run(ctx)
	}
}

// Ready says whether the pod may take requests: once the files of its build are where pods of other builds find them
// (web.Site.Ready).
func (r *Role) Ready() error {
	return r.site.Ready()
}

// Services are the domain packages of the role, put together: what the handlers call.
type Services struct {
	Jobs      *river.Client[pgx.Tx]
	Tenants   *tenant.Tenants
	Accounts  *accounts.Service
	Chat      *chat.Service
	Spaces    *spaces.Service
	Workflows *workflows.Service
	Imports   *imports.Service
}

// NewServices puts the domain packages together, for New and for the integration tests of these packages, which run them
// without HTTP (internal/apptest). It does not check deps, as New does, and leaves alone what only HTTP needs: WebDir,
// Passwords.
func NewServices(deps Dependencies) (*Services, error) {
	jobs, err := worker.NewInserter(deps.Pool)
	if err != nil {
		return nil, err
	}
	tenants := tenant.New(deps.Pool, events.NewPublisher(deps.Bus, deps.Metrics))
	chatService := chat.NewService(tenants, jobs, deps.Public, deps.Store)
	if deps.LinkPreviews {
		// api notes which links wait for their preview; worker fetches them.
		chatService.LinkPreviews(nil)
	}
	// api hands out the tokens of calls and takes what the media server reports, on its internal port
	// (docs/specification.md 3.29).
	if deps.Calls != nil {
		deps.Metrics.MustRegister(deps.Calls)
		chatService.UseMedia(deps.Calls, deps.CallPeople)
	}
	if deps.SearchEngine != nil {
		deps.Metrics.MustRegister(deps.SearchEngine, deps.SearchEngine.Searches())
		chatService.UseSearchEngine(deps.SearchEngine)
	}
	spaceService := spaces.NewService(tenants, jobs, deps.Box, deps.Public, chatService, deps.Installation)
	// An owner has the record of a domain looked up at once; worker looks for those of the proven ones every day
	// (docs/specification.md 3.36).
	spaceService.Domains(deps.DNS, deps.Limits)
	// The custom commands of a Space call its systems from api, in the request (docs/specification.md 3.10). The
	// guard checks their addresses also where the installation switched the calls off.
	deps.Metrics.MustRegister(deps.Outbound)
	spaceService.CustomCommands(deps.Outbound, deps.OutboundIntegrations, commands.Builtin)
	// What a request changes in a conversation queues the calls of the event subscriptions of the bots there, in its
	// transaction; worker makes them (docs/specification.md 3.26).
	spaceService.EventSubscriptions(deps.Outbound, deps.OutboundIntegrations)
	tenants.Subscribe(spaceService)
	// api starts the runs of workflows and counts those it cancels; worker executes them. What a request changes in a
	// channel queues the start of the workflows that start on it, in its transaction (docs/specification.md 3.25).
	workflowService := workflows.NewService(tenants, jobs, chatService, deps.Public)
	// The guard checks the addresses of web request steps when a workflow is saved, also where the installation
	// switched the calls off; worker makes the calls (docs/specification.md 3.25).
	workflowService.WebRequests(deps.Outbound, deps.Box, deps.OutboundIntegrations)
	deps.Metrics.MustRegister(workflowService)
	tenants.Subscribe(workflowService)
	return &Services{
		Jobs: jobs, Tenants: tenants, Chat: chatService, Spaces: spaceService, Workflows: workflowService,
		Accounts: accounts.NewService(deps.Pool, tenants, deps.Push, deps.Installation.SpaceCreation, jobs),
		Imports:  imports.NewService(tenants, jobs, deps.Store, chatService),
	}, nil
}

// New puts the role api together. Production and the integration tests both run what it returns, so that a part left
// out here is missing in the tests as well.
func New(deps Dependencies) (*Role, error) {
	if err := deps.check(); err != nil {
		return nil, err
	}
	role := &Role{}
	services, err := NewServices(deps)
	if err != nil {
		return nil, err
	}
	// The installation signs people in itself, with passwords and through identity providers (docs/specification.md
	// 5.3).
	sessions := auth.NewManager(deps.Pool, deps.Box, deps.Bus, services.Jobs).WithPlatformAdmins(deps.Installation.PlatformAdmins).WithProviders(deps.Providers)
	builtIn := auth.NewBuiltIn(deps.Pool, sessions, deps.Passwords, deps.Captcha, deps.Box, services.Jobs, deps.Installation.Registration).
		WithProviders(deps.Providers, deps.PasswordSignIn).WithPasskeys(deps.Passkeys).WithAppName(deps.AppName)
	// The count of refused sign-ins, for the alert on failed sign-ins (docs/specification.md 4.4).
	deps.Metrics.MustRegister(builtIn)
	// Pods of other builds find the files of this one in the object store, and this one theirs, during a
	// rollout and for tabs of an older build after it (docs/specification.md 5.12).
	assets := web.NewAssets(deps.Store)
	deps.Metrics.MustRegister(assets)
	features := web.Features{
		LinkPreviews: deps.LinkPreviews, OutboundIntegrations: deps.OutboundIntegrations,
		Captcha: deps.Captcha != nil, PasswordSignIn: deps.PasswordSignIn, Providers: providerButtons(deps.Providers),
		ConnectedApplications: deps.ConnectedApplications, ClientErrorReports: deps.ClientErrorReports,
		PartsOfWords: deps.SearchEngine != nil,
	}
	if deps.Calls != nil {
		features.Calls = deps.Calls.PublicURL()
	}
	site, err := web.NewSite(deps.WebDir, deps.Public, deps.Store.PublicOrigin(), deps.Installation.Registration, deps.AppName, features, assets)
	if err != nil {
		return nil, err
	}
	role.site = site
	if deps.ManageBucket {
		origins := append(deps.Public.AllowedOrigins(), deps.UploadOrigins...)
		role.background = append(role.background, func(ctx context.Context) { prepareBucket(ctx, deps.Store, origins) })
	}
	// On its own, not after the bucket is set up: the rules for uploads from the browser do not hold it up.
	// Until the bucket exists, it tries again.
	role.background = append(role.background, site.Publish)
	if deps.SearchEngine != nil {
		role.background = append(role.background, func(ctx context.Context) {
			chat.WatchSearchEngine(ctx, deps.Pool, deps.SearchEngine)
		})
	}
	var caller commands.Caller
	if deps.OutboundIntegrations {
		caller = deps.Outbound
	}
	// The sign-in asks the invitation somebody arrives with whom it is for.
	invited := func(ctx context.Context, token string) (string, bool, bool, error) {
		address, ok, err := services.Spaces.AddressOf(ctx, token)
		return address.Email, address.Registered, ok, err
	}
	signIn := auth.NewHandlers(sessions, deps.Box, deps.Public, invited, deps.Installation.Registration).WithProviders(deps.Providers, builtIn)

	mux := http.NewServeMux()
	signIn.Register(mux)
	deps.Metrics.MustRegister(deps.Limits)
	// Connected applications (docs/specification.md 3.30), where the installation has them: how one gets a token, and the
	// page that asks the person. api reads the document of an application through the guard of outbound calls.
	var authorization *auth.Authorization
	connections := auth.NewConnections(services.Tenants, builtIn)
	if deps.ConnectedApplications {
		authorization = auth.NewAuthorization(signIn, connections,
			auth.NewApplications(deps.Applications, deps.Outbound), deps.Limits, site.AppName())
		authorization.Register(mux)
	}
	// The errors of the web client: a line in the log and a count each (docs/specification.md 4.4).
	var clientErrors *clienterrors.Log
	if deps.ClientErrorReports {
		clientErrors = clienterrors.NewLog()
		deps.Metrics.MustRegister(clientErrors)
	}
	connected := register(mux, sessions, builtIn, authorization, deps.Box, auth.NewBotTokens(services.Tenants), deps.Public, deps.Limits, deps.TrustedProxies, services.Accounts, services.Spaces, services.Chat, caller, services.Workflows, services.Imports, clientErrors)
	if deps.ConnectedApplications {
		// Its tools call the operations of the API in this process, through the guard of the API.
		mux.Handle(urls.MCPPath, mcpserver.New(connections, connected, deps.Public, site.AppName(), deps.Metrics))
	}
	mux.Handle("/", site)

	metrics := httpx.NewMetrics(deps.Metrics, "api")
	role.Handler = httpx.Wrap(mux, metrics, apierror.WriteInternal)
	// Providers the sessions follow report ended sessions from inside the cluster; the route is not on the public port.
	if len(deps.Providers.List()) > 0 {
		role.Internal = append(role.Internal, ops.Route{
			Pattern: "POST " + auth.ProviderBackchannelLogoutPath + "{provider}",
			Handler: httpx.Wrap(signIn.ProviderBackchannelLogout(), metrics, apierror.WriteInternal),
		})
	}
	// So does the media server who joins and leaves the rooms of calls.
	if deps.Calls != nil {
		role.Internal = append(role.Internal, ops.Route{
			Pattern: "POST " + CallEventsPath,
			Handler: httpx.Wrap(callEvents(deps.Calls, services.Chat), metrics, apierror.WriteInternal),
		})
	}
	return role, nil
}

// prepareBucket sets up the bucket of the chart's own object store: it exists, and pages of the
// application may upload into it. api starts and serves without the object store, as it does without NATS;
// until this has worked once, only uploads fail.
func prepareBucket(ctx context.Context, store *storage.Store, origins []string) {
	for {
		err := store.Prepare(ctx, origins)
		if err == nil {
			slog.Info("bucket for files is set up")
			return
		}
		slog.Warn("bucket for files is not set up yet", "error", err)
		select {
		case <-ctx.Done():
			return
		case <-time.After(bucketRetry):
		}
	}
}

// providerButtons are the providers as the sign-in page shows them.
func providerButtons(providers *auth.Providers) []web.SignInProvider {
	buttons := make([]web.SignInProvider, 0, len(providers.List()))
	for _, provider := range providers.List() {
		buttons = append(buttons, web.SignInProvider{ID: provider.ID, Name: provider.Name})
	}
	return buttons
}
