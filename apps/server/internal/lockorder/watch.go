package lockorder

import (
	"context"
	"runtime"
	"slices"
	"strings"
	"sync"

	"github.com/jackc/pgx/v5"
)

// Watch checks every transaction on a pool; it is a tracer of pgx.
type Watch struct {
	rules  Rules
	schema Schema

	mu    sync.Mutex
	open  map[*pgx.Conn]*Transaction
	read  map[string]reading
	found []Violation
}

type reading struct {
	locks []Lock
	err   error
}

// NewWatch watches a database with this schema.
func NewWatch(rules Rules, schema Schema) *Watch {
	return &Watch{rules: rules, schema: schema, open: map[*pgx.Conn]*Transaction{}, read: map[string]reading{}}
}

// TraceQueryStart implements pgx.QueryTracer. A statement counts as soon as it is sent: it holds what it has locked even
// while it waits.
func (w *Watch) TraceQueryStart(ctx context.Context, conn *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	w.mu.Lock()
	defer w.mu.Unlock()
	statement, ok := w.read[data.SQL]
	if !ok {
		statement.locks, statement.err = Locks(data.SQL, w.schema.Functions)
		w.read[data.SQL] = statement
	}
	if statement.err == nil && len(statement.locks) == 0 {
		return ctx
	}
	name := nameOf(data.SQL)
	if name == "" {
		if !ours() {
			return ctx
		}
		w.note(Violation{Message: "a statement that locks rows has no name, by which the check could know it:\n" + data.SQL})
		return ctx
	}
	if statement.err != nil {
		w.note(Violation{Query: name, Message: name + " cannot be read: " + statement.err.Error()})
		return ctx
	}
	transaction := w.open[conn]
	if transaction == nil {
		transaction = NewTransaction(w.rules, w.schema)
		w.open[conn] = transaction
	}
	for _, violation := range transaction.Run(name, data.SQL, statement.locks, data.Args) {
		w.note(violation)
	}
	return ctx
}

// TraceQueryEnd implements pgx.QueryTracer.
func (w *Watch) TraceQueryEnd(_ context.Context, conn *pgx.Conn, _ pgx.TraceQueryEndData) {
	// Outside a transaction, or after its end, nothing is locked any more.
	if conn.PgConn().TxStatus() != 'I' {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	delete(w.open, conn)
}

// note keeps a violation, each kind once.
func (w *Watch) note(violation Violation) {
	if !slices.ContainsFunc(w.found, func(v Violation) bool {
		return v.Query == violation.Query && v.Table == violation.Table && v.After == violation.After && (v.Query != "" || v.Message == violation.Message)
	}) {
		w.found = append(w.found, violation)
	}
}

// Violations returns what broke the rule so far.
func (w *Watch) Violations() []Violation {
	w.mu.Lock()
	defer w.mu.Unlock()
	return slices.Clone(w.found)
}

// nameOf returns the name sqlc gave a statement.
func nameOf(sql string) string {
	rest, ok := strings.CutPrefix(strings.TrimSpace(sql), "-- name: ")
	if !ok {
		return ""
	}
	name, _, _ := strings.Cut(rest, " ")
	return name
}

// ours reports whether the statement being sent comes from the server and not from a test, which puts rows in place and
// changes them as it likes.
func ours() bool {
	callers := make([]uintptr, 64)
	frames := runtime.CallersFrames(callers[:runtime.Callers(2, callers)])
	for {
		frame, more := frames.Next()
		if strings.HasSuffix(frame.File, "_test.go") || strings.Contains(frame.File, "/internal/testenv/") || strings.Contains(frame.File, "/internal/apptest/") {
			return false
		}
		// The first that is neither the driver nor what stands between it and the caller.
		if !strings.Contains(frame.File, "/jackc/") && !strings.HasSuffix(frame.File, "/internal/lockorder/watch.go") && !strings.Contains(frame.File, "/internal/db/") {
			return true
		}
		if !more {
			return true
		}
	}
}
