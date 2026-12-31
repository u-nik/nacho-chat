package main

import (
	"context"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"runtime/debug"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go"
	"github.com/prometheus/client_golang/prometheus"
	"golang.org/x/sync/errgroup"

	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/clamav"
	"github.com/u-nik/nacho-chat/apps/server/internal/config"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/dnsproof"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
	"github.com/u-nik/nacho-chat/apps/server/internal/imaging/sandbox"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail"
	"github.com/u-nik/nacho-chat/apps/server/internal/media"
	"github.com/u-nik/nacho-chat/apps/server/internal/migrate"
	"github.com/u-nik/nacho-chat/apps/server/internal/opensearch"
	"github.com/u-nik/nacho-chat/apps/server/internal/ops"
	"github.com/u-nik/nacho-chat/apps/server/internal/outbound"
	"github.com/u-nik/nacho-chat/apps/server/internal/push"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
	"github.com/u-nik/nacho-chat/apps/server/internal/realtime"
	"github.com/u-nik/nacho-chat/apps/server/internal/searchengine"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
	"github.com/u-nik/nacho-chat/apps/server/internal/tracing"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

const (
	// shutdownGrace is how long running requests may take once the pod is told to stop. The chart delays
	// the stop signal until the ingress has dropped the pod (preStop).
	shutdownGrace = 20 * time.Second
	startTimeout  = 15 * time.Second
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

// pushSender builds what signs Web Push. The push service is told to turn to the address of the
// application; without a key the environment offers no Web Push.
func pushSender(cfg config.Push, public *urls.Public) (*push.Sender, error) {
	return push.NewSender(push.Config{PrivateKey: cfg.PrivateKey, Subject: public.Origin(), Hosts: cfg.Hosts})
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

// listen opens the port of a server. The tests of the roles hand over ports they have opened themselves: one they only
// looked for could be taken by the time the role gets to it.
var listen = (&net.ListenConfig{}).Listen

// serveOne runs one server of a role on its address until ctx ends or it fails.
func serveOne(ctx context.Context, server *http.Server) error {
	listener, err := listen(ctx, "tcp", server.Addr)
	if err != nil {
		return err
	}
	return httpx.Serve(ctx, listener, server, shutdownGrace)
}

// serve runs the public server of a role next to its internal one until ctx ends or one of them fails.
func serve(ctx context.Context, public, internal *http.Server) error {
	group, groupCtx := errgroup.WithContext(ctx)
	group.Go(func() error { return serveOne(groupCtx, internal) })
	group.Go(func() error { return serveOne(groupCtx, public) })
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
	nats, err := events.Connect(cfg.NATS, "nacho-api", registry)
	if err != nil {
		return err
	}
	defer nats.Close()

	deps, err := apiDependencies(cfg, pool, nats, registry)
	if err != nil {
		return err
	}
	role, err := api.New(deps)
	if err != nil {
		return err
	}
	role.Start(ctx)

	server := &http.Server{
		Addr:              cfg.HTTPAddr,
		Handler:           role.Handler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	slog.Info("api listening", "addr", cfg.HTTPAddr, "origin", deps.Public.Origin())
	return serve(ctx, server, ops.Server(ctx, cfg.InternalAddr, registry, database, role.Ready, role.Internal...))
}

// apiDependencies is what api is put together from in production: the connections of the process and what its
// configuration says. A test switches each option of the configuration and looks at what arrives here.
func apiDependencies(cfg config.API, pool *pgxpool.Pool, bus *nats.Conn, metrics prometheus.Registerer) (api.Dependencies, error) {
	box, err := secret.NewBox(cfg.SecretKeys)
	if err != nil {
		return api.Dependencies{}, err
	}
	passwords, err := auth.NewPasswords(auth.DefaultPasswordParams)
	if err != nil {
		return api.Dependencies{}, err
	}
	captcha, err := captchaOf(cfg.Captcha)
	if err != nil {
		return api.Dependencies{}, err
	}
	public := urls.New(cfg.PublicURL)
	// api only hands out the public key and checks addresses; worker sends.
	pusher, err := pushSender(cfg.Push, public)
	if err != nil {
		return api.Dependencies{}, err
	}
	calls := mediaServerOf(cfg.Calls)
	if calls == nil {
		slog.Info("calls switched off: no media server")
	}
	if !cfg.OutboundIntegrations {
		slog.Info("outbound integrations switched off")
	}
	if !cfg.ClientErrorReports {
		slog.Info("reports of errors in the web client switched off")
	}
	if cfg.TrustedProxies == 0 {
		slog.Info("no trusted proxies named: too many failures before sign-in from one address only hold it up")
	}
	passkeys, err := auth.NewPasskeys(public)
	if err != nil {
		// Such as an IP address: a passkey belongs to a host name (docs/specification.md 5.3).
		slog.Warn("no passkeys under the installation's address", "error", err)
	}
	return api.Dependencies{
		Pool:                  pool,
		Bus:                   bus,
		Store:                 objectStore(cfg.ObjectStore),
		Box:                   box,
		Public:                public,
		WebDir:                cfg.WebDir,
		Installation:          cfg.Installation,
		Passwords:             passwords,
		Push:                  pusher,
		Outbound:              outboundClient(cfg.Outbound, cfg.PublicURL, cfg.ObjectStore.PublicURL),
		DNS:                   dnsproof.New(),
		Limits:                ratelimit.NewSet(ratelimit.Defaults().Scaled(cfg.RateLimitFactor), nil),
		Metrics:               metrics,
		AppName:               cfg.AppName,
		TrustedProxies:        cfg.TrustedProxies,
		PasswordSignIn:        cfg.SignIn.Password,
		Passkeys:              passkeys,
		Providers:             signInProviders(cfg.SignIn, public),
		Captcha:               captcha,
		LinkPreviews:          cfg.LinkPreviews,
		OutboundIntegrations:  cfg.OutboundIntegrations,
		Calls:                 calls,
		SearchEngine:          searchEngineOf(cfg.Search),
		CallPeople:            cfg.Calls.MaxParticipants,
		ConnectedApplications: cfg.MCP.Enabled,
		ClientErrorReports:    cfg.ClientErrorReports,
		Applications:          namedApplications(cfg.MCP),
		ManageBucket:          cfg.ObjectStore.ManageBucket,
		UploadOrigins:         cfg.ObjectStore.UploadOrigins,
	}, nil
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
	nats, err := events.Connect(cfg.NATS, "nacho-realtime", registry)
	if err != nil {
		return err
	}
	defer nats.Close()

	role, err := realtime.New(realtimeDependencies(cfg, pool, nats, registry))
	if err != nil {
		return err
	}
	defer role.Close()
	if err := role.Start(); err != nil {
		return err
	}

	// No read or write timeout: a WebSocket connection stays open for hours.
	server := &http.Server{
		Addr:              cfg.HTTPAddr,
		Handler:           role.Handler,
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
		role.Shutdown(closeCtx)
		return nil
	})
	return group.Wait()
}

// realtimeDependencies is what realtime is put together from in production.
func realtimeDependencies(cfg config.Realtime, pool *pgxpool.Pool, bus *nats.Conn, metrics prometheus.Registerer) realtime.Dependencies {
	return realtime.Dependencies{
		Pool:             pool,
		Bus:              bus,
		PresenceReplicas: cfg.NATSReplicas,
		Public:           urls.New(cfg.PublicURL),
		Metrics:          metrics,
		MaxConnections:   cfg.MaxConnections,
	}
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
	nats, err := events.Connect(cfg.NATS, "nacho-worker", registry)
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
	searchEngine := searchEngineOf(cfg.Search)
	if searchEngine != nil {
		registry.MustRegister(searchEngine, worker.NewSearchEngineDelay(pool))
	}
	client, err := worker.NewClient(pool, worker.Dependencies{

		Providers: providers,
		Box:       box,
		Public:    public,
		Events:    events.NewPublisher(nats, registry),
		Store:     store,
		Archives:  store,
		Marks:     store,
		WebAssets: store,
		// Who is at a browser decides whether a push or an e-mail goes out; worker only reads it.
		Presence:     realtime.NewPresenceReader(events.OpenPresenceStore(nats), registry),
		Push:         pusher,
		Scanner:      scanner,
		Sandbox:      thumbnails,
		DNS:          dnsproof.New(),
		Installation: cfg.Installation,
		Previews:     previews,
		Integrations: integrations,
		Calls:        calls,
		Search:       searchEngine,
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
	// What the role scales on: how many jobs wait (docs/specification.md 7.1). And what alerts watch: the jobs the
	// queue gave up on, and for how long a deleted Space has been due for its final removal, and a message for its end
	// (5.9).
	registry.MustRegister(worker.NewBacklog(pool), worker.NewDiscarded(pool), worker.NewSpacePurgeDelay(pool), worker.NewRetentionDelay(pool), worker.NewSelfDeletingDelay(pool))
	internal := ops.Server(ctx, cfg.InternalAddr, registry, database, nil)
	slog.Info("worker started")

	group, groupCtx := errgroup.WithContext(ctx)
	group.Go(func() error { return serveOne(groupCtx, internal) })
	group.Go(func() error { return worker.Run(groupCtx, client) })
	return group.Wait()
}

// searchEngineOf is the search engine beside PostgreSQL, nil where the installation has none.
func searchEngineOf(cfg config.Search) *searchengine.Engine {
	if cfg.URL == nil {
		return nil
	}
	return searchengine.New(opensearch.New(opensearch.Config{URL: cfg.URL, User: cfg.User, Password: cfg.Password}), cfg.IndexPrefix)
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

// captchaOf is the captcha of the registration, nil where the installation has no key for it.
func captchaOf(cfg config.Captcha) (*auth.Captcha, error) {
	if cfg.Key == nil {
		slog.Warn("no captcha before registration")
		return nil, nil
	}
	return auth.NewCaptcha(cfg.Key, cfg.Complexity, cfg.Lifetime)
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
