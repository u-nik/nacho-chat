package mcpserver

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"slices"
	"sync"

	"github.com/google/jsonschema-go/jsonschema"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
)

// Operations are the operations of the API the tools call, as the connection of ctx (api.Connected). They check what it
// may do and which Spaces it reaches; nothing in this package does.
type Operations interface {
	ListSpaces(ctx context.Context, request openapi.ListSpacesRequestObject) (openapi.SpaceList, error)
	ListConversations(ctx context.Context, request openapi.ListConversationsRequestObject) (openapi.ConversationList, error)
	ListChannels(ctx context.Context, request openapi.ListChannelsRequestObject) (openapi.ConversationList, error)
	GetConversation(ctx context.Context, request openapi.GetConversationRequestObject) (openapi.Conversation, error)
	GetUnread(ctx context.Context, request openapi.GetUnreadRequestObject) (openapi.UnreadCounts, error)
	ListThreads(ctx context.Context, request openapi.ListThreadsRequestObject) (openapi.ThreadList, error)
	ListMembers(ctx context.Context, request openapi.ListMembersRequestObject) (openapi.MemberList, error)
	ListMessages(ctx context.Context, request openapi.ListMessagesRequestObject) (openapi.MessageList, error)
	GetMessage(ctx context.Context, request openapi.GetMessageRequestObject) (openapi.Message, error)
	GetThread(ctx context.Context, request openapi.GetThreadRequestObject) (openapi.Thread, error)
	ListReplies(ctx context.Context, request openapi.ListRepliesRequestObject) (openapi.MessageList, error)
	SearchMessages(ctx context.Context, request openapi.SearchMessagesRequestObject) (openapi.SearchResultList, error)

	// The first three report whether what they return is new: the same clientId a second time returns what there is.
	CreateMessage(ctx context.Context, request openapi.CreateMessageRequestObject) (openapi.Message, bool, error)
	CreateReply(ctx context.Context, request openapi.CreateReplyRequestObject) (openapi.Message, bool, error)
	CreateScheduledMessage(ctx context.Context, request openapi.CreateScheduledMessageRequestObject) (openapi.ScheduledMessage, bool, error)
	UpdateMessage(ctx context.Context, request openapi.UpdateMessageRequestObject) (openapi.Message, error)
	PutReaction(ctx context.Context, request openapi.PutReactionRequestObject) (openapi.Message, error)
	DeleteReaction(ctx context.Context, request openapi.DeleteReactionRequestObject) error
	OpenDirectConversation(ctx context.Context, request openapi.OpenDirectConversationRequestObject) (openapi.Conversation, error)
}

// tool is one thing an application can do. operations are the operations of the API it calls, scopes what they need
// together; a test compares the two with the API.
type tool struct {
	name, title, description string
	operations               []string
	scopes                   []openapi.Scope
	// writes says that the tool changes what others see; without it, it reads. replaces says that it takes away what was
	// there before.
	writes, replaces bool
	// add gives the tool to the server of one request.
	add func(server *mcp.Server, who *caller)
}

// tools are all of them, the same for every connection: an application learns what a person could allow it, and asks
// them when it needs more.
var tools = []tool{
	define(listSpacesTool, listSpaces),
	define(listConversationsTool, listConversations),
	define(listUnreadTool, listUnread),
	define(findMembersTool, findMembers),
	define(readMessagesTool, readMessages),
	define(readThreadTool, readThread),
	define(searchMessagesTool, searchMessages),
	define(sendMessageTool, sendMessage),
	define(editMessageTool, editMessage),
	define(scheduleMessageTool, scheduleMessage),
	define(addReactionTool, addReaction),
	define(removeReactionTool, removeReaction),
	define(openDirectMessageTool, openDirectMessage),
}

// Needs is what a tool calls and what it needs for it.
type Needs struct {
	Operations []string
	Scopes     []openapi.Scope
}

// Tools returns the needs of every tool by its name, for the test that compares them with the API.
func Tools() map[string]Needs {
	needs := make(map[string]Needs, len(tools))
	for _, tool := range tools {
		needs[tool.name] = Needs{Operations: tool.operations, Scopes: tool.scopes}
	}
	return needs
}

// define gives a tool what it does. The schemas of what it takes and answers follow from In and Out, whose fields that
// may be missing are marked omitempty.
func define[In, Out any](t tool, run func(ctx context.Context, who *caller, in In) (Out, error)) tool {
	described := sync.OnceValue(func() *mcp.Tool {
		output := schemaOf[Out]()
		visit(output, func(part *jsonschema.Schema) {
			// A later release may tell more than an application read in the list it keeps.
			part.AdditionalProperties = nil
		})
		return &mcp.Tool{
			Name: t.name, Title: t.title, Description: t.description, InputSchema: schemaOf[In](), OutputSchema: output,
			// An application goes by these when it asks the person before a call. Whoever writes reaches others; a second
			// call that is the same changes nothing more.
			Annotations: &mcp.ToolAnnotations{
				Title: t.title, ReadOnlyHint: !t.writes, DestructiveHint: new(t.replaces), IdempotentHint: true, OpenWorldHint: new(t.writes),
			},
		}
	})
	t.add = func(server *mcp.Server, who *caller) {
		mcp.AddTool(server, described(), func(_ context.Context, _ *mcp.CallToolRequest, in In) (*mcp.CallToolResult, Out, error) {
			// The context of the request, not the one of the library: it ends when the application hangs up, and it
			// knows who asks.
			out, err := run(who.ctx, who, in)
			if err != nil {
				var none Out
				return who.refuse(t.name, err), none, nil
			}
			who.result = resultOK
			return nil, out, nil
		})
	}
	return t
}

// schemaOf describes T. The library lets a list and a pointer be null as well; no answer has such a value, and not every
// application reads a type that is one of two.
func schemaOf[T any]() *jsonschema.Schema {
	schema, err := jsonschema.For[T](nil)
	if err != nil {
		// A type of this package the library cannot describe; the test of the tools finds it.
		panic(err)
	}
	visit(schema, func(part *jsonschema.Schema) {
		if len(part.Types) == 2 && part.Types[0] == "null" {
			part.Type, part.Types = part.Types[1], nil
		}
	})
	return schema
}

func visit(schema *jsonschema.Schema, change func(part *jsonschema.Schema)) {
	change(schema)
	for _, property := range schema.Properties {
		visit(property, change)
	}
	if schema.Items != nil {
		visit(schema.Items, change)
	}
}

// caller is the connection that asks, for one request.
type caller struct {
	*Handler
	ctx context.Context
	// result is what the call came to, for the count: resultOK or the code of the error.
	result string
	// spaces are the Spaces the connection reaches, once they were asked for.
	spaces []openapi.Space
}

const resultOK = "ok"

// failure is what an application reads about a call that failed: the code of the API and what to make of it.
type failure struct {
	Code    apierror.Code         `json:"code"`
	Message string                `json:"message"`
	Fields  []apierror.FieldError `json:"fields,omitempty"`
	// RetryAfterSeconds says when to try again, where waiting helps.
	RetryAfterSeconds int `json:"retryAfterSeconds,omitempty"`
}

// argumentNames are the fields of the API that the tools call something else: an error names the argument.
var argumentNames = map[string]string{
	"body": "text", "memberIds": "members", "before": "olderThan", "after": "newerThan",
}

// refuse is the result of a call that failed. What went wrong inside stays in the log.
func (c *caller) refuse(tool string, err error) *mcp.CallToolResult {
	var refusal *apierror.Error
	if !errors.As(err, &refusal) {
		slog.ErrorContext(c.ctx, "tool failed", "requestId", httpx.RequestID(c.ctx), "tool", tool, "error", err)
		refusal = &apierror.Error{Code: apierror.CodeInternal, Message: "internal error"}
	}
	c.result = string(refusal.Code)
	fields := slices.Clone(refusal.Fields)
	for i, field := range fields {
		if name, ok := argumentNames[field.Field]; ok {
			fields[i].Field = name
		}
	}
	return failed(failure{
		Code: refusal.Code, Message: refusal.Message, Fields: fields,
		RetryAfterSeconds: int(math.Ceil(refusal.RetryAfter.Seconds())),
	})
}

// misfit is the result of a call whose arguments do not fit the schema of the tool; refused says what does not.
func (c *caller) misfit(refused *mcp.CallToolResult) *mcp.CallToolResult {
	c.result = string(apierror.CodeInvalidRequest)
	message := "the arguments do not fit the tool"
	if len(refused.Content) == 1 {
		if text, ok := refused.Content[0].(*mcp.TextContent); ok {
			message = text.Text
		}
	}
	return failed(failure{Code: apierror.CodeInvalidRequest, Message: message})
}

func failed(why failure) *mcp.CallToolResult {
	text, err := json.Marshal(why)
	if err != nil {
		text = []byte(`{"code":"internal","message":"internal error"}`)
	}
	return &mcp.CallToolResult{IsError: true, Content: []mcp.Content{&mcp.TextContent{Text: string(text)}}}
}
