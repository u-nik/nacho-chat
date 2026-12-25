package api

import (
	"context"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func savedMessageRoute(spaceID, messageID uuid.UUID) string {
	return spaceRoute(spaceID) + "/saved-messages/" + messageID.String()
}

func (s *Server) ListSavedMessages(ctx context.Context, request openapi.ListSavedMessagesRequestObject) (openapi.ListSavedMessagesResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListSavedMessages(ctx, who.AccountID, request.SpaceId, request.Params.Due, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListSavedMessages200JSONResponse(list), nil
}

func (s *Server) ListSavedMessageMarks(ctx context.Context, request openapi.ListSavedMessageMarksRequestObject) (openapi.ListSavedMessageMarksResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListSavedMessageMarks(ctx, who.AccountID, request.SpaceId)
	if err != nil {
		return nil, err
	}
	return openapi.ListSavedMessageMarks200JSONResponse(list), nil
}

func (s *Server) GetSavedMessage(ctx context.Context, request openapi.GetSavedMessageRequestObject) (openapi.GetSavedMessageResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	saved, err := s.chat.GetSavedMessage(ctx, who.AccountID, request.SpaceId, request.MessageId)
	if err != nil {
		return nil, err
	}
	return openapi.GetSavedMessage200JSONResponse{
		Body: saved, Headers: openapi.GetSavedMessage200ResponseHeaders{ETag: saved.Etag},
	}, nil
}

func (s *Server) PutSavedMessage(ctx context.Context, request openapi.PutSavedMessageRequestObject) (openapi.PutSavedMessageResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	saved, created, err := s.chat.PutSavedMessage(ctx, who.AccountID, request.SpaceId, request.MessageId, request.Params.IfMatch, *request.Body)
	if err != nil {
		return nil, err
	}
	if !created {
		return openapi.PutSavedMessage200JSONResponse{
			Body: saved, Headers: openapi.PutSavedMessage200ResponseHeaders{ETag: saved.Etag},
		}, nil
	}
	return openapi.PutSavedMessage201JSONResponse{
		Body: saved,
		Headers: openapi.PutSavedMessage201ResponseHeaders{
			Location: savedMessageRoute(request.SpaceId, request.MessageId), ETag: saved.Etag,
		},
	}, nil
}

func (s *Server) DeleteSavedMessage(ctx context.Context, request openapi.DeleteSavedMessageRequestObject) (openapi.DeleteSavedMessageResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.chat.DeleteSavedMessage(ctx, who.AccountID, request.SpaceId, request.MessageId); err != nil {
		return nil, err
	}
	return openapi.DeleteSavedMessage204Response{}, nil
}

func (s *Server) GetSavedMessageNotification(ctx context.Context, request openapi.GetSavedMessageNotificationRequestObject) (openapi.GetSavedMessageNotificationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	notification, err := s.chat.GetReminderNotification(ctx, who.Principal(), request.SpaceId, request.MessageId, who.Language)
	if err != nil {
		return nil, err
	}
	return openapi.GetSavedMessageNotification200JSONResponse(notification), nil
}
