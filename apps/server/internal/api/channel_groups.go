package api

import (
	"context"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func channelGroupRoute(spaceID, memberID, groupID uuid.UUID) string {
	return memberRoute(spaceID, memberID) + "/channel-groups/" + groupID.String()
}

func (s *Server) ListChannelGroups(ctx context.Context, request openapi.ListChannelGroupsRequestObject) (openapi.ListChannelGroupsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListChannelGroups(ctx, who.AccountID, request.SpaceId, request.MemberId)
	if err != nil {
		return nil, err
	}
	return openapi.ListChannelGroups200JSONResponse(list), nil
}

func (s *Server) CreateChannelGroup(ctx context.Context, request openapi.CreateChannelGroupRequestObject) (openapi.CreateChannelGroupResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	group, err := s.chat.CreateChannelGroup(ctx, who.AccountID, request.SpaceId, request.MemberId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.CreateChannelGroup201JSONResponse{
		Body:    group,
		Headers: openapi.CreateChannelGroup201ResponseHeaders{Location: channelGroupRoute(request.SpaceId, request.MemberId, group.Id)},
	}, nil
}

func (s *Server) GetChannelGroup(ctx context.Context, request openapi.GetChannelGroupRequestObject) (openapi.GetChannelGroupResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	group, err := s.chat.GetChannelGroup(ctx, who.AccountID, request.SpaceId, request.MemberId, request.ChannelGroupId)
	if err != nil {
		return nil, err
	}
	return openapi.GetChannelGroup200JSONResponse(group), nil
}

func (s *Server) UpdateChannelGroup(ctx context.Context, request openapi.UpdateChannelGroupRequestObject) (openapi.UpdateChannelGroupResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	group, err := s.chat.UpdateChannelGroup(ctx, who.AccountID, request.SpaceId, request.MemberId, request.ChannelGroupId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.UpdateChannelGroup200JSONResponse(group), nil
}

func (s *Server) DeleteChannelGroup(ctx context.Context, request openapi.DeleteChannelGroupRequestObject) (openapi.DeleteChannelGroupResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.chat.DeleteChannelGroup(ctx, who.AccountID, request.SpaceId, request.MemberId, request.ChannelGroupId); err != nil {
		return nil, err
	}
	return openapi.DeleteChannelGroup204Response{}, nil
}

func (s *Server) PutChannelGroupChannel(ctx context.Context, request openapi.PutChannelGroupChannelRequestObject) (openapi.PutChannelGroupChannelResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	group, err := s.chat.PutChannelGroupChannel(ctx, who.AccountID, request.SpaceId, request.MemberId, request.ChannelGroupId, request.ConversationId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.PutChannelGroupChannel200JSONResponse(group), nil
}

func (s *Server) DeleteChannelGroupChannel(ctx context.Context, request openapi.DeleteChannelGroupChannelRequestObject) (openapi.DeleteChannelGroupChannelResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	err = s.chat.DeleteChannelGroupChannel(ctx, who.AccountID, request.SpaceId, request.MemberId, request.ChannelGroupId, request.ConversationId)
	if err != nil {
		return nil, err
	}
	return openapi.DeleteChannelGroupChannel204Response{}, nil
}

func (s *Server) PutSidebarSection(ctx context.Context, request openapi.PutSidebarSectionRequestObject) (openapi.PutSidebarSectionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	section, err := s.chat.PutSidebarSection(ctx, who.AccountID, request.SpaceId, request.MemberId, request.Section, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.PutSidebarSection200JSONResponse(section), nil
}
