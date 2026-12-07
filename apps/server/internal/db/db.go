// Package db opens the PostgreSQL connection of a role. Queries live in queries/*.sql and are generated
// into dbgen (task server:generate).
package db

import (
	"context"
	"fmt"
	"strings"
	"time"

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

// DSN renders cfg in the keyword form of libpq, which takes any password without URL escaping.
func DSN(cfg config.Database, applicationName string) string {
	return fmt.Sprintf("host=%s port=%d dbname=%s user=%s password=%s sslmode=%s application_name=%s",
		quote(cfg.Host), cfg.Port, quote(cfg.Name), quote(cfg.User), quote(cfg.Password), quote(cfg.SSLMode),
		quote(applicationName))
}

func Open(ctx context.Context, cfg config.Database, applicationName string) (*pgxpool.Pool, error) {
	poolCfg, err := pgxpool.ParseConfig(DSN(cfg, applicationName))
	if err != nil {
		// The parse error of pgx can quote the connection string; only the target is safe to report.
		return nil, fmt.Errorf("database configuration for %s is invalid", cfg)
	}
	poolCfg.MaxConnIdleTime = 5 * time.Minute
	// A span for every query of a request or job that is traced (docs/spezifikation.md 4.4).
	poolCfg.ConnConfig.Tracer = tracing.Queries{}
	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		return nil, fmt.Errorf("open database %s: %w", cfg, err)
	}
	return pool, nil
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
