// Package db opens the PostgreSQL connection of a role. Queries live in queries/*.sql and are generated
// into dbgen (task server:generate).
package db

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/u-nik/nacho-chat/apps/server/internal/config"
	"github.com/u-nik/nacho-chat/apps/server/internal/tracing"
)

// AppRole is the database login of the three application roles. Migrations run as another role and grant
// this one its rights table by table, by name: the name is fixed, whoever provides PostgreSQL.
const AppRole = "nacho_app"

// JobSchema holds the tables of the job queue, apart from the tables of the application.
const JobSchema = "river"

func quote(value string) string {
	return "'" + strings.NewReplacer(`\`, `\\`, `'`, `\'`).Replace(value) + "'"
}

// DSN renders cfg in the keyword form of libpq, which takes any password without URL escaping. The timeouts belong to
// the connection: PostgreSQL gets them when it is opened, and every transaction on it starts with them.
func DSN(cfg config.Database, applicationName string) string {
	dsn := fmt.Sprintf("host=%s port=%d dbname=%s user=%s password=%s sslmode=%s application_name=%s",
		quote(cfg.Host), cfg.Port, quote(cfg.Name), quote(cfg.User), quote(cfg.Password), quote(cfg.SSLMode),
		quote(applicationName))
	if cfg.Timeouts.Connect > 0 {
		// Whole seconds are all the keyword knows, and 0 is no limit.
		dsn += fmt.Sprintf(" connect_timeout=%d", int64((cfg.Timeouts.Connect+time.Second-1)/time.Second))
	}
	for _, setting := range []struct {
		name  string
		limit time.Duration
	}{
		{"statement_timeout", cfg.Timeouts.Statement},
		{"lock_timeout", cfg.Timeouts.Lock},
		{"idle_in_transaction_session_timeout", cfg.Timeouts.IdleInTransaction},
	} {
		if setting.limit > 0 {
			dsn += fmt.Sprintf(" %s=%d", setting.name, milliseconds(setting.limit))
		}
	}
	return dsn
}

// milliseconds is a limit as PostgreSQL reads it without a unit, and never 0, which would lift it.
func milliseconds(limit time.Duration) int64 {
	return max(1, limit.Milliseconds())
}

// Open gives a role its pool, no larger than cfg allows. watchers see every statement on it as well; the integration
// tests check the order of locks that way (internal/lockorder).
func Open(ctx context.Context, cfg config.Database, applicationName string, watchers ...pgx.QueryTracer) (*pgxpool.Pool, error) {
	poolCfg, err := pgxpool.ParseConfig(DSN(cfg, applicationName))
	if err != nil {
		// The parse error of pgx can quote the connection string; only the target is safe to report.
		return nil, fmt.Errorf("database configuration for %s is invalid", cfg)
	}
	poolCfg.MaxConnIdleTime = 5 * time.Minute
	if cfg.PoolSize > 0 {
		poolCfg.MaxConns = cfg.PoolSize
	}
	// A span for every query of a request or job that is traced, and the time spent waiting for a connection
	// (docs/specification.md 4.4).
	poolCfg.ConnConfig.Tracer = &poolTracer{watchers: append([]pgx.QueryTracer{tracing.Queries{}}, watchers...)}
	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		return nil, fmt.Errorf("open database %s: %w", cfg, err)
	}
	return pool, nil
}

// AllowLonger gives the rest of a transaction another limit for each of its statements than its role has. It is for the
// jobs that take long for a good reason, such as purging a Space: limit is what the job may take as a whole. A role that
// has more time than that, or no limit, keeps it. The limit ends with the transaction, and the ones for locks and idle
// transactions stay.
func AllowLonger(ctx context.Context, tx pgx.Tx, limit time.Duration) error {
	_, err := tx.Exec(ctx, `
		select set_config('statement_timeout', $1::bigint::text, true)
		from (select extract(epoch from current_setting('statement_timeout')::interval) * 1000 as ms) as current
		where current.ms > 0 and current.ms < $1::bigint`, milliseconds(limit))
	if err != nil {
		return fmt.Errorf("set the statement timeout: %w", err)
	}
	return nil
}

// AssertRestrictedRole fails when the connected login is not AppRole or could get around row-level
// security. Tenant separation rests on it: a superuser, a role with BYPASSRLS and the owner of a table all
// see every row, and so does every member of one of them, at once or after SET ROLE. A role must refuse to
// start with any of them.
func AssertRestrictedRole(ctx context.Context, pool *pgxpool.Pool) error {
	return assertRestrictedRole(ctx, pool, AppRole)
}

// assertRestrictedRole takes the expected login so that tests can try every reason for a refusal on a
// login of their own: roles belong to the whole server, and other tests use AppRole at the same time.
func assertRestrictedRole(ctx context.Context, pool *pgxpool.Pool, appRole string) error {
	var login, privileged, owner string
	// session_user, not current_user: a login can be set up to start as another role, and what SET ROLE
	// allows goes by the login. A role is a member of itself, so each subquery covers the login and every
	// role it belongs to.
	err := pool.QueryRow(ctx, `
		select r.rolname,
		       coalesce((
		           select p.rolname from pg_roles p
		           where (p.rolsuper or p.rolbypassrls) and pg_has_role(r.oid, p.oid, 'MEMBER')
		           order by 1 limit 1), ''),
		       coalesce((
		           select pg_get_userbyid(c.relowner)
		           from pg_class c join pg_namespace n on n.oid = c.relnamespace
		           where c.relkind in ('r', 'p')
		             and n.nspname <> 'information_schema' and n.nspname !~ '^pg_'
		             and pg_has_role(r.oid, c.relowner, 'MEMBER')
		           order by 1 limit 1), '')
		from pg_roles r where r.rolname = session_user`).
		Scan(&login, &privileged, &owner)
	if err != nil {
		return fmt.Errorf("check database role: %w", err)
	}
	if login != appRole {
		return fmt.Errorf("database login is %q; the application must connect as %q, the role its rights are granted to", login, appRole)
	}
	if privileged != "" {
		return fmt.Errorf("database login %q is or belongs to %q, a superuser or a role that bypasses row-level security", login, privileged)
	}
	if owner != "" {
		return fmt.Errorf("database login %q is or belongs to %q, which owns tables; row-level security does not bind their owner", login, owner)
	}
	return nil
}
