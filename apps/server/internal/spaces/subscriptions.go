package spaces

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
	"github.com/u-nik/nacho-chat/apps/server/internal/outbound"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Event subscriptions (docs/specification.md 3.26): a bot is told through signed calls to an address what happens in
// the conversations it belongs to, without a connection of its own. Whoever may manage bots subscribes a bot; the
// address answers a challenge first. What happened is collected where a transaction collects its events, and the
// calls are queued in that transaction (Enqueue in deliveries.go); worker makes them.

// Limits of event subscriptions. Clients read them from x-limits of openapi/openapi.yaml; a test keeps both in step.
const (
	MaxEventSubscriptionsPerBot   = 5
	MaxEventSubscriptionURLLength = 2000
	// EventDeliveryTimeout bounds every call, the challenge and a test included.
	EventDeliveryTimeout = 5 * time.Second
	// EventDeliveryRetry is how long a call that fails is retried, and how long all calls of a subscription may fail
	// before it is disabled.
	EventDeliveryRetry = 24 * time.Hour
	// MaxEventDeliveriesWaiting is how many calls of a subscription may wait; beyond that it pauses for EventPause.
	MaxEventDeliveriesWaiting = 1000
	EventPause                = time.Minute
	// MaxEventDeliveriesListed and EventDeliveriesKept bound the list of the last calls of a subscription.
	MaxEventDeliveriesListed = 100
	EventDeliveriesKept      = 7 * 24 * time.Hour

	// maxEventAnswer bounds what an address may answer.
	maxEventAnswer = 64 << 10
	// subscriptionSecretPurpose binds the sealed secret of a subscription to what it is: it opens as nothing else.
	subscriptionSecretPurpose = "event-subscription-secret"

	// Headers of a call besides the signature (outbound.SignedHeader).
	headerDeliveryID = "X-Nacho-Delivery-Id"
	headerEvent      = "X-Nacho-Event"
)

// EventCaller makes the calls of event subscriptions and checks their addresses before they are saved:
// outbound.Client.
type EventCaller interface {
	URLGuard
	Post(ctx context.Context, request outbound.PostRequest) (outbound.Answer, error)
}

// subscriptionSettings are what the installation decides about event subscriptions.
type subscriptionSettings struct {
	caller EventCaller
	// enabled is false where the installation switched outbound integrations off: no call goes out.
	enabled bool
}

// EventSubscriptions sets how the calls of event subscriptions are made and whether the installation makes them.
// Until it is called, no subscription is created and no call is queued.
func (s *Service) EventSubscriptions(caller EventCaller, enabled bool) {
	s.subscriptions = subscriptionSettings{caller: caller, enabled: enabled && caller != nil}
}

// eventTypeOrder is the order in which the event types of a subscription are stored and shown: that of the API
// description.
var eventTypeOrder = []openapi.EventType{
	openapi.EventMessageCreated, openapi.EventMessageChanged, openapi.EventMessageDeleted,
	openapi.EventReactionAdded, openapi.EventReactionRemoved, openapi.EventBotAdded,
	openapi.EventBotRemoved, openapi.EventMemberJoined, openapi.EventMemberLeft,
	openapi.EventBotMentioned,
}

// eventTypes checks the chosen event types: at least one, each known, each once, in the order of the description.
func eventTypes(fields *validate.Fields, chosen []openapi.EventType) []string {
	if len(chosen) == 0 {
		fields.Add("eventTypes", apierror.FieldRequired)
		return nil
	}
	for _, kind := range chosen {
		if !kind.Valid() {
			fields.Add("eventTypes", apierror.FieldInvalid)
			return nil
		}
	}
	stored := make([]string, 0, len(chosen))
	for _, kind := range eventTypeOrder {
		if slices.Contains(chosen, kind) {
			stored = append(stored, string(kind))
		}
	}
	return stored
}

// subscriptionURL checks the address of a subscription like that of a custom command (integrationURL).
func (c subscriptionSettings) subscriptionURL(fields *validate.Fields, raw string) string {
	var guard URLGuard
	if c.caller != nil {
		guard = c.caller
	}
	return integrationURL(fields, guard, raw, MaxEventSubscriptionURLLength)
}

// subscriptionRow is what the queries for one subscription and for those of a bot have in common.
type subscriptionRow struct {
	ID           uuid.UUID
	MemberID     uuid.UUID
	Url          string
	EventTypes   []string
	CreatedBy    uuid.UUID
	CreatedAt    time.Time
	Version      int32
	FailingSince *time.Time
	DisabledAt   *time.Time
	PausedUntil  *time.Time
}

// state says whether the calls of a subscription go out now.
func (c subscriptionSettings) state(row subscriptionRow, now time.Time) openapi.EventSubscriptionState {
	switch {
	case !c.enabled:
		return openapi.EventSubscriptionStateOff
	case row.DisabledAt != nil:
		return openapi.EventSubscriptionStateDisabled
	case row.PausedUntil != nil && row.PausedUntil.After(now):
		return openapi.EventSubscriptionStatePaused
	}
	return openapi.EventSubscriptionStateActive
}

// subscriptionViews shows subscriptions with who created them.
func (s *Service) subscriptionViews(ctx context.Context, scope *tenant.Scope, rows []subscriptionRow) ([]openapi.EventSubscription, error) {
	views := make([]openapi.EventSubscription, 0, len(rows))
	var ids []uuid.UUID
	for _, row := range rows {
		ids = append(ids, row.CreatedBy)
	}
	refs, err := chat.MemberRefs(ctx, scope, ids)
	if err != nil {
		return nil, err
	}
	now := s.now()
	for _, row := range rows {
		kinds := make([]openapi.EventType, 0, len(row.EventTypes))
		for _, kind := range row.EventTypes {
			kinds = append(kinds, openapi.EventType(kind))
		}
		view := openapi.EventSubscription{
			Id: row.ID, Etag: etag.Of(row.Version), BotId: row.MemberID, Url: row.Url, EventTypes: kinds,
			State: s.subscriptions.state(row, now), FailingSince: row.FailingSince, DisabledAt: row.DisabledAt,
			CreatedBy: refs[row.CreatedBy], CreatedAt: row.CreatedAt,
		}
		if view.State == openapi.EventSubscriptionStatePaused {
			view.PausedUntil = row.PausedUntil
		}
		views = append(views, view)
	}
	return views, nil
}

// subscriptionView shows one subscription of a bot; one that does not exist is not_found.
func (s *Service) subscriptionView(ctx context.Context, scope *tenant.Scope, botID, subscriptionID uuid.UUID) (openapi.EventSubscription, error) {
	row, err := scope.Queries.GetEventSubscription(ctx, dbgen.GetEventSubscriptionParams{SpaceID: scope.Space.ID, MemberID: botID, ID: subscriptionID})
	if errors.Is(err, pgx.ErrNoRows) {
		return openapi.EventSubscription{}, apierror.NotFound()
	}
	if err != nil {
		return openapi.EventSubscription{}, fmt.Errorf("load subscription: %w", err)
	}
	views, err := s.subscriptionViews(ctx, scope, []subscriptionRow{subscriptionRow(row)})
	if err != nil {
		return openapi.EventSubscription{}, err
	}
	return views[0], nil
}

// recordSubscription notes in the audit log what happened to a subscription, with its bot as the target and never
// its address or secret.
func recordSubscription(ctx context.Context, scope *tenant.Scope, action string, subscriptionID, botID uuid.UUID, data map[string]any) error {
	if data == nil {
		data = map[string]any{}
	}
	data["subscription"] = subscriptionID.String()
	return audit.Record(ctx, scope.Queries, scope.Space.ID, audit.Event{
		Action: action, Actor: scope.Member.ID, TargetType: audit.TargetMember, Target: botID, Data: data,
	})
}

// ListEventSubscriptions returns the subscriptions of a bot, the oldest first, for whoever may manage bots.
func (s *Service) ListEventSubscriptions(ctx context.Context, actor Actor, spaceID, botID uuid.UUID) (openapi.EventSubscriptionList, error) {
	list := openapi.EventSubscriptionList{Items: []openapi.EventSubscription{}}
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := mayManageBots(scope); err != nil {
			return err
		}
		if _, err := loadBot(ctx, scope.Queries, spaceID, botID); err != nil {
			return err
		}
		rows, err := scope.Queries.ListEventSubscriptionsOfBot(ctx, dbgen.ListEventSubscriptionsOfBotParams{SpaceID: spaceID, MemberID: botID})
		if err != nil {
			return fmt.Errorf("list subscriptions of bot: %w", err)
		}
		found := make([]subscriptionRow, 0, len(rows))
		for _, row := range rows {
			found = append(found, subscriptionRow(row))
		}
		list.Items, err = s.subscriptionViews(ctx, scope, found)
		return err
	})
	return list, err
}

// GetEventSubscription returns one subscription of a bot, without its secret.
func (s *Service) GetEventSubscription(ctx context.Context, actor Actor, spaceID, botID, subscriptionID uuid.UUID) (openapi.EventSubscription, error) {
	var view openapi.EventSubscription
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := mayManageBots(scope); err != nil {
			return err
		}
		if _, err := loadBot(ctx, scope.Queries, spaceID, botID); err != nil {
			return err
		}
		var err error
		view, err = s.subscriptionView(ctx, scope, botID, subscriptionID)
		return err
	})
	return view, err
}

// mayManageSubscription checks, in a transaction of its own and before the address is called, that whoever acts may
// manage the bot's subscriptions and that the bot and, if given, the subscription exist, and without one that the bot
// has room for another: the address of somebody who may not, or of one too many, is never called. Saving checks the
// count again under the lock of the bot.
func (s *Service) mayManageSubscription(ctx context.Context, actor Actor, spaceID, botID uuid.UUID, subscriptionID *uuid.UUID) error {
	return s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := mayManageBots(scope); err != nil {
			return err
		}
		if _, err := loadBot(ctx, scope.Queries, spaceID, botID); err != nil {
			return err
		}
		if subscriptionID == nil {
			count, err := scope.Queries.CountEventSubscriptionsOfBot(ctx, dbgen.CountEventSubscriptionsOfBotParams{SpaceID: spaceID, MemberID: botID})
			if err != nil {
				return fmt.Errorf("count subscriptions of bot: %w", err)
			}
			if count >= MaxEventSubscriptionsPerBot {
				return apierror.LimitReached("a bot has at most 5 event subscriptions")
			}
			return nil
		}
		_, err := scope.Queries.GetEventSubscription(ctx, dbgen.GetEventSubscriptionParams{SpaceID: spaceID, MemberID: botID, ID: *subscriptionID})
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load subscription: %w", err)
		}
		return nil
	})
}

// CreateEventSubscription subscribes a bot to events, once its address has answered the challenge. The secret is in
// the answer and nowhere else; the database keeps it sealed.
func (s *Service) CreateEventSubscription(ctx context.Context, actor Actor, spaceID, botID uuid.UUID, body openapi.EventSubscriptionCreate) (openapi.CreatedEventSubscription, error) {
	fields := &validate.Fields{}
	address := s.subscriptions.subscriptionURL(fields, body.Url)
	kinds := eventTypes(fields, body.EventTypes)
	if err := fields.Err(); err != nil {
		return openapi.CreatedEventSubscription{}, err
	}
	if !s.subscriptions.enabled {
		return openapi.CreatedEventSubscription{}, apierror.IntegrationsOff()
	}
	if err := s.mayManageSubscription(ctx, actor, spaceID, botID, nil); err != nil {
		return openapi.CreatedEventSubscription{}, err
	}
	subscriptionID, err := uuid.NewV7()
	if err != nil {
		return openapi.CreatedEventSubscription{}, err
	}
	signingSecret := secret.RandomString(32)
	if err := s.challenge(ctx, spaceID, botID, subscriptionID, address, []byte(signingSecret)); err != nil {
		return openapi.CreatedEventSubscription{}, err
	}
	sealed := s.box.Seal(subscriptionSecretPurpose, []byte(signingSecret))

	var created openapi.CreatedEventSubscription
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		// The space, then the bot (AGENTS.md); under the lock of the bot the count holds.
		if _, err := lockBot(ctx, scope, botID); err != nil {
			return err
		}
		count, err := scope.Queries.CountEventSubscriptionsOfBot(ctx, dbgen.CountEventSubscriptionsOfBotParams{SpaceID: spaceID, MemberID: botID})
		if err != nil {
			return fmt.Errorf("count subscriptions of bot: %w", err)
		}
		if count >= MaxEventSubscriptionsPerBot {
			return apierror.LimitReached("a bot has at most 5 event subscriptions")
		}
		err = scope.Queries.CreateEventSubscription(ctx, dbgen.CreateEventSubscriptionParams{
			SpaceID: spaceID, ID: subscriptionID, MemberID: botID, Url: address, EventTypes: kinds, Secret: sealed,
			CreatedBy: scope.Member.ID,
		})
		if err != nil {
			return fmt.Errorf("create subscription: %w", err)
		}
		if err := recordSubscription(ctx, scope, audit.SubscriptionCreated, subscriptionID, botID, nil); err != nil {
			return err
		}
		view, err := s.subscriptionView(ctx, scope, botID, subscriptionID)
		created = openapi.CreatedEventSubscription{Subscription: view, Secret: signingSecret}
		return err
	})
	return created, err
}

// UpdateEventSubscription changes the address and the event types of a subscription, based on the state the caller
// has read. A new address answers the challenge first, with the secret the subscription has.
func (s *Service) UpdateEventSubscription(ctx context.Context, actor Actor, spaceID, botID, subscriptionID uuid.UUID, ifMatch *string, body openapi.EventSubscriptionUpdate) (openapi.EventSubscription, error) {
	fields := &validate.Fields{}
	var address *string
	var kinds []string
	if body.Url != nil {
		value := s.subscriptions.subscriptionURL(fields, *body.Url)
		address = &value
	}
	if body.EventTypes != nil {
		kinds = eventTypes(fields, *body.EventTypes)
	}
	if err := fields.Err(); err != nil {
		return openapi.EventSubscription{}, err
	}
	version, err := etag.Version(ifMatch)
	if err != nil {
		return openapi.EventSubscription{}, err
	}
	// The challenge runs outside of the transaction that saves: nothing waits on a lock for the address. It is asked
	// with what is stored now, and the save checks that nothing changed in between, a new secret included.
	var current dbgen.LockEventSubscriptionRow
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := mayManageBots(scope); err != nil {
			return err
		}
		if _, err := loadBot(ctx, scope.Queries, spaceID, botID); err != nil {
			return err
		}
		var err error
		current, err = lockSubscription(ctx, scope, botID, subscriptionID)
		return err
	})
	if err != nil {
		return openapi.EventSubscription{}, err
	}
	if current.Version != version {
		return openapi.EventSubscription{}, apierror.PreconditionFailed()
	}
	if address != nil && *address != current.Url {
		if !s.subscriptions.enabled {
			return openapi.EventSubscription{}, apierror.IntegrationsOff()
		}
		signingSecret, err := s.box.Open(subscriptionSecretPurpose, current.Secret)
		if err != nil {
			return openapi.EventSubscription{}, fmt.Errorf("open secret of subscription: %w", err)
		}
		if err := s.challenge(ctx, spaceID, botID, subscriptionID, *address, signingSecret); err != nil {
			return openapi.EventSubscription{}, err
		}
	}

	var view openapi.EventSubscription
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, err := lockBot(ctx, scope, botID); err != nil {
			return err
		}
		locked, err := lockSubscription(ctx, scope, botID, subscriptionID)
		if err != nil {
			return err
		}
		if locked.Version != version {
			return apierror.PreconditionFailed()
		}
		row, err := scope.Queries.GetEventSubscription(ctx, dbgen.GetEventSubscriptionParams{SpaceID: spaceID, MemberID: botID, ID: subscriptionID})
		if err != nil {
			return fmt.Errorf("load subscription: %w", err)
		}
		next := dbgen.UpdateEventSubscriptionParams{SpaceID: spaceID, ID: subscriptionID, Url: row.Url, EventTypes: row.EventTypes}
		var changed []string
		if address != nil && *address != next.Url {
			next.Url = *address
			changed = append(changed, "url")
		}
		if kinds != nil && !slices.Equal(kinds, next.EventTypes) {
			next.EventTypes = kinds
			changed = append(changed, "eventTypes")
		}
		if len(changed) > 0 {
			updated, err := scope.Queries.UpdateEventSubscription(ctx, next)
			if err != nil {
				return fmt.Errorf("update subscription: %w", err)
			}
			// A new address learns of a gap the subscription was not told of yet: one the old address failed at, or
			// whose resync was under way to it and arrived there. A disabled one learns it once it is enabled.
			if next.Url != row.Url && updated.GapSince != nil && updated.DisabledAt == nil {
				if err := s.queueResync(ctx, scope.Tx, spaceID, subscriptionID, updated.Generation, s.now(), *updated.GapSince); err != nil {
					return err
				}
			}
			if err := recordSubscription(ctx, scope, audit.SubscriptionUpdated, subscriptionID, botID, map[string]any{"changed": changed}); err != nil {
				return err
			}
		}
		view, err = s.subscriptionView(ctx, scope, botID, subscriptionID)
		return err
	})
	return view, err
}

// lockSubscription locks a subscription of a bot; one that does not exist is not_found.
func lockSubscription(ctx context.Context, scope *tenant.Scope, botID, subscriptionID uuid.UUID) (dbgen.LockEventSubscriptionRow, error) {
	row, err := scope.Queries.LockEventSubscription(ctx, dbgen.LockEventSubscriptionParams{SpaceID: scope.Space.ID, MemberID: botID, ID: subscriptionID})
	if errors.Is(err, pgx.ErrNoRows) {
		return row, apierror.NotFound()
	}
	if err != nil {
		return row, fmt.Errorf("lock subscription: %w", err)
	}
	return row, nil
}

// enableAttempts is how often enabling asks the address again when the subscription changed while it was asked.
const enableAttempts = 3

// EnableEventSubscription enables a disabled subscription again once its address has answered the challenge. It
// starts afresh, and its first call is a resync: what happened in the meantime is not told. A subscription that
// changed while its address was asked, such as by a new secret, is asked again with what it has now.
func (s *Service) EnableEventSubscription(ctx context.Context, actor Actor, spaceID, botID, subscriptionID uuid.UUID) (openapi.EventSubscription, error) {
	for range enableAttempts {
		view, changed, err := s.enableOnce(ctx, actor, spaceID, botID, subscriptionID)
		if err != nil || !changed {
			return view, err
		}
	}
	return openapi.EventSubscription{}, apierror.ChallengeFailed("the subscription kept changing while its address was asked")
}

// enableOnce asks the address of a disabled subscription the challenge and enables it, unless the subscription changed
// meanwhile: then changed is true and nothing is saved.
func (s *Service) enableOnce(ctx context.Context, actor Actor, spaceID, botID, subscriptionID uuid.UUID) (openapi.EventSubscription, bool, error) {
	var current dbgen.LockEventSubscriptionRow
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := mayManageBots(scope); err != nil {
			return err
		}
		if _, err := loadBot(ctx, scope.Queries, spaceID, botID); err != nil {
			return err
		}
		var err error
		current, err = lockSubscription(ctx, scope, botID, subscriptionID)
		return err
	})
	if err != nil {
		return openapi.EventSubscription{}, false, err
	}
	if current.DisabledAt != nil {
		if !s.subscriptions.enabled {
			return openapi.EventSubscription{}, false, apierror.IntegrationsOff()
		}
		signingSecret, err := s.box.Open(subscriptionSecretPurpose, current.Secret)
		if err != nil {
			return openapi.EventSubscription{}, false, fmt.Errorf("open secret of subscription: %w", err)
		}
		if err := s.challenge(ctx, spaceID, botID, subscriptionID, current.Url, signingSecret); err != nil {
			return openapi.EventSubscription{}, false, err
		}
	}

	var view openapi.EventSubscription
	changed := false
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		view, changed = openapi.EventSubscription{}, false
		if _, err := lockBot(ctx, scope, botID); err != nil {
			return err
		}
		locked, err := lockSubscription(ctx, scope, botID, subscriptionID)
		if err != nil {
			return err
		}
		// Only one that was disabled when this began has been challenged, and only with the address and the secret it
		// had then: every change of them raises the version.
		if locked.DisabledAt != nil && current.DisabledAt != nil {
			if locked.Version != current.Version {
				changed = true
				return nil
			}
			if err := scope.Queries.EnableEventSubscription(ctx, dbgen.EnableEventSubscriptionParams{SpaceID: spaceID, ID: subscriptionID}); err != nil {
				return fmt.Errorf("enable subscription: %w", err)
			}
			if err := recordSubscription(ctx, scope, audit.SubscriptionEnabled, subscriptionID, botID, nil); err != nil {
				return err
			}
			if err := s.queueResync(ctx, scope.Tx, spaceID, subscriptionID, locked.Generation, s.now(), gapStart(locked)); err != nil {
				return err
			}
		}
		view, err = s.subscriptionView(ctx, scope, botID, subscriptionID)
		return err
	})
	return view, changed, err
}

// gapStart is since when the address of a disabled subscription may have missed calls: the earliest gap no resync it
// received named, which disabling it set to the first of the failures at the latest.
func gapStart(locked dbgen.LockEventSubscriptionRow) time.Time {
	for _, since := range []*time.Time{locked.GapSince, locked.FailingSince, locked.DisabledAt} {
		if since != nil {
			return *since
		}
	}
	return time.Time{}
}

// ReissueEventSubscriptionSecret gives a subscription a new secret, shown in the answer and nowhere else. Every call
// from now on is signed with it, also those that wait. It is a new version: a challenge asked with the old secret no
// longer counts.
func (s *Service) ReissueEventSubscriptionSecret(ctx context.Context, actor Actor, spaceID, botID, subscriptionID uuid.UUID) (openapi.CreatedEventSubscription, error) {
	signingSecret := secret.RandomString(32)
	sealed := s.box.Seal(subscriptionSecretPurpose, []byte(signingSecret))
	var created openapi.CreatedEventSubscription
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, err := lockBot(ctx, scope, botID); err != nil {
			return err
		}
		if _, err := lockSubscription(ctx, scope, botID, subscriptionID); err != nil {
			return err
		}
		if err := scope.Queries.ReplaceEventSubscriptionSecret(ctx, dbgen.ReplaceEventSubscriptionSecretParams{SpaceID: spaceID, ID: subscriptionID, Secret: sealed}); err != nil {
			return fmt.Errorf("replace secret of subscription: %w", err)
		}
		if err := recordSubscription(ctx, scope, audit.SubscriptionReissued, subscriptionID, botID, nil); err != nil {
			return err
		}
		view, err := s.subscriptionView(ctx, scope, botID, subscriptionID)
		created = openapi.CreatedEventSubscription{Subscription: view, Secret: signingSecret}
		return err
	})
	return created, err
}

// RemoveEventSubscription removes a subscription; its calls that wait and the list of its last calls go with it.
func (s *Service) RemoveEventSubscription(ctx context.Context, actor Actor, spaceID, botID, subscriptionID uuid.UUID) error {
	return s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, err := lockBot(ctx, scope, botID); err != nil {
			return err
		}
		if _, err := lockSubscription(ctx, scope, botID, subscriptionID); err != nil {
			return err
		}
		if err := scope.Queries.DeleteEventSubscription(ctx, dbgen.DeleteEventSubscriptionParams{SpaceID: spaceID, ID: subscriptionID}); err != nil {
			return fmt.Errorf("remove subscription: %w", err)
		}
		return recordSubscription(ctx, scope, audit.SubscriptionRemoved, subscriptionID, botID, nil)
	})
}

// deliveryView shows one call of a subscription.
func deliveryView(row dbgen.ListEventDeliveriesRow) openapi.EventDelivery {
	view := openapi.EventDelivery{
		Id: row.ID, Type: openapi.EventCallType(row.EventType), State: openapi.EventDeliveryState(row.State),
		Attempts: int(row.Attempts), CreatedAt: row.CreatedAt, AttemptedAt: row.AttemptedAt, FinishedAt: row.FinishedAt,
	}
	if row.Status != nil {
		status := int(*row.Status)
		view.Status = &status
	}
	if row.Error != nil {
		failure := openapi.EventDeliveryError(*row.Error)
		view.Error = &failure
	}
	if row.DurationMs != nil {
		duration := int(*row.DurationMs)
		view.DurationMs = &duration
	}
	return view
}

// ListEventDeliveries returns the last calls of a subscription, the newest first.
func (s *Service) ListEventDeliveries(ctx context.Context, actor Actor, spaceID, botID, subscriptionID uuid.UUID) (openapi.EventDeliveryList, error) {
	var list openapi.EventDeliveryList
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.EventDeliveryList{Items: []openapi.EventDelivery{}}
		if err := mayManageBots(scope); err != nil {
			return err
		}
		if _, err := loadBot(ctx, scope.Queries, spaceID, botID); err != nil {
			return err
		}
		if _, err := scope.Queries.GetEventSubscription(ctx, dbgen.GetEventSubscriptionParams{SpaceID: spaceID, MemberID: botID, ID: subscriptionID}); errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound()
		} else if err != nil {
			return fmt.Errorf("load subscription: %w", err)
		}
		rows, err := scope.Queries.ListEventDeliveries(ctx, dbgen.ListEventDeliveriesParams{
			SpaceID: spaceID, SubscriptionID: subscriptionID, KeptAfter: s.now().Add(-EventDeliveriesKept), MaxRows: MaxEventDeliveriesListed,
		})
		if err != nil {
			return fmt.Errorf("list calls of subscription: %w", err)
		}
		for _, row := range rows {
			list.Items = append(list.Items, deliveryView(row))
		}
		return nil
	})
	return list, err
}

// GetEventDelivery returns one call of a subscription.
func (s *Service) GetEventDelivery(ctx context.Context, actor Actor, spaceID, botID, subscriptionID, deliveryID uuid.UUID) (openapi.EventDelivery, error) {
	var view openapi.EventDelivery
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := mayManageBots(scope); err != nil {
			return err
		}
		if _, err := loadBot(ctx, scope.Queries, spaceID, botID); err != nil {
			return err
		}
		if _, err := scope.Queries.GetEventSubscription(ctx, dbgen.GetEventSubscriptionParams{SpaceID: spaceID, MemberID: botID, ID: subscriptionID}); errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound()
		} else if err != nil {
			return fmt.Errorf("load subscription: %w", err)
		}
		row, err := scope.Queries.GetEventDelivery(ctx, dbgen.GetEventDeliveryParams{SpaceID: spaceID, SubscriptionID: subscriptionID, ID: deliveryID})
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load call of subscription: %w", err)
		}
		view = deliveryView(dbgen.ListEventDeliveriesRow(row))
		return nil
	})
	return view, err
}

// SendTestEvent calls the address of a subscription at once with a test event and notes the call in its list. A
// failure counts toward nothing: neither toward disabling it nor as a pause.
func (s *Service) SendTestEvent(ctx context.Context, actor Actor, spaceID, botID, subscriptionID uuid.UUID) (openapi.EventDelivery, error) {
	if !s.subscriptions.enabled {
		return openapi.EventDelivery{}, apierror.IntegrationsOff()
	}
	var current dbgen.LockEventSubscriptionRow
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := mayManageBots(scope); err != nil {
			return err
		}
		if _, err := loadBot(ctx, scope.Queries, spaceID, botID); err != nil {
			return err
		}
		var err error
		current, err = lockSubscription(ctx, scope, botID, subscriptionID)
		return err
	})
	if err != nil {
		return openapi.EventDelivery{}, err
	}
	signingSecret, err := s.box.Open(subscriptionSecretPurpose, current.Secret)
	if err != nil {
		return openapi.EventDelivery{}, fmt.Errorf("open secret of subscription: %w", err)
	}
	deliveryID, err := uuid.NewV7()
	if err != nil {
		return openapi.EventDelivery{}, err
	}
	now := s.now()
	call := openapi.EventCall{
		Type: openapi.CallTest, DeliveryId: deliveryID, SubscriptionId: subscriptionID, SpaceId: spaceID,
		BotId: botID, OccurredAt: now,
	}
	outcome := s.callAddress(ctx, current.Url, signingSecret, call)
	var view openapi.EventDelivery
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		// Whoever lost the right during the call notes nothing, and a subscription removed meanwhile keeps no list.
		if _, err := lockBot(ctx, scope, botID); err != nil {
			return err
		}
		if _, err := lockSubscription(ctx, scope, botID, subscriptionID); err != nil {
			return err
		}
		state := string(openapi.DeliveryDelivered)
		if outcome.failure != nil {
			state = string(openapi.DeliveryFailed)
		}
		err := scope.Queries.InsertFinishedEventDelivery(ctx, dbgen.InsertFinishedEventDeliveryParams{
			SpaceID: spaceID, ID: deliveryID, SubscriptionID: subscriptionID, EventType: string(openapi.CallTest),
			State: state, Status: outcome.status, Error: outcome.failure, DurationMs: &outcome.durationMs,
		})
		if err != nil {
			return fmt.Errorf("note test call: %w", err)
		}
		if err := trimDeliveries(ctx, scope.Queries, spaceID, subscriptionID, s.now()); err != nil {
			return err
		}
		row, err := scope.Queries.GetEventDelivery(ctx, dbgen.GetEventDeliveryParams{SpaceID: spaceID, SubscriptionID: subscriptionID, ID: deliveryID})
		if err != nil {
			return fmt.Errorf("load test call: %w", err)
		}
		view = deliveryView(dbgen.ListEventDeliveriesRow(row))
		return nil
	})
	return view, err
}

// trimDeliveries keeps the list of the last calls of a subscription short. First it finishes the calls whose job was
// lost, as when River gave one up after its last attempt and the pod died before the job could finish the call: they
// would otherwise wait for good, counting toward the pause.
func trimDeliveries(ctx context.Context, queries *dbgen.Queries, spaceID, subscriptionID uuid.UUID, now time.Time) error {
	err := queries.FinishAbandonedDeliveries(ctx, dbgen.FinishAbandonedDeliveriesParams{
		SpaceID: spaceID, SubscriptionID: subscriptionID, AbandonedBefore: now.Add(-eventDeliveryAbandoned),
	})
	if err != nil {
		return fmt.Errorf("finish abandoned calls of subscription: %w", err)
	}
	err = queries.TrimEventDeliveries(ctx, dbgen.TrimEventDeliveriesParams{
		SpaceID: spaceID, SubscriptionID: subscriptionID, KeptAfter: now.Add(-EventDeliveriesKept), MaxRows: MaxEventDeliveriesListed,
	})
	if err != nil {
		return fmt.Errorf("trim calls of subscription: %w", err)
	}
	return nil
}

// callOutcome is how one call went, as the list of calls keeps it: status and failure of the attempt and how long it
// took. failure is nil for a call that was delivered.
type callOutcome struct {
	status     *int32
	failure    *string
	durationMs int32
	answer     []byte
}

// callAddress sends a call to the address of a subscription, signed with its secret, and says how it went. Every
// failure is one of the classes of EventDeliveryError; none names the address.
func (s *Service) callAddress(ctx context.Context, address string, signingSecret []byte, call openapi.EventCall) callOutcome {
	failed := func(class openapi.EventDeliveryError) callOutcome {
		failure := string(class)
		return callOutcome{failure: &failure}
	}
	target, err := url.Parse(address)
	if err != nil {
		return failed(openapi.EventDeliveryErrorRefused)
	}
	body, err := json.Marshal(call)
	if err != nil {
		return failed(openapi.EventDeliveryErrorError)
	}
	header := http.Header{}
	header.Set("Content-Type", "application/json")
	header.Set("Accept", "application/json")
	outbound.SignedHeader(header, signingSecret, s.now().Unix(), body)
	header.Set(headerDeliveryID, call.DeliveryId.String())
	header.Set(headerEvent, string(call.Type))
	started := time.Now()
	answer, err := s.subscriptions.caller.Post(ctx, outbound.PostRequest{
		Purpose: outbound.PurposeEventSubscription, URL: target, Header: header, Body: body,
		Limit: maxEventAnswer, Timeout: EventDeliveryTimeout,
	})
	outcome := callOutcome{durationMs: int32(time.Since(started).Milliseconds())}
	var status *outbound.StatusError
	switch {
	case err == nil:
		code := int32(answer.Status)
		outcome.status, outcome.answer = &code, answer.Body
		return outcome
	case errors.As(err, &status):
		code := int32(status.Status)
		outcome.status = &code
		outcome.failure = failed(openapi.EventDeliveryErrorStatus).failure
	case errors.Is(err, outbound.ErrRefused):
		outcome.failure = failed(openapi.EventDeliveryErrorRefused).failure
	case errors.Is(err, outbound.ErrTimeout):
		outcome.failure = failed(openapi.EventDeliveryErrorTimeout).failure
	case errors.Is(err, outbound.ErrTooLarge):
		// The status came before the body that was too large.
		if answer.Status != 0 {
			code := int32(answer.Status)
			outcome.status = &code
		}
		outcome.failure = failed(openapi.EventDeliveryErrorTooLarge).failure
	default:
		outcome.failure = failed(openapi.EventDeliveryErrorError).failure
	}
	return outcome
}

// challenge asks an address whether it wants the calls of a subscription: it must answer with the value it was sent.
// Anything else is challenge_failed, with what went wrong but never the address.
func (s *Service) challenge(ctx context.Context, spaceID, botID, subscriptionID uuid.UUID, address string, signingSecret []byte) error {
	value := secret.RandomString(24)
	call := openapi.EventCall{
		Type: openapi.CallChallenge, SubscriptionId: subscriptionID, SpaceId: spaceID, BotId: botID,
		OccurredAt: s.now(), Challenge: &value,
	}
	var err error
	if call.DeliveryId, err = uuid.NewV7(); err != nil {
		return err
	}
	outcome := s.callAddress(ctx, address, signingSecret, call)
	if outcome.failure != nil {
		switch openapi.EventDeliveryError(*outcome.failure) {
		case openapi.EventDeliveryErrorRefused:
			return apierror.ChallengeFailed("the address may not be called")
		case openapi.EventDeliveryErrorTimeout:
			return apierror.ChallengeFailed("the address did not answer the challenge in time")
		case openapi.EventDeliveryErrorStatus:
			return apierror.ChallengeFailed("the address answered the challenge with status " + strconv.Itoa(int(*outcome.status)))
		case openapi.EventDeliveryErrorTooLarge:
			return apierror.ChallengeFailed("the answer to the challenge is too large")
		default:
			return apierror.ChallengeFailed("the address cannot be reached")
		}
	}
	var answer openapi.EventChallengeAnswer
	if err := json.Unmarshal(outcome.answer, &answer); err != nil || subtle.ConstantTimeCompare([]byte(answer.Challenge), []byte(value)) != 1 {
		return apierror.ChallengeFailed("the address did not answer with the value of the challenge")
	}
	return nil
}
