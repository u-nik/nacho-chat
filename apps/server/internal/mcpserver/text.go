package mcpserver

import (
	"context"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// tokens are what stands for a name in the text of a message (docs/specification.md 3.9, 3.21): a member, a group, a
// channel, an emoji of the Space.
var tokens = regexp.MustCompile(`<(@&|@|#|:)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>|<@(channel|here)>`)

// deletedAccount is the name of a member whose account is gone.
const deletedAccount = "deleted account"

func nameOf(member openapi.MemberRef) string {
	if member.Name == "" {
		return deletedAccount
	}
	return member.Name
}

// person is a member next to what they wrote.
type person struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// Kind is empty for a member of the Space.
	Kind string `json:"kind,omitempty" jsonschema:"bot, guest, external (of another Space) or imported (wrote in a Slack workspace whose messages were imported, and is not a member); left out for a member of the Space"`
}

func personOf(member openapi.MemberRef) person {
	who := person{ID: member.Id.String(), Name: nameOf(member)}
	switch {
	case member.Kind != openapi.MemberKindPerson:
		who.Kind = string(member.Kind)
	case member.Guest:
		who.Kind = string(openapi.RoleGuest)
	}
	return who
}

type file struct {
	Name string `json:"name"`
	Type string `json:"type"`
}

type reaction struct {
	Emoji string `json:"emoji"`
	Count int64  `json:"count"`
	Own   bool   `json:"own,omitempty" jsonschema:"the person you act as reacted this way"`
}

// forwarded is a message as another one forwards it.
type forwarded struct {
	Author    string    `json:"author" jsonschema:"the name of who wrote it"`
	ShownAs   string    `json:"shownAs,omitempty" jsonschema:"a name the bot shows next to its own"`
	Via       string    `json:"via,omitempty" jsonschema:"the application the author wrote it through: a model may have written the text"`
	SentAt    time.Time `json:"sentAt"`
	Text      string    `json:"text" jsonschema:"Markdown with names in place of mentions, as it was when it was forwarded; empty once the original is deleted"`
	Truncated bool      `json:"truncated,omitempty" jsonschema:"the text is only a part; read the message for all of it"`
	Files     []file    `json:"files,omitempty"`
	Deleted   bool      `json:"deleted,omitempty" jsonschema:"the original is deleted"`
}

// message is a message or a reply as an application reads it.
type message struct {
	ID       string     `json:"id"`
	URL      string     `json:"url" jsonschema:"link to the message, for the person and for the other tools"`
	Position int64      `json:"position" jsonschema:"place in the conversation, or in its thread for a reply, except in read_messages: there every message has its place in the conversation; counts from 1"`
	Author   person     `json:"author"`
	ShownAs  string     `json:"shownAs,omitempty" jsonschema:"a name the bot shows next to its own"`
	Via      string     `json:"via,omitempty" jsonschema:"the application the author wrote it through: a model may have written the text"`
	SentAt   time.Time  `json:"sentAt"`
	EditedAt *time.Time `json:"editedAt,omitempty"`
	Kind     string     `json:"kind,omitempty" jsonschema:"action for a message in the form of /me, call for the entry of a call; left out otherwise"`
	Priority string     `json:"priority,omitempty" jsonschema:"important or urgent, as the author marked the message; left out for a message without a mark"`
	Text     string     `json:"text" jsonschema:"Markdown with names in place of mentions; empty for a deleted message"`
	// Truncated says that Text is a part.
	Truncated bool       `json:"truncated,omitempty" jsonschema:"the text is only a part; read the message for all of it"`
	Forwarded *forwarded `json:"forwarded,omitempty" jsonschema:"the message this one forwards; text is then what its author says about it"`
	Mentions  []person   `json:"mentions,omitempty" jsonschema:"the members the text mentions"`
	Files     []file     `json:"files,omitempty"`
	Reactions []reaction `json:"reactions,omitempty"`
	Replies   int        `json:"replies,omitempty" jsonschema:"number of replies in its thread"`
	ReplyTo   string     `json:"replyTo,omitempty" jsonschema:"for a reply, the ID of the message it replies to"`
	Deleted   bool       `json:"deleted,omitempty"`
	// SelfDeleting tells a message without text apart from an empty one.
	SelfDeleting bool `json:"selfDeleting,omitempty" jsonschema:"the message deletes itself: only the people it was sent to can read it, in Nacho, and no application gets its text; it cannot be replied to"`
}

func at(t time.Time) time.Time {
	return t.UTC().Truncate(time.Second)
}

// messageOf shows a message; channels are the names of the channels its text may refer to.
func messageOf(from openapi.Message, channels map[uuid.UUID]string) message {
	shown := message{
		ID: from.Id.String(), URL: from.Permalink, Position: from.Seq, Author: personOf(from.Author), SentAt: at(from.CreatedAt),
		Text: textOf(from, channels), Deleted: from.DeletedAt != nil,
	}
	if from.Kind != openapi.Text {
		shown.Kind = string(from.Kind)
	}
	if from.Priority != nil {
		shown.Priority = string(*from.Priority)
	}
	if from.Label != nil && from.Label.Name != nil {
		shown.ShownAs = *from.Label.Name
	}
	shown.Via = value(from.Via)
	if from.EditedAt != nil && !shown.Deleted {
		edited := at(*from.EditedAt)
		shown.EditedAt = &edited
	}
	for _, member := range from.Mentions {
		shown.Mentions = append(shown.Mentions, personOf(member))
	}
	for _, attached := range from.Attachments {
		shown.Files = append(shown.Files, file{Name: attached.Name, Type: attached.MediaType})
	}
	if from.Forwarded != nil {
		shown.Forwarded = forwardedOf(*from.Forwarded, channels)
	}
	for _, given := range from.Reactions {
		shown.Reactions = append(shown.Reactions, reaction{
			Emoji: readable(given.Emoji, from, channels), Count: given.Count, Own: given.Reacted != nil && *given.Reacted,
		})
	}
	if from.Thread != nil {
		shown.Replies = from.Thread.ReplyCount
	}
	shown.SelfDeleting = from.SelfDeleting != nil
	if from.ThreadRootId != nil {
		shown.ReplyTo = from.ThreadRootId.String()
	}
	return shown
}

func forwardedOf(from openapi.ForwardedMessage, channels map[uuid.UUID]string) *forwarded {
	names := openapi.Message{Mentions: from.Mentions, GroupMentions: from.GroupMentions, CustomEmoji: &from.CustomEmoji}
	shown := &forwarded{
		Author: from.AuthorName, SentAt: at(from.CreatedAt), Text: readable(from.Body, names, channels), Deleted: from.OriginalDeleted,
	}
	if shown.Author == "" {
		shown.Author = deletedAccount
	}
	if from.Label != nil && from.Label.Name != nil {
		shown.ShownAs = *from.Label.Name
	}
	shown.Via = value(from.Via)
	for _, attached := range from.Attachments {
		shown.Files = append(shown.Files, file{Name: attached.Name, Type: attached.MediaType})
	}
	return shown
}

func textOf(from openapi.Message, channels map[uuid.UUID]string) string {
	return readable(from.Body, from, channels)
}

// readable puts names in the place of the tokens in text. A token that names nobody the person can see stays, as in the
// web client.
func readable(text string, from openapi.Message, channels map[uuid.UUID]string) string {
	return tokens.ReplaceAllStringFunc(text, func(token string) string {
		parts := tokens.FindStringSubmatch(token)
		if parts[3] != "" {
			return "@" + parts[3]
		}
		id, err := uuid.Parse(parts[2])
		if err != nil {
			return token
		}
		switch parts[1] {
		case "@":
			for _, member := range from.Mentions {
				if member.Id == id {
					return "@" + nameOf(member)
				}
			}
		case "@&":
			for _, group := range from.GroupMentions {
				if group.Id == id {
					return "@" + group.Handle
				}
			}
		case "#":
			if name, ok := channels[id]; ok {
				return "#" + name
			}
		case ":":
			if from.CustomEmoji != nil {
				for _, emoji := range *from.CustomEmoji {
					if emoji.Id == id {
						return ":" + emoji.Name + ":"
					}
				}
			}
		}
		return token
	})
}

// channelNames returns the names of the channels messages refer to, as far as the person can see them, in one call.
func (c *caller) channelNames(ctx context.Context, space uuid.UUID, messages []openapi.Message) (map[uuid.UUID]string, error) {
	seen := map[uuid.UUID]bool{}
	var ids []uuid.UUID
	for _, message := range messages {
		text := message.Body
		if message.Forwarded != nil {
			text += "\n" + message.Forwarded.Body
		}
		for _, parts := range tokens.FindAllStringSubmatch(text, -1) {
			id, err := uuid.Parse(parts[2])
			if parts[1] == "#" && err == nil && !seen[id] && len(ids) < maxPage {
				seen[id] = true
				ids = append(ids, id)
			}
		}
	}
	return c.namesOf(ctx, space, ids)
}

// namesOf returns the names of those of ids that are channels the person can look up; at most maxPage.
func (c *caller) namesOf(ctx context.Context, space uuid.UUID, ids []uuid.UUID) (map[uuid.UUID]string, error) {
	names := map[uuid.UUID]string{}
	if len(ids) == 0 {
		return names, nil
	}
	size := maxPage
	list, err := c.operations.ListChannels(ctx, openapi.ListChannelsRequestObject{SpaceId: space, Params: openapi.ListChannelsParams{Id: &ids, Limit: &size}})
	if err != nil {
		return nil, err
	}
	for _, channel := range list.Items {
		names[channel.Id] = channel.Name
	}
	return names, nil
}

// excerpt cuts the text of a message, and of one it forwards, to length characters each, around the first of the words
// that were searched for.
func (m *message) excerpt(length int, words []string) {
	m.Text, m.Truncated = excerptOf(m.Text, length, words)
	if m.Forwarded != nil {
		m.Forwarded.Text, m.Forwarded.Truncated = excerptOf(m.Forwarded.Text, length, words)
	}
}

func excerptOf(whole string, length int, words []string) (part string, truncated bool) {
	text := []rune(whole)
	if len(text) <= length {
		return whole, false
	}
	start := 0
	for _, word := range words {
		if at := strings.Index(whole, word); word != "" && at >= 0 {
			// A third of the excerpt stands before the word.
			start = min(max(utf8.RuneCountInString(whole[:at])-length/3, 0), len(text)-length)
			break
		}
	}
	return string(text[start : start+length]), true
}

// size is how many bytes of text the message shows.
func (m *message) size() int {
	if m.Forwarded == nil {
		return len(m.Text)
	}
	return len(m.Text) + len(m.Forwarded.Text)
}

// fit returns the longest run of messages around the one at index keep whose texts stay within budget bytes together: the
// message itself in any case, and then the ones next to it, the newer first.
func fit(messages []message, keep, budget int) (first, last int) {
	first, last = keep, keep
	if len(messages) == 0 {
		return 0, -1
	}
	budget -= messages[keep].size()
	for {
		grown := false
		if last+1 < len(messages) && messages[last+1].size() <= budget {
			last++
			budget -= messages[last].size()
			grown = true
		}
		if first > 0 && messages[first-1].size() <= budget {
			first--
			budget -= messages[first].size()
			grown = true
		}
		if !grown {
			return first, last
		}
	}
}
