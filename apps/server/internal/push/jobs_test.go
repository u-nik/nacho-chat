package push

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/quiet"
)

// browsers stands in for the table of addresses: what an account signed up with, and what was dropped.
type browsers struct {
	rows    []dbgen.ListPushSubscriptionsRow
	listed  []dbgen.ListPushSubscriptionsParams
	dropped []string
	fail    error
}

func (b *browsers) ListPushSubscriptions(_ context.Context, arg dbgen.ListPushSubscriptionsParams) ([]dbgen.ListPushSubscriptionsRow, error) {
	b.listed = append(b.listed, arg)
	return b.rows, b.fail
}

func (b *browsers) DropPushSubscription(_ context.Context, arg dbgen.DropPushSubscriptionParams) error {
	b.dropped = append(b.dropped, arg.Endpoint)
	return nil
}

// answering is a push service that answers each address with the status the test gave its last segment.
func answering(t *testing.T, statuses map[string]int) (sender *Sender, endpoint func(name string) string, called func() []string) {
	t.Helper()
	var mu sync.Mutex
	var calls []string
	sender, base := service(t, func(w http.ResponseWriter, r *http.Request) {
		name := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
		mu.Lock()
		calls = append(calls, name)
		mu.Unlock()
		w.WriteHeader(statuses[name])
	})
	prefix := strings.TrimSuffix(base, "abc")
	return sender, func(name string) string { return prefix + name }, func() []string {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(calls)
	}
}

func wake(worker *WakeWorker, account uuid.UUID) error {
	return worker.Work(context.Background(), &river.Job[WakeArgs]{Args: WakeArgs{AccountID: account}})
}

func TestAWakeReachesEveryBrowserOfTheAccount(t *testing.T) {
	sender, endpoint, called := answering(t, map[string]int{"laptop": http.StatusCreated, "phone": http.StatusCreated})
	table := &browsers{rows: []dbgen.ListPushSubscriptionsRow{
		{SessionID: uuid.New(), Endpoint: endpoint("laptop")}, {SessionID: uuid.New(), Endpoint: endpoint("phone")},
	}}
	account := uuid.New()
	if err := wake(NewWakeWorker(table, sender), account); err != nil {
		t.Fatal(err)
	}
	// The browsers are woken side by side: in which order is open.
	if got := called(); !slices.Equal(slices.Sorted(slices.Values(got)), []string{"laptop", "phone"}) {
		t.Errorf("woken: %v", got)
	}
	if len(table.listed) != 1 || table.listed[0].AccountID != account || table.listed[0].MaxRows != MaxSubscriptionsPerAccount {
		t.Errorf("asked for %+v", table.listed)
	}
	if len(table.dropped) != 0 {
		t.Errorf("dropped %v", table.dropped)
	}
}

// An address the push service forgot goes; that is no failure of the job.
func TestAWakeDropsWhatThePushServiceForgot(t *testing.T) {
	sender, endpoint, _ := answering(t, map[string]int{"old": http.StatusGone, "older": http.StatusNotFound})
	table := &browsers{rows: []dbgen.ListPushSubscriptionsRow{
		{SessionID: uuid.New(), Endpoint: endpoint("old")}, {SessionID: uuid.New(), Endpoint: endpoint("older")},
		// Stored while another list of push services was in force.
		{SessionID: uuid.New(), Endpoint: "https://no-longer-allowed.example/abc"},
	}}
	if err := wake(NewWakeWorker(table, sender), uuid.New()); err != nil {
		t.Fatalf("a wake that only found forgotten addresses failed: %v", err)
	}
	if want := []string{endpoint("old"), endpoint("older"), "https://no-longer-allowed.example/abc"}; !slices.Equal(table.dropped, want) {
		t.Errorf("dropped %v, want %v", table.dropped, want)
	}
}

// Trying again wakes anew whoever was reached. So the job fails, and is repeated, only when it reached
// nobody.
func TestAWakeIsRepeatedOnlyWhenItReachedNobody(t *testing.T) {
	sender, endpoint, called := answering(t, map[string]int{"laptop": http.StatusCreated, "phone": http.StatusServiceUnavailable, "tablet": http.StatusTooManyRequests})
	row := func(name string) dbgen.ListPushSubscriptionsRow {
		return dbgen.ListPushSubscriptionsRow{SessionID: uuid.New(), Endpoint: endpoint(name)}
	}

	some := &browsers{rows: []dbgen.ListPushSubscriptionsRow{row("phone"), row("laptop"), row("tablet")}}
	if err := wake(NewWakeWorker(some, sender), uuid.New()); err != nil {
		t.Errorf("a wake that reached one browser of three failed: %v", err)
	}
	if got := called(); !slices.Equal(slices.Sorted(slices.Values(got)), []string{"laptop", "phone", "tablet"}) {
		t.Errorf("a browser that failed kept the others from being woken: %v", got)
	}
	if len(some.dropped) != 0 {
		t.Errorf("a browser whose push service is busy was dropped: %v", some.dropped)
	}

	none := &browsers{rows: []dbgen.ListPushSubscriptionsRow{row("phone"), row("tablet")}}
	err := wake(NewWakeWorker(none, sender), uuid.New())
	var rejected *Rejected
	if !errors.As(err, &rejected) || rejected.Status != http.StatusTooManyRequests {
		t.Errorf("a wake that reached nobody returned %v, want the refusal of the push service", err)
	}
	if err != nil && strings.Contains(err.Error(), "example.com") {
		t.Errorf("the error names the address: %v", err)
	}

	// Nobody signed up, or the account switched the channel off: nothing to do, nothing to repeat.
	if err := wake(NewWakeWorker(&browsers{}, sender), uuid.New()); err != nil {
		t.Errorf("a wake for an account without a browser failed: %v", err)
	}
	if err := wake(NewWakeWorker(&browsers{fail: errors.New("database is down")}, sender), uuid.New()); err == nil {
		t.Error("a wake that could not read the addresses succeeded")
	}
}

// A pod without the key cannot send; the job a pod with the key queued ends there without a failure.
func TestAWakeWithoutAKeyDoesNothing(t *testing.T) {
	sender, err := NewSender(Config{Subject: "https://nacho.example"})
	if err != nil {
		t.Fatal(err)
	}
	table := &browsers{rows: []dbgen.ListPushSubscriptionsRow{{SessionID: uuid.New(), Endpoint: "https://fcm.googleapis.com/fcm/send/abc"}}}
	if err := wake(NewWakeWorker(table, sender), uuid.New()); err != nil {
		t.Fatal(err)
	}
	if len(table.listed) != 0 || len(table.dropped) != 0 {
		t.Errorf("a pod without a key read %d times and dropped %v", len(table.listed), table.dropped)
	}
}

// One job that has not finished stands for everything new for its account, within a span of time: a job
// that never finishes must not keep the account from being woken for longer. A job that is through stands
// for nothing: what comes after it gets a push of its own.
func TestAWakeIsUniquePerAccountAndSpan(t *testing.T) {
	opts := WakeArgs{}.InsertOpts()
	if !opts.UniqueOpts.ByArgs || opts.UniqueOpts.ByPeriod != wakeSpan || opts.MaxAttempts != 3 || opts.Queue != Queue {
		t.Errorf("insert options = %+v", opts)
	}
	if slices.Contains(opts.UniqueOpts.ByState, rivertype.JobStateCompleted) {
		t.Error("a job that is through keeps the next one from being queued")
	}
	if !slices.Contains(opts.UniqueOpts.ByState, rivertype.JobStateRunning) {
		t.Error("a job that runs does not stand for what is new: the job client refuses such options")
	}
	if (WakeArgs{}).Kind() != "push_wake" {
		t.Errorf("kind = %q", WakeArgs{}.Kind())
	}
	// Sending to every browser of an account, the slowest way, fits into the time of the job.
	if rounds := (MaxSubscriptionsPerAccount + sendsAtOnce - 1) / sendsAtOnce; time.Duration(rounds)*sendTimeout >= wakeTimeout {
		t.Errorf("%d rounds of %s do not fit into %s", rounds, sendTimeout, wakeTimeout)
	}
}

// queue stands in for the job client: it notes what was inserted and answers as the test says.
type queue struct {
	batches [][]river.InsertManyParams
	// running are the accounts for which a job runs already.
	running []uuid.UUID
	fail    error
}

func (q *queue) InsertManyTx(_ context.Context, _ pgx.Tx, params []river.InsertManyParams) ([]*rivertype.JobInsertResult, error) {
	q.batches = append(q.batches, params)
	if q.fail != nil {
		return nil, q.fail
	}
	results := make([]*rivertype.JobInsertResult, len(params))
	for i, param := range params {
		args, _ := param.Args.(WakeArgs)
		encoded, err := json.Marshal(args)
		if err != nil {
			return nil, err
		}
		job := &rivertype.JobRow{EncodedArgs: encoded, State: rivertype.JobStateAvailable}
		// Only the first insert meets the job that runs; the one behind it is for a later span.
		skipped := len(q.batches) == 1 && slices.Contains(q.running, args.AccountID)
		if skipped {
			job.State = rivertype.JobStateRunning
		}
		results[i] = &rivertype.JobInsertResult{Job: job, UniqueSkippedAsDuplicate: skipped}
	}
	return results, nil
}

func accountsOf(batch []river.InsertManyParams) []uuid.UUID {
	ids := make([]uuid.UUID, len(batch))
	for i, param := range batch {
		ids[i] = param.Args.(WakeArgs).AccountID
	}
	return ids
}

// Inserting a unique job locks the one that stands for it. Two transactions that queue for the same
// accounts must do so in the same order, or they wait for each other.
func TestWakesAreQueuedInAFixedOrderAndOnce(t *testing.T) {
	a := uuid.MustParse("00000000-0000-7000-8000-00000000000a")
	b := uuid.MustParse("00000000-0000-7000-8000-00000000000b")
	c := uuid.MustParse("00000000-0000-7000-8000-00000000000c")
	jobs := &queue{}
	if err := Wake(context.Background(), jobs, nil, []uuid.UUID{c, a, b, a}); err != nil {
		t.Fatal(err)
	}
	if len(jobs.batches) != 1 || !slices.Equal(accountsOf(jobs.batches[0]), []uuid.UUID{a, b, c}) {
		t.Errorf("queued %v, want one statement with a, b, c", jobs.batches)
	}
	for _, param := range jobs.batches[0] {
		if param.InsertOpts != nil {
			t.Errorf("a first wake is put off: %+v", param.InsertOpts)
		}
	}

	nothing := &queue{}
	if err := Wake(context.Background(), nothing, nil, nil); err != nil || len(nothing.batches) != 0 {
		t.Errorf("nobody to wake: %v, %d statements", err, len(nothing.batches))
	}
	if err := Wake(context.Background(), &queue{fail: errors.New("database is down")}, nil, []uuid.UUID{a}); err == nil {
		t.Error("a wake that could not be queued succeeded")
	}
}

// A job that runs already may have woken the browsers before they could read what is new now: skipping the
// insert would leave that unsaid. Behind such a job goes another one, for the span of time after this one.
func TestAWakeBehindARunningOneFollowsInTheNextSpan(t *testing.T) {
	a := uuid.MustParse("00000000-0000-7000-8000-00000000000a")
	b := uuid.MustParse("00000000-0000-7000-8000-00000000000b")
	jobs := &queue{running: []uuid.UUID{b}}
	before := time.Now()
	if err := Wake(context.Background(), jobs, nil, []uuid.UUID{a, b}); err != nil {
		t.Fatal(err)
	}
	if len(jobs.batches) != 2 || !slices.Equal(accountsOf(jobs.batches[1]), []uuid.UUID{b}) {
		t.Fatalf("queued %v, want a second statement for the account whose job runs", jobs.batches)
	}
	opts := jobs.batches[1][0].InsertOpts
	if opts == nil || opts.ScheduledAt.Before(before.Add(wakeSpan)) {
		t.Fatalf("the wake behind the running one is due %+v, want a span after now", opts)
	}
	// Due in a later span, it is another job to the client than the one that runs.
	if opts.ScheduledAt.Truncate(wakeSpan).Equal(before.Truncate(wakeSpan)) {
		t.Error("the wake behind the running one falls into the same span")
	}
}

// A quiet time may begin between the message and the wake. Nobody is woken then, and the wake is over: it does not come
// again after the quiet time.
func TestAWakeLeavesAQuietAccountAlone(t *testing.T) {
	sender, endpoint, called := answering(t, map[string]int{"laptop": http.StatusCreated})
	now := time.Date(2027, time.June, 7, 20, 0, 0, 0, time.UTC)
	hours := quiet.Hours{Enabled: true, Weekdays: []openapi.Weekday{openapi.Monday}, From: "09:00", To: "17:00"}
	for name, test := range map[string]struct {
		rules quiet.Rules
		woken int
	}{
		"while it has paused":           {quiet.Rules{}.PauseUntil(now.Add(time.Minute)), 0},
		"outside its working hours":     {quiet.Rules{Hours: hours}, 0},
		"when it wants to hear anyway":  {quiet.Rules{Hours: hours}.NotifyAnyway(now, "UTC"), 1},
		"right at the end of the pause": {quiet.Rules{}.PauseUntil(now), 1},
	} {
		before := len(called())
		worker := NewWakeWorker(&browsers{rows: []dbgen.ListPushSubscriptionsRow{
			{SessionID: uuid.New(), Endpoint: endpoint("laptop"), Quiet: test.rules, TimeZone: "UTC"},
		}}, sender)
		worker.now = func() time.Time { return now }
		if err := wake(worker, uuid.New()); err != nil {
			t.Errorf("%s: %v", name, err)
		}
		if woken := len(called()) - before; woken != test.woken {
			t.Errorf("%s: woke %d browsers, want %d", name, woken, test.woken)
		}
	}
}
