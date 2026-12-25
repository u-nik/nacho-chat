//go:build integration

package db_test

import (
	"context"
	"slices"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/config"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
	"github.com/u-nik/nacho-chat/apps/server/internal/tracing"
	"github.com/u-nik/nacho-chat/apps/server/internal/tracing/tracingtest"
)

// Tenant separation will rest on row-level security; a role must refuse to start with a login that
// bypasses it. That is a superuser, and it is the owner of the tables, whom policies do not bind.
func TestAssertRestrictedRoleAcceptsOnlyTheApplicationRole(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testenv.Database(t)

	if err := db.AssertRestrictedRole(ctx, database.Pool); err != nil {
		t.Errorf("the application role was refused: %v", err)
	}
	for name, cfg := range map[string]config.Database{"superuser": testenv.Admin(t), "owner of the tables": database.Migrate} {
		pool, err := db.Open(ctx, cfg, "nacho-test")
		if err != nil {
			t.Fatal(err)
		}
		if err := db.AssertRestrictedRole(ctx, pool); err == nil {
			t.Errorf("the %s passed the start check", name)
		}
		pool.Close()
	}
}

// Every way around row-level security is refused on its own: by name, by the attributes of the login, by
// owning a table, and by belonging to a role that has one of these. PostgreSQL treats a member of the
// owner like the owner, so with `grant nacho_migrate to nacho_app` the right name is on the login and every
// policy is void. All roles here belong to this test alone, because roles belong to the whole server and
// other packages use the application role at the same time.
func TestAssertRestrictedRoleRefusesEveryWayAroundRowLevelSecurity(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testenv.Database(t)

	admin := testenv.Admin(t)
	admin.Name = database.App.Name
	superuser, err := db.Open(ctx, admin, "nacho-test")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(superuser.Close)
	exec := func(statement string) {
		t.Helper()
		if _, err := superuser.Exec(ctx, statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	name := func(prefix string) string { return prefix + "_" + database.App.Name }
	role := func(prefix string) string { return pgx.Identifier{name(prefix)}.Sanitize() }
	login, owner, root, bypass, front := role("login"), role("owner"), role("root"), role("bypass"), role("front")
	// Runs after the pool of the login is closed and before the database of the test is dropped.
	t.Cleanup(func() {
		statements := []string{"drop table if exists owned_elsewhere"}
		for _, name := range []string{login, owner, root, bypass, front} {
			statements = append(statements, "drop role if exists "+name)
		}
		for _, statement := range statements {
			if _, err := superuser.Exec(context.Background(), statement); err != nil {
				t.Errorf("%s: %v", statement, err)
			}
		}
	})
	// The password exists only in the throwaway server of the test run.
	const password = "nacho-test"
	exec("create role " + login + " login password '" + password + "'")
	exec("create role " + owner)
	exec("create role " + root + " superuser")
	exec("create role " + bypass + " bypassrls")
	exec("create role " + front)
	exec("create table owned_elsewhere (id int)")
	exec("alter table owned_elsewhere owner to " + owner)

	cfg := database.App
	cfg.User, cfg.Password = name("login"), password
	pool, err := db.Open(ctx, cfg, "nacho-test")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)

	if err := db.AssertRestricted(ctx, pool, name("login")); err != nil {
		t.Fatalf("a login without any way around row-level security was refused: %v", err)
	}
	if err := db.AssertRestrictedRole(ctx, pool); err == nil {
		t.Error("a login that is not the application role passed the start check")
	}

	cases := []struct{ name, apply, undo string }{
		{"superuser", "alter role " + login + " superuser", "alter role " + login + " nosuperuser"},
		{"bypasses row-level security", "alter role " + login + " bypassrls", "alter role " + login + " nobypassrls"},
		{"member of a superuser", "grant " + root + " to " + login, "revoke " + root + " from " + login},
		{"member of a superuser, on demand", "grant " + root + " to " + login + " with inherit false", "revoke " + root + " from " + login},
		{"member of a role that bypasses", "grant " + bypass + " to " + login, "revoke " + bypass + " from " + login},
		{"member of a role that bypasses, on demand", "grant " + bypass + " to " + login + " with inherit false", "revoke " + bypass + " from " + login},
		{"owner of a table", "alter table owned_elsewhere owner to " + login, "alter table owned_elsewhere owner to " + owner},
		{"member of the owner", "grant " + owner + " to " + login, "revoke " + owner + " from " + login},
		{"member of the owner, on demand", "grant " + owner + " to " + login + " with inherit false", "revoke " + owner + " from " + login},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			exec(tc.apply)
			if err := db.AssertRestricted(ctx, pool, name("login")); err == nil {
				t.Error("the login passed the start check")
			}
			exec(tc.undo)
			if err := db.AssertRestricted(ctx, pool, name("login")); err != nil {
				t.Errorf("the login was refused after the way around was closed again: %v", err)
			}
		})
	}

	// A login can be set up to start every session as another role. The session then looks like that
	// role, but SET ROLE still goes by the login: the check has to judge the login.
	t.Run("another login that starts as the expected role", func(t *testing.T) {
		exec("grant " + front + ", " + owner + " to " + login)
		exec("alter role " + login + " set role = " + front)
		defer func() {
			exec("alter role " + login + " reset role")
			exec("revoke " + front + ", " + owner + " from " + login)
		}()
		// The setting applies to new sessions.
		fronted, err := db.Open(ctx, cfg, "nacho-test")
		if err != nil {
			t.Fatal(err)
		}
		defer fronted.Close()
		var current string
		if err := fronted.QueryRow(ctx, "select current_user").Scan(&current); err != nil || current != name("front") {
			t.Fatalf("the session runs as %q (%v), want %q: the case is not set up", current, err, name("front"))
		}
		if err := db.AssertRestricted(ctx, fronted, name("front")); err == nil {
			t.Error("a login that belongs to the owner passed the start check behind the role it starts as")
		}
	})
}

func TestDSNQuotesEveryValue(t *testing.T) {
	t.Parallel()
	cfg := testenv.Admin(t)
	cfg.Password = `wrong' host=elsewhere \`
	pool, err := db.Open(context.Background(), cfg, "nacho'test")
	if err != nil {
		t.Fatalf("a password with quotes and backslashes must not break the connection string: %v", err)
	}
	defer pool.Close()
	// The password is wrong, so the server refuses; what matters is that it is asked at the same address.
	if got := pool.Config().ConnConfig.Host; got != cfg.Host {
		t.Fatalf("host = %q: the password leaked into another keyword", got)
	}
}

// A pool from Open gives the queries of a traced request a span each, named after the query of sqlc.
func TestOpenTracesTheQueriesOfATrace(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	recorder := tracingtest.Record(t)
	database := testenv.Database(t)
	pool, err := db.Open(ctx, database.App, "nacho-test")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	if _, err := pool.Exec(ctx, "select 1"); err != nil {
		t.Fatal(err)
	}
	traced, span := tracing.Tracer().Start(ctx, "request")
	if _, err := pool.Exec(traced, "-- name: CountAccounts :one\nselect count(*) from accounts"); err != nil {
		t.Fatal(err)
	}
	span.End()

	var names []string
	for _, ended := range recorder.Ended() {
		names = append(names, ended.Name())
	}
	if !slices.Equal(names, []string{"CountAccounts", "request"}) {
		t.Errorf("spans = %v, want the query of the trace and the trace", names)
	}
}
