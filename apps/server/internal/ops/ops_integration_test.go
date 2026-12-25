//go:build integration

package ops_test

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/config"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/ops"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

// link stands between a role and its database, so that a test can cut it as an outage does.
type link struct {
	target   string
	address  string
	mu       sync.Mutex
	listener net.Listener
	open     map[net.Conn]struct{}
}

func newLink(t *testing.T, target string) *link {
	t.Helper()
	l := &link{target: target, address: "127.0.0.1:0", open: map[net.Conn]struct{}{}}
	l.mend(t)
	t.Cleanup(l.cut)
	return l
}

// mend lets connections through, at the same address as before.
func (l *link) mend(t *testing.T) {
	t.Helper()
	listener, err := net.Listen("tcp", l.address)
	if err != nil {
		t.Fatal(err)
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	l.listener, l.address = listener, listener.Addr().String()
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go l.pass(conn)
		}
	}()
}

func (l *link) pass(conn net.Conn) {
	defer func() { _ = conn.Close() }()
	server, err := net.Dial("tcp", l.target)
	if err != nil {
		return
	}
	defer func() { _ = server.Close() }()
	l.mu.Lock()
	l.open[conn] = struct{}{}
	l.mu.Unlock()
	go func() {
		_, _ = io.Copy(server, conn)
		_ = server.Close()
	}()
	_, _ = io.Copy(conn, server)
}

// cut ends every connection and refuses new ones.
func (l *link) cut() {
	l.mu.Lock()
	defer l.mu.Unlock()
	_ = l.listener.Close()
	for conn := range l.open {
		_ = conn.Close()
		delete(l.open, conn)
	}
}

// ready asks a role with a pool of size connections whether it is ready.
func ready(t *testing.T, cfg config.Database) func() int {
	t.Helper()
	probe, err := db.NewProbe(cfg, "nacho-test-ready")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { probe.Close(context.Background()) })
	server := ops.Server(context.Background(), "127.0.0.1:0", ops.NewRegistry(), probe, nil)
	return func() int {
		response := httptest.NewRecorder()
		server.Handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/readyz", nil))
		return response.Code
	}
}

// A pool without a free connection does not take a pod out of the Service: its requests would go to the others, and
// they would follow (docs/specification.md 4.4).
func TestARoleStaysReadyWhileItsPoolIsBusy(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testenv.Database(t, func(cfg *config.Database) { cfg.PoolSize = 2 })
	isReady := ready(t, database.App)
	for range 2 {
		conn, err := database.Pool.Acquire(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Release()
	}
	waiting, cancel := context.WithTimeout(ctx, 200*time.Millisecond)
	defer cancel()
	if err := database.Pool.Ping(waiting); err == nil {
		t.Fatal("the pool had a connection left: the case is not set up")
	}
	// The first call opens the connection, the second finds it open.
	for range 2 {
		if got := isReady(); got != http.StatusNoContent {
			t.Errorf("status %d with a busy pool, want 204", got)
		}
	}
}

// Without its database a role is not ready, and it is again as soon as the database is back, on a new connection.
func TestARoleIsNotReadyWithoutItsDatabase(t *testing.T) {
	t.Parallel()
	database := testenv.Database(t)
	cfg := database.App
	between := newLink(t, net.JoinHostPort(cfg.Host, strconv.Itoa(int(cfg.Port))))
	host, port, err := net.SplitHostPort(between.address)
	if err != nil {
		t.Fatal(err)
	}
	number, err := strconv.ParseUint(port, 10, 16)
	if err != nil {
		t.Fatal(err)
	}
	cfg.Host, cfg.Port = host, uint16(number)
	isReady := ready(t, cfg)

	for _, step := range []struct {
		name   string
		change func()
		want   int
	}{
		{"with the database", func() {}, http.StatusNoContent},
		{"without the database", between.cut, http.StatusServiceUnavailable},
		{"still without the database", func() {}, http.StatusServiceUnavailable},
		{"with the database back", func() { between.mend(t) }, http.StatusNoContent},
		// As after a restart of PostgreSQL between two checks: the open connection is gone, the database is not.
		{"after a break nobody noticed", func() { between.cut(); between.mend(t) }, http.StatusNoContent},
	} {
		step.change()
		if got := isReady(); got != step.want {
			t.Errorf("%s: status %d, want %d", step.name, got, step.want)
		}
	}
}
