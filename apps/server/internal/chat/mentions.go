package chat

import (
	"context"
	"fmt"
	"regexp"
	"slices"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// In the text of a message a mention is the id of who is meant, so that a new name does not break what
// was written: <@member id>, <@channel> and <@here> for everybody in the conversation, <@&group id> for the
// members of a user group, <#conversation id> for a channel (docs/specification.md 3.9, 3.21). The server
// reads them wherever they stand, code or not: it does not interpret Markdown (3.7).
var (
	memberToken   = regexp.MustCompile(`<@([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>`)
	everyoneToken = regexp.MustCompile(`<@(?:channel|here)>`)
	groupToken    = regexp.MustCompile(`<@&([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>`)
	channelToken  = regexp.MustCompile(`<#([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>`)
)

// anyToken is every token above, whichever stands first.
var anyToken = regexp.MustCompile(memberToken.String() + "|" + everyoneToken.String() + "|" + groupToken.String() + "|" + channelToken.String())

// Tokens returns where the tokens of body stand that name a member, everybody, a group or a channel: each as the
// index of its first byte and of the byte behind its last, in the order they stand. Whoever puts text of others
// into a message breaks the tokens in it, so that it mentions nobody (the engine of workflows,
// docs/specification.md 3.25).
func Tokens(body string) [][]int {
	return anyToken.FindAllStringIndex(body, -1)
}

// channelWide is the token that addresses everybody in a conversation, here or not; <@here> addresses
// only those who are connected. The difference shows in who is notified (docs/specification.md 3.14).
const channelWide = "<@channel>"

// mentioned is whom a text names: members and groups, each once and in the order they first appear, and
// whether it addresses everybody.
type mentioned struct {
	members  []uuid.UUID
	groups   []uuid.UUID
	everyone bool
}

// tokenIDs returns the ids a token stands for in body, each once, in the order they first appear.
func tokenIDs(token *regexp.Regexp, body string) []uuid.UUID {
	var ids []uuid.UUID
	for _, match := range token.FindAllStringSubmatch(body, -1) {
		id, err := uuid.Parse(match[1])
		if err == nil && !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}
	return ids
}

func mentionsIn(body string) mentioned {
	return mentioned{
		members:  tokenIDs(memberToken, body),
		groups:   tokenIDs(groupToken, body),
		everyone: everyoneToken.MatchString(body),
	}
}

// named reports whether the text mentions anybody by name or through a group: whom the notification job
// tells first.
func (m mentioned) named() bool {
	return len(m.members) > 0 || len(m.groups) > 0
}

// mentionCountEvents is how many members an edit tells one by one that it changed their count of unread
// mentions. Beyond that the conversation hears it once: taking <@channel> out of a message in a channel
// of 10,000 would otherwise be 10,000 events (docs/specification.md 5.8).
const mentionCountEvents = 500

// without returns the members of some that are not among others.
func without(some, others []uuid.UUID) []uuid.UUID {
	return slices.DeleteFunc(slices.Clone(some), func(id uuid.UUID) bool { return slices.Contains(others, id) })
}

// mentionCountsChanged tells whoever an edit of a message with a place in the history now mentions, or no longer, to
// load their counters again; the edit itself reaches the conversation as message.updated, which says
// nothing about counters. A member counts a message once, by name or with everybody: whom the message
// addresses with everybody before and after the edit, nothing changes for.
func mentionCountsChanged(ctx context.Context, scope *tenant.Scope, message dbgen.Message, before, after mentioned) error {
	if before.everyone && after.everyone {
		return nil
	}
	// Both lists go to the query as arrays: an empty one must not be null.
	members, except := []uuid.UUID{}, []uuid.UUID{}
	switch {
	case before.everyone:
		except = append(except, after.members...)
	case after.everyone:
		except = append(except, before.members...)
	default:
		members = append(without(before.members, after.members), without(after.members, before.members)...)
		if len(members) == 0 {
			return nil
		}
	}
	_, seq := placeOf(message)
	changed, err := scope.Queries.ListMentionCountChanges(ctx, dbgen.ListMentionCountChangesParams{
		SpaceID: message.SpaceID, ConversationID: message.ConversationID, AuthorID: message.AuthorID, Seq: seq,
		Everyone: before.everyone || after.everyone, MemberIds: members, ExceptIds: except, MaxRows: mentionCountEvents + 1,
	})
	if err != nil {
		return fmt.Errorf("list members whose mentions changed: %w", err)
	}
	if len(changed) > mentionCountEvents {
		scope.Emit(events.ToConversation(message.SpaceID, message.ConversationID), openapi.ConversationsChangedEvent{
			Type: openapi.ConversationsChanged, SpaceId: message.SpaceID,
		})
		return nil
	}
	for _, memberID := range changed {
		conversationsChanged(scope.Outbox, message.SpaceID, memberID)
	}
	return nil
}
