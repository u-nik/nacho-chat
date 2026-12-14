package spaces

import (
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
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// How the calls of event subscriptions get to their addresses (docs/specification.md 3.25, 5.9). What happened is
// collected where a transaction collects its events; right before it commits, Enqueue queues one call per
// subscription that may hear of it, as a row of event_deliveries and a job. worker makes the call, checks then whether
// the bot may still read what it is about, and retries with growing pauses for EventCallRetry.

const (
	// QueueWebhooks is the queue of the calls: an address that hangs fills only this one.
	QueueWebhooks = "webhooks"
	// eventCallAttempts bounds the attempts of a call beyond what EventCallRetry allows: the job gives up by the time,
	// and River never before that.
	eventCallAttempts = 60
	// eventRetryFirst is the pause after the first failed attempt; each next one is twice as long, up to
	// eventRetryLongest.
	eventRetryFirst   = 15 * time.Second
	eventRetryLongest = time.Hour
	// eventCallJobTimeout bounds a run of the job: two short transactions and a call of EventCallTimeout.
	eventCallJobTimeout = 30 * time.Second
	// noticeTimeout bounds the job that tells the owners that a subscription was disabled.
	noticeTimeout = 2 * time.Minute
)

// Results of a call as the metric counts them: delivered, failed and retried, given up after EventCallRetry, and
// dropped without a call.
const (
	callDelivered = "delivered"
	callFailed    = "failed"
	callGivenUp   = "given_up"
	callDropped   = "dropped"
)

// NewEventCallMetric is the counter of the calls of event subscriptions by result, for the role that makes them.
func NewEventCallMetric() *prometheus.CounterVec {
	counter := prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "nacho_event_calls_total",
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
// MaxEventCallsWaiting pauses for EventPause, after which it gets a resync. Where the installation switched outbound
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
	now := s.now()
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
			SpaceID: spaceID, SubscriptionID: subscription.ID, MaxRows: MaxEventCallsWaiting + 1,
		})
		if err != nil {
			return fmt.Errorf("count waiting calls: %w", err)
		}
		if int(waiting)+len(calls) > MaxEventCallsWaiting {
			if err := s.pause(ctx, tx, queries, spaceID, subscription.ID, now.Add(EventPause)); err != nil {
				return err
			}
			continue
		}
		for _, call := range calls {
			id, err := uuid.NewV7()
			if err != nil {
				return err
			}
			rows.Ids = append(rows.Ids, id)
			rows.SubscriptionIds = append(rows.SubscriptionIds, subscription.ID)
			rows.EventTypes = append(rows.EventTypes, string(call.kind))
			jobs = append(jobs, river.InsertManyParams{Args: callArgs(spaceID, subscription.ID, id, call, now)})
		}
	}
	if len(jobs) == 0 {
		return nil
	}
	if err := queries.InsertEventDeliveries(ctx, rows); err != nil {
		return fmt.Errorf("note calls of event subscriptions: %w", err)
	}
	if _, err := s.jobs.InsertManyTx(ctx, tx, jobs); err != nil {
		return fmt.Errorf("queue calls of event subscriptions: %w", err)
	}
	return nil
}

// pause stops queueing calls of a subscription until the given time and queues the resync it gets then, unless it is
// paused already.
func (s *Service) pause(ctx context.Context, tx pgx.Tx, queries *dbgen.Queries, spaceID, subscriptionID uuid.UUID, until time.Time) error {
	_, err := queries.PauseEventSubscription(ctx, dbgen.PauseEventSubscriptionParams{SpaceID: spaceID, ID: subscriptionID, PausedUntil: &until})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("pause event subscription: %w", err)
	}
	slog.InfoContext(ctx, "event subscription paused", "space", spaceID, "subscription", subscriptionID)
	return s.queueResync(ctx, tx, spaceID, subscriptionID, until)
}

// queueResync queues a call that tells the address that calls were left out, to be made at the given time.
func (s *Service) queueResync(ctx context.Context, tx pgx.Tx, spaceID, subscriptionID uuid.UUID, at time.Time) error {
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
	args := EventCallArgs{SpaceID: spaceID, SubscriptionID: subscriptionID, DeliveryID: id, Type: kind, OccurredAt: at}
	if _, err := s.jobs.InsertTx(ctx, tx, args, &river.InsertOpts{ScheduledAt: at}); err != nil {
		return fmt.Errorf("queue resync: %w", err)
	}
	return nil
}

// callArgs are the arguments of the job of one call.
func callArgs(spaceID, subscriptionID, deliveryID uuid.UUID, call pendingCall, now time.Time) EventCallArgs {
	o := call.occurrence
	args := EventCallArgs{
		SpaceID: spaceID, SubscriptionID: subscriptionID, DeliveryID: deliveryID, Type: string(call.kind),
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

// EventCallArgs is one call of an event subscription. It names what happened, never the message itself: the call
// carries the message as the bot reads it when the call is made, and the job's row keeps no text.
type EventCallArgs struct {
	SpaceID        uuid.UUID  `json:"spaceId"`
	SubscriptionID uuid.UUID  `json:"subscriptionId"`
	DeliveryID     uuid.UUID  `json:"deliveryId"`
	Type           string     `json:"type"`
	ConversationID *uuid.UUID `json:"conversationId,omitempty"`
	MessageID      *uuid.UUID `json:"messageId,omitempty"`
	// MemberID is who joined or left, or who reacted.
	MemberID   *uuid.UUID `json:"memberId,omitempty"`
	Emoji      string     `json:"emoji,omitempty"`
	ActorID    *uuid.UUID `json:"actorId,omitempty"`
	OccurredAt time.Time  `json:"occurredAt"`
}

func (EventCallArgs) Kind() string { return "event_call" }

func (EventCallArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: QueueWebhooks, MaxAttempts: eventCallAttempts}
}

// EventCallWorker makes the calls of event subscriptions.
type EventCallWorker struct {
	river.WorkerDefaults[EventCallArgs]
	service *Service
	results *prometheus.CounterVec
}

// NewEventCallWorker returns the worker of the calls; results counts them, if given.
func NewEventCallWorker(service *Service, results *prometheus.CounterVec) *EventCallWorker {
	return &EventCallWorker{service: service, results: results}
}

func (w *EventCallWorker) Timeout(*river.Job[EventCallArgs]) time.Duration {
	return eventCallJobTimeout
}

// NextRetry waits eventRetryFirst after the first failure and twice as long after each next one, up to
// eventRetryLongest.
func (w *EventCallWorker) NextRetry(job *river.Job[EventCallArgs]) time.Time {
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

func (w *EventCallWorker) count(result string) {
	if w.results != nil {
		w.results.WithLabelValues(result).Inc()
	}
}

func (w *EventCallWorker) Work(ctx context.Context, job *river.Job[EventCallArgs]) error {
	result, err := w.service.deliver(ctx, job.Args, job.CreatedAt)
	if result != "" {
		w.count(result)
	}
	return err
}

// preparedCall is a call ready to go: where to and what, signed with which secret. secret is nil where the
// application's keys no longer open it: such a call fails without being made.
type preparedCall struct {
	address string
	secret  []byte
	call    openapi.EventCall
}

// deliver makes one call and notes how it went. It returns the result for the metric, empty where nothing was to be
// done, and the error that has River retry the call; after EventCallRetry it gives up.
func (s *Service) deliver(ctx context.Context, args EventCallArgs, queued time.Time) (string, error) {
	prepared, dropped, err := s.prepareCall(ctx, args)
	switch {
	case err != nil:
		return "", err
	case dropped:
		return callDropped, nil
	case prepared == nil:
		return "", nil
	}
	var outcome callOutcome
	if prepared.secret == nil {
		// A rotation of the keys dropped the one the secret was sealed with; "New secret" seals it anew.
		failure := string(openapi.EventDeliveryErrorError)
		outcome.failure = &failure
	} else {
		outcome = s.callAddress(ctx, prepared.address, prepared.secret, prepared.call)
	}
	givingUp := outcome.failure != nil && s.now().Sub(queued) >= EventCallRetry
	if err := s.noteCall(ctx, args, outcome, givingUp); err != nil {
		return "", err
	}
	switch {
	case outcome.failure == nil:
		return callDelivered, nil
	case givingUp:
		return callGivenUp, river.JobCancel(fmt.Errorf("call of event subscription failed for %s: %s", EventCallRetry, *outcome.failure))
	}
	return callFailed, fmt.Errorf("call of event subscription failed: %s", *outcome.failure)
}

// prepareCall reads the subscription as it is now and builds the call as the bot reads what it is about. dropped is
// true where the call is not made: the installation switched outbound integrations off, the subscription is
// disabled or no longer wants the type, the bot was removed or no longer belongs to the conversation. Neither a
// call nor dropped means there is nothing to do: the subscription, or the space, is gone, or the call was made.
func (s *Service) prepareCall(ctx context.Context, args EventCallArgs) (*preparedCall, bool, error) {
	var row dbgen.GetEventSubscriptionForDeliveryRow
	dropped := false
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		var err error
		row, err = scope.Queries.GetEventSubscriptionForDelivery(ctx, dbgen.GetEventSubscriptionForDeliveryParams{
			SpaceID: args.SpaceID, SubscriptionID: args.SubscriptionID, DeliveryID: args.DeliveryID,
		})
		if err != nil {
			return err
		}
		system := args.Type == string(openapi.CallResync)
		if row.State == string(openapi.DeliveryPending) &&
			(!s.subscriptions.enabled || row.DisabledAt != nil || (!system && !slices.Contains(row.EventTypes, args.Type))) {
			dropped = true
			return dropCall(ctx, scope.Queries, args)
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
		ActorId: args.ActorID,
	}
	// What the call is about is read as the bot: a bot that was removed, or a space that was deleted, gets nothing.
	err = s.tenants.InSpace(ctx, tenant.Bot(row.MemberID), args.SpaceID, tenant.Live, func(scope *tenant.Scope) error {
		allowed, err := s.fillCall(ctx, scope, args, &call)
		if err != nil || allowed {
			return err
		}
		dropped = true
		return dropCall(ctx, scope.Queries, args)
	})
	var refused *apierror.Error
	if errors.As(err, &refused) {
		dropped = true
		err = s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
			return dropCall(ctx, scope.Queries, args)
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
	return &preparedCall{address: row.Url, secret: signingSecret, call: call}, false, nil
}

// dropCall notes that a call is not made.
func dropCall(ctx context.Context, queries *dbgen.Queries, args EventCallArgs) error {
	if err := queries.DropEventDelivery(ctx, dbgen.DropEventDeliveryParams{SpaceID: args.SpaceID, ID: args.DeliveryID}); err != nil {
		return fmt.Errorf("drop call: %w", err)
	}
	return nil
}

// fillCall puts into a call what it is about, as the bot reads it now, and reports whether the bot may read it: it
// must belong to the conversation, except to hear that it was removed from it.
func (s *Service) fillCall(ctx context.Context, scope *tenant.Scope, args EventCallArgs, call *openapi.EventCall) (bool, error) {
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

// noteCall notes how an attempt went. A call that was delivered ends the run of failures of its subscription; one
// that failed starts it, and once all calls have failed for EventCallRetry, the subscription is disabled and whoever
// it concerns is told.
func (s *Service) noteCall(ctx context.Context, args EventCallArgs, outcome callOutcome, givingUp bool) error {
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		state := string(openapi.DeliveryDelivered)
		switch {
		case outcome.failure != nil && givingUp:
			state = string(openapi.DeliveryFailed)
		case outcome.failure != nil:
			state = string(openapi.DeliveryPending)
		}
		err := scope.Queries.RecordDeliveryAttempt(ctx, dbgen.RecordDeliveryAttemptParams{
			SpaceID: args.SpaceID, ID: args.DeliveryID, State: state, Status: outcome.status, Error: outcome.failure,
			DurationMs: &outcome.durationMs,
		})
		if err != nil {
			return fmt.Errorf("note attempt of call: %w", err)
		}
		if outcome.failure == nil {
			err = scope.Queries.ClearEventSubscriptionFailing(ctx, dbgen.ClearEventSubscriptionFailingParams{SpaceID: args.SpaceID, ID: args.SubscriptionID})
			if err != nil {
				return fmt.Errorf("note delivered call: %w", err)
			}
		} else if err := s.noteFailure(ctx, scope, args.SubscriptionID); err != nil {
			return err
		}
		if state == string(openapi.DeliveryPending) {
			return nil
		}
		return trimDeliveries(ctx, scope.Queries, args.SpaceID, args.SubscriptionID, s.now())
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}

// noteFailure notes that a call of a subscription failed, and disables it once all its calls have failed for
// EventCallRetry. A subscription that was removed meanwhile is gone with its calls.
func (s *Service) noteFailure(ctx context.Context, scope *tenant.Scope, subscriptionID uuid.UUID) error {
	failing, err := scope.Queries.NoteEventSubscriptionFailing(ctx, dbgen.NoteEventSubscriptionFailingParams{SpaceID: scope.Space.ID, ID: subscriptionID})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("note failed call: %w", err)
	}
	before := s.now().Add(-EventCallRetry)
	if failing.DisabledAt != nil || failing.FailingSince.After(before) {
		return nil
	}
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
			"seiner Aufrufe angekommen. Wer Bots verwalten darf, schaltet es unter Integrationen wieder ein: %s", host, link)
	}
	return fmt.Sprintf("The event subscription of this bot to **%s** is switched off: none of its calls has arrived "+
		"for 24 hours. Whoever may manage bots switches it on again under Integrations: %s", host, link)
}
