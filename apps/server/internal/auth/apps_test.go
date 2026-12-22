package auth_test

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
)

// What the desktop client sends along when it sends the browser to sign in for it (apps/desktop, signin.rs).
const (
	appVerifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
	appState    = "c3RhdGUtb2YtdGhlLWFwcC0xMjM"
)

func appChallenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func appBeginTarget(challenge, state string) string {
	return "/auth/app?" + url.Values{"challenge": {challenge}, "state": {state}}.Encode()
}

// post sends a form, as the desktop app does when it exchanges its code.
func post(handler http.Handler, target string, form url.Values) *http.Response {
	request := httptest.NewRequest(http.MethodPost, target, strings.NewReader(form.Encode()))
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	return recorder.Result()
}

// The redirect for a request without anything is how the desktop app tells a release with its sign-in from an earlier
// one (apps/desktop/src-tauri/src/check.rs, knows_app_sign_in).
func TestAppSignInRejectsWhatNoAppSends(t *testing.T) {
	challenge := appChallenge(appVerifier)
	short := base64.RawURLEncoding.EncodeToString(make([]byte, 16))
	cases := map[string]string{
		"nothing at all":          "/auth/app",
		"no challenge":            "/auth/app?state=" + appState,
		"challenge of 16 bytes":   appBeginTarget(short, appState),
		"challenge with padding":  appBeginTarget(challenge+"=", appState),
		"challenge not base64url": appBeginTarget(strings.Repeat("*", 43), appState),
		"no state":                "/auth/app?challenge=" + challenge,
		"state too short":         appBeginTarget(challenge, "abc"),
		"state too long":          appBeginTarget(challenge, strings.Repeat("a", 129)),
		"state with a slash":      appBeginTarget(challenge, appState+"/x"),
	}
	for name, target := range cases {
		t.Run(name, func(t *testing.T) {
			idp := &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/auth"}
			response := get(newHandlers(t, idp), target)
			if got := location(t, response).String(); got != "/login-failed?reason=expired" {
				t.Errorf("Location = %q, want the error page", got)
			}
			if cookieNamed(response, loginCookie) != nil {
				t.Error("a sign-in was started")
			}
		})
	}
}

// confirmApp posts the page's form of the confirmation (AppConfirmPath) from the given origin.
func confirmApp(handler http.Handler, origin string, form url.Values, cookies ...*http.Cookie) *http.Response {
	request := httptest.NewRequest(http.MethodPost, "/auth/app/confirm", strings.NewReader(form.Encode()))
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if origin != "" {
		request.Header.Set("Origin", origin)
	}
	for _, cookie := range cookies {
		request.AddCookie(cookie)
	}
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	return recorder.Result()
}

// The confirmation comes only from a page of the installation, and only with what an app sends; neither reaches the
// session.
func TestAppConfirmationRefusesWhatNoPageSends(t *testing.T) {
	idp := &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/auth"}
	handler := newHandlers(t, idp)
	form := url.Values{"challenge": {appChallenge(appVerifier)}, "state": {appState}, "account": {"0193b7d2-1111-7000-8000-000000000001"}}
	for name, origin := range map[string]string{"no origin": "", "another site": "https://elsewhere.example", "the scheme http": "http://app.nacho.example"} {
		t.Run(name, func(t *testing.T) {
			if response := confirmApp(handler, origin, form); response.StatusCode != http.StatusForbidden {
				t.Errorf("status = %d, want 403", response.StatusCode)
			}
		})
	}
	malformed := url.Values{"challenge": {appChallenge(appVerifier) + "="}, "state": {appState}}
	if got := location(t, confirmApp(handler, "https://app.nacho.example", malformed)).String(); got != "/login-failed?reason=expired" {
		t.Errorf("Location = %q, want the error page", got)
	}
}

// confirmationPage is the page where the person confirms the app that sent challenge and state.
func confirmationPage(challenge, state string) string {
	return "/app-sign-in?" + url.Values{"challenge": {challenge}, "state": {state}}.Encode()
}

// Without a session the browser signs in first, on the page of the sign-in, which then leads to the confirmation of
// the app; no sign-in at a provider starts yet.
func TestAppSignInWithoutSessionSignsInFirstAndRemembersTheApp(t *testing.T) {
	challenge := appChallenge(appVerifier)
	response := get(newHandlers(t, &authtest.IdentityProvider{}), appBeginTarget(challenge, appState))

	target := location(t, response)
	if target.Path != "/sign-in" || target.Query().Get("returnTo") != confirmationPage(challenge, appState) {
		t.Fatalf("Location = %q, want the sign-in leading to the confirmation", target)
	}
	if cookieNamed(response, loginCookie) != nil {
		t.Error("a sign-in at a provider was started")
	}
}

// The page that wanted the sign-in in the app only presets the form, as on the web: an invitation there fills in its
// address. Where the sign-in leads afterwards is the confirmation of the app, whatever the app sent.
func TestAppSignInKeepsTheReturnAddressForTheSignIn(t *testing.T) {
	invitation := "/invitations/" + strings.Repeat("A", 43)
	invited := func(_ context.Context, token string) (string, bool, bool, error) {
		return "ada@example.com", true, token == strings.Repeat("A", 43), nil
	}
	handler := newHandlersWith(t, &authtest.IdentityProvider{}, invited, installation.Registration{})
	for returnTo, email := range map[string]string{
		invitation:                      "ada@example.com",
		"https://evil.example/":         "",
		"//evil.example/":               "",
		"/" + strings.Repeat("a", 2000): "",
	} {
		target := location(t, get(handler, appBeginTarget(appChallenge(appVerifier), appState)+"&"+url.Values{"returnTo": {returnTo}}.Encode()))
		if target.Query().Get("returnTo") != confirmationPage(appChallenge(appVerifier), appState) || target.Query().Get("email") != email {
			t.Errorf("returnTo %q: %s, want the confirmation and the address %q", returnTo, target, email)
		}
	}
}

func TestAppSignInOpensTheRegistrationOnlyWhereItIsOffered(t *testing.T) {
	for mode, register := range map[installation.RegistrationMode]bool{
		installation.RegistrationOpen: true, installation.RegistrationDomains: true, installation.RegistrationOff: false,
	} {
		registration := installation.Registration{Mode: mode, Domains: []string{"example.com"}}
		target := location(t, get(newHandlersWith(t, &authtest.IdentityProvider{}, nil, registration), appBeginTarget(appChallenge(appVerifier), appState)+"&register=1"))
		if got := target.Path == "/register"; got != register {
			t.Errorf("%s: %s, registration %t, want %t", mode, target, got, register)
		}
	}
}

// Only what the app can have sent reaches the database: everything else fails before it (the manager here has none).
// No answer sets a cookie.
func TestAppSessionRejectsMalformedCodeAndVerifier(t *testing.T) {
	code, _ := secret.NewToken()
	cases := map[string]url.Values{
		"no code":            {"verifier": {appVerifier}},
		"code not a token":   {"code": {"abc"}, "verifier": {appVerifier}},
		"no verifier":        {"code": {code}},
		"verifier too short": {"code": {code}, "verifier": {appVerifier[:42]}},
		"verifier too long":  {"code": {code}, "verifier": {strings.Repeat("a", 129)}},
		"verifier with +":    {"code": {code}, "verifier": {"+" + appVerifier}},
	}
	for name, form := range cases {
		t.Run(name, func(t *testing.T) {
			response := post(newHandlers(t, &authtest.IdentityProvider{}), "/auth/app/session", form)
			if response.StatusCode != http.StatusBadRequest {
				t.Errorf("status = %d, want 400", response.StatusCode)
			}
			if len(response.Cookies()) != 0 {
				t.Errorf("cookies = %v, want none", response.Cookies())
			}
		})
	}
}

// The exchange takes only a POST: a link or a redirect cannot make a browser exchange a code.
func TestAppSessionTakesNoGet(t *testing.T) {
	code, _ := secret.NewToken()
	response := get(newHandlers(t, &authtest.IdentityProvider{}), "/auth/app/session?"+url.Values{"code": {code}, "verifier": {appVerifier}}.Encode())
	if response.StatusCode != http.StatusMethodNotAllowed || len(response.Cookies()) != 0 {
		t.Errorf("status = %d, cookies = %v, want 405 and none", response.StatusCode, response.Cookies())
	}
}

// A form larger than any the app sends is not read.
func TestAppSessionReadsNoLargeForm(t *testing.T) {
	response := post(newHandlers(t, &authtest.IdentityProvider{}), "/auth/app/session", url.Values{"code": {strings.Repeat("a", 5000)}})
	if response.StatusCode != http.StatusBadRequest {
		t.Errorf("status = %d, want 400", response.StatusCode)
	}
}
