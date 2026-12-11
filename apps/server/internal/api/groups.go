package api

import (
	"context"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
)

func groupRoute(spaceID, groupID uuid.UUID) string {
	return spaceRoute(spaceID) + "/groups/" + groupID.String()
}

func (s *Server) ListGroups(ctx context.Context, request openapi.ListGroupsRequestObject) (openapi.ListGroupsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.spaces.ListGroups(ctx, who, request.SpaceId, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListGroups200JSONResponse(list), nil
}

func (s *Server) CreateGroup(ctx context.Context, request openapi.CreateGroupRequestObject) (openapi.CreateGroupResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	group, err := s.spaces.CreateGroup(ctx, who, request.SpaceId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.CreateGroup201JSONResponse{
		Body:    group,
		Headers: openapi.CreateGroup201ResponseHeaders{Location: groupRoute(request.SpaceId, group.Id), ETag: group.Etag},
	}, nil
}

func (s *Server) GetGroup(ctx context.Context, request openapi.GetGroupRequestObject) (openapi.GetGroupResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	group, err := s.spaces.GetGroup(ctx, who, request.SpaceId, request.GroupId)
	if err != nil {
		return nil, err
	}
	return openapi.GetGroup200JSONResponse{Body: group, Headers: openapi.GetGroup200ResponseHeaders{ETag: group.Etag}}, nil
}

func (s *Server) UpdateGroup(ctx context.Context, request openapi.UpdateGroupRequestObject) (openapi.UpdateGroupResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	group, err := s.spaces.UpdateGroup(ctx, who, request.SpaceId, request.GroupId, request.Params.IfMatch, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.UpdateGroup200JSONResponse{Body: group, Headers: openapi.UpdateGroup200ResponseHeaders{ETag: group.Etag}}, nil
}

func (s *Server) DeleteGroup(ctx context.Context, request openapi.DeleteGroupRequestObject) (openapi.DeleteGroupResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.spaces.DeleteGroup(ctx, who, request.SpaceId, request.GroupId); err != nil {
		return nil, err
	}
	return openapi.DeleteGroup204Response{}, nil
}

func (s *Server) ListGroupMembers(ctx context.Context, request openapi.ListGroupMembersRequestObject) (openapi.ListGroupMembersResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.spaces.ListGroupMembers(ctx, who, request.SpaceId, request.GroupId, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListGroupMembers200JSONResponse(list), nil
}

func (s *Server) PutGroupMember(ctx context.Context, request openapi.PutGroupMemberRequestObject) (openapi.PutGroupMemberResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	member, added, err := s.spaces.AddGroupMember(ctx, who, request.SpaceId, request.GroupId, request.MemberId)
	if err != nil {
		return nil, err
	}
	if !added {
		return openapi.PutGroupMember200JSONResponse(member), nil
	}
	return openapi.PutGroupMember201JSONResponse(member), nil
}

func (s *Server) DeleteGroupMember(ctx context.Context, request openapi.DeleteGroupMemberRequestObject) (openapi.DeleteGroupMemberResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.spaces.RemoveGroupMember(ctx, who, request.SpaceId, request.GroupId, request.MemberId); err != nil {
		return nil, err
	}
	return openapi.DeleteGroupMember204Response{}, nil
}

func (s *Server) AddConversationMembers(ctx context.Context, request openapi.AddConversationMembersRequestObject) (openapi.AddConversationMembersResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	if request.Body.GroupId == uuid.Nil {
		return nil, apierror.InvalidFields([]apierror.FieldError{{Field: "groupId", Code: apierror.FieldRequired}})
	}
	added, err := s.chat.AddGroupToChannel(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.Body.GroupId)
	if err != nil {
		return nil, err
	}
	return openapi.AddConversationMembers200JSONResponse{Added: added}, nil
}
