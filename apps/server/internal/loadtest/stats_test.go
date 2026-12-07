package loadtest

import (
	"sync"
	"testing"
	"time"
)

func TestSummaryTakesTheNearestRank(t *testing.T) {
	var sample Sample
	for i := 100; i >= 1; i-- {
		sample.Add(time.Duration(i) * time.Millisecond)
	}
	got := sample.Summary()
	want := Summary{Count: 100, P50: 50 * time.Millisecond, P95: 95 * time.Millisecond, P99: 99 * time.Millisecond, Max: 100 * time.Millisecond}
	if got != want {
		t.Fatalf("Summary() = %+v, want %+v", got, want)
	}
}

func TestSummaryOfFewValuesNeverReadsPastThem(t *testing.T) {
	var sample Sample
	sample.Add(3 * time.Millisecond)
	sample.Add(time.Millisecond)
	got := sample.Summary()
	if got.P50 != time.Millisecond || got.P95 != 3*time.Millisecond || got.P99 != 3*time.Millisecond {
		t.Fatalf("Summary() = %+v, want p50 1ms and p95, p99 3ms", got)
	}
	if empty := (&Sample{}).Summary(); empty != (Summary{}) {
		t.Fatalf("Summary() of nothing = %+v, want zero", empty)
	}
}

func TestSampleTakesValuesFromManyGoroutines(t *testing.T) {
	var sample Sample
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			for range 1000 {
				sample.Add(time.Millisecond)
			}
		})
	}
	wg.Wait()
	if got := sample.Summary().Count; got != 8000 {
		t.Fatalf("Count = %d, want 8000", got)
	}
}
