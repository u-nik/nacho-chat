//go:build integration

package api_test

import (
	"encoding/json"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/mcpserver"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
)

// What a connected application reads (docs/specification.md 3.30), with the client of the library against two pods of
// a running api.

// revisions are the current revision of the protocol and the one before, which applications still speak.
var revisions = []string{"2026-07-28", "2025-11-25"}

// alternating sends every other request to another pod, each with the token of a connection.
type alternating struct {
	a      *app
	token  string
	header map[string]string
	sent   atomic.Int64
}

func (l *alternating) RoundTrip(request *http.Request) (*http.Response, error) {
	request = request.Clone(request.Context())
	request.Header.Set("Authorization", "Bearer "+l.token)
	for name, value := range l.header {
		request.Header.Set(name, value)
	}
	if l.sent.Add(1)%2 == 0 {
		request.URL.Scheme, request.URL.Host = "http", strings.TrimPrefix(l.a.secondPod.URL, "http://")
		return http.DefaultTransport.RoundTrip(request)
	}
	return l.a.server.Client().Transport.RoundTrip(request)
}

type application struct {
	*mcp.ClientSession
	pods *alternating
}

// application opens the MCP endpoint with a token, as an application does; revision is empty for the current one.
func (a *app) application(t *testing.T, token, revision string) *application {
	t.Helper()
	pods := &alternating{a: a, token: token}
	session, err := mcp.NewClient(&mcp.Implementation{Name: "assistant", Version: "1"}, nil).Connect(t.Context(),
		&mcp.StreamableClientTransport{Endpoint: a.origin + "/mcp", HTTPClient: &http.Client{Transport: pods}, DisableStandaloneSSE: true, MaxRetries: -1},
		&mcp.ClientSessionOptions{ProtocolVersion: revision})
	if err != nil {
		t.Fatalf("connect with %q: %v", revision, err)
	}
	t.Cleanup(func() { _ = session.Close() })
	return &application{ClientSession: session, pods: pods}
}

// use calls a tool and returns its answer and, for a call that failed, the code of the error.
func (s *application) use(t *testing.T, tool string, arguments object) (answer, code string) {
	t.Helper()
	result, err := s.CallTool(t.Context(), &mcp.CallToolParams{Name: tool, Arguments: arguments})
	if err != nil {
		t.Fatalf("%s %v: %v", tool, arguments, err)
	}
	if result.IsError {
		text := result.Content[0].(*mcp.TextContent).Text
		var failure struct {
			Code string `json:"code"`
		}
		if err := json.Unmarshal([]byte(text), &failure); err != nil || failure.Code == "" {
			t.Fatalf("%s %v fails with %q", tool, arguments, text)
		}
		return text, failure.Code
	}
	structured, err := json.Marshal(result.StructuredContent)
	if err != nil {
		t.Fatal(err)
	}
	return string(structured), ""
}

// ask calls a tool that must answer, and reads what it says.
func ask[T any](t *testing.T, s *application, tool string, arguments object) T {
	t.Helper()
	var read T
	answer, code := s.use(t, tool, arguments)
	if code != "" {
		t.Fatalf("%s %v: %s", tool, arguments, answer)
	}
	if err := json.Unmarshal([]byte(answer), &read); err != nil {
		t.Fatalf("%s: %v", answer, err)
	}
	return read
}

type (
	reference struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	readMessage struct {
		ID        string      `json:"id"`
		URL       string      `json:"url"`
		Position  int64       `json:"position"`
		Author    reference   `json:"author"`
		SentAt    time.Time   `json:"sentAt"`
		Text      string      `json:"text"`
		Truncated bool        `json:"truncated"`
		Mentions  []reference `json:"mentions"`
		Files     []struct{ Name, Type string }
		Reactions []struct {
			Emoji string
			Count int
			Own   bool
		}
		Replies int    `json:"replies"`
		ReplyTo string `json:"replyTo"`
		Deleted bool   `json:"deleted"`
		Via     string `json:"via"`
	}
	readConversation struct {
		ID, URL, Kind, Name string
		Members             int
		Joined, Muted       bool
		Unread, Mentions    int
		ReadUpTo            int64
	}
	spacesAnswer struct {
		Spaces []struct{ ID, Name, URL, Role, MemberID string }
	}
	conversationsAnswer struct {
		Space         reference
		Conversations []readConversation
		NextCursor    string
	}
	messagesAnswer struct {
		Space              reference
		Conversation       readConversation
		Message            readMessage
		Messages, Replies  []readMessage
		HasOlder, HasNewer bool
	}
	unreadAnswer struct {
		Spaces []struct {
			ID, Name      string
			Conversations []readConversation
			Threads       []struct {
				Conversation reference
				Message      readMessage
				Unread       int
				ReadUpTo     int64
			}
		}
		More bool
	}
	searchAnswer struct {
		Hits []struct {
			Conversation reference
			Message      readMessage
		}
		NextCursor string
	}
	membersAnswer struct {
		Members []struct {
			ID, Name, Role, Kind string
		}
		NextCursor string
	}
)

func texts(messages []readMessage) []string {
	var texts []string
	for _, message := range messages {
		texts = append(texts, message.Text)
	}
	return texts
}

func (a *app) direct(t *testing.T, who *person, space openapi.Space, members ...uuid.UUID) openapi.Conversation {
	t.Helper()
	opened := a.call(t, who, http.MethodPost, spacePath(space, "/direct-conversations"), object{"memberIds": members})
	if opened.status != http.StatusOK && opened.status != http.StatusCreated {
		t.Fatalf("open a direct message: %d %s", opened.status, opened.body)
	}
	return into[openapi.Conversation](t, opened, opened.status)
}

func TestAnApplicationReadsWhatThePersonReads(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, mia := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "mia")
	acme, beta := a.space(t, ada, "acme"), a.space(t, bob, "beta")
	a.openToApps(t, acme, true)
	a.openToApps(t, beta, true)
	inAcme := a.join(t, ada, acme, bob, "admin")
	a.join(t, ada, acme, mia, "member")
	adaID := a.mainMember(t, ada, acme)
	general := a.mainChannel(t, ada, acme)
	random := a.channel(t, ada, acme, "random", nil)
	quiet := a.channel(t, ada, acme, "quiet", object{"private": true})
	private := a.channel(t, ada, acme, "plans", object{"private": true})
	a.addTo(t, ada, acme, quiet.Id, inAcme.Id)
	old := a.channel(t, ada, acme, "old", object{"private": true})
	a.addTo(t, ada, acme, private.Id, inAcme.Id)
	a.addTo(t, ada, acme, old.Id, inAcme.Id)
	direct := a.direct(t, ada, acme, inAcme.Id)

	mine := a.say(t, bob, acme, general.Id, "who has the release plan?")
	file := a.upload(t, ada, acme, general.Id, "plan.txt", []byte("the plan"))
	a.sayWith(t, ada, acme, general.Id, "<@"+inAcme.Id.String()+"> it is here, see <#"+random.Id.String()+">", file.Id)
	answered := a.reply(t, ada, acme, general.Id, mine.Id, "found the release plan in the archive")
	secret := a.say(t, ada, acme, private.Id, "we release on friday")
	a.say(t, ada, acme, direct.Id, "lunch?")
	a.say(t, ada, acme, quiet.Id, "noise")
	// What was answered to a deleted message is still there; a thread in a muted channel is not among what is unread.
	gone := a.say(t, bob, acme, old.Id, "never mind")
	late := a.reply(t, ada, acme, old.Id, gone.Id, "too late, I answered")
	if got := a.call(t, bob, http.MethodDelete, messagePath(acme, old.Id, gone.Id), nil); got.status >= 300 {
		t.Fatalf("delete: %d %s", got.status, got.body)
	}
	hushed := a.say(t, bob, acme, quiet.Id, "is anybody here?")
	a.reply(t, ada, acme, quiet.Id, hushed.Id, "nobody")
	a.leveled(t, bob, acme, quiet.Id, "muted")
	a.reactWith(t, bob, acme, general.Id, mine.Id, "👍")
	a.say(t, bob, beta, a.mainChannel(t, bob, beta).Id, "release plan of beta")

	tokens := a.connected(t, bob, false, acme)
	for _, revision := range revisions {
		t.Run(revision, func(t *testing.T) {
			assistant := a.application(t, tokens.AccessToken, revision)

			spaces := ask[spacesAnswer](t, assistant, "list_spaces", nil).Spaces
			if len(spaces) != 1 || spaces[0].ID != acme.Id.String() || spaces[0].Name != "Acme" || spaces[0].Role != "admin" ||
				spaces[0].MemberID != inAcme.Id.String() || spaces[0].URL != a.origin+"/s/acme" {
				t.Errorf("spaces %+v", spaces)
			}

			own := ask[conversationsAnswer](t, assistant, "list_conversations", nil)
			found := map[string]readConversation{}
			for _, conversation := range own.Conversations {
				found[conversation.Name] = conversation
			}
			if !slices.Equal(slices.Sorted(maps.Keys(found)), []string{"Ada", "general", "old", "plans", "quiet", "you"}) {
				t.Errorf("own conversations %v", found)
			}
			if at := found["general"]; !at.Joined || at.Kind != "public" || at.Mentions != 1 || at.URL != a.origin+"/s/acme/c/"+general.Id.String() {
				t.Errorf("general %+v", at)
			}
			if at := found["Ada"]; at.Kind != "dm" || at.ID != direct.Id.String() || !found["quiet"].Muted {
				t.Errorf("the direct message %+v, the muted channel %+v", at, found["quiet"])
			}
			if got := ask[conversationsAnswer](t, assistant, "list_conversations", object{"query": "PLA"}).Conversations; len(got) != 1 || got[0].Name != "plans" {
				t.Errorf("by name %+v", got)
			}
			public := ask[conversationsAnswer](t, assistant, "list_conversations", object{"publicChannels": true, "space": acme.Id.String()}).Conversations
			if len(public) != 2 || public[0].Name != "general" || public[1].Name != "random" || public[1].Joined {
				t.Errorf("public channels %+v", public)
			}

			unread := ask[unreadAnswer](t, assistant, "list_unread", nil)
			if len(unread.Spaces) != 1 || unread.More {
				t.Fatalf("unread %+v", unread)
			}
			var waiting []string
			for _, conversation := range unread.Spaces[0].Conversations {
				waiting = append(waiting, conversation.Name)
			}
			if slices.Sort(waiting[1:]); !slices.Equal(waiting, []string{"general", "Ada", "plans"}) {
				t.Errorf("unread conversations %v; the mention comes first, the muted one not at all", waiting)
			}
			threads := unread.Spaces[0].Threads
			if len(threads) != 2 || threads[0].Message.ID != gone.Id.String() || !threads[0].Message.Deleted || threads[0].Message.Text != "" ||
				threads[1].Conversation.Name != "general" || threads[1].Message.ID != mine.Id.String() || threads[1].Unread != 1 {
				t.Errorf("unread threads %+v", threads)
			}

			// From the unread list to the messages, as a model goes.
			first := unread.Spaces[0].Conversations[0]
			page := ask[messagesAnswer](t, assistant, "read_messages", object{"conversation": first.ID, "newerThan": first.ReadUpTo})
			if len(page.Messages) != 1 || page.Messages[0].Text != "@Bob it is here, see #random" || page.Messages[0].Author.Name != "Ada" ||
				page.Messages[0].Mentions[0] != (reference{inAcme.Id.String(), "Bob"}) || !page.HasOlder || page.HasNewer ||
				len(page.Messages[0].Files) != 1 || page.Messages[0].Files[0].Name != "plan.txt" || !strings.HasPrefix(page.Messages[0].Files[0].Type, "text/plain") {
				t.Errorf("new messages %+v", page)
			}
			all := ask[messagesAnswer](t, assistant, "read_messages", object{"conversation": first.URL})
			if len(all.Messages) != 2 || all.Messages[0].Replies != 1 || len(all.Messages[0].Reactions) != 1 || !all.Messages[0].Reactions[0].Own || all.HasOlder || all.HasNewer {
				t.Errorf("the whole channel %+v", all)
			}
			if got := ask[messagesAnswer](t, assistant, "read_messages", object{"conversation": secret.Permalink}); !slices.Equal(texts(got.Messages), []string{"we release on friday"}) || got.Conversation.Kind != "private" {
				t.Errorf("a private channel through the link to a message %+v", got)
			}

			for what, arguments := range map[string]object{
				"by its ID":              {"message": mine.Id.String(), "conversation": general.Id.String()},
				"by its link":            {"message": mine.Permalink},
				"by the link of a reply": {"message": answered.Permalink},
			} {
				got := ask[messagesAnswer](t, assistant, "read_thread", arguments)
				if got.Message.ID != mine.Id.String() || !slices.Equal(texts(got.Replies), []string{"found the release plan in the archive"}) ||
					got.Replies[0].ReplyTo != mine.Id.String() || got.HasOlder || got.HasNewer {
					t.Errorf("the thread %s: %+v", what, got)
				}
			}

			for what, link := range map[string]string{"the deleted message": gone.Permalink, "the reply to it": late.Permalink} {
				got := ask[messagesAnswer](t, assistant, "read_thread", object{"message": link})
				if !got.Message.Deleted || got.Message.Text != "" || !slices.Equal(texts(got.Replies), []string{"too late, I answered"}) {
					t.Errorf("the thread by the link to %s: %+v", what, got)
				}
				around := ask[messagesAnswer](t, assistant, "read_messages", object{"conversation": link})
				if len(around.Messages) != 1 || around.Messages[0].ID != gone.Id.String() || !around.Messages[0].Deleted || around.Messages[0].Text != "" {
					t.Errorf("the channel by the link to %s: %+v", what, around)
				}
			}

			hits := ask[searchAnswer](t, assistant, "search_messages", object{"query": "release plan"}).Hits
			if len(hits) != 2 || hits[0].Message.ID != answered.Id.String() || hits[1].Message.ID != mine.Id.String() || hits[0].Conversation.Name != "general" {
				t.Errorf("hits %+v", hits)
			}
			narrowed := ask[searchAnswer](t, assistant, "search_messages", object{
				"query": "release", "author": adaID.String(), "conversation": private.Id.String(), "since": "2020-01-01", "until": "2100-01-01T00:00:00Z",
			}).Hits
			if len(narrowed) != 1 || narrowed[0].Message.ID != secret.Id.String() || narrowed[0].Conversation.Name != "plans" {
				t.Errorf("a narrowed search %+v", narrowed)
			}

			answer, _ := assistant.use(t, "find_members", object{"query": "AD"})
			if members := ask[membersAnswer](t, assistant, "find_members", object{"query": "AD"}).Members; len(members) != 1 || members[0].Name != "Ada" ||
				members[0].Role != "owner" || members[0].ID != adaID.String() || strings.Contains(answer, "@") {
				t.Errorf("members %s", answer)
			}
			if members := ask[membersAnswer](t, assistant, "find_members", nil).Members; len(members) != 3 {
				t.Errorf("everybody: %+v", members)
			}
			if assistant.pods.sent.Load() < 10 {
				t.Errorf("only %d requests; the pods did not take turns", assistant.pods.sent.Load())
			}
		})
	}
}

// Going back and forth through a history: the positions of an answer lead to the next one, without gaps.
func TestAnApplicationReadsInPages(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	channel := a.channel(t, ada, acme, "long", nil)
	var sent []openapi.Message
	for i := range 12 {
		sent = append(sent, a.say(t, ada, acme, channel.Id, "message "+string(rune('a'+i))))
	}
	for i := range 6 {
		a.reply(t, ada, acme, channel.Id, sent[0].Id, "reply "+string(rune('a'+i)))
	}
	assistant := a.application(t, a.connected(t, ada, false, acme).AccessToken, "")
	positions := func(messages []readMessage) (first, last int64) {
		t.Helper()
		if len(messages) == 0 {
			t.Fatal("an empty page")
		}
		return messages[0].Position, messages[len(messages)-1].Position
	}
	for what, test := range map[string]struct {
		arguments    object
		first, last  int64
		older, newer bool
	}{
		"the newest":       {object{}, 8, 12, true, false},
		"before them":      {object{"olderThan": 8}, 3, 7, true, true},
		"the first ones":   {object{"olderThan": 3}, 1, 2, false, true},
		"from the start":   {object{"newerThan": 0}, 1, 5, false, true},
		"after a position": {object{"newerThan": 9}, 10, 12, true, false},
		"around a message": {object{"conversation": sent[5].Permalink}, 4, 8, true, true},
	} {
		arguments := object{"conversation": channel.Id.String(), "limit": 5}
		maps.Copy(arguments, test.arguments)
		page := ask[messagesAnswer](t, assistant, "read_messages", arguments)
		if first, last := positions(page.Messages); first != test.first || last != test.last || page.HasOlder != test.older || page.HasNewer != test.newer {
			t.Errorf("%s: %d to %d, older %v, newer %v", what, first, last, page.HasOlder, page.HasNewer)
		}
	}
	thread := ask[messagesAnswer](t, assistant, "read_thread", object{"message": sent[0].Permalink, "limit": 4})
	if first, last := positions(thread.Replies); first != 3 || last != 6 || !thread.HasOlder || thread.HasNewer {
		t.Errorf("the newest replies: %d to %d, older %v, newer %v", first, last, thread.HasOlder, thread.HasNewer)
	}
	if page := ask[messagesAnswer](t, assistant, "read_messages", object{"conversation": channel.Id.String(), "newerThan": 12}); page.Messages == nil || len(page.Messages) != 0 || page.HasNewer {
		t.Errorf("after the last one: %+v", page)
	}

	// What does not fit in one answer stays for the next one.
	heavy := a.channel(t, ada, acme, "heavy", nil)
	for range 8 {
		a.say(t, ada, acme, heavy.Id, strings.Repeat("x", 9000))
	}
	page := ask[messagesAnswer](t, assistant, "read_messages", object{"conversation": heavy.Id.String()})
	if first, last := positions(page.Messages); first != 3 || last != 8 || !page.HasOlder {
		t.Errorf("long messages: %d to %d, older %v", first, last, page.HasOlder)
	}
	hits := ask[searchAnswer](t, assistant, "search_messages", object{"query": strings.Repeat("x", 100)})
	for _, hit := range hits.Hits {
		if len(hit.Message.Text) > 1000 || !hit.Message.Truncated {
			t.Errorf("a hit shows %d characters", len(hit.Message.Text))
		}
	}
}

// The isolation test of the issue, for every tool: a Space the person did not choose, one they are no member of, a
// private channel and a direct message they do not belong to. Each answers as what does not exist, and says nothing.
func TestAnApplicationReachesNothingElse(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, mia, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "mia"), a.person(t, "eve")
	acme, beta, other := a.space(t, ada, "acme"), a.space(t, ada, "beta"), a.space(t, eve, "other")
	for _, space := range []openapi.Space{acme, beta, other} {
		a.openToApps(t, space, true)
	}
	a.join(t, ada, acme, bob, "admin")
	a.join(t, ada, beta, bob, "owner")
	inAcme := a.join(t, ada, acme, mia, "member")

	type hidden struct {
		space   openapi.Space
		channel openapi.Conversation
		message openapi.Message
	}
	hide := func(who *person, space openapi.Space, channel openapi.Conversation) hidden {
		t.Helper()
		return hidden{space, channel, a.say(t, who, space, channel.Id, "hush in "+space.Slug)}
	}
	private := a.channel(t, ada, acme, "hidden", object{"private": true})
	a.addTo(t, ada, acme, private.Id, inAcme.Id)
	places := map[string]hidden{
		"a Space not chosen":           hide(ada, beta, a.mainChannel(t, ada, beta)),
		"a Space of others":            hide(eve, other, a.mainChannel(t, eve, other)),
		"a private channel of others":  hide(ada, acme, private),
		"a direct message of others":   hide(ada, acme, a.direct(t, ada, acme, inAcme.Id)),
		"a public channel not entered": hide(ada, acme, a.channel(t, ada, acme, "open", nil)),
	}
	eveInOther := other.Membership.MemberId.String()
	assistant := a.application(t, a.connected(t, bob, true, acme).AccessToken, "")
	before := a.fingerprint(t)
	covered := map[string]bool{}
	for what, at := range places {
		elsewhere := at.space.Id != acme.Id
		public := !elsewhere && at.channel.Kind == openapi.Public
		inside := []string{at.space.Id.String(), at.space.Slug, a.origin + "/s/" + at.space.Slug}
		for tool := range mcpserver.Tools() {
			var asked []object
			switch tool {
			case "list_spaces":
				asked = []object{{}}
			case "list_conversations", "list_unread", "find_members":
				if !elsewhere {
					// The tool names no place; what it lists is checked below.
					asked = []object{{}}
					break
				}
				for _, space := range inside {
					asked = append(asked, object{"space": space})
				}
				if tool == "list_conversations" {
					asked = append(asked, object{"space": at.space.Slug, "publicChannels": true})
				}
			case "read_messages":
				asked = []object{
					{"space": at.space.Slug, "conversation": at.channel.Id.String()}, {"conversation": at.message.Permalink},
					// The ID alone, in the Space the application does reach.
					{"conversation": at.channel.Id.String()},
				}
			case "read_thread":
				asked = []object{
					{"space": at.space.Slug, "conversation": at.channel.Id.String(), "message": at.message.Id.String()}, {"message": at.message.Permalink},
					{"conversation": at.channel.Id.String(), "message": at.message.Id.String()},
				}
			case "search_messages":
				asked = []object{{"query": "hush"}, {"query": "hush", "conversation": at.message.Permalink}}
				if elsewhere {
					asked = append(asked, object{"query": "hush", "space": at.space.Slug})
				}
			case "send_message", "schedule_message":
				asked = []object{
					{"space": at.space.Slug, "conversation": at.channel.Id.String()}, {"replyTo": at.message.Permalink},
					{"conversation": at.channel.Id.String()}, {"conversation": at.channel.Id.String(), "replyTo": at.message.Id.String()},
				}
				for _, arguments := range asked {
					arguments["text"], arguments["clientId"] = "hello", uuid.NewString()
					if tool == "schedule_message" {
						arguments["sendAt"] = time.Now().Add(time.Hour).Format(time.RFC3339)
					}
				}
			case "edit_message", "add_reaction", "remove_reaction":
				asked = []object{
					{"message": at.message.Permalink}, {"conversation": at.channel.Id.String(), "message": at.message.Id.String()},
				}
				for _, arguments := range asked {
					if tool == "edit_message" {
						arguments["text"] = "changed"
					} else {
						arguments["emoji"] = "👍"
					}
				}
			case "open_direct_message":
				// It names members, not a place: those of another Space are nobody here, and their Space is not there.
				if elsewhere {
					asked = []object{{"space": at.space.Slug, "members": []string{eveInOther}}}
				}
				if answer, code := assistant.use(t, tool, object{"members": []string{eveInOther}}); code != "invalid_request" {
					t.Errorf("%s with a member of another Space: %s", tool, answer)
				}
			default:
				t.Fatalf("%s: this test does not know what the tool reaches", tool)
			}
			covered[tool] = true
			for _, arguments := range asked {
				answer, code := assistant.use(t, tool, arguments)
				if strings.Contains(answer, "hush") || strings.Contains(answer, at.message.Id.String()) || (!public && strings.Contains(answer, at.channel.Id.String())) ||
					(elsewhere && strings.Contains(answer, at.space.Id.String())) {
					t.Errorf("%s on %s %v tells %s", tool, what, arguments, answer)
				}
				want := "not_found"
				switch {
				case public && arguments["query"] == nil && tool != "list_spaces":
					// The channel is in the directory, its messages are for whoever joins it.
					want = "forbidden"
				case public && arguments["conversation"] != nil:
					want = "forbidden"
				}
				if named := arguments["space"] != nil || arguments["conversation"] != nil || arguments["message"] != nil || arguments["replyTo"] != nil; named && code != want {
					t.Errorf("%s on %s %v: %s, want %s", tool, what, arguments, answer, want)
				} else if !named && code != "" {
					t.Errorf("%s %v: %s", tool, arguments, answer)
				}
			}
		}
	}
	if len(covered) != len(mcpserver.Tools()) {
		t.Errorf("covered %v", covered)
	}
	if after := a.fingerprint(t); after != before {
		t.Error("something changed in the database")
	}
}

// Whatever takes the access away counts with the next request, not when the token runs out.
func TestTheAccessOfAnApplicationEndsWithTheNextRequest(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	member := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	mine := a.say(t, bob, acme, general.Id, "mine")
	hush := a.say(t, ada, acme, general.Id, "hush")
	assistant := a.application(t, a.connected(t, bob, true, acme).AccessToken, "")
	every := map[string]object{
		"send_message":        {"conversation": general.Id.String(), "space": "acme", "text": "hello", "clientId": uuid.NewString()},
		"schedule_message":    {"replyTo": hush.Permalink, "text": "hello", "clientId": uuid.NewString(), "sendAt": time.Now().Add(time.Hour).Format(time.RFC3339)},
		"edit_message":        {"message": mine.Permalink, "text": "mine, better"},
		"add_reaction":        {"message": hush.Permalink, "emoji": "👍"},
		"remove_reaction":     {"message": hush.Permalink, "emoji": "👍"},
		"open_direct_message": {"space": "acme", "members": []string{acme.Membership.MemberId.String()}},
		"list_conversations":  {"space": "acme"}, "list_unread": {"space": "acme"}, "find_members": {"space": "acme"},
		"read_messages": {"conversation": general.Id.String(), "space": "acme"}, "search_messages": {"query": "hush", "space": "acme"},
		"read_thread": {"message": a.history(t, ada, acme, general.Id, "")[0].Permalink},
	}
	reaches := func(what string, want bool) {
		t.Helper()
		if spaces := ask[spacesAnswer](t, assistant, "list_spaces", nil).Spaces; (len(spaces) == 1) != want {
			t.Errorf("%s: %d Spaces", what, len(spaces))
		}
		if unread := ask[unreadAnswer](t, assistant, "list_unread", nil).Spaces; (len(unread) == 1) != want {
			t.Errorf("%s: something unread in %d Spaces", what, len(unread))
		}
		for tool, arguments := range every {
			if answer, code := assistant.use(t, tool, arguments); (code == "") != want || (!want && code != "not_found") {
				t.Errorf("%s: %s answers %s", what, tool, answer)
			}
		}
	}
	setting := func(open bool) {
		t.Helper()
		current := into[openapi.Space](t, a.call(t, ada, http.MethodGet, spacePath(acme), nil), http.StatusOK)
		body := object{"settings": object{"membersMayConnectApps": open}}
		if got := a.call(t, ada, http.MethodPatch, spacePath(acme), body, ifMatch(current.Etag)); got.status != http.StatusOK {
			t.Fatalf("setting: %d %s", got.status, got.body)
		}
	}
	reaches("at first", true)
	setting(false)
	reaches("while the Space is closed", false)
	setting(true)
	reaches("when it is open again", true)

	a.setStatus(t, ada, acme, member.Id, "deactivated")
	reaches("while the member is deactivated", false)
	a.setStatus(t, ada, acme, member.Id, "active")
	reaches("when they are back", true)

	a.sql(t, "update memberships set role = 'guest' where id = $1", member.Id)
	reaches("as a guest", false)
	a.sql(t, "update memberships set role = 'member' where id = $1", member.Id)

	a.sql(t, "update spaces set deleted_at = now(), purge_at = now() + interval '30 days' where id = $1", acme.Id)
	reaches("while the Space is deleted", false)
	a.sql(t, "update spaces set deleted_at = null, purge_at = null where id = $1", acme.Id)
	reaches("when it is restored", true)

	a.sql(t, suspendInTheDatabase, acme.Id)
	reaches("while the Space is suspended", false)
	a.sql(t, openInTheDatabase, acme.Id)
	reaches("when it is no longer suspended", true)

	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/members/", member.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: %d %s", got.status, got.body)
	}
	reaches("once removed", false)
	a.join(t, ada, acme, bob, "member")
	reaches("after coming back", false)

	const path = "/api/v1/account/connected-applications"
	connected := into[openapi.ConnectedApplicationList](t, a.call(t, bob, http.MethodGet, path, nil), http.StatusOK).Items
	if len(connected) != 1 || len(connected[0].Spaces) != 0 {
		t.Fatalf("connected: %+v", connected)
	}
	if got := a.call(t, bob, http.MethodDelete, path+"/"+connected[0].Id.String(), nil); got.status != http.StatusNoContent {
		t.Fatalf("disconnect: %d %s", got.status, got.body)
	}
	if _, err := assistant.CallTool(t.Context(), &mcp.CallToolParams{Name: "list_spaces"}); err == nil {
		t.Error("the connection answers after its end")
	}
}

// Only the access token of a connection opens the endpoint, and nothing next to it.
func TestTheEndpointTakesOnlyTheTokenOfAConnection(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	bot := a.bot(t, ada, acme, "Deploy")
	ofBot := a.token(t, ada, acme, bot.Id, allScopes...).Secret
	tokens, late := a.connected(t, ada, true, acme), a.connected(t, ada, true, acme)
	call := func(client *http.Client, header map[string]string) answer {
		t.Helper()
		all := map[string]string{"Content-Type": "application/json", "Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
		maps.Copy(all, header)
		return a.request(t, client, http.MethodPost, "/mcp", all, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_spaces","arguments":{}}}`))
	}
	a.sql(t, "update app_connection_tokens set expires_at = now() where connection_id = (select connection_id from app_connection_tokens order by created_at desc, connection_id desc limit 1) and kind = 'access'")
	for what, test := range map[string]struct {
		client *http.Client
		token  string
		status int
		code   string
	}{
		"the access token":              {a.script(), tokens.AccessToken, http.StatusOK, ""},
		"the refresh token":             {a.script(), tokens.RefreshToken, http.StatusUnauthorized, "unauthenticated"},
		"a token that ran out":          {a.script(), late.AccessToken, http.StatusUnauthorized, "unauthenticated"},
		"the token of a bot":            {a.script(), ofBot, http.StatusUnauthorized, "unauthenticated"},
		"no token":                      {a.script(), "", http.StatusUnauthorized, "unauthenticated"},
		"a session":                     {ada.client, "", http.StatusUnauthorized, "unauthenticated"},
		"a session and an access token": {ada.client, tokens.AccessToken, http.StatusBadRequest, "invalid_request"},
	} {
		header := map[string]string{}
		if test.token != "" {
			header["Authorization"] = "Bearer " + test.token
		}
		got := call(test.client, header)
		if got.status != test.status || (test.code != "" && !got.failed(t, test.status, test.code)) {
			t.Errorf("%s: %d %s", what, got.status, got.body)
		}
		if challenged := strings.Contains(got.header.Get("WWW-Authenticate"), a.origin+"/.well-known/oauth-protected-resource/mcp"); challenged != (test.status == http.StatusUnauthorized) {
			t.Errorf("%s: WWW-Authenticate %q", what, got.header.Get("WWW-Authenticate"))
		}
		if got.header.Get("Cache-Control") != "no-store" || got.header.Get("Set-Cookie") != "" {
			t.Errorf("%s: headers %v", what, got.header)
		}
	}
}

// A connection holds on while it is used, up to its last day, and says at most once an hour that it was.
func TestTheUseOfAConnectionIsNoted(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	assistant := a.application(t, a.connected(t, ada, false, acme).AccessToken, "")
	const hour = "select count(*) from app_connections where last_used_at = date_trunc('hour', now()) and "
	if n := a.count(t, hour+"expires_at between now() + interval '29 days 23 hours' and now() + interval '30 days'"); n != 1 {
		t.Error("the first use was not noted, or not until when the connection holds")
	}
	a.sql(t, "update app_connections set last_used_at = last_used_at - interval '1 hour', expires_at = now() + interval '1 day', created_at = now() - interval '70 days'")
	ask[spacesAnswer](t, assistant, "list_spaces", nil)
	if n := a.count(t, hour+"expires_at between now() + interval '19 days 23 hours' and now() + interval '20 days 1 hour'"); n != 1 {
		t.Error("a connection of 70 days holds for longer or shorter than 20 more")
	}
	a.sql(t, "update app_connections set expires_at = now() + interval '1 day'")
	ask[spacesAnswer](t, assistant, "list_spaces", nil)
	if n := a.count(t, hour+"expires_at < now() + interval '1 day'"); n != 1 {
		t.Error("a second use in the hour was noted")
	}
}

// The frequent actions of an application count in buckets of its connection, at half the burst of the person
// (docs/specification.md 5.7).
func TestAnApplicationIsBrakedApartFromThePerson(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	first := a.application(t, a.connected(t, ada, false, acme).AccessToken, "")
	second := a.application(t, a.connected(t, ada, false, acme).AccessToken, "")
	a.limits.Set.Store(ratelimit.NewSet(ratelimit.Rules{ratelimit.Search: {Burst: 4, Every: time.Hour}}, nil))
	search := object{"query": "anything"}
	for range 2 {
		if answer, code := first.use(t, "search_messages", search); code != "" {
			t.Fatalf("within the burst: %s", answer)
		}
	}
	if answer, code := first.use(t, "search_messages", search); code != "rate_limited" || !strings.Contains(answer, `"retryAfterSeconds":`) {
		t.Errorf("beyond half the burst: %s", answer)
	}
	if answer, code := second.use(t, "search_messages", search); code != "" {
		t.Errorf("another connection: %s", answer)
	}
	if got := a.search(t, ada, acme, "?query=anything"); got.status != http.StatusOK {
		t.Errorf("the person: %d %s", got.status, got.body)
	}
}
