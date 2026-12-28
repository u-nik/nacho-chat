//go:build integration

package api_test

import (
	"context"
	"encoding/json"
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
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/outbound"
)

func subscriptionPath(space openapi.Space, bot, subscription uuid.UUID, rest ...string) string {
	return botPath(space, bot, "/event-subscriptions/", subscription.String()) + strings.Join(rest, "")
}

// subscribe subscribes the bot to events as who and returns the subscription with its secret.
func (a *app) subscribe(t *testing.T, who *person, space openapi.Space, bot uuid.UUID, body object) openapi.CreatedEventSubscription {
	t.Helper()
	created := a.call(t, who, http.MethodPost, botPath(space, bot, "/event-subscriptions"), body)
	return into[openapi.CreatedEventSubscription](t, created, http.StatusCreated)
}

func (a *app) subscription(t *testing.T, who *person, space openapi.Space, bot, subscription uuid.UUID) openapi.EventSubscription {
	t.Helper()
	return into[openapi.EventSubscription](t, a.call(t, who, http.MethodGet, subscriptionPath(space, bot, subscription), nil), http.StatusOK)
}

func (a *app) deliveries(t *testing.T, who *person, space openapi.Space, bot, subscription uuid.UUID) []openapi.EventDelivery {
	t.Helper()
	listed := a.call(t, who, http.MethodGet, subscriptionPath(space, bot, subscription, "/deliveries"), nil)
	return into[openapi.EventDeliveryList](t, listed, http.StatusOK).Items
}

// eventReceived is one call an event receiver got.
type eventReceived struct {
	header http.Header
	body   []byte
	call   openapi.EventCall
}

// eventReceiver is the address of a subscription in a test: a server on localhost that the outbound client of the
// test reaches. It answers a challenge with its value and every other call with status, 200 unless a test changes
// it, and body, and notes every call.
type eventReceiver struct {
	url    string
	mu     sync.Mutex
	calls  []eventReceived
	status int
	body   []byte
	// challenge is what it answers a challenge with; the value, unless a test changes it. ctx is the challenge's request,
	// which ends with it: what a test does meanwhile goes no further.
	challenge func(ctx context.Context, value string) string
	// heard, if set, gets every call other than a challenge, after the answer.
	heard chan openapi.EventCall
	// arrived and hold, if set, hold every call other than a challenge before it is answered: arrived says that one
	// came, and closing hold lets it be answered. The end of the test lets go of whatever is held still, as does a
	// caller that stops waiting.
	arrived  chan openapi.EventCall
	hold     chan struct{}
	released chan struct{}
	// underWay is how many calls are held at the moment, most how many were at once.
	underWay, most int
}

func (a *app) eventReceiver(t *testing.T) *eventReceiver {
	t.Helper()
	r := &eventReceiver{status: http.StatusOK, challenge: func(_ context.Context, value string) string { return value }, released: make(chan struct{})}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		body, err := io.ReadAll(req.Body)
		if err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		var call openapi.EventCall
		_ = json.Unmarshal(body, &call)
		r.mu.Lock()
		r.calls = append(r.calls, eventReceived{header: req.Header.Clone(), body: body, call: call})
		status, answer, challenge, heard, arrived, hold := r.status, r.body, r.challenge, r.heard, r.arrived, r.hold
		if hold != nil && call.Type != openapi.CallChallenge {
			r.underWay++
			r.most = max(r.most, r.underWay)
			defer func() {
				r.mu.Lock()
				defer r.mu.Unlock()
				r.underWay--
			}()
		}
		r.mu.Unlock()
		if call.Type == openapi.CallChallenge && call.Challenge != nil {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(object{"challenge": challenge(req.Context(), *call.Challenge)})
			return
		}
		if hold != nil {
			select {
			case arrived <- call:
			default:
			}
			select {
			case <-hold:
			case <-r.released:
			case <-req.Context().Done():
				return
			}
		}
		w.WriteHeader(status)
		_, _ = w.Write(answer)
		if heard != nil {
			select {
			case heard <- call:
			case <-r.released:
			}
		}
	}))
	t.Cleanup(server.Close)
	// Before the server closes, which waits for every call it is answering.
	t.Cleanup(func() { close(r.released) })
	_, port, err := net.SplitHostPort(server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	a.commands.Open(port)
	r.url = "http://localhost:" + port + "/events"
	return r
}

func (r *eventReceiver) answer(status int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.status = status
}

// of returns the calls of one type, in the order they came.
func (r *eventReceiver) of(kind openapi.EventCallType) []eventReceived {
	r.mu.Lock()
	defer r.mu.Unlock()
	var found []eventReceived
	for _, call := range r.calls {
		if call.call.Type == kind {
			found = append(found, call)
		}
	}
	return found
}

// count returns how many calls it got, challenges included.
func (r *eventReceiver) count() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.calls)
}

// held returns how many calls it holds at the moment and how many it held at once at most.
func (r *eventReceiver) held() (underWay, most int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.underWay, r.most
}

// neverAnswers lets it hold every call other than a challenge from now on, until answerAll.
func (r *eventReceiver) neverAnswers() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.hold = make(chan struct{})
}

// answerAll lets it answer the calls it holds and all that come.
func (r *eventReceiver) answerAll() {
	r.mu.Lock()
	defer r.mu.Unlock()
	close(r.hold)
	r.hold = nil
}

// awaitOne waits for the first call of a type and returns it.
func (r *eventReceiver) awaitOne(t *testing.T, kind openapi.EventCallType) eventReceived {
	t.Helper()
	eventually(t, "a call of "+string(kind), func() bool { return len(r.of(kind)) > 0 })
	return r.of(kind)[0]
}

// receiveWait is how long receive waits, and a tab for an event: as long as eventually waits at most, because on a busy
// machine making the preview of a picture alone takes seconds. A request of tryRequest gives up then too.
const receiveWait = 20 * time.Second

// receive waits for what a channel brings, up to receiveWait.
func receive[T any](t *testing.T, what string, from <-chan T) T {
	t.Helper()
	select {
	case got := <-from:
		return got
	case <-time.After(receiveWait):
		t.Fatalf("timed out waiting for %s", what)
	}
	var none T
	return none
}

// requested is the answer to a request sent in a goroutine of its own, or why there is none.
type requested struct {
	answer answer
	err    error
}

// requestAsync sends a request in a goroutine of its own and hands over its answer. Only the test's goroutine may
// stop the test, so it reports an error instead (answered).
func (a *app) requestAsync(client *http.Client, method, path string, header map[string]string, body string) <-chan requested {
	done := make(chan requested, 1)
	go func() {
		got, err := a.tryRequest(context.Background(), client, method, path, header, body)
		done <- requested{answer: got, err: err}
	}()
	return done
}

// answered waits for the answer to requestAsync.
func answered(t *testing.T, what string, from <-chan requested) answer {
	t.Helper()
	got := receive(t, what, from)
	if got.err != nil {
		t.Fatalf("%s: %v", what, got.err)
	}
	return got.answer
}

// tryRequest sends a request like a.request, for a goroutine other than the test's: it returns what went wrong. It
// gives up when parent ends or after receiveWait, so that a request whose answer nobody waits for any more does not
// outlive the wait.
func (a *app) tryRequest(parent context.Context, client *http.Client, method, path string, header map[string]string, body string) (answer, error) {
	var reader io.Reader
	if body != "" {
		reader = strings.NewReader(body)
	}
	ctx, cancel := context.WithTimeout(parent, receiveWait)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, method, a.origin+path, reader)
	if err != nil {
		return answer{}, err
	}
	for name, value := range header {
		request.Header.Set(name, value)
	}
	response, err := client.Do(request)
	if err != nil {
		return answer{}, err
	}
	defer func() { _ = response.Body.Close() }()
	payload, err := io.ReadAll(response.Body)
	return answer{status: response.StatusCode, header: response.Header, body: payload}, err
}

// signed checks that a call carries the signature of the secret over its time and body, and its delivery ID and
// type in the headers.
func signed(t *testing.T, got eventReceived, secret string) {
	t.Helper()
	stamp, err := strconv.ParseInt(got.header.Get("X-Nacho-Timestamp"), 10, 64)
	if err != nil || time.Since(time.Unix(stamp, 0)).Abs() > time.Minute {
		t.Errorf("X-Nacho-Timestamp = %q", got.header.Get("X-Nacho-Timestamp"))
	}
	if want := outbound.Sign([]byte(secret), stamp, got.body); got.header.Get("X-Nacho-Signature") != want {
		t.Errorf("%s: X-Nacho-Signature = %q, want %q", got.call.Type, got.header.Get("X-Nacho-Signature"), want)
	}
	if got.header.Get("X-Nacho-Event") != string(got.call.Type) || got.header.Get("X-Nacho-Delivery-Id") != got.call.DeliveryId.String() {
		t.Errorf("%s: headers %v", got.call.Type, got.header)
	}
}

// allEventTypes are every type a bot can subscribe to.
var allEventTypes = []string{
	"message.created", "message.changed", "message.deleted", "reaction.added", "reaction.removed", "bot.added",
	"bot.removed", "member.joined", "member.left", "bot.mentioned",
}

// A bot that subscribed hears of each kind of thing that happens in the conversations it belongs to, with the data
// as it reads it, signed with the secret of its subscription, and of nothing that happens elsewhere, in another
// space or by its own doing (docs/specification.md 3.26).
func TestASubscribedBotIsToldWhatHappensInItsConversations(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Watcher")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	token := a.token(t, ada, acme, bot.Id, allScopes...).Secret
	receiver := a.eventReceiver(t)

	created := a.call(t, ada, http.MethodPost, botPath(acme, bot.Id, "/event-subscriptions"), object{"url": receiver.url, "eventTypes": allEventTypes})
	subscribed := into[openapi.CreatedEventSubscription](t, created, http.StatusCreated)
	if location := created.header.Get("Location"); location != subscriptionPath(acme, bot.Id, subscribed.Subscription.Id) {
		t.Errorf("Location = %q", location)
	}
	subscription := subscribed.Subscription
	if subscription.State != openapi.EventSubscriptionStateActive || subscription.BotId != bot.Id || subscription.Url != receiver.url ||
		len(subscription.EventTypes) != len(allEventTypes) || subscription.CreatedBy.Name != "Ada" || len(subscribed.Secret) < 32 {
		t.Errorf("created = %+v, with a secret of %d characters", subscribed.Subscription, len(subscribed.Secret))
	}
	// The address was asked first, signed with the new secret, which the receiver cannot know yet.
	challenge := receiver.awaitOne(t, openapi.CallChallenge)
	signed(t, challenge, subscribed.Secret)
	if challenge.call.SubscriptionId != subscription.Id || challenge.call.BotId != bot.Id || challenge.call.SpaceId != acme.Id {
		t.Errorf("challenge = %+v", challenge.call)
	}
	// The database keeps the secret sealed, and the audit log neither the secret nor the address.
	if n := a.count(t, "select count(*) from event_subscriptions where position(convert_to($1, 'UTF8') in secret) > 0", subscribed.Secret); n != 0 {
		t.Error("the database keeps the secret in the clear")
	}
	if n := a.count(t, "select count(*) from audit_events where data::text like '%' || $1 || '%' or data::text like '%localhost%'", subscribed.Secret); n != 0 {
		t.Error("the audit log keeps the secret or the address")
	}
	if n := a.count(t, "select count(*) from audit_events where action = 'subscription.created' and target_id = $1", bot.Id); n != 1 {
		t.Errorf("%d audit events of the subscription, want 1 with the bot as target", n)
	}

	// Another space with a subscribed bot of its own hears nothing of acme.
	eve := a.person(t, "eve")
	globex := a.space(t, eve, "globex")
	stranger := a.bot(t, eve, globex, "Stranger")
	a.addTo(t, eve, globex, a.mainChannel(t, eve, globex).Id, stranger.Id)
	elsewhere := a.eventReceiver(t)
	a.subscribe(t, eve, globex, stranger.Id, object{"url": elsewhere.url, "eventTypes": allEventTypes})

	a.startWorker(t)
	// The call goes to a server outside, which does not hear when a status ends.
	a.setsStatus(t, mia, acme, object{"emoji": "🌴"})
	said := a.say(t, mia, acme, general.Id, "hello <@"+bot.Id.String()+">")
	created1 := receiver.awaitOne(t, openapi.CallMessageCreated)
	mentioned := receiver.awaitOne(t, openapi.CallBotMentioned)
	for _, got := range []eventReceived{created1, mentioned} {
		signed(t, got, subscribed.Secret)
		call := got.call
		if call.Message == nil || call.Message.Id != said.Id || call.Message.Body != said.Body || call.Message.Author.Id != miaMember.Id || call.Message.Author.CustomStatus != nil ||
			call.Revision == nil || *call.Revision != call.Message.Revision || call.ConversationId == nil || *call.ConversationId != general.Id ||
			call.ActorId == nil || *call.ActorId != miaMember.Id || call.SubscriptionId != subscription.Id || call.BotId != bot.Id {
			t.Errorf("%s = %+v", call.Type, call)
		}
	}
	if created1.call.DeliveryId == mentioned.call.DeliveryId {
		t.Error("two calls share a delivery ID")
	}
	if strings.Contains(string(created1.body), "@example.com") {
		t.Error("a call carries an email address")
	}

	a.edit(t, mia, acme, general.Id, said.Id, "hello again")
	if changed := receiver.awaitOne(t, openapi.CallMessageChanged).call; changed.Message == nil || changed.Message.Body != "hello again" || changed.Message.EditedAt == nil {
		t.Errorf("message.changed = %+v", changed)
	}
	if got := a.call(t, ada, http.MethodPut, reactionPath(acme, general.Id, said.Id, "👍"), nil); got.status != http.StatusOK {
		t.Fatalf("react: status %d", got.status)
	}
	if added := receiver.awaitOne(t, openapi.CallReactionAdded).call; added.Reaction == nil || added.Reaction.Emoji != "👍" || added.Message == nil || len(added.Message.Reactions) != 1 {
		t.Errorf("reaction.added = %+v", added)
	}
	if got := a.call(t, ada, http.MethodDelete, reactionPath(acme, general.Id, said.Id, "👍"), nil); got.status != http.StatusNoContent {
		t.Fatalf("take the reaction back: status %d", got.status)
	}
	receiver.awaitOne(t, openapi.CallReactionRemoved)
	if got := a.call(t, mia, http.MethodDelete, messagePath(acme, general.Id, said.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d", got.status)
	}
	if deleted := receiver.awaitOne(t, openapi.CallMessageDeleted).call; deleted.Message == nil || deleted.Message.Body != "" || deleted.Message.DeletedAt == nil {
		t.Errorf("message.deleted = %+v", deleted)
	}

	ops := a.channel(t, ada, acme, "ops", nil)
	a.addTo(t, ada, acme, ops.Id, bot.Id)
	if added := receiver.awaitOne(t, openapi.CallBotAdded).call; added.ConversationId == nil || *added.ConversationId != ops.Id || added.Member == nil || added.Member.Id != bot.Id {
		t.Errorf("bot.added = %+v", added)
	}
	a.addTo(t, ada, acme, ops.Id, miaMember.Id)
	if joined := receiver.awaitOne(t, openapi.CallMemberJoined).call; joined.Member == nil || joined.Member.Id != miaMember.Id || joined.Member.Name != "Mia" || joined.ActorId == nil {
		t.Errorf("member.joined = %+v", joined)
	}
	if got := a.call(t, mia, http.MethodDelete, conversationMemberPath(acme, ops.Id, miaMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d", got.status)
	}
	if left := receiver.awaitOne(t, openapi.CallMemberLeft).call; left.Member == nil || left.Member.Id != miaMember.Id {
		t.Errorf("member.left = %+v", left)
	}
	if got := a.call(t, ada, http.MethodDelete, conversationMemberPath(acme, ops.Id, bot.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove the bot: status %d", got.status)
	}
	if removed := receiver.awaitOne(t, openapi.CallBotRemoved).call; removed.ConversationId == nil || *removed.ConversationId != ops.Id || removed.Message != nil {
		t.Errorf("bot.removed = %+v", removed)
	}

	// Nothing of the bot's own doing, nothing where it does not belong: no call is even queued. That includes the
	// answer of a custom command that answers as the bot, though the person who ran the command acts.
	if got := a.botSays(t, token, acme, general.Id, "my own words"); got.status != http.StatusCreated {
		t.Fatalf("the bot says something: status %d", got.status)
	}
	system := a.commandReceiver(t, answers(`{"responseType":"in_channel","text":"pong"}`))
	a.customCommand(t, ada, acme, object{"name": "ping", "url": system.url, "botId": bot.Id})
	if ran := a.ran(t, mia, acme, general.Id, "/ping"); ran.Message == nil || ran.Message.Author.Id != bot.Id {
		t.Fatalf("/ping = %+v", ran)
	}
	a.say(t, ada, acme, ops.Id, "the bot is gone from here")
	if n := a.count(t, "select count(*) from event_deliveries where subscription_id = $1", subscription.Id); n != 10 {
		t.Errorf("%d calls queued, want the 10 the bot was told of", n)
	}
	if n := len(elsewhere.of(openapi.CallMessageCreated)) + len(elsewhere.of(openapi.CallBotAdded)); n != 0 {
		t.Errorf("the bot of another space heard %d calls of acme", n)
	}

	// The list of the last calls shows each with how it went, the newest first, never a body.
	eventually(t, "every call noted", func() bool {
		return a.count(t, "select count(*) from event_deliveries where subscription_id = $1 and state = 'delivered'", subscription.Id) == 10
	})
	listed := a.deliveries(t, ada, acme, bot.Id, subscription.Id)
	if len(listed) != 10 {
		t.Fatalf("%d calls listed, want 10", len(listed))
	}
	for _, delivery := range listed {
		if delivery.State != openapi.DeliveryDelivered || delivery.Attempts != 1 || delivery.Status == nil || *delivery.Status != http.StatusOK ||
			delivery.DurationMs == nil || delivery.Error != nil || delivery.FinishedAt == nil {
			t.Errorf("listed %+v", delivery)
		}
	}
	if listed[0].Type != openapi.CallBotRemoved {
		t.Errorf("the newest call listed is %s, want bot.removed", listed[0].Type)
	}
	one := into[openapi.EventDelivery](t, a.call(t, ada, http.MethodGet, subscriptionPath(acme, bot.Id, subscription.Id, "/deliveries/", listed[0].Id.String()), nil), http.StatusOK)
	if one.Id != listed[0].Id || one.State != openapi.DeliveryDelivered {
		t.Errorf("one call = %+v", one)
	}
	// The job keeps no text of a message.
	if n := a.count(t, "select count(*) from river.river_job where kind = 'event_delivery' and args::text like '%hello%'"); n != 0 {
		t.Error("a job of a call keeps the text of the message")
	}
}

// A bot that a workflow lets into a channel hears that it was added, as when somebody adds it by hand: when the
// workflow is switched on there, and when it is published with a step that names a channel the bot is not in yet. What
// a run sends, from worker, reaches the other bots of the channel and not the workflow's own (docs/specification.md
// 3.25, 3.26).
func TestABotThatAWorkflowLetsInHearsItAndTheOtherBotsHearItsRuns(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	ops := a.channel(t, ada, acme, "ops", nil)
	watcher := a.bot(t, ada, acme, "Watcher")
	a.addTo(t, ada, acme, ops.Id, watcher.Id)
	watching := a.eventReceiver(t)
	a.subscribe(t, ada, acme, watcher.Id, object{"url": watching.url, "eventTypes": []string{"message.created"}})
	standup := a.bot(t, ada, acme, "Standup")
	own := a.eventReceiver(t)
	subscription := a.subscribe(t, ada, acme, standup.Id, object{"url": own.url, "eventTypes": []string{"bot.added", "message.created"}}).Subscription

	workflow := a.workflow(t, ada, acme, "Standup", object{
		"botId": standup.Id, "steps": []object{sendStep("Plans for the week?", object{"kind": "channel", "conversationId": ops.Id})},
	})
	a.activate(t, ada, acme, workflow.Id, general.Id)
	if added := own.awaitOne(t, openapi.CallBotAdded).call; added.ConversationId == nil || *added.ConversationId != general.Id ||
		added.Member == nil || added.Member.Id != standup.Id || added.ActorId == nil {
		t.Errorf("bot.added when the workflow is switched on = %+v", added)
	}
	a.publish(t, ada, acme, workflow.Id)
	eventually(t, "bot.added for the channel of the step", func() bool { return len(own.of(openapi.CallBotAdded)) == 2 })
	if added := own.of(openapi.CallBotAdded)[1].call; added.ConversationId == nil || *added.ConversationId != ops.Id {
		t.Errorf("bot.added when the workflow is published = %+v", added)
	}

	if run := a.ended(t, ada, acme, a.start(t, ada, acme, general.Id, workflow.Id)); run.State != "succeeded" {
		t.Fatalf("run = %+v", run)
	}
	heard := watching.awaitOne(t, openapi.CallMessageCreated).call
	if heard.Message == nil || heard.Message.Author.Id != standup.Id || heard.Message.Body != "Plans for the week?" ||
		heard.ConversationId == nil || *heard.ConversationId != ops.Id || heard.Message.Label == nil ||
		heard.Message.Label.Name == nil || *heard.Message.Label.Name != "Standup" {
		t.Errorf("message.created of the run = %+v", heard)
	}
	if n := a.count(t, "select count(*) from event_deliveries where subscription_id = $1 and event_type = 'message.created'", subscription.Id); n != 0 {
		t.Errorf("the bot of the workflow was told of %d messages it sent itself", n)
	}
}

// A guest comes and goes through channels like anybody else, and the bots there hear it: a guest who enters through
// an invitation joins its channels, a member who becomes a guest leaves the main channel, and a guest who becomes a
// member again joins it, as whoever joins the space does (docs/specification.md 3.26).
func TestABotHearsOfGuestsComingAndGoing(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, sam, mia := a.person(t, "ada"), a.person(t, "sam"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	samMember := a.join(t, ada, acme, sam, "member").Id
	general := a.mainChannel(t, ada, acme)
	lobby := a.channel(t, ada, acme, "lobby", nil)
	bot := a.bot(t, ada, acme, "Watcher")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	a.addTo(t, ada, acme, lobby.Id, bot.Id)
	receiver := a.eventReceiver(t)
	subscription := a.subscribe(t, ada, acme, bot.Id, object{"url": receiver.url, "eventTypes": []string{"member.joined", "member.left"}}).Subscription
	a.startWorker(t)

	// call waits for the nth call of a kind and checks that it tells of the member in the conversation.
	call := func(kind openapi.EventCallType, n int, conversation, member uuid.UUID) {
		t.Helper()
		eventually(t, string(kind)+" of "+member.String(), func() bool { return len(receiver.of(kind)) >= n })
		got := receiver.of(kind)[n-1].call
		if got.ConversationId == nil || *got.ConversationId != conversation || got.Member == nil || got.Member.Id != member || got.ActorId == nil {
			t.Errorf("%s number %d = %+v", kind, n, got)
		}
	}

	miaMember := a.guest(t, ada, acme, mia, lobby.Id)
	call(openapi.CallMemberJoined, 1, lobby.Id, miaMember.Id)

	role := func(role string) {
		t.Helper()
		if got := a.call(t, ada, http.MethodPatch, memberPath(acme, samMember), object{"role": role}); got.status != http.StatusOK {
			t.Fatalf("make sam a %s: status %d, body %q", role, got.status, got.body)
		}
	}
	role("guest")
	call(openapi.CallMemberLeft, 1, general.Id, samMember)
	role("member")
	call(openapi.CallMemberJoined, 2, general.Id, samMember)

	if n := a.count(t, "select count(*) from event_deliveries where subscription_id = $1 and event_type like 'member.%'", subscription.Id); n != 3 {
		t.Errorf("%d calls of members coming and going, want 3", n)
	}
}

// A call that waits is made only if the bot may still read what it is about when it is made: a bot taken out of the
// conversation in the meantime hears that it was removed, and not what was said there before.
func TestACallIsMadeOnlyIfTheBotStillBelongsToTheConversation(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Watcher")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	receiver := a.eventReceiver(t)
	subscribed := a.subscribe(t, ada, acme, bot.Id, object{"url": receiver.url, "eventTypes": []string{"message.created", "bot.removed"}})
	// A second subscription hears only of messages; 120 finished calls of it lie in the list already.
	quietReceiver := a.eventReceiver(t)
	quiet := a.subscribe(t, ada, acme, bot.Id, object{"url": quietReceiver.url, "eventTypes": []string{"message.created"}})
	a.sql(t, `insert into event_deliveries (space_id, id, subscription_id, event_type, state, created_at, finished_at)
		select $1, gen_random_uuid(), $2, 'message.created', 'delivered', now() - interval '1 hour', now() - interval '1 hour'
		from generate_series(1, 120)`, acme.Id, quiet.Subscription.Id)

	// Queued while worker is not running, then the bot goes before the call is made.
	a.say(t, ada, acme, general.Id, "for the bot's eyes")
	if got := a.call(t, ada, http.MethodDelete, conversationMemberPath(acme, general.Id, bot.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove the bot: status %d", got.status)
	}
	a.startWorker(t)
	receiver.awaitOne(t, openapi.CallBotRemoved)
	// The removal arrived; the worker notes it once its answer is in.
	eventually(t, "the calls of the message settled and the removal noted", func() bool {
		return a.count(t, "select count(*) from event_deliveries where event_type = 'message.created' and state = 'dropped'") == 2 &&
			a.count(t, "select count(*) from event_deliveries where subscription_id = $1 and event_type = 'bot.removed' and state = 'delivered'", subscribed.Subscription.Id) == 1
	})
	if got := append(receiver.of(openapi.CallMessageCreated), quietReceiver.of(openapi.CallMessageCreated)...); len(got) != 0 {
		t.Errorf("the bot heard what was said after it was taken out: %+v", got[0].call)
	}
	listed := a.deliveries(t, ada, acme, bot.Id, subscribed.Subscription.Id)
	states := map[openapi.EventCallType]openapi.EventDeliveryState{}
	for _, delivery := range listed {
		states[delivery.Type] = delivery.State
	}
	if states[openapi.CallMessageCreated] != openapi.DeliveryDropped || states[openapi.CallBotRemoved] != openapi.DeliveryDelivered {
		t.Errorf("states = %v", states)
	}
	// Of the finished calls only the last 100 stay, also when a call is dropped.
	if n := a.count(t, "select count(*) from event_deliveries where subscription_id = $1", quiet.Subscription.Id); n != 100 {
		t.Errorf("%d calls of the quiet subscription kept, want the last 100", n)
	}
	if got := a.call(t, ada, http.MethodDelete, subscriptionPath(acme, bot.Id, quiet.Subscription.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove the quiet subscription: status %d", got.status)
	}

	// A call that disabling finished while it was under way stays finished, and its job ends without a retry.
	a.addTo(t, ada, acme, general.Id, bot.Id)
	receiver.mu.Lock()
	receiver.arrived, receiver.hold = make(chan openapi.EventCall, 1), make(chan struct{})
	receiver.mu.Unlock()
	receiver.answer(http.StatusServiceUnavailable)
	a.say(t, ada, acme, general.Id, "under way")
	underWay := receive(t, "the call under way", receiver.arrived)
	a.sql(t, "update event_deliveries set state = 'failed', finished_at = now() where id = $1", underWay.DeliveryId)
	close(receiver.hold)
	eventually(t, "the job of the call ended", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'event_delivery' and state = 'completed' and args->>'deliveryId' = $1", underWay.DeliveryId.String()) == 1
	})
	if n := a.count(t, "select count(*) from event_deliveries where id = $1 and state = 'failed' and attempts = 0", underWay.DeliveryId); n != 1 {
		t.Error("a call finished while under way was noted again")
	}
	receiver.mu.Lock()
	receiver.arrived, receiver.hold = nil, nil
	receiver.mu.Unlock()
	receiver.answer(http.StatusOK)

	// The job noting a call and a removal of its subscription take turns instead of waiting for each other.
	slow := a.eventReceiver(t)
	slow.answer(http.StatusServiceUnavailable)
	slow.arrived, slow.hold = make(chan openapi.EventCall, 1), make(chan struct{})
	doomed := a.subscribe(t, ada, acme, bot.Id, object{"url": slow.url, "eventTypes": []string{"message.created"}})
	a.say(t, ada, acme, general.Id, "while it is removed")
	noting := receive(t, "the call of the doomed subscription", slow.arrived)
	removing := a.database.Owner(t)
	removed, err := removing.Begin(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := removed.Exec(context.Background(), "select 1 from event_subscriptions where id = $1 for no key update", doomed.Subscription.Id); err != nil {
		t.Fatal(err)
	}
	close(slow.hold)
	// The job waits for the removal's lock of the subscription (without the fix it took the subscription for key share
	// and waited only for its update, and the delete below then deadlocked with it).
	eventually(t, "the job waiting for the removal", func() bool {
		return a.count(t, "select count(*) from pg_stat_activity where $1 = any(pg_blocking_pids(pid))", removing.PgConn().PID()) > 0
	})
	if _, err := removed.Exec(context.Background(), "delete from event_subscriptions where id = $1", doomed.Subscription.Id); err != nil {
		t.Fatalf("remove the subscription while its call is noted: %v", err)
	}
	if err := removed.Commit(context.Background()); err != nil {
		t.Fatalf("commit the removal: %v", err)
	}
	// On its first attempt: a deadlock would have aborted the job, and River would have tried again.
	eventually(t, "the job of the removed subscription's call ended", func() bool {
		return a.count(t, `select count(*) from river.river_job where kind = 'event_delivery' and state = 'completed'
			and attempt = 1 and args->>'deliveryId' = $1`, noting.DeliveryId.String()) == 1
	})

	// A subscription removed while a change queues its calls is left out, and the change goes through: the removal
	// commits while the message waits for it.
	other := a.eventReceiver(t)
	second := a.subscribe(t, ada, acme, bot.Id, object{"url": other.url, "eventTypes": []string{"message.created"}})
	remover := a.database.Owner(t)
	removal, err := remover.Begin(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := removal.Exec(context.Background(), "delete from event_subscriptions where id = $1", second.Subscription.Id); err != nil {
		t.Fatal(err)
	}
	sent := a.requestAsync(ada.client, http.MethodPost, conversationPath(acme, general.Id, "/messages"), a.writing(),
		`{"clientId":"`+uuid.NewString()+`","body":"while it goes"}`)
	// The message holds the subscription for key share, which waits for the delete.
	eventually(t, "the message waiting for the removal", func() bool {
		select {
		case got := <-sent:
			t.Fatalf("the message did not wait for the removal: status %d, %v", got.answer.status, got.err)
		default:
		}
		return a.count(t, "select count(*) from pg_stat_activity where $1 = any(pg_blocking_pids(pid))", remover.PgConn().PID()) > 0
	})
	if err := removal.Commit(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := answered(t, "the message", sent); got.status != http.StatusCreated {
		t.Errorf("a message while its bot's subscription was removed: status %d, body %q", got.status, got.body)
	}

	// A secret the application's keys no longer open: the call fails without being made, and counts as a failure.
	eventually(t, "the calls before delivered", func() bool {
		return a.count(t, "select count(*) from event_deliveries where subscription_id = $1 and state = 'pending'", subscribed.Subscription.Id) == 0
	})
	before := len(receiver.of(openapi.CallMessageCreated))
	a.sql(t, "update event_subscriptions set secret = '\\x00'::bytea where id = $1", subscribed.Subscription.Id)
	a.say(t, ada, acme, general.Id, "unsigned")
	eventually(t, "the failed attempt", func() bool {
		return a.count(t, "select count(*) from event_deliveries where subscription_id = $1 and error = 'error' and attempts = 1", subscribed.Subscription.Id) == 1
	})
	if got := receiver.of(openapi.CallMessageCreated); len(got) != before {
		t.Error("a call was made without its secret")
	}
	if got := a.subscription(t, ada, acme, bot.Id, subscribed.Subscription.Id); got.FailingSince == nil {
		t.Error("a call without its secret does not count as failed")
	}

	// A bot removed from the space takes its subscriptions with it, and their calls that wait.
	if got := a.call(t, ada, http.MethodDelete, botPath(acme, bot.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove the bot from the space: status %d", got.status)
	}
	if n := a.count(t, "select count(*) from event_subscriptions where member_id = $1", bot.Id); n != 0 {
		t.Errorf("%d subscriptions outlive their bot", n)
	}
}

// A call that fails is retried; one that is delivered ends the run of failures. A retry after the call's day is given
// up without a call. Once every call has failed for a day, the subscription is disabled, the owners and whoever
// created it are told in a direct message of the bot, and enabling it again asks the address the challenge and starts
// with a resync that reaches back to the earliest gap the address was not told of.
func TestAFailingSubscriptionIsRetriedThenDisabledAndCanBeEnabledAgain(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member")
	a.spaceSettings(t, ada, acme, object{"membersMayManageBots": true})
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Watcher")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	receiver := a.eventReceiver(t)
	// Mia creates it, so she is told besides the owner.
	subscribed := a.subscribe(t, mia, acme, bot.Id, object{"url": receiver.url, "eventTypes": []string{"message.created"}})
	subscription := subscribed.Subscription
	// waitForRetries waits until n failed calls of the subscription wait for their next attempt: until then River
	// still holds their jobs.
	waitForRetries := func(n int) {
		t.Helper()
		eventually(t, "calls waiting for their retry", func() bool {
			return a.count(t, `select count(*) from river.river_job where kind = 'event_delivery' and state = 'retryable'
				and args->>'subscriptionId' = $1`, subscription.Id) >= n
		})
	}
	// retryNow makes the n calls that wait for their retry come at once, as River's JobRetry does; aged also makes them a
	// day old.
	retryNow := func(n int, aged bool) {
		t.Helper()
		waitForRetries(n)
		created := "created_at"
		if aged {
			created = "now() - interval '25 hours'"
		}
		a.sql(t, `update river.river_job set state = 'available', scheduled_at = now(), created_at = `+created+`
			where kind = 'event_delivery' and state = 'retryable' and args->>'subscriptionId' = $1`, subscription.Id)
	}

	receiver.answer(http.StatusInternalServerError)
	a.startWorker(t)
	a.say(t, ada, acme, general.Id, "first")
	eventually(t, "the first attempt", func() bool {
		listed := a.deliveries(t, ada, acme, bot.Id, subscription.Id)
		return len(listed) == 1 && listed[0].Attempts == 1
	})
	failed := a.deliveries(t, ada, acme, bot.Id, subscription.Id)[0]
	if failed.State != openapi.DeliveryPending || failed.Status == nil || *failed.Status != 500 || failed.Error == nil || *failed.Error != openapi.EventDeliveryErrorStatus {
		t.Errorf("after a failed attempt: %+v", failed)
	}
	if got := a.subscription(t, ada, acme, bot.Id, subscription.Id); got.FailingSince == nil || got.State != openapi.EventSubscriptionStateActive {
		t.Errorf("after a failed call: %+v", got)
	}

	// Retried with the same delivery ID, and delivered: the run of failures is over.
	receiver.answer(http.StatusNoContent)
	retryNow(1, false)
	eventually(t, "the retried call", func() bool {
		listed := a.deliveries(t, ada, acme, bot.Id, subscription.Id)
		return listed[0].State == openapi.DeliveryDelivered
	})
	calls := receiver.of(openapi.CallMessageCreated)
	if len(calls) != 2 || calls[0].call.DeliveryId != calls[1].call.DeliveryId {
		t.Errorf("%d calls of the message, want 2 with one delivery ID", len(calls))
	}
	if got := a.deliveries(t, ada, acme, bot.Id, subscription.Id)[0]; got.Attempts != 2 || *got.Status != http.StatusNoContent {
		t.Errorf("after the retry: %+v", got)
	}
	if got := a.subscription(t, ada, acme, bot.Id, subscription.Id); got.FailingSince != nil {
		t.Errorf("a delivered call leaves the run of failures: %v", got.FailingSince)
	}

	// Calls fail again. One failure after a run of failures that began over a day ago disables nothing: only a call
	// that is given up after its day does, if nothing was delivered meanwhile either.
	receiver.answer(http.StatusBadGateway)
	a.say(t, ada, acme, general.Id, "second")
	a.say(t, ada, acme, general.Id, "more")
	eventually(t, "the failures", func() bool {
		return a.count(t, "select count(*) from event_deliveries where subscription_id = $1 and state = 'pending' and attempts = 1", subscription.Id) == 2
	})
	a.sql(t, "update event_subscriptions set failing_since = now() - interval '25 hours' where id = $1", subscription.Id)
	retryNow(2, false)
	eventually(t, "the second attempts", func() bool {
		return a.count(t, "select count(*) from event_deliveries where subscription_id = $1 and state = 'pending' and attempts = 2", subscription.Id) == 2
	})
	if got := a.subscription(t, ada, acme, bot.Id, subscription.Id); got.State != openapi.EventSubscriptionStateActive {
		t.Fatalf("one more failure disabled the subscription: %+v", got)
	}
	// A pause before the failures, whose resync never arrived, left an earlier gap.
	a.sql(t, "update event_subscriptions set gap_since = now() - interval '30 hours' where id = $1", subscription.Id)
	// Their day is over: the retries are given up without a call, and as nothing was delivered for a day, the
	// subscription is disabled.
	calledBefore := len(receiver.of(openapi.CallMessageCreated))
	retryNow(2, true)
	eventually(t, "the subscription disabled", func() bool {
		return a.subscription(t, ada, acme, bot.Id, subscription.Id).State == openapi.EventSubscriptionStateDisabled
	})
	// What waits is finished: those calls failed, and none of them comes after enabling it again.
	eventually(t, "the waiting calls finished", func() bool {
		return a.count(t, "select count(*) from event_deliveries where subscription_id = $1 and state = 'failed' and attempts = 2", subscription.Id) == 2
	})
	if got := len(receiver.of(openapi.CallMessageCreated)); got != calledBefore {
		t.Errorf("%d retries were made after their day", got-calledBefore)
	}
	// The owner and whoever created it are told, each in a direct message of the bot, marked as the application's.
	for _, who := range []*person{ada, mia} {
		var notice openapi.Message
		eventually(t, "the notice to "+who.name, func() bool {
			for _, conversation := range a.conversations(t, who, acme) {
				if conversation.Kind != openapi.Dm || !slices.ContainsFunc(conversation.Participants, func(m openapi.MemberRef) bool { return m.Id == bot.Id }) {
					continue
				}
				if history := a.history(t, who, acme, conversation.Id, ""); len(history) == 1 {
					notice = history[0]
					return true
				}
			}
			return false
		})
		if notice.Author.Id != bot.Id || notice.Label == nil || notice.Label.Emoji == nil || !strings.Contains(notice.Body, "**localhost**") ||
			!strings.Contains(notice.Body, a.origin+"/s/acme/integrations") || strings.Contains(notice.Body, "/events") {
			t.Errorf("notice to %s = %+v", who.name, notice)
		}
	}
	// While it is disabled, nothing is queued.
	before := a.count(t, "select count(*) from event_deliveries where subscription_id = $1", subscription.Id)
	a.say(t, ada, acme, general.Id, "third")
	if after := a.count(t, "select count(*) from event_deliveries where subscription_id = $1", subscription.Id); after != before {
		t.Errorf("a disabled subscription queued %d calls", after-before)
	}

	// Enabling asks the address again; one that does not answer the challenge stays disabled.
	receiver.mu.Lock()
	receiver.challenge = func(context.Context, string) string { return "wrong" }
	receiver.mu.Unlock()
	if got := a.call(t, mia, http.MethodPut, subscriptionPath(acme, bot.Id, subscription.Id, "/activation"), nil); !got.failed(t, http.StatusBadGateway, "challenge_failed") {
		t.Fatalf("enable with a wrong answer: status %d, body %q", got.status, got.body)
	}
	// The secret is replaced while the address is asked: the answer to the old one does not count, and the address is
	// asked again with the new one.
	var rotated openapi.CreatedEventSubscription
	rotate := func(ctx context.Context, value string) string {
		got, err := a.tryRequest(ctx, ada.client, http.MethodPost, subscriptionPath(acme, bot.Id, subscription.Id, "/secrets"), a.writing(), "")
		receiver.mu.Lock()
		defer receiver.mu.Unlock()
		if err == nil && got.status == http.StatusOK {
			_ = json.Unmarshal(got.body, &rotated)
		}
		receiver.challenge = func(_ context.Context, value string) string { return value }
		return value
	}
	receiver.mu.Lock()
	receiver.challenge = rotate
	receiver.mu.Unlock()
	receiver.answer(http.StatusOK)
	challenged := len(receiver.of(openapi.CallChallenge))
	enabled := into[openapi.EventSubscription](t, a.call(t, mia, http.MethodPut, subscriptionPath(acme, bot.Id, subscription.Id, "/activation"), nil), http.StatusOK)
	if enabled.State != openapi.EventSubscriptionStateActive || enabled.DisabledAt != nil || enabled.FailingSince != nil {
		t.Errorf("enabled = %+v", enabled)
	}
	receiver.mu.Lock()
	secret := rotated.Secret
	receiver.mu.Unlock()
	challenges := receiver.of(openapi.CallChallenge)
	if len(challenges) != challenged+2 || secret == "" {
		t.Fatalf("%d challenges while the secret changed, want 2", len(challenges)-challenged)
	}
	signed(t, challenges[len(challenges)-1], secret)
	resync := receiver.awaitOne(t, openapi.CallResync)
	signed(t, resync, secret)
	// The gap reaches back to the earliest one the address was not told of.
	if call := resync.call; call.ConversationId != nil || call.Message != nil || call.GapStart == nil || call.GapEnd == nil ||
		time.Since(*call.GapStart) < 29*time.Hour || time.Since(*call.GapEnd) > time.Minute {
		t.Errorf("resync = %+v", call)
	}
	// The resync itself is noted once its answer is in, and the gap it names is told.
	eventually(t, "nothing waiting", func() bool {
		return a.count(t, "select count(*) from event_deliveries where subscription_id = $1 and state = 'pending'", subscription.Id) == 0
	})
	if n := a.count(t, "select count(*) from event_subscriptions where id = $1 and gap_since is null", subscription.Id); n != 1 {
		t.Error("the gap the resync named is still noted")
	}
	if got := len(receiver.of(openapi.CallMessageCreated)); got != calledBefore {
		t.Errorf("%d calls from before were made after enabling", got-calledBefore)
	}
	if n := a.count(t, "select count(*) from audit_events where action = 'subscription.enabled' and actor_id = $1", miaMember.Id); n != 1 {
		t.Errorf("%d audit events of enabling", n)
	}

	// A call whose retry comes after its day is given up without a call, whatever its subscription. The jobs of calls
	// finished when it was disabled may still wait for their turn, so this one is named by its delivery ID.
	receiver.answer(http.StatusServiceUnavailable)
	a.say(t, ada, acme, general.Id, "fourth")
	var fourth string
	eventually(t, "the attempt", func() bool {
		err := a.Owner(t).QueryRow(context.Background(), `select id::text from event_deliveries
			where subscription_id = $1 and state = 'pending' and attempts = 1`, subscription.Id).Scan(&fourth)
		return err == nil
	})
	eventually(t, "the call waiting for its retry", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'event_delivery' and state = 'retryable' and args->>'deliveryId' = $1", fourth) == 1
	})
	calledBefore = len(receiver.of(openapi.CallMessageCreated))
	a.sql(t, `update river.river_job set state = 'available', created_at = now() - interval '25 hours', scheduled_at = now()
		where kind = 'event_delivery' and state = 'retryable' and args->>'deliveryId' = $1`, fourth)
	eventually(t, "the call given up", func() bool {
		return a.count(t, "select count(*) from event_deliveries where id = $1 and state = 'failed' and attempts = 1", fourth) == 1
	})
	if got := len(receiver.of(openapi.CallMessageCreated)); got != calledBefore {
		t.Error("a retry after its day was made")
	}
	// River notes the end of a job after the job returned; a call given up while others were delivered disables nothing.
	eventually(t, "the job given up", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'event_delivery' and state = 'cancelled' and args->>'deliveryId' = $1", fourth) == 1
	})
	if got := a.subscription(t, ada, acme, bot.Id, subscription.Id); got.State != openapi.EventSubscriptionStateActive {
		t.Errorf("a call given up after a run of failures shorter than a day disabled the subscription: %+v", got)
	}
}

// A call queued before its subscription was disabled is not made once it is enabled again, also one that disabling
// left waiting because the change that queued it committed only afterwards: only the resync comes.
func TestACallFromBeforeDisablingIsNotMadeAfterEnablingAgain(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Watcher")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	receiver := a.eventReceiver(t)
	subscription := a.subscribe(t, ada, acme, bot.Id, object{"url": receiver.url, "eventTypes": []string{"message.created"}}).Subscription

	// Queued while worker is not running; then disabled as worker does it, while the call still waits.
	a.say(t, ada, acme, general.Id, "from before")
	a.sql(t, `update event_subscriptions set disabled_at = now(), failing_since = now() - interval '25 hours',
		generation = generation + 1, version = version + 1 where id = $1`, subscription.Id)
	enabled := into[openapi.EventSubscription](t, a.call(t, ada, http.MethodPut, subscriptionPath(acme, bot.Id, subscription.Id, "/activation"), nil), http.StatusOK)
	if enabled.State != openapi.EventSubscriptionStateActive {
		t.Fatalf("enabled = %+v", enabled)
	}
	a.startWorker(t)
	receiver.awaitOne(t, openapi.CallResync)
	eventually(t, "the call from before dropped", func() bool {
		return a.count(t, "select count(*) from event_deliveries where subscription_id = $1 and event_type = 'message.created' and state = 'dropped'", subscription.Id) == 1
	})
	if got := receiver.of(openapi.CallMessageCreated); len(got) != 0 {
		t.Errorf("a call from before the subscription was disabled was made after enabling it: %+v", got[0].call)
	}
	// What happens from then on is told.
	a.say(t, ada, acme, general.Id, "from now on")
	if got := receiver.awaitOne(t, openapi.CallMessageCreated).call; got.Message == nil || got.Message.Body != "from now on" {
		t.Errorf("after enabling: %+v", got)
	}
}

// A call whose job River would discard after its last attempt is given up first, so that its row does not wait for
// good, and without counting against the address. A failing address gives up by the time long before its last
// attempt; the test lets it get there in one, as the database or a run cut short would after many.
func TestACallIsGivenUpAtItsLastAttempt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Watcher")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	receiver := a.eventReceiver(t)
	subscription := a.subscribe(t, ada, acme, bot.Id, object{"url": receiver.url, "eventTypes": []string{"message.created"}}).Subscription

	receiver.answer(http.StatusInternalServerError)
	a.say(t, ada, acme, general.Id, "the last attempt")
	a.sql(t, "update river.river_job set max_attempts = 1 where kind = 'event_delivery' and args->>'subscriptionId' = $1", subscription.Id.String())
	// Its calls have failed for over a day: a call given up as failed would disable it.
	a.sql(t, "update event_subscriptions set failing_since = now() - interval '25 hours' where id = $1", subscription.Id)
	a.startWorker(t)
	receiver.awaitOne(t, openapi.CallMessageCreated)
	eventually(t, "the job discarded", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'event_delivery' and state = 'discarded' and args->>'subscriptionId' = $1", subscription.Id.String()) == 1
	})
	if n := a.count(t, "select count(*) from event_deliveries where subscription_id = $1 and state = 'failed' and finished_at is not null and attempts = 1", subscription.Id); n != 1 {
		t.Error("the call of a discarded job is not given up")
	}
	if n := a.count(t, "select count(*) from event_subscriptions where id = $1 and disabled_at is null", subscription.Id); n != 1 {
		t.Error("giving up after the last attempt disabled the subscription")
	}
}

// The resync after enabling a disabled subscription reaches back to the oldest call that was not made, queued before
// the first failure. A retry that comes after its day, after worker stood still, is given up without disabling the
// subscription: nobody knows whether its address still fails.
func TestTheResyncAfterEnablingReachesBackToTheOldestCallLeftOut(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Watcher")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	receiver := a.eventReceiver(t)
	receiver.answer(http.StatusServiceUnavailable)
	subscription := a.subscribe(t, ada, acme, bot.Id, object{"url": receiver.url, "eventTypes": []string{"message.created"}}).Subscription
	// Queued while worker is not running, so both are older than the first failure.
	a.say(t, ada, acme, general.Id, "first")
	a.say(t, ada, acme, general.Id, "second")
	a.startWorker(t)
	eventually(t, "both waiting for their retry", func() bool {
		return a.count(t, `select count(*) from river.river_job where kind = 'event_delivery' and state = 'retryable'
			and args->>'subscriptionId' = $1`, subscription.Id.String()) == 2
	})
	var first, second string
	err := a.Owner(t).QueryRow(context.Background(), `select (array_agg(id::text order by created_at, id))[1], (array_agg(id::text order by created_at, id))[2]
		from event_deliveries where subscription_id = $1 and event_type = 'message.created'`, subscription.Id).Scan(&first, &second)
	if err != nil {
		t.Fatal(err)
	}
	// retryLate makes the retry of a call come now, after the call's day.
	retryLate := func(delivery string) {
		t.Helper()
		a.sql(t, `update river.river_job set state = 'available', created_at = now() - interval '25 hours', scheduled_at = now()
			where kind = 'event_delivery' and state = 'retryable' and args->>'deliveryId' = $1`, delivery)
	}
	// The failures began a day ago.
	a.sql(t, "update event_subscriptions set failing_since = failing_since - interval '25 hours' where id = $1", subscription.Id)

	// After a standstill: the first call's last attempt was hours ago. Given up, and nothing disabled.
	a.sql(t, "update event_deliveries set attempted_at = attempted_at - interval '3 hours' where id = $1", first)
	retryLate(first)
	eventually(t, "the first given up", func() bool {
		return a.count(t, "select count(*) from event_deliveries where id = $1 and state = 'failed'", first) == 1
	})
	if got := a.subscription(t, ada, acme, bot.Id, subscription.Id); got.State != openapi.EventSubscriptionStateActive {
		t.Fatalf("a retry after a standstill disabled the subscription: %+v", got)
	}

	// The second was queued a day ago, before the failures began, and failed just now: given up, it disables.
	a.sql(t, "update event_deliveries set created_at = created_at - interval '25 hours 1 minute' where id = $1", second)
	retryLate(second)
	eventually(t, "the subscription disabled", func() bool {
		return a.subscription(t, ada, acme, bot.Id, subscription.Id).State == openapi.EventSubscriptionStateDisabled
	})
	receiver.answer(http.StatusOK)
	into[openapi.EventSubscription](t, a.call(t, ada, http.MethodPut, subscriptionPath(acme, bot.Id, subscription.Id, "/activation"), nil), http.StatusOK)
	resync := receiver.awaitOne(t, openapi.CallResync).call
	if resync.GapStart == nil || a.count(t, "select count(*) from event_deliveries where id = $1 and created_at = $2", second, *resync.GapStart) != 1 {
		t.Errorf("the resync reaches back to %v, want when the oldest call left out was queued", resync.GapStart)
	}
}

// A new address starts without the failures of the old one. What an attempt came to at an address the subscription
// no longer has counts toward neither, and the call's next attempt goes to the address it has now.
func TestANewAddressStartsWithoutTheFailuresOfTheOldOne(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Watcher")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	failing, healthy := a.eventReceiver(t), a.eventReceiver(t)
	failing.answer(http.StatusServiceUnavailable)
	subscribed := a.subscribe(t, ada, acme, bot.Id, object{"url": failing.url, "eventTypes": []string{"message.created"}})
	target := subscriptionPath(acme, bot.Id, subscribed.Subscription.Id)
	// retryNow makes the call that waits for its retry come at once.
	retryNow := func(body string) {
		t.Helper()
		retrying := `from river.river_job where kind = 'event_delivery' and state = 'retryable' and args->>'subscriptionId' = $1`
		eventually(t, "the retry of "+body, func() bool {
			return a.count(t, "select count(*) "+retrying, subscribed.Subscription.Id.String()) == 1
		})
		a.sql(t, "update river.river_job set state = 'available', scheduled_at = now() where id in (select id "+retrying+")", subscribed.Subscription.Id.String())
	}
	a.startWorker(t)

	a.say(t, ada, acme, general.Id, "first")
	eventually(t, "the failure", func() bool {
		return a.subscription(t, ada, acme, bot.Id, subscribed.Subscription.Id).FailingSince != nil
	})
	current := a.subscription(t, ada, acme, bot.Id, subscribed.Subscription.Id)
	moved := into[openapi.EventSubscription](t, a.call(t, ada, http.MethodPatch, target, object{"url": healthy.url}, ifMatch(current.Etag)), http.StatusOK)
	if moved.FailingSince != nil {
		t.Errorf("the new address keeps the failures of the old one: %v", moved.FailingSince)
	}
	// What the old address may have missed since they began is a gap, which the new address is told of at once: a
	// resync under way to the old one, or one it failed, would not reach the new one.
	if resync := healthy.awaitOne(t, openapi.CallResync).call; resync.GapStart == nil || !resync.GapStart.Equal(*current.FailingSince) {
		t.Errorf("resync at the new address = %+v, want the gap from %v", resync, *current.FailingSince)
	}
	eventually(t, "the gap told", func() bool {
		return a.count(t, "select count(*) from event_subscriptions where id = $1 and gap_since is null", subscribed.Subscription.Id) == 1
	})
	retryNow("first")
	if got := healthy.awaitOne(t, openapi.CallMessageCreated).call; got.Message == nil || got.Message.Body != "first" {
		t.Errorf("the retry at the new address = %+v", got)
	}

	// An attempt under way while the address changes: its failure says nothing about the new address.
	healthy.mu.Lock()
	healthy.arrived, healthy.hold = make(chan openapi.EventCall, 1), make(chan struct{})
	healthy.mu.Unlock()
	healthy.answer(http.StatusServiceUnavailable)
	a.say(t, ada, acme, general.Id, "second")
	underWay := receive(t, "the call under way", healthy.arrived)
	failing.answer(http.StatusOK)
	back := into[openapi.EventSubscription](t, a.call(t, ada, http.MethodPatch, target, object{"url": failing.url}, ifMatch(moved.Etag)), http.StatusOK)
	close(healthy.hold)
	eventually(t, "the attempt noted", func() bool {
		return a.count(t, "select count(*) from event_deliveries where id = $1 and state = 'pending' and attempts = 1", underWay.DeliveryId) == 1
	})
	if got := a.subscription(t, ada, acme, bot.Id, subscribed.Subscription.Id); got.FailingSince != nil || got.Etag != back.Etag {
		t.Errorf("a failure at the address before counts toward the one now: %+v", got)
	}
	retryNow("second")
	eventually(t, "the retry at the address now", func() bool {
		return a.count(t, "select count(*) from event_deliveries where id = $1 and state = 'delivered' and attempts = 2", underWay.DeliveryId) == 1
	})
	// Besides the first attempt of the first, before the address changed.
	if got := failing.of(openapi.CallMessageCreated); len(got) != 2 || got[1].call.DeliveryId != underWay.DeliveryId {
		t.Errorf("%d calls at the address now, want the first attempt of the first and the retry of the second", len(got))
	}

	// An attempt under way while the secret is replaced: an address that knows the new one rejects the old signature,
	// which says nothing about it either.
	failing.mu.Lock()
	failing.arrived, failing.hold = make(chan openapi.EventCall, 1), make(chan struct{})
	failing.mu.Unlock()
	failing.answer(http.StatusUnauthorized)
	a.say(t, ada, acme, general.Id, "third")
	signedBefore := receive(t, "the call signed with the old secret", failing.arrived)
	if got := a.call(t, ada, http.MethodPost, target+"/secrets", nil); got.status != http.StatusOK {
		t.Fatalf("new secret: status %d, body %q", got.status, got.body)
	}
	close(failing.hold)
	eventually(t, "the attempt with the old secret noted", func() bool {
		return a.count(t, "select count(*) from event_deliveries where id = $1 and state = 'pending' and attempts = 1 and status = 401", signedBefore.DeliveryId) == 1
	})
	if got := a.subscription(t, ada, acme, bot.Id, subscribed.Subscription.Id); got.FailingSince != nil {
		t.Errorf("a failure signed with the secret before counts toward the one now: %+v", got)
	}
}

// Whoever created a subscription hears that it was disabled only while they may still manage bots: not once they have
// become a guest, nor once the Space has taken the right from members or from their role. The owners hear it all the same
// (docs/specification.md 3.26).
func TestTheNoticeGoesToTheCreatorOnlyWhileTheyMayManageBots(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, sam := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "sam")
	max, nora := a.person(t, "max"), a.person(t, "nora")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member")
	a.join(t, ada, acme, sam, "member")
	a.joinWith(t, ada, acme, max, openapi.IntegrationsManage)
	noraMember := a.joinWith(t, ada, acme, nora, openapi.IntegrationsManage)
	a.spaceSettings(t, ada, acme, object{"membersMayManageBots": true})
	bot := a.bot(t, ada, acme, "Watcher")
	receiver := a.eventReceiver(t)
	byMia := a.subscribe(t, mia, acme, bot.Id, object{"url": receiver.url, "eventTypes": []string{"message.created"}}).Subscription
	bySam := a.subscribe(t, sam, acme, bot.Id, object{"url": receiver.url, "eventTypes": []string{"message.created"}}).Subscription
	byMax := a.subscribe(t, max, acme, bot.Id, object{"url": receiver.url, "eventTypes": []string{"message.created"}}).Subscription
	byNora := a.subscribe(t, nora, acme, bot.Id, object{"url": receiver.url, "eventTypes": []string{"message.created"}}).Subscription
	a.startWorker(t)
	// disable disables a subscription as worker does, with the job of the notice, and waits until the notice is out.
	disable := func(subscription uuid.UUID, sent int) {
		t.Helper()
		a.sql(t, `with disabled as (
				update event_subscriptions set disabled_at = now(), generation = generation + 1, version = version + 1
				where id = $1 returning space_id, id, disabled_at)
			insert into river.river_job (kind, args, max_attempts)
			select 'event_subscription_notice', jsonb_build_object('spaceId', space_id, 'subscriptionId', id, 'disabledAt', disabled_at), 25
			from disabled`, subscription)
		eventually(t, "the notice sent", func() bool {
			return a.count(t, "select count(*) from river.river_job where kind = 'event_subscription_notice' and state = 'completed'") == sent
		})
	}

	// Mia has become a guest, while members may still manage bots.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, miaMember.Id), object{"role": "guest"}); got.status != http.StatusOK {
		t.Fatalf("make mia a guest: status %d, body %q", got.status, got.body)
	}
	disable(byMia.Id, 1)
	// Nor may Nora with her role any more, while members may.
	a.allow(t, ada, acme, a.member(t, ada, acme, noraMember).CustomRole.Id, openapi.MessagesModerate)
	disable(byNora.Id, 2)
	// Members may no longer manage bots, so Sam may not either. Max may by his role.
	a.spaceSettings(t, ada, acme, object{"membersMayManageBots": false})
	disable(bySam.Id, 3)
	disable(byMax.Id, 4)
	notices := func(who *person) int {
		n := 0
		for _, conversation := range a.conversations(t, who, acme) {
			if conversation.Kind == openapi.Dm && slices.ContainsFunc(conversation.Participants, func(m openapi.MemberRef) bool { return m.Id == bot.Id }) {
				n += len(a.history(t, who, acme, conversation.Id, ""))
			}
		}
		return n
	}
	if n := notices(ada); n != 4 {
		t.Errorf("the owner got %d notices, want 4", n)
	}
	if n := notices(max); n != 1 {
		t.Errorf("max, who may manage bots by his role, got %d notices, want 1", n)
	}
	for _, who := range []*person{mia, sam, nora} {
		if n := notices(who); n != 0 {
			t.Errorf("%s, who may no longer manage bots, got %d notices", who.name, n)
		}
	}
}

// A new secret, like a new address, starts without the failures of before: an address that knows it may have rejected
// only the old one. A retry signed with the old secret that comes after its day is then given up without disabling the
// subscription, and what the address may have missed since the failures began stays a gap.
func TestANewSecretStartsWithoutTheFailuresOfBefore(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Watcher")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	receiver := a.eventReceiver(t)
	subscription := a.subscribe(t, ada, acme, bot.Id, object{"url": receiver.url, "eventTypes": []string{"message.created"}}).Subscription
	target := subscriptionPath(acme, bot.Id, subscription.Id)
	receiver.answer(http.StatusUnauthorized)
	a.startWorker(t)

	// Its calls have failed for over a day, the last attempt a moment ago, signed with the secret that goes now.
	a.sql(t, "update event_subscriptions set failing_since = now() - interval '25 hours' where id = $1", subscription.Id)
	a.say(t, ada, acme, general.Id, "signed with the old secret")
	retrying := `from river.river_job where kind = 'event_delivery' and state = 'retryable' and args->>'subscriptionId' = $1`
	eventually(t, "the retry of the call", func() bool { return a.count(t, "select count(*) "+retrying, subscription.Id.String()) == 1 })
	before := a.subscription(t, ada, acme, bot.Id, subscription.Id)
	if before.FailingSince == nil {
		t.Fatal("the failures were not noted")
	}
	reissued := into[openapi.CreatedEventSubscription](t, a.call(t, ada, http.MethodPost, target+"/secrets", nil), http.StatusOK)
	if reissued.Subscription.FailingSince != nil {
		t.Errorf("the new secret keeps the failures of the old one: %v", reissued.Subscription.FailingSince)
	}
	if n := a.count(t, "select count(*) from event_subscriptions where id = $1 and gap_since = $2", subscription.Id, *before.FailingSince); n != 1 {
		t.Error("the failures before the new secret left no gap")
	}

	a.sql(t, "update river.river_job set state = 'available', scheduled_at = now(), created_at = now() - interval '25 hours' where id in (select id "+retrying+")", subscription.Id.String())
	eventually(t, "the call given up", func() bool {
		return a.count(t, "select count(*) from event_deliveries where subscription_id = $1 and state = 'failed'", subscription.Id) == 1
	})
	if got := a.subscription(t, ada, acme, bot.Id, subscription.Id); got.State != openapi.EventSubscriptionStateActive {
		t.Errorf("a retry signed with the old secret disabled the subscription: %+v", got)
	}
}

// A change that pauses a subscription which was disabled and enabled again since the change read it queues the resync of
// the pause with the generation the subscription has now, so that the resync is made and not dropped as a call from
// before the disabling.
func TestThePauseOfASubscriptionEnabledAgainMeanwhileIsTold(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Watcher")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	receiver := a.eventReceiver(t)
	subscription := a.subscribe(t, ada, acme, bot.Id, object{"url": receiver.url, "eventTypes": []string{"message.created"}}).Subscription
	a.sql(t, `insert into event_deliveries (space_id, id, subscription_id, event_type)
		select $1, gen_random_uuid(), $2, 'message.created' from generate_series(1, 1000)`, acme.Id, subscription.Id)
	// As if it had been disabled and enabled again between the change reading it and pausing it: the pause finds a later
	// generation than the change read.
	a.sql(t, `create function pretend_enabled_again() returns trigger language plpgsql as $$
		begin new.generation := old.generation + 1; return new; end $$`)
	a.sql(t, `create trigger pretend_enabled_again before update of paused_until on event_subscriptions
		for each row execute function pretend_enabled_again()`)

	a.say(t, ada, acme, general.Id, "one too many")
	if n := a.count(t, `select count(*) from river.river_job j join event_subscriptions s on s.id = (j.args->>'subscriptionId')::uuid
		where j.kind = 'event_delivery' and j.args->>'type' = 'resync' and s.paused_until is not null
		and coalesce((j.args->>'generation')::integer, 0) = s.generation`); n != 1 {
		t.Errorf("%d resyncs of the pause carry the generation the subscription has now, want 1", n)
	}
}

// A call still waiting long after its day lost its job, as when River gave it up after its last attempt and the pod died
// before the job finished the call. The next call of its subscription that finishes ends it as not made, so that it
// neither waits for good nor counts toward the pause.
func TestACallWhoseJobWasLostIsFinishedLater(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Watcher")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	receiver := a.eventReceiver(t)
	subscription := a.subscribe(t, ada, acme, bot.Id, object{"url": receiver.url, "eventTypes": []string{"message.created"}}).Subscription
	a.sql(t, `insert into event_deliveries (space_id, id, subscription_id, event_type, attempts, created_at)
		values ($1, gen_random_uuid(), $2, 'message.created', 0, now() - interval '49 hours'),
		       ($1, gen_random_uuid(), $2, 'message.created', 3, now() - interval '49 hours'),
		       ($1, gen_random_uuid(), $2, 'message.created', 1, now() - interval '47 hours')`, acme.Id, subscription.Id)
	a.startWorker(t)
	a.say(t, ada, acme, general.Id, "a call that finishes")
	receiver.awaitOne(t, openapi.CallMessageCreated)
	eventually(t, "the lost calls finished", func() bool {
		return a.count(t, "select count(*) from event_deliveries where subscription_id = $1 and finished_at is not null and created_at < now() - interval '48 hours'", subscription.Id) == 2
	})
	if n := a.count(t, `select count(*) from event_deliveries where subscription_id = $1 and created_at < now() - interval '48 hours'
		and ((attempts = 0 and state = 'dropped') or (attempts = 3 and state = 'failed'))`, subscription.Id); n != 2 {
		t.Error("a lost call that was attempted did not end as failed, or one that was not as dropped")
	}
	// One whose day may still be running in a worker that stood still waits on.
	if n := a.count(t, "select count(*) from event_deliveries where subscription_id = $1 and state = 'pending' and attempts = 1", subscription.Id); n != 1 {
		t.Error("a call that may still have its job was finished")
	}
}

// Before a subscription is created or gets a new address, the address must answer the challenge with its value;
// otherwise nothing is stored. Neither an address the guard refuses nor an installation without outbound
// integrations gets a subscription.
func TestTheAddressMustAnswerTheChallenge(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	bot := a.bot(t, ada, acme, "Watcher")
	path := botPath(acme, bot.Id, "/event-subscriptions")
	receiver := a.eventReceiver(t)

	receiver.mu.Lock()
	receiver.challenge = func(context.Context, string) string { return "something else" }
	receiver.mu.Unlock()
	if got := a.call(t, ada, http.MethodPost, path, object{"url": receiver.url, "eventTypes": []string{"bot.mentioned"}}); !got.failed(t, http.StatusBadGateway, "challenge_failed") ||
		strings.Contains(string(got.body), "localhost") {
		t.Errorf("a wrong answer: status %d, body %q", got.status, got.body)
	}
	silent := a.eventReceiver(t)
	silent.mu.Lock()
	silent.challenge = func(context.Context, string) string { return "" }
	silent.mu.Unlock()
	if got := a.call(t, ada, http.MethodPost, path, object{"url": silent.url, "eventTypes": []string{"bot.mentioned"}}); !got.failed(t, http.StatusBadGateway, "challenge_failed") {
		t.Errorf("no value: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from event_subscriptions"); n != 0 {
		t.Errorf("%d subscriptions stored without an answer", n)
	}

	for name, body := range map[string]object{
		"a private address":     {"url": "http://10.0.0.1/events", "eventTypes": []string{"bot.mentioned"}},
		"another scheme":        {"url": "ftp://example.com/events", "eventTypes": []string{"bot.mentioned"}},
		"credentials":           {"url": "https://user:pass@example.com/events", "eventTypes": []string{"bot.mentioned"}},
		"no type":               {"url": receiver.url, "eventTypes": []string{}},
		"an unknown type":       {"url": receiver.url, "eventTypes": []string{"message.updated"}},
		"a type nobody chooses": {"url": receiver.url, "eventTypes": []string{"resync"}},
	} {
		if got := a.call(t, ada, http.MethodPost, path, body); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	if got := a.call(t, ada, http.MethodPost, path, object{"url": "http://10.0.0.1/events", "eventTypes": []string{"bot.mentioned"}}); !slices.Contains(got.fields(t), "url: not_allowed") {
		t.Errorf("a private address: fields %v", got.fields(t))
	}

	// A new address answers the challenge first, signed with the secret the subscription has.
	receiver.mu.Lock()
	receiver.challenge = func(_ context.Context, value string) string { return value }
	receiver.mu.Unlock()
	subscribed := a.subscribe(t, ada, acme, bot.Id, object{"url": receiver.url, "eventTypes": []string{"bot.mentioned"}})
	moved := a.eventReceiver(t)
	moved.mu.Lock()
	moved.challenge = func(context.Context, string) string { return "nope" }
	moved.mu.Unlock()
	target := subscriptionPath(acme, bot.Id, subscribed.Subscription.Id)
	if got := a.call(t, ada, http.MethodPatch, target, object{"url": moved.url}, ifMatch(subscribed.Subscription.Etag)); !got.failed(t, http.StatusBadGateway, "challenge_failed") {
		t.Errorf("a new address without the answer: status %d, body %q", got.status, got.body)
	}
	if got := a.subscription(t, ada, acme, bot.Id, subscribed.Subscription.Id); got.Url != receiver.url {
		t.Errorf("the address changed without the answer: %s", got.Url)
	}
	moved.mu.Lock()
	moved.challenge = func(_ context.Context, value string) string { return value }
	moved.mu.Unlock()
	changed := a.call(t, ada, http.MethodPatch, target, object{"url": moved.url, "eventTypes": []string{"bot.mentioned", "message.created"}}, ifMatch(subscribed.Subscription.Etag))
	updated := into[openapi.EventSubscription](t, changed, http.StatusOK)
	if updated.Url != moved.url || !slices.Equal(updated.EventTypes, []openapi.EventType{openapi.EventMessageCreated, openapi.EventBotMentioned}) || changed.header.Get("ETag") != updated.Etag {
		t.Errorf("updated = %+v", updated)
	}
	signed(t, moved.of(openapi.CallChallenge)[1], subscribed.Secret)
	if got := a.call(t, ada, http.MethodPatch, target, object{"eventTypes": []string{"bot.added"}}, ifMatch(subscribed.Subscription.Etag)); !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
		t.Errorf("an outdated version: status %d", got.status)
	}
	if got := a.call(t, ada, http.MethodPatch, target, object{"eventTypes": []string{"bot.added"}}); !got.failed(t, http.StatusPreconditionRequired, "precondition_required") {
		t.Errorf("without If-Match: status %d", got.status)
	}
	if n := a.count(t, "select count(*) from audit_events where action = 'subscription.updated' and data->'changed' = '[\"url\", \"eventTypes\"]'::jsonb"); n != 1 {
		t.Errorf("%d audit events of the change, want 1 naming the fields", n)
	}
	// A new secret while a new address is asked: the answer to the old secret does not count.
	third := a.eventReceiver(t)
	third.challenge = func(ctx context.Context, value string) string {
		_, _ = a.tryRequest(ctx, ada.client, http.MethodPost, target+"/secrets", a.writing(), "")
		return value
	}
	if got := a.call(t, ada, http.MethodPatch, target, object{"url": third.url}, ifMatch(updated.Etag)); !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
		t.Errorf("a new address asked with the secret before: status %d, body %q", got.status, got.body)
	}
	if got := a.subscription(t, ada, acme, bot.Id, subscribed.Subscription.Id); got.Url != moved.url {
		t.Errorf("the address changed after a challenge with the old secret: %s", got.Url)
	}

	// An installation that switched outbound integrations off creates none and queues no call.
	off := newAppFrom(t, installation.Settings{
		Registration: installation.Registration{Mode: installation.RegistrationOpen}, SpaceCreation: installation.SpaceCreationEveryone,
	}, false)
	bea := off.person(t, "bea")
	initech := off.space(t, bea, "initech")
	quiet := off.bot(t, bea, initech, "Quiet")
	answering := off.eventReceiver(t)
	if got := off.call(t, bea, http.MethodPost, botPath(initech, quiet.Id, "/event-subscriptions"), object{"url": answering.url, "eventTypes": []string{"bot.added"}}); !got.failed(t, http.StatusConflict, "integrations_off") {
		t.Errorf("without outbound integrations: status %d, body %q", got.status, got.body)
	}
	if answering.count() != 0 {
		t.Error("an installation without outbound integrations called the address")
	}
}

// More than 1000 calls waiting pause a subscription for a minute: nothing new is queued, and after the pause the
// address first hears a resync.
func TestASubscriptionWithTooManyWaitingCallsPauses(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Watcher")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	receiver := a.eventReceiver(t)
	subscription := a.subscribe(t, ada, acme, bot.Id, object{"url": receiver.url, "eventTypes": []string{"message.created"}}).Subscription
	// A thousand calls that wait for an address that has fallen behind.
	a.sql(t, `insert into event_deliveries (space_id, id, subscription_id, event_type)
		select $1, gen_random_uuid(), $2, 'message.created' from generate_series(1, 1000)`, acme.Id, subscription.Id)

	// Locked for a change at that moment, the subscription is not paused, and the message does not wait for it: its
	// call is queued after all.
	changer := a.database.Owner(t)
	change, err := changer.Begin(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := change.Exec(context.Background(), "select 1 from event_subscriptions where id = $1 for no key update", subscription.Id); err != nil {
		t.Fatal(err)
	}
	sent := a.requestAsync(ada.client, http.MethodPost, conversationPath(acme, general.Id, "/messages"), a.writing(),
		`{"clientId":"`+uuid.NewString()+`","body":"while it is locked"}`)
	select {
	case got := <-sent:
		if got.err != nil || got.answer.status != http.StatusCreated {
			t.Errorf("a message while the subscription is locked: status %d, body %q, %v", got.answer.status, got.answer.body, got.err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the message waited for the lock of the subscription")
	}
	if err := change.Rollback(context.Background()); err != nil {
		t.Fatal(err)
	}
	if n := a.count(t, "select count(*) from event_deliveries where subscription_id = $1 and event_type = 'message.created'", subscription.Id); n != 1001 {
		t.Errorf("%d calls of messages wait, want the thousand and the one queued while it was locked", n)
	}

	a.say(t, ada, acme, general.Id, "one too many")
	paused := a.subscription(t, ada, acme, bot.Id, subscription.Id)
	if paused.State != openapi.EventSubscriptionStatePaused || paused.PausedUntil == nil || time.Until(*paused.PausedUntil) > time.Minute || time.Until(*paused.PausedUntil) < 50*time.Second {
		t.Errorf("after the thousand-and-first: %+v", paused)
	}
	a.say(t, ada, acme, general.Id, "while paused")
	if n := a.count(t, "select count(*) from event_deliveries where subscription_id = $1 and event_type = 'message.created'", subscription.Id); n != 1001 {
		t.Errorf("%d calls of messages wait, want only those from before the pause", n)
	}
	if n := a.count(t, "select count(*) from river.river_job where kind = 'event_delivery' and args->>'type' = 'resync' and scheduled_at > now() + interval '50 seconds'"); n != 1 {
		t.Errorf("%d resyncs after the pause, want 1", n)
	}
	if n := a.count(t, "select count(*) from event_subscriptions where id = $1 and gap_since = paused_until - interval '1 minute'", subscription.Id); n != 1 {
		t.Error("the pause noted no gap from its start")
	}

	// The pause is over and the queue has drained: the resync comes first, then what happens from then on.
	a.sql(t, "delete from event_deliveries where subscription_id = $1 and event_type = 'message.created'", subscription.Id)
	a.sql(t, "update event_subscriptions set paused_until = now() where id = $1", subscription.Id)
	a.sql(t, "update river.river_job set state = 'available', scheduled_at = now() where kind = 'event_delivery' and state in ('scheduled', 'retryable')")
	a.startWorker(t)
	// The gap begins with the call that was left out, when the pause began.
	if resync := receiver.awaitOne(t, openapi.CallResync).call; resync.GapStart == nil || resync.GapEnd == nil || resync.GapEnd.Sub(*resync.GapStart) != time.Minute {
		t.Errorf("resync after the pause = %+v", resync)
	}
	eventually(t, "the gap told", func() bool {
		return a.count(t, "select count(*) from event_subscriptions where id = $1 and gap_since is null", subscription.Id) == 1
	})
	a.say(t, ada, acme, general.Id, "after the pause")
	if got := receiver.awaitOne(t, openapi.CallMessageCreated).call; got.Message == nil || got.Message.Body != "after the pause" {
		t.Errorf("after the pause: %+v", got)
	}

	// A pause while the address was not told of an earlier gap yet: its resync names the gap from that beginning, and
	// clears it when it arrives.
	a.sql(t, "update event_subscriptions set gap_since = now() - interval '1 hour' where id = $1", subscription.Id)
	a.sql(t, `insert into event_deliveries (space_id, id, subscription_id, event_type)
		select $1, gen_random_uuid(), $2, 'message.created' from generate_series(1, 1000)`, acme.Id, subscription.Id)
	a.say(t, ada, acme, general.Id, "too many again")
	resyncs := `from river.river_job where kind = 'event_delivery' and args->>'type' = 'resync' and state = 'scheduled'
		and (args->>'gapStart')::timestamptz = (select gap_since from event_subscriptions where id = $1)`
	if n := a.count(t, "select count(*) "+resyncs, subscription.Id); n != 1 {
		t.Fatalf("%d resyncs of the second pause name the earlier gap, want 1", n)
	}
	a.sql(t, "update event_subscriptions set paused_until = now() where id = $1", subscription.Id)
	a.sql(t, "update river.river_job set state = 'available', scheduled_at = now() where id in (select id "+resyncs+")", subscription.Id)
	eventually(t, "both gaps told", func() bool {
		return a.count(t, "select count(*) from event_subscriptions where id = $1 and gap_since is null", subscription.Id) == 1
	})
}

// Whoever may manage bots manages their subscriptions, at most five per bot, sends a test event and gives a
// subscription a new secret; a member without the right gets forbidden.
func TestSubscriptionsAreManagedByWhoeverManagesBots(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	bot := a.bot(t, ada, acme, "Watcher")
	receiver := a.eventReceiver(t)
	path := botPath(acme, bot.Id, "/event-subscriptions")

	if got := a.call(t, mia, http.MethodGet, path, nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("list as a member: status %d", got.status)
	}
	if got := a.call(t, mia, http.MethodPost, path, object{"url": receiver.url, "eventTypes": []string{"bot.added"}}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("create as a member: status %d", got.status)
	}
	if receiver.count() != 0 {
		t.Error("the address of somebody without the right was called")
	}
	if got := a.call(t, ada, http.MethodGet, botPath(acme, uuid.New(), "/event-subscriptions"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a bot that does not exist: status %d", got.status)
	}

	var first openapi.CreatedEventSubscription
	for i := range 5 {
		created := a.subscribe(t, ada, acme, bot.Id, object{"url": receiver.url, "eventTypes": []string{"bot.added"}})
		if i == 0 {
			first = created
		}
	}
	asked := receiver.count()
	if got := a.call(t, ada, http.MethodPost, path, object{"url": receiver.url, "eventTypes": []string{"bot.added"}}); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("the sixth: status %d, body %q", got.status, got.body)
	}
	if receiver.count() != asked {
		t.Error("the address of a sixth subscription was challenged")
	}
	listed := into[openapi.EventSubscriptionList](t, a.call(t, ada, http.MethodGet, path, nil), http.StatusOK)
	if len(listed.Items) != 5 || listed.Items[0].Id != first.Subscription.Id {
		t.Errorf("listed %d, the first %v", len(listed.Items), listed.Items[0].Id)
	}

	// A test event goes out at once, even without a conversation, and is in the list of calls.
	target := subscriptionPath(acme, bot.Id, first.Subscription.Id)
	tested := a.call(t, ada, http.MethodPost, target+"/deliveries", nil)
	delivery := into[openapi.EventDelivery](t, tested, http.StatusCreated)
	if delivery.Type != openapi.CallTest || delivery.State != openapi.DeliveryDelivered || delivery.Attempts != 1 || *delivery.Status != http.StatusOK ||
		tested.header.Get("Location") != target+"/deliveries/"+delivery.Id.String() {
		t.Errorf("test = %+v, Location %q", delivery, tested.header.Get("Location"))
	}
	signed(t, receiver.of(openapi.CallTest)[0], first.Secret)
	receiver.answer(http.StatusTeapot)
	if failed := into[openapi.EventDelivery](t, a.call(t, ada, http.MethodPost, target+"/deliveries", nil), http.StatusCreated); failed.State != openapi.DeliveryFailed || *failed.Status != http.StatusTeapot {
		t.Errorf("a failed test = %+v", failed)
	}
	if got := a.subscription(t, ada, acme, bot.Id, first.Subscription.Id); got.FailingSince != nil {
		t.Errorf("a failed test counts toward disabling: %v", got.FailingSince)
	}
	receiver.answer(http.StatusOK)
	// An answer too large for the server keeps its status.
	receiver.mu.Lock()
	receiver.body = []byte(strings.Repeat("a", 70<<10))
	receiver.mu.Unlock()
	large := into[openapi.EventDelivery](t, a.call(t, ada, http.MethodPost, target+"/deliveries", nil), http.StatusCreated)
	if large.State != openapi.DeliveryFailed || large.Status == nil || *large.Status != http.StatusOK || large.Error == nil || *large.Error != openapi.EventDeliveryErrorTooLarge {
		t.Errorf("a test answered with too much = %+v", large)
	}
	receiver.mu.Lock()
	receiver.body = nil
	receiver.mu.Unlock()

	// A new secret signs what comes from then on; the old one no longer does.
	reissued := into[openapi.CreatedEventSubscription](t, a.call(t, ada, http.MethodPost, target+"/secrets", nil), http.StatusOK)
	if reissued.Secret == first.Secret || reissued.Subscription.Id != first.Subscription.Id {
		t.Errorf("reissued: the same secret %t, subscription %s", reissued.Secret == first.Secret, reissued.Subscription.Id)
	}
	// A new secret is a new version: a form opened before saves nothing over it.
	if reissued.Subscription.Etag == first.Subscription.Etag {
		t.Error("a new secret keeps the ETag")
	}
	if got := a.call(t, ada, http.MethodPatch, target, object{"eventTypes": []string{"bot.removed"}}, ifMatch(first.Subscription.Etag)); !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
		t.Errorf("a change based on the version before the new secret: status %d", got.status)
	}
	a.call(t, ada, http.MethodPost, target+"/deliveries", nil)
	tests := receiver.of(openapi.CallTest)
	signed(t, tests[len(tests)-1], reissued.Secret)
	if n := a.count(t, "select count(*) from audit_events where action = 'subscription.reissued' and target_id = $1", bot.Id); n != 1 {
		t.Errorf("%d audit events of the new secret", n)
	}

	// Members manage them where the space lets them manage bots. Whoever loses the right while a test event is under
	// way notes nothing.
	a.spaceSettings(t, ada, acme, object{"membersMayManageBots": true})
	receiver.mu.Lock()
	receiver.arrived, receiver.hold = make(chan openapi.EventCall, 1), make(chan struct{})
	receiver.mu.Unlock()
	listedBefore := len(a.deliveries(t, ada, acme, bot.Id, first.Subscription.Id))
	tested2 := a.requestAsync(mia.client, http.MethodPost, target+"/deliveries", a.writing(), "")
	receive(t, "the test event at the address", receiver.arrived)
	a.spaceSettings(t, ada, acme, object{"membersMayManageBots": false})
	close(receiver.hold)
	if got := answered(t, "the test event", tested2); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a test event of somebody who lost the right meanwhile: status %d, body %q", got.status, got.body)
	}
	if after := len(a.deliveries(t, ada, acme, bot.Id, first.Subscription.Id)); after != listedBefore {
		t.Errorf("a test event of somebody who lost the right was noted: %d calls, before %d", after, listedBefore)
	}
	receiver.mu.Lock()
	receiver.arrived, receiver.hold = nil, nil
	receiver.mu.Unlock()
	a.spaceSettings(t, ada, acme, object{"membersMayManageBots": true})
	if got := a.call(t, mia, http.MethodDelete, target, nil); got.status != http.StatusNoContent {
		t.Errorf("remove as a member who may manage bots: status %d", got.status)
	}
	if got := a.call(t, ada, http.MethodGet, target, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a removed subscription: status %d", got.status)
	}
	if n := a.count(t, "select count(*) from event_deliveries where subscription_id = $1", first.Subscription.Id); n != 0 {
		t.Errorf("%d calls outlive their subscription", n)
	}
	if n := a.count(t, "select count(*) from audit_events where action = 'subscription.removed' and target_id = $1", bot.Id); n != 1 {
		t.Errorf("%d audit events of the removal", n)
	}
}

// What the issue asks for in the end: a bot that only runs an HTTP server answers a mention in a channel. It hears
// the mention through its subscription and answers through the API with its token.
func TestABotThatOnlyRunsAnHTTPServerAnswersAMention(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Helper")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	token := a.token(t, ada, acme, bot.Id, "messages:write").Secret
	receiver := a.eventReceiver(t)
	receiver.heard = make(chan openapi.EventCall, 4)
	a.subscribe(t, ada, acme, bot.Id, object{"url": receiver.url, "eventTypes": []string{"bot.mentioned"}})
	a.startWorker(t)

	question := a.say(t, mia, acme, general.Id, "<@"+bot.Id.String()+"> what time is it?")
	var call openapi.EventCall
	select {
	case call = <-receiver.heard:
	case <-time.After(20 * time.Second):
		t.Fatal("the bot heard nothing")
	}
	if call.Type != openapi.CallBotMentioned || call.Message == nil || call.Message.Id != question.Id {
		t.Fatalf("heard %+v", call)
	}
	answer := "<@" + call.Message.Author.Id.String() + "> it is time to ship"
	if got := a.botSays(t, token, acme, *call.ConversationId, answer); got.status != http.StatusCreated {
		t.Fatalf("the bot answers: status %d, body %q", got.status, got.body)
	}
	history := a.history(t, mia, acme, general.Id, "")
	if last := history[len(history)-1]; last.Author.Id != bot.Id || last.Body != answer {
		t.Errorf("the last message = %q by %s", last.Body, last.Author.Name)
	}
}
