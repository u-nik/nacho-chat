package api

import (
	"context"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func (s *Server) ListInvitations(ctx context.Context, request openapi.ListInvitationsRequestObject) (openapi.ListInvitationsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.spaces.ListInvitations(ctx, who, request.SpaceId, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListInvitations200JSONResponse(list), nil
}

func (s *Server) CreateInvitation(ctx context.Context, request openapi.CreateInvitationRequestObject) (openapi.CreateInvitationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	invitation, err := s.spaces.CreateInvitation(ctx, who, request.SpaceId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.CreateInvitation201JSONResponse{
		Body:    invitation,
		Headers: openapi.CreateInvitation201ResponseHeaders{Location: invitationRoute(request.SpaceId, invitation.Id)},
	}, nil
}

func (s *Server) GetSpaceInvitation(ctx context.Context, request openapi.GetSpaceInvitationRequestObject) (openapi.GetSpaceInvitationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	invitation, err := s.spaces.GetInvitation(ctx, who, request.SpaceId, request.InvitationId)
	if err != nil {
		return nil, err
	}
	return openapi.GetSpaceInvitation200JSONResponse(invitation), nil
}

func (s *Server) DeleteInvitation(ctx context.Context, request openapi.DeleteInvitationRequestObject) (openapi.DeleteInvitationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.spaces.RevokeInvitation(ctx, who, request.SpaceId, request.InvitationId); err != nil {
		return nil, err
	}
	return openapi.DeleteInvitation204Response{}, nil
}

func (s *Server) CreateInvitationDelivery(ctx context.Context, request openapi.CreateInvitationDeliveryRequestObject) (openapi.CreateInvitationDeliveryResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	invitation, err := s.spaces.ResendInvitation(ctx, who, request.SpaceId, request.InvitationId)
	if err != nil {
		return nil, err
	}
	return openapi.CreateInvitationDelivery200JSONResponse(invitation), nil
}

func (s *Server) GetInvitation(ctx context.Context, request openapi.GetInvitationRequestObject) (openapi.GetInvitationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	preview, err := s.spaces.PreviewInvitation(ctx, who, request.Token)
	if err != nil {
		return nil, err
	}
	return openapi.GetInvitation200JSONResponse(preview), nil
}

// created wraps the answer for somebody who just became a member; it points at their membership.
func created(acceptance openapi.InvitationAcceptance) openapi.AcceptanceCreatedJSONResponse {
	return openapi.AcceptanceCreatedJSONResponse{
		Body:    acceptance,
		Headers: openapi.AcceptanceCreatedResponseHeaders{Location: memberRoute(acceptance.Space.Id, acceptance.Member.Id)},
	}
}

func (s *Server) AcceptInvitation(ctx context.Context, request openapi.AcceptInvitationRequestObject) (openapi.AcceptInvitationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	acceptance, joined, err := s.spaces.AcceptInvitation(ctx, who, request.Token)
	if err != nil {
		return nil, err
	}
	if !joined {
		return openapi.AcceptInvitation200JSONResponse{AcceptanceExistingJSONResponse: openapi.AcceptanceExistingJSONResponse(acceptance)}, nil
	}
	return openapi.AcceptInvitation201JSONResponse{AcceptanceCreatedJSONResponse: created(acceptance)}, nil
}

func (s *Server) ListAccountInvitations(ctx context.Context, request openapi.ListAccountInvitationsRequestObject) (openapi.ListAccountInvitationsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.spaces.ListAccountInvitations(ctx, who, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListAccountInvitations200JSONResponse(list), nil
}

func (s *Server) AcceptAccountInvitation(ctx context.Context, request openapi.AcceptAccountInvitationRequestObject) (openapi.AcceptAccountInvitationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	acceptance, joined, err := s.spaces.AcceptAccountInvitation(ctx, who, request.InvitationId)
	if err != nil {
		return nil, err
	}
	if !joined {
		return openapi.AcceptAccountInvitation200JSONResponse{AcceptanceExistingJSONResponse: openapi.AcceptanceExistingJSONResponse(acceptance)}, nil
	}
	return openapi.AcceptAccountInvitation201JSONResponse{AcceptanceCreatedJSONResponse: created(acceptance)}, nil
}
