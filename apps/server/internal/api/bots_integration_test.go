//go:build integration

package api_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image/color"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
	"github.com/u-nik/nacho-chat/apps/server/internal/realtime"
)

// allScopes are every scope a token can be given.
var allScopes = []string{
	"spaces:read", "members:read", "conversations:read", "conversations:write", "messages:read", "messages:write",
	"reactions:write", "pins:write", "files:read", "files:write",
}

func botPath(space openapi.Space, bot uuid.UUID, rest ...string) string {
	return spacePath(space, "/bots/", bot.String()) + strings.Join(rest, "")
}

// bot creates a bot in the space as who.
func (a *app) bot(t *testing.T, who *person, space openapi.Space, name string) openapi.Bot {
	t.Helper()
	return into[openapi.Bot](t, a.call(t, who, http.MethodPost, spacePath(space, "/bots"), object{"name": name}), http.StatusCreated)
}

// token creates a token of the bot with the given scopes and returns it with its secret.
func (a *app) token(t *testing.T, who *person, space openapi.Space, bot uuid.UUID, scopes ...string) openapi.CreatedBotToken {
	t.Helper()
	created := a.call(t, who, http.MethodPost, botPath(space, bot, "/tokens"), object{"name": "script", "scopes": scopes})
	return into[openapi.CreatedBotToken](t, created, http.StatusCreated)
}

// addTo adds member to a conversation as who.
func (a *app) addTo(t *testing.T, who *person, space openapi.Space, conversation, member uuid.UUID) {
	t.Helper()
	added := a.call(t, who, http.MethodPut, conversationMemberPath(space, conversation, member), nil)
	if added.status != http.StatusCreated && added.status != http.StatusOK {
		t.Fatalf("add %s to the conversation: status %d, body %q", member, added.status, added.body)
	}
}

// script is a client the way a script uses the API: no cookies, no origin, no CSRF header.
func (a *app) script() *http.Client {
	return &http.Client{
		Transport:     a.server.Client().Transport,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

// asBot sends a request with the token in the header Authorization, and a JSON body if there is one.
func (a *app) asBot(t *testing.T, secret, method, path string, body any) answer {
	t.Helper()
	header := map[string]string{"Authorization": "Bearer " + secret}
	var payload io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		payload = bytes.NewReader(encoded)
		header["Content-Type"] = "application/json"
	}
	return a.request(t, a.script(), method, path, header, payload)
}

// botSays sends a message as the bot and returns what the API answered.
func (a *app) botSays(t *testing.T, secret string, space openapi.Space, conversation uuid.UUID, text string) answer {
	t.Helper()
	return a.asBot(t, secret, http.MethodPost, conversationPath(space, conversation, "/messages"), object{"clientId": uuid.NewString(), "body": text})
}

// openBot connects the way a script does: with the token in the header Authorization, without a cookie
// and without an origin. It reads the greeting.
func (l *live) openBot(t *testing.T, secret string) *tab {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), receiveWait)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, l.url, &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer " + secret}}})
	if err != nil {
		t.Fatalf("the bot connects: %v", err)
	}
	t.Cleanup(func() { _ = conn.CloseNow() })
	conn.SetReadLimit(1 << 20)
	opened := &tab{who: &person{name: "bot"}, conn: conn}
	if got := opened.next(t); got.Type != "hello" {
		t.Fatalf("the bot is greeted with %q", got.Type)
	}
	return opened
}

// ends waits until realtime has closed the connection because what opened it counts no longer. The end comes on a subject
// of its own, so what was announced just before it may still arrive: before names those types, and nothing else may come.
func (b *tab) ends(t *testing.T, before ...string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), receiveWait)
	defer cancel()
	for {
		_, payload, err := b.conn.Read(ctx)
		if err == nil {
			var event struct {
				Type string `json:"type"`
			}
			if json.Unmarshal(payload, &event) == nil && slices.Contains(before, event.Type) {
				continue
			}
		}
		if status := websocket.CloseStatus(err); status != realtime.CloseSessionEnded {
			t.Fatalf("the connection of %s went on with %q, status %v (%v), want it to end with %d", b.who.name, payload, status, err, realtime.CloseSessionEnded)
		}
		return
	}
}

func botNames(bots []openapi.Bot) []string {
	var names []string
	for _, bot := range bots {
		names = append(names, bot.Name)
	}
	return names
}

// Owners and admins create and remove bots; members only where the space allows it. Every member sees a
// bot in the member list, as a member with the role Member and the mark of a bot (docs/specification.md
// 3.22).
func TestOwnersAndAdminsManageBotsAndMembersWhereTheSpaceAllowsIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, sam, mia := a.person(t, "ada"), a.person(t, "sam"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, sam, "admin")
	miaMember := a.join(t, ada, acme, mia, "member").Id

	if got := a.call(t, mia, http.MethodPost, spacePath(acme, "/bots"), object{"name": "Deploy"}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Fatalf("a member creates a bot: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, mia, http.MethodGet, spacePath(acme, "/bots"), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Fatalf("a member lists the bots: status %d, body %q", got.status, got.body)
	}
	created := a.call(t, ada, http.MethodPost, spacePath(acme, "/bots"), object{"name": "Deploy"})
	deploy := into[openapi.Bot](t, created, http.StatusCreated)
	if location := created.header.Get("Location"); location != botPath(acme, deploy.Id) {
		t.Errorf("Location = %q, want the route of the bot", location)
	} else if got := into[openapi.Bot](t, a.call(t, ada, http.MethodGet, location, nil), http.StatusOK); got.Id != deploy.Id {
		t.Errorf("the bot behind Location = %+v", got)
	}
	backup := a.bot(t, sam, acme, "backup")
	if deploy.Name != "Deploy" || deploy.Description != "" || deploy.AvatarUrl != nil || deploy.Etag == "" {
		t.Errorf("created bot = %+v", deploy)
	}
	listed := into[openapi.BotList](t, a.call(t, sam, http.MethodGet, spacePath(acme, "/bots"), nil), http.StatusOK)
	if names := botNames(listed.Items); !slices.Equal(names, []string{"backup", "Deploy"}) {
		t.Errorf("bots = %v, want both by name", names)
	}

	// Every member sees the bot among the members, marked as one, without an address.
	seen := a.member(t, mia, acme, deploy.Id)
	if seen.Kind != openapi.MemberKindBot || seen.Role != openapi.RoleMember || seen.Name != "Deploy" || seen.Email != nil || seen.Status != openapi.MemberStatusActive {
		t.Errorf("the bot in the member list = %+v", seen)
	}
	if self := a.member(t, mia, acme, into[openapi.Space](t, a.call(t, mia, http.MethodGet, spacePath(acme), nil), http.StatusOK).Membership.MemberId); self.Kind != openapi.MemberKindPerson {
		t.Errorf("a person is listed as %q", self.Kind)
	}
	// The list names the bots with everybody, alone or not at all, as it is asked (3.15).
	for query, want := range map[string][]string{
		"":            {"Ada", "backup", "Deploy", "Mia", "Sam"},
		"?bots=false": {"Ada", "Mia", "Sam"},
		"?bots=true":  {"backup", "Deploy"},
	} {
		list := into[openapi.MemberList](t, a.call(t, mia, http.MethodGet, spacePath(acme, "/members"+query), nil), http.StatusOK)
		if got := names(list.Items); !slices.Equal(got, want) || list.NextCursor != nil {
			t.Errorf("the members under %q are %v, next cursor %v, want %v", query, got, list.NextCursor, want)
		}
	}
	// A bot has no role of the space (3.22): asked for one too, the list names who holds it, and never a bot.
	helper := a.newRole(t, ada, acme, "Helper")
	a.giveRole(t, ada, acme, miaMember, helper.Id)
	for query, want := range map[string][]string{"": {"Mia"}, "&bots=false": {"Mia"}, "&bots=true": {}} {
		list := into[openapi.MemberList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/members?roleId="+helper.Id.String()+query), nil), http.StatusOK)
		if got := names(list.Items); !slices.Equal(got, want) {
			t.Errorf("the members with the role under %q are %v, want %v", query, got, want)
		}
	}
	// Mia is a plain member again for what follows.
	into[openapi.Member](t, a.call(t, ada, http.MethodPatch, memberPath(acme, miaMember), object{"role": "member"}), http.StatusOK)

	// A bot joins no channel on its own, not even the main channel.
	if n := a.count(t, "select count(*) from conversation_members where member_id = $1", deploy.Id); n != 0 {
		t.Errorf("the new bot is in %d conversations, want none", n)
	}

	// The setting lets members manage bots too.
	space := into[openapi.Space](t, a.call(t, ada, http.MethodGet, spacePath(acme), nil), http.StatusOK)
	if space.Settings.MembersMayManageBots {
		t.Fatal("members may manage bots from the start")
	}
	updated := a.call(t, ada, http.MethodPatch, spacePath(acme), object{"settings": object{"membersMayManageBots": true}}, ifMatch(space.Etag))
	if !into[openapi.Space](t, updated, http.StatusOK).Settings.MembersMayManageBots {
		t.Fatal("the setting did not stick")
	}
	a.bot(t, mia, acme, "Mia's helper")
	if got := a.call(t, mia, http.MethodDelete, botPath(acme, backup.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("a member removes a bot where the space allows it: status %d, body %q", got.status, got.body)
	}
	if a.audits(t, acme, "bot.created") != 3 || a.audits(t, acme, "bot.removed") != 1 {
		t.Errorf("audit log: %d created, %d removed; want 3 and 1", a.audits(t, acme, "bot.created"), a.audits(t, acme, "bot.removed"))
	}
}

// A bot is managed as a bot: the routes of members neither change its role nor remove it, and it never
// gets more than the role Member.
func TestTheRoutesOfMembersDoNotReachABot(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	bot := a.bot(t, ada, acme, "Deploy")

	for name, change := range map[string]object{
		"role":     {"role": "admin"},
		"own role": {"roleId": a.newRole(t, ada, acme, "Keeper").Id},
		"status":   {"status": "deactivated"},
		"name":     {"displayName": "Renamed"},
	} {
		if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bot.Id), change); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("change the %s of a bot as a member: status %d, body %q", name, got.status, got.body)
		}
	}
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, bot.Id), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("remove a bot as a member: status %d, body %q", got.status, got.body)
	}
	// Its picture is its picture as a member, but whoever manages bots sets it through the bot (putBotPicture):
	// the picture of one's own in a Space is set by nobody else.
	picture := asPNG(t, plain(32, 32, color.NRGBA{B: 200, A: 255}))
	if got := a.setPicture(t, ada, memberPath(acme, bot.Id)+"/avatar", picture); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("set the picture of a bot as a member: status %d, body %q", got.status, got.body)
	}
	// Not even a pod of the previous release, which knows no bots, can make one more than a member or lock it out:
	// nobody would see a deactivated bot to remove it.
	for _, change := range []string{
		"update memberships set role = 'owner' where id = $1",
		"update memberships set status = 'deactivated' where id = $1",
	} {
		_, err := a.Owner(t).Exec(context.Background(), change, bot.Id)
		var pgErr *pgconn.PgError
		if !errors.As(err, &pgErr) || pgErr.Code != "23514" || pgErr.ConstraintName != "memberships_bot_is_member" {
			t.Errorf("%s: %v, want the check that keeps a bot a member", change, err)
		}
	}
	// The routes of bots do not reach a person.
	adaMember := a.members(t, ada, acme)[0].Id
	if got := a.call(t, ada, http.MethodGet, botPath(acme, adaMember), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a person as a bot: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, botPath(acme, adaMember), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("remove a person as a bot: status %d, body %q", got.status, got.body)
	}
}

// A bot has a name, a description and a picture, which whoever may manage bots changes; the form saves
// name and description against the version it read.
func TestABotIsChangedAgainstTheVersionThatWasRead(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	bot := a.bot(t, ada, acme, "Deploy")

	if got := a.call(t, ada, http.MethodPatch, botPath(acme, bot.Id), object{"name": "x"}); !got.failed(t, http.StatusPreconditionRequired, "precondition_required") {
		t.Fatalf("without If-Match: status %d, body %q", got.status, got.body)
	}
	changed := into[openapi.Bot](t, a.call(t, ada, http.MethodPatch, botPath(acme, bot.Id),
		object{"name": "Deployer", "description": "Ships what is merged"}, ifMatch(bot.Etag)), http.StatusOK)
	if changed.Name != "Deployer" || changed.Description != "Ships what is merged" || changed.Etag == bot.Etag {
		t.Errorf("changed bot = %+v", changed)
	}
	if got := a.call(t, ada, http.MethodPatch, botPath(acme, bot.Id), object{"name": "Old"}, ifMatch(bot.Etag)); !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
		t.Errorf("with an outdated version: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPatch, botPath(acme, bot.Id), object{"name": " "}, ifMatch(changed.Etag)); got.status != http.StatusBadRequest {
		t.Errorf("an empty name: status %d, body %q", got.status, got.body)
	}
	if got := a.member(t, mia, acme, bot.Id); got.Name != "Deployer" {
		t.Errorf("the member list names the bot %q", got.Name)
	}

	picture := asPNG(t, plain(48, 48, color.NRGBA{G: 200, A: 255}))
	pictured := into[openapi.Bot](t, a.setPicture(t, ada, botPath(acme, bot.Id, "/picture"), picture), http.StatusOK)
	if pictured.AvatarUrl == nil || pictured.Etag != changed.Etag {
		t.Fatalf("bot with a picture = %+v", pictured)
	}
	listed := a.member(t, mia, acme, bot.Id)
	if listed.AvatarUrl == nil || *listed.AvatarUrl != *pictured.AvatarUrl {
		t.Fatalf("the member list shows the picture at %v, the bot at %v", listed.AvatarUrl, pictured.AvatarUrl)
	}
	if shown, size := a.shown(t, mia, *listed.AvatarUrl); shown.status != http.StatusOK || size.X != 48 {
		t.Errorf("the picture of the bot: status %d, size %v", shown.status, size)
	}
	removed := into[openapi.Bot](t, a.call(t, ada, http.MethodDelete, botPath(acme, bot.Id, "/picture"), nil), http.StatusOK)
	if removed.AvatarUrl != nil {
		t.Errorf("bot without its picture = %+v", removed)
	}
	if got := a.call(t, mia, http.MethodPatch, botPath(acme, bot.Id), object{"name": "Mine"}, ifMatch(removed.Etag)); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member changes a bot: status %d, body %q", got.status, got.body)
	}
}

// A space has at most botsPerSpace bots; a removed one frees its place.
func TestASpaceHasAtMostFiftyBots(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	var first openapi.Bot
	for i := range 50 {
		bot := a.bot(t, ada, acme, "bot")
		if i == 0 {
			first = bot
		}
	}
	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/bots"), object{"name": "one more"}); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Fatalf("the 51st bot: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, botPath(acme, first.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove a bot: status %d", got.status)
	}
	a.bot(t, ada, acme, "one more")
}

// A token is shown once, starts with the prefix secret scanners look for, and the database holds only its
// hash. A bot has at most tokensPerBot valid tokens; expired ones do not count.
func TestATokenIsShownOnceAndStoredAsAHash(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	bot := a.bot(t, ada, acme, "Deploy")

	expiry := time.Now().Add(48 * time.Hour).UTC().Truncate(time.Second)
	answered := a.call(t, ada, http.MethodPost, botPath(acme, bot.Id, "/tokens"),
		object{"name": "ci", "scopes": []string{"messages:write", "spaces:read"}, "expiresAt": expiry})
	created := into[openapi.CreatedBotToken](t, answered, http.StatusCreated)
	if location := answered.header.Get("Location"); location != botPath(acme, bot.Id, "/tokens/", created.Token.Id.String()) {
		t.Errorf("Location = %q, want the route of the token", location)
	} else if got := into[openapi.BotToken](t, a.call(t, ada, http.MethodGet, location, nil), http.StatusOK); got.Id != created.Token.Id {
		t.Errorf("the token behind Location = %+v", got)
	}
	if !regexp.MustCompile(`^nacho_bot_[A-Za-z0-9_-]{43}$`).MatchString(created.Secret) {
		t.Fatalf("secret %q does not have the form of a token", created.Secret)
	}
	token := created.Token
	if token.Name != "ci" || !slices.Equal(token.Scopes, []openapi.Scope{openapi.SpacesRead, openapi.MessagesWrite}) ||
		token.ExpiresAt == nil || !token.ExpiresAt.Equal(expiry) || token.LastUsedAt != nil {
		t.Errorf("token = %+v; want its scopes in the order of the description", token)
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(created.Secret, "nacho_bot_"))
	if err != nil {
		t.Fatal(err)
	}
	hash := sha256.Sum256(raw)
	if n := a.count(t, "select count(*) from api_tokens where token_hash = $1", hash[:]); n != 1 {
		t.Errorf("%d tokens are stored under the hash of the secret, want 1", n)
	}
	if n := a.count(t, "select count(*) from api_tokens t where position($1 in t::text) > 0", strings.TrimPrefix(created.Secret, "nacho_bot_")); n != 0 {
		t.Error("the database holds the secret itself")
	}
	if n := a.count(t, "select count(*) from audit_events where position($1 in data::text) > 0", created.Secret[10:]); n != 0 {
		t.Error("the audit log holds the secret")
	}
	listed := into[openapi.BotTokenList](t, a.call(t, ada, http.MethodGet, botPath(acme, bot.Id, "/tokens"), nil), http.StatusOK)
	if len(listed.Items) != 1 || listed.Items[0].Id != token.Id || strings.Contains(string(a.call(t, ada, http.MethodGet, botPath(acme, bot.Id, "/tokens"), nil).body), created.Secret) {
		t.Errorf("tokens listed = %+v", listed.Items)
	}
	if got := into[openapi.BotToken](t, a.call(t, ada, http.MethodGet, botPath(acme, bot.Id, "/tokens/", token.Id.String()), nil), http.StatusOK); got.Id != token.Id {
		t.Errorf("token = %+v", got)
	}

	for name, body := range map[string]object{
		"no scope":         {"name": "x", "scopes": []string{}},
		"unknown scope":    {"name": "x", "scopes": []string{"admin"}},
		"scope twice":      {"name": "x", "scopes": []string{"messages:read", "messages:read"}},
		"expiry in past":   {"name": "x", "scopes": []string{"messages:read"}, "expiresAt": time.Now().Add(-time.Minute)},
		"no name":          {"name": "", "scopes": []string{"messages:read"}},
		"name with breaks": {"name": "a\nb", "scopes": []string{"messages:read"}},
	} {
		if got := a.call(t, ada, http.MethodPost, botPath(acme, bot.Id, "/tokens"), body); got.status != http.StatusBadRequest {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}

	for range 9 {
		a.token(t, ada, acme, bot.Id, "messages:read")
	}
	if got := a.call(t, ada, http.MethodPost, botPath(acme, bot.Id, "/tokens"), object{"name": "x", "scopes": []string{"messages:read"}}); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Fatalf("the 11th token: status %d, body %q", got.status, got.body)
	}
	// The expired token is made the newest, so that only the order by validity puts it last.
	a.sql(t, "update api_tokens set expires_at = now() - interval '1 minute', created_at = now() + interval '1 hour' where id = $1", token.Id)
	a.token(t, ada, acme, bot.Id, "messages:read")
	ordered := into[openapi.BotTokenList](t, a.call(t, ada, http.MethodGet, botPath(acme, bot.Id, "/tokens"), nil), http.StatusOK).Items
	if n := len(ordered); n != 11 {
		t.Errorf("%d tokens listed, want the ten valid ones and the expired one", n)
	} else if ordered[10].Id != token.Id {
		// Every valid token comes before the expired one, although that one is the newest: no pile of
		// expired tokens pushes a valid one out of the list.
		t.Errorf("the expired token is listed at %d", slices.IndexFunc(ordered, func(item openapi.BotToken) bool { return item.Id == token.Id }))
	}

	if got := a.call(t, ada, http.MethodDelete, botPath(acme, bot.Id, "/tokens/", token.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("revoke: status %d", got.status)
	}
	if got := a.call(t, ada, http.MethodGet, botPath(acme, bot.Id, "/tokens/", token.Id.String()), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a revoked token: status %d", got.status)
	}
	if got := a.call(t, ada, http.MethodDelete, botPath(acme, bot.Id, "/tokens/", token.Id.String()), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("revoke again: status %d", got.status)
	}
	if a.audits(t, acme, "token.created") != 11 || a.audits(t, acme, "token.revoked") != 1 {
		t.Errorf("audit log: %d created, %d revoked", a.audits(t, acme, "token.created"), a.audits(t, acme, "token.revoked"))
	}
}

// The test of the issue: a bot with messages:write posts into its channel with a token, and can do nothing
// its scopes and memberships do not allow.
func TestABotWithMessagesWritePostsIntoItsChannelAndNothingElse(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	lounge := a.channel(t, ada, acme, "lounge", nil)
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	bot := a.bot(t, ada, acme, "Deploy")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	token := a.token(t, ada, acme, bot.Id, "messages:write").Secret

	posted := a.botSays(t, token, acme, general.Id, "Deployed <@"+mia.id.String()+">")
	message := into[openapi.Message](t, posted, http.StatusCreated)
	if message.Author.Id != bot.Id || message.Author.Kind != openapi.MemberKindBot || message.Author.Name != "Deploy" {
		t.Errorf("author = %+v, want the bot", message.Author)
	}
	if posted.header.Get("Set-Cookie") != "" {
		t.Error("an answer to a token sets a cookie")
	}
	seen := a.history(t, mia, acme, general.Id, "")
	if last := seen[len(seen)-1]; last.Id != message.Id || last.Author.Kind != openapi.MemberKindBot {
		t.Errorf("mia reads %+v last", last)
	}

	// What its scopes do not allow.
	for name, got := range map[string]answer{
		"read the history":  a.asBot(t, token, http.MethodGet, conversationPath(acme, general.Id, "/messages"), nil),
		"react":             a.asBot(t, token, http.MethodPut, conversationPath(acme, general.Id, "/messages/", message.Id.String(), "/reactions/%F0%9F%91%8D"), nil),
		"create a channel":  a.asBot(t, token, http.MethodPost, spacePath(acme, "/channels"), object{"name": "bots"}),
		"read the members":  a.asBot(t, token, http.MethodGet, spacePath(acme, "/members"), nil),
		"announce a file":   a.asBot(t, token, http.MethodPost, conversationPath(acme, general.Id, "/files"), object{"name": "a.txt", "size": 1}),
		"read the space":    a.asBot(t, token, http.MethodGet, spacePath(acme), nil),
		"join a channel":    a.asBot(t, token, http.MethodPut, conversationMemberPath(acme, lounge.Id, bot.Id), nil),
		"list conversation": a.asBot(t, token, http.MethodGet, spacePath(acme, "/conversations"), nil),
	} {
		if !got.failed(t, http.StatusForbidden, "insufficient_scope") {
			t.Errorf("%s with messages:write alone: status %d, body %q", name, got.status, got.body)
		}
	}
	// What only a person may do, whatever the token.
	for name, got := range map[string]answer{
		"its account":    a.asBot(t, token, http.MethodGet, "/api/v1/account", nil),
		"its spaces":     a.asBot(t, token, http.MethodGet, "/api/v1/spaces", nil),
		"a command":      a.asBot(t, token, http.MethodPost, conversationPath(acme, general.Id, "/commands"), object{"clientId": uuid.NewString(), "text": "/me waves"}),
		"another bot":    a.asBot(t, token, http.MethodPost, spacePath(acme, "/bots"), object{"name": "Child"}),
		"invite":         a.asBot(t, token, http.MethodPost, spacePath(acme, "/invitations"), object{"kind": "link"}),
		"the settings":   a.asBot(t, token, http.MethodPatch, spacePath(acme), object{"name": "Taken"}),
		"export":         a.asBot(t, token, http.MethodGet, spacePath(acme, "/export"), nil),
		"its read state": a.asBot(t, token, http.MethodPut, conversationPath(acme, general.Id, "/read-state"), object{"lastReadSeq": 1}),
		"sign out":       a.asBot(t, token, http.MethodDelete, "/api/v1/session", nil),
	} {
		if !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	// What its memberships do not allow: a channel it is not in, a private one, a message of somebody else.
	if got := a.botSays(t, token, acme, lounge.Id, "hello"); got.status == http.StatusCreated {
		t.Errorf("the bot posts into a channel it does not belong to: body %q", got.body)
	}
	if got := a.botSays(t, token, acme, secret.Id, "hello"); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the bot posts into a private channel: status %d, body %q", got.status, got.body)
	}
	theirs := a.say(t, mia, acme, general.Id, "mine")
	if got := a.asBot(t, token, http.MethodDelete, messagePath(acme, general.Id, theirs.Id), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("the bot deletes somebody else's message: status %d, body %q", got.status, got.body)
	}
	if got := a.asBot(t, token, http.MethodPatch, messagePath(acme, general.Id, message.Id), object{"body": "edited"}); got.status != http.StatusOK {
		t.Errorf("the bot edits its own message: status %d, body %q", got.status, got.body)
	}
	// Nobody notifies a bot: it has no account.
	a.botSays(t, token, acme, general.Id, "ping")
	if n := a.count(t, "select count(*) from notifications where member_id = $1", bot.Id); n != 0 {
		t.Errorf("%d notifications for the bot", n)
	}
	// The token was used this hour, and its list says so.
	tokens := into[openapi.BotTokenList](t, a.call(t, ada, http.MethodGet, botPath(acme, bot.Id, "/tokens"), nil), http.StatusOK)
	hour := time.Now().UTC().Truncate(time.Hour)
	if used := tokens.Items[0].LastUsedAt; used == nil || !used.UTC().Equal(hour) {
		t.Errorf("last use = %v, want %v", used, hour)
	}
}

// A request carries the cookie or a token. A token needs neither the CSRF header nor an allowed origin;
// one with a session cookie is refused, whatever the two are worth.
func TestARequestCarriesTheCookieOrATokenNeverBoth(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Deploy")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	token := a.token(t, ada, acme, bot.Id, "messages:write").Secret
	before := a.fingerprint(t)

	header := a.writing()
	header["Authorization"] = "Bearer " + token
	header["Content-Type"] = "application/json"
	body := `{"clientId":"` + uuid.NewString() + `","body":"both"}`
	if got := a.request(t, ada.client, http.MethodPost, conversationPath(acme, general.Id, "/messages"), header, strings.NewReader(body)); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("cookie and token: status %d, body %q", got.status, got.body)
	}
	header["Authorization"] = "Bearer nacho_bot_" + strings.Repeat("A", 43)
	if got := a.request(t, ada.client, http.MethodGet, "/api/v1/account", header, nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("cookie and an unknown token: status %d, body %q", got.status, got.body)
	}
	if after := a.fingerprint(t); after != before {
		t.Error("a request with cookie and token changed something")
	}
	// What a proxy in front of the installation sends in the header is no token: the session counts, as before.
	for _, proxy := range []string{"Basic YWRhOnNlY3JldA==", "Bearer eyJhbGciOiJSUzI1NiJ9.e30.c2ln"} {
		if got := a.request(t, ada.client, http.MethodGet, "/api/v1/account", map[string]string{"Authorization": proxy}, nil); got.status != http.StatusOK {
			t.Errorf("a session with %q from a proxy: status %d, body %q", proxy, got.status, got.body)
		}
	}

	// From a foreign origin, without the header of the client: no ambient credential, nothing to forge.
	foreign := map[string]string{"Authorization": "Bearer " + token, "Origin": "https://evil.example", "Content-Type": "application/json"}
	if got := a.request(t, a.script(), http.MethodPost, conversationPath(acme, general.Id, "/messages"), foreign, strings.NewReader(body)); got.status != http.StatusCreated {
		t.Errorf("a token from another origin: status %d, body %q", got.status, got.body)
	}
}

// Whatever token does not count is unauthenticated: malformed, unknown, revoked, expired, of a removed bot
// or of a deleted space. A token of another space reaches nothing in this one.
func TestATokenThatDoesNotCountIsUnauthenticated(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, eve := a.person(t, "ada"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Deploy")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	valid := func() string { return a.token(t, ada, acme, bot.Id, allScopes...).Secret }
	path := spacePath(acme)

	revoked := a.token(t, ada, acme, bot.Id, allScopes...)
	a.call(t, ada, http.MethodDelete, botPath(acme, bot.Id, "/tokens/", revoked.Token.Id.String()), nil)
	expired := a.token(t, ada, acme, bot.Id, allScopes...)
	a.sql(t, "update api_tokens set expires_at = now() - interval '1 second' where id = $1", expired.Token.Id)
	good := valid()
	for name, header := range map[string]string{
		"malformed":         "Bearer nacho_bot_short",
		"without prefix":    "Bearer " + strings.TrimPrefix(good, "nacho_bot_"),
		"not bearer":        "Basic " + good,
		"empty":             "",
		"unknown":           "Bearer nacho_bot_" + strings.Repeat("A", 43),
		"revoked":           "Bearer " + revoked.Secret,
		"expired":           "Bearer " + expired.Secret,
		"the session token": "Bearer " + strings.Repeat("A", 43),
	} {
		got := a.request(t, a.script(), http.MethodGet, path, map[string]string{"Authorization": header}, nil)
		if !got.failed(t, http.StatusUnauthorized, "unauthenticated") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	if got := a.asBot(t, good, http.MethodGet, path, nil); got.status != http.StatusOK {
		t.Fatalf("a valid token: status %d, body %q", got.status, got.body)
	}

	// Another space does not exist for the bot.
	nowhere := a.asBot(t, good, http.MethodGet, spacePath(openapi.Space{Id: uuid.New()}), nil)
	foreign := a.asBot(t, good, http.MethodGet, spacePath(globex), nil)
	if !foreign.failed(t, http.StatusNotFound, "not_found") || withoutRequestID(t, foreign.body) != withoutRequestID(t, nowhere.body) {
		t.Errorf("a token in another space: status %d, body %q", foreign.status, foreign.body)
	}

	// Removing the bot ends its tokens at once; so does deleting the space.
	other := a.bot(t, ada, acme, "Other")
	otherToken := a.token(t, ada, acme, other.Id, allScopes...).Secret
	a.call(t, ada, http.MethodDelete, botPath(acme, bot.Id), nil)
	if got := a.asBot(t, good, http.MethodGet, path, nil); !got.failed(t, http.StatusUnauthorized, "unauthenticated") {
		t.Errorf("a token of a removed bot: status %d, body %q", got.status, got.body)
	}
	if got := a.asBot(t, otherToken, http.MethodGet, path, nil); got.status != http.StatusOK {
		t.Fatalf("the token of the other bot: status %d", got.status)
	}
	if got := a.call(t, ada, http.MethodPut, spacePath(acme, "/deletion"), object{"slug": "acme"}); got.status != http.StatusCreated {
		t.Fatalf("delete the space: status %d, body %q", got.status, got.body)
	}
	if got := a.asBot(t, otherToken, http.MethodGet, path, nil); !got.failed(t, http.StatusUnauthorized, "unauthenticated") {
		t.Errorf("a token of a deleted space: status %d, body %q", got.status, got.body)
	}
}

// Removing a bot ends its membership like that of a person: it leaves its channels, the main channel
// included, and stays the author of what it wrote.
func TestRemovingABotTakesItOutOfItsChannelsAndKeepsWhatItWrote(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member").Id
	general := a.mainChannel(t, ada, acme)
	lounge := a.channel(t, ada, acme, "lounge", nil)
	bot := a.bot(t, ada, acme, "Deploy")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	a.addTo(t, ada, acme, lounge.Id, bot.Id)
	token := a.token(t, ada, acme, bot.Id, allScopes...).Secret
	said := into[openapi.Message](t, a.botSays(t, token, acme, lounge.Id, "hello"), http.StatusCreated)

	// A bot can leave the main channel and be taken out of it; a person cannot.
	if got := a.asBot(t, token, http.MethodDelete, conversationMemberPath(acme, general.Id, bot.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("the bot leaves the main channel: status %d, body %q", got.status, got.body)
	}
	a.addTo(t, ada, acme, general.Id, bot.Id)
	if got := a.call(t, ada, http.MethodDelete, conversationMemberPath(acme, general.Id, bot.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("an owner takes the bot out of the main channel: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, conversationMemberPath(acme, general.Id, miaMember), nil); !got.failed(t, http.StatusConflict, "main_channel") {
		t.Errorf("a person out of the main channel: status %d, body %q", got.status, got.body)
	}
	// A channel that becomes the main channel takes in every person, but no bot.
	news := a.channel(t, ada, acme, "news", nil)
	updated := a.patchChannel(t, ada, acme, news, object{"main": true})
	if updated.status != http.StatusOK {
		t.Fatalf("make news the main channel: status %d, body %q", updated.status, updated.body)
	}
	if n := a.count(t, "select count(*) from conversation_members where conversation_id = $1 and member_id = $2", news.Id, bot.Id); n != 0 {
		t.Error("the new main channel took in the bot")
	}
	if n := a.count(t, "select count(*) from conversation_members where conversation_id = $1 and member_id = $2", news.Id, miaMember); n != 1 {
		t.Error("the new main channel left out a person")
	}

	// It belongs to a user group and has a picture; both go with the membership, as for a person.
	crew := a.group(t, ada, acme, "crew", nil)
	a.addToGroup(t, ada, acme, crew.Id, bot.Id, miaMember)
	into[openapi.Bot](t, a.setPicture(t, ada, botPath(acme, bot.Id, "/picture"), asPNG(t, plain(32, 32, color.NRGBA{R: 200, A: 255}))), http.StatusOK)
	// In the group it is marked as a bot and shows its picture, as everywhere a member appears.
	listed := into[openapi.GroupMemberList](t, a.call(t, mia, http.MethodGet, groupPath(acme, crew.Id, "/members"), nil), http.StatusOK)
	for _, item := range listed.Items {
		if item.Member.Id == bot.Id && (item.Member.Kind != openapi.MemberKindBot || item.Member.AvatarUrl == nil) {
			t.Errorf("the bot in its group = %+v", item.Member)
		}
		if item.Member.Id == miaMember && item.Member.Kind != openapi.MemberKindPerson {
			t.Errorf("mia in the group = %+v", item.Member)
		}
	}

	if got := a.call(t, ada, http.MethodDelete, botPath(acme, bot.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove the bot: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from conversation_members where member_id = $1", bot.Id); n != 0 {
		t.Errorf("the removed bot is still in %d conversations", n)
	}
	if got := a.groupMembers(t, ada, acme, crew.Id); !slices.Equal(got, []string{"Mia"}) {
		t.Errorf("the group of the removed bot has %v", got)
	}
	if n := a.count(t, "select count(*) from member_avatars where member_id = $1", bot.Id); n != 0 {
		t.Errorf("the removed bot keeps %d pictures", n)
	}
	if author := a.history(t, ada, acme, lounge.Id, "")[0].Author; author.AvatarUrl != nil {
		t.Errorf("what the removed bot wrote shows a picture at %v", *author.AvatarUrl)
	}
	if n := a.count(t, "select count(*) from api_tokens where member_id = $1 and revoked_at is null", bot.Id); n != 0 {
		t.Errorf("%d tokens of the removed bot still count", n)
	}
	author := a.history(t, ada, acme, lounge.Id, "")[0].Author
	if author.Id != said.Author.Id || author.Name != "Deploy" || author.Status != openapi.MemberStatusRemoved || author.Kind != openapi.MemberKindBot {
		t.Errorf("the author of what the bot wrote = %+v", author)
	}
	if got := a.call(t, ada, http.MethodGet, botPath(acme, bot.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a removed bot: status %d", got.status)
	}
	if bots := into[openapi.BotList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/bots"), nil), http.StatusOK); len(bots.Items) != 0 {
		t.Errorf("the removed bot is listed: %v", botNames(bots.Items))
	}
}

// The scope test of the issue: every operation of the description is checked against a token without its
// scope and with it. Without, the answer is insufficient_scope and nothing changes; with it, the token is
// let through to the operation's own checks. An operation closed to tokens answers forbidden, whatever the
// scopes. A new operation is covered the moment it enters the description.
func TestEveryOperationChecksTheScopeOfAToken(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	w := a.world(t)
	ada := w.owner
	// The tokens that lack one scope each belong to a bot of their own: a bot holds at most tokensPerBot, and
	// the scope is checked before what the bot belongs to.
	lacking := a.bot(t, ada, w.space, "Lacking")
	without := map[string]string{}
	for _, scope := range allScopes {
		var others []string
		for _, other := range allScopes {
			if other != scope {
				others = append(others, other)
			}
		}
		without[scope] = a.token(t, ada, w.space, lacking.Id, others...).Secret
	}
	operations := api.LoadDescription(t).Operations

	before := a.fingerprint(t)
	scoped, closed := 0, 0
	for _, op := range operations {
		if op.Public {
			continue
		}
		member := w.member
		switch {
		case op.Token == "forbidden":
			closed++
			got := a.send(t, a.script(), w, op, w.space.Id, member, map[string]string{"Authorization": "Bearer " + w.botSecret})
			if !got.failed(t, http.StatusForbidden, "forbidden") {
				t.Errorf("%s is closed to tokens, but a token with every scope gets status %d, body %q", op.ID, got.status, got.body)
			}
			if got.header.Get("Set-Cookie") != "" {
				t.Errorf("%s sets a cookie for a token", op.ID)
			}
		case op.Scope != "":
			scoped++
			got := a.send(t, a.script(), w, op, w.space.Id, member, map[string]string{"Authorization": "Bearer " + without[op.Scope]})
			if !got.failed(t, http.StatusForbidden, "insufficient_scope") {
				t.Errorf("%s needs %s, but a token without it gets status %d, body %q", op.ID, op.Scope, got.status, got.body)
			}
		default:
			t.Errorf("%s declares neither x-scope nor x-token", op.ID)
		}
	}
	if after := a.fingerprint(t); after != before {
		t.Error("requests of tokens without the scope changed something in the database")
	}
	if scoped < 30 || closed < 40 {
		t.Errorf("%d operations with a scope and %d closed to tokens; the description lost some or the test does not find them", scoped, closed)
	}

	// With the scope, the token gets past the guard: whatever the operation answers then, it is not about
	// the token. The order goes from reading to removing, so that what one removes the next still finds.
	slices.SortStableFunc(operations, func(x, y api.Operation) int { return weight(x.Method) - weight(y.Method) })
	for _, op := range operations {
		if op.Scope == "" {
			continue
		}
		got := a.send(t, a.script(), w, op, w.space.Id, w.bot.Id, map[string]string{"Authorization": "Bearer " + w.botSecret})
		if got.status == http.StatusUnauthorized || (got.status == http.StatusForbidden && got.errorCode(t) == "insufficient_scope") {
			t.Errorf("%s with the scope %s: status %d, body %q", op.ID, op.Scope, got.status, got.body)
		}
		if got.header.Get("Set-Cookie") != "" {
			t.Errorf("%s sets a cookie for a token", op.ID)
		}
	}
}

// weight orders methods from what only reads to what removes.
func weight(method string) int {
	return map[string]int{http.MethodGet: 0, http.MethodPost: 1, http.MethodPut: 2, http.MethodPatch: 3, http.MethodDelete: 4}[method]
}

// The isolation test once more, with a bot's token: a bot of another space, with every scope, reaches
// nothing in this one, and gets the answer of a space that does not exist. Inside its own space, a private
// channel and a direct conversation it is not in do not exist for it either.
func TestEveryOperationIsClosedToABotWhereItIsNoMember(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	w := a.world(t)
	ada := w.owner
	eve := a.person(t, "eve")
	globex := a.space(t, eve, "globex")
	stranger := a.bot(t, eve, globex, "Stranger")
	strangerToken := a.token(t, eve, globex, stranger.Id, allScopes...).Secret
	asStranger := map[string]string{"Authorization": "Bearer " + strangerToken}

	secret := a.channel(t, ada, w.space, "secret", object{"private": true})
	whispered := a.say(t, ada, w.space, secret.Id, "between us")
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(w.space, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{w.member}}), http.StatusCreated)
	told := a.say(t, ada, w.space, direct.Id, "just you")
	// A bot sees only the conversations it belongs to, a public channel as well: it does not look around in
	// one or join it by itself.
	lounge := a.channel(t, ada, w.space, "lounge", nil)
	chatted := a.say(t, ada, w.space, lounge.Id, "open to all")
	hidden := map[string]world{"a private channel": w, "a direct conversation": w, "a public channel": w}
	for name, target := range map[string]struct{ conversation, message uuid.UUID }{
		"a private channel": {secret.Id, whispered.Id}, "a direct conversation": {direct.Id, told.Id},
		"a public channel": {lounge.Id, chatted.Id},
	} {
		aimed := hidden[name]
		aimed.channel, aimed.message = a.conversation(t, ada, w.space, target.conversation), target.message
		hidden[name] = aimed
	}
	nothing := w
	nothing.channel.Id, nothing.message = uuid.New(), uuid.New()
	asBot := map[string]string{"Authorization": "Bearer " + w.botSecret}

	before := a.fingerprint(t)
	covered := 0
	for _, op := range api.LoadDescription(t).Operations {
		if !strings.Contains(op.Path, "{spaceId}") {
			continue
		}
		covered++
		if op.Token == "forbidden" {
			if got := a.send(t, a.script(), w, op, w.space.Id, w.member, asStranger); !got.failed(t, http.StatusForbidden, "forbidden") {
				t.Errorf("%s by a bot of another space: status %d, body %q", op.ID, got.status, got.body)
			}
			continue
		}
		nowhere := a.send(t, a.script(), w, op, uuid.New(), w.member, asStranger)
		if !nowhere.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s on a space that does not exist: status %d, body %q", op.ID, nowhere.status, nowhere.body)
			continue
		}
		got := a.send(t, a.script(), w, op, w.space.Id, w.member, asStranger)
		if !got.failed(t, http.StatusNotFound, "not_found") || withoutRequestID(t, got.body) != withoutRequestID(t, nowhere.body) {
			t.Errorf("%s by a bot of another space: status %d, body %q, want what a space that does not exist answers", op.ID, got.status, got.body)
		}
		if !strings.Contains(op.Path, "{conversationId}") {
			continue
		}
		absent := a.send(t, a.script(), nothing, op, w.space.Id, w.bot.Id, asBot)
		if !absent.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s on a conversation that does not exist: status %d, body %q", op.ID, absent.status, absent.body)
			continue
		}
		for name, aimed := range hidden {
			inside := a.send(t, a.script(), aimed, op, w.space.Id, w.bot.Id, asBot)
			if !inside.failed(t, http.StatusNotFound, "not_found") || withoutRequestID(t, inside.body) != withoutRequestID(t, absent.body) {
				t.Errorf("%s on %s the bot is not in: status %d, body %q", op.ID, name, inside.status, inside.body)
			}
		}
	}
	if covered < 50 {
		t.Errorf("only %d operations are bound to a space", covered)
	}
	if after := a.fingerprint(t); after != before {
		t.Error("requests of bots where they are no member changed something in the database")
	}
	// The list of channels to browse shows a bot only its own, also when it asks for one by its ID.
	for _, query := range []string{"", "?id=" + lounge.Id.String()} {
		channels := into[openapi.ConversationList](t, a.asBot(t, w.botSecret, http.MethodGet, spacePath(w.space, "/channels")+query, nil), http.StatusOK)
		for _, channel := range channels.Items {
			if channel.Membership == nil {
				t.Errorf("the bot browses %q, which it does not belong to", channel.Name)
			}
		}
	}
	a.addTo(t, ada, w.space, lounge.Id, w.bot.Id)
	channels := into[openapi.ConversationList](t, a.asBot(t, w.botSecret, http.MethodGet, spacePath(w.space, "/channels")+"?id="+lounge.Id.String(), nil), http.StatusOK)
	if len(channels.Items) != 1 || channels.Items[0].Id != lounge.Id {
		t.Errorf("the bot added to lounge browses %d channels", len(channels.Items))
	}
}

// A token's frequent actions count in buckets of its own, with half the burst of a person.
func TestATokenIsBrakedAtHalfTheBurstOfAPerson(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Deploy")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	token := a.token(t, ada, acme, bot.Id, "messages:write").Secret
	a.limits.Set.Store(ratelimit.NewSet(ratelimit.Rules{ratelimit.Messages: {Burst: 4, Every: time.Hour}}, nil))

	for i := range 2 {
		if got := a.botSays(t, token, acme, general.Id, "fast"); got.status != http.StatusCreated {
			t.Fatalf("message %d of the bot: status %d, body %q", i+1, got.status, got.body)
		}
	}
	got := a.botSays(t, token, acme, general.Id, "too fast")
	if !got.failed(t, http.StatusTooManyRequests, "rate_limited") || got.header.Get("Retry-After") == "" {
		t.Fatalf("the third message of the bot: status %d, Retry-After %q", got.status, got.header.Get("Retry-After"))
	}
	for i := range 4 {
		a.say(t, ada, acme, general.Id, "a person has a bucket of her own "+string(rune('a'+i)))
	}
}

// A bot sends, reacts and reads over the API and hears over its WebSocket connection what its member may
// hear; revoking the token closes the connection.
func TestABotSendsReactsReadsAndHearsEvents(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, eve := a.person(t, "ada"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	a.space(t, eve, "globex")
	general := a.mainChannel(t, ada, acme)
	lounge := a.channel(t, ada, acme, "lounge", nil)
	bot := a.bot(t, ada, acme, "Deploy")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	created := a.token(t, ada, acme, bot.Id, "messages:read", "messages:write", "reactions:write")
	token := created.Secret
	l := a.startRealtime(t)
	adaTab := l.open(t, ada)
	botTab := l.openBot(t, token)
	// A token that may only post does not hear what is said either.
	writer := a.token(t, ada, acme, bot.Id, "messages:write").Secret
	dialCtx, cancelDial := context.WithTimeout(context.Background(), receiveWait)
	_, refused, err := websocket.Dial(dialCtx, l.url, &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer " + writer}}})
	cancelDial()
	if err == nil || refused == nil || refused.StatusCode != http.StatusForbidden {
		t.Fatalf("a token without messages:read connects: %v, %v", refused, err)
	}

	// What is said where the bot is reaches it; what is said elsewhere does not.
	a.say(t, ada, acme, lounge.Id, "not for the bot")
	adaTab.hears(t, "message.created")
	said := a.say(t, ada, acme, general.Id, "ship it")
	adaTab.hears(t, "message.created")
	if got := botTab.hears(t, "message.created")[0]; got.Message == nil || got.Message.Id != said.Id {
		t.Fatalf("the bot heard %+v", got)
	}

	// It reads, reacts and answers.
	history := into[openapi.MessageList](t, a.asBot(t, token, http.MethodGet, conversationPath(acme, general.Id, "/messages"), nil), http.StatusOK)
	if last := history.Items[len(history.Items)-1]; last.Id != said.Id {
		t.Fatalf("the bot reads %q last", last.Body)
	}
	reacted := a.asBot(t, token, http.MethodPut, conversationPath(acme, general.Id, "/messages/", said.Id.String(), "/reactions/%F0%9F%91%8D"), nil)
	if reacted.status != http.StatusOK {
		t.Fatalf("the bot reacts: status %d, body %q", reacted.status, reacted.body)
	}
	if got := adaTab.hears(t, "message.updated")[0]; got.Reaction == nil || got.Reaction.MemberId != bot.Id {
		t.Errorf("ada heard the reaction %+v", got.Reaction)
	}
	botTab.hears(t, "message.updated")
	answered := into[openapi.Message](t, a.botSays(t, token, acme, general.Id, "shipped"), http.StatusCreated)
	if got := adaTab.hears(t, "message.created")[0]; got.Message == nil || got.Message.Id != answered.Id || got.Message.Author.Kind != openapi.MemberKindBot {
		t.Errorf("ada heard %+v", got.Message)
	}
	botTab.hears(t, "message.created")
	l.quiet(t, adaTab)

	// Revoking the token closes the connection.
	if got := a.call(t, ada, http.MethodDelete, botPath(acme, bot.Id, "/tokens/", created.Token.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("revoke: status %d", got.status)
	}
	botTab.ends(t)
}

// Pins are communication in a channel: a bot with pins:write pins and unpins, and with messages:read it
// reads the list; everybody sees that a bot pinned.
func TestABotPinsWithItsOwnScope(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Deploy")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	token := a.token(t, ada, acme, bot.Id, "messages:read", "pins:write").Secret
	said := a.say(t, ada, acme, general.Id, "release notes")

	pinned := into[openapi.Message](t, a.asBot(t, token, http.MethodPut, pinPath(acme, general.Id, said.Id), nil), http.StatusOK)
	if pinned.Pinned == nil || pinned.Pinned.By.Id != bot.Id || pinned.Pinned.By.Kind != openapi.MemberKindBot {
		t.Fatalf("the bot pinned %+v", pinned.Pinned)
	}
	listed := into[openapi.PinList](t, a.asBot(t, token, http.MethodGet, conversationPath(acme, general.Id, "/pins"), nil), http.StatusOK)
	if len(listed.Items) != 1 || listed.Items[0].Id != said.Id {
		t.Fatalf("the bot lists %d pins", len(listed.Items))
	}
	if got := a.pins(t, ada, acme, general.Id, ""); len(got.Items) != 1 || got.Items[0].Pinned.By.Kind != openapi.MemberKindBot {
		t.Errorf("ada sees the pins %+v", got.Items)
	}
	if got := a.asBot(t, token, http.MethodDelete, pinPath(acme, general.Id, said.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("the bot unpins: status %d, body %q", got.status, got.body)
	}
	if got := a.pins(t, ada, acme, general.Id, ""); len(got.Items) != 0 {
		t.Errorf("%d pins after the bot unpinned", len(got.Items))
	}
}

// A bot alone keeps no private channel in use: when its people are deactivated, the channel is orphaned for
// the owners' cleanup, and the warning before deactivating counts it.
func TestABotKeepsNoPrivateChannelInUse(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member").Id
	ops := a.channel(t, mia, acme, "ops", object{"private": true})
	bot := a.bot(t, ada, acme, "Deploy")
	a.addTo(t, mia, acme, ops.Id, bot.Id)

	if got := a.member(t, ada, acme, miaMember); got.PrivateChannelsAsOnlyActiveMember == nil || *got.PrivateChannelsAsOnlyActiveMember != 1 {
		t.Errorf("before deactivating mia, the warning counts %v channels without another active member", got.PrivateChannelsAsOnlyActiveMember)
	}
	a.setStatus(t, ada, acme, miaMember, "deactivated")
	channels := a.privateChannels(t, ada, acme)
	if len(channels) != 1 || channels[0].MemberCount != 2 || channels[0].ActiveMemberCount != 0 {
		t.Fatalf("the owner sees %+v", channels)
	}
	if got := a.call(t, ada, http.MethodDelete, privateChannelPath(acme, ops.Id), nil); got.status != http.StatusNoContent {
		t.Errorf("the owner deletes the channel only the bot is active in: status %d, body %q", got.status, got.body)
	}
}
