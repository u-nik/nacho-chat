package worker

import "testing"

// Every queue that waits outside is one that exists: a name that no longer fits would count its jobs in full, or hide
// a queue that needs its connections.
func TestThePoolCountsEveryQueue(t *testing.T) {
	all := queues()
	inDatabase := queueConnections
	for _, name := range waitingOutside() {
		if _, ok := all[name]; !ok {
			t.Errorf("waitingOutside names %q, which is no queue", name)
		}
		delete(all, name)
	}
	for _, queue := range all {
		inDatabase += queue.MaxWorkers
	}
	// Each job in the database has its connection, and those outside share at least one per queue.
	if got, least := int(PoolSize()), inDatabase+len(waitingOutside()); got < least {
		t.Errorf("PoolSize = %d, want at least %d", got, least)
	}
}
