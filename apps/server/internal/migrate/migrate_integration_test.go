//go:build integration

package migrate_test

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/u-nik/nacho-chat/apps/server/internal/db"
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
