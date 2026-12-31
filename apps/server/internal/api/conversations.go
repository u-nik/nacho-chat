package api

import (
	"context"
	"errors"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
)

func conversationRoute(spaceID, conversationID uuid.UUID) string {
	return spaceRoute(spaceID) + "/conversations/" + conversationID.String()
}

func messageRoute(spaceID, conversationID, messageID uuid.UUID) string {
	return conversationRoute(spaceID, conversationID) + "/messages/" + messageID.String()
}

// GetBootstrap puts together what the web client asks for when it starts. Each part is the answer of a
// route of its own, with its first page; the conversations are left out for a space the account is no
// member of, which the list of spaces already tells the client.
func (s *Server) GetBootstrap(ctx context.Context, request openapi.GetBootstrapRequestObject) (openapi.GetBootstrapResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	account, err := s.accounts.Get(ctx, caller(who))
	if err != nil {
		return nil, err
	}
	spaceList, err := s.spaces.List(ctx, who, nil, nil)
	if err != nil {
		return nil, err
	}
	unread, err := s.chat.Unread(ctx, who.Principal())
	if err != nil {
		return nil, err
	}
	result := openapi.Bootstrap{Account: account, Spaces: spaceList, Unread: unread}
	if request.Params.SpaceId != nil {
		conversations, err := s.chat.ListConversations(ctx, who.Principal(), *request.Params.SpaceId, nil, nil)
		var refusal *apierror.Error
		switch {
		case errors.As(err, &refusal) && refusal.Code == apierror.CodeNotFound:
		case err != nil:
			return nil, err
		default:
			result.Conversations = &conversations
		}
	}
	return openapi.GetBootstrap200JSONResponse(result), nil
}

func (s *Server) GetUnread(ctx context.Context, _ openapi.GetUnreadRequestObject) (openapi.GetUnreadResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	unread, err := s.chat.Unread(ctx, who.Principal())
	if err != nil {
		return nil, err
	}
	return openapi.GetUnread200JSONResponse(unread), nil
}

func (s *Server) ListConversations(ctx context.Context, request openapi.ListConversationsRequestObject) (openapi.ListConversationsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListConversations(ctx, who.Principal(), request.SpaceId, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListConversations200JSONResponse(list), nil
}

func (s *Server) ListChannels(ctx context.Context, request openapi.ListChannelsRequestObject) (openapi.ListChannelsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListChannels(ctx, who.Principal(), request.SpaceId, request.Params.Cursor, request.Params.Limit, request.Params.Query, request.Params.Id)
	if err != nil {
		return nil, err
	}
	return openapi.ListChannels200JSONResponse(list), nil
}

func (s *Server) CreateChannel(ctx context.Context, request openapi.CreateChannelRequestObject) (openapi.CreateChannelResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	channel, err := s.chat.CreateChannel(ctx, who.Principal(), request.SpaceId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.CreateChannel201JSONResponse{
		Body:    channel,
		Headers: openapi.CreateChannel201ResponseHeaders{Location: conversationRoute(request.SpaceId, channel.Id), ETag: channel.Etag},
	}, nil
}

func (s *Server) ListDirectConversations(ctx context.Context, request openapi.ListDirectConversationsRequestObject) (openapi.ListDirectConversationsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListDirectConversations(ctx, who.AccountID, request.SpaceId, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListDirectConversations200JSONResponse(list), nil
}

func (s *Server) OpenDirectConversation(ctx context.Context, request openapi.OpenDirectConversationRequestObject) (openapi.OpenDirectConversationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	conversation, created, err := s.chat.OpenDirectConversation(ctx, who.Principal(), request.SpaceId, *request.Body)
	if err != nil {
		return nil, err
	}
	if !created {
		return openapi.OpenDirectConversation200JSONResponse{
			Body:    conversation,
			Headers: openapi.OpenDirectConversation200ResponseHeaders{ETag: conversation.Etag},
		}, nil
	}
	return openapi.OpenDirectConversation201JSONResponse{
		Body: conversation,
		Headers: openapi.OpenDirectConversation201ResponseHeaders{
			Location: conversationRoute(request.SpaceId, conversation.Id), ETag: conversation.Etag,
		},
	}, nil
}

func (s *Server) GetConversation(ctx context.Context, request openapi.GetConversationRequestObject) (openapi.GetConversationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	conversation, err := s.chat.GetConversation(ctx, who.Principal(), request.SpaceId, request.ConversationId)
	if err != nil {
		return nil, err
	}
	return openapi.GetConversation200JSONResponse{
		Body: conversation, Headers: openapi.GetConversation200ResponseHeaders{ETag: conversation.Etag},
	}, nil
}

func (s *Server) UpdateConversation(ctx context.Context, request openapi.UpdateConversationRequestObject) (openapi.UpdateConversationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	conversation, err := s.chat.UpdateConversation(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.Params.IfMatch, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.UpdateConversation200JSONResponse{
		Body: conversation, Headers: openapi.UpdateConversation200ResponseHeaders{ETag: conversation.Etag},
	}, nil
}

func (s *Server) DeleteConversation(ctx context.Context, request openapi.DeleteConversationRequestObject) (openapi.DeleteConversationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.chat.DeleteConversation(ctx, who.Principal(), request.SpaceId, request.ConversationId); err != nil {
		return nil, err
	}
	return openapi.DeleteConversation204Response{}, nil
}

func (s *Server) ListPrivateChannels(ctx context.Context, request openapi.ListPrivateChannelsRequestObject) (openapi.ListPrivateChannelsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListPrivateChannels(ctx, who.AccountID, request.SpaceId, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListPrivateChannels200JSONResponse(list), nil
}

func (s *Server) DeletePrivateChannel(ctx context.Context, request openapi.DeletePrivateChannelRequestObject) (openapi.DeletePrivateChannelResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.chat.DeletePrivateChannel(ctx, who.AccountID, request.SpaceId, request.ConversationId); err != nil {
		return nil, err
	}
	return openapi.DeletePrivateChannel204Response{}, nil
}

func (s *Server) ListConversationMembers(ctx context.Context, request openapi.ListConversationMembersRequestObject) (openapi.ListConversationMembersResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	posters := request.Params.Posters != nil && *request.Params.Posters
	list, err := s.chat.ListConversationMembers(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.Params.Cursor, request.Params.Limit, posters)
	if err != nil {
		return nil, err
	}
	return openapi.ListConversationMembers200JSONResponse(list), nil
}

func (s *Server) PutConversationMember(ctx context.Context, request openapi.PutConversationMemberRequestObject) (openapi.PutConversationMemberResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	member, added, err := s.chat.AddConversationMember(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MemberId)
	if err != nil {
		return nil, err
	}
	if !added {
		return openapi.PutConversationMember200JSONResponse(member), nil
	}
	return openapi.PutConversationMember201JSONResponse(member), nil
}

func (s *Server) DeleteConversationMember(ctx context.Context, request openapi.DeleteConversationMemberRequestObject) (openapi.DeleteConversationMemberResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.chat.RemoveConversationMember(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MemberId); err != nil {
		return nil, err
	}
	return openapi.DeleteConversationMember204Response{}, nil
}

func (s *Server) PutChannelPoster(ctx context.Context, request openapi.PutChannelPosterRequestObject) (openapi.PutChannelPosterResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	member, err := s.chat.AddChannelPoster(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MemberId)
	if err != nil {
		return nil, err
	}
	return openapi.PutChannelPoster200JSONResponse(member), nil
}

func (s *Server) DeleteChannelPoster(ctx context.Context, request openapi.DeleteChannelPosterRequestObject) (openapi.DeleteChannelPosterResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.chat.RemoveChannelPoster(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MemberId); err != nil {
		return nil, err
	}
	return openapi.DeleteChannelPoster204Response{}, nil
}

func (s *Server) PutFavorite(ctx context.Context, request openapi.PutFavoriteRequestObject) (openapi.PutFavoriteResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.chat.SetFavorite(ctx, who.AccountID, request.SpaceId, request.ConversationId, true); err != nil {
		return nil, err
	}
	return openapi.PutFavorite204Response{}, nil
}

func (s *Server) DeleteFavorite(ctx context.Context, request openapi.DeleteFavoriteRequestObject) (openapi.DeleteFavoriteResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.chat.SetFavorite(ctx, who.AccountID, request.SpaceId, request.ConversationId, false); err != nil {
		return nil, err
	}
	return openapi.DeleteFavorite204Response{}, nil
}

func (s *Server) PutReadState(ctx context.Context, request openapi.PutReadStateRequestObject) (openapi.PutReadStateResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	state, err := s.chat.SetReadState(ctx, who.Principal(), request.SpaceId, request.ConversationId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.PutReadState200JSONResponse(state), nil
}

func (s *Server) MarkAllRead(ctx context.Context, request openapi.MarkAllReadRequestObject) (openapi.MarkAllReadResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	if err := s.chat.MarkAllRead(ctx, who.Principal(), request.SpaceId, *request.Body); err != nil {
		return nil, err
	}
	return openapi.MarkAllRead204Response{}, nil
}

func (s *Server) ListMessages(ctx context.Context, request openapi.ListMessagesRequestObject) (openapi.ListMessagesResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListMessages(ctx, who.Principal(), request.SpaceId, request.ConversationId,
		request.Params.Before, request.Params.After, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListMessages200JSONResponse(list), nil
}

func (s *Server) CreateMessage(ctx context.Context, request openapi.CreateMessageRequestObject) (openapi.CreateMessageResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	message, created, err := s.chat.CreateMessage(ctx, who.Principal(), request.SpaceId, request.ConversationId, *request.Body)
	if err != nil {
		return nil, err
	}
	if !created {
		return openapi.CreateMessage200JSONResponse(message), nil
	}
	return openapi.CreateMessage201JSONResponse{
		Body:    message,
		Headers: openapi.CreateMessage201ResponseHeaders{Location: messageRoute(request.SpaceId, request.ConversationId, message.Id)},
	}, nil
}

func (s *Server) GetMessage(ctx context.Context, request openapi.GetMessageRequestObject) (openapi.GetMessageResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	message, err := s.chat.GetMessage(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MessageId)
	if err != nil {
		return nil, err
	}
	return openapi.GetMessage200JSONResponse(message), nil
}

func (s *Server) ListMessageVersions(ctx context.Context, request openapi.ListMessageVersionsRequestObject) (openapi.ListMessageVersionsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListMessageVersions(ctx, who.AccountID, request.SpaceId, request.ConversationId, request.MessageId)
	if err != nil {
		return nil, err
	}
	return openapi.ListMessageVersions200JSONResponse(list), nil
}

func (s *Server) UpdateMessage(ctx context.Context, request openapi.UpdateMessageRequestObject) (openapi.UpdateMessageResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	message, err := s.chat.UpdateMessage(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MessageId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.UpdateMessage200JSONResponse(message), nil
}

func (s *Server) DeleteMessage(ctx context.Context, request openapi.DeleteMessageRequestObject) (openapi.DeleteMessageResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.chat.DeleteMessage(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MessageId); err != nil {
		return nil, err
	}
	return openapi.DeleteMessage204Response{}, nil
}
