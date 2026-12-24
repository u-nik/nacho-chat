package worker

import (
	"cmp"
	"context"
	"fmt"
	"time"

	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
)

const (
	// rescueAfter is how long a job stands as running before the queue takes it for one whose pod has died, and takes
	// it up again. The queue looks every 30 seconds: an email of the sign-in is out within five minutes of a crash
	// (docs/specification.md 5.9). A job that may take longer than that, less the margin, is left alone until its own
	// time and the margin are over.
	rescueAfter = 3 * time.Minute
	// rescueMargin is how long after the time of a job the queue still leaves it alone. A job whose time is up has to
	// end by itself first, and some then note that they failed: taken up again meanwhile, it would run twice at once.
	rescueMargin = time.Minute
)

// jobSet is every kind of job the worker role works.
type jobSet struct {
	workers *river.Workers
	kinds   map[string]jobKind
}

// jobKind is what the stop and the rescue rest on for one kind of job.
type jobKind struct {
	// timeout is how long an attempt may take.
	timeout time.Duration
	queue   string
}

func newJobSet() *jobSet {
	return &jobSet{workers: river.NewWorkers(), kinds: map[string]jobKind{}}
}

// rescuedAfter is how long a job of the kind stands as running at least before the queue takes it up again.
func (k jobKind) rescuedAfter() time.Duration {
	return max(rescueAfter, k.timeout+rescueMargin)
}

// add registers the worker of one kind of job.
func add[T river.JobArgs](set *jobSet, worker river.Worker[T]) error {
	var args T
	// The time of a kind is the same for all of its jobs.
	kind := jobKind{
		timeout: cmp.Or(worker.Timeout(&river.Job[T]{JobRow: &rivertype.JobRow{}}), river.JobTimeoutDefault),
		queue:   river.QueueDefault,
	}
	if kind.timeout < 0 {
		return fmt.Errorf("a job of the kind %s has no end: the queue could not tell when its pod has died", args.Kind())
	}
	if with, ok := any(args).(river.JobArgsWithInsertOpts); ok {
		kind.queue = cmp.Or(with.InsertOpts().Queue, river.QueueDefault)
	}
	if err := river.AddWorkerSafely[T](set.workers, &timedWorker[T]{Worker: worker, timeout: kind.timeout}); err != nil {
		return err
	}
	set.kinds[args.Kind()] = kind
	return nil
}

// timedWorker bounds the work of a job with its own time and tells River a longer one: River takes a job up again as
// soon as the time it knows of is over, and the margin has to lie in between.
type timedWorker[T river.JobArgs] struct {
	river.Worker[T]
	timeout time.Duration
}

func (w *timedWorker[T]) Timeout(*river.Job[T]) time.Duration { return w.timeout + rescueMargin }

func (w *timedWorker[T]) Work(ctx context.Context, job *river.Job[T]) error {
	ctx, cancel := context.WithTimeout(ctx, w.timeout)
	defer cancel()
	return w.Worker.Work(ctx, job)
}
