//go:build integration

package worker_test

import (
	"bytes"
	"context"
	"log/slog"
	"maps"
	"strings"
	"testing"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

// putJobs puts jobs in a queue in the state given, the way River keeps them there.
func putJobs(t *testing.T, database *testenv.DB, queue, state string, jobs int) {
	t.Helper()
	_, err := database.Pool.Exec(context.Background(), `
		insert into river.river_job (kind, args, queue, max_attempts, priority, state, scheduled_at, finalized_at)
		select 'backlog_test', '{}', $1, 25, 1, $2::text::river.river_job_state,
		       case when $2::text = 'scheduled' then now() + interval '1 hour' else now() end,
		       case when $2::text = 'completed' then now() end
		from generate_series(1, $3::int)`, queue, state, jobs)
	if err != nil {
		t.Fatalf("put %d %s jobs in %s: %v", jobs, state, queue, err)
	}
}

// waiting is what a scrape of the backlog reports: the number of every queue it names.
func waiting(t *testing.T, backlog *worker.Backlog) map[string]float64 {
	t.Helper()
	registry := prometheus.NewRegistry()
	registry.MustRegister(backlog)
	families, err := registry.Gather()
	if err != nil {
		t.Fatalf("Gather: %v", err)
	}
	result := map[string]float64{}
	for _, family := range families {
		if family.GetName() != "nacho_jobs_waiting" {
			t.Fatalf("unexpected metric %s", family.GetName())
		}
		for _, metric := range family.GetMetric() {
			labels := metric.GetLabel()
			if len(labels) != 1 || labels[0].GetName() != "queue" {
				t.Fatalf("labels = %v, want only the queue", labels)
			}
			result[labels[0].GetValue()] = metric.GetGauge().GetValue()
		}
	}
	return result
}

// The backlog is what is ready and no worker has taken: not what runs, waits for its time or its next
// attempt, or is done. Every queue of the role is named, also an empty one, but that of the search engine, and no
// other.
func TestBacklogCountsTheReadyJobsOfEveryQueue(t *testing.T) {
	t.Parallel()
	database := testenv.Database(t)
	putJobs(t, database, "default", "available", 3)
	putJobs(t, database, "default", "running", 2)
	putJobs(t, database, "default", "scheduled", 1)
	putJobs(t, database, "default", "retryable", 1)
	putJobs(t, database, "default", "completed", 4)
	putJobs(t, database, "images", "available", 1)
	putJobs(t, database, "digests", "scheduled", 2)
	putJobs(t, database, "scans", "available", 2)
	putJobs(t, database, "elsewhere", "available", 5)
	// More pods would not bring back a search engine that these wait for.
	putJobs(t, database, "search", "available", 6)
	// Put off for a few seconds, as a call of an event subscription that waits for its turn: River calls it available
	// at once, but it is not due.
	putJobs(t, database, "webhooks", "available", 3)
	if _, err := database.Pool.Exec(context.Background(), "update river.river_job set scheduled_at = now() + interval '1 hour' where queue = 'webhooks'"); err != nil {
		t.Fatal(err)
	}

	want := map[string]float64{"buttons": 0, "calls": 0, "default": 3, "digests": 0, "forwards": 0, "images": 1, "imports": 0, "maintenance": 0, "previews": 0, "push": 0, "scans": 2, "sign_in": 0, "triggers": 0, "webhooks": 0, "workflow_requests": 0, "workflows": 0}
	if got := waiting(t, worker.NewBacklog(database.Pool)); !maps.Equal(got, want) {
		t.Fatalf("waiting = %v, want %v", got, want)
	}
}

// However far a queue has fallen behind, the count stops at the limit, and the other queues keep theirs.
func TestBacklogStopsCountingAtTheLimit(t *testing.T) {
	t.Parallel()
	database := testenv.Database(t)
	putJobs(t, database, "default", "available", worker.BacklogLimit+7)
	putJobs(t, database, "push", "available", 2)

	want := map[string]float64{"buttons": 0, "calls": 0, "default": worker.BacklogLimit, "digests": 0, "forwards": 0, "images": 0, "imports": 0, "maintenance": 0, "previews": 0, "push": 2, "scans": 0, "sign_in": 0, "triggers": 0, "webhooks": 0, "workflow_requests": 0, "workflows": 0}
	if got := waiting(t, worker.NewBacklog(database.Pool)); !maps.Equal(got, want) {
		t.Fatalf("waiting = %v, want %v", got, want)
	}
}

// A database that does not answer leaves the metric out: The scrape still succeeds and says nothing about
// the queues instead of a number that is not true.
func TestBacklogSaysNothingWithoutTheDatabase(t *testing.T) {
	t.Parallel()
	database := testenv.Database(t)
	putJobs(t, database, "default", "available", 3)
	gone, err := db.Open(context.Background(), database.App, "nacho-test-gone")
	if err != nil {
		t.Fatal(err)
	}
	gone.Close()

	if got := waiting(t, worker.NewBacklog(gone)); len(got) != 0 {
		t.Fatalf("waiting = %v without a database, want nothing", got)
	}
}

// While the database is down, every scrape fails to count; the log says so once a minute, not every time.
func TestBacklogWarnsSeldomWithoutTheDatabase(t *testing.T) { //nolint:paralleltest // replaces the log of the process
	database := testenv.Database(t)
	gone, err := db.Open(context.Background(), database.App, "nacho-test-gone")
	if err != nil {
		t.Fatal(err)
	}
	gone.Close()
	var logged bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logged, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })

	backlog := worker.NewBacklog(gone)
	for range 5 {
		waiting(t, backlog)
	}
	if n := strings.Count(logged.String(), "waiting jobs not counted"); n != 1 {
		t.Errorf("five scrapes without a database logged %d warnings, want 1:\n%s", n, logged.String())
	}
}
