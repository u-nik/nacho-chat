package api

import (
	"context"
	"strconv"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
)

func (s *Server) ListReplies(ctx context.Context, request openapi.ListRepliesRequestObject) (openapi.ListRepliesResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListReplies(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MessageId,
		request.Params.Before, request.Params.After, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListReplies200JSONResponse(list), nil
}

func (s *Server) CreateReply(ctx context.Context, request openapi.CreateReplyRequestObject) (openapi.CreateReplyResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	message, created, err := s.chat.CreateReply(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MessageId, *request.Body)
	if err != nil {
		return nil, err
	}
	if !created {
		return openapi.CreateReply200JSONResponse(message), nil
	}
	return openapi.CreateReply201JSONResponse{
		Body:    message,
		Headers: openapi.CreateReply201ResponseHeaders{Location: messageRoute(request.SpaceId, request.ConversationId, message.Id)},
	}, nil
}

func (s *Server) GetThread(ctx context.Context, request openapi.GetThreadRequestObject) (openapi.GetThreadResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	thread, err := s.chat.GetThread(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MessageId)
	if err != nil {
		return nil, err
	}
	return openapi.GetThread200JSONResponse(thread), nil
}

func (s *Server) PutThreadSubscription(ctx context.Context, request openapi.PutThreadSubscriptionRequestObject) (openapi.PutThreadSubscriptionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	thread, err := s.chat.FollowThread(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MessageId)
	if err != nil {
		return nil, err
	}
	return openapi.PutThreadSubscription200JSONResponse(thread), nil
}

func (s *Server) DeleteThreadSubscription(ctx context.Context, request openapi.DeleteThreadSubscriptionRequestObject) (openapi.DeleteThreadSubscriptionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.chat.UnfollowThread(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MessageId); err != nil {
		return nil, err
	}
	return openapi.DeleteThreadSubscription204Response{}, nil
}

func (s *Server) PutThreadReadState(ctx context.Context, request openapi.PutThreadReadStateRequestObject) (openapi.PutThreadReadStateResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	thread, err := s.chat.SetThreadReadState(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MessageId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.PutThreadReadState200JSONResponse(thread), nil
}

func (s *Server) ListThreads(ctx context.Context, request openapi.ListThreadsRequestObject) (openapi.ListThreadsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListThreads(ctx, who.Principal(), request.SpaceId, request.Params.ConversationId, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListThreads200JSONResponse(list), nil
}

func (s *Server) SearchMessages(ctx context.Context, request openapi.SearchMessagesRequestObject) (openapi.SearchMessagesResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	params := request.Params
	filter := chat.SearchFilter{
		ConversationID: params.ConversationId,
		AuthorID:       params.AuthorId,
		Since:          params.Since,
		Until:          params.Until,
		HasFile:        params.HasFile != nil && *params.HasFile,
		HasLink:        params.HasLink != nil && *params.HasLink,
		InThreads:      params.InThreads != nil && *params.InThreads,
	}
	list, err := s.chat.SearchMessages(ctx, who.Principal(), request.SpaceId, params.Query, filter, params.Sort, params.Cursor, params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.SearchMessages200JSONResponse(list), nil
}

func (s *Server) ListReactions(ctx context.Context, request openapi.ListReactionsRequestObject) (openapi.ListReactionsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListReactions(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MessageId,
		request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListReactions200JSONResponse(list), nil
}

func (s *Server) PutReaction(ctx context.Context, request openapi.PutReactionRequestObject) (openapi.PutReactionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	message, err := s.chat.AddReaction(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MessageId, request.Emoji)
	if err != nil {
		return nil, err
	}
	return openapi.PutReaction200JSONResponse(message), nil
}

func (s *Server) DeleteReaction(ctx context.Context, request openapi.DeleteReactionRequestObject) (openapi.DeleteReactionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.chat.RemoveReaction(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MessageId, request.Emoji); err != nil {
		return nil, err
	}
	return openapi.DeleteReaction204Response{}, nil
}

func (s *Server) ListAcknowledgements(ctx context.Context, request openapi.ListAcknowledgementsRequestObject) (openapi.ListAcknowledgementsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	state := openapi.Given
	if request.Params.State != nil {
		state = *request.Params.State
	}
	list, err := s.chat.ListAcknowledgements(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MessageId,
		state, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListAcknowledgements200JSONResponse(list), nil
}

func (s *Server) PutAcknowledgement(ctx context.Context, request openapi.PutAcknowledgementRequestObject) (openapi.PutAcknowledgementResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	message, err := s.chat.Acknowledge(ctx, who.AccountID, request.SpaceId, request.ConversationId, request.MessageId)
	if err != nil {
		return nil, err
	}
	return openapi.PutAcknowledgement200JSONResponse(message), nil
}

func (s *Server) DeleteAcknowledgement(ctx context.Context, request openapi.DeleteAcknowledgementRequestObject) (openapi.DeleteAcknowledgementResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.chat.TakeBackAcknowledgement(ctx, who.AccountID, request.SpaceId, request.ConversationId, request.MessageId); err != nil {
		return nil, err
	}
	return openapi.DeleteAcknowledgement204Response{}, nil
}

func (s *Server) CreateMessageChoice(ctx context.Context, request openapi.CreateMessageChoiceRequestObject) (openapi.CreateMessageChoiceResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	message, err := s.chat.Choose(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MessageId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.CreateMessageChoice201JSONResponse{
		Body:    message,
		Headers: openapi.CreateMessageChoice201ResponseHeaders{Location: messageRoute(request.SpaceId, request.ConversationId, request.MessageId)},
	}, nil
}

func (s *Server) OpenMessage(ctx context.Context, request openapi.OpenMessageRequestObject) (openapi.OpenMessageResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	opened, err := s.chat.OpenMessage(ctx, who.AccountID, request.SpaceId, request.ConversationId, request.MessageId)
	if err != nil {
		return nil, err
	}
	return openapi.OpenMessage200JSONResponse(opened), nil
}

func (s *Server) CountMessageOpenings(ctx context.Context, request openapi.CountMessageOpeningsRequestObject) (openapi.CountMessageOpeningsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	count, err := s.chat.CountMessageOpenings(ctx, who.AccountID, request.SpaceId, request.ConversationId, request.MessageId)
	if err != nil {
		return nil, err
	}
	return openapi.CountMessageOpenings200JSONResponse(count), nil
}

func (s *Server) ListMessageOpenings(ctx context.Context, request openapi.ListMessageOpeningsRequestObject) (openapi.ListMessageOpeningsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListMessageOpenings(ctx, who.AccountID, request.SpaceId, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListMessageOpenings200JSONResponse(list), nil
}

func (s *Server) GetMessageForm(ctx context.Context, request openapi.GetMessageFormRequestObject) (openapi.GetMessageFormResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	form, err := s.chat.MessageForm(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MessageId)
	if err != nil {
		return nil, err
	}
	return openapi.GetMessageForm200JSONResponse(form), nil
}

func (s *Server) CreateFormSubmission(ctx context.Context, request openapi.CreateFormSubmissionRequestObject) (openapi.CreateFormSubmissionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	message, err := s.chat.SubmitForm(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MessageId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.CreateFormSubmission201JSONResponse{
		Body:    message,
		Headers: openapi.CreateFormSubmission201ResponseHeaders{Location: messageRoute(request.SpaceId, request.ConversationId, request.MessageId)},
	}, nil
}

func (s *Server) ListPins(ctx context.Context, request openapi.ListPinsRequestObject) (openapi.ListPinsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListPins(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListPins200JSONResponse(list), nil
}

func (s *Server) PutPin(ctx context.Context, request openapi.PutPinRequestObject) (openapi.PutPinResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	message, err := s.chat.PinMessage(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MessageId)
	if err != nil {
		return nil, err
	}
	return openapi.PutPin200JSONResponse(message), nil
}

func (s *Server) DeletePin(ctx context.Context, request openapi.DeletePinRequestObject) (openapi.DeletePinResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.chat.UnpinMessage(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MessageId); err != nil {
		return nil, err
	}
	return openapi.DeletePin204Response{}, nil
}

func (s *Server) DeleteLinkPreview(ctx context.Context, request openapi.DeleteLinkPreviewRequestObject) (openapi.DeleteLinkPreviewResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	message, err := s.chat.RemoveLinkPreview(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MessageId, request.Position)
	if err != nil {
		return nil, err
	}
	return openapi.DeleteLinkPreview200JSONResponse(message), nil
}

func (s *Server) GetLinkPreviewImage(ctx context.Context, request openapi.GetLinkPreviewImageRequestObject) (openapi.GetLinkPreviewImageResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	address, lifetime, err := s.chat.LinkPreviewImage(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.MessageId, request.Position)
	if err != nil {
		return nil, err
	}
	// As for the preview of a file: the redirect is the same for a while and only for this browser.
	return openapi.GetLinkPreviewImage303Response{Headers: openapi.GetLinkPreviewImage303ResponseHeaders{
		Location:     address,
		CacheControl: "private, max-age=" + strconv.Itoa(int(lifetime.Seconds())),
	}}, nil
}
