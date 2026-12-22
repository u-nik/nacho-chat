package mcpserver

import (
	"context"
	"fmt"
	"net/url"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// waiting is what is unread for a person, by Space.
type waiting struct {
	Operations
	spaces        []openapi.Space
	conversations map[uuid.UUID][]openapi.Conversation
	threads       map[uuid.UUID][]openapi.Thread
	calls         int
}

// add makes a Space with a conversation of the person for each count of mentions; all of them have something unread.
func (w *waiting) add(name string, mentions ...int64) (openapi.Space, []openapi.Conversation) {
	space := openapi.Space{Id: uuid.New(), Slug: name, Name: name}
	var conversations []openapi.Conversation
	for i, count := range mentions {
		conversations = append(conversations, openapi.Conversation{
			Id: uuid.New(), Kind: openapi.Public, Name: fmt.Sprintf("%s-%d", name, i),
			Membership: &openapi.ConversationMembership{UnreadCount: 1 + count, MentionCount: count, NotificationLevel: openapi.Mentions},
		})
	}
	w.spaces = append(w.spaces, space)
	if w.conversations == nil {
		w.conversations, w.threads = map[uuid.UUID][]openapi.Conversation{}, map[uuid.UUID][]openapi.Thread{}
	}
	w.conversations[space.Id] = conversations
	return space, conversations
}

// answer adds a thread with a new reply to a message of a conversation.
func (w *waiting) answer(space openapi.Space, conversation openapi.Conversation) uuid.UUID {
	root := openapi.Message{Id: uuid.New(), ConversationId: conversation.Id, Body: "a question"}
	w.threads[space.Id] = append(w.threads[space.Id], openapi.Thread{Root: root, Following: true, UnreadCount: 1})
	return root.Id
}

func (w *waiting) ListSpaces(context.Context, openapi.ListSpacesRequestObject) (openapi.SpaceList, error) {
	return openapi.SpaceList{Items: w.spaces}, nil
}

// GetUnread counts as the API does: without what is muted, except for its mentions.
func (w *waiting) GetUnread(context.Context, openapi.GetUnreadRequestObject) (openapi.UnreadCounts, error) {
	counts := openapi.UnreadCounts{}
	for _, space := range w.spaces {
		count, muted := openapi.UnreadCount{SpaceId: space.Id}, map[uuid.UUID]bool{}
		for _, conversation := range w.conversations[space.Id] {
			count.MentionCount += conversation.Membership.MentionCount
			if muted[conversation.Id] = conversation.Membership.NotificationLevel == openapi.Muted; !muted[conversation.Id] {
				count.UnreadCount += conversation.Membership.UnreadCount
			}
		}
		for _, thread := range w.threads[space.Id] {
			if !muted[thread.Root.ConversationId] {
				count.ThreadCount++
			}
		}
		counts.Spaces = append(counts.Spaces, count)
	}
	return counts, nil
}

func (w *waiting) ListConversations(_ context.Context, request openapi.ListConversationsRequestObject) (openapi.ConversationList, error) {
	w.calls++
	return openapi.ConversationList{Items: w.conversations[request.SpaceId]}, nil
}

func (w *waiting) ListThreads(_ context.Context, request openapi.ListThreadsRequestObject) (openapi.ThreadList, error) {
	w.calls++
	return openapi.ThreadList{Items: w.threads[request.SpaceId]}, nil
}

func (w *waiting) list(t *testing.T) unreadOut {
	t.Helper()
	out, err := listUnread(context.Background(), &caller{Handler: &Handler{operations: w, public: urls.New(&url.URL{Scheme: "https", Host: "nacho.example"})}}, unreadIn{})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// A Space full of unread conversations hides no mention in another one.
func TestMentionsComeBeforeWhatIsMerelyUnread(t *testing.T) {
	w := &waiting{}
	w.add("alpha", make([]int64, maxUnread+5)...)
	w.add("beta", 0, 3)
	w.add("gamma", 0)
	out := w.list(t)
	total := map[string]int{}
	for _, space := range out.Spaces {
		total[space.Name] = len(space.Conversations)
	}
	if len(out.Spaces) != 2 || out.Spaces[0].Name != "beta" || out.Spaces[0].Conversations[0].Mentions != 3 || total["alpha"]+total["beta"] != maxUnread || !out.More {
		t.Errorf("more %t, conversations %v", out.More, total)
	}

	// Mentions of all Spaces, then the rest of the first one.
	w = &waiting{}
	w.add("alpha", append([]int64{1}, make([]int64, maxUnread)...)...)
	w.add("beta", 1)
	if out = w.list(t); len(out.Spaces) != 2 || len(out.Spaces[0].Conversations) != maxUnread-1 || len(out.Spaces[1].Conversations) != 1 || !out.More {
		t.Errorf("with a mention in each: %+v", out)
	}
}

// Threads of a muted conversation are not unread, and take no place of others.
func TestThreadsOfMutedConversationsAreLeftOut(t *testing.T) {
	w := &waiting{}
	space, conversations := w.add("alpha", 0, 0)
	conversations[0].Membership.NotificationLevel = openapi.Muted
	for range maxUnreadThreads {
		w.answer(space, conversations[0])
	}
	want := w.answer(space, conversations[1])
	out := w.list(t)
	if len(out.Spaces) != 1 || len(out.Spaces[0].Threads) != 1 || out.Spaces[0].Threads[0].Message.ID != want.String() ||
		out.Spaces[0].Threads[0].Conversation.Name != "alpha-1" || out.More {
		t.Errorf("unread %+v", out)
	}
}

// Once an answer is full, Spaces without a mention are not looked at any more.
func TestAFullAnswerAsksForNoMore(t *testing.T) {
	w := &waiting{}
	space, conversations := w.add("alpha", make([]int64, maxUnread)...)
	for range maxUnreadThreads + 1 {
		w.answer(space, conversations[0])
	}
	for i := range 20 {
		w.add(fmt.Sprintf("other-%d", i), 0)
	}
	out := w.list(t)
	if len(out.Spaces) != 1 || len(out.Spaces[0].Threads) != maxUnreadThreads || !out.More || w.calls != 2 {
		t.Errorf("%d Spaces, more %t, %d calls", len(out.Spaces), out.More, w.calls)
	}
}
