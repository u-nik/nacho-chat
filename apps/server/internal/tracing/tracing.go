// Package tracing sends the traces of a role to the observability stack over OTLP (docs/spezifikation.md
// 4.4). A trace starts with a request to api or realtime or with a job; what a client or the ingress sends
// along does not count, or every browser would decide what is recorded. Spans carry what the metrics carry,
// route pattern, status, name of the query, kind of job and the request id, never a path, a query string,
// parameters of SQL, error texts or contents of messages (4.3). Without an endpoint nothing is recorded.
package tracing

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	semconv "go.opentelemetry.io/otel/semconv/v1.45.0"
	"go.opentelemetry.io/otel/trace"

	"github.com/u-nik/nacho-chat/apps/server/internal/buildinfo"
	"github.com/u-nik/nacho-chat/apps/server/internal/config"
	"github.com/u-nik/nacho-chat/apps/server/internal/ops"
)

const (
	instrumentation = "github.com/u-nik/nacho-chat/apps/server"
	// exportWarnings is how often a role says at most that its traces do not reach the collector.
	exportWarnings = time.Minute
)

// Tracer is the one tracer of the server. It follows the provider Setup installs, also when it was taken
// before.
func Tracer() trace.Tracer { return otel.Tracer(instrumentation) }

// Recording tells whether ctx belongs to a trace that is being recorded. Spans below one that is not are
// left out, and so are spans without any: a query of the queue that polls belongs to no request.
func Recording(ctx context.Context) bool { return trace.SpanFromContext(ctx).IsRecording() }

// Setup installs the provider of a role and returns what sends the spans still waiting when the role stops.
func Setup(ctx context.Context, cfg config.Traces, role string) (func(context.Context) error, error) {
	if cfg.Endpoint == nil {
		return func(context.Context) error { return nil }, nil
	}
	exporter, err := otlptracehttp.New(ctx, otlptracehttp.WithEndpointURL(cfg.Endpoint.JoinPath("v1", "traces").String()))
	if err != nil {
		return nil, fmt.Errorf("traces: %w", err)
	}
	// Pod and namespace come from OTEL_RESOURCE_ATTRIBUTES, which the chart sets.
	res, err := resource.New(ctx, resource.WithFromEnv(), resource.WithSchemaURL(semconv.SchemaURL),
		resource.WithAttributes(semconv.ServiceName("nacho-"+role), semconv.ServiceVersion(buildinfo.Build)))
	if err != nil {
		return nil, fmt.Errorf("traces: %w", err)
	}
	provider := sdktrace.NewTracerProvider(
		sdktrace.WithBatcher(exporter),
		sdktrace.WithResource(res),
		sdktrace.WithSampler(sdktrace.ParentBased(sdktrace.TraceIDRatioBased(cfg.SampleRatio))),
	)
	otel.SetTracerProvider(provider)
	var warned ops.Seldom
	otel.SetErrorHandler(otel.ErrorHandlerFunc(func(err error) {
		if warned.Due(time.Now(), exportWarnings) {
			slog.Warn("traces not sent", "error", err)
		}
	}))
	slog.Info("sending traces", "endpoint", cfg.Endpoint.String(), "sampleRatio", cfg.SampleRatio)
	return provider.Shutdown, nil
}

// propagator carries a trace into a job and out again (Inject, Extract).
var propagator = propagation.TraceContext{}

// Inject returns the header that continues the trace of ctx elsewhere, empty outside of a trace.
func Inject(ctx context.Context) string {
	carrier := propagation.MapCarrier{}
	propagator.Inject(ctx, carrier)
	return carrier.Get("traceparent")
}

// Extract continues the trace that Inject described; an empty or broken header starts none.
func Extract(ctx context.Context, traceparent string) context.Context {
	if traceparent == "" {
		return ctx
	}
	return propagator.Extract(ctx, propagation.MapCarrier{"traceparent": traceparent})
}
