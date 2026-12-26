package api

import (
	"context"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func (s *Server) ListActivity(ctx context.Context, request openapi.ListActivityRequestObject) (openapi.ListActivityResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListActivity(ctx, who.AccountID, request.SpaceId, request.Params.Kind, request.Params.Unread, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListActivity200JSONResponse(list), nil
}

func (s *Server) GetActivityUnread(ctx context.Context, request openapi.GetActivityUnreadRequestObject) (openapi.GetActivityUnreadResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	unread, err := s.chat.ActivityUnread(ctx, who.AccountID, request.SpaceId)
	if err != nil {
		return nil, err
	}
	return openapi.GetActivityUnread200JSONResponse(unread), nil
}

func (s *Server) PutActivityVisit(ctx context.Context, request openapi.PutActivityVisitRequestObject) (openapi.PutActivityVisitResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	visit, err := s.chat.VisitActivity(ctx, who.AccountID, request.SpaceId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.PutActivityVisit200JSONResponse(visit), nil
}
