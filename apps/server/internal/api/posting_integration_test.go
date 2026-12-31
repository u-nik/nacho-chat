//go:build integration

package api_test

import (
	"bytes"
	"encoding/json"
	"maps"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// Who may post in a channel in which only certain people may (docs/specification.md 3.5). Who may restrict one and name
// people has its tests in internal/chat; here every way the server offers to write goes through the rule.

func posterPath(space openapi.Space, conversation, member uuid.UUID) string {
	return conversationMemberPath(space, conversation, member) + "/posting"
}

// restrict lets only certain people post in a channel, and with threads closes its threads to everybody else as well.
func (a *app) restrict(t *testing.T, who *person, space openapi.Space, channel uuid.UUID, posting, threads bool) openapi.Conversation {
	t.Helper()
	changed := a.patchChannel(t, who, space, a.conversation(t, who, space, channel), object{"postingRestricted": posting, "repliesRestricted": threads})
	return into[openapi.Conversation](t, changed, http.StatusOK)
}

// name names a member among those who may post in a channel.
func (a *app) name(t *testing.T, who *person, space openapi.Space, channel, member uuid.UUID) {
	t.Helper()
	named := into[openapi.ConversationMember](t, a.call(t, who, http.MethodPut, posterPath(space, channel, member), nil), http.StatusOK)
	if named.Member.Id != member || named.NamedPoster == nil || !*named.NamedPoster {
		t.Fatalf("named: %+v", named)
	}
}

// actor is somebody who writes in the table below: a person in a browser or a bot with its token.
type actor struct {
	name  string
	posts bool
	bot   bool
	call  func(method, path string, body any, header ...map[string]string) answer
}

func TestOnlyWhoeverMayPostWritesInARestrictedChannelByAnyWay(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, abe, mia, nora := a.person(t, "ada"), a.person(t, "abe"), a.person(t, "mia"), a.person(t, "nora")
	gus, gwen := a.person(t, "gus"), a.person(t, "gwen")
	acme := a.space(t, ada, "acme")
	news := a.channel(t, ada, acme, "news", nil)
	for _, joining := range []struct {
		who  *person
		role string
	}{{abe, "admin"}, {mia, "member"}, {nora, "member"}} {
		a.addTo(t, ada, acme, news.Id, a.join(t, ada, acme, joining.who, joining.role).Id)
	}
	a.guest(t, ada, acme, gus, news.Id)
	guest := a.guest(t, ada, acme, gwen, news.Id)
	bot, named := a.bot(t, ada, acme, "Deploy"), a.bot(t, ada, acme, "Herald")
	for _, one := range []openapi.Bot{bot, named} {
		a.addTo(t, ada, acme, news.Id, one.Id)
	}
	norasMember := a.memberIn(t, nora, acme)
	for _, one := range []uuid.UUID{norasMember, guest.Id, named.Id} {
		a.name(t, ada, acme, news.Id, one)
	}
	receiver := a.commandReceiver(t, answers(`{"responseType":"in_channel","text":"answered"}`))
	a.customCommand(t, ada, acme, object{"name": "deploy", "url": receiver.url, "botId": bot.Id})

	browser := func(who *person, posts bool) actor {
		return actor{name: who.name, posts: posts, call: func(method, path string, body any, header ...map[string]string) answer {
			return a.call(t, who, method, path, body, header...)
		}}
	}
	script := func(one openapi.Bot, posts bool) actor {
		secret := a.token(t, ada, acme, one.Id, allScopes...).Secret
		return actor{name: "the bot " + one.Name, posts: posts, bot: true, call: func(method, path string, body any, header ...map[string]string) answer {
			all := map[string]string{"Authorization": "Bearer " + secret, "Content-Type": "application/json"}
			for _, given := range header {
				maps.Copy(all, given)
			}
			encoded, err := json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
			if body == nil {
				return a.request(t, a.script(), method, path, all, nil)
			}
			return a.request(t, a.script(), method, path, all, bytes.NewReader(encoded))
		}}
	}
	actors := []actor{
		browser(ada, true), browser(abe, true), browser(mia, false), browser(nora, true), browser(gus, false), browser(gwen, true),
		script(bot, false), script(named, true),
	}

	root := a.say(t, ada, acme, news.Id, "the news")
	elsewhere := a.say(t, ada, acme, a.mainChannel(t, ada, acme).Id, "from elsewhere")
	in := func(rest ...string) string { return conversationPath(acme, news.Id, rest...) }
	message := func(more object) object {
		body := object{"clientId": uuid.NewString(), "body": "a word"}
		maps.Copy(body, more)
		return body
	}
	link := object{"title": "Plan", "url": "https://plan.example.com"}
	// Each way prepares what it needs as the owner and returns the attempt.
	ways := []struct {
		name string
		// reply is a way that stays in a thread; person is one that is closed to tokens.
		reply, person bool
		attempt       func() func(by actor) answer
	}{
		{name: "a message", attempt: func() func(actor) answer {
			return func(by actor) answer { return by.call(http.MethodPost, in("/messages"), message(nil)) }
		}},
		{name: "/me", person: true, attempt: func() func(actor) answer {
			return func(by actor) answer {
				return by.call(http.MethodPost, in("/commands"), object{"clientId": uuid.NewString(), "text": "/me waves"})
			}
		}},
		{name: "a forwarded message", person: true, attempt: func() func(actor) answer {
			// From this channel, which everybody here reads; the guests see no other.
			said := a.say(t, ada, acme, news.Id, "to be forwarded")
			return func(by actor) answer {
				return by.call(http.MethodPost, in("/messages"), message(object{"forward": object{"messageId": said.Id}}))
			}
		}},
		{name: "a scheduled message", person: true, attempt: func() func(actor) answer {
			return func(by actor) answer {
				return by.call(http.MethodPost, in("/scheduled-messages"), message(object{"sendAt": time.Now().Add(time.Hour)}))
			}
		}},
		{name: "a call", person: true, attempt: func() func(actor) answer {
			a.sql(t, "update calls set ended_at = now() where ended_at is null")
			return func(by actor) answer { return by.call(http.MethodPost, in("/calls"), nil) }
		}},
		{name: "a reply that also goes to the channel", attempt: func() func(actor) answer {
			return func(by actor) answer {
				return by.call(http.MethodPost, in("/messages/", root.Id.String(), "/replies"), message(object{"alsoInConversation": true}))
			}
		}},
		{name: "a pin", attempt: func() func(actor) answer {
			said := a.say(t, ada, acme, news.Id, "to be pinned")
			return func(by actor) answer { return by.call(http.MethodPut, pinPath(acme, news.Id, said.Id), nil) }
		}},
		{name: "taking a pin away", attempt: func() func(actor) answer {
			said := a.say(t, ada, acme, news.Id, "pinned")
			into[openapi.Message](t, a.call(t, ada, http.MethodPut, pinPath(acme, news.Id, said.Id), nil), http.StatusOK)
			return func(by actor) answer { return by.call(http.MethodDelete, pinPath(acme, news.Id, said.Id), nil) }
		}},
		{name: "a link", attempt: func() func(actor) answer {
			a.sql(t, "delete from conversation_links")
			return func(by actor) answer { return by.call(http.MethodPost, in("/links"), link) }
		}},
		{name: "a change of a link", attempt: func() func(actor) answer {
			added := a.addLink(t, ada, acme, news.Id, link)
			return func(by actor) answer {
				return by.call(http.MethodPatch, linkPath(acme, news.Id, added.Id), object{"title": "Board"}, ifMatch(added.Etag))
			}
		}},
		{name: "moving a link", attempt: func() func(actor) answer {
			added := a.addLink(t, ada, acme, news.Id, link)
			return func(by actor) answer {
				return by.call(http.MethodPut, linkPath(acme, news.Id, added.Id, "/position"), object{"position": 0})
			}
		}},
		{name: "removing a link", attempt: func() func(actor) answer {
			added := a.addLink(t, ada, acme, news.Id, link)
			return func(by actor) answer { return by.call(http.MethodDelete, linkPath(acme, news.Id, added.Id), nil) }
		}},
		{name: "a reply", reply: true, attempt: func() func(actor) answer {
			return func(by actor) answer {
				return by.call(http.MethodPost, in("/messages/", root.Id.String(), "/replies"), message(nil))
			}
		}},
		{name: "/me in a thread", reply: true, person: true, attempt: func() func(actor) answer {
			return func(by actor) answer {
				return by.call(http.MethodPost, in("/commands"), object{"clientId": uuid.NewString(), "text": "/me nods", "threadRootId": root.Id})
			}
		}},
		{name: "a scheduled reply", reply: true, person: true, attempt: func() func(actor) answer {
			return func(by actor) answer {
				return by.call(http.MethodPost, in("/scheduled-messages"), message(object{"sendAt": time.Now().Add(time.Hour), "threadRootId": root.Id}))
			}
		}},
		{name: "a file", reply: true, attempt: func() func(actor) answer {
			return func(by actor) answer {
				return by.call(http.MethodPost, in("/files"), object{"name": "notes.txt", "size": 5})
			}
		}},
	}

	for _, state := range []struct {
		name             string
		posting, threads bool
	}{
		{"everybody may post", false, false},
		// Closed threads alone close nothing.
		{"everybody may post, whatever the threads say", false, true},
		{"only certain people may post", true, false},
		{"only certain people may post and reply", true, true},
	} {
		a.restrict(t, ada, acme, news.Id, state.posting, state.threads)
		for _, by := range actors {
			canPost := !state.posting || by.posts
			canReply := canPost || !state.threads
			shown := into[openapi.Conversation](t, by.call(http.MethodGet, in(), nil), http.StatusOK)
			if own := shown.Membership; own == nil || *own.CanPost != canPost || *own.CanReply != canReply || *shown.PostingRestricted != state.posting || *shown.RepliesRestricted != state.threads {
				t.Errorf("%s: %s sees %+v of the channel (%v, %v), want canPost %t and canReply %t", state.name, by.name, own, *shown.PostingRestricted, *shown.RepliesRestricted, canPost, canReply)
			}
			for _, way := range ways {
				if way.person && by.bot {
					continue
				}
				attempt := way.attempt()
				before := a.fingerprint(t)
				got := attempt(by)
				switch {
				case canPost || (way.reply && canReply):
					if got.status >= http.StatusBadRequest {
						t.Errorf("%s: %s by %s: status %d, body %q", state.name, way.name, by.name, got.status, got.body)
					}
				case !got.failed(t, http.StatusForbidden, "posting_restricted"):
					t.Errorf("%s: %s by %s: status %d, body %q, want posting_restricted", state.name, way.name, by.name, got.status, got.body)
				case a.fingerprint(t) != before:
					t.Errorf("%s: %s by %s is refused, but left something behind", state.name, way.name, by.name)
				}
			}
		}
	}

	// A command of the Space's own asks before its system is called, in the channel and in a thread.
	a.restrict(t, ada, acme, news.Id, true, false)
	deploy := func(who *person, thread any) answer {
		body := object{"clientId": uuid.NewString(), "text": "/deploy"}
		if thread != nil {
			body["threadRootId"] = thread
		}
		return a.call(t, who, http.MethodPost, in("/commands"), body)
	}
	called := len(receiver.received())
	if got := deploy(mia, nil); !got.failed(t, http.StatusForbidden, "posting_restricted") || len(receiver.received()) != called {
		t.Errorf("a command by a member: status %d, body %q, calls %d", got.status, got.body, len(receiver.received())-called)
	}
	for _, got := range []answer{deploy(nora, nil), deploy(mia, root.Id)} {
		if got.status != http.StatusOK {
			t.Errorf("a command by whoever may write there: status %d, body %q", got.status, got.body)
		}
	}

	// Whatever is no post stays open to everybody in the channel.
	call := a.startCall(t, ada, acme, news.Id)
	a.restrict(t, ada, acme, news.Id, false, false)
	mine, gone := a.say(t, mia, acme, news.Id, "mine"), a.say(t, mia, acme, news.Id, "mine too")
	a.restrict(t, ada, acme, news.Id, true, true)
	asking := into[openapi.Message](t, a.call(t, ada, http.MethodPost, in("/messages"),
		object{"clientId": uuid.NewString(), "body": "please confirm", "acknowledgementRequested": true}), http.StatusCreated)
	for name, got := range map[string]answer{
		"read":               a.call(t, mia, http.MethodGet, in("/messages"), nil),
		"react":              a.call(t, mia, http.MethodPut, messagePath(acme, news.Id, root.Id)+"/reactions/%F0%9F%91%8D", nil),
		"take back":          a.call(t, mia, http.MethodDelete, messagePath(acme, news.Id, root.Id)+"/reactions/%F0%9F%91%8D", nil),
		"acknowledge":        a.call(t, mia, http.MethodPut, messagePath(acme, news.Id, asking.Id)+"/acknowledgement", nil),
		"follow a thread":    a.call(t, mia, http.MethodPut, threadPath(acme, news.Id, root.Id, "/subscription"), nil),
		"edit their own":     a.call(t, mia, http.MethodPatch, messagePath(acme, news.Id, mine.Id), object{"body": "still mine"}),
		"delete their own":   a.call(t, mia, http.MethodDelete, messagePath(acme, news.Id, gone.Id), nil),
		"join the call":      a.callToken(t, mia, acme, news.Id, call.Id),
		"find the call":      a.call(t, mia, http.MethodPost, in("/calls"), nil),
		"save for later":     a.call(t, mia, http.MethodPut, spacePath(acme, "/saved-messages/", root.Id.String()), object{}),
		"forward it onwards": a.tryForward(t, mia, acme, elsewhere.ConversationId, root.Id, ""),
	} {
		if got.status >= http.StatusBadRequest {
			t.Errorf("a member cannot %s in a channel where others post: status %d, body %q", name, got.status, got.body)
		}
	}
}

// memberIn returns the member ID of who in a space.
func (a *app) memberIn(t *testing.T, who *person, space openapi.Space) uuid.UUID {
	t.Helper()
	return into[openapi.Space](t, a.call(t, who, http.MethodGet, spacePath(space), nil), http.StatusOK).Membership.MemberId
}

// A scheduled message goes out by the rule as it stands at its time, and says why it did not.
func TestAScheduledMessageFailsWhereItsAuthorMayNoLongerPost(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, nora := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "nora")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	named := a.join(t, ada, acme, nora, "member")
	general := a.mainChannel(t, ada, acme)
	root := a.say(t, ada, acme, general.Id, "questions?")
	message := a.schedule(t, mia, acme, general.Id, object{"body": "too late"})
	a.schedule(t, mia, acme, general.Id, object{"body": "a question", "threadRootId": root.Id})
	a.schedule(t, nora, acme, general.Id, object{"body": "in time"})
	a.restrict(t, ada, acme, general.Id, true, false)
	a.name(t, ada, acme, general.Id, named.Id)

	a.due(t)
	a.startWorker(t)
	eventually(t, "the scheduled messages to be through", func() bool {
		left := a.scheduledOf(t, mia, acme)
		return len(left) == 1 && left[0].State == "failed" && len(a.scheduledOf(t, nora, acme)) == 0
	})
	left := a.scheduledOf(t, mia, acme)[0]
	if left.Id != message.Id || left.Failure == nil || *left.Failure != openapi.ScheduledMessageFailurePostingRestricted {
		t.Errorf("what is left: %+v", left)
	}
	if got := a.last(t, ada, acme, general.Id); got.Body != "in time" {
		t.Errorf("the last message of the channel: %q", got.Body)
	}
	if got := a.replies(t, ada, acme, general.Id, root.Id, ""); len(got) != 1 || got[0].Body != "a question" {
		t.Errorf("replies: %+v", got)
	}

	// With another time it goes out once the channel is open again.
	a.restrict(t, ada, acme, general.Id, false, false)
	again := a.call(t, mia, http.MethodPatch, scheduledPath(acme, "/", left.Id.String()), object{"sendAt": time.Now()}, ifMatch(left.Etag))
	into[openapi.ScheduledMessage](t, again, http.StatusOK)
	eventually(t, "the message to go out", func() bool { return a.last(t, ada, acme, general.Id).Body == "too late" })
}

// A connected application acts as the person: where they may not post, neither may it.
func TestAnApplicationPostsWhereThePersonMay(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, nora := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "nora")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	a.join(t, ada, acme, mia, "member")
	named := a.join(t, ada, acme, nora, "member")
	general := a.mainChannel(t, ada, acme)
	root := a.say(t, ada, acme, general.Id, "the news")
	a.name(t, ada, acme, general.Id, named.Id)
	mias := a.application(t, a.connected(t, mia, true, acme).AccessToken, "")
	noras := a.application(t, a.connected(t, nora, true, acme).AccessToken, "")
	tell := func(by *application, more object) string {
		arguments := object{"conversation": general.Id.String(), "text": "from the assistant", "clientId": uuid.NewString()}
		maps.Copy(arguments, more)
		tool := "send_message"
		if more["sendAt"] != nil {
			tool = "schedule_message"
		}
		_, code := by.use(t, tool, arguments)
		return code
	}
	later := object{"sendAt": time.Now().Add(time.Hour).UTC().Format(time.RFC3339)}
	reply := object{"replyTo": root.Id.String()}
	for _, tc := range []struct {
		name             string
		posting, threads bool
		by               *application
		message, reply   string
		mayWrite         string
	}{
		{"open", false, false, mias, "", "", ""},
		{"posting restricted, a member", true, false, mias, "posting_restricted", "", "replies"},
		{"posting restricted, somebody named", true, false, noras, "", "", ""},
		{"all restricted, a member", true, true, mias, "posting_restricted", "posting_restricted", "nothing"},
		{"all restricted, somebody named", true, true, noras, "", "", ""},
	} {
		a.restrict(t, ada, acme, general.Id, tc.posting, tc.threads)
		if got := tell(tc.by, nil); got != tc.message {
			t.Errorf("%s: a message answers %q, want %q", tc.name, got, tc.message)
		}
		if got := tell(tc.by, later); got != tc.message {
			t.Errorf("%s: a scheduled message answers %q, want %q", tc.name, got, tc.message)
		}
		if got := tell(tc.by, reply); got != tc.reply {
			t.Errorf("%s: a reply answers %q, want %q", tc.name, got, tc.reply)
		}
		listed := ask[struct {
			Conversations []struct {
				ID       string `json:"id"`
				MayWrite string `json:"mayWrite"`
			} `json:"conversations"`
		}](t, tc.by, "list_conversations", object{"space": acme.Id.String()})
		if at := slices.IndexFunc(listed.Conversations, func(one struct {
			ID       string `json:"id"`
			MayWrite string `json:"mayWrite"`
		}) bool {
			return one.ID == general.Id.String()
		}); at < 0 || listed.Conversations[at].MayWrite != tc.mayWrite {
			t.Errorf("%s: the application learns %+v, want mayWrite %q", tc.name, listed.Conversations, tc.mayWrite)
		}
	}
}

// An incoming webhook posts in a restricted channel, whoever set it up before; from then on only whoever may post there
// creates one or takes a new address for it.
func TestAWebhookPostsInARestrictedChannelAndOnlyWhoeverMayPostSetsOneUp(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, nora := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "nora")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	named := a.join(t, ada, acme, nora, "member")
	into[openapi.Space](t, a.call(t, ada, http.MethodPatch, spacePath(acme), object{"settings": object{"membersMayManageBots": true}}, ifMatch(acme.Etag)), http.StatusOK)
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Deploy")
	before := a.webhook(t, mia, acme, general.Id, object{"botId": bot.Id})
	a.restrict(t, ada, acme, general.Id, true, true)
	a.name(t, ada, acme, general.Id, named.Id)

	a.postHook(t, before.Url, "deployed")
	if got := a.last(t, mia, acme, general.Id); got.Body != "deployed" {
		t.Errorf("the last message: %q", got.Body)
	}
	// Its bot is not named: whoever holds a token of it posts nothing, nor puts words into what the webhook posted.
	secret := a.token(t, mia, acme, bot.Id, allScopes...).Secret
	posted := a.last(t, ada, acme, general.Id)
	edit := func(message openapi.Message) answer {
		return a.asBot(t, secret, http.MethodPatch, messagePath(acme, general.Id, message.Id), object{"body": "by token"})
	}
	unchanged := a.fingerprint(t)
	for name, got := range map[string]answer{
		"posts":             a.botSays(t, secret, acme, general.Id, "by token"),
		"edits":             edit(posted),
		"removes a preview": a.asBot(t, secret, http.MethodDelete, messagePath(acme, general.Id, posted.Id)+"/previews/0", nil),
	} {
		if !got.failed(t, http.StatusForbidden, "posting_restricted") {
			t.Errorf("the bot of the webhook %s by its token: status %d, body %q", name, got.status, got.body)
		}
	}
	for name, got := range map[string]answer{
		"create":  a.call(t, mia, http.MethodPost, conversationPath(acme, general.Id, "/webhooks"), object{"bot": object{"name": "Planted"}}),
		"reissue": a.call(t, mia, http.MethodPost, webhookPath(acme, general.Id, before.Webhook.Id, "/addresses"), nil),
	} {
		if !got.failed(t, http.StatusForbidden, "posting_restricted") {
			t.Errorf("%s by a member: status %d, body %q", name, got.status, got.body)
		}
	}
	if a.fingerprint(t) != unchanged {
		t.Error("a refused webhook left something behind")
	}
	created := a.webhook(t, nora, acme, general.Id, object{"botId": bot.Id})
	a.postHook(t, created.Url, "by somebody named")
	reissued := into[openapi.CreatedIncomingWebhook](t, a.call(t, nora, http.MethodPost, webhookPath(acme, general.Id, before.Webhook.Id, "/addresses"), nil), http.StatusOK)
	a.postHook(t, reissued.Url, "with a new address")
	// Named, the bot edits again; so it does without its name what it wrote in a thread that is open to everybody.
	a.name(t, ada, acme, general.Id, bot.Id)
	into[openapi.Message](t, edit(posted), http.StatusOK)
	reply := into[openapi.Message](t, a.asBot(t, secret, http.MethodPost, messagePath(acme, general.Id, posted.Id)+"/replies",
		object{"clientId": uuid.NewString(), "body": "details"}), http.StatusCreated)
	if got := a.call(t, ada, http.MethodDelete, posterPath(acme, general.Id, bot.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("take the name back: status %d, body %q", got.status, got.body)
	}
	if got := edit(reply); !got.failed(t, http.StatusForbidden, "posting_restricted") {
		t.Errorf("the bot edits its reply in a closed thread: status %d, body %q", got.status, got.body)
	}
	a.restrict(t, ada, acme, general.Id, true, false)
	into[openapi.Message](t, edit(reply), http.StatusOK)
	// Whoever manages bots still switches one off.
	if got := a.call(t, mia, http.MethodPut, webhookPath(acme, general.Id, created.Webhook.Id, "/revocation"), nil); got.status != http.StatusOK {
		t.Errorf("revoke by a member: status %d, body %q", got.status, got.body)
	}
}

// A workflow posts in the restricted channel it is switched on in and in one its steps name, once somebody who may post
// there let it; into one that a variable holds only as its bot may.
func TestAWorkflowPostsInARestrictedChannelOnceSomebodyWhoMayPostLetsIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, nora := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "nora")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member")
	named := a.join(t, ada, acme, nora, "member")
	into[openapi.Space](t, a.call(t, ada, http.MethodPatch, spacePath(acme), object{"settings": object{"membersMayManageBots": true}}, ifMatch(acme.Etag)), http.StatusOK)
	news, lounge := a.channel(t, ada, acme, "news", nil), a.channel(t, ada, acme, "lounge", nil)
	for _, channel := range []uuid.UUID{news.Id, lounge.Id} {
		a.addTo(t, ada, acme, channel, miaMember.Id)
		a.addTo(t, ada, acme, channel, named.Id)
	}
	before := a.running(t, mia, acme, news.Id, "Standup", nil)
	a.restrict(t, ada, acme, news.Id, true, true)
	a.name(t, ada, acme, news.Id, named.Id)

	aimedAtNews := object{"steps": []object{sendStep("from the lounge", object{"kind": "channel", "conversationId": news.Id})}}
	draft := a.workflow(t, mia, acme, "Aim", aimedAtNews)
	other := a.workflow(t, mia, acme, "Other", nil)
	unchanged := a.fingerprint(t)
	for name, got := range map[string]answer{
		"start one":                   a.startRun(t, mia, acme, news.Id, before.Id),
		"switch another one on":       a.call(t, mia, http.MethodPut, workflowPath(acme, other.Id, "/channels/", news.Id.String()), nil),
		"publish one that aims there": a.call(t, mia, http.MethodPut, workflowPath(acme, draft.Id, "/publication"), nil),
		"change what it says": a.call(t, mia, http.MethodPut, workflowPath(acme, before.Id),
			saved(before, object{"steps": []object{sendStep("my words", nil)}}), ifMatch(before.Etag)),
	} {
		if !got.failed(t, http.StatusForbidden, "posting_restricted") {
			t.Errorf("%s as a member who may not post: status %d, body %q", name, got.status, got.body)
		}
	}
	if a.fingerprint(t) != unchanged {
		t.Error("a refused workflow left something behind")
	}
	// From here on runs run: a worker adds jobs of its own, which would look like something a refusal left behind.
	a.startWorker(t)
	// Switched on before the channel was restricted, it goes on; only whoever may post there starts it by hand.
	if run := a.ended(t, ada, acme, a.start(t, nora, acme, news.Id, before.Id)); run.State != "succeeded" {
		t.Errorf("a run in the channel: %+v", run)
	}
	if got := a.last(t, mia, acme, news.Id); got.Body != "Hello from Standup" {
		t.Errorf("the last message: %q", got.Body)
	}

	// Taking it out of use needs no right to post, bringing it back does.
	if got := a.call(t, mia, http.MethodDelete, workflowPath(acme, before.Id, "/publication"), nil); got.status != http.StatusNoContent {
		t.Errorf("unpublish by a member: status %d, body %q", got.status, got.body)
	}
	drafted := a.save(t, mia, acme, a.getWorkflow(t, mia, acme, before.Id), object{"steps": []object{sendStep("my words", nil)}})
	if got := a.call(t, mia, http.MethodPut, workflowPath(acme, drafted.Id, "/publication"), nil); !got.failed(t, http.StatusForbidden, "posting_restricted") {
		t.Errorf("publish by a member: status %d, body %q", got.status, got.body)
	}

	// Somebody named does all of it.
	a.activate(t, nora, acme, other.Id, news.Id)
	a.publish(t, nora, acme, draft.Id)
	a.activate(t, mia, acme, draft.Id, lounge.Id)
	if run := a.ended(t, ada, acme, a.start(t, mia, acme, lounge.Id, draft.Id)); run.State != "succeeded" {
		t.Errorf("a run that posts in the channel a step names: %+v", run)
	}
	if got := a.last(t, mia, acme, news.Id); got.Body != "from the lounge" {
		t.Errorf("the last message: %q", got.Body)
	}

	// The caller of an address chooses the channel of a variable, so nobody who may post there let it in.
	aimed := a.running(t, ada, acme, lounge.Id, "Relay", object{
		"trigger": fromHook(variable("where", "channel", true)),
		"steps":   []object{sendStep("wherever", object{"kind": "variable", "variable": "trigger.data.where"})},
	})
	address := into[openapi.WorkflowChannel](t, a.call(t, ada, http.MethodPost, workflowPath(acme, aimed.Id, "/channels/", lounge.Id.String(), "/addresses"), nil), http.StatusOK)
	a.addTo(t, ada, acme, news.Id, aimed.Bot.Id)
	started := func() openapi.WorkflowRunDetail {
		return a.hookRun(t, ada, acme, aimed.Id, a.callHook(t, *address.Url, object{"where": news.Id}))
	}
	if run := started(); run.Failure == nil || *run.Failure != openapi.WorkflowRunFailurePostingRestricted {
		t.Errorf("a run into a channel its bot may not post in: %+v", run)
	}
	a.name(t, ada, acme, news.Id, aimed.Bot.Id)
	if run := started(); run.State != "succeeded" {
		t.Errorf("a run into a channel its bot is named in: %+v", run)
	}
	if got := a.last(t, mia, acme, news.Id); got.Body != "wherever" {
		t.Errorf("the last message: %q", got.Body)
	}
}

// The routes of the names: who is named, who may post, and that nobody of another Space reaches them.
func TestTheRoutesOfWhoMayPost(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, eve := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	member := a.join(t, ada, acme, mia, "member")
	general, own := a.mainChannel(t, ada, acme), a.mainChannel(t, eve, globex)
	names := func(query string) string {
		list := into[openapi.ConversationMemberList](t, a.call(t, mia, http.MethodGet, conversationPath(acme, general.Id, "/members")+query, nil), http.StatusOK)
		var found []string
		for _, one := range list.Items {
			name := one.Member.Name
			if *one.NamedPoster {
				name += "*"
			}
			found = append(found, name)
		}
		return strings.Join(found, " ")
	}
	if got := names("?posters=true"); got != "Ada" {
		t.Errorf("who may post before anybody is named: %q", got)
	}
	a.name(t, ada, acme, general.Id, member.Id)
	if got := names("?posters=true"); got != "Ada Mia*" {
		t.Errorf("who may post: %q", got)
	}
	if got := names(""); got != "Ada Mia*" {
		t.Errorf("all members: %q", got)
	}

	before := a.fingerprint(t)
	for _, attempt := range []struct {
		method, path string
	}{
		{http.MethodPut, posterPath(acme, general.Id, member.Id)},
		{http.MethodDelete, posterPath(acme, general.Id, member.Id)},
		{http.MethodPut, posterPath(globex, general.Id, member.Id)},
		{http.MethodDelete, posterPath(globex, general.Id, member.Id)},
		{http.MethodPut, posterPath(globex, own.Id, member.Id)},
		{http.MethodDelete, posterPath(globex, own.Id, member.Id)},
		{http.MethodGet, conversationPath(acme, general.Id, "/members") + "?posters=true"},
	} {
		if got := a.call(t, eve, attempt.method, attempt.path, nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s %s from another space: status %d, body %q", attempt.method, attempt.path, got.status, got.body)
		}
	}
	if a.fingerprint(t) != before {
		t.Error("an attempt from another space changed something")
	}

	if got := a.call(t, mia, http.MethodDelete, posterPath(acme, general.Id, member.Id), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member takes a name back: status %d, body %q", got.status, got.body)
	}
	for range 2 {
		if got := a.call(t, ada, http.MethodDelete, posterPath(acme, general.Id, member.Id), nil); got.status != http.StatusNoContent {
			t.Errorf("take a name back: status %d, body %q", got.status, got.body)
		}
	}
	if got := names("?posters=true"); got != "Ada" {
		t.Errorf("who may post after that: %q", got)
	}
}

// Who may post reaches the open windows of everybody in the channel, so that a composer goes and comes back at once; what
// changes nothing says nothing.
func TestWhoMayPostReachesOpenWindows(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	l := a.startRealtime(t)
	tab := l.open(t, mia)
	heard := func(what string, canPost bool) {
		t.Helper()
		if got := tab.hears(t, "conversation.changed")[0]; got.ConversationID != general.Id {
			t.Errorf("%s: heard of %s", what, got.ConversationID)
		}
		if own := a.conversation(t, mia, acme, general.Id).Membership; *own.CanPost != canPost {
			t.Errorf("%s: canPost = %t, want %t", what, *own.CanPost, canPost)
		}
	}
	a.restrict(t, ada, acme, general.Id, true, false)
	heard("restricted", false)
	a.name(t, ada, acme, general.Id, member.Id)
	heard("named", true)
	a.name(t, ada, acme, general.Id, member.Id)
	for range 2 {
		if got := a.call(t, ada, http.MethodDelete, posterPath(acme, general.Id, member.Id), nil); got.status != http.StatusNoContent {
			t.Fatalf("take a name back: status %d, body %q", got.status, got.body)
		}
	}
	heard("not named any more", false)
	l.quiet(t, tab)
}
