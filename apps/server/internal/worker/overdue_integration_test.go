//go:build integration

package worker_test

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

// purgeDelay is what a scrape reports, and whether it reports anything.
func purgeDelay(t *testing.T, collector *worker.SpacePurgeDelay) (seconds float64, reported bool) {
	t.Helper()
	return delay(t, "nacho_space_purge_delay_seconds", collector)
}

// delay is what a scrape reports of a collector that knows this metric alone.
func delay(t *testing.T, name string, collector prometheus.Collector) (seconds float64, reported bool) {
	t.Helper()
	registry := prometheus.NewRegistry()
	registry.MustRegister(collector)
	families, err := registry.Gather()
	if err != nil {
		t.Fatalf("Gather: %v", err)
	}
	if len(families) == 0 {
		return 0, false
	}
	if len(families) != 1 || families[0].GetName() != name || len(families[0].GetMetric()) != 1 {
		t.Fatalf("metrics = %v, want the delay alone", families)
	}
	return families[0].GetMetric()[0].GetGauge().GetValue(), true
}

// The delay is that of the space that has waited longest since it was due, begun or not; one within its grace period
// does not count.
func TestThePurgeDelayIsThatOfTheSpaceDueForLongest(t *testing.T) {
	t.Parallel()
	database := testenv.Database(t)
	owner := database.Owner(t)
	put := func(slug, purgeAt string, begun bool) {
		t.Helper()
		_, err := owner.Exec(context.Background(), `
			insert into spaces (id, slug, name, deleted_at, purge_at, purge_started_at)
			values ($1, $2, $2, now() - interval '40 days', now() + $3::text::interval, case when $4 then now() end)`, uuid.New(), slug, purgeAt, begun)
		if err != nil {
			t.Fatal(err)
		}
	}
	collector := worker.NewSpacePurgeDelay(database.Pool)
	put("recent", "1 hour", false)
	if got, reported := purgeDelay(t, collector); !reported || got != 0 {
		t.Errorf("delay = %v (reported %t) while nothing is due, want 0", got, reported)
	}
	put("due", "-1 hour", false)
	put("removing", "-2 days", true)
	const twoDays = 2 * 24 * 60 * 60
	if got, _ := purgeDelay(t, collector); got < twoDays || got > twoDays+60 {
		t.Errorf("delay = %v s, want the two days of the space being removed", got)
	}
}

// A database that does not answer leaves the metric out, instead of saying that nothing is overdue.
func TestThePurgeDelaySaysNothingWithoutTheDatabase(t *testing.T) {
	t.Parallel()
	database := testenv.Database(t)
	gone, err := db.Open(context.Background(), database.App, "nacho-test-gone")
	if err != nil {
		t.Fatal(err)
	}
	gone.Close()
	if got, reported := purgeDelay(t, worker.NewSpacePurgeDelay(gone)); reported {
		t.Errorf("delay = %v without a database, want nothing", got)
	}
}

// The delay is that of the message that should have gone first, counted from when its period was over, or from when that
// period came into effect if that was later. What waits for somebody else is no delay: a period that does not apply yet,
// the entry of a call that runs, a placeholder.
func TestTheRetentionDelayIsThatOfTheMessageDueForLongest(t *testing.T) {
	t.Parallel()
	database := testenv.Database(t)
	owner := database.Owner(t)
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := owner.Exec(context.Background(), statement, args...); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	collector := worker.NewRetentionDelay(database.Pool)
	const hour, day = 60 * 60, 24 * 60 * 60
	expect := func(when string, want float64) {
		t.Helper()
		if got, reported := delay(t, "nacho_retention_delay_seconds", collector); !reported || got < want || got > want+60 {
			t.Errorf("%s the delay is %v s (reported %t), want %v", when, got, reported, want)
		}
	}
	space, member, channel, own := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	exec("insert into spaces (id, slug, name) values ($1, 'acme', 'Acme')", space)
	exec("insert into memberships (space_id, id, display_name, role, status) values ($1, $2, 'Ada', 'owner', 'active')", space, member)
	exec("insert into conversations (space_id, id, kind, name) values ($1, $2, 'public', 'town')", space, channel)
	exec("insert into conversations (space_id, id, kind, name) values ($1, $2, 'public', 'own')", space, own)
	say := func(conversation uuid.UUID, seq int, age string) uuid.UUID {
		t.Helper()
		id := uuid.New()
		exec(`insert into messages (space_id, id, conversation_id, seq, author_id, client_id, body, created_at)
			values ($1, $2, $3, $4, $5, gen_random_uuid(), 'hello', now() - $6::text::interval)`, space, id, conversation, seq, member, age)
		return id
	}
	oldest := say(channel, 1, "100 days")
	say(channel, 2, "92 days")
	expect("without a period", 0)
	exec("update spaces set channel_retention_days = 90, channel_retention_from = now() + interval '1 hour'")
	expect("while the period waits", 0)
	exec("update spaces set channel_retention_from = now() - interval '1 hour'")
	expect("an hour after the period came into effect", hour)
	exec("update spaces set channel_retention_from = now() - interval '30 days'")
	expect("long after", 10*day)
	exec("insert into calls (space_id, id, conversation_id, message_id, started_by) values ($1, gen_random_uuid(), $2, $3, $4)", space, channel, oldest, member)
	expect("while the oldest is a call that runs", 2*day)
	exec("update calls set ended_at = now()")
	exec("update messages set expired_at = now(), deleted_at = now(), body = '' where id = $1", oldest)
	expect("while the oldest is a placeholder", 2*day)
	say(own, 1, "95 days")
	expect("with a channel that follows the space", 5*day)
	exec("update conversations set retention_own = true where id = $1", own)
	expect("with a channel that keeps everything", 2*day)
	exec("delete from messages")
	expect("with nothing left", 0)
}

// The delay is that of the self-deleting message whose end came first; one whose end is still ahead does not count,
// however long ago whoever opened it could read it.
func TestTheSelfDeletingDelayIsThatOfTheMessageDueForLongest(t *testing.T) {
	t.Parallel()
	database := testenv.Database(t)
	owner := database.Owner(t)
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := owner.Exec(context.Background(), statement, args...); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	collector := worker.NewSelfDeletingDelay(database.Pool)
	expect := func(when string, want float64) {
		t.Helper()
		if got, reported := delay(t, "nacho_self_deleting_delay_seconds", collector); !reported || got < want || got > want+60 {
			t.Errorf("%s the delay is %v s (reported %t), want %v", when, got, reported, want)
		}
	}
	space, member, channel := uuid.New(), uuid.New(), uuid.New()
	exec("insert into spaces (id, slug, name) values ($1, 'acme', 'Acme')", space)
	exec("insert into memberships (space_id, id, display_name, role, status) values ($1, $2, 'Ada', 'owner', 'active')", space, member)
	exec("insert into conversations (space_id, id, kind, name) values ($1, $2, 'public', 'town')", space, channel)
	expect("without a message", 0)
	for i, ends := range []string{"1 hour", "-1 hour", "-3 hours"} {
		id := uuid.New()
		exec(`insert into messages (space_id, id, conversation_id, seq, author_id, client_id, body)
			values ($1, $2, $3, $4, $5, gen_random_uuid(), '')`, space, id, channel, i+1, member)
		exec(`insert into self_deleting_messages (space_id, message_id, body, readable_seconds, ends_at)
			values ($1, $2, 'secret', 60, now() + $3::text::interval)`, space, id, ends)
		if i == 0 {
			exec("insert into message_openings (space_id, message_id, member_id, opened_at) values ($1, $2, $3, now() - interval '2 days')", space, id, member)
			expect("with one whose end is ahead", 0)
		}
	}
	expect("with two that should be gone", 3*60*60)
}
