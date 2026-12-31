package mcpserver

import (
	"errors"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

func TestNamesStandInPlaceOfTokens(t *testing.T) {
	ada, gone, group, channel, hidden, emoji := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	custom := []openapi.CustomEmojiRef{{Id: emoji, Name: "party"}}
	from := openapi.Message{
		Mentions:      []openapi.MemberRef{{Id: ada, Name: "Ada Lovelace"}, {Id: gone}},
		GroupMentions: []openapi.GroupRef{{Id: group, Handle: "design"}},
		CustomEmoji:   &custom,
	}
	stranger := uuid.New()
	for text, want := range map[string]string{
		"hello <@" + ada.String() + ">!":                       "hello @Ada Lovelace!",
		"<@" + gone.String() + "> left":                        "@deleted account left",
		"<@&" + group.String() + "> and <@channel> or <@here>": "@design and @channel or @here",
		"see <#" + channel.String() + ">":                      "see #general",
		"see <#" + hidden.String() + ">":                       "see <#" + hidden.String() + ">",
		"<:" + emoji.String() + ">":                            ":party:",
		"<@" + stranger.String() + ">":                         "<@" + stranger.String() + ">",
		"a < b, <@nobody>, @ada, #general":                     "a < b, <@nobody>, @ada, #general",
	} {
		from.Body = text
		if got := textOf(from, map[uuid.UUID]string{channel: "general"}); got != want {
			t.Errorf("%q reads %q, want %q", text, got, want)
		}
	}
}

func TestAMessageAsAnApplicationReadsIt(t *testing.T) {
	root, name, own := uuid.New(), "Deploys", true
	sent := time.Date(2026, 12, 1, 10, 0, 0, 123456789, time.FixedZone("", 3600))
	got := messageOf(openapi.Message{
		Id: uuid.New(), Seq: 7, Permalink: "https://nacho.example/s/a/c/b/m/c", Kind: openapi.Action, Body: "waves",
		Author:    openapi.MemberRef{Id: uuid.New(), Name: "Robot", Kind: openapi.MemberKindBot},
		CreatedAt: sent, EditedAt: &sent, Label: &openapi.MessageLabel{Name: &name}, ThreadRootId: &root,
		Attachments: []openapi.File{{Id: uuid.New(), Name: "plan.pdf", MediaType: "application/pdf", Size: 12}},
		Reactions:   []openapi.Reaction{{Emoji: "👍", Count: 2, Reacted: &own}},
		Thread:      &openapi.ThreadSummary{ReplyCount: 3},
		Mentions:    []openapi.MemberRef{{Id: uuid.New(), Name: "Guest", Kind: openapi.MemberKindPerson, Guest: true}},
	}, nil)
	if got.Position != 7 || got.Text != "waves" || got.Kind != "action" || got.Author.Kind != "bot" || got.ShownAs != name ||
		got.ReplyTo != root.String() || got.Replies != 3 || got.Mentions[0].Kind != "guest" || got.Deleted ||
		got.SentAt.Format(time.RFC3339Nano) != "2026-12-01T09:00:00Z" || got.EditedAt == nil {
		t.Errorf("%+v", got)
	}
	if len(got.Files) != 1 || got.Files[0] != (file{Name: "plan.pdf", Type: "application/pdf"}) || got.Reactions[0] != (reaction{Emoji: "👍", Count: 2, Own: true}) {
		t.Errorf("files %+v, reactions %+v", got.Files, got.Reactions)
	}
	if urgent := openapi.Urgent; got.Priority != "" || messageOf(openapi.Message{Kind: openapi.Text, Priority: &urgent}, nil).Priority != "urgent" {
		t.Errorf("priority %q of a message without one, or none of an urgent one", got.Priority)
	}
	deleted := messageOf(openapi.Message{Kind: openapi.Text, DeletedAt: &sent, EditedAt: &sent}, nil)
	if !deleted.Deleted || deleted.EditedAt != nil || deleted.Kind != "" || deleted.Author.Name != deletedAccount {
		t.Errorf("a deleted message: %+v", deleted)
	}
}

func TestAForwardedMessageAsAnApplicationReadsIt(t *testing.T) {
	bob, channel := uuid.New(), uuid.New()
	sent := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	from := openapi.Message{Kind: openapi.Text, Body: "see below", Forwarded: &openapi.ForwardedMessage{
		Kind: openapi.Text, AuthorName: "Ada", Body: "ask <@" + bob.String() + "> in <#" + channel.String() + ">", CreatedAt: sent,
		Mentions: []openapi.MemberRef{{Id: bob, Name: "Bob"}}, Attachments: []openapi.File{{Name: "plan.pdf", MediaType: "application/pdf"}},
		Origin: &openapi.ForwardOrigin{ConversationId: uuid.New(), MessageId: uuid.New(), Permalink: "https://nacho.example/s/a/c/b/m/c"},
	}}
	got := messageOf(from, map[uuid.UUID]string{channel: "general"})
	if got.Text != "see below" || got.Forwarded == nil || got.Forwarded.Author != "Ada" || got.Forwarded.Text != "ask @Bob in #general" ||
		!got.Forwarded.SentAt.Equal(sent) || !slices.Equal(got.Forwarded.Files, []file{{Name: "plan.pdf", Type: "application/pdf"}}) || got.Forwarded.Deleted {
		t.Errorf("%+v with %+v", got, got.Forwarded)
	}
	if size := got.size(); size != len("see below")+len("ask @Bob in #general") {
		t.Errorf("size = %d", size)
	}
	from.Forwarded.AuthorName, from.Forwarded.Body, from.Forwarded.OriginalDeleted = "", "", true
	if got := messageOf(from, nil).Forwarded; got.Author != deletedAccount || !got.Deleted || got.Text != "" {
		t.Errorf("once the original is deleted: %+v", got)
	}
	long := message{Text: "short", Forwarded: &forwarded{Text: strings.Repeat("ä", 900) + "needle"}}
	long.excerpt(300, []string{"needle"})
	if long.Truncated || !long.Forwarded.Truncated || len([]rune(long.Forwarded.Text)) != 300 || !strings.Contains(long.Forwarded.Text, "needle") {
		t.Errorf("%+v with %+v", long, long.Forwarded)
	}
}

func TestAnExcerptShowsWhatWasSearched(t *testing.T) {
	long := message{Text: strings.Repeat("ä", 900) + "needle" + strings.Repeat("ö", 900)}
	long.excerpt(300, []string{"missing", "needle"})
	if !long.Truncated || len([]rune(long.Text)) != 300 || !strings.Contains(long.Text, "needle") {
		t.Errorf("%v %q", long.Truncated, long.Text)
	}
	last := message{Text: strings.Repeat("a", 1000) + "needle"}
	last.excerpt(300, []string{"needle"})
	if len(last.Text) != 300 || !strings.HasSuffix(last.Text, "needle") {
		t.Errorf("a word at the end: %q", last.Text)
	}
	first := message{Text: strings.Repeat("a", 400)}
	first.excerpt(300, nil)
	if !first.Truncated || len(first.Text) != 300 {
		t.Errorf("without a word: %d characters", len(first.Text))
	}
	short := message{Text: "short"}
	short.excerpt(300, []string{"short"})
	if short.Truncated || short.Text != "short" {
		t.Errorf("a short text: %+v", short)
	}
}

func TestAnAnswerStaysWithinItsBudget(t *testing.T) {
	page := make([]message, 5)
	for i := range page {
		page[i].Text = strings.Repeat("a", 10)
	}
	for name, test := range map[string]struct{ keep, budget, first, last int }{
		"everything fits":               {4, 50, 0, 4},
		"the newest ones":               {4, 35, 2, 4},
		"the oldest ones":               {0, 35, 0, 2},
		"around one, the newer first":   {2, 40, 1, 4},
		"one that is too long, alone":   {2, 5, 2, 2},
		"nothing left after the thread": {0, -10, 0, 0},
	} {
		if first, last := fit(page, test.keep, test.budget); first != test.first || last != test.last {
			t.Errorf("%s: %d to %d, want %d to %d", name, first, last, test.first, test.last)
		}
	}
	if first, last := fit(nil, 0, 100); first != 0 || last != -1 {
		t.Errorf("an empty page: %d to %d", first, last)
	}
}

func TestWhatLiesBeyondAPage(t *testing.T) {
	zero, five, nine := int64(0), int64(5), int64(9)
	middle := []message{{Position: 3}, {Position: 4}}
	for name, test := range map[string]struct {
		page          []message
		before, after *int64
		newest        int64
		older, newer  bool
	}{
		"in the middle":        {middle, nil, nil, 9, true, true},
		"the newest":           {middle, nil, nil, 4, true, false},
		"all there is":         {[]message{{Position: 1}, {Position: 2}}, nil, nil, 2, false, false},
		"nothing at all":       {nil, nil, nil, 0, false, false},
		"nothing after":        {nil, nil, &nine, 9, true, false},
		"nothing before":       {nil, &zero, nil, 9, false, true},
		"nothing from the top": {nil, nil, &zero, 0, false, false},
		"beyond the end":       {nil, &five, nil, 4, false, false},
	} {
		if older, newer := beyond(test.page, test.before, test.after, test.newest); older != test.older || newer != test.newer {
			t.Errorf("%s: older %v, newer %v", name, older, newer)
		}
	}
}

func TestTheNameOfAConversation(t *testing.T) {
	me := uuid.New()
	space := openapi.Space{Membership: openapi.SpaceMembership{MemberId: me}}
	myself := openapi.MemberRef{Id: me, Name: "Me"}
	for want, conversation := range map[string]openapi.Conversation{
		"general":              {Name: "general"},
		"Ada":                  {Participants: []openapi.MemberRef{myself, {Id: uuid.New(), Name: "Ada"}}},
		"Ada, deleted account": {Participants: []openapi.MemberRef{{Id: uuid.New(), Name: "Ada"}, myself, {Id: uuid.New()}}},
		"you":                  {Participants: []openapi.MemberRef{myself}},
	} {
		if got := titleOf(space, conversation); got != want {
			t.Errorf("%q, want %q", got, want)
		}
	}
}

// A tool takes an ID or the link a person copies; what does not fit together is refused before the API is asked.
func TestAPlaceIsNamedByIDsOrLinks(t *testing.T) {
	base, err := url.Parse(origin)
	if err != nil {
		t.Fatal(err)
	}
	public := urls.New(base)
	acme, other := openapi.Space{Id: uuid.New(), Slug: "acme"}, openapi.Space{Id: uuid.New(), Slug: "other"}
	conversation, message, second := uuid.New(), uuid.New(), uuid.New()
	link := func(slug string, parts ...uuid.UUID) string {
		if len(parts) == 1 {
			return public.Conversation(slug, parts[0].String())
		}
		return public.Message(slug, parts[0].String(), parts[1].String())
	}
	for name, test := range map[string]struct {
		space, conversation, message string
		only                         bool
		want                         place
		field                        string
	}{
		"IDs":                                     {space: acme.Id.String(), conversation: conversation.String(), message: message.String(), want: place{acme, conversation, message}},
		"the slug of the Space":                   {space: "other", conversation: conversation.String(), want: place{other, conversation, uuid.Nil}},
		"a link to the Space":                     {space: public.Space("other"), conversation: conversation.String(), want: place{other, conversation, uuid.Nil}},
		"the only Space":                          {conversation: conversation.String(), only: true, want: place{acme, conversation, uuid.Nil}},
		"a link to the conversation":              {conversation: link("other", conversation), want: place{other, conversation, uuid.Nil}},
		"a link to a message as conversation":     {conversation: link("acme", conversation, message), want: place{acme, conversation, message}},
		"a link to the message":                   {message: link("acme", conversation, message), want: place{acme, conversation, message}},
		"a link to the message next to its place": {space: "acme", conversation: link("acme", conversation), message: link("acme", conversation, message), want: place{acme, conversation, message}},
		"a message next to a link":                {conversation: link("acme", conversation), message: message.String(), want: place{acme, conversation, message}},
		"no Space where there are several":        {conversation: conversation.String(), field: "space"},
		"no conversation":                         {space: "acme", field: "conversation"},
		"a message without its conversation":      {space: "acme", message: message.String(), field: "conversation"},
		"no ID":                                   {space: "acme", conversation: "general", field: "conversation"},
		"a link of another installation":          {conversation: "https://other.example/s/acme/c/" + conversation.String(), field: "conversation"},
		"a link to a Space as conversation":       {conversation: public.Space("acme"), field: "conversation"},
		"a link to a conversation as message":     {message: link("acme", conversation), field: "message"},
		"a message of another conversation":       {conversation: second.String(), message: link("acme", conversation, message), field: "message"},
		"links into two Spaces":                   {conversation: link("other", conversation), message: link("acme", conversation, message), field: "message"},
		"a link into another Space":               {space: "other", conversation: link("acme", conversation), field: "space"},
	} {
		t.Run(name, func(t *testing.T) {
			who := &caller{Handler: &Handler{public: public}, spaces: []openapi.Space{acme, other}}
			if test.only {
				who.spaces = who.spaces[:1]
			}
			got, err := who.place(t.Context(), test.space, test.conversation, test.message)
			if test.field == "" {
				if err != nil || got.space.Id != test.want.space.Id || got.conversation != test.want.conversation || got.message != test.want.message {
					t.Errorf("%v, %v", got, err)
				}
				return
			}
			var refusal *apierror.Error
			if !errors.As(err, &refusal) || refusal.Code != apierror.CodeInvalidRequest || len(refusal.Fields) != 1 || refusal.Fields[0].Field != test.field {
				t.Errorf("%v, want %s refused", err, test.field)
			}
		})
	}
}
