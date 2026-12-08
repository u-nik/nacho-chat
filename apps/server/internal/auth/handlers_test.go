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

// signInOpen is how long a sign-in stays open (docs/specification.md 5.3). A registration has to fit in:
// the link in the e-mail is good for 30 minutes, and the person sets a password after it.
const signInOpen = time.Hour

// The paths tested here end before the first database access, so the manager gets no pool.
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
	handlers := auth.NewHandlers(auth.NewManager(nil, idp, box, nil, nil), idp, box, urls.New(origin), invited, registration)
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
	response := get(newHandlers(t, idp), "/auth/login?returnTo=/s/acme")

	target := location(t, response)
	if !strings.HasPrefix(target.String(), idp.AuthURL+"?") {
		t.Fatalf("Location = %q, want the sign-in page of the provider", target)
	}
	sent := idp.LastAuth()
	if sent.State == "" || sent.Nonce == "" || sent.Verifier == "" || sent.Register {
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

func TestRegisterOpensTheRegistrationForm(t *testing.T) {
	idp := &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/auth"}
	response := get(newHandlers(t, idp), "/auth/register")

	if location(t, response).Query().Get("prompt") != "create" || !idp.LastAuth().Register {
		t.Fatal("/auth/register did not ask the provider for the registration form")
	}
}

// Where nobody registers, Keycloak would refuse the form: an old link to the registration signs in instead.
func TestRegisterSignsInWhereNobodyRegisters(t *testing.T) {
	for mode, register := range map[installation.RegistrationMode]bool{
		installation.RegistrationOpen: true, installation.RegistrationDomains: true, installation.RegistrationOff: false,
	} {
		idp := &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/auth"}
		registration := installation.Registration{Mode: mode, Domains: []string{"example.com"}}
		response := get(newHandlersWith(t, idp, nil, registration), "/auth/register?returnTo=/s/acme")

		target := location(t, response)
		if got := target.Query().Get("prompt") == "create"; got != register || idp.LastAuth().Register != register {
			t.Errorf("%s: registration form %t, want %t", mode, got, register)
		}
		if cookieNamed(response, loginCookie) == nil {
			t.Errorf("%s: no sign-in started", mode)
		}
	}
}

// An invitation by e-mail opens the registration form for its address only if nobody has an account with it
// and the address may register; otherwise the sign-in form, with the address preset.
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
		for _, path := range []string{"/auth/login", "/auth/register"} {
			idp := &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/auth"}
			invited := func(_ context.Context, token string) (string, bool, bool, error) {
				return tc.email, tc.registered, token == strings.Repeat("A", 43), nil
			}
			response := get(newHandlersWith(t, idp, invited, tc.registration), path+"?returnTo="+url.QueryEscape(invitation))

			query := location(t, response).Query()
			if query.Get("login_hint") != tc.email {
				t.Errorf("%s, %s: login hint %q, want %q", tc.name, path, query.Get("login_hint"), tc.email)
			}
			if got := query.Get("prompt") == "create"; got != tc.register || idp.LastAuth().Register != tc.register {
				t.Errorf("%s, %s: registration form %t, want %t", tc.name, path, got, tc.register)
			}
		}
	}
}

func TestLoginWithUnreachableProviderShowsErrorPage(t *testing.T) {
	response := get(newHandlers(t, &authtest.IdentityProvider{Fail: true}), "/auth/login")

	if got := location(t, response).String(); got != "/login-failed?reason=unavailable" {
		t.Fatalf("Location = %q", got)
	}
	if cookieNamed(response, loginCookie) != nil {
		t.Error("a login cookie was set although no sign-in started")
	}
}

// begin runs /auth/login and returns the login cookie and the state the provider would send back.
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
	cookie, state := begin(t, handler, idp, "/auth/login")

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
	forged, err := json.Marshal(map[string]any{"s": state, "n": "nonce", "v": "verifier", "r": "/", "e": time.Now().Add(time.Hour).Unix()})
	if err != nil {
		t.Fatal(err)
	}
	foreign := base64.RawURLEncoding.EncodeToString(otherBox.Seal("login-state", forged))

	cases := map[string]struct {
		target  string
		cookies []*http.Cookie
	}{
		"no cookie":       {"/auth/callback?code=code&state=" + state, nil},
		"other state":     {"/auth/callback?code=code&state=other", []*http.Cookie{cookie}},
		"no state":        {"/auth/callback?code=code", []*http.Cookie{cookie}},
		"altered cookie":  {"/auth/callback?code=code&state=" + state, []*http.Cookie{{Name: loginCookie, Value: altered}}},
		"foreign key":     {"/auth/callback?code=code&state=" + state, []*http.Cookie{{Name: loginCookie, Value: foreign}}},
		"garbage cookie":  {"/auth/callback?code=code&state=" + state, []*http.Cookie{{Name: loginCookie, Value: "%%%"}}},
		"no code":         {"/auth/callback?state=" + state, []*http.Cookie{cookie}},
		"empty code":      {"/auth/callback?code=&state=" + state, []*http.Cookie{cookie}},
		"state as cookie": {"/auth/callback?code=code&state=" + state, []*http.Cookie{{Name: loginCookie, Value: state}}},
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

// A registration waits for an e-mail in the middle; the sign-in must still be open when the person comes
// back, and must not stay open for ever.
func TestCallbackAcceptsASignInOnlyWhileItIsOpen(t *testing.T) {
	cases := map[string]struct {
		after time.Duration
		want  string
	}{
		// The code is unknown to the provider: reaching the exchange shows that the state was accepted.
		"link opened at its last minute, then a password": {45 * time.Minute, "/login-failed?reason=unavailable"},
		"shortly before the end":                          {signInOpen - time.Minute, "/login-failed?reason=unavailable"},
		"after the end":                                   {signInOpen + time.Second, "/login-failed?reason=expired"},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			now := time.Now()
			idp := &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/auth"}
			handler := newHandlers(t, idp, func(h *auth.Handlers) { h.SetNow(func() time.Time { return now }) })
			cookie, state := begin(t, handler, idp, "/auth/login")

			now = now.Add(tc.after)
			response := get(handler, "/auth/callback?code=unknown&state="+state, cookie)
			if got := location(t, response).String(); got != tc.want {
				t.Errorf("Location = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestCallbackReportsDeclinedSignIn(t *testing.T) {
	idp := &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/auth"}
	handler := newHandlers(t, idp)
	cookie, state := begin(t, handler, idp, "/auth/login")

	response := get(handler, "/auth/callback?error=access_denied&state="+state, cookie)
	if got := location(t, response).String(); got != "/login-failed?reason=denied" {
		t.Fatalf("Location = %q", got)
	}
}

func TestCallbackReportsUnreachableProvider(t *testing.T) {
	idp := &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/auth"}
	handler := newHandlers(t, idp)
	cookie, state := begin(t, handler, idp, "/auth/login")

	// The code is unknown to the provider: the exchange fails.
	response := get(handler, "/auth/callback?code=unknown&state="+state, cookie)
	if got := location(t, response).String(); got != "/login-failed?reason=unavailable" {
		t.Fatalf("Location = %q", got)
	}
}

// An address Keycloak has not verified must not become the address of an account.
func TestCallbackRejectsUnverifiedAddress(t *testing.T) {
	unverified := authtest.Tokens("subject", "ada@example.com", "refresh")
	unverified.EmailVerified = false
	noAddress := authtest.Tokens("subject", "", "refresh")

	for name, tokens := range map[string]auth.Tokens{"unverified": unverified, "no address": noAddress} {
		t.Run(name, func(t *testing.T) {
			idp := &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/auth", Codes: map[string]auth.Tokens{"code": tokens}}
			handler := newHandlers(t, idp)
			cookie, state := begin(t, handler, idp, "/auth/login")

			response := get(handler, "/auth/callback?code=code&state="+state, cookie)
			if got := location(t, response).String(); got != "/login-failed?reason=unverified" {
				t.Errorf("Location = %q", got)
			}
			if cookieNamed(response, auth.SessionCookie) != nil {
				t.Error("a session cookie was set")
			}
		})
	}
}
