package api

import "github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"

// operationScopes are the operations a bot's token may call, each with the scope it needs (x-scope in the
// API description). Every other operation that needs a session is closed to tokens (x-token: forbidden), so
// a new operation is closed until it is listed here; a test compares the list with the description
// (docs/specification.md 3.22).
var operationScopes = map[string]openapi.Scope{
	"GetSpace":     openapi.SpacesRead,
	"GetSpaceIcon": openapi.SpacesRead,

	"ListMembers":     openapi.MembersRead,
	"GetMember":       openapi.MembersRead,
	"GetMemberAvatar": openapi.MembersRead,

	"ListConversations":       openapi.ConversationsRead,
	"ListChannels":            openapi.ConversationsRead,
	"GetConversation":         openapi.ConversationsRead,
	"ListConversationMembers": openapi.ConversationsRead,

	"CreateChannel":            openapi.ConversationsWrite,
	"OpenDirectConversation":   openapi.ConversationsWrite,
	"UpdateConversation":       openapi.ConversationsWrite,
	"DeleteConversation":       openapi.ConversationsWrite,
	"PutConversationMember":    openapi.ConversationsWrite,
	"DeleteConversationMember": openapi.ConversationsWrite,

	"ListMessages":   openapi.MessagesRead,
	"GetMessage":     openapi.MessagesRead,
	"ListReplies":    openapi.MessagesRead,
	"GetThread":      openapi.MessagesRead,
	"ListReactions":  openapi.MessagesRead,
	"SearchMessages": openapi.MessagesRead,
	"ListThreads":    openapi.MessagesRead,

	"CreateMessage": openapi.MessagesWrite,
	"UpdateMessage": openapi.MessagesWrite,
	"DeleteMessage": openapi.MessagesWrite,
	"CreateReply":   openapi.MessagesWrite,

	"PutReaction":    openapi.ReactionsWrite,
	"DeleteReaction": openapi.ReactionsWrite,

	"GetFile":        openapi.FilesRead,
	"GetFileContent": openapi.FilesRead,

	"CreateFile":        openapi.FilesWrite,
	"PutFileCompletion": openapi.FilesWrite,
	"DeleteFile":        openapi.FilesWrite,
}
