package api

import "github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"

// operationScopes are the operations a bot's token may call, each with the scope it needs (x-scope in the
// API description). Every other operation that needs a session is closed to tokens (x-token: forbidden), so
// a new operation is closed until it is listed here; a test compares the list with the description
// (docs/specification.md 3.22).
var operationScopes = map[string]openapi.Scope{
	"GetSpace":     openapi.SpacesRead,
	"GetSpaceIcon": openapi.SpacesRead,
	// The emoji of the space, so that a bot shows and uses them; adding and removing them is for people.
	"ListCustomEmoji":         openapi.SpacesRead,
	"GetCustomEmoji":          openapi.SpacesRead,
	"GetCustomEmojiImage":     openapi.SpacesRead,
	"GetCustomEmojiAnimation": openapi.SpacesRead,

	"ListMembers":     openapi.MembersRead,
	"GetMember":       openapi.MembersRead,
	"GetMemberAvatar": openapi.MembersRead,
	// Who is in a group, so that a bot can mention it; changing groups is administration.
	"ListGroups":       openapi.MembersRead,
	"GetGroup":         openapi.MembersRead,
	"ListGroupMembers": openapi.MembersRead,

	"ListConversations":       openapi.ConversationsRead,
	"ListChannels":            openapi.ConversationsRead,
	"GetConversation":         openapi.ConversationsRead,
	"ListConversationMembers": openapi.ConversationsRead,
	"ListConversationLinks":   openapi.ConversationsRead,
	"GetConversationLink":     openapi.ConversationsRead,

	"CreateChannel":            openapi.ConversationsWrite,
	"OpenDirectConversation":   openapi.ConversationsWrite,
	"UpdateConversation":       openapi.ConversationsWrite,
	"DeleteConversation":       openapi.ConversationsWrite,
	"PutConversationMember":    openapi.ConversationsWrite,
	"AddConversationMembers":   openapi.ConversationsWrite,
	"DeleteConversationMember": openapi.ConversationsWrite,
	"PutChannelPoster":         openapi.ConversationsWrite,
	"DeleteChannelPoster":      openapi.ConversationsWrite,
	// The links below a conversation's header belong to it like its topic.
	"CreateConversationLink":      openapi.ConversationsWrite,
	"UpdateConversationLink":      openapi.ConversationsWrite,
	"DeleteConversationLink":      openapi.ConversationsWrite,
	"PutConversationLinkPosition": openapi.ConversationsWrite,

	"ListMessages":  openapi.MessagesRead,
	"GetMessage":    openapi.MessagesRead,
	"ListReplies":   openapi.MessagesRead,
	"GetThread":     openapi.MessagesRead,
	"ListReactions": openapi.MessagesRead,
	// Who has confirmed a message, and who has not: a bot asks for it like a person, and reads the outcome here.
	"ListAcknowledgements": openapi.MessagesRead,
	"SearchMessages":       openapi.MessagesRead,
	"ListThreads":          openapi.MessagesRead,
	"ListPins":             openapi.MessagesRead,
	"GetLinkPreviewImage":  openapi.MessagesRead,

	"CreateMessage": openapi.MessagesWrite,
	"UpdateMessage": openapi.MessagesWrite,
	"DeleteMessage": openapi.MessagesWrite,
	"CreateReply":   openapi.MessagesWrite,
	// Taking a preview off is changing one's own message.
	"DeleteLinkPreview": openapi.MessagesWrite,

	"PutReaction":    openapi.ReactionsWrite,
	"DeleteReaction": openapi.ReactionsWrite,

	"PutPin":    openapi.PinsWrite,
	"DeletePin": openapi.PinsWrite,

	"GetFile":               openapi.FilesRead,
	"GetFileContent":        openapi.FilesRead,
	"ListConversationFiles": openapi.FilesRead,

	"CreateFile":        openapi.FilesWrite,
	"PutFileCompletion": openapi.FilesWrite,
	"DeleteFile":        openapi.FilesWrite,
}

// connectionOperations are the operations a connected application may call through the tools of the MCP endpoint, each
// with the scope it needs (docs/specification.md 3.30): the one a bot needs for the same operation. Every other
// operation is closed to applications until it is listed here; a test pins the list.
var connectionOperations = map[string]openapi.Scope{
	// Bots do not call this one: they are in one space, which they know.
	"ListSpaces": openapi.SpacesRead,

	"ListMembers": openapi.MembersRead,

	"ListConversations": openapi.ConversationsRead,
	"ListChannels":      openapi.ConversationsRead,
	"GetConversation":   openapi.ConversationsRead,

	"ListMessages":   openapi.MessagesRead,
	"GetMessage":     openapi.MessagesRead,
	"ListReplies":    openapi.MessagesRead,
	"GetThread":      openapi.MessagesRead,
	"ListThreads":    openapi.MessagesRead,
	"SearchMessages": openapi.MessagesRead,
	// How much there is to read, across the spaces the connection reaches; a bot has no read state.
	"GetUnread": openapi.MessagesRead,

	"CreateMessage": openapi.MessagesWrite,
	"CreateReply":   openapi.MessagesWrite,
	"UpdateMessage": openapi.MessagesWrite,
	// Bots do not call this one.
	"CreateScheduledMessage": openapi.MessagesWrite,

	"PutReaction":    openapi.ReactionsWrite,
	"DeleteReaction": openapi.ReactionsWrite,

	"OpenDirectConversation": openapi.ConversationsWrite,
}
