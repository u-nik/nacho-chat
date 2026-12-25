//go:build integration

package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/nats-io/nats.go"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/config"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail/mailtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/media"
	"github.com/u-nik/nacho-chat/apps/server/internal/media/mediatest"
	"github.com/u-nik/nacho-chat/apps/server/internal/push"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// The previews of images that worker makes start this binary again (apptest.Main).
func TestMain(m *testing.M) { apptest.Main(m) }

// app is the role api as production runs it (api.New), with stand-ins for what lies outside the process (apptest.App),
// such as an identity provider that the sessions follow, as a company's Keycloak does (testProvider). Tests that follow
// a change all the way to an e-mail also start the role worker (startWorker), with an outbox instead of a mail server.
type app struct {
	*apptest.App
	origin string
	server *httptest.Server
	// role is what became of the dependencies (apptest.App.Deps).
	role *api.Role
	// internal serves what api offers on its internal port.
	internal http.Handler
	// secondPod is another pod of api for the same installation.
	secondPod *httptest.Server

	// What the tests reach for most, by a short name: the parts of App and of its dependencies.
	database     *testenv.DB
	idp          *authtest.IdentityProvider
	outbox       *mailtest.Outbox
	pushes       *apptest.PushService
	presence     *apptest.Presence
	limits       *apptest.Limits
	commands     *apptest.CommandCalls
	applications *apptest.ApplicationDocuments
	livekit      *mediatest.LiveKit
	thumbnails   *apptest.CountingSandbox
	box          *secret.Box
	public       *urls.Public
	bus          *nats.Conn
	store        *storage.Store
	pusher       *push.Sender
	media        *media.Server
	installation installation.Settings
}

// everybody are the settings of most tests: anybody registers, and everybody creates spaces.
var everybody = apptest.Everybody

func newApp(t *testing.T) *app {
	t.Helper()
	return newAppWith(t, everybody)
}

// newAppWith runs api with the settings of an installation other than the default.
func newAppWith(t *testing.T, settings installation.Settings) *app {
	t.Helper()
	return newAppFrom(t, settings, true)
}

// newAppFrom runs api with the settings of an installation; integrations false switches outbound integrations off,
// as NACHO_OUTBOUND_INTEGRATIONS=false does.
func newAppFrom(t *testing.T, settings installation.Settings, integrations bool) *app {
	t.Helper()
	return newAppOf(t, testenv.Database(t), func(deps *api.Dependencies) {
		deps.Installation, deps.OutboundIntegrations = settings, integrations
	})
}

// newBuiltInApp runs api as an installation that signs people in with passwords only, without a provider
// (docs/specification.md 5.3), and without a captcha.
func newBuiltInApp(t *testing.T, settings installation.Settings) *app {
	t.Helper()
	return newAppOf(t, testenv.Database(t), func(deps *api.Dependencies) {
		deps.Installation, deps.Providers = settings, nil
	})
}

// testProvider is the ID of the stand-in provider of newApp, which person and signIn sign in through.
const testProvider = apptest.Provider

// passkeyHost is the host name the passkeys of a test belong to.
const passkeyHost = apptest.PasskeyHost

// newLimitedApp runs api, and what a test starts of worker, with a pool and timeouts of their own.
func newLimitedApp(t *testing.T, poolSize int32, timeouts config.DatabaseTimeouts) *app {
	t.Helper()
	return newAppOf(t, testenv.Database(t, func(cfg *config.Database) { cfg.PoolSize, cfg.Timeouts = poolSize, timeouts }), nil)
}

// newAppOf runs api with what lies outside its process replaced (apptest.New), a build of the web client and an
// application the installation names itself. everythingOn switches on the options that are off here. change, if there is
// one, replaces what a test is about.
func newAppOf(t *testing.T, database *testenv.DB, change func(*api.Dependencies)) *app {
	t.Helper()
	// The public origin is only known once the server listens; the session cookie needs HTTPS.
	var handler http.Handler
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		handler.ServeHTTP(w, r)
	}))
	server.StartTLS()
	t.Cleanup(server.Close)

	parts := apptest.New(t, server.URL, database, func(deps *api.Dependencies) {
		deps.WebDir = webClient(t, nil)
		deps.Applications = []auth.Application{namedApplication}
		if change != nil {
			change(deps)
		}
	})
	deps := parts.Deps
	a := &app{
		App: parts, origin: server.URL, server: server,
		database: database, idp: parts.IDP, outbox: parts.Outbox, pushes: parts.Pushes, presence: parts.Presence,
		limits: parts.Limits, commands: parts.Commands, applications: parts.Applications, livekit: parts.LiveKit,
		thumbnails: parts.Thumbnails, box: deps.Box, public: deps.Public, bus: deps.Bus, store: deps.Store,
		pusher: deps.Push, media: deps.Calls, installation: deps.Installation,
	}
	a.role = startPod(t, deps)
	handler = a.role.Handler
	internal := http.NewServeMux()
	for _, route := range a.role.Internal {
		internal.Handle(route.Pattern, route.Handler)
	}
	a.internal = internal
	deps.Metrics = prometheus.NewRegistry()
	a.secondPod = httptest.NewServer(startPod(t, deps).Handler)
	t.Cleanup(a.secondPod.Close)
	return a
}

// startPod runs a pod of api until the test ends. Two pods share what deps names, the database and what else lies
// outside, and nothing else; each counts in a registry of its own.
func startPod(t *testing.T, deps api.Dependencies) *api.Role {
	t.Helper()
	role, err := api.New(deps)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	role.Start(ctx)
	return role
}

// startWorker runs the role worker until the test ends. Jobs the API has queued are worked from then on.
func (a *app) startWorker(t *testing.T) {
	t.Helper()
	a.StartWorker(t)
}

// startWorkerOn is startWorker with the given object store (apptest.App.StartWorkerOn).
func (a *app) startWorkerOn(t *testing.T, store chat.Store) {
	t.Helper()
	a.StartWorkerOn(t, store)
}

// sql runs a statement as the owner of the tables, past the rules that bind the application (apptest.App.SQL).
func (a *app) sql(t *testing.T, statement string, args ...any) {
	t.Helper()
	a.SQL(t, statement, args...)
}

func (a *app) count(t *testing.T, statement string, args ...any) int {
	t.Helper()
	return a.Count(t, statement, args...)
}

func eventually(t *testing.T, what string, done func() bool) {
	t.Helper()
	apptest.Eventually(t, what, done)
}

// mails waits until n e-mails to address have gone out and returns them.
func (a *app) mails(t *testing.T, address string, n int) []mail.Message {
	t.Helper()
	eventually(t, "e-mail to "+address, func() bool { return len(a.outbox.To(address)) >= n })
	messages := a.outbox.To(address)
	if len(messages) != n {
		t.Fatalf("%d e-mails to %s, want %d", len(messages), address, n)
	}
	return messages
}

var invitationLink = regexp.MustCompile(`https://\S+/invitations/([A-Za-z0-9_-]{43})`)

// tokenIn returns the token of the invitation link in an e-mail.
func (a *app) tokenIn(t *testing.T, message mail.Message) string {
	t.Helper()
	match := invitationLink.FindStringSubmatch(message.Body)
	if match == nil || !strings.HasPrefix(match[0], a.origin+"/invitations/") {
		t.Fatalf("e-mail carries no invitation link of this application:\n%s", message.Body)
	}
	return match[1]
}

// browser returns a client that keeps cookies like a browser and shows redirects instead of following.
func (a *app) browser(t *testing.T) *http.Client {
	t.Helper()
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	// The server hands out one client; every browser needs its own cookies and shares only the transport,
	// which trusts the certificate of the test server.
	return &http.Client{
		Transport:     a.server.Client().Transport,
		Jar:           jar,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

type answer struct {
	status int
	header http.Header
	body   []byte
}

func (a answer) errorCode(t *testing.T) string {
	t.Helper()
	var body struct {
		Code      string `json:"code"`
		Error     string `json:"error"`
		RequestID string `json:"requestId"`
	}
	if err := json.Unmarshal(a.body, &body); err != nil {
		t.Fatalf("error response is not JSON: %q", a.body)
	}
	if body.Error == "" || body.RequestID == "" || body.RequestID != a.header.Get("X-Request-Id") {
		t.Errorf("error response %q lacks a message or the request id of the header", a.body)
	}
	return body.Code
}

// fields returns the field errors of an invalid_request as "field: code".
func (a answer) fields(t *testing.T) []string {
	t.Helper()
	var body struct {
		Fields []struct{ Field, Code string } `json:"fields"`
	}
	if err := json.Unmarshal(a.body, &body); err != nil {
		t.Fatalf("error response is not JSON: %q", a.body)
	}
	var fields []string
	for _, field := range body.Fields {
		fields = append(fields, field.Field+": "+field.Code)
	}
	return fields
}

// failed reports whether the answer is the error with this status and code.
func (a answer) failed(t *testing.T, status int, code string) bool {
	t.Helper()
	return a.status == status && a.errorCode(t) == code
}

func (a *app) request(t *testing.T, client *http.Client, method, path string, header map[string]string, body io.Reader) answer {
	t.Helper()
	request, err := http.NewRequestWithContext(context.Background(), method, a.origin+path, body)
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range header {
		request.Header.Set(name, value)
	}
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	defer func() { _ = response.Body.Close() }()
	payload, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	return answer{status: response.StatusCode, header: response.Header, body: payload}
}

func (a *app) do(t *testing.T, client *http.Client, method, path string, header map[string]string) answer {
	t.Helper()
	return a.request(t, client, method, path, header, nil)
}

// signIn takes the browser through the sign-in at the provider testProvider and its answer.
func (a *app) signIn(t *testing.T, client *http.Client, subject, email string) answer {
	t.Helper()
	return a.signInWith(t, client, authtest.Tokens(subject, email, "refresh-"+subject))
}

func (a *app) signInWith(t *testing.T, client *http.Client, tokens auth.Tokens) answer {
	t.Helper()
	code := "code-" + tokens.Subject + "-" + tokens.RefreshToken
	a.idp.AddCode(code, tokens)
	if started := a.do(t, client, http.MethodGet, auth.ProviderLoginPath+testProvider, nil); started.status != http.StatusSeeOther {
		t.Fatalf("sign-in at the provider: status %d", started.status)
	}
	finished := a.do(t, client, http.MethodGet, auth.ProviderCallbackPath+testProvider+"?code="+url.QueryEscape(code)+"&state="+url.QueryEscape(a.idp.LastAuth().State), nil)
	if finished.status != http.StatusSeeOther || finished.header.Get("Location") != "/" {
		t.Fatalf("callback of the provider: status %d, Location %q", finished.status, finished.header.Get("Location"))
	}
	return finished
}

func (a *app) writing() map[string]string {
	return map[string]string{"X-Nacho-Csrf": "1", "Origin": a.origin}
}

func (a *app) sessionCount(t *testing.T) (n int) {
	t.Helper()
	if err := a.database.Pool.QueryRow(context.Background(), "select count(*) from sessions").Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// person is somebody with an account and a browser that is signed in.
type person struct {
	name   string
	email  string
	client *http.Client
	id     uuid.UUID
}

// person signs somebody in whose account carries name, with the address <name>@example.com.
func (a *app) person(t *testing.T, name string) *person {
	t.Helper()
	p := &person{name: name, email: name + "@example.com", client: a.browser(t)}
	tokens := authtest.Tokens("kc-"+name, p.email, "refresh-"+name)
	tokens.Name = strings.ToUpper(name[:1]) + name[1:]
	a.signInWith(t, p.client, tokens)
	p.id = into[openapi.Account](t, a.call(t, p, http.MethodGet, "/api/v1/account", nil), http.StatusOK).Id
	return p
}

// call sends a request of the web client: a JSON body if there is one, and on writing requests the
// header and origin the server demands. extra adds headers such as If-Match.
func (a *app) call(t *testing.T, who *person, method, path string, body any, extra ...map[string]string) answer {
	t.Helper()
	header := map[string]string{}
	if method != http.MethodGet {
		header = a.writing()
	}
	var payload io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		payload = bytes.NewReader(encoded)
		header["Content-Type"] = "application/json"
	}
	for _, more := range extra {
		for name, value := range more {
			header[name] = value
		}
	}
	return a.request(t, who.client, method, path, header, payload)
}

// into decodes the body of an answer that must have the given status.
func into[T any](t *testing.T, got answer, status int) T {
	t.Helper()
	var value T
	if got.status != status {
		t.Fatalf("status %d, want %d; body %q", got.status, status, got.body)
	}
	decoder := json.NewDecoder(bytes.NewReader(got.body))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&value); err != nil {
		t.Fatalf("body %q does not fit %T: %v", got.body, value, err)
	}
	return value
}

func ifMatch(etag string) map[string]string {
	return map[string]string{"If-Match": etag}
}

type object = map[string]any

func spacePath(space openapi.Space, rest ...string) string {
	return "/api/v1/spaces/" + space.Id.String() + strings.Join(rest, "")
}

// space creates a space owned by who.
func (a *app) space(t *testing.T, who *person, slug string) openapi.Space {
	t.Helper()
	created := a.call(t, who, http.MethodPost, "/api/v1/spaces", object{"name": strings.ToUpper(slug[:1]) + slug[1:], "slug": slug})
	return into[openapi.Space](t, created, http.StatusCreated)
}

// link creates an invitation link for the space and returns its token.
func (a *app) link(t *testing.T, who *person, space openapi.Space, body object) (openapi.Invitation, string) {
	t.Helper()
	if body == nil {
		body = object{}
	}
	body["kind"] = "link"
	invitation := into[openapi.Invitation](t, a.call(t, who, http.MethodPost, spacePath(space, "/invitations"), body), http.StatusCreated)
	if invitation.Url == nil || !strings.HasPrefix(*invitation.Url, a.origin+"/invitations/") {
		t.Fatalf("link invitation carries the address %v", invitation.Url)
	}
	return invitation, strings.TrimPrefix(*invitation.Url, a.origin+"/invitations/")
}

// join makes who a member of the space through a fresh link of inviter, with the given role. The link is
// for this one use, so that it leaves no open invitation behind.
func (a *app) join(t *testing.T, inviter *person, space openapi.Space, who *person, role string) openapi.Member {
	t.Helper()
	_, token := a.link(t, inviter, space, object{"maxUses": 1})
	accepted := into[openapi.InvitationAcceptance](t, a.call(t, who, http.MethodPut, "/api/v1/invitations/"+token+"/acceptance", nil), http.StatusCreated)
	if role == "member" {
		return accepted.Member
	}
	updated := a.call(t, inviter, http.MethodPatch, spacePath(space, "/members/", accepted.Member.Id.String()), object{"role": role})
	return into[openapi.Member](t, updated, http.StatusOK)
}

func authTokens(subject, email string) auth.Tokens {
	return authtest.Tokens(subject, email, "refresh-"+subject)
}

// conversations returns the conversations who belongs to in the space, without the one with only themselves in it.
func (a *app) conversations(t *testing.T, who *person, space openapi.Space) []openapi.Conversation {
	t.Helper()
	listed := into[openapi.ConversationList](t, a.call(t, who, http.MethodGet, spacePath(space, "/conversations"), nil), http.StatusOK).Items
	return slices.DeleteFunc(listed, isOwnChat)
}

// isOwnChat reports whether a conversation is the one that every person has with nobody but themselves in it
// (docs/specification.md 3.6).
func isOwnChat(conversation openapi.Conversation) bool {
	return conversation.Kind == openapi.Dm && conversation.MemberCount == 1
}

// mainChannel returns the channel every member of the space belongs to.
func (a *app) mainChannel(t *testing.T, who *person, space openapi.Space) openapi.Conversation {
	t.Helper()
	for _, conversation := range a.conversations(t, who, space) {
		if conversation.IsMain {
			return conversation
		}
	}
	t.Fatalf("%s is in no main channel of %s", who.name, space.Slug)
	return openapi.Conversation{}
}

func conversationPath(space openapi.Space, conversation uuid.UUID, rest ...string) string {
	return spacePath(space, "/conversations/", conversation.String()) + strings.Join(rest, "")
}

// conversation returns a conversation as who sees it now.
func (a *app) conversation(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID) openapi.Conversation {
	t.Helper()
	return into[openapi.Conversation](t, a.call(t, who, http.MethodGet, conversationPath(space, conversation), nil), http.StatusOK)
}

// channel creates a channel in the space; body may add to or replace what is sent.
func (a *app) channel(t *testing.T, who *person, space openapi.Space, name string, body object) openapi.Conversation {
	t.Helper()
	request := object{"name": name}
	for key, value := range body {
		request[key] = value
	}
	return into[openapi.Conversation](t, a.call(t, who, http.MethodPost, spacePath(space, "/channels"), request), http.StatusCreated)
}

// say sends a message as who.
func (a *app) say(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, text string) openapi.Message {
	t.Helper()
	sent := a.call(t, who, http.MethodPost, conversationPath(space, conversation, "/messages"), object{"clientId": uuid.NewString(), "body": text})
	return into[openapi.Message](t, sent, http.StatusCreated)
}

// history returns what who can read of a conversation, oldest first; query narrows it down.
func (a *app) history(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, query string) []openapi.Message {
	t.Helper()
	listed := a.call(t, who, http.MethodGet, conversationPath(space, conversation, "/messages")+query, nil)
	return into[openapi.MessageList](t, listed, http.StatusOK).Items
}
