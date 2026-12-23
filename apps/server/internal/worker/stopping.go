package worker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"sync"

	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
)

const (
	// rescuesKey is where River counts in the metadata of a job how often it took the job up again because it stood as
	// running for too long. TestAJobOfADeadPodIsTakenUpAgain fails if a new version of River no longer does.
	rescuesKey = "river:rescue_count"
	// rescuesToldKey is how many of them the log has told of. Without it, a job that comes again and again on its own,
	// such as the check of a call, would tell of the same one every time.
	rescuesToldKey = "nacho:rescues_told"
)

// watchJobs follows the jobs a pod works, for the moments in which one does not get to its end by itself
// (docs/specification.md 5.9). It says in the log which jobs were left standing by a pod that ended without them, and it
// knows which run right now.
//
// It also sees to it that a job which the stop cut off loses no attempt. River puts such a job back by itself, but only
// if its error says that the context was cancelled; a mail server or an address outside answers a cancelled job with
// errors of their own. River also logs each job it puts back.
type watchJobs struct {
	river.WorkerMiddlewareDefaults

	mu      sync.Mutex
	running map[int64]string
}

func (w *watchJobs) Work(ctx context.Context, job *rivertype.JobRow, doInner func(context.Context) error) error {
	if rescues, told := rescuesOf(job.Metadata); rescues > told {
		slog.WarnContext(ctx, "job taken up again after its pod ended without it", "kind", job.Kind, "queue", job.Queue,
			"jobId", job.ID, "attempt", job.Attempt)
		if err := river.MetadataSet(ctx, rescuesToldKey, rescues); err != nil {
			return fmt.Errorf("note the rescue of a job: %w", err)
		}
	}
	w.begin(job)
	defer w.end(job)
	err := doInner(ctx)
	if err == nil || !queue.Stopped(ctx) {
		return err
	}
	// A job that waits for later, or that has given up for good, says so itself.
	var (
		snooze *rivertype.JobSnoozeError
		cancel *rivertype.JobCancelError
	)
	if errors.As(err, &snooze) || errors.As(err, &cancel) {
		return err
	}
	if errors.Is(err, context.Canceled) {
		return err
	}
	return fmt.Errorf("%w: %w", context.Canceled, err)
}

// rescuesOf reads from the metadata of a job how often it was taken up again, and of how many the log has told.
func rescuesOf(metadata []byte) (rescues, told int) {
	var counts map[string]json.RawMessage
	if json.Unmarshal(metadata, &counts) != nil {
		return 0, 0
	}
	// What is no number, or not there, counts as none.
	_ = json.Unmarshal(counts[rescuesKey], &rescues)
	_ = json.Unmarshal(counts[rescuesToldKey], &told)
	return rescues, told
}

func (w *watchJobs) begin(job *rivertype.JobRow) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.running == nil {
		w.running = map[int64]string{}
	}
	w.running[job.ID] = job.Kind
}

func (w *watchJobs) end(job *rivertype.JobRow) {
	w.mu.Lock()
	defer w.mu.Unlock()
	delete(w.running, job.ID)
}

// kinds are the kinds of the jobs that run right now, one entry for each job.
func (w *watchJobs) kinds() []string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return slices.Sorted(maps.Values(w.running))
}
