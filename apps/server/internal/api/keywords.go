package api

import (
	"context"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func (s *Server) GetKeywords(ctx context.Context, request openapi.GetKeywordsRequestObject) (openapi.GetKeywordsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.GetKeywords(ctx, who.AccountID, request.SpaceId)
	if err != nil {
		return nil, err
	}
	return openapi.GetKeywords200JSONResponse{Body: list, Headers: openapi.GetKeywords200ResponseHeaders{ETag: list.Etag}}, nil
}

func (s *Server) PutKeywords(ctx context.Context, request openapi.PutKeywordsRequestObject) (openapi.PutKeywordsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	list, err := s.chat.PutKeywords(ctx, who.AccountID, request.SpaceId, request.Params.IfMatch, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.PutKeywords200JSONResponse{Body: list, Headers: openapi.PutKeywords200ResponseHeaders{ETag: list.Etag}}, nil
}
