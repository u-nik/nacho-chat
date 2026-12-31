package mcpserver

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
)

// What the reading tools answer is small and bounded: it goes into the context of a model, which pays for every word.
const (
	// pageSize is how many entries a list has, historySize and maxHistory how many messages, searchSize how many hits.
	pageSize    = 50
	historySize = 30
	maxHistory  = 50
	searchSize  = 20
	// textBudget bounds the texts of one answer together, in bytes; at least one message comes whole.
	textBudget = 60_000
	// excerptLength is how much of a hit is shown, rootLength of a message whose thread has something new.
	excerptLength = 1000
	rootLength    = 300
	// maxUnread and maxUnreadThreads bound what list_unread names, over all Spaces.
	maxUnread        = 50
	maxUnreadThreads = 20
	// maxPages bounds how many pages of the API one call goes through to find something.
	maxPages = 10
)

var (
	readsSpaces        = openapi.SpacesRead
	readsConversations = openapi.ConversationsRead
	readsMessages      = openapi.MessagesRead
)

type spaceRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func refOf(space openapi.Space) spaceRef {
	return spaceRef{ID: space.Id.String(), Name: space.Name}
}

// list_spaces

var listSpacesTool = tool{
	name: "list_spaces", title: "List Spaces",
	description: "Lists the Spaces of the person you may work in. A Space is a team with its own channels, direct messages and members.",
	operations:  []string{"ListSpaces"},
	scopes:      []openapi.Scope{readsSpaces},
}

type noInput struct{}

type spacesOut struct {
	Spaces []spaceOut `json:"spaces"`
}

type spaceOut struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	URL  string `json:"url"`
	Role string `json:"role" jsonschema:"what the person is there: owner, admin or member"`
	// Member is the person's own ID: how messages of others mention them.
	Member string `json:"memberId" jsonschema:"the person's own member ID in this Space"`
}

func listSpaces(ctx context.Context, who *caller, _ noInput) (spacesOut, error) {
	spaces, err := who.reachable(ctx)
	if err != nil {
		return spacesOut{}, err
	}
	out := spacesOut{Spaces: []spaceOut{}}
	for _, space := range spaces {
		out.Spaces = append(out.Spaces, spaceOut{
			ID: space.Id.String(), Name: space.Name, URL: who.public.Space(space.Slug),
			Role: string(space.Membership.Role), Member: space.Membership.MemberId.String(),
		})
	}
	return out, nil
}

// list_conversations

var listConversationsTool = tool{
	name: "list_conversations", title: "List conversations",
	description: "Lists the channels and direct messages the person is in, with how much is unread there. With publicChannels, lists the public channels of the Space instead, also those the person has not joined and cannot read yet.",
	operations:  []string{"ListSpaces", "ListConversations", "ListChannels"},
	scopes:      []openapi.Scope{readsSpaces, readsConversations},
}

type conversationsIn struct {
	Space          string `json:"space,omitempty" jsonschema:"ID or link of the Space; needed only when there are several"`
	Query          string `json:"query,omitempty" jsonschema:"only conversations whose name contains this; a direct message has the names of who is in it"`
	PublicChannels bool   `json:"publicChannels,omitempty" jsonschema:"list the public channels of the Space instead of the person's own conversations"`
	Cursor         string `json:"cursor,omitempty" jsonschema:"nextCursor of the previous answer"`
}

type conversationsOut struct {
	Space         spaceRef          `json:"space"`
	Conversations []conversationOut `json:"conversations"`
	NextCursor    string            `json:"nextCursor,omitempty" jsonschema:"there is more: call again with it as cursor"`
}

type conversationOut struct {
	ID         string `json:"id"`
	URL        string `json:"url"`
	Kind       string `json:"kind" jsonschema:"public or private for a channel, dm for a direct message between two or the person's own with nobody else in it, group_dm for one of several"`
	Name       string `json:"name" jsonschema:"name of the channel, or who else is in the direct message"`
	Topic      string `json:"topic,omitempty"`
	Members    int    `json:"members"`
	SharedWith string `json:"sharedWith,omitempty" jsonschema:"the other Space the conversation is shared with"`
	Archived   bool   `json:"archived,omitempty"`
	Joined     bool   `json:"joined" jsonschema:"the person belongs to it; only then it can be read"`
	MayWrite   string `json:"mayWrite,omitempty" jsonschema:"set where only certain people may post and the person is none of them: replies if they may still reply in threads, nothing if not even that"`
	Muted      bool   `json:"muted,omitempty"`
	Unread     int64  `json:"unread,omitempty"`
	Mentions   int64  `json:"mentions,omitempty" jsonschema:"how many of the unread messages mention the person"`
}

func conversationOf(who *caller, space openapi.Space, from openapi.Conversation) conversationOut {
	shown := conversationOut{
		ID: from.Id.String(), URL: who.public.Conversation(space.Slug, from.Id.String()), Kind: string(from.Kind),
		Name: titleOf(space, from), Topic: from.Topic, Members: from.MemberCount, Archived: from.ArchivedAt != nil,
	}
	if from.Shared != nil {
		shown.SharedWith = from.Shared.SpaceName
	}
	if own := from.Membership; own != nil {
		shown.Joined, shown.Unread, shown.Mentions = true, own.UnreadCount, own.MentionCount
		shown.Muted = own.NotificationLevel == openapi.Muted
		switch {
		case own.CanPost == nil || *own.CanPost:
		case own.CanReply != nil && *own.CanReply:
			shown.MayWrite = "replies"
		default:
			shown.MayWrite = "nothing"
		}
	}
	return shown
}

func listConversations(ctx context.Context, who *caller, in conversationsIn) (conversationsOut, error) {
	space, err := who.space(ctx, in.Space)
	if err != nil {
		return conversationsOut{}, err
	}
	out := conversationsOut{Space: refOf(space), Conversations: []conversationOut{}}
	cursor, size := given(in.Cursor), pageSize
	// The API searches the public channels by name, not the person's own conversations, among which are direct messages.
	filter := strings.ToLower(strings.TrimSpace(in.Query))
	for range maxPages {
		var list openapi.ConversationList
		if in.PublicChannels {
			list, err = who.operations.ListChannels(ctx, openapi.ListChannelsRequestObject{
				SpaceId: space.Id, Params: openapi.ListChannelsParams{Cursor: cursor, Limit: &size, Query: given(in.Query)},
			})
		} else {
			list, err = who.operations.ListConversations(ctx, openapi.ListConversationsRequestObject{
				SpaceId: space.Id, Params: openapi.ListConversationsParams{Cursor: cursor, Limit: &size},
			})
		}
		if err != nil {
			return conversationsOut{}, err
		}
		for _, conversation := range list.Items {
			shown := conversationOf(who, space, conversation)
			if in.PublicChannels || strings.Contains(strings.ToLower(shown.Name), filter) {
				out.Conversations = append(out.Conversations, shown)
			}
		}
		cursor = list.NextCursor
		// A page of its own for the next call, unless the name has not been found yet.
		if cursor == nil || len(out.Conversations) > 0 {
			break
		}
	}
	out.NextCursor = value(cursor)
	return out, nil
}

// list_unread

var listUnreadTool = tool{
	name: "list_unread", title: "List unread",
	description: "Tells what the person has not read yet: the conversations with new messages, those with mentions first, and the threads they follow with new replies. Read them with read_messages and read_thread, newerThan readUpTo. Muted conversations appear only with a mention.",
	operations:  []string{"ListSpaces", "GetUnread", "ListConversations", "ListThreads", "ListChannels"},
	scopes:      []openapi.Scope{readsSpaces, readsConversations, readsMessages},
}

type unreadIn struct {
	Space string `json:"space,omitempty" jsonschema:"ID or link of a Space; all of them without it"`
}

type unreadOut struct {
	Spaces []unreadSpace `json:"spaces" jsonschema:"only Spaces with something unread"`
	More   bool          `json:"more,omitempty" jsonschema:"there is more than is listed here"`
}

type unreadSpace struct {
	spaceRef
	Conversations []unreadConversation `json:"conversations"`
	Threads       []unreadThread       `json:"threads"`
}

type unreadConversation struct {
	ID       string `json:"id"`
	URL      string `json:"url"`
	Kind     string `json:"kind"`
	Name     string `json:"name"`
	Unread   int64  `json:"unread"`
	Mentions int64  `json:"mentions,omitempty"`
	ReadUpTo int64  `json:"readUpTo" jsonschema:"position of the last message the person has read"`
}

type unreadThread struct {
	Conversation conversationRef `json:"conversation"`
	Message      message         `json:"message" jsonschema:"the message the thread belongs to"`
	Unread       int64           `json:"unread"`
	ReadUpTo     int64           `json:"readUpTo" jsonschema:"position of the last reply the person has read"`
}

type conversationRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func listUnread(ctx context.Context, who *caller, in unreadIn) (unreadOut, error) {
	out := unreadOut{Spaces: []unreadSpace{}}
	spaces, err := who.reachable(ctx)
	if err != nil {
		return out, err
	}
	if in.Space != "" {
		space, err := who.space(ctx, in.Space)
		if err != nil {
			return out, err
		}
		spaces = []openapi.Space{space}
	}
	counts, err := who.operations.GetUnread(ctx, openapi.GetUnreadRequestObject{})
	if err != nil {
		return out, err
	}
	unread := map[uuid.UUID]openapi.UnreadCount{}
	for _, count := range counts.Spaces {
		unread[count.SpaceId] = count
	}
	// Spaces with mentions come first: a full answer then lacks what is merely unread.
	slices.SortStableFunc(spaces, func(a, b openapi.Space) int {
		return cmp.Compare(min(unread[b.Id].MentionCount, 1), min(unread[a.Id].MentionCount, 1))
	})
	conversations, threads := 0, 0
	for _, space := range spaces {
		count := unread[space.Id]
		if count.UnreadCount == 0 && count.MentionCount == 0 && count.ThreadCount == 0 {
			continue
		}
		// What is left has no mention and no room.
		if count.MentionCount == 0 && conversations >= maxUnread && threads >= maxUnreadThreads {
			out.More = true
			break
		}
		of := map[uuid.UUID]ownConversation{}
		found := unreadSpace{spaceRef: refOf(space), Threads: []unreadThread{}}
		var more bool
		if found.Conversations, more, err = who.unreadConversations(ctx, space, of); err != nil {
			return out, err
		}
		out.More = out.More || more
		if room := maxUnreadThreads - threads; count.ThreadCount > 0 && room > 0 {
			if found.Threads, more, err = who.unreadThreads(ctx, space, of, count.ThreadCount, room); err != nil {
				return out, err
			}
		} else {
			more = count.ThreadCount > 0
		}
		out.More = out.More || more
		conversations += len(found.Conversations)
		threads += len(found.Threads)
		out.Spaces = append(out.Spaces, found)
	}
	if cutUnread(out.Spaces) {
		out.More = true
	}
	out.Spaces = slices.DeleteFunc(out.Spaces, func(space unreadSpace) bool {
		return len(space.Conversations) == 0 && len(space.Threads) == 0
	})
	return out, nil
}

// cutUnread keeps maxUnread conversations over all Spaces, the ones with mentions before the others of every Space, and
// reports whether some had to go. In each Space, those with mentions are the first.
func cutUnread(spaces []unreadSpace) (cut bool) {
	room := maxUnread
	keep := make([]int, len(spaces))
	take := func(space, n int) {
		n = min(n, room)
		keep[space] += n
		room -= n
	}
	for i, space := range spaces {
		mentioned := slices.IndexFunc(space.Conversations, func(c unreadConversation) bool { return c.Mentions == 0 })
		if mentioned < 0 {
			mentioned = len(space.Conversations)
		}
		take(i, mentioned)
	}
	for i, space := range spaces {
		take(i, len(space.Conversations)-keep[i])
		if keep[i] < len(space.Conversations) {
			spaces[i].Conversations, cut = space.Conversations[:keep[i]], true
		}
	}
	return cut
}

// ownConversation is what the threads of a Space need to know of a conversation of the person.
type ownConversation struct {
	name  string
	muted bool
}

// unreadConversations returns the person's conversations in a Space with something new, the ones with mentions first, and
// notes all of them in of.
func (c *caller) unreadConversations(ctx context.Context, space openapi.Space, of map[uuid.UUID]ownConversation) (found []unreadConversation, more bool, err error) {
	found = []unreadConversation{}
	size := maxPage
	var cursor *string
	for range maxPages {
		list, err := c.operations.ListConversations(ctx, openapi.ListConversationsRequestObject{
			SpaceId: space.Id, Params: openapi.ListConversationsParams{Cursor: cursor, Limit: &size},
		})
		if err != nil {
			return nil, false, err
		}
		for _, conversation := range list.Items {
			shown := conversationOf(c, space, conversation)
			of[conversation.Id] = ownConversation{name: shown.Name, muted: shown.Muted}
			if shown.Unread == 0 || (shown.Muted && shown.Mentions == 0) || conversation.Membership == nil {
				continue
			}
			found = append(found, unreadConversation{
				ID: shown.ID, URL: shown.URL, Kind: shown.Kind, Name: shown.Name, Unread: shown.Unread, Mentions: shown.Mentions,
				ReadUpTo: conversation.Membership.LastReadSeq,
			})
		}
		if cursor = list.NextCursor; cursor == nil {
			break
		}
	}
	slices.SortStableFunc(found, func(a, b unreadConversation) int { return cmp.Compare(b.Mentions, a.Mentions) })
	return found, cursor != nil, nil
}

// unreadThreads returns up to room threads the person follows in a Space with new replies, the newest reply first; there
// are count of them, those of muted conversations aside, which the API lists all the same.
func (c *caller) unreadThreads(ctx context.Context, space openapi.Space, of map[uuid.UUID]ownConversation, count int64, room int) (found []unreadThread, more bool, err error) {
	var threads []openapi.Thread
	var roots []openapi.Message
	size := maxPage
	var cursor *string
	for range maxPages {
		list, err := c.operations.ListThreads(ctx, openapi.ListThreadsRequestObject{
			SpaceId: space.Id, Params: openapi.ListThreadsParams{Cursor: cursor, Limit: &size},
		})
		if err != nil {
			return nil, false, err
		}
		for _, thread := range list.Items {
			if thread.UnreadCount > 0 && !of[thread.Root.ConversationId].muted && len(threads) < room {
				threads = append(threads, thread)
				roots = append(roots, thread.Root)
			}
		}
		if cursor = list.NextCursor; cursor == nil || int64(len(threads)) >= count || len(threads) == room {
			break
		}
	}
	channels, err := c.channelNames(ctx, space.Id, roots)
	if err != nil {
		return nil, false, err
	}
	found = []unreadThread{}
	for _, thread := range threads {
		root := messageOf(thread.Root, channels)
		root.excerpt(rootLength, nil)
		found = append(found, unreadThread{
			Conversation: conversationRef{ID: thread.Root.ConversationId.String(), Name: of[thread.Root.ConversationId].name},
			Message:      root, Unread: thread.UnreadCount, ReadUpTo: thread.LastReadSeq,
		})
	}
	return found, int64(len(found)) < count, nil
}

// find_members

var findMembersTool = tool{
	name: "find_members", title: "Find members",
	description: "Finds people and bots in a Space by name, for example to search for what somebody wrote.",
	operations:  []string{"ListSpaces", "ListMembers"},
	scopes:      []openapi.Scope{readsSpaces, openapi.MembersRead},
}

type membersIn struct {
	Space  string `json:"space,omitempty" jsonschema:"ID or link of the Space; needed only when there are several"`
	Query  string `json:"query,omitempty" jsonschema:"part of the name; everybody without it"`
	Cursor string `json:"cursor,omitempty" jsonschema:"nextCursor of the previous answer"`
}

type membersOut struct {
	Space      spaceRef    `json:"space"`
	Members    []memberOut `json:"members"`
	NextCursor string      `json:"nextCursor,omitempty" jsonschema:"there is more: call again with it as cursor"`
}

type memberOut struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Role string `json:"role" jsonschema:"owner, admin, member or guest"`
	Kind string `json:"kind,omitempty" jsonschema:"bot or external (of another Space); left out for a person of the Space"`
}

func findMembers(ctx context.Context, who *caller, in membersIn) (membersOut, error) {
	space, err := who.space(ctx, in.Space)
	if err != nil {
		return membersOut{}, err
	}
	size, active := pageSize, openapi.ListMembersParamsStatusActive
	list, err := who.operations.ListMembers(ctx, openapi.ListMembersRequestObject{
		SpaceId: space.Id, Params: openapi.ListMembersParams{Cursor: given(in.Cursor), Limit: &size, Query: given(in.Query), Status: &active},
	})
	if err != nil {
		return membersOut{}, err
	}
	out := membersOut{Space: refOf(space), Members: []memberOut{}, NextCursor: value(list.NextCursor)}
	for _, member := range list.Items {
		// The email address, which the API tells members, stays out: nobody asked them whether an application may have it.
		shown := memberOut{ID: member.Id.String(), Name: member.Name, Role: string(member.Role)}
		if member.Kind != openapi.MemberKindPerson {
			shown.Kind = string(member.Kind)
		}
		out.Members = append(out.Members, shown)
	}
	return out, nil
}

// read_messages

var readMessagesTool = tool{
	name: "read_messages", title: "Read messages",
	description: "Reads the messages of a conversation, oldest first: the newest ones, those before or after a position, or those around a message when given its link. Of the replies, only those that were also sent to the conversation are among them (replyTo): read_thread reads them all. Marks nothing as read.",
	operations:  []string{"ListSpaces", "GetConversation", "ListMessages", "GetThread", "GetMessage", "ListChannels"},
	scopes:      []openapi.Scope{readsSpaces, readsConversations, readsMessages},
}

type messagesIn struct {
	Conversation string `json:"conversation" jsonschema:"ID of the conversation, the link to it, or the link to a message in it"`
	Space        string `json:"space,omitempty" jsonschema:"ID or link of the Space; needed only with an ID and when there are several"`
	OlderThan    *int64 `json:"olderThan,omitempty" jsonschema:"only messages before this position"`
	NewerThan    *int64 `json:"newerThan,omitempty" jsonschema:"only messages after this position; 0 starts with the first one"`
	Limit        int    `json:"limit,omitempty" jsonschema:"how many, at most 50; 30 without it"`
}

type messagesOut struct {
	Space        spaceRef        `json:"space"`
	Conversation conversationOut `json:"conversation"`
	Messages     []message       `json:"messages"`
	HasOlder     bool            `json:"hasOlder" jsonschema:"there are older messages: olderThan the position of the first one here"`
	HasNewer     bool            `json:"hasNewer" jsonschema:"there are newer messages: newerThan the position of the last one here"`
}

func readMessages(ctx context.Context, who *caller, in messagesIn) (messagesOut, error) {
	at, err := who.place(ctx, in.Space, in.Conversation, "")
	if err != nil {
		return messagesOut{}, err
	}
	size, err := historyOf(in.Limit)
	if err != nil {
		return messagesOut{}, err
	}
	conversation, err := who.conversation(ctx, at)
	if err != nil {
		return messagesOut{}, err
	}
	params := openapi.ListMessagesParams{Before: in.OlderThan, After: in.NewerThan, Limit: &size}
	var around int64
	if at.message != uuid.Nil && in.OlderThan == nil && in.NewerThan == nil {
		if around, err = who.positionOf(ctx, at); err != nil {
			return messagesOut{}, err
		}
		after := max(around-1-int64(size/2), 0)
		params.After = &after
	}
	list, err := who.operations.ListMessages(ctx, openapi.ListMessagesRequestObject{SpaceId: at.space.Id, ConversationId: at.conversation, Params: params})
	if err != nil {
		return messagesOut{}, err
	}
	out := messagesOut{Space: refOf(at.space), Conversation: conversationOf(who, at.space, conversation)}
	if out.Messages, err = who.history(ctx, at.space.Id, list.Items, params.After != nil, around, textBudget); err != nil {
		return messagesOut{}, err
	}
	out.HasOlder, out.HasNewer = beyond(out.Messages, in.OlderThan, params.After, conversation.LastSeq)
	if len(out.Messages) == 0 || conversation.ExpiredSeq == nil {
		return out, nil
	}
	// Up to there retention has left at most placeholders: whether there are any, only the server says.
	expired := *conversation.ExpiredSeq
	first, last, one := out.Messages[0].Position, out.Messages[len(out.Messages)-1].Position, 1
	if out.HasOlder && first <= expired+1 {
		if out.HasOlder, err = who.anyMessage(ctx, at, openapi.ListMessagesParams{Before: &first, Limit: &one}); err != nil {
			return messagesOut{}, err
		}
	}
	if out.HasNewer && conversation.LastSeq <= expired {
		if out.HasNewer, err = who.anyMessage(ctx, at, openapi.ListMessagesParams{After: &last, Limit: &one}); err != nil {
			return messagesOut{}, err
		}
	}
	return out, nil
}

// anyMessage reports whether the conversation of a place has a message there.
func (c *caller) anyMessage(ctx context.Context, at place, params openapi.ListMessagesParams) (bool, error) {
	list, err := c.operations.ListMessages(ctx, openapi.ListMessagesRequestObject{SpaceId: at.space.Id, ConversationId: at.conversation, Params: params})
	return len(list.Items) > 0, err
}

// positionOf returns where the message of a place stands in the history of its conversation; for a reply that is only in
// its thread, where the message it replies to does.
func (c *caller) positionOf(ctx context.Context, at place) (int64, error) {
	thread, reply, err := c.threadOf(ctx, at)
	if err == nil && reply != nil && reply.ConversationPlace != nil {
		return reply.ConversationPlace.Seq, nil
	}
	return thread.Root.Seq, err
}

// threadOf returns the thread the message of a place begins, or the one it stands in as a reply, and then that reply. What
// was answered to a deleted message is still there, and so is where it stood; a deleted reply is gone.
func (c *caller) threadOf(ctx context.Context, at place) (thread openapi.Thread, reply *openapi.Message, err error) {
	thread, err = c.thread(ctx, at, at.message)
	var refusal *apierror.Error
	if !errors.As(err, &refusal) || refusal.Code != apierror.CodeNotFound {
		return thread, nil, err
	}
	asked, err := c.operations.GetMessage(ctx, openapi.GetMessageRequestObject{SpaceId: at.space.Id, ConversationId: at.conversation, MessageId: at.message})
	if err != nil {
		return thread, nil, err
	}
	if asked.ThreadRootId == nil {
		return thread, nil, refusal
	}
	thread, err = c.thread(ctx, at, *asked.ThreadRootId)
	return thread, &asked, err
}

func (c *caller) thread(ctx context.Context, at place, root uuid.UUID) (openapi.Thread, error) {
	return c.operations.GetThread(ctx, openapi.GetThreadRequestObject{SpaceId: at.space.Id, ConversationId: at.conversation, MessageId: root})
}

// history shows a page of messages or replies, as many as fit in budget: from the end the application reads on from, which
// is the oldest one for a page that goes forward, or around the one at position around, if that is not 0.
func (c *caller) history(ctx context.Context, space uuid.UUID, page []openapi.Message, forward bool, around int64, budget int) ([]message, error) {
	channels, err := c.channelNames(ctx, space, page)
	if err != nil {
		return nil, err
	}
	shown := make([]message, 0, len(page))
	keep := 0
	if !forward {
		keep = max(len(page)-1, 0)
	}
	for i, from := range page {
		if from.Seq == around {
			keep = i
		}
		shown = append(shown, messageOf(from, channels))
	}
	first, last := fit(shown, keep, budget)
	return shown[first : last+1], nil
}

// beyond reports whether there is something before and after a page, as far as the positions up to newest tell. Where
// retention has removed messages (docs/specification.md 3.35), the first ones are gone: there the caller asks for one
// more before it says that there is something older.
func beyond(page []message, before, after *int64, newest int64) (older, newer bool) {
	if len(page) > 0 {
		return page[0].Position > 1, page[len(page)-1].Position < newest
	}
	return after != nil && *after > 0 && newest > 0, before != nil && *before <= newest
}

// read_thread

var readThreadTool = tool{
	name: "read_thread", title: "Read a thread",
	description: "Reads a message and the replies to it, oldest first: the newest replies, or those before or after a position. Marks nothing as read.",
	operations:  []string{"ListSpaces", "GetConversation", "GetThread", "GetMessage", "ListReplies", "ListChannels"},
	scopes:      []openapi.Scope{readsSpaces, readsConversations, readsMessages},
}

type threadIn struct {
	Message      string `json:"message" jsonschema:"ID of the message or of a reply to it, or the link to one of them"`
	Conversation string `json:"conversation,omitempty" jsonschema:"ID of its conversation or the link to it; needed only when message is an ID"`
	Space        string `json:"space,omitempty" jsonschema:"ID or link of the Space; needed only with IDs and when there are several"`
	OlderThan    *int64 `json:"olderThan,omitempty" jsonschema:"only replies before this position"`
	NewerThan    *int64 `json:"newerThan,omitempty" jsonschema:"only replies after this position; 0 starts with the first one"`
	Limit        int    `json:"limit,omitempty" jsonschema:"how many replies, at most 50; 30 without it"`
}

type threadOut struct {
	Space        spaceRef        `json:"space"`
	Conversation conversationRef `json:"conversation"`
	Message      message         `json:"message"`
	Replies      []message       `json:"replies"`
	HasOlder     bool            `json:"hasOlder" jsonschema:"there are older replies: olderThan the position of the first one here"`
	HasNewer     bool            `json:"hasNewer" jsonschema:"there are newer replies: newerThan the position of the last one here"`
}

func readThread(ctx context.Context, who *caller, in threadIn) (threadOut, error) {
	if in.Message == "" {
		return threadOut{}, wrong("message", "say which message: its ID or the link to it")
	}
	at, err := who.place(ctx, in.Space, in.Conversation, in.Message)
	if err != nil {
		return threadOut{}, err
	}
	size, err := historyOf(in.Limit)
	if err != nil {
		return threadOut{}, err
	}
	conversation, err := who.conversation(ctx, at)
	if err != nil {
		return threadOut{}, err
	}
	thread, reply, err := who.threadOf(ctx, at)
	if err != nil {
		return threadOut{}, err
	}
	params := openapi.ListRepliesParams{Before: in.OlderThan, After: in.NewerThan, Limit: &size}
	var around int64
	if reply != nil && in.OlderThan == nil && in.NewerThan == nil {
		// A reply names the thread it stands in, and the page around it.
		around = reply.Seq
		after := max(around-1-int64(size/2), 0)
		params.After = &after
	}
	list, err := who.operations.ListReplies(ctx, openapi.ListRepliesRequestObject{SpaceId: at.space.Id, ConversationId: at.conversation, MessageId: thread.Root.Id, Params: params})
	if err != nil {
		return threadOut{}, err
	}
	root, err := who.history(ctx, at.space.Id, []openapi.Message{thread.Root}, true, 0, textBudget)
	if err != nil {
		return threadOut{}, err
	}
	out := threadOut{
		Space: refOf(at.space), Conversation: conversationRef{ID: conversation.Id.String(), Name: titleOf(at.space, conversation)}, Message: root[0],
	}
	if out.Replies, err = who.history(ctx, at.space.Id, list.Items, params.After != nil, around, textBudget-len(root[0].Text)); err != nil {
		return threadOut{}, err
	}
	var newest int64
	var gaps bool
	if info := thread.Root.Thread; info != nil {
		newest, gaps = info.LastReplySeq, int64(info.ReplyCount) < info.LastReplySeq
	}
	out.HasOlder, out.HasNewer = beyond(out.Replies, in.OlderThan, params.After, newest)
	if out.HasOlder && gaps && len(out.Replies) > 0 {
		one := 1
		older, err := who.operations.ListReplies(ctx, openapi.ListRepliesRequestObject{
			SpaceId: at.space.Id, ConversationId: at.conversation, MessageId: thread.Root.Id,
			Params: openapi.ListRepliesParams{Before: &out.Replies[0].Position, Limit: &one},
		})
		if err != nil {
			return threadOut{}, err
		}
		out.HasOlder = len(older.Items) > 0
	}
	return out, nil
}

// search_messages

var searchMessagesTool = tool{
	name: "search_messages", title: "Search messages",
	description: `Searches the messages, replies and file names in the person's conversations of a Space, the newest first. All words must occur, in any form; of the last one, unless it is a very common word or in quotes, the beginning is enough, from three characters on, and where the answer says partsOfWords, words are also found inside others; "quotes" stand for a phrase, or between two words for one of them, - before a word excludes it. Shows an excerpt of long messages.`,
	operations:  []string{"ListSpaces", "SearchMessages", "ListChannels", "GetConversation"},
	scopes:      []openapi.Scope{readsSpaces, readsConversations, readsMessages},
}

type searchIn struct {
	Query        string `json:"query"`
	Space        string `json:"space,omitempty" jsonschema:"ID or link of the Space; needed only when there are several"`
	Conversation string `json:"conversation,omitempty" jsonschema:"only this conversation: its ID or the link to it"`
	Author       string `json:"author,omitempty" jsonschema:"only messages of this member: their ID, which find_members tells"`
	Since        string `json:"since,omitempty" jsonschema:"only messages from then on: a date such as 2026-12-01, or a time in RFC 3339"`
	Until        string `json:"until,omitempty" jsonschema:"only messages before then: a date or a time, as for since"`
	HasFile      bool   `json:"hasFile,omitempty" jsonschema:"only messages with a file"`
	Cursor       string `json:"cursor,omitempty" jsonschema:"nextCursor of the previous answer"`
}

type searchOut struct {
	Space        spaceRef `json:"space"`
	Hits         []hit    `json:"hits"`
	PartsOfWords bool     `json:"partsOfWords" jsonschema:"whether words were also looked for inside other words: board in dashboard"`
	NextCursor   string   `json:"nextCursor,omitempty" jsonschema:"there is more: call again with it as cursor"`
}

type hit struct {
	Conversation conversationRef `json:"conversation"`
	Message      message         `json:"message"`
}

func searchMessages(ctx context.Context, who *caller, in searchIn) (searchOut, error) {
	size := searchSize
	params := openapi.SearchMessagesParams{Query: in.Query, Cursor: given(in.Cursor), Limit: &size}
	var space openapi.Space
	var err error
	if in.Conversation != "" {
		at, err := who.place(ctx, in.Space, in.Conversation, "")
		if err != nil {
			return searchOut{}, err
		}
		space, params.ConversationId = at.space, &at.conversation
	} else if space, err = who.space(ctx, in.Space); err != nil {
		return searchOut{}, err
	}
	if in.Author != "" {
		author, err := uuid.Parse(in.Author)
		if err != nil {
			return searchOut{}, wrong("author", "this is not the ID of a member; find_members finds it by name")
		}
		params.AuthorId = &author
	}
	if params.Since, err = moment("since", in.Since); err != nil {
		return searchOut{}, err
	}
	if params.Until, err = moment("until", in.Until); err != nil {
		return searchOut{}, err
	}
	if in.HasFile {
		params.HasFile = &in.HasFile
	}
	list, err := who.operations.SearchMessages(ctx, openapi.SearchMessagesRequestObject{SpaceId: space.Id, Params: params})
	if err != nil {
		return searchOut{}, err
	}
	found := make([]openapi.Message, 0, len(list.Items))
	for _, result := range list.Items {
		found = append(found, result.Message)
	}
	channels, err := who.channelNames(ctx, space.Id, found)
	if err != nil {
		return searchOut{}, err
	}
	names, err := who.conversationNames(ctx, space, found)
	if err != nil {
		return searchOut{}, err
	}
	out := searchOut{Space: refOf(space), Hits: []hit{}, PartsOfWords: list.PartsOfWords, NextCursor: value(list.NextCursor)}
	for _, result := range list.Items {
		shown := messageOf(result.Message, channels)
		shown.excerpt(excerptLength, result.Matches)
		out.Hits = append(out.Hits, hit{
			Conversation: conversationRef{ID: result.Message.ConversationId.String(), Name: names[result.Message.ConversationId]}, Message: shown,
		})
	}
	return out, nil
}

// conversationNames returns the names of the conversations messages stand in: the public channels in one call, the others
// one by one.
func (c *caller) conversationNames(ctx context.Context, space openapi.Space, messages []openapi.Message) (map[uuid.UUID]string, error) {
	var ids []uuid.UUID
	for _, message := range messages {
		if !slices.Contains(ids, message.ConversationId) {
			ids = append(ids, message.ConversationId)
		}
	}
	names, err := c.namesOf(ctx, space.Id, ids)
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		if _, ok := names[id]; ok {
			continue
		}
		conversation, err := c.conversation(ctx, place{space: space, conversation: id})
		if err != nil {
			return nil, err
		}
		names[id] = titleOf(space, conversation)
	}
	return names, nil
}

// historyOf is how many messages a page has for a limit an application gave; more than there can be is not worth a refusal.
func historyOf(limit int) (int, error) {
	switch {
	case limit < 0:
		return 0, wrong("limit", "at least one")
	case limit == 0:
		return historySize, nil
	default:
		return min(limit, maxHistory), nil
	}
}

// moment reads a date, which begins at midnight UTC, or a time.
func moment(field, text string) (*time.Time, error) {
	if text == "" {
		return nil, nil
	}
	for _, layout := range []string{time.RFC3339, time.DateOnly} {
		if read, err := time.Parse(layout, text); err == nil {
			return &read, nil
		}
	}
	return nil, wrong(field, "a date such as 2026-12-01 or a time such as 2026-12-01T09:00:00+01:00")
}

func given(text string) *string {
	if text == "" {
		return nil
	}
	return &text
}

func value(text *string) string {
	if text == nil {
		return ""
	}
	return *text
}
