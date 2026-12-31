//go:build integration

package migrate_test

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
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
	t.Parallel()
	database := testenv.Database(t)
	for range 2 {
		if err := migrate.Run(context.Background(), database.Migrate); err != nil {
			t.Fatalf("second run: %v", err)
		}
	}
}

func TestPodsThatStartTogetherMigrateOneAfterTheOther(t *testing.T) {
	t.Parallel()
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

// A migration does not wait long for a table the application uses, since whoever wants the table next waits behind it;
// the pod starts over and tries again. Waiting for the migration of another pod holds up nobody and has no limit.
func TestAMigrationWaitsForAnotherPodButNotForATable(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testenv.Database(t)
	cfg := database.Migrate
	cfg.Timeouts.Lock = 300 * time.Millisecond
	owner := database.Owner(t)
	exec := func(statement string) {
		t.Helper()
		if _, err := owner.Exec(ctx, statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}

	exec("begin")
	exec("lock table goose_db_version in access exclusive mode")
	var refused *pgconn.PgError
	if err := migrate.Run(ctx, cfg); !errors.As(err, &refused) || refused.Code != "55P03" {
		t.Errorf("behind a locked table: %v, want the end of the wait for the lock", err)
	}
	exec("rollback")

	exec(fmt.Sprintf("select pg_advisory_lock(%d)", migrate.Lock))
	done := make(chan error, 1)
	go func() { done <- migrate.Run(ctx, cfg) }()
	select {
	case err := <-done:
		t.Fatalf("the migration did not wait for that of another pod: %v", err)
	case <-time.After(3 * cfg.Timeouts.Lock):
	}
	exec(fmt.Sprintf("select pg_advisory_unlock(%d)", migrate.Lock))
	if err := <-done; err != nil {
		t.Errorf("after the migration of the other pod: %v", err)
	}
}

// Open invitations to addresses that differ only in the case of letters beyond ASCII were two until 00013 compared
// addresses under pg_c_utf8; then they fall together. The migration keeps the newest instead of stopping at the
// unique index on open invitations.
func TestTheCollationOfAddressesKeepsTheNewestOfInvitationsThatFallTogether(t *testing.T) {
	t.Parallel()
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

// Migration 00018 commits statement by statement, so that it never holds both of its tables at once. A pod that
// dies halfway leaves no version behind; the next one runs every statement again, and each must take that.
func TestTheMigrationOfReactionKeysRunsAgainAfterAnInterruption(t *testing.T) {
	t.Parallel()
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
	if _, err := provider.DownTo(ctx, 17); err != nil {
		t.Fatalf("down to 17: %v", err)
	}
	// As far as the first statements got before the pod died: the function and the column exist, the rest does not,
	// and no version says the migration ran.
	for _, statement := range []string{
		`create function nacho_emoji_key(emoji text) returns text language sql immutable
		 as $$ select translate(emoji, U&'\FE0E\FE0F', '') $$`,
		"alter table reactions add column emoji_key text",
	} {
		if _, err := conn.ExecContext(ctx, statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	if _, err := provider.UpTo(ctx, 18); err != nil {
		t.Fatalf("up after an interruption: %v", err)
	}
	// Once more from the top, as if the version had not been written either.
	if _, err := conn.ExecContext(ctx, "delete from goose_db_version where version_id = 18"); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 18); err != nil {
		t.Fatalf("up after the version went missing: %v", err)
	}
	// In the end the function that reads across all Spaces is not open to everyone.
	var public bool
	if err := conn.QueryRowContext(ctx, "select has_function_privilege('public', 'nacho_spaces_with_unkeyed_reactions(integer)', 'execute')").Scan(&public); err != nil {
		t.Fatal(err)
	}
	if public {
		t.Error("everyone may call nacho_spaces_with_unkeyed_reactions")
	}
	var policies, columns int
	if err := conn.QueryRowContext(ctx, "select count(*) from pg_policies where tablename = 'reactions' and policyname = 'reactions_update'").Scan(&policies); err != nil {
		t.Fatal(err)
	}
	if err := conn.QueryRowContext(ctx, `select count(*) from information_schema.columns
		where (table_name, column_name) in (('reactions', 'emoji_key'), ('accounts', 'emoji_skin_tone'))`).Scan(&columns); err != nil {
		t.Fatal(err)
	}
	if policies != 1 || columns != 2 {
		t.Errorf("after running again: %d update policies, %d of the two columns", policies, columns)
	}
	// Down and up again work as well.
	if _, err := provider.DownTo(ctx, 17); err != nil {
		t.Fatalf("down to 17 again: %v", err)
	}
	if _, err := provider.UpTo(ctx, 18); err != nil {
		t.Fatalf("up again: %v", err)
	}
}

// 00065 commits statement by statement, and the indexes of 00066 are built concurrently: a pod that dies halfway leaves
// a part of the schema or an invalid index behind, and the next one goes on from there. Pods that start together do so
// one after the other, although the build waits for every transaction older than itself.
func TestTheMigrationOfTheSpaceRemovalRunsAgainAfterAnInterruption(t *testing.T) {
	t.Parallel()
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
	if _, err := provider.DownTo(ctx, 64); err != nil {
		t.Fatalf("down to 64: %v", err)
	}
	const indexes = `from pg_index where indexrelid::regclass::text in ('files_message_reference_idx',
		'files_conversation_reference_idx', 'scheduled_messages_thread_root_idx', 'reactions_member_idx')`
	valid := func() (n int) {
		t.Helper()
		if err := conn.QueryRowContext(ctx, "select count(*) "+indexes+" and indisvalid").Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if n := valid(); n != 0 {
		t.Fatalf("%d of the four indexes are left after the way down", n)
	}

	// As far as a pod got that died while it built one of them: a build gives up on a lock it does not get in time
	// and leaves the index behind, as a connection that ends does.
	owner := database.Owner(t)
	for _, statement := range []string{
		"alter table spaces add column purge_started_at timestamptz",
		"create index files_message_reference_idx on files (space_id, message_id) where message_id is not null",
		"set lock_timeout = '200ms'",
	} {
		if _, err := owner.Exec(ctx, statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	blocker, err := conn.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := blocker.ExecContext(ctx, "lock table scheduled_messages in row exclusive mode"); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Exec(ctx, "create index concurrently scheduled_messages_thread_root_idx on scheduled_messages (space_id, thread_root_id) where thread_root_id is not null"); err == nil {
		t.Fatal("the build did not break off")
	}
	if err := blocker.Rollback(); err != nil {
		t.Fatal(err)
	}
	if n := valid(); n != 1 {
		t.Fatalf("%d valid indexes after the interruption, want the first alone", n)
	}

	failures := make(chan error, 3)
	for range cap(failures) {
		go func() { failures <- migrate.Run(ctx, database.Migrate) }()
	}
	for range cap(failures) {
		if err := <-failures; err != nil {
			t.Errorf("migration of several pods after an interruption: %v", err)
		}
	}
	if n := valid(); n != 4 {
		t.Errorf("%d of the four indexes are valid", n)
	}
	// Later migrations do not run twice, and take no part in what follows.
	if _, err := provider.DownTo(ctx, 66); err != nil {
		t.Fatalf("down to 66: %v", err)
	}
	// Once more from the top, as if the versions had not been written, and down and up again.
	if _, err := conn.ExecContext(ctx, "delete from goose_db_version where version_id >= 65"); err != nil {
		t.Fatal(err)
	}
	if err := migrate.Run(ctx, database.Migrate); err != nil {
		t.Fatalf("up after the versions went missing: %v", err)
	}
	if _, err := provider.DownTo(ctx, 66); err != nil {
		t.Fatalf("down to 66 again: %v", err)
	}
	// Down as well: one that breaks off after its last statement starts over.
	for _, version := range []int64{66, 65} {
		if _, err := provider.ApplyVersion(ctx, version, false); err != nil {
			t.Fatalf("down from %d: %v", version, err)
		}
		if _, err := conn.ExecContext(ctx, "insert into goose_db_version (version_id, is_applied) values ($1, true)", version); err != nil {
			t.Fatal(err)
		}
		if _, err := provider.ApplyVersion(ctx, version, false); err != nil {
			t.Fatalf("down from %d a second time: %v", version, err)
		}
	}
	if err := migrate.Run(ctx, database.Migrate); err != nil {
		t.Fatalf("up after the way down: %v", err)
	}
	if _, err := provider.DownTo(ctx, 64); err != nil {
		t.Fatalf("down again: %v", err)
	}
	if err := migrate.Run(ctx, database.Migrate); err != nil {
		t.Fatalf("up again: %v", err)
	}
	for _, function := range []string{"nacho_spaces_due_for_purge(uuid, integer)", "nacho_space_purge_delay()"} {
		var public bool
		if err := conn.QueryRowContext(ctx, "select has_function_privilege('public', $1, 'execute')", function).Scan(&public); err != nil {
			t.Fatal(err)
		}
		if public {
			t.Errorf("everyone may call %s", function)
		}
	}
}

// A pod of the release before 00066 waits for the migration lock in the database. The build of an index waits for it in
// turn, while the pod that builds holds the lock: that one gives up after a while, the other gets on, and the next
// attempt goes through. That one goes on with the indexes and does not lock spaces again, which something reads for long.
func TestABuildOfAnIndexGivesWayToAPodOfThePreviousRelease(t *testing.T) {
	t.Parallel()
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
	if _, err := provider.DownTo(ctx, 64); err != nil {
		t.Fatalf("down to 64: %v", err)
	}
	// The migration gets as far as the builds and stays there, behind a transaction that has written to the table.
	owner := database.Owner(t)
	exec := func(conn *pgx.Conn, statement string) {
		t.Helper()
		if _, err := conn.Exec(ctx, statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	exec(owner, "begin")
	exec(owner, "lock table files in row exclusive mode")
	cfg := database.Migrate
	cfg.Timeouts.Lock = 200 * time.Millisecond
	first := make(chan error, 1)
	go func() { first <- migrate.Run(ctx, cfg) }()
	watcher := database.Owner(t)
	waitFor := func(what, lock string) {
		t.Helper()
		for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(20 * time.Millisecond) {
			var there bool
			// Of this database alone: tests of other packages wait for locks on the same server.
			if err := watcher.QueryRow(ctx, `select count(*) > 0 from pg_locks where not granted and locktype = $1
				and pid in (select pid from pg_stat_activity where datname = current_database())`, lock).Scan(&there); err != nil {
				t.Fatal(err)
			}
			if there {
				return
			}
			if time.Now().After(deadline) {
				t.Fatalf("timed out waiting for %s", what)
			}
		}
	}
	waitFor("the build", "virtualxid")
	old := make(chan error, 1)
	previous := database.Owner(t)
	go func() {
		_, err := previous.Exec(ctx, fmt.Sprintf("select pg_advisory_lock(%d)", migrate.Lock))
		old <- err
	}()
	waitFor("the pod of the previous release", "advisory")
	exec(owner, "rollback")

	var gaveUp *pgconn.PgError
	if err := <-first; !errors.As(err, &gaveUp) || gaveUp.Code != "55P03" {
		t.Errorf("the pod that builds: %v, want the end of its wait", err)
	}
	if err := <-old; err != nil {
		t.Fatalf("the pod of the previous release: %v", err)
	}
	exec(previous, fmt.Sprintf("select pg_advisory_unlock(%d)", migrate.Lock))
	exec(owner, "begin")
	exec(owner, "lock table spaces in access share mode")
	impatient, err := sql.Open("pgx", db.DSN(cfg, "nacho-test-migrate"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = impatient.Close() })
	next, err := goose.NewProvider(goose.DialectPostgres, impatient, migrations.Files)
	if err != nil {
		t.Fatal(err)
	}
	// Up to the indexes: a later migration may have to lock spaces for a reason of its own.
	if _, err := next.UpTo(ctx, 66); err != nil {
		t.Errorf("the next attempt: %v", err)
	}
	exec(owner, "rollback")
	if err := migrate.Run(ctx, cfg); err != nil {
		t.Errorf("the migrations behind it: %v", err)
	}
}

// The builds of 00066, 00069, 00072, 00079, 00081, 00088, 00090 and 00098 end their wait whatever the connection comes with. A
// PgBouncer in between may drop the limit the pod asks for (the documentation, "Production on Kubernetes"), and 0 would let two
// pods wait for each other for good.
func TestABuildOfAnIndexNeverWaitsWithoutALimit(t *testing.T) {
	t.Parallel()
	var limit string
	for _, name := range []string{"00066_space_purge_indexes.sql", "00069_replies_in_conversation_index.sql", "00072_reminder_notifications.sql", "00079_activity_indexes.sql", "00081_files_of_conversation.sql", "00088_search_links_index.sql", "00090_retention_indexes.sql", "00098_account_domain_index.sql"} {
		file, err := migrations.Files.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		found := regexp.MustCompile(`(?m)^select set_config\('lock_timeout'.*;$`).FindString(string(file))
		if found == "" {
			t.Fatalf("%s sets no limit", name)
		}
		if limit != "" && found != limit {
			t.Fatalf("%s sets another limit: %s", name, found)
		}
		limit = found
	}
	ctx := context.Background()
	conn := testenv.Database(t).Owner(t)
	for before, want := range map[string]string{"0": "1min", "3s": "1min", "200ms": "4s", "1min": "20min"} {
		if _, err := conn.Exec(ctx, "select set_config('lock_timeout', $1, false)", before); err != nil {
			t.Fatal(err)
		}
		if _, err := conn.Exec(ctx, limit); err != nil {
			t.Fatalf("limit after %s: %v", before, err)
		}
		var got string
		if err := conn.QueryRow(ctx, "show lock_timeout").Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Errorf("a build waits %s where the connection waits %s, want %s", got, before, want)
		}
	}
}

// What must not be seen half done goes to PostgreSQL as one statement, which it runs as one implicit transaction:
// the function that reads across all Spaces with the revoke that closes it, and the update policy with its grant.
func TestTheMigrationOfReactionKeysSendsWhatBelongsTogetherAtOnce(t *testing.T) {
	t.Parallel()
	database := testenv.Database(t)
	ctx := context.Background()
	conn, err := sql.Open("pgx", db.DSN(database.Migrate, "nacho-test-migrate"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	var sent []string
	logger := slog.New(statementRecorder{sent: &sent})
	provider, err := goose.NewProvider(goose.DialectPostgres, conn, migrations.Files, goose.WithVerbose(true), goose.WithSlog(logger))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.DownTo(ctx, 17); err != nil {
		t.Fatalf("down to 17: %v", err)
	}
	sent = nil
	if _, err := provider.UpTo(ctx, 18); err != nil {
		t.Fatalf("up to 18: %v", err)
	}
	together := func(parts ...string) bool {
		for _, statement := range sent {
			all := true
			for _, part := range parts {
				all = all && strings.Contains(statement, part)
			}
			if all {
				return true
			}
		}
		return false
	}
	if !together("create or replace function nacho_spaces_with_unkeyed_reactions", "revoke all on function nacho_spaces_with_unkeyed_reactions", "grant execute on function nacho_spaces_with_unkeyed_reactions") {
		t.Errorf("the function that reads across all Spaces goes out apart from its revoke: %q", sent)
	}
	if !together("drop policy if exists reactions_update", "create policy reactions_update", "grant update (emoji, emoji_key)") {
		t.Errorf("the update policy goes out apart from its grant: %q", sent)
	}
	if together("alter table reactions", "alter table accounts") {
		t.Errorf("reactions and accounts change in one statement: %q", sent)
	}
}

// statementRecorder keeps every statement goose reports it sends.
type statementRecorder struct{ sent *[]string }

func (statementRecorder) Enabled(context.Context, slog.Level) bool { return true }

func (r statementRecorder) Handle(_ context.Context, record slog.Record) error {
	record.Attrs(func(attr slog.Attr) bool {
		if attr.Key == "statement" {
			*r.sent = append(*r.sent, attr.Value.String())
		}
		return true
	})
	return nil
}

func (r statementRecorder) WithAttrs([]slog.Attr) slog.Handler { return r }

func (r statementRecorder) WithGroup(string) slog.Handler { return r }

// A request of the previous release that reads the tables a migration changes in the other order does not deadlock with
// it: the migration holds neither while it waits for the other. Neither does one that writes them.
func TestAMigrationOfTwoTablesWaitsForARequestWithoutADeadlock(t *testing.T) {
	t.Parallel()
	for _, test := range []struct {
		version        int64
		held, awaiting string
		// Reading conflicts with little that a migration does; a foreign key and a trigger wait only for who writes.
		mode string
	}{
		// A page of the history.
		{18, "accounts", "reactions", "access share"},
		// The invitations offered to an account.
		{58, "invitations", "memberships", "access share"},
		// A new name of an account, which the Spaces of the account hear of.
		{100, "accounts", "memberships", "access share"},
		// Somebody who sends a message, and the jobs that write entries of the search index.
		{109, "messages", "message_search", "row exclusive"},
		{109, "message_search", "messages", "row exclusive"},
	} {
		t.Run(fmt.Sprintf("%05d after %s", test.version, test.held), func(t *testing.T) {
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
			if _, err := provider.DownTo(ctx, test.version-1); err != nil {
				t.Fatalf("down to %d: %v", test.version-1, err)
			}
			request, err := conn.BeginTx(ctx, nil)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = request.Rollback() })
			if _, err := request.ExecContext(ctx, fmt.Sprintf("lock table %s in %s mode", test.held, test.mode)); err != nil {
				t.Fatal(err)
			}
			migrated := make(chan error, 1)
			go func() {
				_, err := provider.UpTo(ctx, test.version)
				migrated <- err
			}()
			// The migration has come as far as the table the request holds, and waits for it.
			deadline := time.Now().Add(20 * time.Second)
			for {
				var waiting int
				if err := conn.QueryRowContext(ctx, `select count(*) from pg_locks where relation = $1::text::regclass and not granted
					and database = (select oid from pg_database where datname = current_database())`, test.held).Scan(&waiting); err != nil {
					t.Fatal(err)
				}
				if waiting > 0 {
					break
				}
				if time.Now().After(deadline) {
					t.Fatalf("the migration never waited for %s", test.held)
				}
				time.Sleep(20 * time.Millisecond)
			}
			// The request goes on to the other table, which the migration has already let go of.
			if _, err := request.ExecContext(ctx, fmt.Sprintf("lock table %s in %s mode", test.awaiting, test.mode)); err != nil {
				t.Fatalf("the request after the migration took %s: %v", test.awaiting, err)
			}
			if err := request.Commit(); err != nil {
				t.Fatal(err)
			}
			if err := <-migrated; err != nil {
				t.Fatalf("migration: %v", err)
			}
		})
	}
}

// Migration 00058 commits statement by statement as well: a pod that dies halfway leaves no version behind, and the next
// one runs every statement again. What the first one noted stays, what a pod of the previous release did since is added.
func TestTheMigrationOfEndsRunsAgainAfterAnInterruption(t *testing.T) {
	t.Parallel()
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
	if _, err := provider.DownTo(ctx, 57); err != nil {
		t.Fatalf("down to 57: %v", err)
	}
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := conn.ExecContext(ctx, statement, args...); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	space, noted, later := uuid.New(), uuid.New(), uuid.New()
	exec("insert into spaces (id, slug, name) values ($1, 'acme', 'Acme')", space)
	exec("insert into memberships (space_id, id, role, status, kind, updated_at) values ($1, $2, 'member', 'removed', 'person', now() - interval '3 days')", space, noted)
	// As far as the pod got before it died, and what a pod of the previous release ended after that.
	exec("alter table memberships add column ended_at timestamptz")
	exec("update memberships set ended_at = updated_at - interval '1 day'")
	exec("insert into memberships (space_id, id, role, status, kind, updated_at) values ($1, $2, 'member', 'removed', 'person', now() - interval '1 hour')", space, later)
	if _, err := provider.UpTo(ctx, 58); err != nil {
		t.Fatalf("up after an interruption: %v", err)
	}
	// Once more from the top, as if only the version were missing.
	exec("delete from goose_db_version where version_id = 58")
	if _, err := provider.UpTo(ctx, 58); err != nil {
		t.Fatalf("up after the version went missing: %v", err)
	}
	for what, check := range map[string]struct {
		query string
		id    uuid.UUID
	}{
		"the end noted before the interruption is lost": {"select ended_at = updated_at - interval '1 day' from memberships where id = $1", noted},
		"the end after the interruption is not noted":   {"select ended_at = updated_at from memberships where id = $1", later},
	} {
		var right bool
		if err := conn.QueryRowContext(ctx, "select coalesce(("+check.query+"), false)", check.id).Scan(&right); err != nil {
			t.Fatal(err)
		}
		if !right {
			t.Error(what)
		}
	}
	// Down and up again work as well.
	if _, err := provider.DownTo(ctx, 57); err != nil {
		t.Fatalf("down to 57 again: %v", err)
	}
	if _, err := provider.UpTo(ctx, 58); err != nil {
		t.Fatalf("up again: %v", err)
	}
}

// What the search index held before 00109 is not in its partitions, so every Space there is waits for the job that copies
// it, and is searched as before until then (docs/specification.md 5.11). A pod of the release before that writes an entry
// from then on has it copied at once, and a Space that is created later never waits. The migration commits statement by
// statement: it runs again from the top after a pod died halfway.
func TestTheMigrationOfTheSearchIndexNamesTheSpacesToCopy(t *testing.T) {
	t.Parallel()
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
	if _, err := provider.DownTo(ctx, 108); err != nil {
		t.Fatalf("down to 108: %v", err)
	}
	// A Space with one message in the search index, as the release before writes it.
	space := func(slug string) (id, member, message uuid.UUID) {
		t.Helper()
		id, member, message = uuid.New(), uuid.New(), uuid.New()
		channel := uuid.New()
		for _, statement := range []struct {
			query string
			args  []any
		}{
			{"insert into spaces (id, slug, name) values ($1, $2, $2)", []any{id, slug}},
			{"insert into memberships (space_id, id, role, status, kind, display_name) values ($1, $2, 'owner', 'active', 'person', 'Ada')", []any{id, member}},
			{"insert into conversations (space_id, id, kind, name, created_by) values ($1, $2, 'public', 'general', $3)", []any{id, channel, member}},
			{"insert into conversation_members (space_id, conversation_id, member_id) values ($1, $2, $3)", []any{id, channel, member}},
			{"insert into messages (space_id, id, conversation_id, seq, author_id, client_id, body, search_indexed) values ($1, $2, $3, 1, $4, gen_random_uuid(), 'the plan', true)", []any{id, message, channel, member}},
			{"insert into message_search (space_id, message_id, search, has_link) values ($1, $2, to_tsvector('english', 'the plan'), false)", []any{id, message}},
		} {
			if _, err := conn.ExecContext(ctx, statement.query, statement.args...); err != nil {
				t.Fatalf("%s: %v", statement.query, err)
			}
		}
		return id, member, message
	}
	// Whether the Space waits for the job, how many of its entries are in the partitions, and what its member finds.
	check := func(what string, id, member, message uuid.UUID, waits bool, copied int) {
		t.Helper()
		var gotWaits bool
		var gotCopied int
		if err := conn.QueryRowContext(ctx, "select exists (select from search_unfilled where space_id = $1), (select count(*) from search_entries where space_id = $1)", id).Scan(&gotWaits, &gotCopied); err != nil {
			t.Fatal(err)
		}
		if gotWaits != waits || gotCopied != copied {
			t.Errorf("%s: waits for the job %t with %d entries copied, want %t with %d", what, gotWaits, gotCopied, waits, copied)
		}
		tx, err := conn.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx.Rollback() }()
		if _, err := tx.ExecContext(ctx, "select set_config('nacho.space_id', $1, true)", id.String()); err != nil {
			t.Fatal(err)
		}
		var found uuid.UUID
		if err := tx.QueryRowContext(ctx, `select coalesce((select f from nacho_find_messages('plan', $1, null, null, null, null, false, false, false,
			'ffffffff-ffff-ffff-ffff-ffffffffffff', 10) f), '00000000-0000-0000-0000-000000000000')`, member).Scan(&found); err != nil {
			t.Fatal(err)
		}
		if found != message {
			t.Errorf("%s: its member finds %s, want %s", what, found, message)
		}
	}

	before, ada, old := space("before")
	if _, err := provider.UpTo(ctx, 109); err != nil {
		t.Fatalf("up: %v", err)
	}
	check("a Space from before", before, ada, old, true, 0)
	after, eve, fresh := space("after")
	check("a Space created since", after, eve, fresh, false, 1)
	if _, err := conn.ExecContext(ctx, "update message_search set has_link = true where message_id = $1", old); err != nil {
		t.Fatal(err)
	}
	check("a Space from before with a changed entry", before, ada, old, true, 1)

	// Once more from the top, as if only the version were missing.
	if _, err := conn.ExecContext(ctx, "delete from goose_db_version where version_id = 109"); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 109); err != nil {
		t.Fatalf("up after the version went missing: %v", err)
	}
	check("a Space from before, after a second run", before, ada, old, true, 1)
	check("a Space created since, after a second run", after, eve, fresh, true, 1)
	// Down and up again work as well.
	if _, err := provider.DownTo(ctx, 108); err != nil {
		t.Fatalf("down to 108 again: %v", err)
	}
	if _, err := provider.UpTo(ctx, 109); err != nil {
		t.Fatalf("up again: %v", err)
	}
	check("a Space from before, after down and up", before, ada, old, true, 0)
}

// 00068 commits statement by statement, and the index of 00069 is built concurrently: a pod that dies halfway leaves a
// part of the schema or an invalid index behind, and the next one goes on from there. Pods that start together do so one
// after the other, although the build waits for every transaction older than itself.
func TestTheMigrationOfRepliesInTheConversationRunsAgainAfterAnInterruption(t *testing.T) {
	t.Parallel()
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
	if _, err := provider.DownTo(ctx, 67); err != nil {
		t.Fatalf("down to 67: %v", err)
	}
	// Whether the index is there and valid, and how many of the two columns are.
	state := func() (index string, columns int) {
		t.Helper()
		if err := conn.QueryRowContext(ctx, `select
			coalesce((select case when indisvalid then 'valid' else 'invalid' end from pg_index
			          where indexrelid = to_regclass('messages_conversation_seq_key')), 'none'),
			(select count(*) from information_schema.columns
			 where (table_name, column_name) in (('messages', 'conversation_seq'), ('scheduled_messages', 'also_in_conversation')))`,
		).Scan(&index, &columns); err != nil {
			t.Fatal(err)
		}
		return index, columns
	}
	if index, columns := state(); index != "none" || columns != 0 {
		t.Fatalf("after the way down: index %s, %d columns", index, columns)
	}

	// As far as a pod got that died while it built the index: a build gives up on a lock it does not get in time and
	// leaves the index behind, as a connection that ends does.
	owner := database.Owner(t)
	for _, statement := range []string{"alter table messages add column conversation_seq bigint", "set lock_timeout = '200ms'"} {
		if _, err := owner.Exec(ctx, statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	blocker, err := conn.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := blocker.ExecContext(ctx, "lock table messages in row exclusive mode"); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Exec(ctx, `create unique index concurrently messages_conversation_seq_key
		on messages (space_id, conversation_id, conversation_seq) where conversation_seq is not null`); err == nil {
		t.Fatal("the build did not break off")
	}
	if err := blocker.Rollback(); err != nil {
		t.Fatal(err)
	}
	if index, _ := state(); index != "invalid" {
		t.Fatalf("after the interruption the index is %s, want invalid", index)
	}

	run := func(what string, pods int) {
		t.Helper()
		failures := make(chan error, pods)
		for range pods {
			go func() { failures <- migrate.Run(ctx, database.Migrate) }()
		}
		for range pods {
			if err := <-failures; err != nil {
				t.Errorf("%s: %v", what, err)
			}
		}
		if index, columns := state(); index != "valid" || columns != 2 {
			t.Errorf("%s: index %s, %d of the two columns", what, index, columns)
		}
	}
	run("several pods after an interruption", 3)
	// Once more from the top, as if the versions had not been written.
	if _, err := conn.ExecContext(ctx, "delete from goose_db_version where version_id in (68, 69)"); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.ApplyVersion(ctx, 68, true); err != nil {
		t.Fatalf("up to 68 a second time: %v", err)
	}
	if _, err := provider.ApplyVersion(ctx, 69, true); err != nil {
		t.Fatalf("up to 69 a second time: %v", err)
	}
	if _, err := provider.DownTo(ctx, 67); err != nil {
		t.Fatalf("down again: %v", err)
	}
	run("up again", 1)
}

// 00072 commits statement by statement and builds the wider key of notifications concurrently: a pod that dies halfway
// leaves the column, an invalid index or the new key without a version behind, and the next one goes on from there, on
// the way up as well as down.
func TestTheMigrationOfRemindersRunsAgainAfterAnInterruption(t *testing.T) {
	t.Parallel()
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
	if _, err := provider.DownTo(ctx, 71); err != nil {
		t.Fatalf("down to 71: %v", err)
	}
	// The columns of the primary key, and the index that is to become it.
	state := func() (key, index string) {
		t.Helper()
		if err := conn.QueryRowContext(ctx, `select
			(select string_agg(a.attname, ',' order by array_position(i.indkey::int2[], a.attnum)) from pg_index i
			 join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
			 where i.indrelid = 'notifications'::regclass and i.indisprimary),
			coalesce((select case when indisvalid then 'valid' else 'invalid' end from pg_index
			          where indexrelid = to_regclass('notifications_reminder_key')), 'none')`,
		).Scan(&key, &index); err != nil {
			t.Fatal(err)
		}
		return key, index
	}
	const narrow, wide = "space_id,member_id,message_id", "space_id,member_id,message_id,reminder"
	if key, index := state(); key != narrow || index != "none" {
		t.Fatalf("after the way down: key %s, index %s", key, index)
	}

	// As far as a pod got that died while it built the index.
	owner := database.Owner(t)
	for _, statement := range []string{"alter table notifications add column reminder boolean not null default false", "set lock_timeout = '200ms'"} {
		if _, err := owner.Exec(ctx, statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	blocker, err := conn.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := blocker.ExecContext(ctx, "lock table notifications in row exclusive mode"); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Exec(ctx, "create unique index concurrently notifications_reminder_key on notifications (space_id, member_id, message_id, reminder)"); err == nil {
		t.Fatal("the build did not break off")
	}
	if err := blocker.Rollback(); err != nil {
		t.Fatal(err)
	}
	if key, index := state(); key != narrow || index != "invalid" {
		t.Fatalf("after the interruption: key %s, index %s", key, index)
	}

	up := func(what string, pods int) {
		t.Helper()
		failures := make(chan error, pods)
		for range pods {
			go func() { failures <- migrate.Run(ctx, database.Migrate) }()
		}
		for range pods {
			if err := <-failures; err != nil {
				t.Errorf("%s: %v", what, err)
			}
		}
		if key, index := state(); key != wide || index != "none" {
			t.Errorf("%s: key %s, index %s", what, key, index)
		}
	}
	up("several pods after an interruption", 3)
	// Later migrations take no part in what follows. Once more from the top, as if the version had not been written.
	if _, err := provider.DownTo(ctx, 72); err != nil {
		t.Fatalf("down to 72: %v", err)
	}
	if _, err := conn.ExecContext(ctx, "delete from goose_db_version where version_id = 72"); err != nil {
		t.Fatal(err)
	}
	up("after the version went missing", 1)
	if _, err := provider.DownTo(ctx, 72); err != nil {
		t.Fatalf("down to 72 again: %v", err)
	}
	// Down as well: one that breaks off after its last statement starts over.
	for range 2 {
		if _, err := conn.ExecContext(ctx, `insert into goose_db_version (version_id, is_applied)
			select 72, true where not exists (select 1 from goose_db_version where version_id = 72)`); err != nil {
			t.Fatal(err)
		}
		if _, err := provider.ApplyVersion(ctx, 72, false); err != nil {
			t.Fatalf("down from 72: %v", err)
		}
		if key, index := state(); key != narrow || index != "none" {
			t.Errorf("after the way down: key %s, index %s", key, index)
		}
	}
	up("up again", 1)
}

// 00078 commits statement by statement, and the indexes of 00079 are built concurrently: a pod that dies halfway leaves a
// column without the rest or an invalid index behind, and the next one goes on from there. The function that reads across
// all spaces keeps its rights when it is replaced.
func TestTheMigrationsOfTheActivityRunAgainAfterAnInterruption(t *testing.T) {
	t.Parallel()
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
	// Whatever comes after them is not looked at here.
	down := func(version int64) {
		t.Helper()
		if _, err := provider.DownTo(ctx, version); err != nil {
			t.Fatalf("down to %d: %v", version, err)
		}
	}
	state := func() (columns, valid, invalid int, open bool) {
		t.Helper()
		if err := conn.QueryRowContext(ctx, `select
			(select count(*) from information_schema.columns
			 where (table_name, column_name) in (('reactions', 'message_author_id'), ('memberships', 'activity_visited_at'))),
			(select count(*) from pg_index where indisvalid
			 and indexrelid in (to_regclass('reactions_message_author_idx'), to_regclass('notifications_member_idx'))),
			(select count(*) from pg_index where not indisvalid),
			has_function_privilege('public', 'nacho_spaces_with_unkeyed_reactions(integer)', 'execute')
			or not has_function_privilege('nacho_app', 'nacho_spaces_with_unkeyed_reactions(integer)', 'execute')`,
		).Scan(&columns, &valid, &invalid, &open); err != nil {
			t.Fatal(err)
		}
		return columns, valid, invalid, open
	}
	up := func(what string, pods int) {
		t.Helper()
		failures := make(chan error, pods)
		for range pods {
			go func() { failures <- migrate.Run(ctx, database.Migrate) }()
		}
		for range pods {
			if err := <-failures; err != nil {
				t.Errorf("%s: %v", what, err)
			}
		}
		if columns, valid, invalid, open := state(); columns != 2 || valid != 2 || invalid != 0 || open {
			t.Errorf("%s: %d columns, %d valid and %d invalid indexes, the function has other rights: %t", what, columns, valid, invalid, open)
		}
	}
	down(72)
	if columns, valid, _, open := state(); columns != 0 || valid != 0 || open {
		t.Fatalf("after the way down: %d columns, %d indexes, the function has other rights: %t", columns, valid, open)
	}

	// As far as a pod got that died in 00078, after its first statement.
	owner := database.Owner(t)
	exec := func(statement string) {
		t.Helper()
		if _, err := owner.Exec(ctx, statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	exec("alter table reactions add column message_author_id uuid")
	up("several pods after an interruption", 3)

	// And in 00079, while it built the second index; no version says it ran.
	down(79)
	exec("delete from goose_db_version where version_id >= 78")
	exec("drop index notifications_member_idx")
	exec("set lock_timeout = '200ms'")
	blocker, err := conn.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := blocker.ExecContext(ctx, "lock table notifications in row exclusive mode"); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Exec(ctx, "create index concurrently notifications_member_idx on notifications (space_id, member_id)"); err == nil {
		t.Fatal("the build did not break off")
	}
	if err := blocker.Rollback(); err != nil {
		t.Fatal(err)
	}
	if _, valid, invalid, _ := state(); valid != 1 || invalid != 1 {
		t.Fatalf("%d valid and %d invalid indexes after the interruption, want one each", valid, invalid)
	}
	up("after a build broke off", 1)
	down(72)
	up("up again", 1)
}

// The index of 00088 is built concurrently: a pod that dies meanwhile leaves an invalid one behind, which PostgreSQL never
// reads, and the next pod builds it anew.
func TestTheIndexOfEntriesWithoutLinksIsBuiltAgainAfterAnInterruption(t *testing.T) {
	t.Parallel()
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
	if _, err := provider.DownTo(ctx, 87); err != nil {
		t.Fatalf("down to 87: %v", err)
	}
	expect := func(when, want string) {
		t.Helper()
		var index string
		if err := conn.QueryRowContext(ctx, `select coalesce(
			(select case when indisvalid then 'valid' else 'invalid' end from pg_index
			 where indexrelid = to_regclass('message_search_without_links_idx')), 'none')`).Scan(&index); err != nil {
			t.Fatal(err)
		}
		if index != want {
			t.Fatalf("%s the index is %s, want %s", when, index, want)
		}
	}
	expect("after the way down", "none")

	// A build gives up on a lock it does not get in time and leaves the index behind, as a connection that ends does.
	owner := database.Owner(t)
	if _, err := owner.Exec(ctx, "set lock_timeout = '200ms'"); err != nil {
		t.Fatal(err)
	}
	blocker, err := conn.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := blocker.ExecContext(ctx, "lock table message_search in row exclusive mode"); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Exec(ctx, `create index concurrently message_search_without_links_idx
		on message_search (space_id, message_id) where has_link is null`); err == nil {
		t.Fatal("the build did not break off")
	}
	if err := blocker.Rollback(); err != nil {
		t.Fatal(err)
	}
	expect("after the interruption", "invalid")

	if err := migrate.Run(ctx, database.Migrate); err != nil {
		t.Fatalf("the next pod: %v", err)
	}
	expect("after the next pod", "valid")
	// Once more, as if the version had not been written.
	if _, err := conn.ExecContext(ctx, "delete from goose_db_version where version_id = 88"); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.ApplyVersion(ctx, 88, true); err != nil {
		t.Fatalf("up to 88 a second time: %v", err)
	}
	expect("after a second time", "valid")
}

// The application role gets what the migrations grant it and nothing else.
func TestApplicationRoleRights(t *testing.T) {
	t.Parallel()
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

// CloudNativePG takes CONNECT from PUBLIC in the databases it creates (from 1.31 on): the application role gets in by what
// the migrations grant it.
func TestTheApplicationRoleConnectsWithoutPublic(t *testing.T) {
	t.Parallel()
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
	if _, err := provider.DownTo(ctx, 102); err != nil {
		t.Fatalf("down to 102: %v", err)
	}
	revoke := "revoke connect on database " + pgx.Identifier{database.Migrate.Name}.Sanitize() + " from public, " + db.AppRole
	if _, err := conn.ExecContext(ctx, revoke); err != nil {
		t.Fatalf("%s: %v", revoke, err)
	}
	connect := func() error {
		app, err := pgx.Connect(ctx, db.DSN(database.App, "nacho-test"))
		if err != nil {
			return err
		}
		return app.Close(ctx)
	}
	var pgErr *pgconn.PgError
	if err := connect(); !errors.As(err, &pgErr) || pgErr.Code != insufficientPrivilege {
		t.Fatalf("before the migration: err = %v, want insufficient privilege", err)
	}
	if err := migrate.Run(ctx, database.Migrate); err != nil {
		t.Fatal(err)
	}
	if err := connect(); err != nil {
		t.Errorf("after the migration: %v", err)
	}
}

// Until 00050, an account's address was a copy of Keycloak's that could lag behind, so that two accounts could carry
// one address. The migration that makes addresses unique stops with a message naming both accounts by their ID, not
// the address; once whoever runs the installation has settled the pair, it runs. A deleted account does not count.
func TestTheUniqueAddressStopsAtTwoAccountsWithOneAddress(t *testing.T) {
	t.Parallel()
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
	if _, err := provider.DownTo(ctx, 48); err != nil {
		t.Fatalf("down to 48: %v", err)
	}
	first, second, deleted := uuid.New(), uuid.New(), uuid.New()
	_, err = conn.ExecContext(ctx, `insert into accounts (id, keycloak_id, email, deleted_at)
		values ($1, 'kc-1', 'jörg@example.org', null), ($2, 'kc-2', 'JÖRG@example.org', null),
		       ($3, 'kc-3', 'jörg@example.org', now())`, first, second, deleted)
	if err != nil {
		t.Fatal(err)
	}

	_, err = provider.Up(ctx)
	if err == nil {
		t.Fatal("the migration ran over two accounts with one address")
	}
	message := err.Error()
	if !strings.Contains(message, first.String()) || !strings.Contains(message, second.String()) ||
		strings.Contains(message, deleted.String()) || strings.Contains(strings.ToLower(message), "jörg") {
		t.Errorf("message %q: want both accounts by ID, not the deleted one, not the address", message)
	}

	if _, err := conn.ExecContext(ctx, "update accounts set email = 'joerg@example.org' where id = $1", second); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("up after settling the pair: %v", err)
	}
	var confirmed int
	if err := conn.QueryRowContext(ctx, "select count(*) from accounts where email_confirmed_at is not null").Scan(&confirmed); err != nil {
		t.Fatal(err)
	}
	if confirmed != 3 {
		t.Errorf("%d of 3 accounts count as confirmed", confirmed)
	}
}

// Keycloak is gone (docs/specification.md 5.3, phase 5): its sessions end with the migration, the desktop app's copies
// of them too, and the sessions of Nacho's own and those a provider follows stay.
func TestKeycloaksSessionsEndWithTheMigration(t *testing.T) {
	t.Parallel()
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
	if _, err := provider.DownTo(ctx, 53); err != nil {
		t.Fatalf("down to 53: %v", err)
	}
	account := uuid.New()
	if _, err := conn.ExecContext(ctx, "insert into accounts (id, email) values ($1, 'ada@example.org')", account); err != nil {
		t.Fatal(err)
	}
	// The sign-in of each session, by the name the column gives it.
	sessions := map[string]bool{
		"0b6c7f1e-5d0f-4b8e-9c55-7a1f2d1c9e3a": false, // Keycloak's
		"":                                     false, // Keycloak's, without a session ID in its token
		"nacho:9f0d7c1a-31b8-4f5e-8f8e-2c4a6b1d7e90": true,
		"company:sid-1": true,
	}
	for name := range sessions {
		for range 2 { // the browser's session and the desktop app's copy
			_, err := conn.ExecContext(ctx, `insert into sessions (id, token_hash, account_id, refresh_token, token_expires_at,
				expires_at, keycloak_session_id) values ($1, $2, $3, '\x01', now() + interval '5 minutes', now() + interval '1 day', $4)`,
				uuid.New(), []byte(uuid.NewString()), account, name)
			if err != nil {
				t.Fatal(err)
			}
		}
	}

	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("up: %v", err)
	}
	for name, stays := range sessions {
		var n int
		if err := conn.QueryRowContext(ctx, "select count(*) from sessions where keycloak_session_id = $1", name).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if want := map[bool]int{true: 2, false: 0}[stays]; n != want {
			t.Errorf("sign-in %q: %d sessions left, want %d", name, n, want)
		}
	}
}

// Memberships that ended before the migration have the time of their last change as their end, and an invitation that
// had been renewed counts from its renewal (docs/specification.md 3.4). Nothing else gets either.
func TestTheMigrationNotesEndsAndRenewals(t *testing.T) {
	t.Parallel()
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
	if _, err := provider.DownTo(ctx, 57); err != nil {
		t.Fatalf("down to 57: %v", err)
	}
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := conn.ExecContext(ctx, statement, args...); err != nil {
			t.Fatal(err)
		}
	}
	space, active, removed, standIn := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	exec("insert into spaces (id, slug, name) values ($1, 'acme', 'Acme')", space)
	exec(`insert into memberships (space_id, id, role, status, kind, updated_at)
		values ($1, $2, 'owner', 'active', 'person', now() - interval '3 days'),
		       ($1, $3, 'member', 'removed', 'person', now() - interval '3 days'),
		       ($1, $4, 'member', 'removed', 'external', now() - interval '3 days')`, space, active, removed, standIn)
	fresh, renewed, link := uuid.New(), uuid.New(), uuid.New()
	exec(`insert into invitations (space_id, id, kind, email, token_hash, created_by, created_at, expires_at)
		values ($1, $3, 'email', 'a@example.org', '\x01', $2, now() - interval '2 days', now() + interval '5 days 3 seconds'),
		       ($1, $4, 'email', 'b@example.org', '\x02', $2, now() - interval '5 days', now() + interval '6 days'),
		       ($1, $5, 'link', null, '\x03', $2, now() - interval '5 days', now() + interval '25 days')`,
		space, active, fresh, renewed, link)

	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("up: %v", err)
	}
	for what, check := range map[string]struct {
		query string
		id    uuid.UUID
	}{
		"an active membership has an end":                {"select ended_at is null from memberships where id = $1", active},
		"the end of a membership is not noted":           {"select ended_at = updated_at from memberships where id = $1", removed},
		"a stand-in has an end":                          {"select ended_at is null from memberships where id = $1", standIn},
		"an invitation sent once counts as renewed":      {"select renewed_at is null from invitations where id = $1", fresh},
		"the renewal of an invitation is not noted":      {"select renewed_at = expires_at - interval '7 days' from invitations where id = $1", renewed},
		"a link that runs for a month counts as renewed": {"select renewed_at is null from invitations where id = $1", link},
	} {
		var right bool
		if err := conn.QueryRowContext(ctx, "select coalesce(("+check.query+"), false)", check.id).Scan(&right); err != nil {
			t.Fatal(err)
		}
		if !right {
			t.Error(what)
		}
	}
}

// Whoever was in a Space before 00070 gets the conversation with only themselves in it from the migration, under the
// key the application looks it up by (chat.directKey: the SHA-256 of the member's ID). A bot, somebody of another Space
// and whoever was removed get none.
func TestTheMigrationGivesEveryPersonAConversationOfTheirOwn(t *testing.T) {
	t.Parallel()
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
	if _, err := provider.DownTo(ctx, 69); err != nil {
		t.Fatalf("down to 69: %v", err)
	}
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := conn.ExecContext(ctx, query, args...); err != nil {
			t.Fatalf("%s: %v", query, err)
		}
	}
	space := uuid.New()
	exec("insert into spaces (id, slug, name) values ($1, 'acme', 'Acme')", space)
	members := map[string]uuid.UUID{}
	for _, member := range []struct{ name, role, status, kind string }{
		{"owner", "owner", "active", "person"},
		{"guest", "guest", "active", "person"},
		{"deactivated", "member", "deactivated", "person"},
		{"removed", "member", "removed", "person"},
		{"bot", "member", "active", "bot"},
	} {
		members[member.name] = uuid.New()
		exec("insert into memberships (space_id, id, role, status, kind, display_name) values ($1, $2, $3, $4, $5, $6)",
			space, members[member.name], member.role, member.status, member.kind, member.name)
	}
	// A pod of the new release that starts again finds the conversations there and adds none.
	for range 2 {
		if _, err := provider.Up(ctx); err != nil {
			t.Fatalf("up: %v", err)
		}
		if _, err := provider.DownTo(ctx, 69); err != nil {
			t.Fatalf("down to 69: %v", err)
		}
	}
	for name, want := range map[string]int{"owner": 1, "guest": 1, "deactivated": 1, "removed": 0, "bot": 0} {
		member := members[name]
		key := sha256.Sum256(member[:])
		var own, all int
		err := conn.QueryRowContext(ctx, `
			select count(*) filter (where c.kind = 'dm' and c.dm_key = $3 and c.member_count = 1 and c.created_by = cm.member_id), count(*)
			from conversation_members cm
			join conversations c on c.space_id = cm.space_id and c.id = cm.conversation_id
			where cm.space_id = $1 and cm.member_id = $2`, space, member, hex.EncodeToString(key[:])).Scan(&own, &all)
		if err != nil {
			t.Fatal(err)
		}
		if own != want || all != want {
			t.Errorf("%s: %d own of %d conversations, want %d", name, own, all, want)
		}
	}
}

// 00081 builds the index of a conversation's files concurrently: a pod that dies halfway leaves an invalid index behind,
// which the next one drops before it builds its own. Pods that start together do so one after the other.
func TestTheMigrationOfTheFilesOfAConversationRunsAgainAfterAnInterruption(t *testing.T) {
	t.Parallel()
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
	if _, err := provider.DownTo(ctx, 80); err != nil {
		t.Fatalf("down to 80: %v", err)
	}
	state := func() (index string) {
		t.Helper()
		if err := conn.QueryRowContext(ctx, `select coalesce(
			(select case when indisvalid then 'valid' else 'invalid' end from pg_index
			 where indexrelid = to_regclass('files_conversation_sent_idx')), 'none')`).Scan(&index); err != nil {
			t.Fatal(err)
		}
		return index
	}
	if index := state(); index != "none" {
		t.Fatalf("after the way down the index is %s", index)
	}

	// As far as a pod got that died while it built the index.
	owner := database.Owner(t)
	if _, err := owner.Exec(ctx, "set lock_timeout = '200ms'"); err != nil {
		t.Fatal(err)
	}
	blocker, err := conn.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := blocker.ExecContext(ctx, "lock table files in row exclusive mode"); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Exec(ctx, `create index concurrently files_conversation_sent_idx
		on files (space_id, conversation_id, message_id desc, position)
		where message_id is not null and status = 'released' and deleted_at is null`); err == nil {
		t.Fatal("the build did not break off")
	}
	if err := blocker.Rollback(); err != nil {
		t.Fatal(err)
	}
	if index := state(); index != "invalid" {
		t.Fatalf("after the interruption the index is %s, want invalid", index)
	}

	const pods = 3
	failures := make(chan error, pods)
	for range pods {
		go func() { failures <- migrate.Run(ctx, database.Migrate) }()
	}
	for range pods {
		if err := <-failures; err != nil {
			t.Errorf("several pods after an interruption: %v", err)
		}
	}
	if index := state(); index != "valid" {
		t.Errorf("after several pods the index is %s", index)
	}
	// Once more from the top, as if the version had not been written.
	if _, err := conn.ExecContext(ctx, "delete from goose_db_version where version_id = 81"); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.ApplyVersion(ctx, 81, true); err != nil {
		t.Fatalf("up to 81 a second time: %v", err)
	}
	if index := state(); index != "valid" {
		t.Errorf("after 81 ran twice the index is %s", index)
	}
}

// Without 00092 nothing knows a channel that an import was still writing: the way down takes it along with its messages.
// What an import has finished stays, and whoever wrote it keeps their name as a removed member.
func TestTheWayDownFromTheImportsLeavesNoHalfWrittenChannel(t *testing.T) {
	t.Parallel()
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
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := conn.ExecContext(ctx, query, args...); err != nil {
			t.Fatalf("%s: %v", query, err)
		}
	}
	space, standIn, finished, unfinished := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	exec("insert into spaces (id, slug, name) values ($1, 'acme', 'Acme')", space)
	exec("insert into memberships (space_id, id, role, status, kind, display_name) values ($1, $2, 'member', 'removed', 'imported', 'Carla')", space, standIn)
	exec("insert into conversations (space_id, id, kind, name, imported_at) values ($1, $2, 'public', 'done', now())", space, finished)
	exec("insert into conversations (space_id, id, kind, name, importing, deleted_at) values ($1, $2, 'public', 'half', true, now())", space, unfinished)
	for _, channel := range []uuid.UUID{finished, unfinished} {
		exec("insert into messages (space_id, id, conversation_id, seq, author_id, client_id, body) values ($1, $2, $3, 1, $4, $2, 'hello')", space, uuid.New(), channel, standIn)
	}
	if _, err := provider.DownTo(ctx, 91); err != nil {
		t.Fatalf("down to 91: %v", err)
	}
	var channels, messages string
	var kind, status string
	err = conn.QueryRowContext(ctx, `
		select (select string_agg(name, ',') from conversations where kind = 'public'),
		       (select string_agg(c.name, ',') from messages m join conversations c on c.id = m.conversation_id),
		       m.kind, m.status
		from memberships m where m.id = $1`, standIn).Scan(&channels, &messages, &kind, &status)
	if err != nil {
		t.Fatal(err)
	}
	if channels != "done" || messages != "done" || kind != "person" || status != "removed" {
		t.Errorf("left are the channels %s, messages in %s and a %s who is %s", channels, messages, kind, status)
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("up again: %v", err)
	}
}

// The release before 00093 lets everybody post and does not know a scheduled message that failed because only certain
// people may: the way down gives it a reason that release has. What an import brought stays.
func TestTheWayDownFromWhoMayPostOpensTheChannels(t *testing.T) {
	t.Parallel()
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
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := conn.ExecContext(ctx, query, args...); err != nil {
			t.Fatalf("%s: %v", query, err)
		}
	}
	space, standIn, channel := uuid.New(), uuid.New(), uuid.New()
	exec("insert into spaces (id, slug, name) values ($1, 'acme', 'Acme')", space)
	exec("insert into memberships (space_id, id, role, status, kind, display_name) values ($1, $2, 'member', 'removed', 'imported', 'Carla')", space, standIn)
	exec("insert into conversations (space_id, id, kind, name, imported_at, posting_restricted, replies_restricted) values ($1, $2, 'public', 'news', now(), true, true)", space, channel)
	exec("insert into conversation_members (space_id, conversation_id, member_id, may_post) values ($1, $2, $3, true)", space, channel, standIn)
	exec("insert into scheduled_messages (space_id, id, conversation_id, author_id, client_id, body, send_at, state, failure) values ($1, $2, $3, $4, $2, 'hello', now(), 'failed', 'posting_restricted')", space, uuid.New(), channel, standIn)
	if _, err := provider.DownTo(ctx, 92); err != nil {
		t.Fatalf("down to 92: %v", err)
	}
	var failure, kind string
	var imported bool
	err = conn.QueryRowContext(ctx, `
		select s.failure, m.kind, c.imported_at is not null
		from scheduled_messages s
		join conversations c on c.space_id = s.space_id and c.id = s.conversation_id
		join memberships m on m.space_id = s.space_id and m.id = s.author_id`).Scan(&failure, &kind, &imported)
	if err != nil {
		t.Fatal(err)
	}
	if failure != "no_access" || kind != "imported" || !imported {
		t.Errorf("left is a message that failed for %s, by a member of the kind %s, in a channel that was imported: %t", failure, kind, imported)
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("up again: %v", err)
	}
	var restricted, named bool
	err = conn.QueryRowContext(ctx, `
		select c.posting_restricted or c.replies_restricted, cm.may_post
		from conversations c join conversation_members cm on cm.space_id = c.space_id and cm.conversation_id = c.id
		where c.id = $1`, channel).Scan(&restricted, &named)
	if err != nil {
		t.Fatal(err)
	}
	if restricted || named {
		t.Errorf("up again, the channel is restricted: %t, and names somebody: %t", restricted, named)
	}
}

// 00098 builds the index of the accounts of a domain concurrently: a pod that dies halfway leaves an invalid index
// behind, which the next one drops before it builds its own. Pods that start together do so one after the other.
func TestTheMigrationOfTheAccountsOfADomainRunsAgainAfterAnInterruption(t *testing.T) {
	t.Parallel()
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
	is := func(when, want string) {
		t.Helper()
		var index string
		if err := conn.QueryRowContext(ctx, `select coalesce(
			(select case when indisvalid then 'valid' else 'invalid' end from pg_index
			 where indexrelid = to_regclass('accounts_domain_idx')), 'none')`).Scan(&index); err != nil {
			t.Fatal(err)
		}
		if index != want {
			t.Fatalf("%s the index is %s, want %s", when, index, want)
		}
	}
	down := func() {
		t.Helper()
		if _, err := provider.DownTo(ctx, 97); err != nil {
			t.Fatalf("down to 97: %v", err)
		}
		is("after the way down", "none")
	}
	down()

	// As far as a pod got that died while it built the index.
	owner := database.Owner(t)
	if _, err := owner.Exec(ctx, "set lock_timeout = '200ms'"); err != nil {
		t.Fatal(err)
	}
	blocker, err := conn.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := blocker.ExecContext(ctx, "lock table accounts in row exclusive mode"); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Exec(ctx, `create index concurrently accounts_domain_idx
		on accounts (nacho_address_domain(email), id) where deleted_at is null and email <> ''`); err == nil {
		t.Fatal("the build did not break off")
	}
	if err := blocker.Rollback(); err != nil {
		t.Fatal(err)
	}
	is("after the interruption", "invalid")

	const pods = 3
	failures := make(chan error, pods)
	for range pods {
		go func() { failures <- migrate.Run(ctx, database.Migrate) }()
	}
	for range pods {
		if err := <-failures; err != nil {
			t.Errorf("several pods after an interruption: %v", err)
		}
	}
	is("after several pods", "valid")
	// Once more from the top, as if the version had not been written.
	if _, err := conn.ExecContext(ctx, "delete from goose_db_version where version_id = 98"); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.ApplyVersion(ctx, 98, true); err != nil {
		t.Fatalf("up to 98 a second time: %v", err)
	}
	is("after 98 ran twice", "valid")

	down()
	if err := migrate.Run(ctx, database.Migrate); err != nil {
		t.Fatalf("up again: %v", err)
	}
	is("up again", "valid")
}

// Migration 00100 commits statement by statement: a pod that dies halfway leaves no version behind, and the next one runs
// every statement again. What somebody has written meanwhile stays, and the lengths are checked in the end.
func TestTheMigrationOfTheProfileCardRunsAgainAfterAnInterruption(t *testing.T) {
	t.Parallel()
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
	if _, err := provider.DownTo(ctx, 99); err != nil {
		t.Fatalf("down to 99: %v", err)
	}
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := conn.ExecContext(ctx, statement, args...); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	space, member := uuid.New(), uuid.New()
	exec("insert into spaces (id, slug, name) values ($1, 'acme', 'Acme')", space)
	exec("insert into memberships (space_id, id, role, status, kind) values ($1, $2, 'member', 'removed', 'person')", space, member)
	// As far as the pod got before it died.
	exec("alter table memberships add column title text not null default '', add column phone text not null default ''")
	exec("update memberships set title = 'Design'")
	if _, err := provider.UpTo(ctx, 100); err != nil {
		t.Fatalf("up after an interruption: %v", err)
	}
	// Once more from the top, as if only the version were missing.
	exec("delete from goose_db_version where version_id = 100")
	if _, err := provider.ApplyVersion(ctx, 100, true); err != nil {
		t.Fatalf("up to 100 a second time: %v", err)
	}
	var title string
	if err := conn.QueryRowContext(ctx, "select title from memberships where id = $1", member).Scan(&title); err != nil || title != "Design" {
		t.Errorf("after it the title is %q (%v), want Design", title, err)
	}
	if _, err := conn.ExecContext(ctx, "update memberships set phone = repeat('1', 41)"); err == nil {
		t.Error("a phone number that is too long is kept")
	}
	exec("insert into accounts (id, email) values ($1, 'ada@example.com')", uuid.New())
	var shown bool
	if err := conn.QueryRowContext(ctx, "select show_local_time from accounts").Scan(&shown); err != nil || !shown {
		t.Errorf("a new account shows its local time: %t (%v)", shown, err)
	}
}

// Which languages there are is known to the server alone. The way back brings the list back, and leaves no account with
// a language that the release before could not have written.
func TestTheMigrationOfTheLanguagesRunsAgainAfterAnInterruption(t *testing.T) {
	t.Parallel()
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
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := conn.ExecContext(ctx, statement, args...); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	ada, bob := uuid.New(), uuid.New()
	languages := func() []string {
		t.Helper()
		var found []string
		for _, statement := range []string{"select locale from accounts order by email", "select locale from email_links order by email"} {
			rows, err := conn.QueryContext(ctx, statement)
			if err != nil {
				t.Fatal(err)
			}
			for rows.Next() {
				var one string
				if err := rows.Scan(&one); err != nil {
					t.Fatal(err)
				}
				found = append(found, one)
			}
			if err := errors.Join(rows.Err(), rows.Close()); err != nil {
				t.Fatal(err)
			}
		}
		return found
	}
	exec("insert into accounts (id, email, locale) values ($1, 'ada@example.com', 'tlh'), ($2, 'bob@example.com', 'de')", ada, bob)
	exec(`insert into email_links (id, purpose, account_id, email, locale, expires_at)
		values ($1, 'set_password', $2, 'ada@example.com', 'tlh', now()), ($3, 'set_password', $4, 'bob@example.com', 'de', now())`,
		uuid.New(), ada, uuid.New(), bob)

	if _, err := provider.DownTo(ctx, 100); err != nil {
		t.Fatalf("down to 100: %v", err)
	}
	if got, want := languages(), []string{"auto", "de", "en", "de"}; !slices.Equal(got, want) {
		t.Errorf("after the way back the languages are %v, want %v", got, want)
	}
	for _, statement := range []string{"update accounts set locale = 'tlh'", "update email_links set locale = 'tlh'"} {
		if _, err := conn.ExecContext(ctx, statement); err == nil {
			t.Errorf("%s: the release before has no such language", statement)
		}
	}

	// As far as the pod got before it died.
	exec("alter table accounts drop constraint accounts_locale_check")
	if _, err := provider.UpTo(ctx, 101); err != nil {
		t.Fatalf("up after an interruption: %v", err)
	}
	exec("update accounts set locale = 'tlh'")
	exec("update email_links set locale = 'tlh'")
	// The search has dictionaries for two languages, whatever the application has texts for.
	if _, err := conn.ExecContext(ctx, "insert into spaces (id, slug, name, search_language) values ($1, 'acme', 'Acme', 'tlh')", uuid.New()); err == nil {
		t.Error("a space searches in a language without a dictionary")
	}
}

// Migration 00102 commits statement by statement as well: a star that somebody has set meanwhile stays, and the sidebar
// takes its new section, and no other, however often the migration ran.
func TestTheMigrationOfTheFavoritesRunsAgainAfterAnInterruption(t *testing.T) {
	t.Parallel()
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
	if _, err := provider.DownTo(ctx, 100); err != nil {
		t.Fatalf("down to 100: %v", err)
	}
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := conn.ExecContext(ctx, statement, args...); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	space, member, conversation := uuid.New(), uuid.New(), uuid.New()
	exec("insert into spaces (id, slug, name) values ($1, 'acme', 'Acme')", space)
	exec("insert into memberships (space_id, id, role, status, kind) values ($1, $2, 'member', 'removed', 'person')", space, member)
	exec("insert into conversations (space_id, id, kind, name) values ($1, $2, 'public', 'general')", space, conversation)
	exec("insert into conversation_members (space_id, conversation_id, member_id) values ($1, $2, $3)", space, conversation, member)
	// As far as the pod got before it died.
	exec("alter table conversation_members add column favorite boolean not null default false")
	exec("update conversation_members set favorite = true")
	if _, err := provider.UpTo(ctx, 102); err != nil {
		t.Fatalf("up after an interruption: %v", err)
	}
	// Once more from the top, as if only the version were missing.
	exec("delete from goose_db_version where version_id = 102")
	if _, err := provider.ApplyVersion(ctx, 102, true); err != nil {
		t.Fatalf("up to 102 a second time: %v", err)
	}
	var favorite bool
	if err := conn.QueryRowContext(ctx, "select favorite from conversation_members where member_id = $1", member).Scan(&favorite); err != nil || !favorite {
		t.Errorf("after it the star is %t (%v), want true", favorite, err)
	}
	const section = "insert into sidebar_sections (space_id, member_id, section, collapsed) values ($1, $2, $3, true)"
	exec(section, space, member, "favorites")
	if _, err := conn.ExecContext(ctx, section, space, member, "elsewhere"); err == nil {
		t.Error("a section the sidebar does not have is kept")
	}
	// The narrower check of the way down does not look at the rows there are: one it refuses would only fail with its
	// next change, so none may stay.
	if _, err := provider.DownTo(ctx, 100); err != nil {
		t.Fatalf("down to 100 with a collapsed section: %v", err)
	}
	var left int
	if err := conn.QueryRowContext(ctx, "select count(*) from sidebar_sections where section = 'favorites'").Scan(&left); err != nil || left != 0 {
		t.Errorf("the way down leaves %d rows of the favorites (%v), want none", left, err)
	}
}

// Migration 00108 commits statement by statement as well: what a message was marked with meanwhile, and who confirmed it,
// stays, and a row that nobody may write is refused, however often the migration ran.
func TestTheMigrationOfThePriorityRunsAgainAfterAnInterruption(t *testing.T) {
	t.Parallel()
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
	if _, err := provider.DownTo(ctx, 107); err != nil {
		t.Fatalf("down to 107: %v", err)
	}
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := conn.ExecContext(ctx, statement, args...); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	space, member, conversation, message := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	exec("insert into spaces (id, slug, name) values ($1, 'acme', 'Acme')", space)
	exec("insert into memberships (space_id, id, role, status, kind) values ($1, $2, 'member', 'removed', 'person')", space, member)
	exec("insert into conversations (space_id, id, kind, name) values ($1, $2, 'public', 'general')", space, conversation)
	say := func(id uuid.UUID, seq int) {
		t.Helper()
		exec("insert into messages (space_id, id, conversation_id, seq, author_id, client_id, body) values ($1, $2, $3, $4, $5, $6, 'hello')",
			space, id, conversation, seq, member, uuid.New())
	}
	say(message, 1)
	// As far as the pod got before it died.
	exec("alter table messages add column priority text, add column acknowledgement_requested boolean not null default false")
	exec("update messages set priority = 'urgent', acknowledgement_requested = true")
	if _, err := provider.UpTo(ctx, 108); err != nil {
		t.Fatalf("up after an interruption: %v", err)
	}
	exec("insert into message_acknowledgements (space_id, message_id, member_id) values ($1, $2, $3)", space, message, member)
	// Once more from the top, as if only the version were missing.
	exec("delete from goose_db_version where version_id = 108")
	if _, err := provider.ApplyVersion(ctx, 108, true); err != nil {
		t.Fatalf("up to 108 a second time: %v", err)
	}
	var left int
	if err := conn.QueryRowContext(ctx, `select count(*) from messages m join message_acknowledgements k on k.space_id = m.space_id and k.message_id = m.id
		where m.priority = 'urgent' and m.acknowledgement_requested`).Scan(&left); err != nil || left != 1 {
		t.Errorf("after it %d messages are urgent and confirmed (%v), want 1", left, err)
	}
	reply := uuid.New()
	exec(`insert into messages (space_id, id, conversation_id, seq, author_id, client_id, body, thread_root_id) values ($1, $2, $3, 1, $4, $5, 'fine', $6)`,
		space, reply, conversation, member, uuid.New(), message)
	for what, statement := range map[string]string{
		"a level nobody knows":    "update messages set priority = 'extreme' where thread_root_id is null",
		"a reply with a priority": "update messages set priority = 'urgent' where thread_root_id is not null",
		"a reply that asks":       "update messages set acknowledgement_requested = true where thread_root_id is not null",
	} {
		if _, err := conn.ExecContext(ctx, statement); err == nil {
			t.Errorf("%s is kept", what)
		}
	}
	// What the previous release writes knows neither.
	say(uuid.New(), 2)
	if _, err := provider.DownTo(ctx, 107); err != nil {
		t.Fatalf("down to 107 with marked messages: %v", err)
	}
}
