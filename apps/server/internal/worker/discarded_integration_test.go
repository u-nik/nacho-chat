//go:build integration

package worker_test

import (
	"context"
	"maps"
	"testing"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

// putFinished puts jobs of a kind in a final state, finished the given time ago.
func putFinished(t *testing.T, database *testenv.DB, kind, state, ago string, jobs int) {
	t.Helper()
	_, err := database.Pool.Exec(context.Background(), `
		insert into river.river_job (kind, args, queue, max_attempts, priority, state, scheduled_at, finalized_at)
		select $1, '{}', 'default', 25, 1, $2::text::river.river_job_state, now(), now() - $3::text::interval
		from generate_series(1, $4::int)`, kind, state, ago, jobs)
	if err != nil {
		t.Fatalf("put %d %s jobs of %s: %v", jobs, state, kind, err)
	}
}

// discarded is what a scrape reports: the number of every kind it names.
func discarded(t *testing.T, collector *worker.Discarded) map[string]float64 {
	t.Helper()
	registry := prometheus.NewRegistry()
	registry.MustRegister(collector)
	families, err := registry.Gather()
	if err != nil {
		t.Fatalf("Gather: %v", err)
	}
	result := map[string]float64{}
	for _, family := range families {
		if family.GetName() != "nacho_jobs_discarded" {
			t.Fatalf("unexpected metric %s", family.GetName())
		}
		for _, metric := range family.GetMetric() {
			labels := metric.GetLabel()
			if len(labels) != 1 || labels[0].GetName() != "kind" {
				t.Fatalf("labels = %v, want only the kind", labels)
			}
			result[labels[0].GetValue()] = metric.GetGauge().GetValue()
		}
	}
	return result
}

// What the queue gave up on within the last day counts, by kind; what it gave up on earlier, what ended
// otherwise and what still runs does not.
func TestDiscardedCountsTheJobsGivenUpWithinADay(t *testing.T) {
	t.Parallel()
	database := testenv.Database(t)
	putFinished(t, database, "conversation_purge", "discarded", "1 minute", 2)
	putFinished(t, database, "file_scan", "discarded", "23 hours", 1)
	putFinished(t, database, "file_scan", "discarded", "25 hours", 4)
	putFinished(t, database, "message_notify", "completed", "1 minute", 3)
	putFinished(t, database, "message_notify", "cancelled", "1 minute", 1)
	putJobs(t, database, "default", "retryable", 2)

	want := map[string]float64{"conversation_purge": 2, "file_scan": 1}
	if got := discarded(t, worker.NewDiscarded(database.Pool)); !maps.Equal(got, want) {
		t.Fatalf("discarded = %v, want %v", got, want)
	}
}

// A database that does not answer leaves the metric out, as for the backlog.
func TestDiscardedSaysNothingWithoutTheDatabase(t *testing.T) {
	t.Parallel()
	database := testenv.Database(t)
	putFinished(t, database, "file_scan", "discarded", "1 minute", 1)
	gone, err := db.Open(context.Background(), database.App, "nacho-test-gone")
	if err != nil {
		t.Fatal(err)
	}
	gone.Close()

	if got := discarded(t, worker.NewDiscarded(gone)); len(got) != 0 {
		t.Fatalf("discarded = %v without a database, want nothing", got)
	}
}
