package api

import (
	"context"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// platformRoute is where the platform admins administer the installation (docs/specification.md 3.37). To everybody else
// it does not exist (guard.session).
const platformRoute = "/api/v1/admin/"

func (s *Server) ListPlatformSpaces(ctx context.Context, request openapi.ListPlatformSpacesRequestObject) (openapi.ListPlatformSpacesResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.spaces.ListPlatformSpaces(ctx, who, request.Params.Query, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListPlatformSpaces200JSONResponse(list), nil
}

func (s *Server) GetPlatformSpace(ctx context.Context, request openapi.GetPlatformSpaceRequestObject) (openapi.GetPlatformSpaceResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	space, err := s.spaces.GetPlatformSpace(ctx, who, request.SpaceId)
	if err != nil {
		return nil, err
	}
	return openapi.GetPlatformSpace200JSONResponse(space), nil
}

func (s *Server) PutPlatformSpaceSuspension(ctx context.Context, request openapi.PutPlatformSpaceSuspensionRequestObject) (openapi.PutPlatformSpaceSuspensionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	space, err := s.spaces.Suspend(ctx, who, request.SpaceId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.PutPlatformSpaceSuspension200JSONResponse(space), nil
}

func (s *Server) DeletePlatformSpaceSuspension(ctx context.Context, request openapi.DeletePlatformSpaceSuspensionRequestObject) (openapi.DeletePlatformSpaceSuspensionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	space, err := s.spaces.Unsuspend(ctx, who, request.SpaceId)
	if err != nil {
		return nil, err
	}
	return openapi.DeletePlatformSpaceSuspension200JSONResponse(space), nil
}

func (s *Server) PutPlatformSpaceDeletion(ctx context.Context, request openapi.PutPlatformSpaceDeletionRequestObject) (openapi.PutPlatformSpaceDeletionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	space, err := s.spaces.DeleteAsPlatformAdmin(ctx, who, request.SpaceId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.PutPlatformSpaceDeletion200JSONResponse(space), nil
}

func (s *Server) CreatePlatformAccountLookup(ctx context.Context, request openapi.CreatePlatformAccountLookupRequestObject) (openapi.CreatePlatformAccountLookupResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	account, err := s.accounts.FindForPlatformAdmin(ctx, caller(who), request.Body.Email)
	if err != nil {
		return nil, err
	}
	return openapi.CreatePlatformAccountLookup200JSONResponse(account), nil
}
