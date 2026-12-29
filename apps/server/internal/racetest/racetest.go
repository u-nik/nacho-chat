// Package racetest tells tests whether they are built with the race detector, as `task test:integration` builds them.
package racetest

import "testing"

// SkipCostly skips a test with the race detector that only computes in one goroutine and takes seconds with it: the
// detector finds nothing there and makes it about fifteen times as long, which takes the processors from the
// integration tests. `task check` runs the same test without it. A test in which goroutines meet never calls this.
func SkipCostly(t *testing.T) {
	t.Helper()
	if Enabled {
		t.Skip("computes for long in one goroutine: runs without the race detector (task check)")
	}
}
