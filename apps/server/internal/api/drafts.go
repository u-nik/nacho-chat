package api

import (
	"context"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
)

func (s *Server) ListDrafts(ctx context.Context, request openapi.ListDraftsRequestObject) (openapi.ListDraftsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListDrafts(ctx, who.AccountID, request.SpaceId, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListDrafts200JSONResponse(list), nil
}

func (s *Server) PutDraft(ctx context.Context, request openapi.PutDraftRequestObject) (openapi.PutDraftResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	draft, err := s.chat.PutDraft(ctx, who.AccountID, request.SpaceId, request.ConversationId, nil, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.PutDraft200JSONResponse(draft), nil
}

func (s *Server) DeleteDraft(ctx context.Context, request openapi.DeleteDraftRequestObject) (openapi.DeleteDraftResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	stays, err := s.chat.DeleteDraft(ctx, who.AccountID, request.SpaceId, request.ConversationId, nil,
		chat.DraftChange{AgeMs: request.Params.AgeMs, Replaces: request.Params.Replaces})
	if err != nil {
		return nil, err
	}
	if stays != nil {
		return openapi.DeleteDraft200JSONResponse(*stays), nil
	}
	return openapi.DeleteDraft204Response{}, nil
}

func (s *Server) PutThreadDraft(ctx context.Context, request openapi.PutThreadDraftRequestObject) (openapi.PutThreadDraftResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	draft, err := s.chat.PutDraft(ctx, who.AccountID, request.SpaceId, request.ConversationId, &request.MessageId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.PutThreadDraft200JSONResponse(draft), nil
}

func (s *Server) DeleteThreadDraft(ctx context.Context, request openapi.DeleteThreadDraftRequestObject) (openapi.DeleteThreadDraftResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	stays, err := s.chat.DeleteDraft(ctx, who.AccountID, request.SpaceId, request.ConversationId, &request.MessageId,
		chat.DraftChange{AgeMs: request.Params.AgeMs, Replaces: request.Params.Replaces})
	if err != nil {
		return nil, err
	}
	if stays != nil {
		return openapi.DeleteThreadDraft200JSONResponse(*stays), nil
	}
	return openapi.DeleteThreadDraft204Response{}, nil
}
