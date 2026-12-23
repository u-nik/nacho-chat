package mcpserver

import (
	"context"
	"strings"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// A tool takes the Space, the conversation and the message it is about as the application has them: as the ID an answer
// carries or as the link a person copies.

// maxPage is the largest page the API hands out.
const maxPage = 100

func wrong(field, message string) error {
	refusal := apierror.InvalidRequest(message)
	refusal.Fields = []apierror.FieldError{{Field: field, Code: apierror.FieldInvalid}}
	return refusal
}

// reachable returns the Spaces the connection reaches, by name.
func (c *caller) reachable(ctx context.Context) ([]openapi.Space, error) {
	if c.spaces != nil {
		return c.spaces, nil
	}
	size := maxPage
	spaces := []openapi.Space{}
	var cursor *string
	for {
		list, err := c.operations.ListSpaces(ctx, openapi.ListSpacesRequestObject{Params: openapi.ListSpacesParams{Cursor: cursor, Limit: &size}})
		if err != nil {
			return nil, err
		}
		spaces = append(spaces, list.Items...)
		if list.NextCursor == nil {
			c.spaces = spaces
			return spaces, nil
		}
		cursor = list.NextCursor
	}
}

// space returns the Space named by its ID, its slug or a link into it; without a name the only one there is.
func (c *caller) space(ctx context.Context, name string) (openapi.Space, error) {
	spaces, err := c.reachable(ctx)
	if err != nil {
		return openapi.Space{}, err
	}
	if name == "" {
		switch len(spaces) {
		case 0:
			return openapi.Space{}, unreachable("no Space is open to this application at the moment")
		case 1:
			return spaces[0], nil
		}
		slugs := make([]string, 0, len(spaces))
		for _, space := range spaces {
			slugs = append(slugs, space.Slug)
		}
		return openapi.Space{}, wrong("space", "say which Space: "+strings.Join(slugs, ", "))
	}
	if place, ok := c.public.Place(name); ok {
		name = place.Slug
	}
	for _, space := range spaces {
		if strings.EqualFold(space.Slug, name) || strings.EqualFold(space.Id.String(), name) {
			return space, nil
		}
	}
	return openapi.Space{}, unreachable("there is no such Space, or this application does not reach it")
}

func unreachable(message string) error {
	refusal := apierror.NotFound()
	refusal.Message = message
	return refusal
}

// place is a conversation in a Space and, where the application named one, a message in it.
type place struct {
	space        openapi.Space
	conversation uuid.UUID
	message      uuid.UUID
}

// place finds what space, conversation and message name together. A link names all that is above it, and must not
// contradict what stands next to it.
func (c *caller) place(ctx context.Context, space, conversation, message string) (place, error) {
	var linked urls.Place
	if at, ok := c.public.Place(conversation); ok {
		if at.ConversationID == "" {
			return place{}, wrong("conversation", "the link does not lead to a conversation")
		}
		linked, conversation = at, at.ConversationID
		if message == "" {
			message = at.MessageID
		}
	}
	if at, ok := c.public.Place(message); ok {
		if at.MessageID == "" {
			return place{}, wrong("message", "the link does not lead to a message")
		}
		if conversation == "" {
			conversation = at.ConversationID
		}
		if !strings.EqualFold(conversation, at.ConversationID) || (linked.Slug != "" && linked.Slug != at.Slug) {
			return place{}, wrong("message", "the link leads to another conversation")
		}
		linked, message = at, at.MessageID
	}
	var found place
	var err error
	if found.conversation, err = identifier("conversation", conversation); err != nil {
		return place{}, err
	}
	if message != "" {
		if found.message, err = identifier("message", message); err != nil {
			return place{}, err
		}
	}
	if space == "" {
		space = linked.Slug
	}
	if found.space, err = c.space(ctx, space); err != nil {
		return place{}, err
	}
	if linked.Slug != "" && found.space.Slug != linked.Slug {
		return place{}, wrong("space", "the link leads to another Space")
	}
	return found, nil
}

func identifier(field, value string) (uuid.UUID, error) {
	if value == "" {
		return uuid.Nil, wrong(field, "say which "+field+": its ID or the link to it")
	}
	id, err := uuid.Parse(value)
	if err != nil {
		return uuid.Nil, wrong(field, "this is neither the ID of a "+field+" nor a link to one in this installation")
	}
	return id, nil
}

// conversation loads the conversation of a place.
func (c *caller) conversation(ctx context.Context, at place) (openapi.Conversation, error) {
	return c.operations.GetConversation(ctx, openapi.GetConversationRequestObject{SpaceId: at.space.Id, ConversationId: at.conversation})
}

// titleOf is the name of a conversation as the person reads it: that of the channel, or who else is in the direct message.
func titleOf(space openapi.Space, conversation openapi.Conversation) string {
	if conversation.Name != "" {
		return conversation.Name
	}
	var others []string
	for _, participant := range conversation.Participants {
		if participant.Id != space.Membership.MemberId {
			others = append(others, nameOf(participant))
		}
	}
	if len(others) == 0 {
		return "you"
	}
	return strings.Join(others, ", ")
}
