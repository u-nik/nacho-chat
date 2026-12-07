package tracing

import (
	"context"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"go.opentelemetry.io/otel/codes"
	semconv "go.opentelemetry.io/otel/semconv/v1.45.0"
	"go.opentelemetry.io/otel/trace"
)

// Queries gives every query of the database a span below the request or job that runs it. The span is named
// after the query as sqlc names it, otherwise after its first word, and carries neither the statement nor
// its parameters. A failed query names the SQLSTATE, not the message: that can quote the values of a row.
type Queries struct{}

type querySpanKey struct{}

func (Queries) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	if !Recording(ctx) {
		return ctx
	}
	name := QueryName(data.SQL)
	ctx, span := Tracer().Start(ctx, name, trace.WithSpanKind(trace.SpanKindClient),
		trace.WithAttributes(semconv.DBSystemNamePostgreSQL, semconv.DBQuerySummary(name)))
	return context.WithValue(ctx, querySpanKey{}, span)
}

func (Queries) TraceQueryEnd(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryEndData) {
	span, ok := ctx.Value(querySpanKey{}).(trace.Span)
	if !ok {
		return
	}
	if data.Err != nil {
		var pgErr *pgconn.PgError
		if errors.As(data.Err, &pgErr) {
			span.SetAttributes(semconv.DBResponseStatusCode(pgErr.Code))
		}
		span.SetStatus(codes.Error, "")
	}
	span.End()
}

// QueryName is what a span calls a statement: the name sqlc puts in front of it (-- name: GetAccount :one),
// or else its first word in lower case.
func QueryName(sql string) string {
	sql = strings.TrimSpace(sql)
	if rest, ok := strings.CutPrefix(sql, "-- name: "); ok {
		if name, _, found := strings.Cut(rest, " "); found && name != "" {
			return name
		}
	}
	end := strings.IndexFunc(sql, func(r rune) bool { return (r < 'a' || r > 'z') && (r < 'A' || r > 'Z') })
	if end < 0 {
		end = len(sql)
	}
	if end == 0 {
		return "query"
	}
	return strings.ToLower(sql[:end])
}
