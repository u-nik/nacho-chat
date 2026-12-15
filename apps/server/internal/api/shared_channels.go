package api

import (
	"context"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// The routes of shared channels between spaces (docs/specification.md 3.27). Only a person acts there: the
// description closes every one of them to tokens.

func channelInvitationRoute(spaceID, invitationID uuid.UUID) string {
	return spaceRoute(spaceID) + "/channel-invitations/" + invitationID.String()
}

func sharedChannelRoute(spaceID, conversationID uuid.UUID) string {
	return spaceRoute(spaceID) + "/shared-channels/" + conversationID.String()
}

func (s *Server) ListChannelInvitations(ctx context.Context, request openapi.ListChannelInvitationsRequestObject) (openapi.ListChannelInvitationsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListChannelInvitations(ctx, who.Principal(), request.SpaceId, nil)
	if err != nil {
		return nil, err
	}
	return openapi.ListChannelInvitations200JSONResponse(list), nil
}

func (s *Server) ListChannelInvitationsOfConversation(ctx context.Context, request openapi.ListChannelInvitationsOfConversationRequestObject) (openapi.ListChannelInvitationsOfConversationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListChannelInvitations(ctx, who.Principal(), request.SpaceId, &request.ConversationId)
	if err != nil {
		return nil, err
	}
	return openapi.ListChannelInvitationsOfConversation200JSONResponse(list), nil
}

func (s *Server) CreateChannelInvitation(ctx context.Context, request openapi.CreateChannelInvitationRequestObject) (openapi.CreateChannelInvitationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	invitation, err := s.chat.CreateChannelInvitation(ctx, who.Principal(), request.SpaceId, request.ConversationId)
	if err != nil {
		return nil, err
	}
	return openapi.CreateChannelInvitation201JSONResponse{
		Body:    invitation,
		Headers: openapi.CreateChannelInvitation201ResponseHeaders{Location: channelInvitationRoute(request.SpaceId, invitation.Id)},
	}, nil
}

func (s *Server) GetChannelInvitation(ctx context.Context, request openapi.GetChannelInvitationRequestObject) (openapi.GetChannelInvitationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	invitation, err := s.chat.GetChannelInvitation(ctx, who.Principal(), request.SpaceId, request.InvitationId)
	if err != nil {
		return nil, err
	}
	return openapi.GetChannelInvitation200JSONResponse(invitation), nil
}

func (s *Server) DeleteChannelInvitation(ctx context.Context, request openapi.DeleteChannelInvitationRequestObject) (openapi.DeleteChannelInvitationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.chat.RevokeChannelInvitation(ctx, who.Principal(), request.SpaceId, request.InvitationId); err != nil {
		return nil, err
	}
	return openapi.DeleteChannelInvitation204Response{}, nil
}

func (s *Server) GetChannelInvitationPreview(ctx context.Context, request openapi.GetChannelInvitationPreviewRequestObject) (openapi.GetChannelInvitationPreviewResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	preview, err := s.chat.PreviewChannelInvitation(ctx, who.AccountID, request.Token)
	if err != nil {
		return nil, err
	}
	return openapi.GetChannelInvitationPreview200JSONResponse(preview), nil
}

func (s *Server) ListSharedChannels(ctx context.Context, request openapi.ListSharedChannelsRequestObject) (openapi.ListSharedChannelsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListSharedChannels(ctx, who.Principal(), request.SpaceId)
	if err != nil {
		return nil, err
	}
	return openapi.ListSharedChannels200JSONResponse(list), nil
}

func (s *Server) CreateSharedChannel(ctx context.Context, request openapi.CreateSharedChannelRequestObject) (openapi.CreateSharedChannelResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	created, err := s.chat.AcceptChannelInvitation(ctx, who.Principal(), request.SpaceId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.CreateSharedChannel201JSONResponse{
		Body:    created,
		Headers: openapi.CreateSharedChannel201ResponseHeaders{Location: sharedChannelRoute(request.SpaceId, created.SharedChannel.ConversationId)},
	}, nil
}

func (s *Server) GetSharedChannel(ctx context.Context, request openapi.GetSharedChannelRequestObject) (openapi.GetSharedChannelResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	shared, err := s.chat.GetSharedChannel(ctx, who.Principal(), request.SpaceId, request.ConversationId)
	if err != nil {
		return nil, err
	}
	return openapi.GetSharedChannel200JSONResponse(shared), nil
}

func (s *Server) DeleteSharedChannel(ctx context.Context, request openapi.DeleteSharedChannelRequestObject) (openapi.DeleteSharedChannelResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.chat.EndSharedChannel(ctx, who.Principal(), request.SpaceId, request.ConversationId); err != nil {
		return nil, err
	}
	return openapi.DeleteSharedChannel204Response{}, nil
}
