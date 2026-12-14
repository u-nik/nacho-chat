package api

import (
	"context"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// The event subscriptions of a bot (docs/specification.md 3.25). Only a signed-in person manages them; the
// description marks every operation here x-token: forbidden. worker makes their calls (internal/spaces).

func eventSubscriptionRoute(spaceID, botID, subscriptionID uuid.UUID) string {
	return botRoute(spaceID, botID) + "/event-subscriptions/" + subscriptionID.String()
}

func (s *Server) ListEventSubscriptions(ctx context.Context, request openapi.ListEventSubscriptionsRequestObject) (openapi.ListEventSubscriptionsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.spaces.ListEventSubscriptions(ctx, who, request.SpaceId, request.BotId)
	if err != nil {
		return nil, err
	}
	return openapi.ListEventSubscriptions200JSONResponse(list), nil
}

func (s *Server) CreateEventSubscription(ctx context.Context, request openapi.CreateEventSubscriptionRequestObject) (openapi.CreateEventSubscriptionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	created, err := s.spaces.CreateEventSubscription(ctx, who, request.SpaceId, request.BotId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.CreateEventSubscription201JSONResponse{
		Body: created,
		Headers: openapi.CreateEventSubscription201ResponseHeaders{
			Location: eventSubscriptionRoute(request.SpaceId, request.BotId, created.Subscription.Id),
		},
	}, nil
}

func (s *Server) GetEventSubscription(ctx context.Context, request openapi.GetEventSubscriptionRequestObject) (openapi.GetEventSubscriptionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	subscription, err := s.spaces.GetEventSubscription(ctx, who, request.SpaceId, request.BotId, request.SubscriptionId)
	if err != nil {
		return nil, err
	}
	return openapi.GetEventSubscription200JSONResponse{
		Body: subscription, Headers: openapi.GetEventSubscription200ResponseHeaders{ETag: subscription.Etag},
	}, nil
}

func (s *Server) UpdateEventSubscription(ctx context.Context, request openapi.UpdateEventSubscriptionRequestObject) (openapi.UpdateEventSubscriptionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	subscription, err := s.spaces.UpdateEventSubscription(ctx, who, request.SpaceId, request.BotId, request.SubscriptionId, request.Params.IfMatch, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.UpdateEventSubscription200JSONResponse{
		Body: subscription, Headers: openapi.UpdateEventSubscription200ResponseHeaders{ETag: subscription.Etag},
	}, nil
}

func (s *Server) DeleteEventSubscription(ctx context.Context, request openapi.DeleteEventSubscriptionRequestObject) (openapi.DeleteEventSubscriptionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.spaces.RemoveEventSubscription(ctx, who, request.SpaceId, request.BotId, request.SubscriptionId); err != nil {
		return nil, err
	}
	return openapi.DeleteEventSubscription204Response{}, nil
}

func (s *Server) PutEventSubscriptionActivation(ctx context.Context, request openapi.PutEventSubscriptionActivationRequestObject) (openapi.PutEventSubscriptionActivationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	subscription, err := s.spaces.EnableEventSubscription(ctx, who, request.SpaceId, request.BotId, request.SubscriptionId)
	if err != nil {
		return nil, err
	}
	return openapi.PutEventSubscriptionActivation200JSONResponse(subscription), nil
}

func (s *Server) CreateEventSubscriptionSecret(ctx context.Context, request openapi.CreateEventSubscriptionSecretRequestObject) (openapi.CreateEventSubscriptionSecretResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	created, err := s.spaces.ReissueEventSubscriptionSecret(ctx, who, request.SpaceId, request.BotId, request.SubscriptionId)
	if err != nil {
		return nil, err
	}
	return openapi.CreateEventSubscriptionSecret200JSONResponse(created), nil
}

func (s *Server) ListEventDeliveries(ctx context.Context, request openapi.ListEventDeliveriesRequestObject) (openapi.ListEventDeliveriesResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.spaces.ListEventDeliveries(ctx, who, request.SpaceId, request.BotId, request.SubscriptionId)
	if err != nil {
		return nil, err
	}
	return openapi.ListEventDeliveries200JSONResponse(list), nil
}

func (s *Server) CreateEventDelivery(ctx context.Context, request openapi.CreateEventDeliveryRequestObject) (openapi.CreateEventDeliveryResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	delivery, err := s.spaces.SendTestEvent(ctx, who, request.SpaceId, request.BotId, request.SubscriptionId)
	if err != nil {
		return nil, err
	}
	return openapi.CreateEventDelivery201JSONResponse{
		Body: delivery,
		Headers: openapi.CreateEventDelivery201ResponseHeaders{
			Location: eventSubscriptionRoute(request.SpaceId, request.BotId, request.SubscriptionId) + "/deliveries/" + delivery.Id.String(),
		},
	}, nil
}

func (s *Server) GetEventDelivery(ctx context.Context, request openapi.GetEventDeliveryRequestObject) (openapi.GetEventDeliveryResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	delivery, err := s.spaces.GetEventDelivery(ctx, who, request.SpaceId, request.BotId, request.SubscriptionId, request.DeliveryId)
	if err != nil {
		return nil, err
	}
	return openapi.GetEventDelivery200JSONResponse(delivery), nil
}
