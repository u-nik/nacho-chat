// Package ops serves what the cluster asks of every role on an internal port: liveness, readiness and
// metrics. The port is not routed through the ingress. It also keeps the logs of a role readable while
// something it depends on is down (Seldom), asks an installation for an answer for helm test (Probe), and creates
// the missing Secrets for the chart's job before installing (EnsureSecrets).
package ops

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

func NewRegistry() *prometheus.Registry {
	registry := prometheus.NewRegistry()
	registry.MustRegister(collectors.NewGoCollector(), collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}))
	return registry
}

// Route is something else a role serves on the internal port: a call that only comes from inside the
// cluster and must not be reachable through the ingress.
type Route struct {
	Pattern string
	Handler http.Handler
}

// Check says whether a role is ready as far as something besides its database is concerned: nil, or why not.
type Check func() error

// Database answers whether the database of a role can be reached: a db.Probe, and not the pool, which has no answer while
// it is busy.
type Database interface {
	Ping(ctx context.Context) error
}

// Server answers /healthz, /readyz and /metrics, and the routes a role adds. A role is ready while it
// reaches its database, meets ready (nil: nothing besides) and has not been told to stop. NATS is
// deliberately not part of readiness: without it, sending and reading go on and only live delivery pauses.
func Server(ctx context.Context, addr string, registry *prometheus.Registry, database Database, ready Check, routes ...Route) *http.Server {
	mux := http.NewServeMux()
	for _, route := range routes {
		mux.Handle(route.Pattern, route.Handler)
	}
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		if ctx.Err() != nil {
			http.Error(w, "stopping", http.StatusServiceUnavailable)
			return
		}
		if ready != nil {
			if err := ready(); err != nil {
				http.Error(w, err.Error(), http.StatusServiceUnavailable)
				return
			}
		}
		pingCtx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if err := database.Ping(pingCtx); err != nil {
			slog.WarnContext(r.Context(), "not ready: database unreachable", "error", err)
			http.Error(w, "database unreachable", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	mux.Handle("GET /metrics", promhttp.HandlerFor(registry, promhttp.HandlerOpts{}))
	// Callers are the kubelet, Prometheus and identity providers that report ended sessions, all inside the
	// cluster. The limits still keep a connection that hangs from staying open for good.
	return &http.Server{
		Addr:              addr,
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       time.Minute,
	}
}
