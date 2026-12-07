//go:build integration

package migrate_test

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/pressly/goose/v3"

	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/migrations"
	"github.com/u-nik/nacho-chat/apps/server/internal/migrate"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

const insufficientPrivilege = "42501"

// Every pod migrates before it starts; on all but the first run there is nothing to do.
func TestRunIsRepeatable(t *testing.T) {
	database := testenv.Database(t)
	for range 2 {
		if err := migrate.Run(context.Background(), database.Migrate); err != nil {
			t.Fatalf("second run: %v", err)
		}
	}
}

func TestPodsThatStartTogetherMigrateOneAfterTheOther(t *testing.T) {
	database := testenv.Database(t)
	failures := make(chan error, 4)
	for range cap(failures) {
		go func() { failures <- migrate.Run(context.Background(), database.Migrate) }()
	}
	for range cap(failures) {
		if err := <-failures; err != nil {
			t.Errorf("concurrent run: %v", err)
		}
	}
}

// Open invitations to addresses that differ only in the case of letters beyond ASCII were two until 00013 compared
// addresses under pg_c_utf8; then they fall together. The migration keeps the newest instead of stopping at the
// unique index on open invitations.
func TestTheCollationOfAddressesKeepsTheNewestOfInvitationsThatFallTogether(t *testing.T) {
	database := testenv.Database(t)
	ctx := context.Background()
	conn, err := sql.Open("pgx", db.DSN(database.Migrate, "nacho-test-migrate"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	provider, err := goose.NewProvider(goose.DialectPostgres, conn, migrations.Files)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.DownTo(ctx, 12); err != nil {
		t.Fatalf("down to 12: %v", err)
	}

	space, owner, older, newer := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	statements := []struct {
		query string
		args  []any
	}{
		{"insert into spaces (id, slug, name) values ($1, 'acme', 'Acme')", []any{space}},
		{"insert into memberships (space_id, id, role, status) values ($1, $2, 'owner', 'active')", []any{space, owner}},
		{`insert into invitations (space_id, id, kind, email, token_hash, created_by, expires_at, created_at)
		  values ($1, $2, 'email', 'JÖRG@example.org', '\x01', $3, now() + interval '7 days', now() - interval '1 hour'),
		         ($1, $4, 'email', 'jörg@example.org', '\x02', $3, now() + interval '7 days', now())`, []any{space, older, owner, newer}},
	}
	for _, statement := range statements {
		if _, err := conn.ExecContext(ctx, statement.query, statement.args...); err != nil {
			t.Fatalf("%s: %v", statement.query, err)
		}
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("up: %v", err)
	}
	var open []uuid.UUID
	rows, err := conn.QueryContext(ctx, "select id from invitations where space_id = $1 and revoked_at is null", space)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			t.Fatal(err)
		}
		open = append(open, id)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if len(open) != 1 || open[0] != newer {
		t.Errorf("open invitations %v, want only the newer %v", open, newer)
	}
}

// The application role gets what the migrations grant it and nothing else.
func TestApplicationRoleRights(t *testing.T) {
	database := testenv.Database(t)
	ctx := context.Background()

	if err := db.AssertRestrictedRole(ctx, database.Pool); err != nil {
		t.Fatalf("the application role must pass the start check: %v", err)
	}
	for _, query := range []string{
		"select count(*) from accounts",
		"select count(*) from sessions",
		"select count(*) from river.river_job",
	} {
		var count int
		if err := database.Pool.QueryRow(ctx, query).Scan(&count); err != nil {
			t.Errorf("%s: %v", query, err)
		}
	}
	for _, statement := range []string{
		"delete from accounts",
		"drop table sessions",
		"create table extra (id int)",
		"alter table accounts add column extra text",
		"select count(*) from goose_db_version",
	} {
		_, err := database.Pool.Exec(ctx, statement)
		var pgErr *pgconn.PgError
		if !errors.As(err, &pgErr) || pgErr.Code != insufficientPrivilege {
			t.Errorf("%s as application role: err = %v, want insufficient privilege", statement, err)
		}
	}
}
