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
	"strings"
	"testing"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

// app is the role api as cmd/nacho wires it, with a stand-in for Keycloak.
type app struct {
	origin   string
	idp      *authtest.IdentityProvider
	database *testenv.DB
	server   *httptest.Server
}

func newApp(t *testing.T) *app {
	t.Helper()
	database := testenv.Database(t)
	idp := &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/auth"}

	// The public origin is only known once the server listens; the session cookie needs HTTPS.
	var handler http.Handler
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		handler.ServeHTTP(w, r)
	}))
	server.StartTLS()
	t.Cleanup(server.Close)

	base, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	public := urls.New(base)
	box, err := secret.NewBox([][]byte{bytes.Repeat([]byte{4}, 32)})
	if err != nil {
		t.Fatal(err)
	}
	jobs, err := worker.NewInserter(database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	sessions := auth.NewManager(database.Pool, idp, box, testenv.NATS(t), jobs)
	mux := http.NewServeMux()
	auth.NewHandlers(sessions, idp, box, public).Register(mux)
	api.Register(mux, database.Pool, sessions, public)
	handler = httpx.Wrap(mux, httpx.NewMetrics(prometheus.NewRegistry(), "api"), func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	})
	return &app{origin: server.URL, idp: idp, database: database, server: server}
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

func (a *app) do(t *testing.T, client *http.Client, method, path string, header map[string]string) answer {
	t.Helper()
	request, err := http.NewRequestWithContext(context.Background(), method, a.origin+path, nil)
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
	body, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	return answer{status: response.StatusCode, header: response.Header, body: body}
}

// signIn takes the browser through /auth/login and the answer of the identity provider.
func (a *app) signIn(t *testing.T, client *http.Client, subject, email string) answer {
	t.Helper()
	a.idp.AddCode("code-"+subject, authtest.Tokens(subject, email, "refresh-"+subject))
	if started := a.do(t, client, http.MethodGet, "/auth/login", nil); started.status != http.StatusSeeOther {
		t.Fatalf("/auth/login: status %d", started.status)
	}
	finished := a.do(t, client, http.MethodGet, "/auth/callback?code=code-"+subject+"&state="+url.QueryEscape(a.idp.LastAuth().State), nil)
	if finished.status != http.StatusSeeOther || finished.header.Get("Location") != "/" {
		t.Fatalf("/auth/callback: status %d, Location %q", finished.status, finished.header.Get("Location"))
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

func TestOnlyTheVersionIsOpen(t *testing.T) {
	a := newApp(t)
	anonymous := a.browser(t)

	version := a.do(t, anonymous, http.MethodGet, "/api/version", nil)
	if version.status != http.StatusOK || !strings.Contains(string(version.body), `"build"`) {
		t.Errorf("GET /api/version: status %d, body %q", version.status, version.body)
	}
	if version.header.Get("Cache-Control") != "no-store" {
		t.Error("an API response may be cached")
	}

	account := a.do(t, anonymous, http.MethodGet, "/api/v1/account", nil)
	if account.status != http.StatusUnauthorized || account.errorCode(t) != "unauthenticated" {
		t.Errorf("GET /api/v1/account without session: status %d, body %q", account.status, account.body)
	}
	// Even with the CSRF header in place, signing out needs a session.
	signOut := a.do(t, anonymous, http.MethodDelete, "/api/v1/session", a.writing())
	if signOut.status != http.StatusUnauthorized || signOut.errorCode(t) != "unauthenticated" {
		t.Errorf("DELETE /api/v1/session without session: status %d, body %q", signOut.status, signOut.body)
	}
}

// Paths under /api/ that no operation claims must not fall through to the web client.
func TestUnknownAPIPathsAnswerInTheErrorFormat(t *testing.T) {
	a := newApp(t)
	for _, target := range []struct{ method, path string }{
		{http.MethodGet, "/api/v1/nothing"},
		{http.MethodGet, "/api/"},
		{http.MethodPost, "/api/v1/account"},
		{http.MethodPut, "/api/version"},
	} {
		got := a.do(t, a.browser(t), target.method, target.path, a.writing())
		if got.status != http.StatusNotFound || got.errorCode(t) != "not_found" {
			t.Errorf("%s %s: status %d, body %q", target.method, target.path, got.status, got.body)
		}
	}
}

func TestSignInSetsAHostBoundCookieAndShowsTheAccount(t *testing.T) {
	a := newApp(t)
	client := a.browser(t)
	finished := a.signIn(t, client, "kc-ada", "ada@example.com")

	var session *http.Cookie
	for _, cookie := range (&http.Response{Header: finished.header}).Cookies() {
		if cookie.Name == auth.SessionCookie {
			session = cookie
		}
	}
	if session == nil {
		t.Fatal("no session cookie")
	}
	// __Host- demands Secure, Path=/ and no Domain; HttpOnly keeps it from scripts.
	if !session.Secure || !session.HttpOnly || session.Path != "/" || session.Domain != "" || session.SameSite != http.SameSiteLaxMode {
		t.Errorf("session cookie attributes = %+v", session)
	}

	account := a.do(t, client, http.MethodGet, "/api/v1/account", nil)
	if account.status != http.StatusOK {
		t.Fatalf("GET /api/v1/account: status %d, body %q", account.status, account.body)
	}
	var body struct {
		ID        string `json:"id"`
		Email     string `json:"email"`
		CreatedAt string `json:"createdAt"`
	}
	if err := json.Unmarshal(account.body, &body); err != nil || body.ID == "" || body.Email != "ada@example.com" || body.CreatedAt == "" {
		t.Errorf("account = %q (%v)", account.body, err)
	}
	if strings.Contains(string(account.body), "kc-ada") {
		t.Error("the account reveals the id at the identity provider")
	}

	// Somebody who is signed in is not sent to Keycloak again.
	again := a.do(t, client, http.MethodGet, "/auth/login?returnTo=/s/acme", nil)
	if again.status != http.StatusSeeOther || again.header.Get("Location") != "/s/acme" {
		t.Errorf("/auth/login with a session: status %d, Location %q", again.status, again.header.Get("Location"))
	}
}

func TestSecondSignInReplacesTheSessionOfTheBrowser(t *testing.T) {
	a := newApp(t)
	client := a.browser(t)
	a.signIn(t, client, "kc-ada", "ada@example.com")

	// The callback arrives although the browser already holds a session, e.g. from a second tab.
	a.idp.AddCode("code-again", authtest.Tokens("kc-ada", "ada@example.com", "refresh-again"))
	anonymous := a.browser(t)
	a.do(t, anonymous, http.MethodGet, "/auth/login", nil)
	loginURL, err := url.Parse(a.origin)
	if err != nil {
		t.Fatal(err)
	}
	client.Jar.SetCookies(loginURL, anonymous.Jar.Cookies(loginURL))
	finished := a.do(t, client, http.MethodGet, "/auth/callback?code=code-again&state="+url.QueryEscape(a.idp.LastAuth().State), nil)
	if finished.status != http.StatusSeeOther || finished.header.Get("Location") != "/" {
		t.Fatalf("second callback: status %d, Location %q", finished.status, finished.header.Get("Location"))
	}

	if n := a.sessionCount(t); n != 1 {
		t.Errorf("%d sessions for one browser, want 1", n)
	}
	if account := a.do(t, client, http.MethodGet, "/api/v1/account", nil); account.status != http.StatusOK {
		t.Errorf("after the second sign-in: status %d", account.status)
	}
}

// A page of another site can make the browser send the cookie, but it can neither set the header nor
// fake the origin.
func TestWritingNeedsHeaderAndOrigin(t *testing.T) {
	a := newApp(t)
	client := a.browser(t)
	a.signIn(t, client, "kc-ada", "ada@example.com")

	attempts := map[string]map[string]string{
		"nothing":            nil,
		"header only":        {"X-Nacho-Csrf": "1"},
		"origin only":        {"Origin": a.origin},
		"foreign origin":     {"X-Nacho-Csrf": "1", "Origin": "https://evil.example"},
		"null origin":        {"X-Nacho-Csrf": "1", "Origin": "null"},
		"other header value": {"X-Nacho-Csrf": "true", "Origin": a.origin},
	}
	for name, header := range attempts {
		got := a.do(t, client, http.MethodDelete, "/api/v1/session", header)
		if got.status != http.StatusForbidden || got.errorCode(t) != "origin_rejected" {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	if account := a.do(t, client, http.MethodGet, "/api/v1/account", nil); account.status != http.StatusOK {
		t.Fatalf("a rejected request ended the session: status %d", account.status)
	}
}

func TestSignOutEndsTheSessionHereAndQueuesTheSignOutAtTheProvider(t *testing.T) {
	a := newApp(t)
	client := a.browser(t)
	a.signIn(t, client, "kc-ada", "ada@example.com")
	other := a.browser(t)
	a.signIn(t, other, "kc-grace", "grace@example.com")

	signedOut := a.do(t, client, http.MethodDelete, "/api/v1/session", a.writing())
	if signedOut.status != http.StatusNoContent {
		t.Fatalf("DELETE /api/v1/session: status %d, body %q", signedOut.status, signedOut.body)
	}
	if cleared := signedOut.header.Get("Set-Cookie"); !strings.HasPrefix(cleared, auth.SessionCookie+"=;") || !strings.Contains(cleared, "Max-Age=0") {
		t.Errorf("Set-Cookie = %q, want the session cookie removed", cleared)
	}
	var queued int
	err := a.database.Pool.QueryRow(context.Background(), "select count(*) from river.river_job where kind = $1",
		auth.ProviderLogoutArgs{}.Kind()).Scan(&queued)
	if err != nil || queued != 1 {
		t.Errorf("%d sign-outs queued for the provider (%v), want 1", queued, err)
	}

	if account := a.do(t, client, http.MethodGet, "/api/v1/account", nil); account.status != http.StatusUnauthorized {
		t.Errorf("after sign-out: status %d", account.status)
	}
	if account := a.do(t, other, http.MethodGet, "/api/v1/account", nil); account.status != http.StatusOK {
		t.Errorf("the sign-out ended the session of somebody else: status %d", account.status)
	}
}
