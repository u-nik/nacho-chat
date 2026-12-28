package api

import (
	"context"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func (s *Server) ListRoles(ctx context.Context, request openapi.ListRolesRequestObject) (openapi.ListRolesResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.spaces.ListRoles(ctx, who, request.SpaceId)
	if err != nil {
		return nil, err
	}
	return openapi.ListRoles200JSONResponse(list), nil
}

func (s *Server) CreateRole(ctx context.Context, request openapi.CreateRoleRequestObject) (openapi.CreateRoleResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	role, err := s.spaces.CreateRole(ctx, who, request.SpaceId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.CreateRole201JSONResponse{
		Body:    role,
		Headers: openapi.CreateRole201ResponseHeaders{Location: spaceRoute(request.SpaceId) + "/roles/" + role.Id.String(), ETag: role.Etag},
	}, nil
}

func (s *Server) GetRole(ctx context.Context, request openapi.GetRoleRequestObject) (openapi.GetRoleResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	role, err := s.spaces.GetRole(ctx, who, request.SpaceId, request.RoleId)
	if err != nil {
		return nil, err
	}
	return openapi.GetRole200JSONResponse{Body: role, Headers: openapi.GetRole200ResponseHeaders{ETag: role.Etag}}, nil
}

func (s *Server) UpdateRole(ctx context.Context, request openapi.UpdateRoleRequestObject) (openapi.UpdateRoleResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	role, err := s.spaces.UpdateRole(ctx, who, request.SpaceId, request.RoleId, request.Params.IfMatch, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.UpdateRole200JSONResponse{Body: role, Headers: openapi.UpdateRole200ResponseHeaders{ETag: role.Etag}}, nil
}

func (s *Server) DeleteRole(ctx context.Context, request openapi.DeleteRoleRequestObject) (openapi.DeleteRoleResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.spaces.DeleteRole(ctx, who, request.SpaceId, request.RoleId, request.Params.IfMatch); err != nil {
		return nil, err
	}
	return openapi.DeleteRole204Response{}, nil
}
