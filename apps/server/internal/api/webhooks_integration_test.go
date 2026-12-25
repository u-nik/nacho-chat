//go:build integration

package api_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
)

func webhookPath(space openapi.Space, conversation, webhook uuid.UUID, rest ...string) string {
	return conversationPath(space, conversation, "/webhooks/", webhook.String()) + strings.Join(rest, "")
}

// webhook creates an incoming webhook of the channel as who and returns it with its address.
func (a *app) webhook(t *testing.T, who *person, space openapi.Space, channel uuid.UUID, body object) openapi.CreatedIncomingWebhook {
	t.Helper()
	created := a.call(t, who, http.MethodPost, conversationPath(space, channel, "/webhooks"), body)
	return into[openapi.CreatedIncomingWebhook](t, created, http.StatusCreated)
}

// hook calls the address of a webhook the way a script does: no cookie, no origin, no CSRF header, with a JSON body
// and the given headers.
func (a *app) hook(t *testing.T, address string, body any, header map[string]string) answer {
	t.Helper()
	encoded, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	return a.hookRaw(t, address, encoded, header)
}

// hookRaw calls the address of a webhook with the body as it is.
func (a *app) hookRaw(t *testing.T, address string, body []byte, header map[string]string) answer {
	t.Helper()
	path, found := strings.CutPrefix(address, a.origin)
	if !found {
		t.Fatalf("the address %q is not on the origin %q", address, a.origin)
	}
	all := map[string]string{"Content-Type": "application/json"}
	for name, value := range header {
		all[name] = value
	}
	return a.request(t, a.script(), http.MethodPost, path, all, bytes.NewReader(body))
}

// postHook calls the address of a webhook with a text and returns what was posted.
func (a *app) postHook(t *testing.T, address, text string) openapi.IncomingWebhookPosted {
	t.Helper()
	return into[openapi.IncomingWebhookPosted](t, a.hook(t, address, object{"text": text}, nil), http.StatusOK)
}

// A webhook posts into its channel as its bot, with one call and nothing but its address: no session, no token, no
// CSRF header, no origin. The answer names the message and where to find it (docs/specification.md 3.23).
func TestAWebhookPostsIntoItsChannelAsItsBot(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)

	created := a.call(t, ada, http.MethodPost, conversationPath(acme, general.Id, "/webhooks"), object{"bot": object{"name": "Alerts"}})
	alerts := into[openapi.CreatedIncomingWebhook](t, created, http.StatusCreated)
	if location := created.header.Get("Location"); location != webhookPath(acme, general.Id, alerts.Webhook.Id) {
		t.Errorf("Location = %q, want the route of the webhook", location)
	}
	if want := a.origin + "/hooks/" + alerts.Webhook.Id.String() + "/"; !strings.HasPrefix(alerts.Url, want) || len(alerts.Url) <= len(want) {
		t.Errorf("address = %q, want %s<secret>", alerts.Url, want)
	}
	if !alerts.Webhook.Active || alerts.Webhook.MentionChannel || alerts.Webhook.Bot.Name != "Alerts" || alerts.Webhook.CreatedBy.Name != "Ada" {
		t.Errorf("webhook = %+v", alerts.Webhook)
	}
	// The bot created with the webhook is a bot like any other, and in the channel.
	bots := into[openapi.BotList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/bots"), nil), http.StatusOK)
	if names := botNames(bots.Items); len(names) != 1 || names[0] != "Alerts" {
		t.Errorf("bots = %v, want the bot of the webhook", names)
	}
	if n := a.count(t, "select count(*) from conversation_members where space_id = $1 and conversation_id = $2 and member_id = $3",
		acme.Id, general.Id, alerts.Webhook.Bot.Id); n != 1 {
		t.Errorf("the bot of the webhook is %d times in the channel", n)
	}
	// The database keeps the hash of the secret, never the address.
	secret := alerts.Url[strings.LastIndex(alerts.Url, "/")+1:]
	if n := a.count(t, "select count(*) from incoming_webhooks where position(convert_to($1, 'UTF8') in secret_hash) > 0", secret); n != 0 {
		t.Error("the database keeps the secret of the address")
	}
	if n := a.count(t, "select count(*) from audit_events where data::text like '%' || $1 || '%'", secret); n != 0 {
		t.Error("the audit log keeps the secret of the address")
	}

	got := a.hook(t, alerts.Url, object{"text": "Deploy done", "username": "CI", "iconEmoji": "🚀"}, nil)
	posted := into[openapi.IncomingWebhookPosted](t, got, http.StatusOK)
	if got.header.Get("Set-Cookie") != "" || got.header.Get("Access-Control-Allow-Origin") != "" {
		t.Errorf("the answer sets a cookie or allows an origin: %v", got.header)
	}
	if !strings.Contains(posted.Permalink, "/"+acme.Slug+"/") || !strings.HasSuffix(posted.Permalink, posted.Id.String()) {
		t.Errorf("permalink = %q", posted.Permalink)
	}
	history := a.history(t, mia, acme, general.Id, "")
	last := history[len(history)-1]
	if last.Id != posted.Id || last.Body != "Deploy done" || last.Author.Id != alerts.Webhook.Bot.Id {
		t.Fatalf("last message = %+v, want the one of the webhook by its bot", last)
	}
	if last.Label == nil || last.Label.Name == nil || *last.Label.Name != "CI" || last.Label.Emoji == nil || *last.Label.Emoji != "🚀" {
		t.Errorf("label = %+v, want CI and 🚀", last.Label)
	}
	// Without username and iconEmoji, a message has no label; neither has one sent another way.
	plain := a.postHook(t, alerts.Url, "Just text")
	for _, message := range a.history(t, mia, acme, general.Id, "") {
		if message.Id == plain.Id && message.Label != nil {
			t.Errorf("a message without username and iconEmoji has the label %+v", message.Label)
		}
	}
	if said := a.say(t, mia, acme, general.Id, "thanks"); said.Label != nil {
		t.Errorf("a message of a member has the label %+v", said.Label)
	}
	// A preflight gets nothing that would let a page call the address.
	preflight := a.request(t, a.script(), http.MethodOptions, strings.TrimPrefix(alerts.Url, a.origin),
		map[string]string{"Origin": "https://evil.example", "Access-Control-Request-Method": "POST"}, nil)
	if preflight.status == http.StatusOK || preflight.header.Get("Access-Control-Allow-Origin") != "" {
		t.Errorf("preflight: status %d, header %v", preflight.status, preflight.header)
	}
}

// A wrong secret, an unknown webhook and an address that is no address at all get the same answer, and nothing
// else under /hooks/ falls through to the web client.
func TestAWrongSecretAndAnUnknownWebhookAnswerTheSame(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	alerts := a.webhook(t, ada, acme, general.Id, object{"bot": object{"name": "Alerts"}})
	secret := alerts.Url[strings.LastIndex(alerts.Url, "/")+1:]
	id := alerts.Webhook.Id.String()
	before := len(a.history(t, ada, acme, general.Id, ""))

	reference := a.hook(t, a.origin+"/hooks/"+uuid.NewString()+"/"+secret, object{"text": "planted"}, nil)
	if !reference.failed(t, http.StatusNotFound, "not_found") {
		t.Fatalf("unknown webhook: status %d, body %q", reference.status, reference.body)
	}
	// Another character in the middle: the last one holds two bits that decoding drops, so changing it there may name
	// the same secret.
	wrong := []byte(secret)
	if middle := len(wrong) / 2; wrong[middle] == 'A' {
		wrong[middle] = 'B'
	} else {
		wrong[middle] = 'A'
	}
	for name, address := range map[string]string{
		"a wrong secret":         a.origin + "/hooks/" + id + "/" + string(wrong),
		"a secret of another":    a.origin + "/hooks/" + id + "/nacho_" + strings.Repeat("A", 43),
		"no secret":              a.origin + "/hooks/" + id + "/",
		"an id that is no id":    a.origin + "/hooks/not-an-id/" + secret,
		"a path that goes on":    alerts.Url + "/more",
		"the secret of the path": a.origin + "/hooks/" + id,
	} {
		got := a.hook(t, address, object{"text": "planted"}, nil)
		if !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
			continue
		}
		if withoutRequestID(t, got.body) != withoutRequestID(t, reference.body) {
			t.Errorf("%s answers %q, an unknown webhook %q", name, got.body, reference.body)
		}
	}
	if got := a.request(t, a.script(), http.MethodGet, strings.TrimPrefix(alerts.Url, a.origin), nil, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("GET of the address: status %d, body %q", got.status, got.body)
	}
	if after := len(a.history(t, ada, acme, general.Id, "")); after != before {
		t.Errorf("refused calls posted %d messages", after-before)
	}
}

// Revoking ends a webhook for good; reissuing gives it a new address and ends the old one. Both are in the audit
// log, without the address.
func TestRevokingEndsAWebhookAndReissuingReplacesItsAddress(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	alerts := a.webhook(t, ada, acme, general.Id, object{"bot": object{"name": "Alerts"}})
	a.postHook(t, alerts.Url, "first")

	reissued := into[openapi.CreatedIncomingWebhook](t,
		a.call(t, ada, http.MethodPost, webhookPath(acme, general.Id, alerts.Webhook.Id, "/addresses"), nil), http.StatusOK)
	if reissued.Url == alerts.Url || reissued.Webhook.Id != alerts.Webhook.Id || reissued.Webhook.ReissuedAt == nil {
		t.Fatalf("reissued = %+v, want the same webhook with a new address", reissued)
	}
	if got := a.hook(t, alerts.Url, object{"text": "old"}, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the old address after reissuing: status %d, body %q", got.status, got.body)
	}
	a.postHook(t, reissued.Url, "new")

	revoked := into[openapi.IncomingWebhook](t,
		a.call(t, ada, http.MethodPut, webhookPath(acme, general.Id, alerts.Webhook.Id, "/revocation"), nil), http.StatusOK)
	if revoked.RevokedAt == nil || revoked.Active {
		t.Errorf("revoked = %+v", revoked)
	}
	if got := a.hook(t, reissued.Url, object{"text": "after"}, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a revoked webhook: status %d, body %q", got.status, got.body)
	}
	// Revoking again changes nothing; reissuing a revoked webhook is refused.
	again := into[openapi.IncomingWebhook](t,
		a.call(t, ada, http.MethodPut, webhookPath(acme, general.Id, alerts.Webhook.Id, "/revocation"), nil), http.StatusOK)
	if again.RevokedAt == nil || !again.RevokedAt.Equal(*revoked.RevokedAt) {
		t.Errorf("revoked again at %v, first at %v", again.RevokedAt, revoked.RevokedAt)
	}
	if got := a.call(t, ada, http.MethodPost, webhookPath(acme, general.Id, alerts.Webhook.Id, "/addresses"), nil); !got.failed(t, http.StatusConflict, "webhook_revoked") {
		t.Errorf("reissue a revoked webhook: status %d, body %q", got.status, got.body)
	}
	// It stays in the list, behind those that are not revoked; its bot stays a bot of the space.
	other := a.webhook(t, ada, acme, general.Id, object{"botId": alerts.Webhook.Bot.Id})
	list := into[openapi.IncomingWebhookList](t, a.call(t, ada, http.MethodGet, conversationPath(acme, general.Id, "/webhooks"), nil), http.StatusOK)
	if len(list.Items) != 2 || list.Items[0].Id != other.Webhook.Id || list.Items[1].Id != alerts.Webhook.Id {
		t.Errorf("list = %+v, want the active webhook, then the revoked one", list.Items)
	}
	a.postHook(t, other.Url, "the bot goes on")

	if got := a.audits(t, acme, "webhook.created"); got != 2 {
		t.Errorf("%d entries webhook.created, want 2", got)
	}
	if got := a.audits(t, acme, "webhook.reissued"); got != 1 {
		t.Errorf("%d entries webhook.reissued, want 1", got)
	}
	if got := a.audits(t, acme, "webhook.revoked"); got != 1 {
		t.Errorf("%d entries webhook.revoked, want 1", got)
	}
	for _, address := range []string{alerts.Url, reissued.Url} {
		secret := address[strings.LastIndex(address, "/")+1:]
		if n := a.count(t, "select count(*) from audit_events where data::text like '%' || $1 || '%'", secret); n != 0 {
			t.Error("the audit log keeps the secret of an address")
		}
	}
}

// An archived channel refuses what a webhook posts; taking the bot out of the channel stops the webhook until the
// bot is back; deleting the channel or removing the bot ends it.
func TestAWebhookStopsWithItsChannelAndItsBot(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	ops := a.channel(t, ada, acme, "ops", nil)
	alerts := a.webhook(t, ada, acme, ops.Id, object{"bot": object{"name": "Alerts"}})
	bot := alerts.Webhook.Bot.Id

	ops = a.conversation(t, ada, acme, ops.Id)
	if got := a.patchChannel(t, ada, acme, ops, object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}
	if got := a.hook(t, alerts.Url, object{"text": "into the archive"}, nil); !got.failed(t, http.StatusConflict, "conversation_archived") {
		t.Errorf("an archived channel: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPost, conversationPath(acme, ops.Id, "/webhooks"), object{"botId": bot}); !got.failed(t, http.StatusConflict, "conversation_archived") {
		t.Errorf("create a webhook in an archived channel: status %d, body %q", got.status, got.body)
	}
	if view := into[openapi.IncomingWebhook](t, a.call(t, ada, http.MethodGet, webhookPath(acme, ops.Id, alerts.Webhook.Id), nil), http.StatusOK); view.Active {
		t.Errorf("a webhook of an archived channel shows as active")
	}
	ops = a.conversation(t, ada, acme, ops.Id)
	if got := a.patchChannel(t, ada, acme, ops, object{"archived": false}); got.status != http.StatusOK {
		t.Fatalf("unarchive: status %d, body %q", got.status, got.body)
	}
	a.postHook(t, alerts.Url, "back")

	if got := a.call(t, ada, http.MethodDelete, conversationMemberPath(acme, ops.Id, bot), nil); got.status != http.StatusNoContent {
		t.Fatalf("take the bot out: status %d, body %q", got.status, got.body)
	}
	if got := a.hook(t, alerts.Url, object{"text": "outside"}, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the bot is out of the channel: status %d, body %q", got.status, got.body)
	}
	view := into[openapi.IncomingWebhook](t, a.call(t, ada, http.MethodGet, webhookPath(acme, ops.Id, alerts.Webhook.Id), nil), http.StatusOK)
	if view.Active {
		t.Errorf("a webhook whose bot is out of the channel shows as active")
	}
	a.addTo(t, ada, acme, ops.Id, bot)
	a.postHook(t, alerts.Url, "in again")

	// Removing the bot ends the webhook.
	other := a.webhook(t, ada, acme, ops.Id, object{"bot": object{"name": "Other"}})
	if got := a.call(t, ada, http.MethodDelete, botPath(acme, bot), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove the bot: status %d, body %q", got.status, got.body)
	}
	if got := a.hook(t, alerts.Url, object{"text": "gone"}, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the bot is removed: status %d, body %q", got.status, got.body)
	}
	view = into[openapi.IncomingWebhook](t, a.call(t, ada, http.MethodGet, webhookPath(acme, ops.Id, alerts.Webhook.Id), nil), http.StatusOK)
	if view.Active || view.Bot.Status != openapi.MemberStatusRemoved {
		t.Errorf("the webhook of a removed bot: active %v, bot %q", view.Active, view.Bot.Status)
	}
	// Deleting the channel ends every webhook of it.
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, ops.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete the channel: status %d, body %q", got.status, got.body)
	}
	if got := a.hook(t, other.Url, object{"text": "nowhere"}, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the channel is deleted: status %d, body %q", got.status, got.body)
	}
}

// The body is bounded, the text checked like that of any message, username and iconEmoji like a name and an emoji.
func TestAWebhookChecksWhatItIsSent(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	alerts := a.webhook(t, ada, acme, general.Id, object{"bot": object{"name": "Alerts"}})
	before := len(a.history(t, ada, acme, general.Id, ""))

	// Over 64 KiB, whatever it says.
	large := []byte(`{"text":"x","padding":"` + strings.Repeat("a", 64<<10) + `"}`)
	if got := a.hookRaw(t, alerts.Url, large, nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("a body over 64 KiB: status %d, body %q", got.status, got.body)
	}
	for name, body := range map[string]string{
		"no JSON":            "text=hello",
		"no object":          `["hello"]`,
		"two objects":        `{"text":"a"}{"text":"b"}`,
		"a text of a number": `{"text":5}`,
	} {
		if got := a.hookRaw(t, alerts.Url, []byte(body), nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	for name, test := range map[string]struct {
		body  object
		field string
	}{
		"no text":                  {object{}, "text: required"},
		"an empty text":            {object{"text": "   "}, "text: required"},
		"a text too long":          {object{"text": strings.Repeat("a", 10001)}, "text: too_long"},
		"an empty username":        {object{"text": "a", "username": ""}, "username: required"},
		"a username too long":      {object{"text": "a", "username": strings.Repeat("a", 81)}, "username: too_long"},
		"an icon that is no emoji": {object{"text": "a", "iconEmoji": "rocket"}, "iconEmoji: invalid"},
		"an empty icon":            {object{"text": "a", "iconEmoji": ""}, "iconEmoji: required"},
	} {
		got := a.hook(t, alerts.Url, test.body, nil)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
			continue
		}
		if fields := got.fields(t); len(fields) != 1 || fields[0] != test.field {
			t.Errorf("%s: fields %v, want %s", name, fields, test.field)
		}
	}
	for name, key := range map[string]string{"too long": strings.Repeat("k", 256), "with a space": "a b"} {
		got := a.hook(t, alerts.Url, object{"text": "a"}, map[string]string{"Idempotency-Key": key})
		if !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("an Idempotency-Key %s: status %d, body %q", name, got.status, got.body)
		}
	}
	if after := len(a.history(t, ada, acme, general.Id, "")); after != before {
		t.Errorf("refused calls posted %d messages", after-before)
	}
	// Exactly 10,000 characters are a message.
	a.postHook(t, alerts.Url, strings.Repeat("ä", 10000))
}

// The same Idempotency-Key again returns the message of the first call and posts nothing; another key, or another
// webhook with the same key, posts anew.
func TestTheSameIdempotencyKeyPostsOnce(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	alerts := a.webhook(t, ada, acme, general.Id, object{"bot": object{"name": "Alerts"}})
	twin := a.webhook(t, ada, acme, general.Id, object{"botId": alerts.Webhook.Bot.Id})
	before := len(a.history(t, ada, acme, general.Id, ""))

	key := map[string]string{"Idempotency-Key": "build-4711"}
	first := into[openapi.IncomingWebhookPosted](t, a.hook(t, alerts.Url, object{"text": "Build 4711 passed"}, key), http.StatusOK)
	again := into[openapi.IncomingWebhookPosted](t, a.hook(t, alerts.Url, object{"text": "Build 4711 passed"}, key), http.StatusOK)
	if again.Id != first.Id || again.Permalink != first.Permalink {
		t.Errorf("the same key again posted %s, first %s", again.Id, first.Id)
	}
	other := into[openapi.IncomingWebhookPosted](t, a.hook(t, alerts.Url, object{"text": "Build 4712 passed"},
		map[string]string{"Idempotency-Key": "build-4712"}), http.StatusOK)
	elsewhere := into[openapi.IncomingWebhookPosted](t, a.hook(t, twin.Url, object{"text": "Build 4711 passed"}, key), http.StatusOK)
	if other.Id == first.Id || elsewhere.Id == first.Id {
		t.Error("another key or another webhook returned the message of the first call")
	}
	if after := len(a.history(t, ada, acme, general.Id, "")); after != before+3 {
		t.Errorf("%d messages posted, want 3", after-before)
	}
}

// Every webhook may post 10 times at once and then once a second; past that the answer is 429 with Retry-After,
// for that webhook alone.
func TestAWebhookIsBraked(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	alerts := a.webhook(t, ada, acme, general.Id, object{"bot": object{"name": "Alerts"}})
	other := a.webhook(t, ada, acme, general.Id, object{"botId": alerts.Webhook.Bot.Id})
	a.limits.Set.Store(ratelimit.NewSet(ratelimit.Rules{ratelimit.Webhooks: {Burst: 3, Every: time.Hour}}, nil))

	for i := range 3 {
		a.postHook(t, alerts.Url, "call "+strconv.Itoa(i))
	}
	got := a.hook(t, alerts.Url, object{"text": "one too many"}, nil)
	if !got.failed(t, http.StatusTooManyRequests, "rate_limited") {
		t.Fatalf("past the burst: status %d, body %q", got.status, got.body)
	}
	if wait, err := strconv.Atoi(got.header.Get("Retry-After")); err != nil || wait < 1 {
		t.Errorf("Retry-After = %q", got.header.Get("Retry-After"))
	}
	a.postHook(t, other.Url, "another webhook is not braked")
	// A wrong secret is not counted against the webhook: whoever does not know it cannot brake it.
	for range 5 {
		a.hook(t, other.Url+"x", object{"text": "planted"}, nil)
	}
	a.postHook(t, other.Url, "still not braked")
}

// @channel and @here need the permission of the webhook, and only who may use them grants it. Members are
// mentioned like in any message.
func TestAWebhookMentionsEverybodyOnlyWithItsPermission(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	plain := a.webhook(t, ada, acme, general.Id, object{"bot": object{"name": "Plain"}})
	loud := a.webhook(t, ada, acme, general.Id, object{"bot": object{"name": "Loud"}, "mentionChannel": true})
	if !loud.Webhook.MentionChannel {
		t.Fatalf("webhook = %+v, want mentionChannel", loud.Webhook)
	}

	for _, token := range []string{"<@channel>", "<@here>"} {
		if got := a.hook(t, plain.Url, object{"text": token + " deploy"}, nil); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s without the permission: status %d, body %q", token, got.status, got.body)
		}
		a.postHook(t, loud.Url, token+" deploy")
	}
	// A member is mentioned without any permission.
	named := a.postHook(t, plain.Url, "<@"+member.Id.String()+"> look")
	var found bool
	for _, message := range a.history(t, mia, acme, general.Id, "") {
		if message.Id == named.Id {
			found = len(message.Mentions) == 1 && message.Mentions[0].Id == member.Id
		}
	}
	if !found {
		t.Error("the member is not mentioned in the message of the webhook")
	}

	// Whoever may not use @channel cannot grant it to a webhook.
	a.spaceSettings(t, ada, acme, object{"membersMayManageBots": true, "membersMayMentionChannel": false})
	if got := a.call(t, mia, http.MethodPost, conversationPath(acme, general.Id, "/webhooks"), object{"bot": object{"name": "Sneaky"}, "mentionChannel": true}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member who may not use @channel grants it: status %d, body %q", got.status, got.body)
	}
	a.webhook(t, mia, acme, general.Id, object{"bot": object{"name": "Quiet"}})
}

// Owners and admins manage the webhooks of the channels they see, and members where the space lets them manage
// bots. A private channel one is not in does not exist for them.
func TestWhoManagesBotsManagesWebhooks(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, sam, mia := a.person(t, "ada"), a.person(t, "sam"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, sam, "admin")
	miaMember := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	alerts := a.webhook(t, ada, acme, general.Id, object{"bot": object{"name": "Alerts"}})

	for name, got := range map[string]answer{
		"create":  a.call(t, mia, http.MethodPost, conversationPath(acme, general.Id, "/webhooks"), object{"bot": object{"name": "Mine"}}),
		"list":    a.call(t, mia, http.MethodGet, conversationPath(acme, general.Id, "/webhooks"), nil),
		"read":    a.call(t, mia, http.MethodGet, webhookPath(acme, general.Id, alerts.Webhook.Id), nil),
		"reissue": a.call(t, mia, http.MethodPost, webhookPath(acme, general.Id, alerts.Webhook.Id, "/addresses"), nil),
		"revoke":  a.call(t, mia, http.MethodPut, webhookPath(acme, general.Id, alerts.Webhook.Id, "/revocation"), nil),
	} {
		if !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("a member may %s: status %d, body %q", name, got.status, got.body)
		}
	}
	a.webhook(t, sam, acme, general.Id, object{"botId": alerts.Webhook.Bot.Id})

	a.spaceSettings(t, ada, acme, object{"membersMayManageBots": true})
	mine := a.webhook(t, mia, acme, general.Id, object{"bot": object{"name": "Mine"}})
	if mine.Webhook.CreatedBy.Name != "Mia" {
		t.Errorf("createdBy = %+v", mine.Webhook.CreatedBy)
	}

	// A private channel ada is in and sam is not: for sam it does not exist, and its webhooks neither.
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	hidden := a.webhook(t, ada, acme, secret.Id, object{"botId": alerts.Webhook.Bot.Id})
	for name, got := range map[string]answer{
		"create": a.call(t, sam, http.MethodPost, conversationPath(acme, secret.Id, "/webhooks"), object{"botId": alerts.Webhook.Bot.Id}),
		"list":   a.call(t, sam, http.MethodGet, conversationPath(acme, secret.Id, "/webhooks"), nil),
		"read":   a.call(t, sam, http.MethodGet, webhookPath(acme, secret.Id, hidden.Webhook.Id), nil),
		"revoke": a.call(t, sam, http.MethodPut, webhookPath(acme, secret.Id, hidden.Webhook.Id, "/revocation"), nil),
	} {
		if !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("an admin outside a private channel may %s: status %d, body %q", name, got.status, got.body)
		}
	}
	// A webhook is read through its own channel only.
	if got := a.call(t, ada, http.MethodGet, webhookPath(acme, general.Id, hidden.Webhook.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a webhook through another channel: status %d, body %q", got.status, got.body)
	}
	// A direct conversation has no webhooks.
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{miaMember.Id}}), http.StatusCreated)
	if got := a.call(t, ada, http.MethodPost, conversationPath(acme, direct.Id, "/webhooks"), object{"botId": alerts.Webhook.Bot.Id}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a webhook of a direct conversation: status %d, body %q", got.status, got.body)
	}
}

// A webhook takes either an existing bot or a new one; a new one counts toward the bots of the space. A channel has
// at most 10 webhooks that are not revoked.
func TestAWebhookTakesABotAndAChannelHasAtMostTen(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	deploy := a.bot(t, ada, acme, "Deploy")

	for name, test := range map[string]struct {
		body   object
		status int
		code   string
	}{
		"both":               {object{"botId": deploy.Id, "bot": object{"name": "Both"}}, http.StatusBadRequest, "invalid_request"},
		"neither":            {object{}, http.StatusBadRequest, "invalid_request"},
		"a bot with no name": {object{"bot": object{"name": " "}}, http.StatusBadRequest, "invalid_request"},
		"a person":           {object{"botId": member.Id}, http.StatusNotFound, "not_found"},
		"nobody":             {object{"botId": uuid.New()}, http.StatusNotFound, "not_found"},
	} {
		if got := a.call(t, ada, http.MethodPost, conversationPath(acme, general.Id, "/webhooks"), test.body); !got.failed(t, test.status, test.code) {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	// An existing bot joins the channel with the webhook.
	first := a.webhook(t, ada, acme, general.Id, object{"botId": deploy.Id})
	if first.Webhook.Bot.Id != deploy.Id {
		t.Errorf("bot = %+v, want Deploy", first.Webhook.Bot)
	}
	for i := 1; i < 10; i++ {
		a.webhook(t, ada, acme, general.Id, object{"botId": deploy.Id})
	}
	if got := a.call(t, ada, http.MethodPost, conversationPath(acme, general.Id, "/webhooks"), object{"botId": deploy.Id}); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("the 11th webhook: status %d, body %q", got.status, got.body)
	}
	// A revoked webhook no longer counts.
	if got := a.call(t, ada, http.MethodPut, webhookPath(acme, general.Id, first.Webhook.Id, "/revocation"), nil); got.status != http.StatusOK {
		t.Fatalf("revoke: status %d, body %q", got.status, got.body)
	}
	a.webhook(t, ada, acme, general.Id, object{"botId": deploy.Id})

	// A new bot counts toward the 50 bots of the space.
	ops := a.channel(t, ada, acme, "ops", nil)
	for i := 1; i < 50; i++ {
		a.bot(t, ada, acme, "Bot "+strconv.Itoa(i))
	}
	if got := a.call(t, ada, http.MethodPost, conversationPath(acme, ops.Id, "/webhooks"), object{"bot": object{"name": "One too many"}}); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("a new bot past 50: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from incoming_webhooks where space_id = $1 and conversation_id = $2", acme.Id, ops.Id); n != 0 {
		t.Errorf("a refused webhook left %d rows", n)
	}
}

// A webhook posts into its own channel of its own space and nowhere else; a bot or a channel of another space is
// not there.
func TestAWebhookStaysInItsSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, eve := a.person(t, "ada"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	globex := a.space(t, eve, "globex")
	general := a.mainChannel(t, ada, acme)
	theirs := a.mainChannel(t, eve, globex)
	alerts := a.webhook(t, ada, acme, general.Id, object{"bot": object{"name": "Alerts"}})
	spy := a.bot(t, eve, globex, "Spy")

	// Neither another space's bot nor its channel can be named.
	if got := a.call(t, ada, http.MethodPost, conversationPath(acme, general.Id, "/webhooks"), object{"botId": spy.Id}); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a webhook with the bot of another space: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPost, conversationPath(globex, theirs.Id, "/webhooks"), object{"botId": alerts.Webhook.Bot.Id}); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a webhook in the channel of another space: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPost, conversationPath(acme, theirs.Id, "/webhooks"), object{"botId": alerts.Webhook.Bot.Id}); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a webhook in the channel of another space, through one's own: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, eve, http.MethodGet, webhookPath(globex, theirs.Id, alerts.Webhook.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the webhook of another space through one's own channel: status %d, body %q", got.status, got.body)
	}
	// The address posts into its channel only.
	theirsBefore := len(a.history(t, eve, globex, theirs.Id, ""))
	posted := a.postHook(t, alerts.Url, "in acme")
	if after := len(a.history(t, eve, globex, theirs.Id, "")); after != theirsBefore {
		t.Error("the webhook of one space posted into another")
	}
	if n := a.count(t, "select count(*) from messages where id = $1 and space_id = $2 and conversation_id = $3", posted.Id, acme.Id, general.Id); n != 1 {
		t.Errorf("the message of the webhook is %d times in its channel", n)
	}
}
