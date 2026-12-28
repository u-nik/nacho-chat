package spaces

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// How the calls of event subscriptions get to their addresses (docs/specification.md 3.26, 5.9). What happened is
// collected where a transaction collects its events; right before it commits, Enqueue queues one call per
// subscription that may hear of it, as a row of event_deliveries and a job. worker makes the call, checks then whether
// the bot may still read what it is about, and retries with growing pauses for EventDeliveryRetry. Which call goes when
// is in turns.go.

const (
	// QueueWebhooks is the queue of the calls: an address that hangs fills only this one.
	QueueWebhooks = "webhooks"
	// eventDeliveryAttempts bounds the attempts of a call beyond what EventDeliveryRetry allows: the job gives up by the time,
	// and River never before that.
	eventDeliveryAttempts = 60
	// eventRetryFirst is the pause after the first failed attempt; each next one is twice as long, up to
	// eventRetryLongest.
	eventRetryFirst   = 15 * time.Second
	eventRetryLongest = time.Hour
	// eventDeliveryJobTimeout bounds a run of the job: two short transactions and a call of EventDeliveryTimeout.
	eventDeliveryJobTimeout = 30 * time.Second
	// noticeTimeout bounds the job that tells the owners that a subscription was disabled.
	noticeTimeout = 2 * time.Minute
	// expiredFailureRecent is how long ago the last attempt of a call whose retry comes too late may have failed for
	// that failure to count toward disabling: the longest pause between attempts, and as long again for the queue.
	expiredFailureRecent = 2 * eventRetryLongest
	// eventDeliveryAbandoned is how long after it was queued a call that still waits has lost its job: twice its day,
	// as a worker that stood still gives up what waits on its first run (FinishAbandonedDeliveries).
	eventDeliveryAbandoned = 2 * EventDeliveryRetry
)

// Results of a call as the metric counts them: delivered, failed and retried, given up after EventDeliveryRetry, and
// dropped without a call.
const (
	callDelivered = "delivered"
	callFailed    = "failed"
	callGivenUp   = "given_up"
	callDropped   = "dropped"
)

// NewEventDeliveryMetric is the counter of the calls of event subscriptions by result, for the role that makes them.
func NewEventDeliveryMetric() *prometheus.CounterVec {
	counter := prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "nacho_event_deliveries_total",
		Help: "Calls of event subscriptions by result: delivered, failed (retried), given_up or dropped.",
	}, []string{"result"})
	// Every result from the start: a rate over a counter that appears late misses its first increase.
	for _, result := range []string{callDelivered, callFailed, callGivenUp, callDropped} {
		counter.WithLabelValues(result)
	}
	return counter
}

// pendingCall is a call Enqueue is about to queue: its type and what happened.
type pendingCall struct {
	kind       openapi.EventType
	occurrence tenant.Occurrence
}

// callTypes says which calls a subscription of the bot gets for what happened: none where the bot did it itself,
// except that it was added or removed, and none for a conversation it does not belong to (in), except that it was
// removed from it.
func callTypes(o tenant.Occurrence, bot uuid.UUID, in bool) []openapi.EventType {
	switch o.Kind {
	case tenant.MemberJoined, tenant.MemberLeft:
		if o.MemberID == bot {
			if o.Kind == tenant.MemberJoined {
				return []openapi.EventType{openapi.EventBotAdded}
			}
			return []openapi.EventType{openapi.EventBotRemoved}
		}
		if !in || o.Actor == bot {
			return nil
		}
		if o.Kind == tenant.MemberJoined {
			return []openapi.EventType{openapi.EventMemberJoined}
		}
		return []openapi.EventType{openapi.EventMemberLeft}
	}
	if !in || o.Actor == bot {
		return nil
	}
	var kinds []openapi.EventType
	switch o.Kind {
	case tenant.MessageCreated:
		kinds = append(kinds, openapi.EventMessageCreated)
	case tenant.MessageChanged:
		kinds = append(kinds, openapi.EventMessageChanged)
	case tenant.MessageDeleted:
		kinds = append(kinds, openapi.EventMessageDeleted)
	case tenant.ReactionAdded:
		kinds = append(kinds, openapi.EventReactionAdded)
	case tenant.ReactionRemoved:
		kinds = append(kinds, openapi.EventReactionRemoved)
	}
	if (o.Kind == tenant.MessageCreated || o.Kind == tenant.MessageChanged) && slices.Contains(o.Mentioned, bot) {
		kinds = append(kinds, openapi.EventBotMentioned)
	}
	return kinds
}

// Enqueue queues the calls of the event subscriptions that may hear of what a transaction let happen, in that
// transaction (tenant.Subscribers): an enabled subscription whose bot belongs to the conversation, or was just added
// to or removed from it, and that chose the type. A paused subscription gets nothing; one whose queue would grow past
// MaxEventDeliveriesWaiting pauses for EventPause, after which it gets a resync (pause). Where the installation switched outbound
// integrations off, nothing is queued.
func (s *Service) Enqueue(ctx context.Context, tx pgx.Tx, occurred []tenant.Occurrence) error {
	if !s.subscriptions.enabled || len(occurred) == 0 {
		return nil
	}
	// The transaction is bound to one space; what it let happen happened there.
	spaceID := occurred[0].SpaceID
	queries := dbgen.New(tx)
	var conversations, members []uuid.UUID
	for _, o := range occurred {
		if o.SpaceID != spaceID {
			return fmt.Errorf("occurrences of two spaces in one transaction: %s and %s", spaceID, o.SpaceID)
		}
		if !slices.Contains(conversations, o.ConversationID) {
			conversations = append(conversations, o.ConversationID)
		}
		if (o.Kind == tenant.MemberJoined || o.Kind == tenant.MemberLeft) && !slices.Contains(members, o.MemberID) {
			members = append(members, o.MemberID)
		}
	}
	if members == nil {
		members = []uuid.UUID{}
	}
	subscriptions, err := queries.MatchEventSubscriptions(ctx, dbgen.MatchEventSubscriptionsParams{
		SpaceID: spaceID, ConversationIds: conversations, MemberIds: members,
	})
	if err != nil {
		return fmt.Errorf("find event subscriptions: %w", err)
	}
	if len(subscriptions) == 0 {
		return nil
	}
	// Postgres keeps microseconds: cut the time to them, so that a call says what the database says (paused_until).
	now := s.now().Truncate(time.Microsecond)
	rows := dbgen.InsertEventDeliveriesParams{SpaceID: spaceID}
	var jobs []river.InsertManyParams
	for _, subscription := range subscriptions {
		chosen := map[openapi.EventType]bool{}
		for _, kind := range subscription.EventTypes {
			chosen[openapi.EventType(kind)] = true
		}
		var calls []pendingCall
		for _, o := range occurred {
			in := slices.Contains(subscription.ConversationIds, o.ConversationID)
			for _, kind := range callTypes(o, subscription.MemberID, in) {
				if chosen[kind] {
					calls = append(calls, pendingCall{kind: kind, occurrence: o})
				}
			}
		}
		if len(calls) == 0 || (subscription.PausedUntil != nil && subscription.PausedUntil.After(now)) {
			continue
		}
		waiting, err := queries.CountPendingDeliveries(ctx, dbgen.CountPendingDeliveriesParams{
			SpaceID: spaceID, SubscriptionID: subscription.ID, MaxRows: MaxEventDeliveriesWaiting + 1,
		})
		if err != nil {
			return fmt.Errorf("count waiting calls: %w", err)
		}
		if int(waiting)+len(calls) > MaxEventDeliveriesWaiting {
			// The gap begins with these calls, which are left out: they happened at now.
			paused, err := s.pause(ctx, tx, queries, spaceID, subscription.ID, now, now.Add(EventPause))
			if err != nil {
				return err
			}
			// One that cannot be paused at once, because it is locked for a change or another change is pausing it, gets
			// its calls after all; a later change pauses it.
			if paused {
				continue
			}
		}
		for _, call := range calls {
			id, err := uuid.NewV7()
			if err != nil {
				return err
			}
			rows.Ids = append(rows.Ids, id)
			rows.SubscriptionIds = append(rows.SubscriptionIds, subscription.ID)
			rows.EventTypes = append(rows.EventTypes, string(call.kind))
			jobs = append(jobs, river.InsertManyParams{Args: callArgs(spaceID, subscription.ID, subscription.Generation, id, call, now)})
		}
	}
	if len(jobs) == 0 {
		return nil
	}
	waiting, err := queries.CountPendingDeliveriesOfSpace(ctx, dbgen.CountPendingDeliveriesOfSpaceParams{SpaceID: spaceID, MaxRows: eventManyWaiting})
	if err != nil {
		return fmt.Errorf("count waiting calls of space: %w", err)
	}
	for i := range jobs {
		jobs[i].InsertOpts = &river.InsertOpts{Priority: callPriority(int(waiting) + i)}
	}
	if err := queries.InsertEventDeliveries(ctx, rows); err != nil {
		return fmt.Errorf("note calls of event subscriptions: %w", err)
	}
	if _, err := s.jobs.InsertManyTx(ctx, tx, jobs); err != nil {
		return fmt.Errorf("queue calls of event subscriptions: %w", err)
	}
	return nil
}

// pause stops queueing calls of a subscription from start until the given time and queues the resync it gets then,
// naming the gap: from start, or from an earlier gap its address was not told of yet. It reports whether this
// transaction paused it: not where it is locked for a change or paused by another change meanwhile
// (PauseEventSubscription). Calls queued then count toward no gap the resync names, so nothing goes unannounced. The
// resync carries the generation the pause found, not the one read before: a subscription disabled and enabled in
// between is paused as it is now.
func (s *Service) pause(ctx context.Context, tx pgx.Tx, queries *dbgen.Queries, spaceID, subscriptionID uuid.UUID, start, until time.Time) (bool, error) {
	paused, err := queries.PauseEventSubscription(ctx, dbgen.PauseEventSubscriptionParams{
		SpaceID: spaceID, ID: subscriptionID, PausedUntil: &until, GapStart: start,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("pause event subscription: %w", err)
	}
	slog.InfoContext(ctx, "event subscription paused", "space", spaceID, "subscription", subscriptionID)
	return true, s.queueResync(ctx, tx, spaceID, subscriptionID, paused.Generation, until, paused.GapSince)
}

// queueResync queues a call that tells the address that calls were left out since gapStart, to be made at the given
// time, which ends the gap. generation is the subscription's now. Both times are cut to the microseconds Postgres
// keeps, so that the gap the call names is the one the database notes.
func (s *Service) queueResync(ctx context.Context, tx pgx.Tx, spaceID, subscriptionID uuid.UUID, generation int32, at, gapStart time.Time) error {
	at, gapStart = at.Truncate(time.Microsecond), gapStart.Truncate(time.Microsecond)
	id, err := uuid.NewV7()
	if err != nil {
		return err
	}
	kind := string(openapi.CallResync)
	err = dbgen.New(tx).InsertEventDeliveries(ctx, dbgen.InsertEventDeliveriesParams{
		SpaceID: spaceID, Ids: []uuid.UUID{id}, SubscriptionIds: []uuid.UUID{subscriptionID}, EventTypes: []string{kind},
	})
	if err != nil {
		return fmt.Errorf("note resync: %w", err)
	}
	args := EventDeliveryArgs{
		SpaceID: spaceID, SubscriptionID: subscriptionID, Generation: generation, DeliveryID: id, Type: kind, OccurredAt: at,
		GapStart: &gapStart, GapEnd: &at,
	}
	if _, err := s.jobs.InsertTx(ctx, tx, args, &river.InsertOpts{ScheduledAt: at}); err != nil {
		return fmt.Errorf("queue resync: %w", err)
	}
	return nil
}

// callArgs are the arguments of the job of one call.
func callArgs(spaceID, subscriptionID uuid.UUID, generation int32, deliveryID uuid.UUID, call pendingCall, now time.Time) EventDeliveryArgs {
	o := call.occurrence
	args := EventDeliveryArgs{
		SpaceID: spaceID, SubscriptionID: subscriptionID, Generation: generation, DeliveryID: deliveryID, Type: string(call.kind),
		ConversationID: &o.ConversationID, OccurredAt: now,
	}
	if o.Actor != uuid.Nil {
		args.ActorID = &o.Actor
	}
	switch o.Kind {
	case tenant.MemberJoined, tenant.MemberLeft:
		args.MemberID = &o.MemberID
	default:
		args.MessageID = &o.MessageID
		if o.Kind == tenant.ReactionAdded || o.Kind == tenant.ReactionRemoved {
			args.MemberID, args.Emoji = &o.MemberID, o.Emoji
		}
	}
	return args
}

// EventDeliveryArgs is one call of an event subscription. It names what happened, never the message itself: the call
// carries the message as the bot reads it when the call is made, and the job's row keeps no text.
type EventDeliveryArgs struct {
	SpaceID        uuid.UUID `json:"spaceId"`
	SubscriptionID uuid.UUID `json:"subscriptionId"`
	// Generation is the subscription's when the call was queued: one disabled since does not make it, also once it is
	// enabled again.
	Generation     int32      `json:"generation"`
	DeliveryID     uuid.UUID  `json:"deliveryId"`
	Type           string     `json:"type"`
	ConversationID *uuid.UUID `json:"conversationId,omitempty"`
	MessageID      *uuid.UUID `json:"messageId,omitempty"`
	// MemberID is who joined or left, or who reacted.
	MemberID   *uuid.UUID `json:"memberId,omitempty"`
	Emoji      string     `json:"emoji,omitempty"`
	ActorID    *uuid.UUID `json:"actorId,omitempty"`
	OccurredAt time.Time  `json:"occurredAt"`
	// GapStart and GapEnd bound what a resync says was left out.
	GapStart *time.Time `json:"gapStart,omitempty"`
	GapEnd   *time.Time `json:"gapEnd,omitempty"`
}

func (EventDeliveryArgs) Kind() string { return "event_delivery" }

func (EventDeliveryArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: QueueWebhooks, MaxAttempts: eventDeliveryAttempts}
}

// EventDeliveryWorker makes the calls of event subscriptions.
type EventDeliveryWorker struct {
	river.WorkerDefaults[EventDeliveryArgs]
	service *Service
	gate    *callGate
	results *prometheus.CounterVec
	waits   *prometheus.CounterVec
}

// NewEventDeliveryWorker returns the worker of the calls, of which it runs at most perSpace of one space at once;
// results counts them (NewEventDeliveryMetric) and waits how often one was put off (NewEventDeliveryWaitMetric).
func NewEventDeliveryWorker(service *Service, perSpace int, results, waits *prometheus.CounterVec) *EventDeliveryWorker {
	return &EventDeliveryWorker{service: service, gate: newCallGate(perSpace, service.now), results: results, waits: waits}
}

func (w *EventDeliveryWorker) Timeout(*river.Job[EventDeliveryArgs]) time.Duration {
	return eventDeliveryJobTimeout
}

// NextRetry waits eventRetryFirst after the first failure and twice as long after each next one, up to
// eventRetryLongest.
func (w *EventDeliveryWorker) NextRetry(job *river.Job[EventDeliveryArgs]) time.Time {
	return time.Now().Add(retryPause(job.Attempt))
}

// retryPause is how long a call waits after its attempt-th attempt failed.
func retryPause(attempt int) time.Duration {
	wait := eventRetryFirst
	for range max(attempt-1, 0) {
		wait *= 2
		if wait >= eventRetryLongest {
			return eventRetryLongest
		}
	}
	return wait
}

// putOff sends a call back into the queue until its turn. A snooze counts no attempt.
func (w *EventDeliveryWorker) putOff(waits *errCallWaits) error {
	w.waits.WithLabelValues(waits.line.reason).Inc()
	return river.JobSnooze(w.gate.turn(waits))
}

func (w *EventDeliveryWorker) Work(ctx context.Context, job *river.Job[EventDeliveryArgs]) error {
	space := job.Args.SpaceID
	if !w.gate.enter(ctx, space) {
		return w.putOff(&errCallWaits{line: waitingLine{of: space, reason: waitsForSlot}, until: w.service.now().Add(eventLimitPause)})
	}
	defer w.gate.leave(space)
	result, err := w.service.deliver(ctx, job.Args, job.CreatedAt)
	var waits *errCallWaits
	if errors.As(err, &waits) {
		return w.putOff(waits)
	}
	var cancelled *river.JobCancelError
	if err != nil && queue.LastAttempt(ctx, job.JobRow) && !errors.As(err, &cancelled) {
		// River discards the job after this attempt. A failing address gives up by the time long before (deliver);
		// what gets here failed otherwise, by the database or a run cut short, and never reached that give-up. The row
		// would wait for good, counting toward the pause, so it is given up here, without counting against the address.
		finish, cancel := context.WithTimeout(context.WithoutCancel(ctx), eventDeliveryJobTimeout)
		expired, finishErr := w.service.expireCall(finish, job.Args, false)
		cancel()
		if finishErr != nil {
			err = errors.Join(err, fmt.Errorf("give up call after its last attempt: %w", finishErr))
		} else if expired {
			result = callGivenUp
		}
	}
	if result != "" {
		w.results.WithLabelValues(result).Inc()
	}
	return err
}

// preparedCall is a call ready to go: where to and what, signed with which secret. secret is nil where the
// application's keys no longer open it: such a call fails without being made.
type preparedCall struct {
	address string
	secret  []byte
	// sealed is the secret as the subscription keeps it, to tell whether it is still the one when the attempt is noted.
	sealed []byte
	call   openapi.EventCall
	// expired says that the call is a retry whose time is over (EventDeliveryRetry): it is not made. failing says then
	// that its address failed until recently, as far as anybody knows.
	expired bool
	failing bool
	// tries says that the call tries an address again that kept timing out, alone (admit).
	tries bool
}

// deliver makes one call and notes how it went. It returns the result for the metric, empty where nothing was to be
// done, and the error that has River retry the call; after EventDeliveryRetry it gives up. errCallWaits says that the
// call has to wait and was not made.
func (s *Service) deliver(ctx context.Context, args EventDeliveryArgs, queued time.Time) (string, error) {
	prepared, dropped, err := s.prepareCall(ctx, args, queued)
	switch {
	case err != nil:
		return "", err
	case dropped:
		return callDropped, nil
	case prepared == nil:
		return "", nil
	}
	if prepared.expired {
		// A retry that comes after the call's time, as the last pause before it may reach beyond: it is given up without
		// being made.
		expired, err := s.expireCall(ctx, args, prepared.failing)
		if err != nil || !expired {
			return "", err
		}
		return callGivenUp, river.JobCancel(fmt.Errorf("call of event subscription failed for %s", EventDeliveryRetry))
	}
	var outcome callOutcome
	if prepared.secret == nil {
		// A rotation of the keys dropped the one the secret was sealed with; "New secret" seals it anew.
		failure := string(openapi.EventDeliveryErrorError)
		outcome.failure = &failure
	} else {
		outcome = s.callAddress(ctx, prepared.address, prepared.secret, prepared.call)
		if outcome.failure != nil && queue.Stopped(ctx) {
			// The pod stops and cut the call off, which says nothing about the address: another pod makes it again.
			return "", ctx.Err()
		}
	}
	givingUp := outcome.failure != nil && s.now().Sub(queued) >= EventDeliveryRetry
	// The answer is noted also while the pod stops: without it, the next attempt would make the call again.
	noteCtx, cancel := queue.Lasting(ctx)
	defer cancel()
	noted, err := s.noteCall(noteCtx, args, prepared, outcome, givingUp)
	if err != nil {
		return "", err
	}
	if !noted {
		// Disabling the subscription finished the call while it was under way, or it is gone: nothing more to do.
		return "", nil
	}
	switch {
	case outcome.failure == nil:
		return callDelivered, nil
	case givingUp:
		return callGivenUp, river.JobCancel(fmt.Errorf("call of event subscription failed for %s: %s", EventDeliveryRetry, *outcome.failure))
	}
	return callFailed, fmt.Errorf("call of event subscription failed: %s", *outcome.failure)
}

// prepareCall reads the subscription as it is now and builds the call as the bot reads what it is about. dropped is
// true where the call is not made: the installation switched outbound integrations off, the subscription is
// disabled, or was disabled since the call was queued, or no longer wants the type, the bot was removed or no longer
// belongs to the conversation. Neither a call nor dropped means there is nothing to do: the subscription, or the
// space, is gone, or the call was made. errCallWaits says that the call has to wait. A retry whose time is over waits
// for nothing: it is not made any more (expired).
func (s *Service) prepareCall(ctx context.Context, args EventDeliveryArgs, queued time.Time) (*preparedCall, bool, error) {
	var row dbgen.GetEventSubscriptionForDeliveryRow
	dropped, expired := false, false
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		dropped, expired = false, false
		var err error
		row, err = scope.Queries.GetEventSubscriptionForDelivery(ctx, dbgen.GetEventSubscriptionForDeliveryParams{
			SpaceID: args.SpaceID, SubscriptionID: args.SubscriptionID, DeliveryID: args.DeliveryID,
		})
		if err != nil {
			return err
		}
		system := args.Type == string(openapi.CallResync)
		if row.State == string(openapi.DeliveryPending) && (!s.subscriptions.enabled || row.DisabledAt != nil ||
			args.Generation != row.Generation || (!system && !slices.Contains(row.EventTypes, args.Type))) {
			dropped = true
			return s.dropCall(ctx, scope.Queries, args)
		}
		now := s.now()
		expired = row.Attempts > 0 && now.Sub(queued) >= EventDeliveryRetry
		if row.State == string(openapi.DeliveryPending) && !expired && row.HeldUntil != nil && row.HeldUntil.After(now) {
			return waitsForEndOfHold(args, *row.HeldUntil)
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) || errors.Is(err, pgx.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, fmt.Errorf("load event subscription: %w", err)
	}
	if dropped || row.State != string(openapi.DeliveryPending) {
		return nil, dropped, nil
	}
	call := openapi.EventCall{
		Type: openapi.EventCallType(args.Type), DeliveryId: args.DeliveryID, SubscriptionId: args.SubscriptionID,
		SpaceId: args.SpaceID, BotId: row.MemberID, OccurredAt: args.OccurredAt, ConversationId: args.ConversationID,
		ActorId: args.ActorID, GapStart: args.GapStart, GapEnd: args.GapEnd,
	}
	// What the call is about is read as the bot: a bot that was removed, or a space that was deleted, gets nothing.
	err = s.tenants.InSpace(ctx, tenant.Bot(row.MemberID), args.SpaceID, tenant.Live, func(scope *tenant.Scope) error {
		dropped = false
		allowed, err := s.fillCall(ctx, scope, args, &call)
		switch {
		case err != nil:
			return err
		case !allowed:
			dropped = true
			return s.dropCall(ctx, scope.Queries, args)
		case expired:
			return nil
		}
		return s.admit(ctx, scope, args, row.HeldUntil)
	})
	var refused *apierror.Error
	if errors.As(err, &refused) {
		dropped = true
		err = s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
			return s.dropCall(ctx, scope.Queries, args)
		})
		if errors.Is(err, tenant.ErrSpaceGone) {
			err = nil
		}
	}
	if err != nil || dropped {
		return nil, dropped, err
	}
	signingSecret, err := s.box.Open(subscriptionSecretPurpose, row.Secret)
	if err != nil {
		slog.WarnContext(ctx, "secret of event subscription cannot be opened", "space", args.SpaceID, "subscription", args.SubscriptionID, "error", err)
		signingSecret = nil
	}
	// What the last attempt came to tells of the address now only if it was recent, as does the hold after its timeouts:
	// after worker stood still, nobody knows whether the address still fails.
	recently := func(at *time.Time) bool { return at != nil && s.now().Sub(*at) <= expiredFailureRecent }
	return &preparedCall{
		address: row.Url, secret: signingSecret, sealed: row.Secret, call: call,
		expired: expired, failing: recently(row.AttemptedAt) || recently(row.HeldUntil), tries: !expired && row.HeldUntil != nil,
	}, false, nil
}

// dropCall notes that a call is not made; it is one of the finished calls from then on. The subscription comes before
// its call, as for every change of it.
func (s *Service) dropCall(ctx context.Context, queries *dbgen.Queries, args EventDeliveryArgs) error {
	_, err := queries.LockEventSubscriptionOfCall(ctx, dbgen.LockEventSubscriptionOfCallParams{SpaceID: args.SpaceID, ID: args.SubscriptionID})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("lock subscription: %w", err)
	}
	if _, err := queries.DropEventDelivery(ctx, dbgen.DropEventDeliveryParams{SpaceID: args.SpaceID, ID: args.DeliveryID}); err != nil {
		return fmt.Errorf("drop call: %w", err)
	}
	return trimDeliveries(ctx, queries, args.SpaceID, args.SubscriptionID, s.now())
}

// expireCall gives up a call whose retry came after EventDeliveryRetry, without making it, and reports whether it was
// still pending. It failed before; where that was recent, a subscription whose calls have all failed for that long is
// disabled, as by a call given up after its last attempt, and one with a call delivered meanwhile is left as it is.
func (s *Service) expireCall(ctx context.Context, args EventDeliveryArgs, recent bool) (bool, error) {
	expired := false
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		expired = false
		_, err := scope.Queries.LockEventSubscriptionOfCall(ctx, dbgen.LockEventSubscriptionOfCallParams{SpaceID: args.SpaceID, ID: args.SubscriptionID})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("lock subscription: %w", err)
		}
		finished, err := scope.Queries.DropEventDelivery(ctx, dbgen.DropEventDeliveryParams{SpaceID: args.SpaceID, ID: args.DeliveryID})
		if err != nil {
			return fmt.Errorf("give up call: %w", err)
		}
		if finished == 0 {
			return nil
		}
		expired = true
		if recent {
			if err := s.disableIfFailing(ctx, scope, args.SubscriptionID); err != nil {
				return err
			}
		}
		return trimDeliveries(ctx, scope.Queries, args.SpaceID, args.SubscriptionID, s.now())
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return false, nil
	}
	return expired, err
}

// fillCall puts into a call what it is about, as the bot reads it now, and reports whether the bot may read it: it
// must belong to the conversation, except to hear that it was removed from it.
func (s *Service) fillCall(ctx context.Context, scope *tenant.Scope, args EventDeliveryArgs, call *openapi.EventCall) (bool, error) {
	if args.ConversationID == nil {
		return true, nil
	}
	if args.Type != string(openapi.EventBotRemoved) {
		belongs, err := chat.BelongsTo(ctx, scope, *args.ConversationID)
		if err != nil || !belongs {
			return false, err
		}
	}
	if args.MessageID != nil {
		message, err := s.channels.EventMessage(ctx, scope, *args.ConversationID, *args.MessageID)
		var refused *apierror.Error
		if errors.As(err, &refused) {
			return false, nil
		}
		if err != nil {
			return false, err
		}
		call.Message, call.Revision = &message, &message.Revision
	}
	if args.MemberID != nil && args.MessageID != nil {
		call.Reaction = &openapi.EventReaction{Emoji: args.Emoji, MemberId: *args.MemberID}
	} else if args.MemberID != nil {
		refs, err := chat.MemberRefs(ctx, scope, []uuid.UUID{*args.MemberID})
		if err != nil {
			return false, err
		}
		if ref, ok := refs[*args.MemberID]; ok {
			call.Member = &ref
		}
	}
	return true, nil
}

// noteCall notes how an attempt of the prepared call went and reports whether the call was still pending to be noted:
// one that disabling the subscription finished while it was under way stays finished, and its subscription learns
// nothing of it. Nor does it learn of an attempt at an address it no longer has, which says nothing about the one it
// has now, or of the failure of one signed with a secret it no longer has, which an address that knows the new one
// rejects. A call that was delivered ends the run of failures of its subscription, and a resync that was delivered
// tells the gap it names; one that failed starts the run, one that timed out counts toward its hold (noteTimeouts), and a
// call given up after EventDeliveryRetry while all calls failed disables the subscription, and whoever it concerns is
// told. The subscription is locked before its calls, as for every change of it.
func (s *Service) noteCall(ctx context.Context, args EventDeliveryArgs, prepared *preparedCall, outcome callOutcome, givingUp bool) (bool, error) {
	noted := false
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		noted = false
		current, err := scope.Queries.LockEventSubscriptionOfCall(ctx, dbgen.LockEventSubscriptionOfCallParams{SpaceID: args.SpaceID, ID: args.SubscriptionID})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("lock subscription: %w", err)
		}
		state := string(openapi.DeliveryDelivered)
		switch {
		case outcome.failure != nil && givingUp:
			state = string(openapi.DeliveryFailed)
		case outcome.failure != nil:
			state = string(openapi.DeliveryPending)
		}
		recorded, err := scope.Queries.RecordDeliveryAttempt(ctx, dbgen.RecordDeliveryAttemptParams{
			SpaceID: args.SpaceID, ID: args.DeliveryID, State: state, Status: outcome.status, Error: outcome.failure,
			DurationMs: &outcome.durationMs,
		})
		if err != nil {
			return fmt.Errorf("note attempt of call: %w", err)
		}
		if recorded == 0 {
			return nil
		}
		noted = true
		switch {
		case current.Url != prepared.address:
			// The address changed while the call was under way: its next attempt goes to the new one.
		case outcome.failure == nil:
			if err := s.noteDelivered(ctx, scope, args); err != nil {
				return err
			}
		case !bytes.Equal(current.Secret, prepared.sealed):
			// The secret was replaced while the call was under way: its next attempt is signed with the new one.
		default:
			timedOut := *outcome.failure == string(openapi.EventDeliveryErrorTimeout)
			if err := s.noteTimeouts(ctx, scope, args.SubscriptionID, current, timedOut, prepared.tries); err != nil {
				return err
			}
			if err := s.noteFailure(ctx, scope, args.SubscriptionID, givingUp); err != nil {
				return err
			}
		}
		if state == string(openapi.DeliveryPending) {
			return nil
		}
		return trimDeliveries(ctx, scope.Queries, args.SpaceID, args.SubscriptionID, s.now())
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return false, nil
	}
	return noted, err
}

// noteDelivered notes that a call of a subscription arrived: the run of failures is over, and a resync tells the gap it
// names.
func (s *Service) noteDelivered(ctx context.Context, scope *tenant.Scope, args EventDeliveryArgs) error {
	err := scope.Queries.ClearEventSubscriptionFailing(ctx, dbgen.ClearEventSubscriptionFailingParams{SpaceID: args.SpaceID, ID: args.SubscriptionID})
	if err != nil {
		return fmt.Errorf("note delivered call: %w", err)
	}
	if args.Type != string(openapi.CallResync) || args.GapStart == nil || args.GapEnd == nil {
		return nil
	}
	err = scope.Queries.AcknowledgeEventGap(ctx, dbgen.AcknowledgeEventGapParams{
		SpaceID: args.SpaceID, ID: args.SubscriptionID, GapStart: *args.GapStart, GapEnd: *args.GapEnd,
	})
	if err != nil {
		return fmt.Errorf("note delivered resync: %w", err)
	}
	return nil
}

// noteFailure notes that a call of a subscription failed. A call that is given up after EventDeliveryRetry disables
// the subscription if no call was delivered meanwhile either (disableIfFailing). One that was removed meanwhile is
// gone with its calls.
func (s *Service) noteFailure(ctx context.Context, scope *tenant.Scope, subscriptionID uuid.UUID, givingUp bool) error {
	_, err := scope.Queries.NoteEventSubscriptionFailing(ctx, dbgen.NoteEventSubscriptionFailingParams{SpaceID: scope.Space.ID, ID: subscriptionID})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("note failed call: %w", err)
	}
	if !givingUp {
		return nil
	}
	return s.disableIfFailing(ctx, scope, subscriptionID)
}

// disableIfFailing disables a subscription whose calls have all failed for EventDeliveryRetry, unless it is disabled
// already, and tells whom it concerns. What waits is not made any more, also once the subscription is enabled again:
// that starts with a resync.
func (s *Service) disableIfFailing(ctx context.Context, scope *tenant.Scope, subscriptionID uuid.UUID) error {
	before := s.now().Add(-EventDeliveryRetry)
	disabledAt, err := scope.Queries.DisableFailingEventSubscription(ctx, dbgen.DisableFailingEventSubscriptionParams{
		SpaceID: scope.Space.ID, ID: subscriptionID, FailingBefore: &before,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("disable event subscription: %w", err)
	}
	slog.InfoContext(ctx, "event subscription disabled", "space", scope.Space.ID, "subscription", subscriptionID)
	err = scope.Queries.FinishPendingDeliveries(ctx, dbgen.FinishPendingDeliveriesParams{SpaceID: scope.Space.ID, SubscriptionID: subscriptionID})
	if err != nil {
		return fmt.Errorf("finish calls of disabled subscription: %w", err)
	}
	notice := EventSubscriptionNoticeArgs{SpaceID: scope.Space.ID, SubscriptionID: subscriptionID, DisabledAt: disabledAt}
	if _, err := s.jobs.InsertTx(ctx, scope.Tx, notice, nil); err != nil {
		return fmt.Errorf("queue notice of disabled subscription: %w", err)
	}
	return nil
}

// EventSubscriptionNoticeArgs tells the owners of a space and whoever created a subscription that it was disabled,
// through a direct message of its bot. It is queued in the transaction that disables it.
type EventSubscriptionNoticeArgs struct {
	SpaceID        uuid.UUID `json:"spaceId"`
	SubscriptionID uuid.UUID `json:"subscriptionId"`
	// DisabledAt names the time it was disabled: a subscription enabled again and disabled anew is a new notice.
	DisabledAt time.Time `json:"disabledAt"`
}

func (EventSubscriptionNoticeArgs) Kind() string { return "event_subscription_notice" }

// EventSubscriptionNoticeWorker tells whom it concerns that a subscription was disabled.
type EventSubscriptionNoticeWorker struct {
	river.WorkerDefaults[EventSubscriptionNoticeArgs]
	service *Service
}

func NewEventSubscriptionNoticeWorker(service *Service) *EventSubscriptionNoticeWorker {
	return &EventSubscriptionNoticeWorker{service: service}
}

func (w *EventSubscriptionNoticeWorker) Timeout(*river.Job[EventSubscriptionNoticeArgs]) time.Duration {
	return noticeTimeout
}

// noticeRecipient is somebody to tell that a subscription was disabled, in the language of their account.
type noticeRecipient struct {
	member   uuid.UUID
	language string
}

// Work posts the notice into the direct message of the bot with each recipient. A repetition posts nothing twice:
// the client ID of each notice follows from the subscription, the time and the recipient. A subscription that was
// enabled again or removed meanwhile gets no notice.
func (w *EventSubscriptionNoticeWorker) Work(ctx context.Context, job *river.Job[EventSubscriptionNoticeArgs]) error {
	s, args := w.service, job.Args
	var row dbgen.GetDisabledEventSubscriptionRow
	var slug string
	var recipients []noticeRecipient
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		recipients = nil
		if scope.Space.DeletedAt != nil {
			return pgx.ErrNoRows
		}
		var err error
		row, err = scope.Queries.GetDisabledEventSubscription(ctx, dbgen.GetDisabledEventSubscriptionParams{
			SpaceID: args.SpaceID, ID: args.SubscriptionID, DisabledAt: &args.DisabledAt,
		})
		if err != nil {
			return err
		}
		slug = scope.Space.Slug
		found, err := scope.Queries.ListEventSubscriptionNoticeRecipients(ctx, dbgen.ListEventSubscriptionNoticeRecipientsParams{
			SpaceID: args.SpaceID, CreatedBy: row.CreatedBy,
		})
		for _, recipient := range found {
			// Whoever created it hears of it only while they may still manage bots: not as a guest, nor once the
			// Space took the right from members or from their role (docs/specification.md 3.26).
			held := authz.Stored(recipient.Role, recipient.RoleID, recipient.RoleName, recipient.RolePermissions)
			if !(authz.Member{}).As(held, tenant.SettingsOf(scope.Space)).Can(authz.ManageIntegrations) {
				continue
			}
			recipients = append(recipients, noticeRecipient{member: recipient.ID, language: locale.Resolve(recipient.Locale, "")})
		}
		return err
	})
	if errors.Is(err, tenant.ErrSpaceGone) || errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("load disabled subscription: %w", err)
	}
	host := ""
	if address, err := url.Parse(row.Url); err == nil {
		host = address.Hostname()
	}
	link := s.public.Integrations(slug)
	label := noticeLabel
	for _, recipient := range recipients {
		err := s.postNotice(ctx, args, row.MemberID, recipient.member, chat.Post{
			ClientID: uuid.NewSHA1(args.SubscriptionID, []byte(recipient.member.String()+args.DisabledAt.UTC().Format(time.RFC3339Nano))),
			Body:     noticeText(recipient.language, host, link),
			Label:    &chat.Label{Emoji: &label},
		})
		if err != nil {
			return err
		}
	}
	return nil
}

// noticeLabel marks the notice as one the application wrote, next to the bot's name.
const noticeLabel = "⚠️"

// postNotice opens the direct message of the bot with the recipient, or finds it, and posts the notice there as the
// bot. A recipient who cannot be written to any more is left out; an error of the database repeats the job.
func (s *Service) postNotice(ctx context.Context, args EventSubscriptionNoticeArgs, botID, recipient uuid.UUID, post chat.Post) error {
	bot := tenant.Bot(botID)
	conversation, _, err := s.channels.OpenDirectConversation(ctx, bot, args.SpaceID, openapi.DirectConversationOpen{MemberIds: []uuid.UUID{recipient}})
	if err == nil {
		_, _, err = s.channels.Send(ctx, bot, args.SpaceID, conversation.Id, post)
	}
	var refused *apierror.Error
	if errors.As(err, &refused) {
		slog.InfoContext(ctx, "notice of disabled subscription not posted", "space", args.SpaceID, "subscription", args.SubscriptionID, "code", refused.Code)
		return nil
	}
	if err != nil {
		return fmt.Errorf("post notice of disabled subscription: %w", err)
	}
	return nil
}

// noticeText says that a subscription was disabled and where to enable it again, by the host of its address alone:
// the rest of an address may hold a secret of the receiver.
func noticeText(language, host, link string) string {
	if language == locale.German {
		return fmt.Sprintf("Das Event-Abonnement dieses Bots an **%s** ist abgeschaltet: Seit 24 Stunden ist keiner "+
			"seiner Aufrufe angekommen. Wer Bots verwalten darf, schaltet es unter Integrationen wieder ein: %s\n\n"+
			"Diese Nachricht schreibt die Anwendung. Eine Antwort hier erreicht den Bot wie jede Nachricht.", host, link)
	}
	return fmt.Sprintf("The event subscription of this bot to **%s** is switched off: none of its calls has arrived "+
		"for 24 hours. Whoever may manage bots switches it on again under Integrations: %s\n\n"+
		"The application writes this message. An answer here reaches the bot like any message.", host, link)
}
