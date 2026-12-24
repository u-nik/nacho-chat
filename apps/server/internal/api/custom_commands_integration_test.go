//go:build integration

package api_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/commands"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/outbound"
)

func customCommandPath(space openapi.Space, command uuid.UUID) string {
	return spacePath(space, "/custom-commands/", command.String())
}

// customCommand creates a custom command of the space as who and returns it with its secret.
func (a *app) customCommand(t *testing.T, who *person, space openapi.Space, body object) openapi.CreatedCustomCommand {
	t.Helper()
	created := a.call(t, who, http.MethodPost, spacePath(space, "/custom-commands"), body)
	return into[openapi.CreatedCustomCommand](t, created, http.StatusCreated)
}

// received is one call a receiver got.
type received struct {
	header http.Header
	body   []byte
	call   openapi.CustomCommandCall
}

// receiver is the system of a custom command in a test: a server on localhost that the outbound client of the
// test reaches, noting every call and answering with what the test gives it.
type receiver struct {
	url    string
	mu     sync.Mutex
	calls  []received
	answer func(w http.ResponseWriter, call openapi.CustomCommandCall)
}

// commandReceiver starts a receiver; answer writes what it answers.
func (a *app) commandReceiver(t *testing.T, answer func(w http.ResponseWriter, call openapi.CustomCommandCall)) *receiver {
	t.Helper()
	r := &receiver{answer: answer}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		body, err := io.ReadAll(req.Body)
		if err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		var call openapi.CustomCommandCall
		_ = json.Unmarshal(body, &call)
		r.mu.Lock()
		r.calls = append(r.calls, received{header: req.Header.Clone(), body: body, call: call})
		r.mu.Unlock()
		r.answer(w, call)
	}))
	t.Cleanup(server.Close)
	_, port, err := net.SplitHostPort(server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	a.commands.Open(port)
	r.url = "http://localhost:" + port + "/command"
	return r
}

func (r *receiver) received() []received {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Clone(r.calls)
}

func (r *receiver) last(t *testing.T) received {
	t.Helper()
	calls := r.received()
	if len(calls) == 0 {
		t.Fatal("the receiver got no call")
	}
	return calls[len(calls)-1]
}

// answers answers every call with this JSON.
func answers(body string) func(w http.ResponseWriter, call openapi.CustomCommandCall) {
	return func(w http.ResponseWriter, _ openapi.CustomCommandCall) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, body)
	}
}

// followUp posts a later answer through the responseUrl of a call, the way the command's system does.
func (a *app) followUp(t *testing.T, address string, body any) answer {
	t.Helper()
	return a.hook(t, address, body, nil)
}

// A custom command calls its system, signed, with who ran it, where and what they typed; what the system answers
// comes back as a reply for the caller alone or as a message of the command's bot (docs/specification.md 3.10).
func TestACustomCommandCallsItsSystemAndAnswersAsItsBot(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)

	reply := ""
	var mu sync.Mutex
	system := a.commandReceiver(t, func(w http.ResponseWriter, _ openapi.CustomCommandCall) {
		mu.Lock()
		defer mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, reply)
	})
	setReply := func(body string) {
		mu.Lock()
		defer mu.Unlock()
		reply = body
	}

	created := a.call(t, ada, http.MethodPost, spacePath(acme, "/custom-commands"), object{
		"name": "Deploy", "usageHint": "[service]", "description": "Deploy a service", "url": system.url,
		"bot": object{"name": "Deployer"},
	})
	deploy := into[openapi.CreatedCustomCommand](t, created, http.StatusCreated)
	if location := created.header.Get("Location"); location != customCommandPath(acme, deploy.Command.Id) {
		t.Errorf("Location = %q, want the route of the command", location)
	}
	command := deploy.Command
	if command.Name != "deploy" || command.Usage != "/deploy [service]" || command.Bot.Name != "Deployer" || command.CreatedBy.Name != "Ada" ||
		command.Mentions || command.DisabledReason != nil || command.Url != system.url || len(deploy.Secret) < 32 {
		t.Errorf("created = %+v", deploy)
	}
	// The database keeps the secret sealed, and the audit log neither the secret nor the address.
	if n := a.count(t, "select count(*) from custom_commands where position(convert_to($1, 'UTF8') in secret) > 0", deploy.Secret); n != 0 {
		t.Error("the database keeps the secret in the clear")
	}
	if n := a.count(t, "select count(*) from audit_events where data::text like '%' || $1 || '%' or data::text like '%localhost%'", deploy.Secret); n != 0 {
		t.Error("the audit log keeps the secret or the address")
	}
	if n := a.count(t, "select count(*) from audit_events where action = 'command.created' and target_id = $1 and data->>'name' = 'deploy'", command.Bot.Id); n != 1 {
		t.Errorf("%d audit events of the creation, want 1 with the bot as target", n)
	}

	// Every member sees it in the list of the input, after the built-in ones.
	list := into[openapi.CommandList](t, a.call(t, mia, http.MethodGet, spacePath(acme, "/commands"), nil), http.StatusOK)
	last := list.Items[len(list.Items)-1]
	if last.Name != "deploy" || last.Source != openapi.Custom || last.Bot == nil || last.Bot.Id != command.Bot.Id || last.Usage != "/deploy [service]" {
		t.Errorf("last command listed = %+v", last)
	}
	if list.Items[0].Source != openapi.Builtin || list.Items[0].Bot != nil {
		t.Errorf("first command listed = %+v, want a built-in one", list.Items[0])
	}
	// /help names it too, after the built-in ones.
	if help := a.ran(t, mia, acme, general.Id, "/help"); help.Reply == nil || !strings.Contains(help.Reply.Body, "`/deploy [service]`") {
		t.Errorf("/help = %+v, want the command of the space in it", help.Reply)
	}

	// none: nothing visible, nothing stored.
	setReply("")
	before := len(a.history(t, mia, acme, general.Id, ""))
	result := a.ran(t, mia, acme, general.Id, "/DEPLOY  api now ", object{"plainText": "/DEPLOY  api now "})
	if result.Command != "deploy" || result.Message != nil || result.Reply != nil {
		t.Errorf("result of none = %+v", result)
	}
	call := system.last(t)
	if call.call.Command != "deploy" || call.call.Text != "api now" || call.call.SpaceId != acme.Id || call.call.ConversationId != general.Id ||
		call.call.ThreadRootId != nil || call.call.Member.Id != miaMember.Id || call.call.Member.Name != "Mia" {
		t.Errorf("call = %+v", call.call)
	}
	if strings.Contains(string(call.body), "@example.com") {
		t.Error("the call carries an email address")
	}
	// The signature covers the time and the body, with the secret only the system knows.
	stamp, err := strconv.ParseInt(call.header.Get("X-Nacho-Timestamp"), 10, 64)
	if err != nil || time.Since(time.Unix(stamp, 0)).Abs() > time.Minute {
		t.Errorf("X-Nacho-Timestamp = %q", call.header.Get("X-Nacho-Timestamp"))
	}
	if got, want := call.header.Get("X-Nacho-Signature"), outbound.Sign([]byte(deploy.Secret), stamp, call.body); got != want {
		t.Errorf("X-Nacho-Signature = %q, want %q", got, want)
	}
	if call.header.Get("X-Nacho-Request-Id") != call.call.RequestId.String() || call.header.Get("Content-Type") != "application/json" {
		t.Errorf("header = %v", call.header)
	}
	if !strings.HasPrefix(call.call.ResponseUrl, a.origin+"/hooks/commands/") || time.Until(call.call.ResponseUrlExpiresAt) < 29*time.Minute {
		t.Errorf("responseUrl = %q until %v", call.call.ResponseUrl, call.call.ResponseUrlExpiresAt)
	}
	if after := len(a.history(t, mia, acme, general.Id, "")); after != before {
		t.Errorf("none left %d messages, before there were %d", after, before)
	}

	// ephemeral: a reply only for the caller, with the members it names, stored nowhere.
	setReply(fmt.Sprintf(`{"responseType":"ephemeral","text":"Deploying for <@%s>","extra":true}`, miaMember.Id))
	result = a.ran(t, mia, acme, general.Id, "/deploy api")
	if result.Reply == nil || result.Reply.Body != "Deploying for <@"+miaMember.Id.String()+">" || len(result.Reply.Mentions) != 1 ||
		result.Reply.Mentions[0].Name != "Mia" || result.Message != nil {
		t.Errorf("result of ephemeral = %+v", result)
	}
	if after := len(a.history(t, mia, acme, general.Id, "")); after != before {
		t.Errorf("ephemeral left %d messages, before there were %d", after, before)
	}

	// in_channel: a message of the command's bot, which belongs to no channel; the same input again finds it.
	setReply(`{"responseType":"in_channel","text":"Deployed api"}`)
	clientID := uuid.NewString()
	result = a.ran(t, mia, acme, general.Id, "/deploy api", object{"clientId": clientID})
	if result.Message == nil || result.Message.Body != "Deployed api" || result.Message.Author.Id != command.Bot.Id {
		t.Fatalf("result of in_channel = %+v", result)
	}
	again := a.ran(t, mia, acme, general.Id, "/deploy api", object{"clientId": clientID})
	if again.Message == nil || again.Message.Id != result.Message.Id {
		t.Errorf("the same input again posted %+v, want the first message", again.Message)
	}
	history := a.history(t, ada, acme, general.Id, "")
	if newest := history[len(history)-1]; newest.Id != result.Message.Id || newest.Author.Id != command.Bot.Id {
		t.Errorf("ada reads %+v last", newest)
	}
	if n := a.count(t, "select count(*) from conversation_members where space_id = $1 and member_id = $2", acme.Id, command.Bot.Id); n != 0 {
		t.Errorf("the bot of the command belongs to %d conversations", n)
	}

	// The command decides by mentions which text it reads; this one reads the input as typed.
	setReply("")
	a.ran(t, mia, acme, general.Id, "/deploy <@"+miaMember.Id.String()+">", object{"plainText": "/deploy @Mia"})
	if got := system.last(t).call.Text; got != "@Mia" {
		t.Errorf("text without mentions = %q, want the input as typed", got)
	}
	updated := a.call(t, ada, http.MethodPatch, customCommandPath(acme, command.Id), object{"mentions": true}, ifMatch(command.Etag))
	command = into[openapi.CustomCommand](t, updated, http.StatusOK)
	a.ran(t, mia, acme, general.Id, "/deploy <@"+miaMember.Id.String()+">", object{"plainText": "/deploy @Mia"})
	if got := system.last(t).call.Text; got != "<@"+miaMember.Id.String()+">" {
		t.Errorf("text with mentions = %q, want the ids", got)
	}
}

// Whatever goes wrong between the call and its answer is command_failed, and the caller learns what, not where.
func TestAFailingSystemIsCommandFailed(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Ops")

	elsewhere := a.commandReceiver(t, answers(`{"responseType":"in_channel","text":"followed"}`))
	cases := map[string]struct {
		answer func(w http.ResponseWriter, call openapi.CustomCommandCall)
		says   string
	}{
		"slow": {func(w http.ResponseWriter, _ openapi.CustomCommandCall) {
			time.Sleep(commands.CommandTimeout + time.Second)
		}, "in time"},
		"broken": {func(w http.ResponseWriter, _ openapi.CustomCommandCall) {
			w.WriteHeader(http.StatusInternalServerError)
		}, "status 500"},
		"redirecting": {func(w http.ResponseWriter, _ openapi.CustomCommandCall) {
			w.Header().Set("Location", elsewhere.url)
			w.WriteHeader(http.StatusTemporaryRedirect)
		}, "status 307"},
		"huge":          {answers(`{"responseType":"ephemeral","text":"` + strings.Repeat("a", 70<<10) + `"}`), "too large"},
		"no json":       {answers(`<html>`), "no valid JSON"},
		"unknown type":  {answers(`{"responseType":"shout","text":"hi"}`), "responseType"},
		"no text":       {answers(`{"responseType":"in_channel"}`), "no text"},
		"too long text": {answers(`{"responseType":"in_channel","text":"` + strings.Repeat("a", 10001) + `"}`), "too long"},
	}
	i := 0
	for name, test := range cases {
		i++
		system := a.commandReceiver(t, test.answer)
		commandName := "fail" + strconv.Itoa(i)
		a.customCommand(t, ada, acme, object{"name": commandName, "url": system.url, "botId": bot.Id})
		started := time.Now()
		got := a.run(t, ada, acme, general.Id, "/"+commandName)
		if !got.failed(t, http.StatusBadGateway, "command_failed") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
			continue
		}
		if !strings.Contains(string(got.body), test.says) || strings.Contains(string(got.body), "localhost") {
			t.Errorf("%s: body %q, want it to say %q and not where", name, got.body, test.says)
		}
		if took := time.Since(started); took > commands.CommandTimeout+2*time.Second {
			t.Errorf("%s took %v", name, took)
		}
	}
	if n := len(elsewhere.received()); n != 0 {
		t.Errorf("the redirect was followed %d times", n)
	}
	// An address that leads into the private ranges is refused when it is called, not only when it is saved.
	refused := a.customCommand(t, ada, acme, object{"name": "inside", "url": "http://inside.example.com/x", "botId": bot.Id})
	a.sql(t, "update custom_commands set url = 'http://127.0.0.1/x' where id = $1", refused.Command.Id)
	if got := a.run(t, ada, acme, general.Id, "/inside"); !got.failed(t, http.StatusBadGateway, "command_failed") || !strings.Contains(string(got.body), "may not be called") {
		t.Errorf("an address into a private range: status %d, body %q", got.status, got.body)
	}
	// A command removed while its system answers posts nothing.
	var vanished openapi.CreatedCustomCommand
	vanishing := a.commandReceiver(t, func(w http.ResponseWriter, _ openapi.CustomCommandCall) {
		if got := a.call(t, ada, http.MethodDelete, customCommandPath(acme, vanished.Command.Id), nil); got.status != http.StatusNoContent {
			t.Errorf("remove during the call: status %d, body %q", got.status, got.body)
		}
		_, _ = w.Write([]byte(`{"responseType":"in_channel","text":"too late"}`))
	})
	vanished = a.customCommand(t, ada, acme, object{"name": "vanish", "url": vanishing.url, "botId": bot.Id})
	if got := a.run(t, ada, acme, general.Id, "/vanish"); !got.failed(t, http.StatusBadGateway, "command_failed") {
		t.Errorf("removed during the call: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from messages where body = 'too late'"); n != 0 {
		t.Error("a command removed during its call posted its answer")
	}
	// A secret sealed with a key the installation dropped since fails the command, not the server.
	a.sql(t, "update custom_commands set secret = 'sealed with a dropped key'::bytea where id = $1", refused.Command.Id)
	if got := a.run(t, ada, acme, general.Id, "/inside"); !got.failed(t, http.StatusBadGateway, "command_failed") || !strings.Contains(string(got.body), "secret") {
		t.Errorf("an unreadable secret: status %d, body %q", got.status, got.body)
	}
	// What the system answers is checked as if the caller had written it: @channel needs their right.
	a.spaceSettings(t, ada, acme, object{"membersMayMentionChannel": false})
	mia := a.person(t, "mia")
	a.join(t, ada, acme, mia, "member")
	loud := a.commandReceiver(t, answers(`{"responseType":"in_channel","text":"Hey <@channel>"}`))
	a.customCommand(t, ada, acme, object{"name": "loud", "url": loud.url, "botId": bot.Id})
	if got := a.run(t, mia, acme, general.Id, "/loud"); !got.failed(t, http.StatusBadGateway, "command_failed") {
		t.Errorf("@channel by a member without the right: status %d, body %q", got.status, got.body)
	}
	if got := a.ran(t, ada, acme, general.Id, "/loud"); got.Message == nil {
		t.Errorf("@channel by the owner: %+v", got)
	}
}

// The responseUrl of a call posts later answers as the command's bot where the command ran, for a short time and a
// few times, with the checks of the caller as of then.
func TestTheResponseUrlPostsLaterAnswers(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	system := a.commandReceiver(t, answers(""))
	created := a.customCommand(t, ada, acme, object{"name": "build", "url": system.url, "bot": object{"name": "Builder"}})
	bot := created.Command.Bot.Id

	root := a.say(t, ada, acme, general.Id, "release?")
	a.ran(t, mia, acme, general.Id, "/build", object{"threadRootId": root.Id})
	address := system.last(t).call.ResponseUrl
	if system.last(t).call.ThreadRootId == nil || *system.last(t).call.ThreadRootId != root.Id {
		t.Errorf("threadRootId = %v", system.last(t).call.ThreadRootId)
	}
	// The secret of the address is kept as a hash only.
	secret := address[strings.LastIndex(address, "/")+1:]
	if n := a.count(t, "select count(*) from command_responses where position(convert_to($1, 'UTF8') in secret_hash) > 0", secret); n != 0 {
		t.Error("the database keeps the secret of the answer address")
	}

	first := into[openapi.CustomCommandFollowUpPosted](t, a.followUp(t, address, object{"text": "Build started"}), http.StatusOK)
	replies := a.replies(t, mia, acme, general.Id, root.Id, "")
	if len(replies) != 1 || replies[0].Id != first.Id || replies[0].Author.Id != bot || replies[0].Body != "Build started" {
		t.Fatalf("replies = %+v, want the later answer by the bot in the thread", replies)
	}
	// A later answer is news to whoever ran the command: they follow the thread with it still to read.
	if got := a.thread(t, mia, acme, general.Id, root.Id); !got.Following || got.UnreadCount != 1 {
		t.Errorf("the thread for the caller: following %v, unread %d", got.Following, got.UnreadCount)
	}
	if got := a.followUp(t, address, object{"responseType": "ephemeral", "text": "only you"}); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("ephemeral later: status %d, body %q", got.status, got.body)
	}
	if got := a.followUp(t, address, object{"text": ""}); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("empty text: status %d, body %q", got.status, got.body)
	}
	if got := a.hookRaw(t, address, []byte("no json"), nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("no JSON: status %d, body %q", got.status, got.body)
	}
	// A refused post costs no use: four are left after the first.
	for i := 2; i <= 5; i++ {
		if got := a.followUp(t, address, object{"responseType": "in_channel", "text": "step " + strconv.Itoa(i)}); got.status != http.StatusOK {
			t.Fatalf("use %d: status %d, body %q", i, got.status, got.body)
		}
	}
	usedUp := a.followUp(t, address, object{"text": "one more"})
	wrong := a.followUp(t, address[:strings.LastIndex(address, "/")+1]+strings.Repeat("A", len(secret)), object{"text": "guess"})
	unknown := a.followUp(t, a.origin+"/hooks/commands/"+uuid.NewString()+"/"+secret, object{"text": "guess"})
	for name, got := range map[string]answer{"used up": usedUp, "wrong secret": wrong, "unknown": unknown} {
		if !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
		if withoutRequestID(t, got.body) != withoutRequestID(t, usedUp.body) {
			t.Errorf("%s answers %q, a used up address %q", name, got.body, usedUp.body)
		}
	}

	// One that ran out is not_found; worker removes it.
	a.ran(t, mia, acme, general.Id, "/build")
	expired := system.last(t).call.ResponseUrl
	a.sql(t, "update command_responses set expires_at = now() - interval '1 minute' where space_id = $1", acme.Id)
	if got := a.followUp(t, expired, object{"text": "late"}); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("expired: status %d, body %q", got.status, got.body)
	}
	a.startWorker(t)
	eventually(t, "the expired answer addresses are removed", func() bool {
		return a.count(t, "select count(*) from command_responses where space_id = $1", acme.Id) == 0
	})

	// The caller's checks count as of the later answer: archived, the channel takes nothing more.
	a.ran(t, mia, acme, general.Id, "/build")
	generalLater := system.last(t).call.ResponseUrl
	team := a.channel(t, ada, acme, "team", nil)
	a.addTo(t, ada, acme, team.Id, miaMember.Id)
	a.ran(t, mia, acme, team.Id, "/build")
	inTeam := system.last(t).call.ResponseUrl
	team = a.conversation(t, ada, acme, team.Id)
	if got := a.patchChannel(t, ada, acme, team, object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}
	if got := a.followUp(t, inTeam, object{"text": "too late"}); got.status != http.StatusConflict {
		t.Errorf("into an archived channel: status %d, body %q", got.status, got.body)
	}
	// Outside a thread too, a later answer stays unread for the caller, unlike a message of their own.
	before := a.conversation(t, mia, acme, general.Id).Membership
	into[openapi.CustomCommandFollowUpPosted](t, a.followUp(t, generalLater, object{"text": "Deployed"}), http.StatusOK)
	if after := a.conversation(t, mia, acme, general.Id).Membership; after.LastReadSeq != before.LastReadSeq || after.UnreadCount != before.UnreadCount+1 {
		t.Errorf("the read state of the caller: before %+v, after %+v", before, after)
	}
	// One who follows the thread already and read all of it keeps what they read: the later answer is still to read.
	a.ran(t, mia, acme, general.Id, "/build", object{"threadRootId": root.Id})
	threadLater := system.last(t).call.ResponseUrl
	seen := a.replies(t, mia, acme, general.Id, root.Id, "")
	a.call(t, mia, http.MethodPut, threadPath(acme, general.Id, root.Id, "/read-state"), object{"lastReadSeq": seen[len(seen)-1].Seq})
	read := a.thread(t, mia, acme, general.Id, root.Id)
	if !read.Following || read.UnreadCount != 0 {
		t.Fatalf("the thread before the later answer: %+v", read)
	}
	into[openapi.CustomCommandFollowUpPosted](t, a.followUp(t, threadLater, object{"text": "Build done"}), http.StatusOK)
	if got := a.thread(t, mia, acme, general.Id, root.Id); !got.Following || got.LastReadSeq != read.LastReadSeq || got.UnreadCount != 1 {
		t.Errorf("the thread for a caller who followed: last read %d (was %d), unread %d", got.LastReadSeq, read.LastReadSeq, got.UnreadCount)
	}
	// Removing the command ends its addresses.
	if got := a.call(t, ada, http.MethodDelete, customCommandPath(acme, created.Command.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	if got := a.followUp(t, generalLater, object{"text": "gone"}); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("after the command was removed: status %d, body %q", got.status, got.body)
	}
	if got := a.run(t, mia, acme, general.Id, "/build"); !got.failed(t, http.StatusBadRequest, "unknown_command") {
		t.Errorf("a removed command: status %d, body %q", got.status, got.body)
	}
}

// Names are those of commands, in lower case, once per space, and never one a built-in command takes; the address
// is one the installation may call.
func TestTheNameAndAddressOfACustomCommand(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Ops")
	valid := object{"name": "deploy", "url": "https://hooks.example.com/deploy", "botId": bot.Id}
	with := func(key string, value any) object {
		body := object{}
		for k, v := range valid {
			body[k] = v
		}
		if value == nil {
			delete(body, key)
		} else {
			body[key] = value
		}
		return body
	}
	for name, test := range map[string]struct {
		body  object
		field string
	}{
		"a built-in name":    {with("name", "Who"), "name: reserved"},
		"a space":            {with("name", "de ploy"), "name: invalid"},
		"a slash":            {with("name", "/deploy"), "name: invalid"},
		"a leading dash":     {with("name", "-deploy"), "name: invalid"},
		"too long":           {with("name", strings.Repeat("a", 33)), "name: too_long"},
		"no address":         {with("url", nil), "url: required"},
		"another scheme":     {with("url", "ftp://hooks.example.com/x"), "url: invalid"},
		"credentials":        {with("url", "https://user:pw@hooks.example.com/x"), "url: invalid"},
		"a private address":  {with("url", "http://10.0.0.1/x"), "url: not_allowed"},
		"the loopback":       {with("url", "http://127.0.0.1/x"), "url: not_allowed"},
		"another port":       {with("url", "https://hooks.example.com:8443/x"), "url: not_allowed"},
		"no bot":             {with("botId", nil), "botId: required"},
		"both bots":          {with("bot", object{"name": "Other"}), "bot: not_allowed"},
		"a long usage":       {with("usageHint", strings.Repeat("a", 101)), "usageHint: too_long"},
		"a long description": {with("description", strings.Repeat("a", 201)), "description: too_long"},
	} {
		got := a.call(t, ada, http.MethodPost, spacePath(acme, "/custom-commands"), test.body)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Contains(got.fields(t), test.field) {
			t.Errorf("%s: status %d, fields %v, want %s", name, got.status, got.fields(t), test.field)
		}
	}
	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/custom-commands"), with("botId", uuid.New())); got.status != http.StatusNotFound {
		t.Errorf("a bot that does not exist: status %d, body %q", got.status, got.body)
	}
	deploy := a.customCommand(t, ada, acme, valid)
	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/custom-commands"), with("name", "DEPLOY")); !got.failed(t, http.StatusConflict, "command_name_taken") {
		t.Errorf("the name again in other case: status %d, body %q", got.status, got.body)
	}
	other := a.customCommand(t, ada, acme, with("name", "ship"))
	if got := a.call(t, ada, http.MethodPatch, customCommandPath(acme, other.Command.Id), object{"name": "deploy"}, ifMatch(other.Command.Etag)); !got.failed(t, http.StatusConflict, "command_name_taken") {
		t.Errorf("renamed to a name that is taken: status %d, body %q", got.status, got.body)
	}

	// A name an upgrade gave to a built-in command: the built-in one runs, the custom one is listed as disabled.
	a.sql(t, "update custom_commands set name = 'help' where id = $1", deploy.Command.Id)
	listed := into[openapi.CustomCommandList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/custom-commands"), nil), http.StatusOK)
	for _, command := range listed.Items {
		if command.Id == deploy.Command.Id && (command.DisabledReason == nil || *command.DisabledReason != openapi.CustomCommandDisabledReasonBuiltinName) {
			t.Errorf("the command named like a built-in one is listed as %+v", command)
		}
	}
	commandList := into[openapi.CommandList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/commands"), nil), http.StatusOK)
	helps := 0
	for _, command := range commandList.Items {
		if command.Name == "help" {
			helps++
			if command.Source != openapi.Builtin {
				t.Errorf("/help is listed as %+v", command)
			}
		}
	}
	if helps != 1 {
		t.Errorf("/help is listed %d times", helps)
	}
	if got := a.ran(t, ada, acme, general.Id, "/help"); got.Reply == nil || !strings.Contains(got.Reply.Body, "/who") {
		t.Errorf("/help runs %+v, want the built-in one", got)
	}

	// At most 100 commands a space.
	for i := range 98 {
		a.sql(t, `insert into custom_commands (space_id, id, name, url, member_id, secret, created_by)
			select space_id, gen_random_uuid(), 'filler' || $2::text, url, member_id, secret, created_by from custom_commands where id = $1`,
			other.Command.Id, strconv.Itoa(i))
	}
	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/custom-commands"), with("name", "onemore")); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("the 101st command: status %d, body %q", got.status, got.body)
	}
}

// Whoever may manage bots manages the commands; a change needs the state it is based on, and every change is in
// the audit log and heard by the members.
func TestOnlyWhoMayManageBotsManagesCommands(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, eve := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	a.space(t, eve, "globex")
	bot := a.bot(t, ada, acme, "Ops")
	l := a.startRealtime(t)
	adaTab, miaTab, eveTab := l.open(t, ada), l.open(t, mia), l.open(t, eve)

	created := a.customCommand(t, ada, acme, object{"name": "deploy", "url": "https://hooks.example.com/deploy", "botId": bot.Id})
	adaTab.hears(t, "commands.changed")
	miaTab.hears(t, "commands.changed")
	l.quiet(t, adaTab, miaTab, eveTab)

	command := created.Command
	for name, got := range map[string]answer{
		"list":   a.call(t, mia, http.MethodGet, spacePath(acme, "/custom-commands"), nil),
		"get":    a.call(t, mia, http.MethodGet, customCommandPath(acme, command.Id), nil),
		"create": a.call(t, mia, http.MethodPost, spacePath(acme, "/custom-commands"), object{"name": "x", "url": "https://hooks.example.com/x", "botId": bot.Id}),
		"update": a.call(t, mia, http.MethodPatch, customCommandPath(acme, command.Id), object{"name": "x"}, ifMatch(command.Etag)),
		"remove": a.call(t, mia, http.MethodDelete, customCommandPath(acme, command.Id), nil),
	} {
		if !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s by a member: status %d, body %q", name, got.status, got.body)
		}
	}
	a.spaceSettings(t, ada, acme, object{"membersMayManageBots": true})
	adaTab.hears(t, "space.changed")
	miaTab.hears(t, "space.changed")
	got := a.call(t, mia, http.MethodGet, customCommandPath(acme, command.Id), nil)
	fetched := into[openapi.CustomCommand](t, got, http.StatusOK)
	if got.header.Get("ETag") != fetched.Etag || fetched.Etag != command.Etag {
		t.Errorf("ETag = %q, body %q, created %q", got.header.Get("ETag"), fetched.Etag, command.Etag)
	}
	l.quiet(t, adaTab, miaTab)

	if got := a.call(t, mia, http.MethodPatch, customCommandPath(acme, command.Id), object{"name": "ship"}); !got.failed(t, http.StatusPreconditionRequired, "precondition_required") {
		t.Errorf("without If-Match: status %d, body %q", got.status, got.body)
	}
	changed := a.call(t, mia, http.MethodPatch, customCommandPath(acme, command.Id),
		object{"name": "Ship", "description": "Ship it", "url": "https://hooks.example.com/ship", "mentions": true}, ifMatch(command.Etag))
	ship := into[openapi.CustomCommand](t, changed, http.StatusOK)
	if ship.Name != "ship" || ship.Description != "Ship it" || !ship.Mentions || ship.Bot.Id != bot.Id || changed.header.Get("ETag") != ship.Etag {
		t.Errorf("updated = %+v", ship)
	}
	adaTab.hears(t, "commands.changed")
	miaTab.hears(t, "commands.changed")
	if got := a.call(t, mia, http.MethodPatch, customCommandPath(acme, command.Id), object{"name": "late"}, ifMatch(command.Etag)); !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
		t.Errorf("with a stale ETag: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, `select count(*) from audit_events where action = 'command.updated' and target_id = $1
		and data->'changed' = '["name","description","url","mentions"]'::jsonb and data::text not like '%hooks.example.com%'`, bot.Id); n != 1 {
		t.Errorf("%d audit events of the change with what changed and without the address", n)
	}
	l.quiet(t, adaTab, miaTab)

	// Renaming the bot changes how the commands show; removing it stops them.
	renamed := a.call(t, ada, http.MethodPatch, botPath(acme, bot.Id), object{"name": "Operations"}, ifMatch(bot.Etag))
	into[openapi.Bot](t, renamed, http.StatusOK)
	adaTab.hears(t, "members.changed", "member.updated", "commands.changed")
	miaTab.hears(t, "members.changed", "member.updated", "commands.changed")
	if got := a.call(t, ada, http.MethodDelete, botPath(acme, bot.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove bot: status %d, body %q", got.status, got.body)
	}
	listed := into[openapi.CustomCommandList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/custom-commands"), nil), http.StatusOK)
	if len(listed.Items) != 1 || listed.Items[0].DisabledReason == nil || *listed.Items[0].DisabledReason != openapi.CustomCommandDisabledReasonBotRemoved {
		t.Errorf("after the bot was removed the commands are %+v", listed.Items)
	}
	general := a.mainChannel(t, ada, acme)
	if got := a.run(t, mia, acme, general.Id, "/ship"); !got.failed(t, http.StatusBadRequest, "unknown_command") {
		t.Errorf("a command whose bot is gone: status %d, body %q", got.status, got.body)
	}
	for _, command := range into[openapi.CommandList](t, a.call(t, mia, http.MethodGet, spacePath(acme, "/commands"), nil), http.StatusOK).Items {
		if command.Source == openapi.Custom {
			t.Errorf("the input offers %+v, whose bot is gone", command)
		}
	}

	if got := a.call(t, mia, http.MethodDelete, customCommandPath(acme, command.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from audit_events where action = 'command.removed' and data->>'name' = 'ship'"); n != 1 {
		t.Errorf("%d audit events of the removal", n)
	}
	if got := a.call(t, mia, http.MethodGet, customCommandPath(acme, command.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a removed command: status %d, body %q", got.status, got.body)
	}
	l.quiet(t, eveTab)
}

// Only who may write in a conversation runs a command there, and the system hears nothing of the others.
func TestACustomCommandRunsOnlyWhereTheCallerMayWrite(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	system := a.commandReceiver(t, answers(`{"responseType":"ephemeral","text":"ok"}`))
	a.customCommand(t, ada, acme, object{"name": "deploy", "url": system.url, "bot": object{"name": "Ops"}})

	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	public := a.channel(t, ada, acme, "public", nil)
	archived := a.channel(t, ada, acme, "old", nil)
	if got := a.patchChannel(t, ada, acme, archived, object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}
	if got := a.run(t, mia, acme, secret.Id, "/deploy"); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a private channel of others: status %d, body %q", got.status, got.body)
	}
	if got := a.run(t, mia, acme, public.Id, "/deploy"); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a public channel she is not in: status %d, body %q", got.status, got.body)
	}
	if got := a.run(t, ada, acme, archived.Id, "/deploy"); !got.failed(t, http.StatusConflict, "conversation_archived") {
		t.Errorf("an archived channel: status %d, body %q", got.status, got.body)
	}
	// In a thread, the thread must take answers: no answer of an answer, no message of another conversation.
	general := a.mainChannel(t, ada, acme)
	root := a.say(t, ada, acme, general.Id, "release?")
	answer := a.reply(t, ada, acme, general.Id, root.Id, "soon")
	elsewhere := a.say(t, ada, acme, public.Id, "elsewhere")
	for name, rootID := range map[string]uuid.UUID{"an answer": answer.Id, "another conversation": elsewhere.Id, "nothing": uuid.New()} {
		if got := a.run(t, ada, acme, general.Id, "/deploy", object{"threadRootId": rootID}); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("in the thread of %s: status %d, body %q", name, got.status, got.body)
		}
	}
	if n := len(system.received()); n != 0 {
		t.Errorf("the system got %d calls from where nobody may write", n)
	}
	if n := a.count(t, "select count(*) from command_responses"); n != 0 {
		t.Errorf("%d answer addresses for calls that never went out", n)
	}
}

// One space runs at most commandsAtOncePerSpace calls at once; more wait a moment.
func TestASpaceRunsOnlySoManyCommandsAtOnce(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	globex := a.space(t, ada, "globex")
	elsewhere := a.mainChannel(t, ada, globex)
	release := make(chan struct{})
	waiting := make(chan struct{}, commands.MaxCommandsAtOnce+1)
	system := a.commandReceiver(t, func(w http.ResponseWriter, _ openapi.CustomCommandCall) {
		waiting <- struct{}{}
		select {
		case <-release:
		case <-time.After(10 * time.Second):
		}
	})
	quick := a.commandReceiver(t, answers(""))
	a.customCommand(t, ada, acme, object{"name": "slow", "url": system.url, "bot": object{"name": "Slow"}})
	a.customCommand(t, ada, globex, object{"name": "quick", "url": quick.url, "bot": object{"name": "Quick"}})

	var running sync.WaitGroup
	for range commands.MaxCommandsAtOnce {
		running.Add(1)
		go func() {
			defer running.Done()
			a.run(t, ada, acme, general.Id, "/slow")
		}()
	}
	for range commands.MaxCommandsAtOnce {
		select {
		case <-waiting:
		case <-time.After(5 * time.Second):
			t.Fatal("the calls did not arrive at once")
		}
	}
	got := a.run(t, ada, acme, general.Id, "/slow")
	if !got.failed(t, http.StatusTooManyRequests, "rate_limited") || got.header.Get("Retry-After") != "1" {
		t.Errorf("one more at once: status %d, Retry-After %q, body %q", got.status, got.header.Get("Retry-After"), got.body)
	}
	// A name no command has takes no place: it stays unknown.
	if got := a.run(t, ada, acme, general.Id, "/slwo"); !got.failed(t, http.StatusBadRequest, "unknown_command") {
		t.Errorf("a mistyped name while the space is busy: status %d, body %q", got.status, got.body)
	}
	// Another space does not wait for this one.
	a.ran(t, ada, globex, elsewhere.Id, "/quick")
	close(release)
	running.Wait()
}

// Where the installation switched outbound integrations off, no custom command runs; managing them still works.
func TestCustomCommandsWaitWhereIntegrationsAreOff(t *testing.T) {
	t.Parallel()
	a := newAppFrom(t, installation.Settings{
		Registration:  installation.Registration{Mode: installation.RegistrationOpen},
		SpaceCreation: installation.SpaceCreationEveryone,
	}, false)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	created := a.customCommand(t, ada, acme, object{"name": "deploy", "url": "https://hooks.example.com/deploy", "bot": object{"name": "Ops"}})
	if reason := created.Command.DisabledReason; reason == nil || *reason != openapi.CustomCommandDisabledReasonIntegrationsOff {
		t.Errorf("disabledReason = %v, want integrations_off", reason)
	}
	for _, command := range into[openapi.CommandList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/commands"), nil), http.StatusOK).Items {
		if command.Source == openapi.Custom {
			t.Errorf("the input offers %+v", command)
		}
	}
	if got := a.run(t, ada, acme, general.Id, "/deploy"); !got.failed(t, http.StatusBadRequest, "unknown_command") {
		t.Errorf("run: status %d, body %q", got.status, got.body)
	}
}
