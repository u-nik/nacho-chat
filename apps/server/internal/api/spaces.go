package api

import (
	"context"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
)

// The routes under which a resource can be read; a response that creates one points there (Location).
const spacesRoute = "/api/v1/spaces/"

func spaceRoute(spaceID uuid.UUID) string {
	return spacesRoute + spaceID.String()
}

func memberRoute(spaceID, memberID uuid.UUID) string {
	return spaceRoute(spaceID) + "/members/" + memberID.String()
}

func deletionRoute(spaceID uuid.UUID) string {
	return spaceRoute(spaceID) + "/deletion"
}

func domainRoute(spaceID, domainID uuid.UUID) string {
	return spaceRoute(spaceID) + "/domains/" + domainID.String()
}

func invitationRoute(spaceID, invitationID uuid.UUID) string {
	return spaceRoute(spaceID) + "/invitations/" + invitationID.String()
}

func (s *Server) ListSpaces(ctx context.Context, request openapi.ListSpacesRequestObject) (openapi.ListSpacesResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.spaces.List(ctx, who, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListSpaces200JSONResponse(list), nil
}

func (s *Server) CreateSpace(ctx context.Context, request openapi.CreateSpaceRequestObject) (openapi.CreateSpaceResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	space, err := s.spaces.Create(ctx, who, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.CreateSpace201JSONResponse{
		Body:    space,
		Headers: openapi.CreateSpace201ResponseHeaders{Location: spaceRoute(space.Id), ETag: space.Etag},
	}, nil
}

func (s *Server) GetSpace(ctx context.Context, request openapi.GetSpaceRequestObject) (openapi.GetSpaceResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	space, err := s.spaces.Get(ctx, who, request.SpaceId)
	if err != nil {
		return nil, err
	}
	return openapi.GetSpace200JSONResponse{Body: space, Headers: openapi.GetSpace200ResponseHeaders{ETag: space.Etag}}, nil
}

func (s *Server) UpdateSpace(ctx context.Context, request openapi.UpdateSpaceRequestObject) (openapi.UpdateSpaceResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	space, err := s.spaces.Update(ctx, who, request.SpaceId, request.Params.IfMatch, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.UpdateSpace200JSONResponse{Body: space, Headers: openapi.UpdateSpace200ResponseHeaders{ETag: space.Etag}}, nil
}

func (s *Server) GetSpaceDeletion(ctx context.Context, request openapi.GetSpaceDeletionRequestObject) (openapi.GetSpaceDeletionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	deletion, err := s.spaces.Deletion(ctx, who, request.SpaceId)
	if err != nil {
		return nil, err
	}
	return openapi.GetSpaceDeletion200JSONResponse(deletion), nil
}

func (s *Server) PutSpaceDeletion(ctx context.Context, request openapi.PutSpaceDeletionRequestObject) (openapi.PutSpaceDeletionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	deletion, created, err := s.spaces.Delete(ctx, who, request.SpaceId, *request.Body)
	if err != nil {
		return nil, err
	}
	if !created {
		return openapi.PutSpaceDeletion200JSONResponse(deletion), nil
	}
	return openapi.PutSpaceDeletion201JSONResponse{
		Body:    deletion,
		Headers: openapi.PutSpaceDeletion201ResponseHeaders{Location: deletionRoute(request.SpaceId)},
	}, nil
}

func (s *Server) DeleteSpaceDeletion(ctx context.Context, request openapi.DeleteSpaceDeletionRequestObject) (openapi.DeleteSpaceDeletionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.spaces.Restore(ctx, who, request.SpaceId); err != nil {
		return nil, err
	}
	return openapi.DeleteSpaceDeletion204Response{}, nil
}

func (s *Server) ListMembers(ctx context.Context, request openapi.ListMembersRequestObject) (openapi.ListMembersResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	filter := spaces.MemberFilter{Query: request.Params.Query, Status: request.Params.Status, Role: request.Params.Role, RoleID: request.Params.RoleId, Bots: request.Params.Bots, Outside: request.Params.Outside, Inside: request.Params.Inside}
	list, err := s.spaces.ListMembers(ctx, who, request.SpaceId, filter, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListMembers200JSONResponse(list), nil
}

func (s *Server) GetMember(ctx context.Context, request openapi.GetMemberRequestObject) (openapi.GetMemberResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	member, err := s.spaces.GetMember(ctx, who, request.SpaceId, request.MemberId)
	if err != nil {
		return nil, err
	}
	return openapi.GetMember200JSONResponse(member), nil
}

func (s *Server) UpdateMember(ctx context.Context, request openapi.UpdateMemberRequestObject) (openapi.UpdateMemberResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	member, err := s.spaces.UpdateMember(ctx, who, request.SpaceId, request.MemberId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.UpdateMember200JSONResponse(member), nil
}

func (s *Server) PutCustomStatus(ctx context.Context, request openapi.PutCustomStatusRequestObject) (openapi.PutCustomStatusResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	member, err := s.spaces.SetCustomStatus(ctx, who, request.SpaceId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.PutCustomStatus200JSONResponse(member), nil
}

func (s *Server) DeleteCustomStatus(ctx context.Context, request openapi.DeleteCustomStatusRequestObject) (openapi.DeleteCustomStatusResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	member, err := s.spaces.ClearCustomStatus(ctx, who, request.SpaceId)
	if err != nil {
		return nil, err
	}
	return openapi.DeleteCustomStatus200JSONResponse(member), nil
}

func (s *Server) DeleteMember(ctx context.Context, request openapi.DeleteMemberRequestObject) (openapi.DeleteMemberResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.spaces.RemoveMember(ctx, who, request.SpaceId, request.MemberId, request.Params.RevokeInvitations != nil && *request.Params.RevokeInvitations); err != nil {
		return nil, err
	}
	return openapi.DeleteMember204Response{}, nil
}

func (s *Server) PutSpaceRetention(ctx context.Context, request openapi.PutSpaceRetentionRequestObject) (openapi.PutSpaceRetentionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	space, err := s.spaces.PutRetention(ctx, who, request.SpaceId, request.Params.IfMatch, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.PutSpaceRetention200JSONResponse{Body: space, Headers: openapi.PutSpaceRetention200ResponseHeaders{ETag: space.Etag}}, nil
}

func (s *Server) CountSpaceRetention(ctx context.Context, request openapi.CountSpaceRetentionRequestObject) (openapi.CountSpaceRetentionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if !request.Params.Of.Valid() {
		return nil, apierror.InvalidFields([]apierror.FieldError{{Field: "of", Code: apierror.FieldInvalid}})
	}
	count, err := s.spaces.CountRetention(ctx, who, request.SpaceId, nil, request.Params.Of == openapi.RetentionOfChannels, request.Params.Days)
	if err != nil {
		return nil, err
	}
	return openapi.CountSpaceRetention200JSONResponse(count), nil
}

func (s *Server) PutConversationRetention(ctx context.Context, request openapi.PutConversationRetentionRequestObject) (openapi.PutConversationRetentionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	state, err := s.spaces.PutChannelRetention(ctx, who, request.SpaceId, request.ConversationId, request.Params.IfMatch, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.PutConversationRetention200JSONResponse{Body: state, Headers: openapi.PutConversationRetention200ResponseHeaders{ETag: state.Etag}}, nil
}

func (s *Server) CountConversationRetention(ctx context.Context, request openapi.CountConversationRetentionRequestObject) (openapi.CountConversationRetentionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	count, err := s.spaces.CountRetention(ctx, who, request.SpaceId, &request.ConversationId, true, request.Params.Days)
	if err != nil {
		return nil, err
	}
	return openapi.CountConversationRetention200JSONResponse(count), nil
}
