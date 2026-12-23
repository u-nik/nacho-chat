package db

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/u-nik/nacho-chat/apps/server/internal/config"
)

// The time adds up over everyone who waits, also over those who have not got a connection yet: in a pool that is stuck
// nobody else is left.
func TestWaitsCountWhoStillWaits(t *testing.T) {
	start := time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)
	at := func(seconds int) time.Time { return start.Add(time.Duration(seconds) * time.Second) }
	var waited waits
	for _, step := range []struct {
		at, change int
		want       time.Duration
	}{
		{0, 1, 0},
		{10, 1, 10 * time.Second},
		// Two wait for five seconds.
		{15, -1, 20 * time.Second},
		// The clock was read before the lock was held: that time has been counted.
		{14, 0, 20 * time.Second},
		{20, -1, 25 * time.Second},
		{60, 0, 25 * time.Second},
	} {
		waited.change(at(step.at), step.change)
		if got := waited.sum(at(step.at)); got != step.want {
			t.Errorf("after %d s: %v waited, want %v", step.at, got, step.want)
		}
	}
}

// A pool that reaches no server: nobody gets a connection, and the metrics say so.
func TestPoolMetricsDescribeThePool(t *testing.T) {
	pool, err := Open(context.Background(), config.Database{
		Host: "127.0.0.1", Port: 1, Name: "nacho", User: "nacho_app", Password: "none", SSLMode: "disable", PoolSize: 7,
	}, "nacho-test")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if err := pool.Ping(context.Background()); err == nil {
		t.Fatal("something answers at port 1")
	}
	metrics := PoolMetrics(pool, "api")
	if err := testutil.CollectAndCompare(metrics, strings.NewReader(`
# HELP nacho_db_connections Connections in the pool of the role: in_use, those being opened included, or idle.
# TYPE nacho_db_connections gauge
nacho_db_connections{role="api",state="idle"} 0
nacho_db_connections{role="api",state="in_use"} 0
# HELP nacho_db_connections_max Connections that the pool of the role opens at most.
# TYPE nacho_db_connections_max gauge
nacho_db_connections_max{role="api"} 7
`), "nacho_db_connections", "nacho_db_connections_max"); err != nil {
		t.Error(err)
	}
	if problems, err := testutil.CollectAndLint(metrics); err != nil || len(problems) > 0 {
		t.Errorf("lint: %v, %v", problems, err)
	}
	if n := testutil.CollectAndCount(metrics, "nacho_db_connection_wait_seconds_total"); n != 1 {
		t.Errorf("%d values for the time waited, want 1", n)
	}
}

// The limits travel in the connection string, in milliseconds, and none is never written as 0 by accident.
func TestDSNCarriesTheTimeouts(t *testing.T) {
	cfg := config.Database{Host: "db", Port: 5432, Name: "nacho", User: "nacho_app", Password: "secret", SSLMode: "require"}
	if dsn := DSN(cfg, "nacho-test"); strings.Contains(dsn, "timeout") {
		t.Errorf("without limits: %q", dsn)
	}
	cfg.Timeouts = config.DatabaseTimeouts{
		Connect: 1500 * time.Millisecond, Statement: 15 * time.Second, Lock: time.Microsecond, IdleInTransaction: time.Minute,
	}
	dsn := DSN(cfg, "nacho-test")
	for _, want := range []string{" connect_timeout=2", " statement_timeout=15000", " lock_timeout=1", " idle_in_transaction_session_timeout=60000"} {
		if !strings.Contains(dsn, want) {
			t.Errorf("%q lacks %q", dsn, want)
		}
	}
}
