package api

import (
	"context"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
)

func (s *Server) PutNotificationLevel(ctx context.Context, request openapi.PutNotificationLevelRequestObject) (openapi.PutNotificationLevelResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	state, err := s.chat.SetNotificationLevel(ctx, who.Principal(), request.SpaceId, request.ConversationId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.PutNotificationLevel200JSONResponse(state), nil
}

func (s *Server) ListNotifications(ctx context.Context, request openapi.ListNotificationsRequestObject) (openapi.ListNotificationsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListNotifications(ctx, who.AccountID, request.Params.Cursor, request.Params.Limit, request.Params.Kind)
	if err != nil {
		return nil, err
	}
	return openapi.ListNotifications200JSONResponse(list), nil
}

func (s *Server) GetNotification(ctx context.Context, request openapi.GetNotificationRequestObject) (openapi.GetNotificationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	notification, err := s.chat.GetNotification(ctx, who.Principal(), request.SpaceId, request.MessageId, who.Language)
	if err != nil {
		return nil, err
	}
	return openapi.GetNotification200JSONResponse(notification), nil
}

func (s *Server) GetPushConfiguration(ctx context.Context, _ openapi.GetPushConfigurationRequestObject) (openapi.GetPushConfigurationResponseObject, error) {
	if _, err := actor(ctx); err != nil {
		return nil, err
	}
	return openapi.GetPushConfiguration200JSONResponse(s.accounts.PushConfiguration()), nil
}

func (s *Server) PutPushSubscription(ctx context.Context, request openapi.PutPushSubscriptionRequestObject) (openapi.PutPushSubscriptionResponseObject, error) {
	identity, ok := auth.IdentityFrom(ctx)
	if !ok {
		return nil, apierror.Unauthenticated()
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	subscription, err := s.accounts.SetPushSubscription(ctx, identity.AccountID, identity.SessionID, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.PutPushSubscription200JSONResponse(subscription), nil
}

func (s *Server) DeletePushSubscription(ctx context.Context, _ openapi.DeletePushSubscriptionRequestObject) (openapi.DeletePushSubscriptionResponseObject, error) {
	identity, ok := auth.IdentityFrom(ctx)
	if !ok {
		return nil, apierror.Unauthenticated()
	}
	if err := s.accounts.DeletePushSubscription(ctx, identity.SessionID); err != nil {
		return nil, err
	}
	return openapi.DeletePushSubscription204Response{}, nil
}
