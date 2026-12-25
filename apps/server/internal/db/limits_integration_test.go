//go:build integration

package db_test

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/u-nik/nacho-chat/apps/server/internal/config"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

// A pool opens as many connections as its role may have, and each starts with the timeouts of the role.
func TestOpenLimitsThePoolAndItsConnections(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testenv.Database(t, func(cfg *config.Database) {
		cfg.PoolSize = 3
		cfg.Timeouts = config.DatabaseTimeouts{
			Connect: 5 * time.Second, Statement: 15 * time.Second, Lock: 2500 * time.Millisecond, IdleInTransaction: 30 * time.Second,
		}
	})
	if got := database.Pool.Stat().MaxConns(); got != 3 {
		t.Errorf("the pool opens %d connections, want 3", got)
	}
	if got := database.Pool.Config().ConnConfig.ConnectTimeout; got != 5*time.Second {
		t.Errorf("connect timeout = %v, want 5s", got)
	}
	for setting, want := range map[string]string{
		"statement_timeout": "15s", "lock_timeout": "2500ms", "idle_in_transaction_session_timeout": "30s",
	} {
		var got string
		if err := database.Pool.QueryRow(ctx, "show "+setting).Scan(&got); err != nil || got != want {
			t.Errorf("%s = %q (%v), want %q", setting, got, err, want)
		}
	}
	// Without limits in the configuration, the server decides.
	var got string
	if err := testenv.Database(t).Pool.QueryRow(ctx, "show statement_timeout").Scan(&got); err != nil || got != "0" {
		t.Errorf("statement_timeout without a limit = %q (%v), want 0", got, err)
	}
}

// AllowLonger reaches as far as its transaction, whether that is committed or taken back.
func TestAllowLongerEndsWithItsTransaction(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testenv.Database(t, func(cfg *config.Database) {
		cfg.PoolSize = 1
		cfg.Timeouts.Statement = 300 * time.Millisecond
	})
	const slow = "select pg_sleep(0.6)"
	brokenOff := func(err error) bool {
		var refused *pgconn.PgError
		return errors.As(err, &refused) && refused.Code == "57014"
	}
	for _, end := range []string{"commit", "rollback"} {
		tx, err := database.Pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.AllowLonger(ctx, tx, 10*time.Second); err != nil {
			t.Fatal(err)
		}
		if _, err := tx.Exec(ctx, slow); err != nil {
			t.Errorf("a slow statement with a limit of its own: %v", err)
		}
		if _, err := tx.Exec(ctx, end); err != nil {
			t.Fatal(err)
		}
		_ = tx.Rollback(ctx)
		if _, err := database.Pool.Exec(ctx, slow); !brokenOff(err) {
			t.Errorf("a slow statement after the %s: %v, want it broken off", end, err)
		}
	}
}

// An installation that gives a role more time than a job asks for must not lose it there.
func TestAllowLongerNeverShortensTheLimit(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	for _, tc := range []struct {
		role time.Duration
		want string
	}{
		{0, "0"}, {15 * time.Second, "1min"}, {1500 * time.Millisecond, "1min"}, {time.Minute, "1min"},
		{2 * time.Minute, "2min"}, {time.Hour, "1h"},
	} {
		database := testenv.Database(t, func(cfg *config.Database) { cfg.Timeouts.Statement = tc.role })
		tx, err := database.Pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.AllowLonger(ctx, tx, time.Minute); err != nil {
			t.Fatal(err)
		}
		var got string
		if err := tx.QueryRow(ctx, "show statement_timeout").Scan(&got); err != nil || got != tc.want {
			t.Errorf("a minute for a role with a limit of %v: %q (%v), want %q", tc.role, got, err, tc.want)
		}
		_ = tx.Rollback(ctx)
	}
}

// A database that has no connection left still answers, and a pod that left the Service now would help nobody. The role
// belongs to this test alone, as roles belong to the whole server.
func TestAProbeTakesAFullDatabaseForReachable(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testenv.Database(t)
	admin := testenv.Admin(t)
	superuser, err := db.Open(ctx, admin, "nacho-test")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(superuser.Close)
	suffix := make([]byte, 8)
	if _, err := rand.Read(suffix); err != nil {
		t.Fatal(err)
	}
	cfg := database.App
	cfg.User = "nacho_test_full_" + hex.EncodeToString(suffix)
	role := pgx.Identifier{cfg.User}.Sanitize()
	if _, err := superuser.Exec(ctx, "create role "+role+" login connection limit 0 password '"+cfg.Password+"'"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = superuser.Exec(context.Background(), "drop role "+role) })

	ping := func(cfg config.Database) error {
		t.Helper()
		probe, err := db.NewProbe(cfg, "nacho-test-ready")
		if err != nil {
			t.Fatal(err)
		}
		defer probe.Close(ctx)
		return probe.Ping(ctx)
	}
	if err := ping(cfg); err != nil {
		t.Errorf("a login without a connection left: %v, want the database taken for reachable", err)
	}
	// Any other refusal is one: with a wrong password the role cannot work.
	cfg = database.App
	cfg.Password = "wrong"
	if err := ping(cfg); err == nil {
		t.Error("a wrong password passed as reachable")
	}
}

// Whoever waits for the connection of the probe gives up with the context, as the readiness check needs it.
func TestAProbeWaitsNoLongerThanItsContext(t *testing.T) {
	t.Parallel()
	probe, err := db.NewProbe(testenv.Database(t).App, "nacho-test-ready")
	if err != nil {
		t.Fatal(err)
	}
	free := probe.Occupy()
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if err := probe.Ping(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("Ping while another holds the connection: %v, want the end of the context", err)
	}
	free()
	if err := probe.Ping(context.Background()); err != nil {
		t.Errorf("Ping afterwards: %v", err)
	}
	probe.Close(context.Background())
}
