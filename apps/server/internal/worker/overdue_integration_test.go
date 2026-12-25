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
	registry := prometheus.NewRegistry()
	registry.MustRegister(collector)
	families, err := registry.Gather()
	if err != nil {
		t.Fatalf("Gather: %v", err)
	}
	if len(families) == 0 {
		return 0, false
	}
	if len(families) != 1 || families[0].GetName() != "nacho_space_purge_delay_seconds" || len(families[0].GetMetric()) != 1 {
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
