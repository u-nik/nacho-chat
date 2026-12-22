package auth_test

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// newProviderHandlers builds the routes of the built-in sign-in with providers; the paths tested here end before the
// first database access.
func newProviderHandlers(t *testing.T, password bool, providers ...*auth.Provider) (*http.ServeMux, *auth.Handlers) {
	t.Helper()
	box, err := secret.NewBox([][]byte{bytes.Repeat([]byte{7}, 32)})
	if err != nil {
		t.Fatal(err)
	}
	origin, err := url.Parse("https://app.nacho.example")
	if err != nil {
		t.Fatal(err)
	}
	registry := auth.NewProviders(providers)
	manager := auth.NewManager(nil, nil, box, nil, nil).WithProviders(registry)
	builtIn := auth.NewBuiltIn(nil, manager, nil, nil, box, nil, installation.Registration{}).WithProviders(registry, password)
	handlers := auth.NewHandlers(manager, nil, box, urls.New(origin), nil, installation.Registration{}).WithProviders(registry, builtIn)
	mux := http.NewServeMux()
	handlers.Register(mux)
	mux.Handle("POST "+auth.ProviderBackchannelLogoutPath+"{provider}", handlers.ProviderBackchannelLogout())
	return mux, handlers
}

// A sign-in at a provider starts with a state of its own; an answer that comes back to another provider's address,
// or to a provider the installation does not have, goes nowhere.
func TestAProviderSignInKeepsToItsProvider(t *testing.T) {
	company := &authtest.IdentityProvider{AuthURL: "https://sso.example.com/auth"}
	partner := &authtest.IdentityProvider{AuthURL: "https://partner.example.com/auth"}
	mux, _ := newProviderHandlers(t, true,
		&auth.Provider{ID: "company", Name: "Company", IDP: company},
		&auth.Provider{ID: "partner", Name: "Partner", IDP: partner})

	started := get(mux, "/auth/login/company?returnTo=%2Fs%2Facme")
	target := location(t, started)
	if target.Host != "sso.example.com" || target.Query().Get("state") == "" {
		t.Fatalf("the sign-in went to %s", target)
	}
	state := target.Query().Get("state")
	login := cookieNamed(started, loginCookie)
	if login == nil || !login.HttpOnly || !login.Secure {
		t.Fatalf("the login cookie: %+v", login)
	}
	partner.Codes = map[string]auth.Tokens{"code": authtest.Tokens("sub", "ada@example.com", "")}
	back := get(mux, "/auth/callback/partner?state="+url.QueryEscape(state)+"&code=code", login)
	if got := location(t, back); got.Path != "/login-failed" || got.Query().Get("reason") != "expired" {
		t.Errorf("the answer at another provider's address led to %s", got)
	}
	if got := location(t, get(mux, "/auth/login/nobody")); got.Path != "/login-failed" || got.Query().Get("reason") != "unavailable" {
		t.Errorf("a provider the installation does not have led to %s", got)
	}
	if got := location(t, get(mux, "/auth/callback/company?state=x&code=y")); got.Query().Get("reason") != "expired" {
		t.Errorf("an answer without the login cookie led to %s", got)
	}
}

// With the password off and one provider, the sign-in leads straight to it; otherwise to the page with the buttons.
func TestWithOneProviderAndNoPasswordTheSignInLeadsStraightToIt(t *testing.T) {
	company := &auth.Provider{ID: "company", Name: "Company", IDP: &authtest.IdentityProvider{}}
	only, _ := newProviderHandlers(t, false, company)
	if got := location(t, get(only, "/auth/login?returnTo=%2Fs%2Facme")); got.Path != "/auth/login/company" || got.Query().Get("returnTo") != "/s/acme" {
		t.Errorf("one provider, no password: %s", got)
	}
	both, _ := newProviderHandlers(t, true, company)
	if got := location(t, get(both, "/auth/login")); got.Path != "/sign-in" {
		t.Errorf("a provider next to the password: %s", got)
	}
}

// Only a provider that the sessions follow takes back-channel reports.
func TestOnlyAFollowingProviderReportsEndedSessions(t *testing.T) {
	mux, _ := newProviderHandlers(t, true, &auth.Provider{ID: "company", Name: "Company", IDP: &authtest.IdentityProvider{}})
	request := httptest.NewRequest(http.MethodPost, "/auth/backchannel-logout/company", strings.NewReader("logout_token=x"))
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	recorder := httptest.NewRecorder()
	mux.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusNotFound {
		t.Errorf("status %d, want 404", recorder.Code)
	}
}
