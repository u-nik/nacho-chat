package api

import (
	"context"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func (s *Server) GetClientSetting(ctx context.Context, request openapi.GetClientSettingRequestObject) (openapi.GetClientSettingResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	setting, err := s.accounts.ClientSetting(ctx, who.AccountID, request.Key)
	if err != nil {
		return nil, err
	}
	return openapi.GetClientSetting200JSONResponse(setting), nil
}

func (s *Server) PutClientSetting(ctx context.Context, request openapi.PutClientSettingRequestObject) (openapi.PutClientSettingResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	setting, err := s.accounts.PutClientSetting(ctx, who.AccountID, request.Key, request.Params.IfMatch, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.PutClientSetting200JSONResponse{Body: setting, Headers: openapi.PutClientSetting200ResponseHeaders{ETag: *setting.Etag}}, nil
}
