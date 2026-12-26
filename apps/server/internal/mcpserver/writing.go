package mcpserver

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
)

// The writing tools do what the person could do by hand, one call each. Once the API has written something, nothing here
// can fail any more: an application told that a call failed would do it again. That is why their answers leave the names
// of linked channels out, which would take another call.

var (
	writesMessages      = openapi.MessagesWrite
	writesReactions     = openapi.ReactionsWrite
	writesConversations = openapi.ConversationsWrite
)

// send_message

var sendMessageTool = tool{
	name: "send_message", title: "Send a message",
	description: "Sends a message to a conversation at once, or a reply into a thread with replyTo. It is the person's message, everybody there reads it, and it is marked as sent through you.",
	operations:  []string{"ListSpaces", "GetThread", "GetMessage", "CreateMessage", "CreateReply"},
	scopes:      []openapi.Scope{readsSpaces, readsMessages, writesMessages},
	writes:      true,
}

type sendIn struct {
	Conversation string `json:"conversation,omitempty" jsonschema:"ID of the conversation or the link to it; not needed when replyTo is a link"`
	ReplyTo      string `json:"replyTo,omitempty" jsonschema:"answers in the thread of this message: its ID or the link to it, or those of a reply in the thread"`
	Space        string `json:"space,omitempty" jsonschema:"ID or link of the Space; needed only with IDs and when there are several"`
	Text         string `json:"text" jsonschema:"the message, in Markdown, at most 10,000 characters; <@member-id> mentions somebody"`
	ClientID     string `json:"clientId" jsonschema:"a UUID you make up for this message. When you do not know whether a call got through, call again with the same one: the message is sent once"`
}

type sentOut struct {
	Space   spaceRef `json:"space"`
	Message message  `json:"message"`
	// AlreadySent says that this call sent nothing.
	AlreadySent bool `json:"alreadySent,omitempty" jsonschema:"a message with this clientId was there already, and this call sent nothing; for another message use a new clientId"`
}

func sendMessage(ctx context.Context, who *caller, in sendIn) (sentOut, error) {
	id, err := clientID(in.ClientID)
	if err != nil {
		return sentOut{}, err
	}
	at, root, err := who.addressed(ctx, in.Space, in.Conversation, in.ReplyTo)
	if err != nil {
		return sentOut{}, err
	}
	var sent openapi.Message
	var created bool
	if root != nil {
		sent, created, err = who.operations.CreateReply(ctx, openapi.CreateReplyRequestObject{SpaceId: at.space.Id, ConversationId: at.conversation, MessageId: *root, Body: &openapi.ReplyCreate{Body: in.Text, ClientId: id}})
	} else {
		sent, created, err = who.operations.CreateMessage(ctx, openapi.CreateMessageRequestObject{SpaceId: at.space.Id, ConversationId: at.conversation, Body: &openapi.ConversationMessageCreate{Body: in.Text, ClientId: id}})
	}
	if err != nil {
		return sentOut{}, err
	}
	return sentOut{Space: refOf(at.space), Message: messageOf(sent, nil), AlreadySent: !created}, nil
}

// clientID reads the ID an application makes up for what it sends.
func clientID(text string) (uuid.UUID, error) {
	id, err := uuid.Parse(text)
	if err != nil || id == uuid.Nil {
		return uuid.Nil, wrong("clientId", "make up a UUID for this message")
	}
	return id, nil
}

// addressed finds where a message goes: the conversation, and with replyTo the message whose thread it answers in.
func (c *caller) addressed(ctx context.Context, space, conversation, replyTo string) (place, *uuid.UUID, error) {
	at, err := c.place(ctx, space, conversation, replyTo)
	if err != nil {
		return place{}, nil, err
	}
	if at.message == uuid.Nil {
		return at, nil, nil
	}
	if replyTo == "" {
		// Whether an answer to that message or a message below it is meant, only the application can say.
		return place{}, nil, wrong("conversation", "the link leads to a message: give it as replyTo to answer in its thread, or give the conversation alone")
	}
	thread, _, err := c.threadOf(ctx, at)
	if err != nil {
		return place{}, nil, err
	}
	return at, &thread.Root.Id, nil
}

// edit_message

var editMessageTool = tool{
	name: "edit_message", title: "Edit a message",
	description: "Replaces the text of a message or reply the person wrote; messages of others cannot be edited. It is marked as edited and as written through you. What you read shows names in place of mentions: write those you want to keep as <@member-id>.",
	operations:  []string{"ListSpaces", "UpdateMessage"},
	scopes:      []openapi.Scope{readsSpaces, writesMessages},
	writes:      true, replaces: true,
}

type editIn struct {
	Message      string `json:"message" jsonschema:"ID of the message or reply, or the link to it"`
	Conversation string `json:"conversation,omitempty" jsonschema:"ID of its conversation or the link to it; needed only when message is an ID"`
	Space        string `json:"space,omitempty" jsonschema:"ID or link of the Space; needed only with IDs and when there are several"`
	Text         string `json:"text" jsonschema:"the whole new text, in Markdown, at most 10,000 characters; <@member-id> mentions somebody"`
}

type editedOut struct {
	Space   spaceRef `json:"space"`
	Message message  `json:"message"`
}

func editMessage(ctx context.Context, who *caller, in editIn) (editedOut, error) {
	at, err := who.messageAt(ctx, in.Space, in.Conversation, in.Message)
	if err != nil {
		return editedOut{}, err
	}
	edited, err := who.operations.UpdateMessage(ctx, openapi.UpdateMessageRequestObject{
		SpaceId: at.space.Id, ConversationId: at.conversation, MessageId: at.message, Body: &openapi.MessageUpdate{Body: in.Text},
	})
	if err != nil {
		return editedOut{}, err
	}
	return editedOut{Space: refOf(at.space), Message: messageOf(edited, nil)}, nil
}

// messageAt is place for a tool that is about one message.
func (c *caller) messageAt(ctx context.Context, space, conversation, message string) (place, error) {
	if message == "" {
		return place{}, wrong("message", "say which message: its ID or the link to it")
	}
	return c.place(ctx, space, conversation, message)
}

// schedule_message

var scheduleMessageTool = tool{
	name: "schedule_message", title: "Schedule a message",
	description: "Has a message sent later, or a reply with replyTo. Until then the person alone sees it, under \"Drafts and scheduled\" in Nacho, where they can change or delete it; you cannot. It is sent as the person's message and marked as written through you.",
	operations:  []string{"ListSpaces", "GetThread", "GetMessage", "CreateScheduledMessage"},
	scopes:      []openapi.Scope{readsSpaces, readsMessages, writesMessages},
	writes:      true,
}

type scheduleIn struct {
	Conversation string `json:"conversation,omitempty" jsonschema:"ID of the conversation or the link to it; not needed when replyTo is a link"`
	ReplyTo      string `json:"replyTo,omitempty" jsonschema:"answers in the thread of this message: its ID or the link to it, or those of a reply in the thread"`
	Space        string `json:"space,omitempty" jsonschema:"ID or link of the Space; needed only with IDs and when there are several"`
	Text         string `json:"text" jsonschema:"the message, in Markdown, at most 10,000 characters; <@member-id> mentions somebody"`
	SendAt       string `json:"sendAt" jsonschema:"when to send it, with the offset from UTC, such as 2026-12-01T09:00:00+01:00; at least a minute and at most 120 days ahead"`
	ClientID     string `json:"clientId" jsonschema:"a UUID you make up for this message. When you do not know whether a call got through, call again with the same one: the message is scheduled once"`
}

type scheduledOut struct {
	Space     spaceRef          `json:"space"`
	Scheduled *scheduledMessage `json:"scheduled,omitempty"`
	// AlreadyScheduled and AlreadySent say that this call scheduled nothing.
	AlreadyScheduled bool `json:"alreadyScheduled,omitempty" jsonschema:"a message with this clientId was scheduled already, and this call scheduled nothing; for another message use a new clientId"`
	AlreadySent      bool `json:"alreadySent,omitempty" jsonschema:"a message with this clientId has been sent by now, and this call scheduled nothing; for another message use a new clientId"`
}

type scheduledMessage struct {
	ID           string    `json:"id"`
	Conversation string    `json:"conversationId"`
	ReplyTo      string    `json:"replyTo,omitempty" jsonschema:"for a reply, the ID of the message it replies to"`
	Text         string    `json:"text"`
	SendAt       time.Time `json:"sendAt"`
	Failure      string    `json:"failure,omitempty" jsonschema:"why it was not sent at its time; it is not tried again, and the person sees it under \"Drafts and scheduled\" in Nacho"`
}

func scheduleMessage(ctx context.Context, who *caller, in scheduleIn) (scheduledOut, error) {
	id, err := clientID(in.ClientID)
	if err != nil {
		return scheduledOut{}, err
	}
	// A date alone would be midnight at some place nobody named.
	sendAt, err := time.Parse(time.RFC3339, in.SendAt)
	if err != nil {
		return scheduledOut{}, wrong("sendAt", "a time with its offset from UTC, such as 2026-12-01T09:00:00+01:00")
	}
	at, root, err := who.addressed(ctx, in.Space, in.Conversation, in.ReplyTo)
	if err != nil {
		return scheduledOut{}, err
	}
	stored, created, err := who.operations.CreateScheduledMessage(ctx, openapi.CreateScheduledMessageRequestObject{
		SpaceId: at.space.Id, ConversationId: at.conversation,
		Body: &openapi.ScheduledMessageCreate{Body: in.Text, ClientId: id, SendAt: sendAt, ThreadRootId: root},
	})
	if errors.Is(err, chat.ErrAlreadySent) {
		return scheduledOut{Space: refOf(at.space), AlreadySent: true}, nil
	}
	if err != nil {
		return scheduledOut{}, err
	}
	shown := &scheduledMessage{
		ID: stored.Id.String(), Conversation: stored.ConversationId.String(), SendAt: stored.SendAt.UTC(),
		Text: readable(stored.Body, openapi.Message{Mentions: stored.Mentions}, nil),
	}
	if stored.ThreadRootId != nil {
		shown.ReplyTo = stored.ThreadRootId.String()
	}
	if stored.Failure != nil {
		shown.Failure = string(*stored.Failure)
	}
	return scheduledOut{Space: refOf(at.space), Scheduled: shown, AlreadyScheduled: !created}, nil
}

// add_reaction and remove_reaction

var addReactionTool = tool{
	name: "add_reaction", title: "Add a reaction",
	description: "Reacts to a message or reply with an emoji, as the person; everybody there sees it. A reaction that is there already stays as it is.",
	operations:  []string{"ListSpaces", "PutReaction"},
	scopes:      []openapi.Scope{readsSpaces, writesReactions},
	writes:      true,
}

var removeReactionTool = tool{
	name: "remove_reaction", title: "Remove a reaction",
	description: "Takes a reaction of the person away from a message or reply; those of others stay.",
	operations:  []string{"ListSpaces", "DeleteReaction"},
	scopes:      []openapi.Scope{readsSpaces, writesReactions},
	writes:      true, replaces: true,
}

type reactionIn struct {
	Message      string `json:"message" jsonschema:"ID of the message or reply, or the link to it"`
	Conversation string `json:"conversation,omitempty" jsonschema:"ID of its conversation or the link to it; needed only when message is an ID"`
	Space        string `json:"space,omitempty" jsonschema:"ID or link of the Space; needed only with IDs and when there are several"`
	Emoji        string `json:"emoji" jsonschema:"the emoji itself, such as 👍"`
}

type removedOut struct {
	Space     spaceRef `json:"space"`
	MessageID string   `json:"messageId"`
	Emoji     string   `json:"emoji" jsonschema:"the person does not react with it any more"`
}

func addReaction(ctx context.Context, who *caller, in reactionIn) (editedOut, error) {
	at, err := who.messageAt(ctx, in.Space, in.Conversation, in.Message)
	if err != nil {
		return editedOut{}, err
	}
	reacted, err := who.operations.PutReaction(ctx, openapi.PutReactionRequestObject{
		SpaceId: at.space.Id, ConversationId: at.conversation, MessageId: at.message, Emoji: in.Emoji,
	})
	if err != nil {
		return editedOut{}, err
	}
	return editedOut{Space: refOf(at.space), Message: messageOf(reacted, nil)}, nil
}

func removeReaction(ctx context.Context, who *caller, in reactionIn) (removedOut, error) {
	at, err := who.messageAt(ctx, in.Space, in.Conversation, in.Message)
	if err != nil {
		return removedOut{}, err
	}
	err = who.operations.DeleteReaction(ctx, openapi.DeleteReactionRequestObject{
		SpaceId: at.space.Id, ConversationId: at.conversation, MessageId: at.message, Emoji: in.Emoji,
	})
	if err != nil {
		return removedOut{}, err
	}
	return removedOut{Space: refOf(at.space), MessageID: at.message.String(), Emoji: in.Emoji}, nil
}

// open_direct_message

var openDirectMessageTool = tool{
	name: "open_direct_message", title: "Open a direct message",
	description: "Opens the direct message between the person and the given members, or finds the one there is. Sends nothing: use send_message with its ID.",
	operations:  []string{"ListSpaces", "OpenDirectConversation"},
	scopes:      []openapi.Scope{readsSpaces, writesConversations},
	writes:      true,
}

type directIn struct {
	Members []string `json:"members" jsonschema:"the IDs of one to seven other members, from find_members, or only the person's own for the chat with themselves, where they keep notes"`
	Space   string   `json:"space,omitempty" jsonschema:"ID or link of the Space; needed only when there are several"`
}

type directOut struct {
	Space        spaceRef        `json:"space"`
	Conversation conversationOut `json:"conversation"`
}

func openDirectMessage(ctx context.Context, who *caller, in directIn) (directOut, error) {
	space, err := who.space(ctx, in.Space)
	if err != nil {
		return directOut{}, err
	}
	members := make([]uuid.UUID, 0, len(in.Members))
	for _, member := range in.Members {
		id, err := uuid.Parse(member)
		if err != nil {
			return directOut{}, wrong("members", "give the IDs of members, as find_members has them")
		}
		members = append(members, id)
	}
	conversation, err := who.operations.OpenDirectConversation(ctx, openapi.OpenDirectConversationRequestObject{
		SpaceId: space.Id, Body: &openapi.DirectConversationOpen{MemberIds: members},
	})
	if err != nil {
		return directOut{}, err
	}
	return directOut{Space: refOf(space), Conversation: conversationOf(who, space, conversation)}, nil
}
