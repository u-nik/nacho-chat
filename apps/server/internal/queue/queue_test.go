package queue

import (
	"context"
	"errors"
	"testing"
	"testing/synctest"
	"time"

	"github.com/riverqueue/river/rivertype"
)

func TestOnlyTheStopOfThePodCountsAsStopped(t *testing.T) {
	running := t.Context()
	stopped, stop := context.WithCancelCause(running)
	stop(errors.New("stop initiated"))
	// As a worker sees it: below the context the pod cancels lies the one with the time of the job.
	timed, cancelTimed := context.WithTimeout(stopped, time.Hour)
	defer cancelTimed()
	late, cancelLate := context.WithDeadline(running, time.Now().Add(-time.Second))
	defer cancelLate()
	cancelled, cancel := context.WithCancelCause(running)
	cancel(rivertype.ErrJobCancelledRemotely)

	for name, c := range map[string]struct {
		ctx  context.Context
		want bool
	}{
		"running":           {running, false},
		"pod stops":         {stopped, true},
		"with a time":       {timed, true},
		"time is up":        {late, false},
		"cancelled by hand": {cancelled, false},
	} {
		if got := Stopped(c.ctx); got != c.want {
			t.Errorf("%s: Stopped = %v, want %v", name, got, c.want)
		}
		last := &rivertype.JobRow{Attempt: 5, MaxAttempts: 5}
		if got := LastAttempt(c.ctx, last); got == c.want {
			t.Errorf("%s: LastAttempt of attempt 5 of 5 = %v, want %v", name, got, !c.want)
		}
		if LastAttempt(c.ctx, &rivertype.JobRow{Attempt: 4, MaxAttempts: 5}) {
			t.Errorf("%s: attempt 4 of 5 counts as the last", name)
		}
	}
}

func TestALastingContextEndsAFewSecondsAfterItsJob(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, stop := context.WithCancel(t.Context())
		lasting, cancel := Lasting(ctx)
		defer cancel()
		time.Sleep(time.Hour)
		if err := lasting.Err(); err != nil {
			t.Fatalf("ended while the job runs: %v", err)
		}
		stop()
		time.Sleep(lastingGrace - time.Millisecond)
		if err := lasting.Err(); err != nil {
			t.Fatalf("ended before its grace was over: %v", err)
		}
		time.Sleep(2 * time.Millisecond)
		synctest.Wait()
		if lasting.Err() == nil {
			t.Fatal("goes on after its grace")
		}
	})
}

// Whoever is done early leaves nothing behind that waits for the end of the job.
func TestALastingContextEndsWithItsCancel(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, stop := context.WithCancel(t.Context())
		first, cancelFirst := Lasting(ctx)
		second, cancelSecond := Lasting(ctx)
		cancelFirst()
		if first.Err() == nil {
			t.Fatal("goes on after its cancel")
		}
		stop()
		synctest.Wait()
		cancelSecond()
		if second.Err() == nil {
			t.Fatal("goes on after its cancel in the grace")
		}
	})
}
