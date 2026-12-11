package api

import (
	"context"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// The incoming webhooks of a channel (docs/specification.md 3.23). Only a signed-in person manages them; the
// description marks every operation here x-token: forbidden. The calls of a webhook itself come in outside /api/v1
// (hooks.go).

func webhookRoute(spaceID, conversationID, webhookID uuid.UUID) string {
	return conversationRoute(spaceID, conversationID) + "/webhooks/" + webhookID.String()
}

func (s *Server) ListIncomingWebhooks(ctx context.Context, request openapi.ListIncomingWebhooksRequestObject) (openapi.ListIncomingWebhooksResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.spaces.ListWebhooks(ctx, who, request.SpaceId, request.ConversationId)
	if err != nil {
		return nil, err
	}
	return openapi.ListIncomingWebhooks200JSONResponse(list), nil
}

func (s *Server) CreateIncomingWebhook(ctx context.Context, request openapi.CreateIncomingWebhookRequestObject) (openapi.CreateIncomingWebhookResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	created, err := s.spaces.CreateWebhook(ctx, who, request.SpaceId, request.ConversationId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.CreateIncomingWebhook201JSONResponse{
		Body: created,
		Headers: openapi.CreateIncomingWebhook201ResponseHeaders{
			Location: webhookRoute(request.SpaceId, request.ConversationId, created.Webhook.Id),
		},
	}, nil
}

func (s *Server) GetIncomingWebhook(ctx context.Context, request openapi.GetIncomingWebhookRequestObject) (openapi.GetIncomingWebhookResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	webhook, err := s.spaces.GetWebhook(ctx, who, request.SpaceId, request.ConversationId, request.WebhookId)
	if err != nil {
		return nil, err
	}
	return openapi.GetIncomingWebhook200JSONResponse(webhook), nil
}

func (s *Server) PutIncomingWebhookRevocation(ctx context.Context, request openapi.PutIncomingWebhookRevocationRequestObject) (openapi.PutIncomingWebhookRevocationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	webhook, err := s.spaces.RevokeWebhook(ctx, who, request.SpaceId, request.ConversationId, request.WebhookId)
	if err != nil {
		return nil, err
	}
	return openapi.PutIncomingWebhookRevocation200JSONResponse(webhook), nil
}

func (s *Server) CreateIncomingWebhookAddress(ctx context.Context, request openapi.CreateIncomingWebhookAddressRequestObject) (openapi.CreateIncomingWebhookAddressResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	created, err := s.spaces.ReissueWebhook(ctx, who, request.SpaceId, request.ConversationId, request.WebhookId)
	if err != nil {
		return nil, err
	}
	return openapi.CreateIncomingWebhookAddress200JSONResponse(created), nil
}
