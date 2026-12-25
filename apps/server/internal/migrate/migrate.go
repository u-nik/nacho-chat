// Package migrate brings the database to the schema of this build: first the tables of the application,
// then those of the job queue. It runs under its own database role before any role of the application
// starts. Several pods may start it at once; a lock in the database lets them take turns.
package migrate

import (
	"context"
	"database/sql"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
	"github.com/riverqueue/river/rivermigrate"

	"github.com/u-nik/nacho-chat/apps/server/internal/config"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/migrations"
)

// migrationLock is the advisory lock that makes pods that start together migrate one after the other.
// Every pod runs the migration before its role starts, and neither the migrations of the job queue nor
// the grants tolerate a second run next to them.
const migrationLock int64 = 0x6e6163686f

// turnInterval is how often a pod asks whether the migration of another one has ended.
const turnInterval = 250 * time.Millisecond

func Run(ctx context.Context, cfg config.Database) error {
	connCfg, err := pgx.ParseConfig(db.DSN(cfg, "nacho-migrate"))
	if err != nil {
		// The parse error of pgx can quote the connection string; only the target is safe to report.
		return fmt.Errorf("database configuration for %s is invalid", cfg)
	}
	conn, err := pgx.ConnectConfig(ctx, connCfg)
	if err != nil {
		return fmt.Errorf("connect to %s: %w", cfg, err)
	}
	// The lock belongs to this connection: it is released when the connection ends, also if the pod dies.
	defer func() {
		if err := conn.Close(context.WithoutCancel(ctx)); err != nil {
			slog.WarnContext(ctx, "close migration lock connection", "error", err)
		}
	}()
	if err := waitForTurn(ctx, conn); err != nil {
		return fmt.Errorf("wait for migration lock: %w", err)
	}

	if err := application(ctx, cfg); err != nil {
		return fmt.Errorf("application schema: %w", err)
	}
	if err := jobQueue(ctx, cfg); err != nil {
		return fmt.Errorf("job queue schema: %w", err)
	}
	return nil
}

// waitForTurn takes the migration lock once no other pod holds it, however long the migration of that one takes. It asks
// again and again instead of waiting in pg_advisory_lock: a statement that waits holds a snapshot, an index built
// concurrently waits for every snapshot older than itself, and the two pods would then wait for each other for good.
// PostgreSQL does not see that, because one of the waits is between two connections of the same pod.
func waitForTurn(ctx context.Context, conn *pgx.Conn) error {
	ticker := time.NewTicker(turnInterval)
	defer ticker.Stop()
	for {
		var taken bool
		if err := conn.QueryRow(ctx, "select pg_try_advisory_lock($1)", migrationLock).Scan(&taken); err != nil || taken {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
	}
}

func application(ctx context.Context, cfg config.Database) error {
	conn, err := sql.Open("pgx", db.DSN(cfg, "nacho-migrate"))
	if err != nil {
		return fmt.Errorf("database configuration for %s is invalid", cfg)
	}
	defer func() {
		if err := conn.Close(); err != nil {
			slog.WarnContext(ctx, "close migration connection", "error", err)
		}
	}()

	provider, err := goose.NewProvider(goose.DialectPostgres, conn, migrations.Files)
	if err != nil {
		return err
	}
	results, err := provider.Up(ctx)
	if err != nil {
		return err
	}
	for _, result := range results {
		slog.InfoContext(ctx, "migration applied", "version", result.Source.Version, "durationMs", result.Duration.Milliseconds())
	}
	return nil
}

func jobQueue(ctx context.Context, cfg config.Database) error {
	pool, err := db.Open(ctx, cfg, "nacho-migrate")
	if err != nil {
		return err
	}
	defer pool.Close()

	schema := pgx.Identifier{db.JobSchema}.Sanitize()
	if _, err := pool.Exec(ctx, "create schema if not exists "+schema); err != nil {
		return err
	}
	migrator, err := rivermigrate.New(riverpgxv5.New(pool), &rivermigrate.Config{Schema: db.JobSchema})
	if err != nil {
		return err
	}
	result, err := migrator.Migrate(ctx, rivermigrate.DirectionUp, nil)
	if err != nil {
		return err
	}
	for _, version := range result.Versions {
		slog.InfoContext(ctx, "job queue migration applied", "version", version.Version)
	}
	return grantJobQueue(ctx, pool, schema)
}

// grantJobQueue gives the application role the job queue. Its tables come from the library and change
// with its versions, so the grant covers the schema as a whole and is repeated on every run.
func grantJobQueue(ctx context.Context, pool *pgxpool.Pool, schema string) error {
	role := pgx.Identifier{db.AppRole}.Sanitize()
	for _, statement := range []string{
		"grant usage on schema " + schema + " to " + role,
		"grant select, insert, update, delete on all tables in schema " + schema + " to " + role,
		"grant usage, select on all sequences in schema " + schema + " to " + role,
		"grant execute on all functions in schema " + schema + " to " + role,
	} {
		if _, err := pool.Exec(ctx, statement); err != nil {
			return err
		}
	}
	return nil
}
