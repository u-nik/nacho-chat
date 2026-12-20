package auth_test

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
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

// openLoginState reads the login cookie with the key of newHandlersWith.
func openLoginState(t *testing.T, value string) map[string]any {
	t.Helper()
	box, err := secret.NewBox([][]byte{bytes.Repeat([]byte{7}, 32)})
	if err != nil {
		t.Fatal(err)
	}
	sealed, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil {
		t.Fatal(err)
	}
	payload, err := box.Open("login-state", sealed)
	if err != nil {
		t.Fatal(err)
	}
	var state map[string]any
	if err := json.Unmarshal(payload, &state); err != nil {
		t.Fatal(err)
	}
	return state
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

// Without a session the browser signs in at Keycloak first; the encrypted cookie remembers what the app asked for, so
// that the callback leads to the confirmation.
func TestAppSignInWithoutSessionSignsInFirstAndRemembersTheApp(t *testing.T) {
	idp := &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/auth"}
	challenge := appChallenge(appVerifier)
	response := get(newHandlers(t, idp), appBeginTarget(challenge, appState))

	target := location(t, response)
	if !strings.HasPrefix(target.String(), idp.AuthURL+"?") {
		t.Fatalf("Location = %q, want the sign-in page of the provider", target)
	}
	if idp.LastAuth().Register {
		t.Error("the registration form opened although the app did not ask for it")
	}
	cookie := cookieNamed(response, loginCookie)
	if cookie == nil {
		t.Fatal("no login cookie")
	}
	if strings.Contains(cookie.Value, challenge) || strings.Contains(cookie.Value, appState) {
		t.Error("the login cookie carries what the app sent unencrypted")
	}
	state := openLoginState(t, cookie.Value)
	app, ok := state["a"].(map[string]any)
	if !ok || app["c"] != challenge || app["s"] != appState {
		t.Errorf("login state = %v, want the app's challenge and state", state)
	}
	if state["r"] != "/" {
		t.Errorf("return address = %v, want /", state["r"])
	}
}

// The page that wanted the sign-in in the app goes along, as on the web: an invitation there presets the form. Anything
// that is not a page of the application is dropped.
func TestAppSignInKeepsTheReturnAddressForTheSignIn(t *testing.T) {
	for returnTo, want := range map[string]string{
		"/invitations/abc":              "/invitations/abc",
		"https://evil.example/":         "/",
		"//evil.example/":               "/",
		"/api/v1/account":               "/",
		"/" + strings.Repeat("a", 2000): "/",
	} {
		idp := &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/auth"}
		response := get(newHandlers(t, idp), appBeginTarget(appChallenge(appVerifier), appState)+"&"+url.Values{"returnTo": {returnTo}}.Encode())
		cookie := cookieNamed(response, loginCookie)
		if cookie == nil {
			t.Fatalf("returnTo %q: no login cookie", returnTo)
		}
		if got := openLoginState(t, cookie.Value)["r"]; got != want {
			t.Errorf("returnTo %q: return address %v, want %q", returnTo, got, want)
		}
	}
}

func TestAppSignInOpensTheRegistrationOnlyWhereItIsOffered(t *testing.T) {
	for mode, register := range map[installation.RegistrationMode]bool{
		installation.RegistrationOpen: true, installation.RegistrationDomains: true, installation.RegistrationOff: false,
	} {
		idp := &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/auth"}
		registration := installation.Registration{Mode: mode, Domains: []string{"example.com"}}
		response := get(newHandlersWith(t, idp, nil, registration), appBeginTarget(appChallenge(appVerifier), appState)+"&register=1")

		location(t, response)
		if idp.LastAuth().Register != register {
			t.Errorf("%s: registration form %t, want %t", mode, idp.LastAuth().Register, register)
		}
	}
}

func TestLoginStateOfABrowserSignInNamesNoApp(t *testing.T) {
	idp := &authtest.IdentityProvider{AuthURL: "https://auth.nacho.example/auth"}
	response := get(newHandlers(t, idp), "/auth/login?returnTo=/s/acme")
	cookie := cookieNamed(response, loginCookie)
	if cookie == nil {
		t.Fatal("no login cookie")
	}
	if state := openLoginState(t, cookie.Value); state["a"] != nil {
		t.Errorf("login state = %v, want no app", state)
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
