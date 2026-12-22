package auth_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

const loginCookie = "__Host-nacho-login"

// signInOpen is how long a sign-in at a provider stays open (docs/specification.md 5.3): long enough for a
// confirmation by e-mail at the provider in between.
const signInOpen = time.Hour

// The paths tested here end before the first database access, so the manager gets no pool. idp is the provider
// "test" of the installation, next to the password.
func newHandlers(t *testing.T, idp *authtest.IdentityProvider, configure ...func(*auth.Handlers)) http.Handler {
	t.Helper()
	return newHandlersWith(t, idp, nil, installation.Registration{}, configure...)
}

// newHandlersWith builds the routes with a lookup of invitations and the registration of the installation.
func newHandlersWith(t *testing.T, idp *authtest.IdentityProvider, invited auth.InvitationLookup, registration installation.Registration, configure ...func(*auth.Handlers)) http.Handler {
	t.Helper()
	box, err := secret.NewBox([][]byte{bytes.Repeat([]byte{7}, 32)})
	if err != nil {
		t.Fatal(err)
	}
	origin, err := url.Parse("https://app.nacho.example")
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	providers := auth.NewProviders([]*auth.Provider{{ID: "test", Name: "Test", IDP: idp}})
	manager := auth.NewManager(nil, box, nil, nil).WithProviders(providers)
	builtIn := auth.NewBuiltIn(nil, manager, nil, nil, box, nil, registration).WithProviders(providers, true)
	handlers := auth.NewHandlers(manager, box, urls.New(origin), invited, registration).WithProviders(providers, builtIn)
	for _, apply := range configure {
		apply(handlers)
	}
	handlers.Register(mux)
	return mux
}

func get(handler http.Handler, target string, cookies ...*http.Cookie) *http.Response {
	request := httptest.NewRequest(http.MethodGet, target, nil)
	for _, cookie := range cookies {
		request.AddCookie(cookie)
	}
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	return recorder.Result()
}

func cookieNamed(response *http.Response, name string) *http.Cookie {
	for _, cookie := range response.Cookies() {
		if cookie.Name == name {
			return cookie
		}
	}
	return nil
}

func location(t *testing.T, response *http.Response) *url.URL {
	t.Helper()
	if response.StatusCode != http.StatusSeeOther {
		t.Fatalf("status = %d, want 303", response.StatusCode)
	}
	target, err := response.Location()
	if err != nil {
		t.Fatalf("no Location: %v", err)
	}
	return target
}

func TestLoginSendsBrowserToProviderWithStateInCookie(t *testing.T) {
	idp := &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/realms/nacho/auth"}
	response := get(newHandlers(t, idp), "/auth/login/test?returnTo=/s/acme")

	target := location(t, response)
	if !strings.HasPrefix(target.String(), idp.AuthURL+"?") {
		t.Fatalf("Location = %q, want the sign-in page of the provider", target)
	}
	sent := idp.LastAuth()
	if sent.State == "" || sent.Nonce == "" || sent.Verifier == "" {
		t.Fatalf("sign-in started with %+v", sent)
	}
	if target.Query().Get("state") != sent.State {
		t.Error("the state in the address is not the one of this sign-in")
	}

	cookie := cookieNamed(response, loginCookie)
	if cookie == nil {
		t.Fatal("no login cookie")
	}
	if !cookie.Secure || !cookie.HttpOnly || cookie.Path != "/" || cookie.Domain != "" || cookie.SameSite != http.SameSiteLaxMode {
		t.Errorf("login cookie attributes = %+v", cookie)
	}
	if cookie.MaxAge != int(signInOpen.Seconds()) {
		t.Errorf("login cookie lives %d s, want %d: as long as the sign-in stays open", cookie.MaxAge, int(signInOpen.Seconds()))
	}
	for _, secretValue := range []string{sent.State, sent.Nonce, sent.Verifier} {
		if strings.Contains(cookie.Value, secretValue) {
			t.Error("login cookie carries the state of the sign-in unencrypted")
		}
	}
	if response.Header.Get("Cache-Control") != "no-store" {
		t.Error("redirect to the provider may be cached")
	}
}

// /auth/register leads to the page of the registration where the installation offers it; otherwise, as an old link
// or bookmark, to the sign-in.
func TestRegisterLeadsToTheRegistrationWhereItIsOffered(t *testing.T) {
	for mode, register := range map[installation.RegistrationMode]bool{
		installation.RegistrationOpen: true, installation.RegistrationDomains: true, installation.RegistrationOff: false,
	} {
		registration := installation.Registration{Mode: mode, Domains: []string{"example.com"}}
		target := location(t, get(newHandlersWith(t, &authtest.IdentityProvider{}, nil, registration), "/auth/register?returnTo=/s/acme"))
		want := "/sign-in"
		if register {
			want = "/register"
		}
		if target.Path != want || target.Query().Get("returnTo") != "/s/acme" {
			t.Errorf("%s: %s, want %s with the return address", mode, target, want)
		}
	}
	if got := location(t, get(newHandlers(t, &authtest.IdentityProvider{}), "/auth/login")); got.String() != "/sign-in" {
		t.Errorf("/auth/login: %s", got)
	}
}

// An invitation by e-mail leads to the registration for its address only if nobody has an account with it and the
// address may register; otherwise to the sign-in. Either page opens with the address, and so does a provider.
func TestInvitationOpensRegistrationOnlyForAnAddressThatMayRegister(t *testing.T) {
	invitation := "/invitations/" + strings.Repeat("A", 43)
	for _, tc := range []struct {
		name         string
		registration installation.Registration
		email        string
		registered   bool
		register     bool
	}{
		{"open", installation.Registration{Mode: installation.RegistrationOpen}, "new@other.example", false, true},
		{"open, with an account", installation.Registration{Mode: installation.RegistrationOpen}, "bob@other.example", true, false},
		{"listed domain", installation.Registration{Mode: installation.RegistrationDomains, Domains: []string{"example.com"}}, "New@Example.com", false, true},
		{"other domain", installation.Registration{Mode: installation.RegistrationDomains, Domains: []string{"example.com"}}, "new@other.example", false, false},
		{"other domain, with an account", installation.Registration{Mode: installation.RegistrationDomains, Domains: []string{"example.com"}}, "bob@other.example", true, false},
		{"off", installation.Registration{Mode: installation.RegistrationOff}, "new@example.com", false, false},
	} {
		idp := &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/auth"}
		invited := func(_ context.Context, token string) (string, bool, bool, error) {
			return tc.email, tc.registered, token == strings.Repeat("A", 43), nil
		}
		handler := newHandlersWith(t, idp, invited, tc.registration)
		for _, path := range []string{"/auth/login", "/auth/register"} {
			target := location(t, get(handler, path+"?returnTo="+url.QueryEscape(invitation)))
			want := "/sign-in"
			if tc.register {
				want = "/register"
			}
			if target.Path != want || target.Query().Get("email") != tc.email || target.Query().Get("returnTo") != invitation {
				t.Errorf("%s, %s: %s, want %s with the address", tc.name, path, target, want)
			}
		}
		target := location(t, get(handler, "/auth/login/test?returnTo="+url.QueryEscape(invitation)))
		if target.Query().Get("login_hint") != tc.email {
			t.Errorf("%s, at the provider: login hint %q, want %q", tc.name, target.Query().Get("login_hint"), tc.email)
		}
	}
}

func TestLoginWithUnreachableProviderShowsErrorPage(t *testing.T) {
	response := get(newHandlers(t, &authtest.IdentityProvider{Fail: true}), "/auth/login/test")

	if got := location(t, response).String(); got != "/login-failed?reason=unavailable" {
		t.Fatalf("Location = %q", got)
	}
	if cookieNamed(response, loginCookie) != nil {
		t.Error("a login cookie was set although no sign-in started")
	}
}

// begin starts a sign-in at the provider and returns the login cookie and the state the provider would send back.
func begin(t *testing.T, handler http.Handler, idp *authtest.IdentityProvider, target string) (*http.Cookie, string) {
	t.Helper()
	response := get(handler, target)
	cookie := cookieNamed(response, loginCookie)
	if cookie == nil {
		t.Fatal("no login cookie")
	}
	return &http.Cookie{Name: cookie.Name, Value: cookie.Value}, idp.LastAuth().State
}

func TestCallbackRejectsAnswersThatDoNotBelongToThisBrowser(t *testing.T) {
	idp := &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/auth", Codes: map[string]auth.Tokens{
		"code": authtest.Tokens("subject", "ada@example.com", "refresh"),
	}}
	handler := newHandlers(t, idp)
	cookie, state := begin(t, handler, idp, "/auth/login/test")

	// One flipped bit, so that the value differs whatever it was.
	raw, err := base64.RawURLEncoding.DecodeString(cookie.Value)
	if err != nil {
		t.Fatal(err)
	}
	raw[len(raw)-1] ^= 1
	altered := base64.RawURLEncoding.EncodeToString(raw)

	// A complete login state for this very state value, sealed with a key the server does not have.
	otherBox, err := secret.NewBox([][]byte{bytes.Repeat([]byte{9}, 32)})
	if err != nil {
		t.Fatal(err)
	}
	forged, err := json.Marshal(map[string]any{"s": state, "n": "nonce", "v": "verifier", "r": "/", "e": time.Now().Add(time.Hour).Unix(), "p": "test"})
	if err != nil {
		t.Fatal(err)
	}
	foreign := base64.RawURLEncoding.EncodeToString(otherBox.Seal("login-state", forged))

	cases := map[string]struct {
		target  string
		cookies []*http.Cookie
	}{
		"no cookie":       {"/auth/callback/test?code=code&state=" + state, nil},
		"other state":     {"/auth/callback/test?code=code&state=other", []*http.Cookie{cookie}},
		"no state":        {"/auth/callback/test?code=code", []*http.Cookie{cookie}},
		"altered cookie":  {"/auth/callback/test?code=code&state=" + state, []*http.Cookie{{Name: loginCookie, Value: altered}}},
		"foreign key":     {"/auth/callback/test?code=code&state=" + state, []*http.Cookie{{Name: loginCookie, Value: foreign}}},
		"garbage cookie":  {"/auth/callback/test?code=code&state=" + state, []*http.Cookie{{Name: loginCookie, Value: "%%%"}}},
		"no code":         {"/auth/callback/test?state=" + state, []*http.Cookie{cookie}},
		"empty code":      {"/auth/callback/test?code=&state=" + state, []*http.Cookie{cookie}},
		"state as cookie": {"/auth/callback/test?code=code&state=" + state, []*http.Cookie{{Name: loginCookie, Value: state}}},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			response := get(handler, tc.target, tc.cookies...)
			if got := location(t, response).String(); got != "/login-failed?reason=expired" {
				t.Errorf("Location = %q, want the expired page", got)
			}
			if cookieNamed(response, auth.SessionCookie) != nil {
				t.Error("a session cookie was set")
			}
			if cleared := cookieNamed(response, loginCookie); cleared == nil || cleared.MaxAge >= 0 {
				t.Error("the login cookie was not removed")
			}
		})
	}
}

// A sign-in at a provider may wait for an e-mail of the provider in the middle; it must still be open when the person
// comes back, and must not stay open for ever.
func TestCallbackAcceptsASignInOnlyWhileItIsOpen(t *testing.T) {
	cases := map[string]struct {
		after time.Duration
		want  string
	}{
		// The code is unknown to the provider: reaching the exchange shows that the state was accepted.
		"a confirmation by e-mail in between": {45 * time.Minute, "/login-failed?reason=unavailable"},
		"shortly before the end":              {signInOpen - time.Minute, "/login-failed?reason=unavailable"},
		"after the end":                       {signInOpen + time.Second, "/login-failed?reason=expired"},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			now := time.Now()
			idp := &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/auth"}
			handler := newHandlers(t, idp, func(h *auth.Handlers) { h.SetNow(func() time.Time { return now }) })
			cookie, state := begin(t, handler, idp, "/auth/login/test")

			now = now.Add(tc.after)
			response := get(handler, "/auth/callback/test?code=unknown&state="+state, cookie)
			if got := location(t, response).String(); got != tc.want {
				t.Errorf("Location = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestCallbackReportsDeclinedSignIn(t *testing.T) {
	idp := &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/auth"}
	handler := newHandlers(t, idp)
	cookie, state := begin(t, handler, idp, "/auth/login/test")

	response := get(handler, "/auth/callback/test?error=access_denied&state="+state, cookie)
	if got := location(t, response).String(); got != "/login-failed?reason=denied" {
		t.Fatalf("Location = %q", got)
	}
}

func TestCallbackReportsUnreachableProvider(t *testing.T) {
	idp := &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/auth"}
	handler := newHandlers(t, idp)
	cookie, state := begin(t, handler, idp, "/auth/login/test")

	// The code is unknown to the provider: the exchange fails.
	response := get(handler, "/auth/callback/test?code=unknown&state="+state, cookie)
	if got := location(t, response).String(); got != "/login-failed?reason=unavailable" {
		t.Fatalf("Location = %q", got)
	}
}
