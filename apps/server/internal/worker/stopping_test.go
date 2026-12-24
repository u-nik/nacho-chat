package worker

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
)

func TestTheStopCostsAJobNoAttempt(t *testing.T) {
	stopped, stop := context.WithCancel(t.Context())
	stop()
	broken := errors.New("mail: message: i/o timeout")
	for name, c := range map[string]struct {
		ctx      context.Context
		err      error
		stopping bool
	}{
		"done":                       {stopped, nil, false},
		"cut off with its own words": {stopped, broken, true},
		"cut off":                    {stopped, context.Canceled, true},
		"waits for later":            {stopped, river.JobSnooze(time.Minute), false},
		"gave up for good":           {stopped, river.JobCancel(broken), false},
		"failed while it ran":        {t.Context(), broken, false},
	} {
		watched := &watchJobs{}
		job := &rivertype.JobRow{ID: 7, Kind: "test", Attempt: 3, MaxAttempts: 3}
		err := watched.Work(c.ctx, job, func(context.Context) error {
			if got := watched.kinds(); len(got) != 1 || got[0] != "test" {
				t.Errorf("%s: running = %v", name, got)
			}
			return c.err
		})
		// River puts a job back if its error says that the context was cancelled.
		if got := errors.Is(err, context.Canceled); got != c.stopping {
			t.Errorf("%s: %v counts as cut off = %v, want %v", name, err, got, c.stopping)
		}
		if !errors.Is(err, c.err) {
			t.Errorf("%s: %v no longer says %v", name, err, c.err)
		}
		if got := watched.kinds(); len(got) != 0 {
			t.Errorf("%s: still running = %v", name, got)
		}
	}
}

func TestRescuesAreReadFromTheMetadata(t *testing.T) {
	for metadata, want := range map[string][2]int{
		``:                            {0, 0},
		`{}`:                          {0, 0},
		`{"river:rescue_count": 2}`:   {2, 0},
		`{"river:rescue_count": "x"}`: {0, 0},
		`{"river:rescue_count": 2, "nacho:rescues_told": 1, "traceparent": "00-x"}`: {2, 1},
	} {
		if rescues, told := rescuesOf([]byte(metadata)); rescues != want[0] || told != want[1] {
			t.Errorf("%s: %d rescues, %d told; want %v", metadata, rescues, told, want)
		}
	}
}
