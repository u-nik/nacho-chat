package api

import (
	"context"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func scheduledMessageRoute(spaceID, id uuid.UUID) string {
	return spaceRoute(spaceID) + "/scheduled-messages/" + id.String()
}

func (s *Server) CreateScheduledMessage(ctx context.Context, request openapi.CreateScheduledMessageRequestObject) (openapi.CreateScheduledMessageResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	scheduled, created, err := s.chat.CreateScheduledMessage(ctx, who.Principal(), request.SpaceId, request.ConversationId, *request.Body)
	if err != nil {
		return nil, err
	}
	if !created {
		return openapi.CreateScheduledMessage200JSONResponse{
			Body: scheduled, Headers: openapi.CreateScheduledMessage200ResponseHeaders{ETag: scheduled.Etag},
		}, nil
	}
	return openapi.CreateScheduledMessage201JSONResponse{
		Body: scheduled,
		Headers: openapi.CreateScheduledMessage201ResponseHeaders{
			Location: scheduledMessageRoute(request.SpaceId, scheduled.Id), ETag: scheduled.Etag,
		},
	}, nil
}

func (s *Server) ListScheduledMessages(ctx context.Context, request openapi.ListScheduledMessagesRequestObject) (openapi.ListScheduledMessagesResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListScheduledMessages(ctx, who.AccountID, request.SpaceId, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListScheduledMessages200JSONResponse(list), nil
}

func (s *Server) GetScheduledMessage(ctx context.Context, request openapi.GetScheduledMessageRequestObject) (openapi.GetScheduledMessageResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	scheduled, err := s.chat.GetScheduledMessage(ctx, who.AccountID, request.SpaceId, request.ScheduledMessageId)
	if err != nil {
		return nil, err
	}
	return openapi.GetScheduledMessage200JSONResponse{
		Body: scheduled, Headers: openapi.GetScheduledMessage200ResponseHeaders{ETag: scheduled.Etag},
	}, nil
}

func (s *Server) UpdateScheduledMessage(ctx context.Context, request openapi.UpdateScheduledMessageRequestObject) (openapi.UpdateScheduledMessageResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	scheduled, err := s.chat.UpdateScheduledMessage(ctx, who.AccountID, request.SpaceId, request.ScheduledMessageId, request.Params.IfMatch, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.UpdateScheduledMessage200JSONResponse{
		Body: scheduled, Headers: openapi.UpdateScheduledMessage200ResponseHeaders{ETag: scheduled.Etag},
	}, nil
}

func (s *Server) DeleteScheduledMessage(ctx context.Context, request openapi.DeleteScheduledMessageRequestObject) (openapi.DeleteScheduledMessageResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.chat.DeleteScheduledMessage(ctx, who.AccountID, request.SpaceId, request.ScheduledMessageId); err != nil {
		return nil, err
	}
	return openapi.DeleteScheduledMessage204Response{}, nil
}
