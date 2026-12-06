package tracing_test

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/codes"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"

	"github.com/u-nik/nacho-chat/apps/server/internal/config"
	"github.com/u-nik/nacho-chat/apps/server/internal/tracing"
	"github.com/u-nik/nacho-chat/apps/server/internal/tracing/tracingtest"
)

func TestQueryName(t *testing.T) {
	for sql, want := range map[string]string{
		"-- name: GetAccountForExport :one\nselect id from accounts": "GetAccountForExport",
		"\n  -- name: ListSpaces :many\nselect 1":                    "ListSpaces",
		"select set_config('nacho.space_id', $1, true)":              "select",
		"BEGIN":                                "begin",
		"with x as (select 1) select * from x": "with",
		"":                                     "query",
		"-- a comment":                         "query",
	} {
		if got := tracing.QueryName(sql); got != want {
			t.Errorf("QueryName(%q) = %q, want %q", sql, got, want)
		}
	}
}

// A query gets a span only below one that is recorded, and a failed one names its SQLSTATE, not the
// message, which can quote the values of a row.
func TestQueriesSpanOnlyRecordedWorkWithoutValues(t *testing.T) {
	recorder := tracingtest.Record(t)
	queries := tracing.Queries{}

	alone := queries.TraceQueryStart(context.Background(), nil, pgx.TraceQueryStartData{SQL: "-- name: Poll :many\nselect 1"})
	queries.TraceQueryEnd(alone, nil, pgx.TraceQueryEndData{})
	if spans := recorder.Ended(); len(spans) != 0 {
		t.Fatalf("a query outside of a trace made %d spans", len(spans))
	}

	ctx, parent := tracing.Tracer().Start(context.Background(), "request")
	queryCtx := queries.TraceQueryStart(ctx, nil, pgx.TraceQueryStartData{
		SQL: "-- name: CreateAccount :one\ninsert into accounts (email) values ($1)", Args: []any{"anna@example.com"},
	})
	queries.TraceQueryEnd(queryCtx, nil, pgx.TraceQueryEndData{Err: &pgconn.PgError{
		Code: "23505", Message: "duplicate key value", Detail: "Key (email)=(anna@example.com) already exists.",
	}})
	parent.End()

	spans := recorder.Ended()
	if len(spans) != 2 || spans[0].Name() != "CreateAccount" {
		t.Fatalf("spans = %v, want CreateAccount and its request", spans)
	}
	query := spans[0]
	if query.Parent().SpanID() != parent.SpanContext().SpanID() {
		t.Errorf("the query is not below the request")
	}
	if query.Status().Code != codes.Error || query.Status().Description != "" {
		t.Errorf("status = %+v, want an error without text", query.Status())
	}
	attributes := map[string]string{}
	for _, attribute := range query.Attributes() {
		attributes[string(attribute.Key)] = attribute.Value.String()
	}
	want := map[string]string{"db.system.name": "postgresql", "db.query.summary": "CreateAccount", "db.response.status_code": "23505"}
	for key, value := range want {
		if attributes[key] != value {
			t.Errorf("%s = %q, want %q", key, attributes[key], value)
		}
	}
	for key, value := range attributes {
		if strings.Contains(value, "anna") || strings.Contains(value, "insert") {
			t.Errorf("%s = %q holds the statement or a value", key, value)
		}
	}
	if len(query.Events()) != 0 {
		t.Errorf("events = %v, want none: an event would carry the error text", query.Events())
	}
}

// Within a recorded trace every log line names it; outside of one, none does.
func TestLogHandlerNamesTheTrace(t *testing.T) {
	tracingtest.Record(t)
	var out bytes.Buffer
	logger := slog.New(tracing.LogHandler(slog.NewJSONHandler(&out, nil))).With("role", "api")

	ctx, span := tracing.Tracer().Start(context.Background(), "request")
	logger.InfoContext(ctx, "inside")
	span.End()
	logger.InfoContext(context.Background(), "outside")

	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("lines = %q", lines)
	}
	var inside, outside map[string]any
	if json.Unmarshal([]byte(lines[0]), &inside) != nil || json.Unmarshal([]byte(lines[1]), &outside) != nil {
		t.Fatalf("lines are not JSON: %q", lines)
	}
	if inside["traceId"] != span.SpanContext().TraceID().String() || inside["role"] != "api" {
		t.Errorf("inside = %v, want the trace id and the role", inside)
	}
	if _, ok := outside["traceId"]; ok {
		t.Errorf("outside = %v, want no trace id", outside)
	}
}

// What Inject writes, Extract continues; nothing continues nothing.
func TestInjectAndExtractCarryTheTrace(t *testing.T) {
	tracingtest.Record(t)
	if got := tracing.Inject(context.Background()); got != "" {
		t.Errorf("Inject without a trace = %q, want nothing", got)
	}
	ctx, span := tracing.Tracer().Start(context.Background(), "request")
	defer span.End()
	traceparent := tracing.Inject(ctx)
	_, child := tracing.Tracer().Start(tracing.Extract(context.Background(), traceparent), "job")
	if child.SpanContext().TraceID() != span.SpanContext().TraceID() {
		t.Errorf("the extracted trace is another one")
	}
	_, other := tracing.Tracer().Start(tracing.Extract(context.Background(), "garbage"), "job")
	if other.SpanContext().TraceID() == span.SpanContext().TraceID() {
		t.Errorf("a broken header continued the trace")
	}
}

// Without an endpoint the role keeps the provider that records nothing.
func TestSetupWithoutEndpointChangesNothing(t *testing.T) {
	before := otel.GetTracerProvider()
	shutdown, err := tracing.Setup(context.Background(), config.Traces{SampleRatio: 1}, "api")
	if err != nil {
		t.Fatal(err)
	}
	if otel.GetTracerProvider() != before {
		t.Errorf("Setup without an endpoint installed a provider")
	}
	if err := shutdown(context.Background()); err != nil {
		t.Errorf("shutdown: %v", err)
	}
}

// setup installs the provider for a collector at endpoint and puts the previous one back after the test.
func setup(t *testing.T, endpoint string, ratio float64) func(context.Context) error {
	t.Helper()
	previous := otel.GetTracerProvider()
	t.Cleanup(func() { otel.SetTracerProvider(previous) })
	u, err := url.Parse(endpoint)
	if err != nil {
		t.Fatal(err)
	}
	shutdown, err := tracing.Setup(context.Background(), config.Traces{Endpoint: u, SampleRatio: ratio}, "worker")
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := otel.GetTracerProvider().(*sdktrace.TracerProvider); !ok {
		t.Fatalf("provider = %T", otel.GetTracerProvider())
	}
	return shutdown
}

// With an endpoint the spans go to its path /v1/traces, at the latest when the role stops.
func TestSetupSendsSpansToTheCollector(t *testing.T) {
	received := make(chan string, 10)
	collector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		received <- r.Method + " " + r.URL.Path + " " + r.Header.Get("Content-Type")
		w.WriteHeader(http.StatusOK)
	}))
	defer collector.Close()
	shutdown := setup(t, collector.URL, 1)

	_, span := tracing.Tracer().Start(context.Background(), "job space_purge")
	span.End()
	if err := shutdown(context.Background()); err != nil {
		t.Fatalf("shutdown: %v", err)
	}
	select {
	case got := <-received:
		if got != "POST /v1/traces application/x-protobuf" {
			t.Errorf("collector got %q", got)
		}
	default:
		t.Fatal("no spans reached the collector")
	}
}

// A ratio of 0 records no trace that starts in the role.
func TestSetupSamplesAsConfigured(t *testing.T) {
	shutdown := setup(t, "http://127.0.0.1:1", 0)
	_, span := tracing.Tracer().Start(context.Background(), "request")
	if span.IsRecording() {
		t.Errorf("a ratio of 0 recorded a span")
	}
	span.End()
	if err := shutdown(context.Background()); err != nil {
		t.Errorf("shutdown: %v", err)
	}
}
