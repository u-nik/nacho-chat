//go:build integration

package tenant_test

import (
	"context"
	"errors"
	"maps"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

// rowsOf counts the rows that name a space, by table and column: in its table, in every column with a foreign key to it
// and in every other one whose name says that it holds a space. The schema says which those are, not a list. Only
// peer_space_id is left out: with it the rows of another space say where its copy of a shared channel came from, and the
// copy is its own and stays (docs/specification.md 3.27).
func rowsOf(t *testing.T, owner *pgx.Conn, space uuid.UUID) map[string]int {
	t.Helper()
	rows, err := owner.Query(context.Background(), `
		select c.relname::text, a.attname::text
		from pg_class c
		join pg_namespace n on n.oid = c.relnamespace
		join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
		where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition and a.atttypid = 'uuid'::regtype
		  and ((c.relname = 'spaces' and a.attname = 'id') or (a.attname like '%space\_id' and a.attname <> 'peer_space_id') or exists (
		      select 1 from pg_constraint f
		      where f.conrelid = c.oid and f.contype = 'f' and f.confrelid = 'spaces'::regclass and a.attnum = any (f.conkey)))`)
	if err != nil {
		t.Fatal(err)
	}
	type column struct{ Table, Name string }
	columns, err := pgx.CollectRows(rows, pgx.RowToStructByPos[column])
	if err != nil {
		t.Fatal(err)
	}
	found := map[string]int{}
	for _, c := range columns {
		statement := "select count(*) from " + pgx.Identifier{c.Table}.Sanitize() + " where " + pgx.Identifier{c.Name}.Sanitize() + " = $1"
		found[c.Table+"."+c.Name] = count(t, owner, statement, space)
	}
	if len(found) < 40 {
		t.Fatalf("found only the columns %v; the look-up is broken", found)
	}
	return found
}

// removeForGood works the removal of a space to its end, one message per batch.
func (w *world) removeForGood(t *testing.T, space uuid.UUID) {
	t.Helper()
	jobs, err := worker.NewInserter(w.database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	removal := spaces.NewRemovalWorker(w.tenants, jobs).WithBatches(1, time.Minute)
	err = removal.Work(context.Background(), &river.Job[spaces.RemovalArgs]{JobRow: &rivertype.JobRow{ID: 1, Attempt: 1}, Args: spaces.RemovalArgs{SpaceID: space}})
	if err != nil {
		t.Fatalf("removal: %v", err)
	}
}

// Whatever a later migration adds goes with its space as well: the test reads the schema, and newWorld puts rows into
// every table of it (TestEveryTenantTableIsGuardedByRowLevelSecurity).
func TestNothingOfASpaceIsLeftAfterItsRemoval(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()
	before, other := rowsOf(t, w.owner, w.acme), rowsOf(t, w.owner, w.globex)
	for column, n := range before {
		if n+other[column] == 0 {
			t.Errorf("no row of this test names a space in %s, so finding none afterwards proves nothing; add rows to newWorld", column)
		}
	}
	if _, err := w.owner.Exec(ctx, "update spaces set deleted_at = now() - interval '31 days', purge_at = now() - interval '1 day' where id = $1", w.acme); err != nil {
		t.Fatal(err)
	}
	w.removeForGood(t, w.acme)
	for column, n := range rowsOf(t, w.owner, w.acme) {
		if n != 0 {
			t.Errorf("%d rows are left that name the removed space in %s", n, column)
		}
	}
	if after := rowsOf(t, w.owner, w.globex); !maps.Equal(after, other) {
		t.Errorf("rows of the other space: %v, want them as before: %v", after, other)
	}

	if _, err := w.owner.Exec(ctx, "update spaces set deleted_at = now() - interval '31 days', purge_at = now() - interval '1 day' where id = $1", w.globex); err != nil {
		t.Fatal(err)
	}
	w.removeForGood(t, w.globex)
	for column, n := range rowsOf(t, w.owner, w.globex) {
		if n != 0 {
			t.Errorf("%d rows are left that name the other space in %s", n, column)
		}
	}
	if err := w.tenants.InSpaceAsSystem(ctx, w.globex, func(*tenant.Scope) error { return nil }); !errors.Is(err, tenant.ErrSpaceGone) {
		t.Errorf("entering the removed space: error = %v, want ErrSpaceGone", err)
	}
}

// What was said stays, as a row without text if need be: a message goes only where its channel or its space is being
// removed for good, and the schema holds that (docs/specification.md 5.5).
func TestAMessageGoesOnlyWithItsChannelOrItsSpace(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := w.owner.Exec(ctx, statement, args...); err != nil {
			t.Fatal(err)
		}
	}
	// remove deletes every message the transaction may delete, takes that back and says in how many conversations.
	remove := func(bind uuid.UUID) map[uuid.UUID]bool {
		t.Helper()
		undo := errors.New("undo")
		found := map[uuid.UUID]bool{}
		err := w.tenants.InSpaceAsSystem(ctx, bind, func(scope *tenant.Scope) error {
			rows, err := scope.Tx.Query(ctx, "delete from messages returning conversation_id")
			if err != nil {
				return err
			}
			ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
			if err != nil {
				return err
			}
			for _, conversation := range ids {
				found[conversation] = true
			}
			return undo
		})
		if !errors.Is(err, undo) {
			t.Fatal(err)
		}
		return found
	}
	if got := remove(w.acme); len(got) != 0 {
		t.Errorf("messages of %d conversations can be removed where nothing is deleted", len(got))
	}
	exec("update conversations set deleted_at = now() where id = $1", w.acmeSecret)
	if got := remove(w.acme); len(got) != 1 || !got[w.acmeSecret] {
		t.Errorf("messages of %v can be removed, want those of the deleted channel alone", got)
	}
	exec("update conversations set deleted_at = null where id = $1", w.acmeSecret)
	exec("update spaces set deleted_at = now() - interval '31 days', purge_at = now() - interval '1 day' where id = $1", w.acme)
	if got := remove(w.acme); len(got) != 0 {
		t.Errorf("messages of %d conversations can be removed before the removal of their space has begun", len(got))
	}
	exec("update spaces set purge_started_at = now() where id = $1", w.acme)
	if got := remove(w.acme); len(got) != 2 {
		t.Errorf("messages of %d conversations can be removed once the removal of their space has begun, want both", len(got))
	}
	if got := remove(w.globex); len(got) != 0 {
		t.Errorf("messages of %d conversations of another space can be removed", len(got))
	}
}

// With every message and every conversation that goes, the database looks for the rows that refer to it: a key without an
// index reads all rows of the space each time, and the removal of a large one no longer ends (docs/specification.md
// 5.6). An index that leaves out rows does only where it leaves out those that refer to nothing.
func TestEveryKeyToAMessageOrAConversationHasAnIndex(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	// Rows that are gone with their messages by the time the conversations go, or that a space has only a few of.
	without := map[string]bool{
		"mentions.conversations": true, "thread_subscriptions.conversations": true, "calls.conversations": true,
		"command_responses.conversations": true, "channel_invitations.conversations": true,
	}
	rows, err := w.owner.Query(context.Background(), `
		select c.conrelid::regclass || '.' || c.confrelid::regclass,
		       exists (
		           select 1 from pg_index i
		           where i.indrelid = c.conrelid and i.indisvalid
		             and (select array_agg(k order by k) from unnest((i.indkey::int2[])[0:cardinality(c.conkey) - 1]) k)
		               = (select array_agg(k order by k) from unnest(c.conkey) k)
		             and (i.indpred is null or pg_get_expr(i.indpred, i.indrelid) ~ '^\([a-z_]+ IS NOT NULL\)$'))
		from pg_constraint c
		where c.contype = 'f' and c.confrelid in ('messages'::regclass, 'conversations'::regclass)`)
	if err != nil {
		t.Fatal(err)
	}
	type key struct {
		Name    string
		Indexed bool
	}
	keys, err := pgx.CollectRows(rows, pgx.RowToStructByPos[key])
	if err != nil {
		t.Fatal(err)
	}
	if len(keys) < 20 {
		t.Fatalf("found only the keys %v; the look-up is broken", keys)
	}
	for _, key := range keys {
		if key.Indexed == without[key.Name] {
			t.Errorf("key %s: has an index = %t, want %t", key.Name, key.Indexed, !without[key.Name])
		}
	}
}
