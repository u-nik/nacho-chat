//go:build integration

package chat_test

import (
	"context"
	"fmt"
	"slices"
	"testing"

	"github.com/google/uuid"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
)

// Migration 00105 brought the search index into partitions, which a job fills (docs/specification.md 5.9, 5.11).

// beforePartitions leaves the entries of the spaces as they are right after the migration: only in the table the release
// before searches, and every space on the list of those to fill.
func beforePartitions(t *testing.T, d *apptest.Domain) {
	t.Helper()
	d.SQL(t, "delete from search_entries")
	d.SQL(t, "insert into search_unfilled (space_id) select id from spaces")
}

func sweep(t *testing.T, d *apptest.Domain) {
	t.Helper()
	if err := sweepIn(t.Context(), d); err != nil {
		t.Fatalf("sweep: %v", err)
	}
}

func sweepIn(ctx context.Context, d *apptest.Domain) error {
	return chat.NewSearchSweepWorker(d.Chat).Work(ctx, &river.Job[chat.SearchSweepArgs]{JobRow: &rivertype.JobRow{ID: 1, Attempt: 1}})
}

// inPartitions reports whether the partitions hold exactly what the table does that the application writes.
func inPartitions(t *testing.T, d *apptest.Domain) {
	t.Helper()
	if n := d.Count(t, `
		select count(*) from message_search o full join search_entries n using (space_id, message_id)
		where (o.search, o.has_link) is distinct from (n.search, n.has_link) or o.space_id is null or n.space_id is null`); n != 0 {
		t.Errorf("%d entries differ between the partitions and message_search", n)
	}
	if n := d.Count(t, "select count(*) from search_unfilled"); n != 0 {
		t.Errorf("%d spaces are still to be filled", n)
	}
}

// The search finds everything before the job comes by, while it is at work and after it, whichever release writes in the
// meantime. A run that was cut off goes on where it was.
func TestTheSearchFindsEverythingWhileItsPartitionsAreFilled(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, eve := d.Person(t, "ada"), d.Person(t, "eve")
	acme, globex := d.Space(t, ada, "acme"), d.Space(t, eve, "globex")
	general, lobby := d.MainChannel(t, ada, acme), d.MainChannel(t, eve, globex)
	// More than two batches.
	const many = 2500
	wrote(t, d, ada, acme, general.Id, "harvest", 1, many)
	edited := d.Say(t, ada, acme, general.Id, "harvest of apples")
	deleted := d.Say(t, ada, acme, general.Id, "harvest of pears")
	d.Say(t, eve, globex, lobby.Id, "harvest of another space")
	beforePartitions(t, d)

	// The latest hits of ada, and how many there are of a word that few messages say.
	finds := func(when string, want ...string) {
		t.Helper()
		for _, words := range []string{"harvest of", "harv"} {
			list := searching{who: ada, space: acme, words: words, sort: openapi.Newest}.page(t, d, nil, len(want))
			var got []string
			for _, hit := range list.Items {
				got = append(got, hit.Message.Body)
			}
			if !slices.Equal(got, want) {
				t.Errorf("%s: the search for %q finds %q, want %q", when, words, got, want)
			}
		}
		if got, _ := (searching{who: eve, space: globex, words: "harv", sort: openapi.Newest}).all(t, d, 50); !slices.Equal(textsOf(got), []string{"harvest of another space"}) {
			t.Errorf("%s: eve finds %q", when, textsOf(got))
		}
	}
	finds("before the job", "harvest of pears", "harvest of apples", "harvest")

	// The release before writes the entries of its messages into the table it knows. So does this one.
	says := func(text string) openapi.Message { return d.Say(t, ada, acme, general.Id, text) }
	says("harvest of plums")
	finds("with a new message", "harvest of plums", "harvest of pears", "harvest of apples", "harvest")

	// A first run is cut off in the second batch of the space.
	d.SQL(t, `
		create function cut_off() returns trigger language plpgsql as $$
		begin
			if exists (select from search_unfilled where filled_upto > '00000000-0000-0000-0000-000000000000') then
				raise exception 'cut off';
			end if;
			return null;
		end $$`)
	d.SQL(t, "create trigger cut_off after insert on search_entries for each statement execute function cut_off()")
	if err := sweepIn(t.Context(), d); err == nil {
		t.Fatal("a run that was cut off reports no error")
	}
	d.SQL(t, "drop trigger cut_off on search_entries")
	copied := d.Count(t, "select count(*) from search_entries where space_id = $1", acme.Id)
	if copied == 0 || copied >= many {
		t.Fatalf("a run that was cut off left %d entries in the partition, want one batch of them", copied)
	}
	if n := d.Count(t, "select count(*) from search_unfilled where space_id = $1 and filled_upto > $2", acme.Id, uuid.Nil); n != 1 {
		t.Fatal("the run did not note how far it came")
	}
	finds("in the middle", "harvest of plums", "harvest of pears", "harvest of apples", "harvest")

	// What changes in the middle, on either side of where the job is.
	if _, err := d.Chat.UpdateMessage(t.Context(), ada.Principal(), acme.Id, general.Id, edited.Id, openapi.MessageUpdate{Body: "harvest of cherries"}); err != nil {
		t.Fatal(err)
	}
	if err := d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, general.Id, deleted.Id); err != nil {
		t.Fatal(err)
	}
	d.SQL(t, "update message_search set search = to_tsvector('english', 'plough') where message_id in (select message_id from search_entries where space_id = $1 order by message_id limit 1)", acme.Id)
	finds("after changes in the middle", "harvest of plums", "harvest of cherries", "harvest")

	sweep(t, d)
	inPartitions(t, d)
	finds("after the job", "harvest of plums", "harvest of cherries", "harvest")
	if got, _ := (searching{who: ada, space: acme, words: "harvest", sort: openapi.Newest}).all(t, d, 100); len(got) != many-1+2 {
		t.Errorf("after the job ada finds %d messages, want %d", len(got), many+1)
	}

	// From then on, too, and in a space that came after the migration.
	says("harvest of quinces")
	finds("a message after the job", "harvest of quinces", "harvest of plums", "harvest of cherries", "harvest")
	initech := d.Space(t, ada, "initech")
	d.Say(t, ada, initech, d.MainChannel(t, ada, initech).Id, "harvest of a new space")
	if got, _ := (searching{who: ada, space: initech, words: "harv", sort: openapi.Newest}).all(t, d, 50); len(got) != 1 {
		t.Errorf("in a new space ada finds %q", textsOf(got))
	}
	// Another run has nothing to do.
	sweep(t, d)
	inPartitions(t, d)
}

// Somebody edits and deletes messages while the job copies their entries. The job waits for them, and what it copies then
// is what they left.
func TestTheFillingWaitsForWhoeverChangesAMessage(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	edited := d.Say(t, ada, acme, general.Id, "an apple a day")
	deleted := d.Say(t, ada, acme, general.Id, "a pear a day")
	beforePartitions(t, d)

	// In the order the application takes: first the message, then its entry.
	editor := d.Database.Owner(t)
	tx, err := editor.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	for _, statement := range []struct {
		sql string
		id  uuid.UUID
	}{
		{"update messages set body = 'a cherry a day' where id = $1", edited.Id},
		{"update message_search set search = to_tsvector('english', 'a cherry a day') where message_id = $1", edited.Id},
		{"update messages set deleted_at = now(), body = '' where id = $1", deleted.Id},
		{"delete from message_search where message_id = $1", deleted.Id},
	} {
		if _, err := tx.Exec(t.Context(), statement.sql, statement.id); err != nil {
			t.Fatalf("%s: %v", statement.sql, err)
		}
	}
	done := make(chan error, 1)
	go func() { done <- sweepIn(t.Context(), d) }()
	apptest.Eventually(t, "the job waiting for the edit", func() bool {
		return d.Count(t, "select count(*) from pg_locks where not granted and $1 = any (pg_blocking_pids(pid))", editor.PgConn().PID()) > 0
	})
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	inPartitions(t, d)
	if got, _ := (searching{who: ada, space: acme, words: "day", sort: openapi.Newest}).all(t, d, 50); !slices.Equal(textsOf(got), []string{"a cherry a day"}) {
		t.Errorf("after the job ada finds %q", textsOf(got))
	}
}

// Several workers may run the job at once: they can take turns in a space, but every space is filled, and none of them
// fails. A deleted space can come back, so it is filled like the others.
func TestSeveralRunsFillTheSearchAtOnce(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	for i := range 4 {
		space := d.Space(t, ada, fmt.Sprintf("space-%d", i))
		wrote(t, d, ada, space, d.MainChannel(t, ada, space).Id, "harvest", 1+i*3000, 1500+i*3000)
	}
	deleted := d.Space(t, ada, "deleted")
	d.Say(t, ada, deleted, d.MainChannel(t, ada, deleted).Id, "harvest")
	d.SQL(t, "update spaces set deleted_at = now(), purge_at = now() + interval '30 days' where id = $1", deleted.Id)
	beforePartitions(t, d)
	done := make(chan error, 3)
	for range cap(done) {
		go func() { done <- sweepIn(t.Context(), d) }()
	}
	for range cap(done) {
		if err := <-done; err != nil {
			t.Error(err)
		}
	}
	// Whoever passes over a space leaves it to the one that has it, so the one with the last batch finishes it.
	inPartitions(t, d)
}
