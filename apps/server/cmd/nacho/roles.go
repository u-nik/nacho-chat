package main

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/sync/errgroup"

	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/config"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
	"github.com/u-nik/nacho-chat/apps/server/internal/migrate"
	"github.com/u-nik/nacho-chat/apps/server/internal/ops"
	"github.com/u-nik/nacho-chat/apps/server/internal/realtime"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/web"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

const (
	// shutdownGrace is how long running requests may take once the pod is told to stop. The chart delays
	// the stop signal until the ingress has dropped the pod (preStop).
	shutdownGrace = 20 * time.Second
	startTimeout  = 15 * time.Second
)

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

	pool, err := openDatabase(ctx, cfg.Database, "nacho-api")
	if err != nil {
		return err
	}
	defer pool.Close()

	registry := ops.NewRegistry()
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
	idp := auth.NewOIDC(cfg.OIDC.IssuerURL, cfg.OIDC.ClientID, cfg.OIDC.ClientSecret, public.Absolute(auth.CallbackPath))
	jobs, err := worker.NewInserter(pool)
	if err != nil {
		return err
	}
	sessions := auth.NewManager(pool, idp, box, nats, jobs)
	site, err := web.NewSite(cfg.WebDir, public)
	if err != nil {
		return err
	}

	mux := http.NewServeMux()
	auth.NewHandlers(sessions, idp, box, public).Register(mux)
	api.Register(mux, pool, sessions, public)
	mux.Handle("/", site)

	server := &http.Server{
		Addr:              cfg.HTTPAddr,
		Handler:           httpx.Wrap(mux, httpx.NewMetrics(registry, "api"), onPanic),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	slog.Info("api listening", "addr", cfg.HTTPAddr, "origin", public.Origin())
	return serve(ctx, server, ops.Server(ctx, cfg.InternalAddr, registry, pool))
}

func runRealtime(ctx context.Context) error {
	cfg, err := config.LoadRealtime()
	if err != nil {
		return err
	}
	setupLogging(cfg.LogLevel, "realtime")

	pool, err := openDatabase(ctx, cfg.Database, "nacho-realtime")
	if err != nil {
		return err
	}
	defer pool.Close()

	registry := ops.NewRegistry()
	nats, err := events.Connect(cfg.NATSURL, "nacho-realtime", registry)
	if err != nil {
		return err
	}
	defer nats.Close()

	connections := realtime.NewServer(auth.NewStore(pool), urls.New(cfg.PublicURL), registry)
	if _, err := connections.Subscribe(nats); err != nil {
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
	group.Go(func() error { return serve(groupCtx, server, ops.Server(ctx, cfg.InternalAddr, registry, pool)) })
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

	pool, err := openDatabase(ctx, cfg.Database, "nacho-worker")
	if err != nil {
		return err
	}
	defer pool.Close()

	box, err := secret.NewBox(cfg.SecretKeys)
	if err != nil {
		return err
	}
	// The worker only ends sessions at Keycloak; it never sends a browser there, so it has no redirect URI.
	idp := auth.NewOIDC(cfg.OIDC.IssuerURL, cfg.OIDC.ClientID, cfg.OIDC.ClientSecret, "")
	client, err := worker.NewClient(pool, idp, box)
	if err != nil {
		return err
	}
	registry := ops.NewRegistry()
	internal := ops.Server(ctx, cfg.InternalAddr, registry, pool)
	slog.Info("worker started")

	group, groupCtx := errgroup.WithContext(ctx)
	group.Go(func() error { return httpx.Serve(groupCtx, internal, shutdownGrace) })
	group.Go(func() error { return worker.Run(groupCtx, client) })
	return group.Wait()
}

func runMigrate(ctx context.Context) error {
	cfg, err := config.LoadMigrate()
	if err != nil {
		return err
	}
	setupLogging(cfg.LogLevel, "migrate")
	return migrate.Run(ctx, cfg.Database)
}
