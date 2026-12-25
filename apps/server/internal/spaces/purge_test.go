package spaces

import (
	"testing"
	"time"

	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
)

// A removal that keeps failing is tried again ever later, but at least every hour: the runbook of the alert relies on it.
func TestARemovalIsTriedAgainWithinTheHour(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	worker := NewRemovalWorker(nil, nil)
	worker.now = func() time.Time { return now }
	for attempt, want := range map[int]time.Duration{1: time.Second, 3: 81 * time.Second, 7: 2401 * time.Second, 8: time.Hour, 25: time.Hour} {
		job := &river.Job[RemovalArgs]{JobRow: &rivertype.JobRow{Attempt: attempt}}
		if got := worker.NextRetry(job).Sub(now); got != want {
			t.Errorf("after attempt %d the next one comes in %s, want %s", attempt, got, want)
		}
	}
}
