// Package httpx holds what every HTTP server of the three roles shares: request id, access log, metrics,
// trace, panic recovery and orderly shutdown.
package httpx

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"runtime/debug"
	"strconv"
	"strings"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	semconv "go.opentelemetry.io/otel/semconv/v1.45.0"
	"go.opentelemetry.io/otel/trace"

	"github.com/u-nik/nacho-chat/apps/server/internal/tracing"
)

type requestIDKey struct{}

const requestIDHeader = "X-Request-Id"

// RequestID returns the id under which this request appears in the log; empty outside of a request.
func RequestID(ctx context.Context) string {
	id, _ := ctx.Value(requestIDKey{}).(string)
	return id
}

func newRequestID() string {
	var b [12]byte
	// crypto/rand.Read never fails on supported platforms; it aborts the program instead.
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

// validRequestID accepts an id set by the ingress, so that one id follows a request through the cluster.
func validRequestID(id string) bool {
	if len(id) < 8 || len(id) > 64 {
		return false
	}
	for _, c := range id {
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', c == '-', c == '_':
		default:
			return false
		}
	}
	return true
}

type statusRecorder struct {
	http.ResponseWriter
	status int
	// upgraded runs when the connection leaves HTTP (WebSocket). Its handler returns only when the
	// connection closes, hours later.
	upgraded func()
}

func (s *statusRecorder) WriteHeader(code int) {
	if s.status == 0 {
		s.status = code
		if code == http.StatusSwitchingProtocols {
			s.upgraded()
		}
	}
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusRecorder) Write(b []byte) (int, error) {
	if s.status == 0 {
		s.status = http.StatusOK
	}
	return s.ResponseWriter.Write(b)
}

// Unwrap lets http.ResponseController reach Hijack and Flush of the underlying writer (WebSocket upgrade).
func (s *statusRecorder) Unwrap() http.ResponseWriter { return s.ResponseWriter }

// Metrics are the request metrics of one role.
type Metrics struct {
	requests *prometheus.CounterVec
	duration *prometheus.HistogramVec
}

func NewMetrics(reg prometheus.Registerer, role string) *Metrics {
	labels := prometheus.Labels{"role": role}
	m := &Metrics{
		requests: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name:        "nacho_http_requests_total",
			Help:        "HTTP requests by route pattern and status.",
			ConstLabels: labels,
		}, []string{"method", "route", "status"}),
		duration: prometheus.NewHistogramVec(prometheus.HistogramOpts{
			Name:        "nacho_http_request_duration_seconds",
			Help:        "Duration of HTTP requests by route pattern.",
			ConstLabels: labels,
			Buckets:     []float64{.005, .01, .025, .05, .1, .2, .3, .5, 1, 2.5, 5, 10},
		}, []string{"method", "route"}),
	}
	reg.MustRegister(m.requests, m.duration)
	return m
}

// methodLabel keeps the method label of the metrics to a fixed set: a client may send any token as method.
func methodLabel(method string) string {
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete,
		http.MethodOptions:
		return method
	default:
		return "other"
	}
}

// spanName follows the metrics: method and route pattern, or the method alone where no route matched.
func spanName(method, pattern string) (name, route string) {
	if pattern == "" {
		return method, ""
	}
	route = pattern
	if _, path, ok := strings.Cut(pattern, " "); ok {
		route = path
	}
	return method + " " + route, route
}

// Wrap gives every request an id and a trace, recovers panics, counts and logs. Log line and span carry the
// route pattern, never the path or the query: both can hold identifiers and one-time codes. A request that
// becomes a WebSocket connection is counted, logged and traced when it is upgraded, not when the connection
// ends.
func Wrap(next http.Handler, metrics *Metrics, onPanic func(http.ResponseWriter, *http.Request)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		id := r.Header.Get(requestIDHeader)
		if !validRequestID(id) {
			id = newRequestID()
		}
		method := methodLabel(r.Method)
		// A new trace: one that the client or the ingress names does not count (tracing).
		ctx, span := tracing.Tracer().Start(context.WithValue(r.Context(), requestIDKey{}, id), method,
			trace.WithNewRoot(), trace.WithSpanKind(trace.SpanKindServer),
			trace.WithAttributes(semconv.HTTPRequestMethodKey.String(method), attribute.String("nacho.request_id", id)))
		r = r.WithContext(ctx)
		w.Header().Set(requestIDHeader, id)
		rec := &statusRecorder{ResponseWriter: w}

		recorded := false
		record := func() {
			recorded = true
			route := r.Pattern
			if route == "" {
				route = "unmatched"
			}
			status := rec.status
			if status == 0 {
				status = http.StatusOK
			}
			elapsed := time.Since(start)
			metrics.requests.WithLabelValues(method, route, strconv.Itoa(status)).Inc()
			metrics.duration.WithLabelValues(method, route).Observe(elapsed.Seconds())
			level := slog.LevelInfo
			if status >= 500 {
				level = slog.LevelError
			}
			slog.Log(ctx, level, "request", "requestId", id, "method", method, "route", route,
				"status", status, "durationMs", elapsed.Milliseconds())
			name, path := spanName(method, r.Pattern)
			span.SetName(name)
			if path != "" {
				span.SetAttributes(semconv.HTTPRoute(path))
			}
			span.SetAttributes(semconv.HTTPResponseStatusCode(status))
			if status >= 500 {
				span.SetStatus(codes.Error, "")
			}
			span.End()
		}
		rec.upgraded = record

		defer func() {
			if p := recover(); p != nil {
				// The standard way of a handler to abort a response; the server expects to see it. The request
				// still counts, with the status that went out before the break (an export, for one).
				if err, ok := p.(error); ok && errors.Is(err, http.ErrAbortHandler) {
					if !recorded {
						record()
					}
					panic(p)
				}
				slog.ErrorContext(ctx, "panic in handler", "requestId", id, "panic", p, "stack", string(debug.Stack()))
				if rec.status == 0 {
					onPanic(rec, r)
				}
			}
			if !recorded {
				record()
			}
		}()

		next.ServeHTTP(rec, r)
	})
}

// Serve runs srv until ctx ends, then lets running requests finish within grace.
func Serve(ctx context.Context, srv *http.Server, grace time.Duration) error {
	listener, err := (&net.ListenConfig{}).Listen(ctx, "tcp", srv.Addr)
	if err != nil {
		return err
	}
	failed := make(chan error, 1)
	go func() {
		if err := srv.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			failed <- err
		}
	}()
	select {
	case err := <-failed:
		return err
	case <-ctx.Done():
	}
	shutdownCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), grace)
	defer cancel()
	return srv.Shutdown(shutdownCtx)
}
