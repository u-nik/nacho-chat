// Package queue holds what the jobs of several packages share about the queue in PostgreSQL (River): the queue of the
// maintenance jobs, and how a job tells that its pod is stopping (docs/specification.md 5.9).
package queue

import (
	"context"
	"errors"
	"time"

	"github.com/riverqueue/river/rivertype"
)

// Maintenance is the queue of the jobs that clean up, purge and sweep. Nobody waits for one of them, and some take
// minutes: in a queue of their own, they take no slot from the notifications. A worker of the release before the queue
// does not work it; what is queued there waits for a new one.
const Maintenance = "maintenance"

// lastingGrace is how much longer a context of Lasting goes on: enough for a short transaction, and well within the
// time a stopping pod gives the jobs it cancelled (internal/worker).
const lastingGrace = 5 * time.Second

// Stopped reports whether the job of ctx was cancelled because its pod stops. The job goes back into the queue then
// and is taken up again at once, without losing an attempt: what kept it from its end says nothing about what it
// handled, and must not be noted as a failure. A job whose own time is up, or that somebody cancelled, is not stopped.
func Stopped(ctx context.Context) bool {
	return errors.Is(ctx.Err(), context.Canceled) && !errors.Is(context.Cause(ctx), rivertype.ErrJobCancelledRemotely)
}

// LastAttempt reports whether the queue gives the job up if this attempt fails. An attempt that a stopping pod cut
// short does not count, so it is never the last.
func LastAttempt(ctx context.Context, job *rivertype.JobRow) bool {
	return job.Attempt >= job.MaxAttempts && !Stopped(ctx)
}

// Lasting returns a context for noting what a job has already done outside of the database, such as an email that went
// out: it goes on for a few seconds after ctx has ended. Without the note, the job would do it a second time.
func Lasting(ctx context.Context) (context.Context, context.CancelFunc) {
	lasting, cancel := context.WithCancel(context.WithoutCancel(ctx))
	release := context.AfterFunc(ctx, func() {
		timer := time.NewTimer(lastingGrace)
		defer timer.Stop()
		select {
		case <-timer.C:
			cancel()
		case <-lasting.Done():
		}
	})
	return lasting, func() {
		release()
		cancel()
	}
}
