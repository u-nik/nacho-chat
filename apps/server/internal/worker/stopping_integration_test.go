//go:build integration

package worker

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

// quickArgs is a job with the time of most jobs, longArgs one that may take longer than rescueAfter.
type quickArgs struct {
	Name string `json:"name"`
}

func (quickArgs) Kind() string { return "test_quick" }

type longArgs struct {
	Name string `json:"name"`
}

func (longArgs) Kind() string { return "test_long" }

const longTime = 5 * time.Minute

type testWorker[T river.JobArgs] struct {
	river.WorkerDefaults[T]
	timeout time.Duration
	work    func(ctx context.Context, job *river.Job[T]) error
}

func (w *testWorker[T]) Timeout(*river.Job[T]) time.Duration { return w.timeout }

func (w *testWorker[T]) Work(ctx context.Context, job *river.Job[T]) error { return w.work(ctx, job) }

// pod is a client that works test jobs with what a pod of the role has.
type pod struct {
	// started names the jobs in the order the pod took them.
	started chan string
	stop    context.CancelFunc
	ended   chan error
}

// The wait and the time for cancelled jobs of a pod in these tests.
const (
	testWait   = 500 * time.Millisecond
	testCancel = 1500 * time.Millisecond
)

// startPod starts a pod whose jobs do work.
func startPod(t *testing.T, database *testenv.DB, work func(ctx context.Context, name string) error) *pod {
	t.Helper()
	p := &pod{started: make(chan string, 100), ended: make(chan error, 1)}
	set := newJobSet()
	quick := &testWorker[quickArgs]{work: func(ctx context.Context, job *river.Job[quickArgs]) error {
		p.started <- job.Args.Name
		return work(ctx, job.Args.Name)
	}}
	long := &testWorker[longArgs]{timeout: longTime, work: func(ctx context.Context, job *river.Job[longArgs]) error {
		p.started <- job.Args.Name
		return work(ctx, job.Args.Name)
	}}
	if err := errors.Join(add(set, quick), add(set, long)); err != nil {
		t.Fatal(err)
	}
	client, err := newClient(database.Pool, set, testWait, testCancel, nil)
	if err != nil {
		t.Fatal(err)
	}
	var ctx context.Context
	ctx, p.stop = context.WithCancel(context.Background())
	returned := make(chan struct{})
	go func() {
		p.ended <- Run(ctx, client)
		close(returned)
	}()
	// What is left of a pod would go on in the next test, with its log and without its database.
	t.Cleanup(func() {
		p.stop()
		<-returned
		select {
		case <-client.river.Stopped():
		case <-time.After(20 * time.Second):
			t.Error("the client of a pod still runs after its test")
		}
	})
	return p
}

// takes waits until the pod takes the job.
func (p *pod) takes(t *testing.T, name string) {
	t.Helper()
	select {
	case got := <-p.started:
		if got != name {
			t.Fatalf("the pod took the job %q, want %q", got, name)
		}
	case <-time.After(20 * time.Second):
		t.Fatalf("the pod did not take the job %q", name)
	}
}

// ends waits until the pod has stopped.
func (p *pod) ends(t *testing.T) {
	t.Helper()
	select {
	case err := <-p.ended:
		if err != nil {
			t.Fatalf("Run: %v", err)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("the pod did not stop")
	}
}

func queueJob(t *testing.T, database *testenv.DB, args river.JobArgs, attempts int) int64 {
	t.Helper()
	jobs, err := NewInserter(database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	result, err := jobs.Insert(context.Background(), args, &river.InsertOpts{MaxAttempts: attempts})
	if err != nil {
		t.Fatal(err)
	}
	return result.Job.ID
}

type jobState struct {
	state   string
	attempt int
	errors  int
}

func stateOf(t *testing.T, database *testenv.DB, id int64) jobState {
	t.Helper()
	var s jobState
	err := database.Pool.QueryRow(context.Background(),
		`select state::text, attempt, coalesce(cardinality(errors), 0) from river.river_job where id = $1`, id).
		Scan(&s.state, &s.attempt, &s.errors)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func becomes(t *testing.T, database *testenv.DB, id int64, want jobState) {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for {
		got := stateOf(t, database, id)
		if got == want {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("job %d is %+v, want %+v", id, got, want)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// leaveRunning makes a job one of a pod that died a while after it took the job.
func leaveRunning(t *testing.T, database *testenv.DB, id int64, ago time.Duration) {
	t.Helper()
	_, err := database.Pool.Exec(context.Background(), `
		update river.river_job set state = 'running', attempt = 1, attempted_by = array['a pod that died'],
		       attempted_at = now() - make_interval(secs => $2)
		where id = $1`, id, ago.Seconds())
	if err != nil {
		t.Fatal(err)
	}
}

// logged is what the server logs, for tests that read it while the jobs write.
type logged struct {
	mu   sync.Mutex
	text bytes.Buffer
}

func (l *logged) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.text.Write(p)
}

// lines are the lines that hold every one of the parts.
func (l *logged) lines(parts ...string) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	n := 0
	for line := range strings.Lines(l.text.String()) {
		holds := true
		for _, part := range parts {
			holds = holds && strings.Contains(line, part)
		}
		if holds {
			n++
		}
	}
	return n
}

func captureLog(t *testing.T) *logged {
	t.Helper()
	l := &logged{}
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(l, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })
	return l
}

func finishes(context.Context, string) error { return nil }

// A rollout: the pod that stops cancels the job it is on, and another works it at once. The job had its last attempt
// and keeps it, whatever it says went wrong.
func TestAJobOfAStoppingPodIsWorkedByAnotherAtOnce(t *testing.T) { //nolint:paralleltest // replaces the log of the process
	log := captureLog(t)
	database := testenv.Database(t)
	old := startPod(t, database, func(ctx context.Context, _ string) error {
		<-ctx.Done()
		return errors.New("mail: message: i/o timeout")
	})
	id := queueJob(t, database, quickArgs{Name: "cut off"}, 1)
	old.takes(t, "cut off")

	other := startPod(t, database, finishes)
	old.stop()
	stopped := time.Now()
	other.takes(t, "cut off")
	if waited := time.Since(stopped); waited > testWait+5*time.Second {
		t.Errorf("the other pod took the job %s after the stop, want seconds", waited)
	}
	becomes(t, database, id, jobState{state: "completed", attempt: 1})
	old.ends(t)
	// River's own line; docs/specification.md 5.9 names it.
	if n := log.lines("Job stopped due to client shutdown; retrying", "job_kind=test_quick"); n != 1 {
		t.Errorf("the log tells %d times that the job was put back, want once", n)
	}
	if n := log.lines("job taken up again after its pod ended"); n != 0 {
		t.Errorf("the log tells of %d rescues, want none", n)
	}
}

// What is nearly done gets to its end: the pod waits before it cancels, and takes nothing new meanwhile.
func TestAStoppingPodLetsAJobFinishAndTakesNoOther(t *testing.T) {
	t.Parallel()
	database := testenv.Database(t)
	release := make(chan struct{})
	old := startPod(t, database, func(ctx context.Context, _ string) error {
		select {
		case <-release:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	})
	first := queueJob(t, database, quickArgs{Name: "nearly done"}, 1)
	old.takes(t, "nearly done")
	old.stop()
	time.Sleep(testWait / 5)
	second := queueJob(t, database, quickArgs{Name: "too late"}, 1)
	close(release)
	old.ends(t)
	if got, want := stateOf(t, database, first), (jobState{state: "completed", attempt: 1}); got != want {
		t.Errorf("the job that was nearly done is %+v, want %+v", got, want)
	}
	if got, want := stateOf(t, database, second), (jobState{state: "available"}); got != want {
		t.Errorf("the job that came during the stop is %+v, want %+v", got, want)
	}
}

// A job that does not listen to its context holds up no pod. It stands as running until its time is over, and then
// another pod takes it up; the log says once which one it was.
func TestAJobThatIgnoresTheStopIsTakenUpLater(t *testing.T) { //nolint:paralleltest // replaces the log of the process
	log := captureLog(t)
	database := testenv.Database(t)
	release := make(chan struct{})
	old := startPod(t, database, func(context.Context, string) error {
		<-release
		return nil
	})
	t.Cleanup(func() { close(release) })
	id := queueJob(t, database, quickArgs{Name: "deaf"}, 5)
	old.takes(t, "deaf")
	stopped := time.Now()
	old.stop()
	old.ends(t)
	if took := time.Since(stopped); took > testWait+testCancel+2*time.Second {
		t.Errorf("the pod took %s to stop", took)
	}
	if n := log.lines("the pod ends without the jobs that still run", "test_quick"); n != 1 {
		t.Errorf("the log names the job left behind %d times, want once", n)
	}
	if got, want := stateOf(t, database, id), (jobState{state: "running", attempt: 1}); got != want {
		t.Fatalf("the job left behind is %+v, want %+v", got, want)
	}

	leaveRunning(t, database, id, rescueAfter)
	attempts := 0
	other := startPod(t, database, func(context.Context, string) error {
		if attempts++; attempts < 3 {
			// It comes again on its own, and the log does not tell of the same rescue every time.
			return river.JobSnooze(0)
		}
		return nil
	})
	for range 3 {
		other.takes(t, "deaf")
	}
	becomes(t, database, id, jobState{state: "completed", attempt: 2, errors: 1})
	if n := log.lines("job taken up again after its pod ended without it", "kind=test_quick"); n != 1 {
		t.Errorf("the log tells of the rescue %d times, want once", n)
	}
}

// A crash: the jobs of a pod that is gone stand as running, and the queue takes them up once their pod must be dead. A
// job that may still run is left alone, also with the margin after its time.
func TestAJobOfADeadPodIsTakenUpAgain(t *testing.T) {
	t.Parallel()
	database := testenv.Database(t)
	alone := map[string]int64{
		"quick, just begun":        queueJob(t, database, quickArgs{Name: "quick, just begun"}, 5),
		"long, in its time":        queueJob(t, database, longArgs{Name: "long, in its time"}, 5),
		"long, its time just over": queueJob(t, database, longArgs{Name: "long, its time just over"}, 5),
	}
	leaveRunning(t, database, alone["quick, just begun"], rescueAfter-time.Minute)
	leaveRunning(t, database, alone["long, in its time"], rescueAfter+time.Minute)
	leaveRunning(t, database, alone["long, its time just over"], longTime+rescueMargin/3)
	quick := queueJob(t, database, quickArgs{Name: "quick"}, 5)
	leaveRunning(t, database, quick, rescueAfter)
	long := queueJob(t, database, longArgs{Name: "long"}, 5)
	leaveRunning(t, database, long, longTime+rescueMargin)

	startPod(t, database, finishes)
	becomes(t, database, quick, jobState{state: "completed", attempt: 2, errors: 1})
	becomes(t, database, long, jobState{state: "completed", attempt: 2, errors: 1})
	for name, id := range alone {
		if got, want := stateOf(t, database, id), (jobState{state: "running", attempt: 1}); got != want {
			t.Errorf("%s: %+v, want %+v", name, got, want)
		}
	}
}
