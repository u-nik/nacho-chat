package api

import (
	"context"
	"fmt"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
)

// Connected are the operations a connected application may call (docs/specification.md 3.30), in this process and
// through the guard like every request: the application acts as the person who connected it, with their permissions,
// in the spaces they chose and with the scopes they allowed. What is no method here, no tool can call.
type Connected struct {
	guard  *guard
	server *Server
}

// asConnection runs an operation for the connected application of ctx, as asBot does for a bot's token: the scope of
// the operation first, then the brake, whose buckets are those of the connection at half the burst of a person. Which
// spaces the connection reaches, the transactions of the operation check (tenant.InSpace, tenant.Account.Reaches).
// following says that the request is for a page after the first of a plain list (followingPage).
func (g *guard) asConnection(ctx context.Context, operationID string, following bool) error {
	identity, ok := auth.IdentityFrom(ctx)
	if !ok || identity.Connection == nil {
		return apierror.Unauthenticated()
	}
	scope, open := connectionOperations[operationID]
	if !open {
		return apierror.Forbidden()
	}
	if !identity.Connection.Allows(string(scope)) {
		return apierror.InsufficientScope(string(scope))
	}
	if class, limited := limitedOperations[operationID]; limited && g.limits != nil {
		if pages, ok := followingPages[class]; ok && following {
			class = pages
		}
		if allowed, wait := g.limits.AllowToken(class, identity.Connection.ID.String()); !allowed {
			return apierror.RateLimited(wait)
		}
	}
	return nil
}

// connected runs operation behind the guard and returns what its answer carries. answer takes the one answer of the
// operation apart; another one is new in the description, and the caller has to be taught it.
func connected[Request, Response, Answer any](ctx context.Context, g *guard, operationID string, following bool, request Request, operation func(context.Context, Request) (Response, error), answer func(any) (Answer, bool)) (Answer, error) {
	var none Answer
	if err := g.asConnection(ctx, operationID, following); err != nil {
		return none, err
	}
	response, err := operation(ctx, request)
	if err != nil {
		return none, err
	}
	result, ok := answer(response)
	if !ok {
		return none, fmt.Errorf("api: %s answered a connected application with %T", operationID, response)
	}
	return result, nil
}

func (c *Connected) ListSpaces(ctx context.Context, request openapi.ListSpacesRequestObject) (openapi.SpaceList, error) {
	return connected(ctx, c.guard, "ListSpaces", false, request, c.server.ListSpaces, func(response any) (openapi.SpaceList, bool) {
		list, ok := response.(openapi.ListSpaces200JSONResponse)
		return openapi.SpaceList(list), ok
	})
}

func (c *Connected) ListConversations(ctx context.Context, request openapi.ListConversationsRequestObject) (openapi.ConversationList, error) {
	return connected(ctx, c.guard, "ListConversations", false, request, c.server.ListConversations, func(response any) (openapi.ConversationList, bool) {
		list, ok := response.(openapi.ListConversations200JSONResponse)
		return openapi.ConversationList(list), ok
	})
}

func (c *Connected) ListChannels(ctx context.Context, request openapi.ListChannelsRequestObject) (openapi.ConversationList, error) {
	return connected(ctx, c.guard, "ListChannels", false, request, c.server.ListChannels, func(response any) (openapi.ConversationList, bool) {
		list, ok := response.(openapi.ListChannels200JSONResponse)
		return openapi.ConversationList(list), ok
	})
}

func (c *Connected) GetConversation(ctx context.Context, request openapi.GetConversationRequestObject) (openapi.Conversation, error) {
	return connected(ctx, c.guard, "GetConversation", false, request, c.server.GetConversation, func(response any) (openapi.Conversation, bool) {
		conversation, ok := response.(openapi.GetConversation200JSONResponse)
		return conversation.Body, ok
	})
}

func (c *Connected) GetUnread(ctx context.Context, request openapi.GetUnreadRequestObject) (openapi.UnreadCounts, error) {
	return connected(ctx, c.guard, "GetUnread", false, request, c.server.GetUnread, func(response any) (openapi.UnreadCounts, bool) {
		counts, ok := response.(openapi.GetUnread200JSONResponse)
		return openapi.UnreadCounts(counts), ok
	})
}

func (c *Connected) ListThreads(ctx context.Context, request openapi.ListThreadsRequestObject) (openapi.ThreadList, error) {
	return connected(ctx, c.guard, "ListThreads", false, request, c.server.ListThreads, func(response any) (openapi.ThreadList, bool) {
		list, ok := response.(openapi.ListThreads200JSONResponse)
		return openapi.ThreadList(list), ok
	})
}

func (c *Connected) ListMembers(ctx context.Context, request openapi.ListMembersRequestObject) (openapi.MemberList, error) {
	cursor, query := request.Params.Cursor, request.Params.Query
	following := cursor != nil && *cursor != "" && (query == nil || *query == "")
	return connected(ctx, c.guard, "ListMembers", following, request, c.server.ListMembers, func(response any) (openapi.MemberList, bool) {
		list, ok := response.(openapi.ListMembers200JSONResponse)
		return openapi.MemberList(list), ok
	})
}

func (c *Connected) ListMessages(ctx context.Context, request openapi.ListMessagesRequestObject) (openapi.MessageList, error) {
	return connected(ctx, c.guard, "ListMessages", false, request, c.server.ListMessages, func(response any) (openapi.MessageList, bool) {
		list, ok := response.(openapi.ListMessages200JSONResponse)
		return openapi.MessageList(list), ok
	})
}

func (c *Connected) GetMessage(ctx context.Context, request openapi.GetMessageRequestObject) (openapi.Message, error) {
	return connected(ctx, c.guard, "GetMessage", false, request, c.server.GetMessage, func(response any) (openapi.Message, bool) {
		message, ok := response.(openapi.GetMessage200JSONResponse)
		return openapi.Message(message), ok
	})
}

func (c *Connected) GetThread(ctx context.Context, request openapi.GetThreadRequestObject) (openapi.Thread, error) {
	return connected(ctx, c.guard, "GetThread", false, request, c.server.GetThread, func(response any) (openapi.Thread, bool) {
		thread, ok := response.(openapi.GetThread200JSONResponse)
		return openapi.Thread(thread), ok
	})
}

func (c *Connected) ListReplies(ctx context.Context, request openapi.ListRepliesRequestObject) (openapi.MessageList, error) {
	return connected(ctx, c.guard, "ListReplies", false, request, c.server.ListReplies, func(response any) (openapi.MessageList, bool) {
		list, ok := response.(openapi.ListReplies200JSONResponse)
		return openapi.MessageList(list), ok
	})
}

func (c *Connected) SearchMessages(ctx context.Context, request openapi.SearchMessagesRequestObject) (openapi.SearchResultList, error) {
	return connected(ctx, c.guard, "SearchMessages", false, request, c.server.SearchMessages, func(response any) (openapi.SearchResultList, bool) {
		list, ok := response.(openapi.SearchMessages200JSONResponse)
		return openapi.SearchResultList(list), ok
	})
}

// sent is what an operation returns that a client can repeat: created is false where it was there already.
type sent[T any] struct {
	stored  T
	created bool
}

func (c *Connected) CreateMessage(ctx context.Context, request openapi.CreateMessageRequestObject) (openapi.Message, bool, error) {
	message, err := connected(ctx, c.guard, "CreateMessage", false, request, c.server.CreateMessage, func(response any) (sent[openapi.Message], bool) {
		switch answer := response.(type) {
		case openapi.CreateMessage201JSONResponse:
			return sent[openapi.Message]{answer.Body, true}, true
		case openapi.CreateMessage200JSONResponse:
			return sent[openapi.Message]{openapi.Message(answer), false}, true
		}
		return sent[openapi.Message]{}, false
	})
	return message.stored, message.created, err
}

func (c *Connected) CreateReply(ctx context.Context, request openapi.CreateReplyRequestObject) (openapi.Message, bool, error) {
	reply, err := connected(ctx, c.guard, "CreateReply", false, request, c.server.CreateReply, func(response any) (sent[openapi.Message], bool) {
		switch answer := response.(type) {
		case openapi.CreateReply201JSONResponse:
			return sent[openapi.Message]{answer.Body, true}, true
		case openapi.CreateReply200JSONResponse:
			return sent[openapi.Message]{openapi.Message(answer), false}, true
		}
		return sent[openapi.Message]{}, false
	})
	return reply.stored, reply.created, err
}

func (c *Connected) CreateScheduledMessage(ctx context.Context, request openapi.CreateScheduledMessageRequestObject) (openapi.ScheduledMessage, bool, error) {
	scheduled, err := connected(ctx, c.guard, "CreateScheduledMessage", false, request, c.server.CreateScheduledMessage, func(response any) (sent[openapi.ScheduledMessage], bool) {
		switch answer := response.(type) {
		case openapi.CreateScheduledMessage201JSONResponse:
			return sent[openapi.ScheduledMessage]{answer.Body, true}, true
		case openapi.CreateScheduledMessage200JSONResponse:
			return sent[openapi.ScheduledMessage]{answer.Body, false}, true
		}
		return sent[openapi.ScheduledMessage]{}, false
	})
	return scheduled.stored, scheduled.created, err
}

func (c *Connected) UpdateMessage(ctx context.Context, request openapi.UpdateMessageRequestObject) (openapi.Message, error) {
	return connected(ctx, c.guard, "UpdateMessage", false, request, c.server.UpdateMessage, func(response any) (openapi.Message, bool) {
		message, ok := response.(openapi.UpdateMessage200JSONResponse)
		return openapi.Message(message), ok
	})
}

func (c *Connected) PutReaction(ctx context.Context, request openapi.PutReactionRequestObject) (openapi.Message, error) {
	return connected(ctx, c.guard, "PutReaction", false, request, c.server.PutReaction, func(response any) (openapi.Message, bool) {
		message, ok := response.(openapi.PutReaction200JSONResponse)
		return openapi.Message(message), ok
	})
}

func (c *Connected) DeleteReaction(ctx context.Context, request openapi.DeleteReactionRequestObject) error {
	_, err := connected(ctx, c.guard, "DeleteReaction", false, request, c.server.DeleteReaction, func(response any) (struct{}, bool) {
		_, ok := response.(openapi.DeleteReaction204Response)
		return struct{}{}, ok
	})
	return err
}

func (c *Connected) OpenDirectConversation(ctx context.Context, request openapi.OpenDirectConversationRequestObject) (openapi.Conversation, error) {
	return connected(ctx, c.guard, "OpenDirectConversation", false, request, c.server.OpenDirectConversation, func(response any) (openapi.Conversation, bool) {
		switch answer := response.(type) {
		case openapi.OpenDirectConversation201JSONResponse:
			return answer.Body, true
		case openapi.OpenDirectConversation200JSONResponse:
			return answer.Body, true
		}
		return openapi.Conversation{}, false
	})
}
