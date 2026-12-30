//go:build integration

package api_test

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/web"
)

// The role as a whole (Dependencies, New): with every option of an installation on, and with every one off. What the
// options do has tests of its own; these say that each of them reaches the role.

// everythingOn switches on what newAppOf leaves out: a captcha, a bucket api sets up itself, a name of the
// installation, a platform admin, who is the owner of the world, rate limits nobody reaches.
func everythingOn(t *testing.T) func(*api.Dependencies) {
	t.Helper()
	captcha, err := auth.NewCaptcha([]byte("the captcha key of a test"), 30, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	return func(deps *api.Dependencies) {
		deps.Captcha = captcha
		deps.Store, deps.ManageBucket = storage.New(testenv.NewBucket(t)), true
		deps.UploadOrigins = []string{"https://desktop.nacho.example"}
		deps.AppName = "Acme Chat"
		deps.Installation.PlatformAdmins = installation.PlatformAdmins{"ada@example.com"}
		deps.Limits.(*apptest.Limits).Set.Store(ratelimit.NewSet(ratelimit.Defaults().Scaled(1000), nil))
	}
}

// ready waits until the pod takes requests: the bucket is set up then, and the files of its build are in it.
func (a *app) ready(t *testing.T) {
	t.Helper()
	eventually(t, "the pod ready", func() bool { return a.role.Ready() == nil })
}

// publicConfig is what the page tells the web client about the installation.
func (a *app) publicConfig(t *testing.T) web.PublicConfig {
	t.Helper()
	page := a.do(t, a.browser(t), http.MethodGet, "/", nil)
	found := regexp.MustCompile(`<script id="public-config" type="application/json">(.*?)</script>`).FindSubmatch(page.body)
	if found == nil {
		t.Fatalf("GET /: status %d, no public configuration in %q", page.status, page.body)
	}
	var config web.PublicConfig
	if err := json.Unmarshal(found[1], &config); err != nil {
		t.Fatalf("public configuration %q: %v", found[1], err)
	}
	config.Build = ""
	return config
}

// nothingThere are the operations the owner of the world gets "not found" for although the role serves them: the
// world has nothing of the kind.
var nothingThere = map[string]string{
	"getLinkPreviewImage":         "no message with a link",
	"deleteLinkPreview":           "no message with a link",
	"getMessageForm":              "no message with a form",
	"createFormSubmission":        "no message with a form",
	"createMessageChoice":         "no message with buttons",
	"getNotification":             "no notification of the owner",
	"getSavedMessageNotification": "no reminder of the owner is due",
	"getChannelInvitation":        "no invitation to a shared channel",
	"deleteChannelInvitation":     "no invitation to a shared channel",
	"getSharedChannel":            "no shared channel",
	"deleteSharedChannel":         "no shared channel",
	"deletePrivateChannel":        "no private channel",
	"getAccountInvitationIcon":    "no invitation of the owner",
	"acceptAccountInvitation":     "no invitation of the owner",
	"getJoinableSpaceIcon":        "the owner is a member already",
	"joinSpace":                   "the owner is a member already",
	"getAccountAvatar":            "no picture of the owner",
	"getSpaceDeletion":            "no deletion under way",
	"getApplicationRequest":       "no application asks",
	"deleteConnectedApplication":  "no connected application",
	"createRecoveryCodes":         "no second factor of the owner",
}

// inOrder puts operations in an order in which one that changes something leaves the others what they are aimed at: first
// what reads, then what writes, then what deletes, from the inside out; what takes other things with it comes last.
func inOrder(operations []api.Operation) {
	last := []string{
		"deleteMessage", "deleteConversation", "putPlatformSpaceSuspension", "deletePlatformSpaceSuspension",
		"putPlatformSpaceDeletion", "putSpaceDeletion", "deleteSpaceDeletion", "deleteSession",
	}
	rank := func(op api.Operation) int {
		switch at := slices.Index(last, op.ID); {
		case at >= 0:
			return 3 + at
		case op.Method == http.MethodGet:
			return 0
		case op.Method == http.MethodDelete:
			return 2
		default:
			return 1
		}
	}
	slices.SortStableFunc(operations, func(x, y api.Operation) int {
		return cmp.Or(rank(x)-rank(y), len(y.Path)-len(x.Path))
	})
}

// With every option on, no route of the description is missing, and no service behind one says that the installation
// lacks something.
func TestWithEveryOptionOnEveryOperationIsServed(t *testing.T) {
	t.Parallel()
	a := newAppOf(t, testenv.Database(t), everythingOn(t))
	a.ready(t)
	w := a.world(t)
	operations := slices.Clone(api.LoadDescription(t).Operations)

	// Without a session, a route answers before it looks for anything. One that is not there is not found under /api/;
	// elsewhere the web client answers in its place, with the page or, to what writes, that it takes nothing.
	for _, op := range operations {
		got := a.send(t, a.browser(t), w, op, w.space.Id, w.member, a.writing())
		page := strings.HasPrefix(got.header.Get("Content-Type"), "text/html")
		if got.status == http.StatusNotFound || got.status == http.StatusMethodNotAllowed || got.status >= 500 || page {
			t.Errorf("%s (%s %s) without a session: status %d, body %q", op.ID, op.Method, op.Path, got.status, got.body)
		}
	}

	inOrder(operations)
	for _, op := range operations {
		got := a.send(t, w.owner.client, w, op, w.space.Id, w.member, a.writing())
		why, expected := nothingThere[op.ID]
		switch {
		case expected && got.status != http.StatusNotFound:
			t.Errorf("%s answers with status %d; nothingThere says: %s", op.ID, got.status, why)
		case !expected && got.status == http.StatusNotFound, got.status >= 500:
			t.Errorf("%s (%s %s): status %d, body %q", op.ID, op.Method, op.Path, got.status, got.body)
		case got.status == http.StatusConflict && strings.HasSuffix(got.errorCode(t), "_off"):
			t.Errorf("%s says that something is switched off: %q", op.ID, got.body)
		}
	}
}

// What an installation switches on is there: for the web client, on the public and the internal port, and in the
// metrics.
func TestEveryOptionReachesTheRole(t *testing.T) {
	t.Parallel()
	registry := prometheus.NewRegistry()
	on := everythingOn(t)
	a := newAppOf(t, testenv.Database(t), func(deps *api.Dependencies) {
		on(deps)
		deps.Metrics = registry
	})
	anonymous := a.browser(t)

	want := web.PublicConfig{
		Registration: true, AppName: "Acme Chat", LinkPreviews: true, OutboundIntegrations: true, Captcha: true,
		PasswordSignIn: true, Providers: []web.SignInProvider{{ID: testProvider, Name: "Test"}}, Calls: true, ConnectedApplications: true,
		ClientErrorReports: true,
	}
	if got := a.publicConfig(t); !reflect.DeepEqual(got, want) {
		t.Errorf("public configuration %+v, want %+v", got, want)
	}
	page := a.do(t, anonymous, http.MethodGet, "/", nil)
	if policy := page.header.Get("Content-Security-Policy"); !strings.Contains(policy, "wss://calls.nacho.example") || !strings.Contains(policy, a.store.PublicOrigin()) {
		t.Errorf("the page may not reach the media server and the object store: %q", policy)
	}
	// A captcha is asked for, not only offered.
	register := a.postBefore(t, anonymous, "/auth/registrations", map[string]string{"email": "ada@example.com", "captcha": ""})
	if !register.failed(t, http.StatusBadRequest, "captcha_failed") {
		t.Errorf("registration without the captcha: status %d, body %q", register.status, register.body)
	}
	ada := a.person(t, "ada")
	// The name of the installation with digits is no password.
	named := a.call(t, ada, http.MethodPut, "/api/v1/account/password", object{"currentPassword": "", "newPassword": "acme-chat-2026"})
	if !named.failed(t, http.StatusBadRequest, "invalid_request") || !strings.Contains(string(named.body), "too_simple") {
		t.Errorf("the name of the installation as a password: status %d, body %q", named.status, named.body)
	}
	// The built-in sign-in knows the provider: it prepares linking it to an account.
	linked := a.call(t, ada, http.MethodPost, "/api/v1/account/identity-links", object{"provider": testProvider, "password": ""})
	if linked.status != http.StatusNoContent {
		t.Errorf("linking the provider: status %d, body %q", linked.status, linked.body)
	}
	// It checks passkeys for the host name of the installation.
	prepared := into[openapi.PasskeySetup](t, a.call(t, ada, http.MethodPost, "/api/v1/account/passkey-setups", object{"password": ""}), http.StatusOK)
	if prepared.Options.Rp.Id != passkeyHost {
		t.Errorf("a passkey would belong to %q, want %q", prepared.Options.Rp.Id, passkeyHost)
	}
	// Connected applications: how one finds the server, and the endpoint itself, which wants a token.
	for _, path := range []string{urls.ResourceMetadataPath, urls.AuthorizationMetadataPath} {
		if got := a.do(t, anonymous, http.MethodGet, path, nil); got.status != http.StatusOK || got.header.Get("Content-Type") != "application/json" {
			t.Errorf("GET %s: status %d, body %q", path, got.status, got.body)
		}
	}
	if got := a.do(t, anonymous, http.MethodGet, urls.ResourceMetadataPath, nil); !strings.Contains(string(got.body), `"resource_name":"Acme Chat"`) {
		t.Errorf("the metadata of the server lack the name of the installation: %s", got.body)
	}
	if got := a.do(t, anonymous, http.MethodPost, urls.MCPPath, nil); got.status != http.StatusUnauthorized {
		t.Errorf("POST %s without a token: status %d, body %q", urls.MCPPath, got.status, got.body)
	}
	// Both internal routes refuse who does not sign, and neither is on the public port.
	for _, path := range []string{auth.ProviderBackchannelLogoutPath + testProvider, api.CallEventsPath} {
		recorder := httptest.NewRecorder()
		a.internal.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, path, strings.NewReader("")))
		if recorder.Code != http.StatusBadRequest && recorder.Code != http.StatusUnauthorized {
			t.Errorf("POST %s on the internal port: status %d, body %q", path, recorder.Code, recorder.Body)
		}
	}

	families, err := registry.Gather()
	if err != nil {
		t.Fatal(err)
	}
	counted := map[string]bool{}
	for _, family := range families {
		counted[family.GetName()] = true
	}
	for _, name := range []string{
		"nacho_client_errors_total", "nacho_events_failed_total", "nacho_http_requests_total", "nacho_mcp_calls_total", "nacho_media_requests_total",
		"nacho_outbound_requests_total", "nacho_rate_limited_total", "nacho_sign_in_failures_total",
		"nacho_web_assets_fallback_total", "nacho_workflow_runs_total", "nacho_workflow_unknown_definitions_total",
	} {
		if !counted[name] {
			t.Errorf("the metrics of the role lack %s", name)
		}
	}
}

// What an installation leaves out is off, and nothing else goes with it.
func TestEveryOptionLeftOutIsOff(t *testing.T) {
	t.Parallel()
	registry := prometheus.NewRegistry()
	a := newAppOf(t, testenv.Database(t), func(deps *api.Dependencies) {
		// The provider stays: somebody has to sign in.
		*deps = api.Dependencies{
			Pool: deps.Pool, Bus: deps.Bus, Store: storage.New(testenv.NewBucket(t)), Box: deps.Box, Public: deps.Public,
			WebDir: deps.WebDir, Installation: deps.Installation, Passwords: deps.Passwords, Push: deps.Push,
			Outbound: deps.Outbound, Limits: deps.Limits, Metrics: registry, Providers: deps.Providers, DNS: deps.DNS,
		}
	})
	want := web.PublicConfig{Registration: true, AppName: "Nacho", Providers: []web.SignInProvider{{ID: testProvider, Name: "Test"}}}
	if got := a.publicConfig(t); !reflect.DeepEqual(got, want) {
		t.Errorf("public configuration %+v, want %+v", got, want)
	}
	anonymous := a.browser(t)
	if got := a.do(t, anonymous, http.MethodGet, "/auth/captcha", nil); got.status != http.StatusNotFound {
		t.Errorf("GET /auth/captcha: status %d, body %q", got.status, got.body)
	}
	// Nobody claims the addresses of connected applications: they show the web client, like every other one.
	for _, path := range []string{"/auth/authorize", urls.ResourceMetadataPath, urls.AuthorizationMetadataPath, urls.MCPPath} {
		if got := a.do(t, anonymous, http.MethodGet, path, nil); !strings.HasPrefix(got.header.Get("Content-Type"), "text/html") {
			t.Errorf("GET %s: status %d, body %q", path, got.status, got.body)
		}
	}
	signIn := a.postBefore(t, anonymous, "/auth/sign-ins", map[string]string{"email": "ada@example.com", "password": "correct horse battery"})
	if signIn.status != http.StatusNotFound {
		t.Errorf("sign-in with a password: status %d, body %q", signIn.status, signIn.body)
	}
	var internal []string
	for _, route := range a.role.Internal {
		internal = append(internal, route.Pattern)
	}
	if want := []string{"POST " + auth.ProviderBackchannelLogoutPath + "{provider}"}; !slices.Equal(internal, want) {
		t.Errorf("internal routes %q, want %q", internal, want)
	}

	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	if got := a.call(t, ada, http.MethodPost, conversationPath(acme, general.Id, "/calls"), nil); !got.failed(t, http.StatusConflict, "calls_off") {
		t.Errorf("a call: status %d, body %q", got.status, got.body)
	}
	a.say(t, ada, acme, general.Id, "see https://example.com/article")
	if n := a.count(t, "select count(*) from link_previews"); n != 0 {
		t.Errorf("%d links wait for a preview, want none", n)
	}
	// Custom commands and event subscriptions call the systems of a space, each with a switch of its own. So do the web
	// requests of workflows (TestWebRequestsWhereIntegrationsAreOff).
	bot := a.bot(t, ada, acme, "Deploy")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	command := a.customCommand(t, ada, acme, object{"name": "deploy", "url": "https://hooks.example.com/deploy", "botId": bot.Id})
	if reason := command.Command.DisabledReason; reason == nil || *reason != openapi.CustomCommandDisabledReasonIntegrationsOff {
		t.Errorf("a custom command is off for %v, want integrations_off", reason)
	}
	subscribed := a.call(t, ada, http.MethodPost, spacePath(acme, "/bots/"+bot.Id.String()+"/event-subscriptions"),
		object{"url": "https://hooks.example.com/events", "eventTypes": []string{"message.created"}})
	if !subscribed.failed(t, http.StatusConflict, "integrations_off") {
		t.Errorf("an event subscription: status %d, body %q", subscribed.status, subscribed.body)
	}

	families, err := registry.Gather()
	if err != nil {
		t.Fatal(err)
	}
	for _, family := range families {
		if name := family.GetName(); name == "nacho_media_requests_total" || name == "nacho_mcp_calls_total" {
			t.Errorf("the metrics count what is off: %s", name)
		}
	}
	// The bucket is somebody else's: api does not create it.
	if _, _, err := a.store.List(context.Background(), ""); !errors.Is(err, storage.ErrNotFound) {
		t.Errorf("the bucket nobody set up: %v, want ErrNotFound", err)
	}
}

// The bucket of the chart's own object store does not exist when the first pod starts: api creates it, lets the pages
// of the application and the further origins upload into it, puts the files of its build there and answers for those of
// other builds. Until its own files are there, a pod is not ready.
func TestTheRoleSetsUpItsBucketAndPublishesItsBuild(t *testing.T) {
	t.Parallel()
	name := func(what string) string {
		return "assets/" + what + "-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:8] + ".js"
	}
	this, other := name("index"), name("index")
	on := everythingOn(t)
	bucket := testenv.NewBucket(t)
	withBuild := func(file, content string) func(*api.Dependencies) {
		return func(deps *api.Dependencies) {
			on(deps)
			deps.Store, deps.WebDir = storage.New(bucket), webClient(t, map[string]string{file: content})
		}
	}
	database := testenv.Database(t)
	a := newAppOf(t, database, withBuild(this, "this build"))
	if a.role.Ready() == nil {
		t.Error("the pod is ready before the files of its build are in the bucket")
	}
	a.ready(t)
	b := newAppOf(t, database, withBuild(other, "another build"))
	b.ready(t)
	for _, pod := range []*app{a, b} {
		for file, content := range map[string]string{this: "this build", other: "another build"} {
			if got := pod.do(t, pod.browser(t), http.MethodGet, "/"+file, nil); got.status != http.StatusOK || string(got.body) != content {
				t.Errorf("GET /%s: status %d, body %q, want %q", file, got.status, got.body, content)
			}
		}
	}

	target, err := url.Parse(b.store.UploadURL("spaces/test/cors", 1).URL)
	if err != nil {
		t.Fatal(err)
	}
	target.RawQuery = ""
	for origin, allowed := range map[string]bool{b.origin: true, "https://desktop.nacho.example": true, "https://evil.example": false} {
		// The rules follow the bucket in a moment of their own.
		eventually(t, "the rules of the bucket for "+origin, func() bool {
			request, err := http.NewRequest(http.MethodOptions, target.String(), nil)
			if err != nil {
				t.Fatal(err)
			}
			request.Header.Set("Origin", origin)
			request.Header.Set("Access-Control-Request-Method", http.MethodPut)
			response, err := http.DefaultClient.Do(request)
			if err != nil {
				t.Fatal(err)
			}
			_ = response.Body.Close()
			return (response.Header.Get("Access-Control-Allow-Origin") == origin) == allowed
		})
	}
}
