//go:build integration

package api_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
)

func TestOnlyTheVersionIsOpen(t *testing.T) {
	t.Parallel()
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
	t.Parallel()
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

// Every answer under /api/ is marked as no page and as nothing to keep, also when no operation is reached:
// a parameter that cannot be read, a body that cannot be read, a path no operation claims.
func TestEveryAnswerOfTheAPIIsMarkedAsNoPage(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	json := map[string]string{"Content-Type": "application/json"}
	for _, target := range []struct {
		name, method, path string
		header             map[string]string
		body               string
		status             int
	}{
		{"an operation", http.MethodGet, "/api/version", nil, "", http.StatusOK},
		{"a parameter that cannot be read", http.MethodGet, "/api/v1/spaces/not-an-id", nil, "", http.StatusBadRequest},
		{"a body that cannot be read", http.MethodPost, "/api/v1/spaces", json, "{", http.StatusBadRequest},
		{"a path no operation claims", http.MethodGet, "/api/v1/nothing", nil, "", http.StatusNotFound},
	} {
		got := a.request(t, a.browser(t), target.method, target.path, target.header, strings.NewReader(target.body))
		if got.status != target.status {
			t.Errorf("%s: status %d, body %q, want %d", target.name, got.status, got.body, target.status)
		}
		for name, want := range map[string]string{
			"X-Content-Type-Options":  "nosniff",
			"Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; sandbox",
			"Cache-Control":           "no-store",
		} {
			if value := got.header.Get(name); value != want {
				t.Errorf("%s: %s = %q, want %q", target.name, name, value, want)
			}
		}
	}
}

func TestSignInSetsAHostBoundCookieAndShowsTheAccount(t *testing.T) {
	t.Parallel()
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

	// Somebody who is signed in is not sent to the sign-in again.
	again := a.do(t, client, http.MethodGet, "/auth/login?returnTo=/s/acme", nil)
	if again.status != http.StatusSeeOther || again.header.Get("Location") != "/s/acme" {
		t.Errorf("/auth/login with a session: status %d, Location %q", again.status, again.header.Get("Location"))
	}
}

func TestSecondSignInReplacesTheSessionOfTheBrowser(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	client := a.browser(t)
	a.signIn(t, client, "kc-ada", "ada@example.com")

	// The callback arrives although the browser already holds a session, e.g. from a second tab.
	a.idp.AddCode("code-again", authtest.Tokens("kc-ada", "ada@example.com", "refresh-again"))
	anonymous := a.browser(t)
	a.do(t, anonymous, http.MethodGet, auth.ProviderLoginPath+testProvider, nil)
	loginURL, err := url.Parse(a.origin)
	if err != nil {
		t.Fatal(err)
	}
	client.Jar.SetCookies(loginURL, anonymous.Jar.Cookies(loginURL))
	finished := a.do(t, client, http.MethodGet, auth.ProviderCallbackPath+testProvider+"?code=code-again&state="+url.QueryEscape(a.idp.LastAuth().State), nil)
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
	t.Parallel()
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
	t.Parallel()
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

// The desktop app's sign-in (docs/specification.md 5.3): the person confirms on a page of the installation, whose form
// leads the browser into the app with a code; the app exchanges it with its verifier and puts the cookie from the
// answer into its web view. The app's session belongs to the same account and is a session of its own.
func TestTheDesktopAppSignsInWithACodeFromTheConfirmation(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	client := a.browser(t)
	a.signIn(t, client, "kc-ada", "ada@example.com")
	const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
	const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
	const state = "c3RhdGUtb2YtdGhlLWFwcC0xMjM"
	var ada struct {
		ID string `json:"id"`
	}
	if account := a.do(t, client, http.MethodGet, "/api/v1/account", nil); json.Unmarshal(account.body, &ada) != nil || ada.ID == "" {
		t.Fatalf("GET /api/v1/account: status %d, body %q", account.status, account.body)
	}
	confirm := func(origin string) answer {
		form := url.Values{"challenge": {challenge}, "state": {state}, "account": {ada.ID}}.Encode()
		header := map[string]string{"Content-Type": "application/x-www-form-urlencoded", "Origin": origin}
		return a.request(t, client, http.MethodPost, "/auth/app/confirm", header, strings.NewReader(form))
	}

	if refused := confirm("https://elsewhere.example"); !refused.failed(t, http.StatusForbidden, "origin_rejected") {
		t.Errorf("a confirmation from another site: status %d, body %q", refused.status, refused.body)
	}
	issued := confirm(a.origin)
	link, err := url.Parse(issued.header.Get("Location"))
	if issued.status != http.StatusSeeOther || err != nil {
		t.Fatalf("POST /auth/app/confirm: status %d, Location %q", issued.status, issued.header.Get("Location"))
	}
	base, err := url.Parse(a.origin)
	if err != nil {
		t.Fatal(err)
	}
	code := link.Query().Get("code")
	if link.Scheme != "nacho" || link.Host != base.Host || link.Path != "/auth/app/session" || link.Query().Get("state") != state || code == "" {
		t.Fatalf("Location = %q, want the link into the app with a code", link)
	}

	// The app is no browser: no cookies of its own, and it reads the cookie from the answer.
	app := a.browser(t)
	form := url.Values{"code": {code}, "verifier": {verifier}}.Encode()
	exchanged := a.request(t, app, http.MethodPost, "/auth/app/session", map[string]string{"Content-Type": "application/x-www-form-urlencoded"}, strings.NewReader(form))
	if exchanged.status != http.StatusOK || exchanged.header.Get("Set-Cookie") != "" {
		t.Fatalf("POST /auth/app/session: status %d, Set-Cookie %q", exchanged.status, exchanged.header.Get("Set-Cookie"))
	}
	var session auth.AppSession
	if err := json.Unmarshal(exchanged.body, &session); err != nil {
		t.Fatal(err)
	}
	cookie, err := http.ParseSetCookie(session.Cookie)
	if err != nil {
		t.Fatal(err)
	}
	app.Jar.SetCookies(base, []*http.Cookie{cookie})
	account := a.do(t, app, http.MethodGet, "/api/v1/account", nil)
	if account.status != http.StatusOK || !strings.Contains(string(account.body), "ada@example.com") {
		t.Errorf("the app's session: status %d, body %q", account.status, account.body)
	}
	if again := a.request(t, a.browser(t), http.MethodPost, "/auth/app/session", map[string]string{"Content-Type": "application/x-www-form-urlencoded"}, strings.NewReader(form)); again.status != http.StatusBadRequest {
		t.Errorf("second exchange: status %d", again.status)
	}
}

// The server reads a body before it looks at the session, so the limit is what bounds the work a stranger
// can cause. Up to the limit a body is read and judged; beyond it, it cannot be read at all.
func TestARequestBodyIsReadUpToItsLimit(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	const limit = 64 << 10
	// A request to create a space whose body is exactly size bytes long, most of them the name.
	send := func(client *http.Client, size int) answer {
		t.Helper()
		const frame = `{"slug":"big","name":""}`
		body := `{"slug":"big","name":"` + strings.Repeat("a", size-len(frame)) + `"}`
		header := a.writing()
		header["Content-Type"] = "application/json"
		return a.request(t, client, http.MethodPost, "/api/v1/spaces", header, strings.NewReader(body))
	}

	if got := send(ada.client, limit); !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"name: too_long"}) {
		t.Errorf("body at the limit: status %d, body %q; want it read and the name refused", got.status, got.body)
	}
	if got := send(ada.client, limit+1); !got.failed(t, http.StatusBadRequest, "invalid_request") || len(got.fields(t)) != 0 {
		t.Errorf("body past the limit: status %d, body %q; want it refused unread", got.status, got.body)
	}
	if got := send(a.browser(t), 4<<20); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("large body of a stranger: status %d, body %q", got.status, got.body)
	}
	if got := send(a.browser(t), limit); !got.failed(t, http.StatusUnauthorized, "unauthenticated") {
		t.Errorf("readable body of a stranger: status %d, body %q", got.status, got.body)
	}
}
