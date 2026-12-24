package accounts

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/push"
)

// PushConfiguration returns what a browser signs up for Web Push with: the public key of the server, none
// where the environment offers no Web Push.
func (s *Service) PushConfiguration() openapi.PushConfiguration {
	if !s.push.Enabled() {
		return openapi.PushConfiguration{}
	}
	key := s.push.ApplicationServerKey()
	return openapi.PushConfiguration{ApplicationServerKey: &key}
}

// SetPushSubscription notes where the push service reaches the browser of a session. The address belongs
// to that session and ends with it; a new one takes the place of the one before. The server only ever
// calls push services it knows, so anything else is refused here already (push.Sender.Allowed).
func (s *Service) SetPushSubscription(ctx context.Context, accountID, sessionID uuid.UUID, body openapi.PushSubscriptionUpdate) (openapi.PushSubscription, error) {
	if !s.push.Enabled() || !s.push.Allowed(body.Endpoint) {
		return openapi.PushSubscription{}, apierror.InvalidFields([]apierror.FieldError{{Field: "endpoint", Code: apierror.FieldInvalid}})
	}
	var stored dbgen.SetPushSubscriptionRow
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		queries := dbgen.New(tx)
		// The address belongs to the browser: whoever signed in there before loses it.
		if err := queries.ReleasePushEndpoint(ctx, dbgen.ReleasePushEndpointParams{Endpoint: body.Endpoint, SessionID: sessionID}); err != nil {
			return err
		}
		var err error
		stored, err = queries.SetPushSubscription(ctx, dbgen.SetPushSubscriptionParams{
			SessionID: sessionID, AccountID: accountID, Endpoint: body.Endpoint,
		})
		if err != nil {
			return err
		}
		return queries.TrimPushSubscriptions(ctx, dbgen.TrimPushSubscriptionsParams{AccountID: accountID, Keep: push.MaxSubscriptionsPerAccount})
	})
	if err != nil {
		return openapi.PushSubscription{}, fmt.Errorf("store push subscription: %w", err)
	}
	return openapi.PushSubscription{Endpoint: stored.Endpoint, CreatedAt: stored.CreatedAt}, nil
}

// DeletePushSubscription makes the server forget the browser of a session; none is fine too.
func (s *Service) DeletePushSubscription(ctx context.Context, sessionID uuid.UUID) error {
	if err := s.queries.DeletePushSubscription(ctx, sessionID); err != nil {
		return fmt.Errorf("delete push subscription: %w", err)
	}
	return nil
}
