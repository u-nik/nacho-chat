package main

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"runtime/debug"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"golang.org/x/sync/errgroup"

	"github.com/u-nik/nacho-chat/apps/server/internal/accounts"
	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/clamav"
	"github.com/u-nik/nacho-chat/apps/server/internal/commands"
	"github.com/u-nik/nacho-chat/apps/server/internal/config"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
	"github.com/u-nik/nacho-chat/apps/server/internal/imaging/sandbox"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail"
	"github.com/u-nik/nacho-chat/apps/server/internal/mcpserver"
	"github.com/u-nik/nacho-chat/apps/server/internal/media"
	"github.com/u-nik/nacho-chat/apps/server/internal/migrate"
	"github.com/u-nik/nacho-chat/apps/server/internal/ops"
	"github.com/u-nik/nacho-chat/apps/server/internal/outbound"
	"github.com/u-nik/nacho-chat/apps/server/internal/push"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
	"github.com/u-nik/nacho-chat/apps/server/internal/realtime"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/tracing"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/web"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
	"github.com/u-nik/nacho-chat/apps/server/internal/workflows"
)

const (
	// shutdownGrace is how long running requests may take once the pod is told to stop. The chart delays
	// the stop signal until the ingress has dropped the pod (preStop).
	shutdownGrace = 20 * time.Second
	startTimeout  = 15 * time.Second
	// bucketRetry is how long api waits before it tries again to set up the bucket.
	bucketRetry = 15 * time.Second
	// traceFlush is how long a stopping role may take to send the spans it still holds.
	traceFlush = 5 * time.Second
)

// startTraces sends the traces of a role, if it has somewhere to send them, and returns what flushes the
// rest when the role stops.
func startTraces(ctx context.Context, cfg config.Traces, role string) (func(), error) {
	shutdown, err := tracing.Setup(ctx, cfg, role)
	if err != nil {
		return nil, err
	}
	return func() {
		flushCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), traceFlush)
		defer cancel()
		if err := shutdown(flushCtx); err != nil {
			slog.Warn("traces not flushed", "error", err)
		}
	}, nil
}

// limitMemory keeps the memory of the runtime below nine tenths of the limit of the container, so that the
// garbage collector works harder before Kubernetes ends the pod. GOMEMLIMIT, if set, has the last word.
func limitMemory(limit int64) {
	if limit <= 0 || os.Getenv("GOMEMLIMIT") != "" {
		return
	}
	debug.SetMemoryLimit(limit / 10 * 9)
}

// workerMemory is the part of the container's memory limit that worker counts as its own: what the decoder
// of images leaves of it (docs/specification.md 7.1), but at least half, so that a limit too small for both
// does not leave worker next to nothing. tight says that it is too small for both.
func workerMemory(limit int64) (memory int64, tight bool) {
	if limit <= 0 {
		return limit, false
	}
	if rest := limit - sandbox.Memory; rest >= limit/2 {
		return rest, false
	}
	return limit / 2, true
}

func objectStore(cfg config.ObjectStore) *storage.Store {
	return storage.New(storage.Config{
		Endpoint: cfg.Endpoint, PublicURL: cfg.PublicURL, Region: cfg.Region, Bucket: cfg.Bucket,
		AccessKey: cfg.AccessKey, SecretKey: cfg.SecretKey,
	})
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

// pushSender builds what signs Web Push. The push service is told to turn to the address of the
// application; without a key the environment offers no Web Push.
func pushSender(cfg config.Push, public *urls.Public) (*push.Sender, error) {
	return push.NewSender(push.Config{PrivateKey: cfg.PrivateKey, Subject: public.Origin(), Hosts: cfg.Hosts})
}

func onPanic(w http.ResponseWriter, r *http.Request) {
	apierror.Write(w, r, &apierror.Error{Status: http.StatusInternalServerError, Code: apierror.CodeInternal, Message: "internal error"})
}

// openDatabase connects with the login of the application and refuses one that could bypass row-level
// security.
func openDatabase(ctx context.Context, cfg config.Database, name string) (*pgxpool.Pool, error) {
	pool, err := db.Open(ctx, cfg, name)
	if err != nil {
		return nil, err
	}
	startCtx, cancel := context.WithTimeout(ctx, startTimeout)
	defer cancel()
	if err := db.AssertRestrictedRole(startCtx, pool); err != nil {
		pool.Close()
		return nil, err
	}
	return pool, nil
}

// readiness gives the readiness check of a role its own connection to the database, next to the pool, and reports the
// pool to the registry (docs/specification.md 4.4). closeProbe ends the connection.
func readiness(cfg config.Database, pool *pgxpool.Pool, registry *prometheus.Registry, role string) (probe *db.Probe, closeProbe func(), err error) {
	probe, err = db.NewProbe(cfg, "nacho-"+role+"-ready")
	if err != nil {
		return nil, nil, err
	}
	registry.MustRegister(db.PoolMetrics(pool, role))
	return probe, func() {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		probe.Close(ctx)
	}, nil
}

// serve runs the public server of a role next to its internal one until ctx ends or one of them fails.
func serve(ctx context.Context, public, internal *http.Server) error {
	group, groupCtx := errgroup.WithContext(ctx)
	group.Go(func() error { return httpx.Serve(groupCtx, internal, shutdownGrace) })
	group.Go(func() error { return httpx.Serve(groupCtx, public, shutdownGrace) })
	return group.Wait()
}

func runAPI(ctx context.Context) error {
	cfg, err := config.LoadAPI()
	if err != nil {
		return err
	}
	setupLogging(cfg.LogLevel, "api")
	limitMemory(cfg.MemoryLimit)
	stopTraces, err := startTraces(ctx, cfg.Traces, "api")
	if err != nil {
		return err
	}
	defer stopTraces()

	pool, err := openDatabase(ctx, cfg.Database, "nacho-api")
	if err != nil {
		return err
	}
	defer pool.Close()

	registry := ops.NewRegistry()
	database, closeDatabase, err := readiness(cfg.Database, pool, registry, "api")
	if err != nil {
		return err
	}
	defer closeDatabase()
	nats, err := events.Connect(cfg.NATSURL, "nacho-api", registry)
	if err != nil {
		return err
	}
	defer nats.Close()

	box, err := secret.NewBox(cfg.SecretKeys)
	if err != nil {
		return err
	}
	public := urls.New(cfg.PublicURL)
	jobs, err := worker.NewInserter(pool)
	if err != nil {
		return err
	}
	// The installation signs people in itself, with passwords and through identity providers (docs/specification.md
	// 5.3).
	providers := signInProviders(cfg.SignIn, public)
	sessions := auth.NewManager(pool, box, nats, jobs).WithPlatformAdmins(cfg.Installation.PlatformAdmins).WithProviders(providers)
	builtIn, err := builtInSignIn(pool, sessions, box, jobs, cfg)
	if err != nil {
		return err
	}
	builtIn.WithProviders(providers, cfg.SignIn.Password)
	if passkeys, err := auth.NewPasskeys(public); err != nil {
		// Such as an IP address: a passkey belongs to a host name (docs/specification.md 5.3).
		slog.Warn("no passkeys under the installation's address", "error", err)
	} else {
		builtIn.WithPasskeys(passkeys)
	}
	// The count of refused sign-ins, for the alert on failed sign-ins (docs/specification.md 4.4).
	registry.MustRegister(builtIn)
	store := objectStore(cfg.ObjectStore)
	// Pods of other builds find the files of this one in the object store, and this one theirs, during a
	// rollout and for tabs of an older build after it (docs/specification.md 5.12).
	assets := web.NewAssets(store)
	registry.MustRegister(assets)
	site, err := web.NewSite(cfg.WebDir, public, store.PublicOrigin(), cfg.Installation.Registration, cfg.AppName, web.Features{
		LinkPreviews: cfg.LinkPreviews, OutboundIntegrations: cfg.OutboundIntegrations,
		Captcha: builtIn.Captcha() != nil, Calls: cfg.Calls.PublicURL,
		PasswordSignIn: cfg.SignIn.Password, Providers: providerButtons(providers),
		ConnectedApplications: cfg.MCP.Enabled,
	}, assets)
	if err != nil {
		return err
	}
	tenants := tenant.New(pool, events.NewPublisher(nats, registry))
	if cfg.ObjectStore.ManageBucket {
		go prepareBucket(ctx, store, append(public.AllowedOrigins(), cfg.ObjectStore.UploadOrigins...))
	}
	// On its own, not after the bucket is set up: the rules for uploads from the browser do not hold it up.
	// Until the bucket exists, it tries again.
	go site.Publish(ctx)
	chatService := chat.NewService(tenants, jobs, public, store)
	if cfg.LinkPreviews {
		// api notes which links wait for their preview; worker fetches them.
		chatService.LinkPreviews(nil)
	}
	// api hands out the tokens of calls and takes what the media server reports, on its internal port
	// (docs/specification.md 3.29).
	routes := []ops.Route{}
	mediaServer := mediaServerOf(cfg.Calls)
	if mediaServer != nil {
		registry.MustRegister(mediaServer)
		chatService.UseMedia(mediaServer, cfg.Calls.MaxParticipants)
	} else {
		slog.Info("calls switched off: no media server")
	}
	spaceService := spaces.NewService(tenants, jobs, box, public, chatService, cfg.Installation)
	// The custom commands of a Space call its systems from api, in the request (docs/specification.md 3.10). The
	// guard checks their addresses also where the installation switched the calls off.
	calls := outboundClient(cfg.Outbound, cfg.PublicURL, cfg.ObjectStore.PublicURL)
	registry.MustRegister(calls)
	spaceService.CustomCommands(calls, cfg.OutboundIntegrations, commands.Builtin)
	// What a request changes in a conversation queues the calls of the event subscriptions of the bots there, in its
	// transaction; worker makes them (docs/specification.md 3.26).
	spaceService.EventSubscriptions(calls, cfg.OutboundIntegrations)
	tenants.Subscribe(spaceService)
	var caller commands.Caller
	if cfg.OutboundIntegrations {
		caller = calls
	} else {
		slog.Info("outbound integrations switched off")
	}
	// api only hands out the public key and checks addresses; worker sends.
	pusher, err := pushSender(cfg.Push, public)
	if err != nil {
		return err
	}
	// The sign-in asks the invitation somebody arrives with whom it is for.
	invited := func(ctx context.Context, token string) (string, bool, bool, error) {
		address, ok, err := spaceService.AddressOf(ctx, token)
		return address.Email, address.Registered, ok, err
	}
	signIn := auth.NewHandlers(sessions, box, public, invited, cfg.Installation.Registration).WithProviders(providers, builtIn)

	mux := http.NewServeMux()
	signIn.Register(mux)
	limits := ratelimit.NewSet(ratelimit.Defaults().Scaled(cfg.RateLimitFactor), nil)
	registry.MustRegister(limits)
	// Connected applications (docs/specification.md 3.30), where the installation has them: how one gets a token, and the
	// page that asks the person. api reads the document of an application through the guard of outbound calls.
	var authorization *auth.Authorization
	connections := auth.NewConnections(tenants, builtIn)
	if cfg.MCP.Enabled {
		authorization = auth.NewAuthorization(signIn, connections,
			auth.NewApplications(namedApplications(cfg.MCP), calls), limits, site.AppName())
		authorization.Register(mux)
	}
	// api starts the runs of workflows and counts those it cancels; worker executes them. What a request changes in a
	// channel queues the start of the workflows that start on it, in its transaction (docs/specification.md 3.25).
	workflowService := workflows.NewService(tenants, jobs, chatService, public)
	// The guard checks the addresses of web request steps when a workflow is saved, also where the installation
	// switched the calls off; worker makes the calls (docs/specification.md 3.25).
	workflowService.WebRequests(calls, box, cfg.OutboundIntegrations)
	registry.MustRegister(workflowService)
	tenants.Subscribe(workflowService)
	connected := api.Register(mux, sessions, builtIn, authorization, box, auth.NewBotTokens(tenants), public, limits, accounts.NewService(pool, tenants, pusher, cfg.Installation.SpaceCreation, jobs), spaceService, chatService, caller, workflowService)
	if cfg.MCP.Enabled {
		// Its tools call the operations of the API in this process, through the guard of the API.
		mux.Handle(urls.MCPPath, mcpserver.New(connections, connected, public, site.AppName(), registry))
	}
	mux.Handle("/", site)

	metrics := httpx.NewMetrics(registry, "api")
	server := &http.Server{
		Addr:              cfg.HTTPAddr,
		Handler:           httpx.Wrap(mux, metrics, onPanic),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	// Providers the sessions follow report ended sessions from inside the cluster; the route is not on the public port.
	if len(providers.List()) > 0 {
		routes = append(routes, ops.Route{
			Pattern: "POST " + auth.ProviderBackchannelLogoutPath + "{provider}",
			Handler: httpx.Wrap(signIn.ProviderBackchannelLogout(), metrics, onPanic),
		})
	}
	// So does the media server who joins and leaves the rooms of calls.
	if mediaServer != nil {
		routes = append(routes, ops.Route{
			Pattern: "POST " + api.CallEventsPath,
			Handler: httpx.Wrap(api.CallEvents(mediaServer, chatService), metrics, onPanic),
		})
	}
	slog.Info("api listening", "addr", cfg.HTTPAddr, "origin", public.Origin())
	// Ready once the files of this build are where pods of other builds find them (web.Site.Ready).
	return serve(ctx, server, ops.Server(ctx, cfg.InternalAddr, registry, database, site.Ready, routes...))
}

func runRealtime(ctx context.Context) error {
	cfg, err := config.LoadRealtime()
	if err != nil {
		return err
	}
	setupLogging(cfg.LogLevel, "realtime")
	limitMemory(cfg.MemoryLimit)
	stopTraces, err := startTraces(ctx, cfg.Traces, "realtime")
	if err != nil {
		return err
	}
	defer stopTraces()

	pool, err := openDatabase(ctx, cfg.Database, "nacho-realtime")
	if err != nil {
		return err
	}
	defer pool.Close()

	registry := ops.NewRegistry()
	database, closeDatabase, err := readiness(cfg.Database, pool, registry, "realtime")
	if err != nil {
		return err
	}
	defer closeDatabase()
	nats, err := events.Connect(cfg.NATSURL, "nacho-realtime", registry)
	if err != nil {
		return err
	}
	defer nats.Close()

	// realtime only reads: it never emits, so its way into tenant data has no publisher.
	tenants := tenant.New(pool, nil)
	audience := chat.NewAudience(tenants)
	listener := events.NewListener(nats)
	defer listener.Close()
	// Who is online lies in NATS, in memory alone: every pod writes there whom it serves.
	presence := events.NewPresenceStore(nats, cfg.NATSReplicas)
	connections := realtime.NewServer(auth.NewStore(pool), auth.NewBotTokens(tenants), audience, listener, presence, urls.New(cfg.PublicURL), registry)
	connections.SetConnectionLimit(cfg.MaxConnections)
	// After a break in the connection to NATS nobody knows what was missed: the browsers load again.
	listener.OnGap(connections.Resync)
	if _, err := connections.Start(); err != nil {
		return err
	}

	mux := http.NewServeMux()
	mux.Handle("GET /ws", connections)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		apierror.Write(w, r, apierror.NotFound())
	})

	// No read or write timeout: a WebSocket connection stays open for hours.
	server := &http.Server{
		Addr:              cfg.HTTPAddr,
		Handler:           httpx.Wrap(mux, httpx.NewMetrics(registry, "realtime"), onPanic),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	slog.Info("realtime listening", "addr", cfg.HTTPAddr)

	// Shutdown of the HTTP server does not touch upgraded connections; they are closed here.
	group, groupCtx := errgroup.WithContext(ctx)
	group.Go(func() error {
		return serve(groupCtx, server, ops.Server(ctx, cfg.InternalAddr, registry, database, nil))
	})
	group.Go(func() error {
		<-groupCtx.Done()
		closeCtx, cancel := context.WithTimeout(context.WithoutCancel(groupCtx), shutdownGrace)
		defer cancel()
		connections.Shutdown(closeCtx)
		return nil
	})
	return group.Wait()
}

func runWorker(ctx context.Context) error {
	cfg, err := config.LoadWorker()
	if err != nil {
		return err
	}
	setupLogging(cfg.LogLevel, "worker")
	// Beside worker, the decoder of one image runs in the same container, with a limit of its own.
	memory, tight := workerMemory(cfg.MemoryLimit)
	if tight {
		slog.Warn("the memory limit leaves worker little beside the decoder of images; add its share to the limit",
			"limitBytes", cfg.MemoryLimit, "decoderBytes", sandbox.Memory)
	}
	limitMemory(memory)
	stopTraces, err := startTraces(ctx, cfg.Traces, "worker")
	if err != nil {
		return err
	}
	defer stopTraces()

	if needed := worker.PoolSize(); cfg.Database.PoolSize < needed {
		slog.Warn("the database pool of worker is smaller than its queues need together; jobs can wait for a connection",
			"poolSize", cfg.Database.PoolSize, "needed", needed)
	}
	pool, err := openDatabase(ctx, cfg.Database, "nacho-worker")
	if err != nil {
		return err
	}
	defer pool.Close()

	box, err := secret.NewBox(cfg.SecretKeys)
	if err != nil {
		return err
	}
	registry := ops.NewRegistry()
	database, closeDatabase, err := readiness(cfg.Database, pool, registry, "worker")
	if err != nil {
		return err
	}
	defer closeDatabase()
	nats, err := events.Connect(cfg.NATSURL, "nacho-worker", registry)
	if err != nil {
		return err
	}
	defer nats.Close()
	public := urls.New(cfg.PublicURL)
	providers := signInProviders(cfg.SignIn, nil)
	pusher, err := pushSender(cfg.Push, public)
	if err != nil {
		return err
	}
	var scanner chat.Scanner
	if cfg.ClamdAddress != "" {
		clamd := clamav.New(cfg.ClamdAddress)
		registry.MustRegister(clamd)
		scanner = clamd
	} else {
		slog.Warn("no virus scanner: uploaded files are released as not checked")
	}
	store := objectStore(cfg.ObjectStore)
	// The images whose header does not bound what decoding takes go to the binary itself, in a process of
	// its own (docs/specification.md 3.11).
	self, err := os.Executable()
	if err != nil {
		return fmt.Errorf("find the binary for the decoder of images: %w", err)
	}
	thumbnails := sandbox.New(sandbox.Limits{Memory: sandbox.Memory, Time: sandbox.TimeLimit}, self, "thumbnail")
	var previews chat.Fetcher
	var integrations spaces.EventCaller
	if cfg.LinkPreviews || cfg.OutboundIntegrations {
		caller := outboundClient(cfg.Outbound, cfg.PublicURL, cfg.ObjectStore.PublicURL)
		registry.MustRegister(caller)
		if cfg.LinkPreviews {
			previews = caller
		}
		if cfg.OutboundIntegrations {
			integrations = caller
		}
	}
	if !cfg.LinkPreviews {
		slog.Info("link previews switched off")
	}
	if !cfg.OutboundIntegrations {
		slog.Info("outbound integrations switched off")
	}
	// worker watches the rooms of running calls and takes out who may no longer be there.
	mediaServer := mediaServerOf(cfg.Calls)
	var calls chat.Media
	if mediaServer != nil {
		registry.MustRegister(mediaServer)
		calls = mediaServer
	}
	client, err := worker.NewClient(pool, worker.Dependencies{

		Providers: providers,
		Box:       box,
		Public:    public,
		Events:    events.NewPublisher(nats, registry),
		Store:     store,
		Marks:     store,
		WebAssets: store,
		// Who is at a browser decides whether a push or an e-mail goes out; worker only reads it.
		Presence:     realtime.NewPresenceReader(events.OpenPresenceStore(nats), registry),
		Push:         pusher,
		Scanner:      scanner,
		Sandbox:      thumbnails,
		Installation: cfg.Installation,
		Previews:     previews,
		Integrations: integrations,
		Calls:        calls,
		CallPeople:   cfg.Calls.MaxParticipants,
		Metrics:      registry,
		Mail: mail.NewSMTP(mail.Config{
			Host:     cfg.Mail.Host,
			Port:     cfg.Mail.Port,
			Security: mail.Security(cfg.Mail.Security),
			User:     cfg.Mail.User,
			Password: cfg.Mail.Password,
			From:     cfg.Mail.From,
			FromName: cfg.Mail.FromName,
		}),
	})
	if err != nil {
		return err
	}
	// What the role scales on: how many jobs wait (docs/specification.md 7.1). And what an alert watches:
	// the jobs the queue gave up on (5.9).
	registry.MustRegister(worker.NewBacklog(pool), worker.NewDiscarded(pool))
	internal := ops.Server(ctx, cfg.InternalAddr, registry, database, nil)
	slog.Info("worker started")

	group, groupCtx := errgroup.WithContext(ctx)
	group.Go(func() error { return httpx.Serve(groupCtx, internal, shutdownGrace) })
	group.Go(func() error { return worker.Run(groupCtx, client) })
	return group.Wait()
}

// mediaServerOf is the media server of calls, nil where the installation has none.
func mediaServerOf(cfg config.Calls) *media.Server {
	if !cfg.Enabled() {
		return nil
	}
	return media.New(media.Config{PublicURL: cfg.PublicURL, APIURL: cfg.APIURL, Key: cfg.APIKey, Secret: cfg.APISecret})
}

// outboundClient is how a role calls addresses from users: worker the pages of links and the event subscriptions of
// a Space, api the custom commands of a Space and the challenges of its subscriptions. The installation itself is
// never one of them: neither the application nor its object storage (docs/specification.md 3.10, 3.20, 3.26).
func outboundClient(cfg config.Outbound, publicURL, filesURL *url.URL) *outbound.Client {
	own := []string{publicURL.Hostname(), filesURL.Hostname()}
	return outbound.New(outbound.Config{
		AllowHosts:    cfg.AllowHosts,
		DenyHosts:     append(slices.Clone(cfg.DenyHosts), own...),
		InternalHosts: cfg.InternalHosts,
		BlockedRanges: cfg.BlockedRanges,
		Proxy:         cfg.Proxy,
	})
}

func runMigrate(ctx context.Context) error {
	cfg, err := config.LoadMigrate()
	if err != nil {
		return err
	}
	setupLogging(cfg.LogLevel, "migrate")
	return migrate.Run(ctx, cfg.Database)
}

// builtInSignIn builds the built-in sign-in of api (docs/specification.md 5.3): the hashes of passwords and, where the
// installation has a key for it, the captcha of the registration.
func builtInSignIn(pool *pgxpool.Pool, sessions *auth.Manager, box *secret.Box, jobs auth.Jobs, cfg config.API) (*auth.BuiltIn, error) {
	passwords, err := auth.NewPasswords(auth.DefaultPasswordParams)
	if err != nil {
		return nil, err
	}
	var captcha *auth.Captcha
	if cfg.Captcha.Key != nil {
		captcha, err = auth.NewCaptcha(cfg.Captcha.Key, cfg.Captcha.Complexity, cfg.Captcha.Lifetime)
		if err != nil {
			return nil, err
		}
	} else {
		slog.Warn("no captcha before registration")
	}
	return auth.NewBuiltIn(pool, sessions, passwords, captcha, box, jobs, cfg.Installation.Registration), nil
}

// namedApplications are the applications the installation names in its values.
func namedApplications(cfg config.MCP) []auth.Application {
	named := make([]auth.Application, 0, len(cfg.Applications))
	for _, application := range cfg.Applications {
		named = append(named, auth.Application{ClientID: application.ClientID, Name: application.Name, RedirectURIs: application.RedirectURIs})
	}
	return named
}

// signInProviders builds the identity providers of the built-in sign-in (docs/specification.md 5.3). public is nil in
// worker, which never sends a browser to them and needs no redirect URI.
func signInProviders(cfg config.SignIn, public *urls.Public) *auth.Providers {
	list := make([]*auth.Provider, 0, len(cfg.Providers))
	for _, provider := range cfg.Providers {
		redirect := ""
		if public != nil {
			redirect = public.Absolute(auth.ProviderCallbackPath + provider.ID)
		}
		microsoft := provider.Kind == config.ProviderMicrosoft
		list = append(list, &auth.Provider{
			ID:   provider.ID,
			Name: provider.Name,
			// Microsoft's addresses are never trusted (decision 24); the configuration refuses it already.
			EmailTrusted:  provider.EmailTrusted && !microsoft,
			Accounts:      provider.Accounts,
			FollowSession: provider.FollowSession,
			IDP: auth.NewProviderOIDC(provider.Issuer, provider.ClientID, provider.ClientSecret, redirect,
				auth.ProviderOptions{FollowSession: provider.FollowSession, Microsoft: microsoft}),
		})
	}
	return auth.NewProviders(list)
}

// providerButtons are the providers as the sign-in page shows them.
func providerButtons(providers *auth.Providers) []web.SignInProvider {
	buttons := make([]web.SignInProvider, 0, len(providers.List()))
	for _, provider := range providers.List() {
		buttons = append(buttons, web.SignInProvider{ID: provider.ID, Name: provider.Name})
	}
	return buttons
}
