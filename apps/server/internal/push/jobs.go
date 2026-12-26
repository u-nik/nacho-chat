package push

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
	"golang.org/x/sync/errgroup"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
)

const (
	// Queue is the queue of the jobs that wake browsers. They wait for the services of others: one that
	// hangs must not keep the other jobs of the application from running.
	Queue = "push"
	// wakeTimeout bounds one job, sendsAtOnce how many browsers of an account it wakes at a time: with
	// MaxSubscriptionsPerAccount and sendTimeout the job is through before its time is up.
	wakeTimeout = 30 * time.Second
	sendsAtOnce = 10
	// wakeSpan is the span of time within which one job that has not finished stands for all that is new
	// for an account.
	wakeSpan = 5 * time.Second
)

// WakeArgs wakes the browsers of an account that signed up for Web Push. worker queues the job through
// Wake, in the transaction that notes what the account is told about; the service workers then ask the
// API for it.
type WakeArgs struct {
	AccountID uuid.UUID `json:"accountId"`
}

func (WakeArgs) Kind() string { return "push_wake" }

func (WakeArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{
		Queue: Queue,
		// A push that comes hours late is worth little; the e-mail about what stays unread follows anyway.
		MaxAttempts: 3,
		// One job that has not finished stands for all that is new for its account within a span of time.
		// The span bounds what a job costs that never finishes, because its pod died: the pushes of its
		// account wait for the end of the span, not for the minutes after which such a job is taken up again.
		UniqueOpts: river.UniqueOpts{
			ByArgs:   true,
			ByPeriod: wakeSpan,
			ByState: []rivertype.JobState{
				rivertype.JobStateAvailable, rivertype.JobStatePending, rivertype.JobStateRunning,
				rivertype.JobStateRetryable, rivertype.JobStateScheduled,
			},
		},
	}
}

// Inserter is the part of the job client Wake needs.
type Inserter interface {
	InsertManyTx(ctx context.Context, tx pgx.Tx, params []river.InsertManyParams) ([]*rivertype.JobInsertResult, error)
}

// Wake queues, in the transaction tx, a job for each of the accounts that wakes its browsers. The jobs go
// in in a fixed order: inserting a unique job locks the one that stands for it already, and two
// transactions that did so in different orders would wait for each other.
func Wake(ctx context.Context, jobs Inserter, tx pgx.Tx, accountIDs []uuid.UUID) error {
	if len(accountIDs) == 0 {
		return nil
	}
	ids := slices.Clone(accountIDs)
	slices.SortFunc(ids, func(a, b uuid.UUID) int { return bytes.Compare(a[:], b[:]) })
	ids = slices.Compact(ids)
	first := make([]river.InsertManyParams, len(ids))
	for i, id := range ids {
		first[i] = river.InsertManyParams{Args: WakeArgs{AccountID: id}}
	}
	results, err := jobs.InsertManyTx(ctx, tx, first)
	if err != nil {
		return fmt.Errorf("queue push: %w", err)
	}
	// A job that runs already may have woken the browsers before they could read what is new now. Behind
	// it goes one for the span that follows.
	later := &river.InsertOpts{ScheduledAt: time.Now().Add(wakeSpan)}
	var running []uuid.UUID
	for _, result := range results {
		if !result.UniqueSkippedAsDuplicate || result.Job == nil || result.Job.State != rivertype.JobStateRunning {
			continue
		}
		var args WakeArgs
		if err := json.Unmarshal(result.Job.EncodedArgs, &args); err != nil {
			return fmt.Errorf("read running push: %w", err)
		}
		running = append(running, args.AccountID)
	}
	if len(running) == 0 {
		return nil
	}
	// The statement returns the jobs in no promised order.
	slices.SortFunc(running, func(a, b uuid.UUID) int { return bytes.Compare(a[:], b[:]) })
	again := make([]river.InsertManyParams, len(running))
	for i, id := range running {
		again[i] = river.InsertManyParams{Args: WakeArgs{AccountID: id}, InsertOpts: later}
	}
	if _, err := jobs.InsertManyTx(ctx, tx, again); err != nil {
		return fmt.Errorf("queue push behind a running one: %w", err)
	}
	return nil
}

// Subscriptions is where the addresses of the browsers lie (dbgen.Queries).
type Subscriptions interface {
	ListPushSubscriptions(ctx context.Context, arg dbgen.ListPushSubscriptionsParams) ([]dbgen.ListPushSubscriptionsRow, error)
	DropPushSubscription(ctx context.Context, arg dbgen.DropPushSubscriptionParams) error
}

type WakeWorker struct {
	river.WorkerDefaults[WakeArgs]
	subscriptions Subscriptions
	sender        *Sender
	now           func() time.Time
}

func NewWakeWorker(subscriptions Subscriptions, sender *Sender) *WakeWorker {
	return &WakeWorker{subscriptions: subscriptions, sender: sender, now: time.Now}
}

func (w *WakeWorker) Timeout(*river.Job[WakeArgs]) time.Duration {
	return wakeTimeout
}

func (w *WakeWorker) Work(ctx context.Context, job *river.Job[WakeArgs]) error {
	if !w.sender.Enabled() {
		// Queued by a pod that has the key: nothing this one could send.
		return nil
	}
	// The list leaves out an account that has switched the channel off and sessions that have run out.
	subscriptions, err := w.subscriptions.ListPushSubscriptions(ctx, dbgen.ListPushSubscriptionsParams{
		AccountID: job.Args.AccountID, MaxRows: MaxSubscriptionsPerAccount,
	})
	if err != nil {
		return fmt.Errorf("list push subscriptions: %w", err)
	}
	// A quiet time may have begun since the job was queued: nobody is woken then, and nothing is caught up after it
	// (docs/specification.md 3.14). Every row names the rules of the one account.
	if len(subscriptions) > 0 && subscriptions[0].Quiet.At(w.now(), subscriptions[0].TimeZone).Quiet() {
		return nil
	}
	// Side by side: a service that does not answer holds up its own browsers and not the others.
	outcomes := make([]error, len(subscriptions))
	var group errgroup.Group
	group.SetLimit(sendsAtOnce)
	for i, subscription := range subscriptions {
		group.Go(func() error {
			outcomes[i] = w.sender.Send(ctx, subscription.Endpoint)
			return nil
		})
	}
	// The sends report through outcomes; Wait has nothing to return.
	_ = group.Wait()
	sent := 0
	var failed error
	for i, subscription := range subscriptions {
		err := outcomes[i]
		switch {
		case err == nil:
			sent++
		case errors.Is(err, ErrGone):
			err := w.subscriptions.DropPushSubscription(ctx, dbgen.DropPushSubscriptionParams{SessionID: subscription.SessionID, Endpoint: subscription.Endpoint})
			if err != nil {
				return fmt.Errorf("remove push subscription: %w", err)
			}
		default:
			failed = err
			slog.WarnContext(ctx, "push not delivered", "error", err)
		}
	}
	// Trying again would wake the browsers that were reached a second time, for nothing new: the job is
	// only repeated when it reached none.
	if sent == 0 && failed != nil {
		return failed
	}
	return nil
}
