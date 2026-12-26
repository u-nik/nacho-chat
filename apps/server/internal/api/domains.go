package api

import (
	"context"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func (s *Server) ListSpaceDomains(ctx context.Context, request openapi.ListSpaceDomainsRequestObject) (openapi.ListSpaceDomainsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.spaces.ListDomains(ctx, who, request.SpaceId)
	if err != nil {
		return nil, err
	}
	return openapi.ListSpaceDomains200JSONResponse(list), nil
}

func (s *Server) CreateSpaceDomain(ctx context.Context, request openapi.CreateSpaceDomainRequestObject) (openapi.CreateSpaceDomainResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	domain, err := s.spaces.AddDomain(ctx, who, request.SpaceId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.CreateSpaceDomain201JSONResponse{
		Body:    domain,
		Headers: openapi.CreateSpaceDomain201ResponseHeaders{Location: domainRoute(request.SpaceId, domain.Id)},
	}, nil
}

func (s *Server) GetSpaceDomain(ctx context.Context, request openapi.GetSpaceDomainRequestObject) (openapi.GetSpaceDomainResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	domain, err := s.spaces.GetDomain(ctx, who, request.SpaceId, request.DomainId)
	if err != nil {
		return nil, err
	}
	return openapi.GetSpaceDomain200JSONResponse(domain), nil
}

func (s *Server) DeleteSpaceDomain(ctx context.Context, request openapi.DeleteSpaceDomainRequestObject) (openapi.DeleteSpaceDomainResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.spaces.RemoveDomain(ctx, who, request.SpaceId, request.DomainId); err != nil {
		return nil, err
	}
	return openapi.DeleteSpaceDomain204Response{}, nil
}

func (s *Server) CreateSpaceDomainCheck(ctx context.Context, request openapi.CreateSpaceDomainCheckRequestObject) (openapi.CreateSpaceDomainCheckResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	check, err := s.spaces.CheckDomain(ctx, who, request.SpaceId, request.DomainId)
	if err != nil {
		return nil, err
	}
	return openapi.CreateSpaceDomainCheck200JSONResponse(check), nil
}

func (s *Server) ListJoinableSpaces(ctx context.Context, request openapi.ListJoinableSpacesRequestObject) (openapi.ListJoinableSpacesResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.spaces.ListJoinableSpaces(ctx, who, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListJoinableSpaces200JSONResponse(list), nil
}

func (s *Server) JoinSpace(ctx context.Context, request openapi.JoinSpaceRequestObject) (openapi.JoinSpaceResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	acceptance, err := s.spaces.Join(ctx, who, request.SpaceId)
	if err != nil {
		return nil, err
	}
	return openapi.JoinSpace201JSONResponse{AcceptanceCreatedJSONResponse: created(acceptance)}, nil
}
