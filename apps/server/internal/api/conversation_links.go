package api

import (
	"context"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func conversationLinkRoute(spaceID, conversationID, linkID uuid.UUID) string {
	return conversationRoute(spaceID, conversationID) + "/links/" + linkID.String()
}

func (s *Server) ListConversationLinks(ctx context.Context, request openapi.ListConversationLinksRequestObject) (openapi.ListConversationLinksResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListConversationLinks(ctx, who.Principal(), request.SpaceId, request.ConversationId)
	if err != nil {
		return nil, err
	}
	return openapi.ListConversationLinks200JSONResponse(list), nil
}

func (s *Server) CreateConversationLink(ctx context.Context, request openapi.CreateConversationLinkRequestObject) (openapi.CreateConversationLinkResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	link, err := s.chat.CreateConversationLink(ctx, who.Principal(), request.SpaceId, request.ConversationId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.CreateConversationLink201JSONResponse{
		Body: link,
		Headers: openapi.CreateConversationLink201ResponseHeaders{
			Location: conversationLinkRoute(request.SpaceId, request.ConversationId, link.Id), ETag: link.Etag,
		},
	}, nil
}

func (s *Server) GetConversationLink(ctx context.Context, request openapi.GetConversationLinkRequestObject) (openapi.GetConversationLinkResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	link, err := s.chat.GetConversationLink(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.LinkId)
	if err != nil {
		return nil, err
	}
	return openapi.GetConversationLink200JSONResponse{Body: link, Headers: openapi.GetConversationLink200ResponseHeaders{ETag: link.Etag}}, nil
}

func (s *Server) UpdateConversationLink(ctx context.Context, request openapi.UpdateConversationLinkRequestObject) (openapi.UpdateConversationLinkResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	link, err := s.chat.UpdateConversationLink(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.LinkId, request.Params.IfMatch, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.UpdateConversationLink200JSONResponse{Body: link, Headers: openapi.UpdateConversationLink200ResponseHeaders{ETag: link.Etag}}, nil
}

func (s *Server) PutConversationLinkPosition(ctx context.Context, request openapi.PutConversationLinkPositionRequestObject) (openapi.PutConversationLinkPositionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	list, err := s.chat.PutConversationLinkPosition(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.LinkId, request.Body.Position)
	if err != nil {
		return nil, err
	}
	return openapi.PutConversationLinkPosition200JSONResponse(list), nil
}

func (s *Server) DeleteConversationLink(ctx context.Context, request openapi.DeleteConversationLinkRequestObject) (openapi.DeleteConversationLinkResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.chat.DeleteConversationLink(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.LinkId); err != nil {
		return nil, err
	}
	return openapi.DeleteConversationLink204Response{}, nil
}
