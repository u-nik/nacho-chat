package ops

import (
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// While a store is down every job or scrape would say so; one line a minute is enough.
func TestSeldomLetsOneCallThroughPerSpan(t *testing.T) {
	var gate Seldom
	start := time.Date(2026, 12, 6, 10, 0, 0, 0, time.UTC)
	if !gate.Due(start, time.Minute) {
		t.Fatal("the first call is held back")
	}
	if gate.Due(start.Add(59*time.Second), time.Minute) {
		t.Error("a second call within the span went through")
	}
	if !gate.Due(start.Add(time.Minute), time.Minute) {
		t.Error("the call after the span is held back")
	}

	// Of calls at the same moment, one goes through.
	var fresh Seldom
	var through atomic.Int32
	var wg sync.WaitGroup
	for range 50 {
		wg.Go(func() {
			if fresh.Due(start, time.Minute) {
				through.Add(1)
			}
		})
	}
	wg.Wait()
	if through.Load() != 1 {
		t.Errorf("%d of 50 calls at once went through, want 1", through.Load())
	}
}
