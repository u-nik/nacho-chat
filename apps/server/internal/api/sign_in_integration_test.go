//go:build integration

package api_test

import (
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
)

// The routes of the built-in sign-in (docs/specification.md 5.3) through HTTP: what they answer, which cookies they
// set, and that they exist only where the installation signs people in itself.

var passwordLink = regexp.MustCompile(`https://\S+/(create|reset)-password#([A-Za-z0-9_-]{43})`)

// secretIn returns the secret of the newest link in the emails to address.
func (a *app) secretIn(t *testing.T, address string, n int) string {
	t.Helper()
	messages := a.mails(t, address, n)
	match := passwordLink.FindStringSubmatch(messages[n-1].Body)
	if match == nil || !strings.HasPrefix(match[0], a.origin+"/") {
		t.Fatalf("the email carries no link of this application:\n%s", messages[n-1].Body)
	}
	return match[2]
}

func jsonBody(t *testing.T, value any) *strings.Reader {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return strings.NewReader(string(raw))
}

func (a *app) postBefore(t *testing.T, client *http.Client, path string, body any) answer {
	t.Helper()
	header := a.writing()
	header["Content-Type"] = "application/json"
	return a.request(t, client, http.MethodPost, path, header, jsonBody(t, body))
}

func cookieNamed(answer answer, name string) *http.Cookie {
	for _, cookie := range (&http.Response{Header: answer.header}).Cookies() {
		if cookie.Name == name {
			return cookie
		}
	}
	return nil
}

func TestTheBuiltInSignInThroughHTTP(t *testing.T) {
	a := newBuiltInApp(t, installation.Settings{})
	a.startWorker(t)
	browser := a.browser(t)

	// Writing before a session needs the header and the origin, like every write.
	header := map[string]string{"Content-Type": "application/json"}
	refused := a.request(t, browser, http.MethodPost, "/auth/registrations", header, jsonBody(t, map[string]string{"email": "ada@example.com", "captcha": ""}))
	if !refused.failed(t, http.StatusForbidden, "origin_rejected") {
		t.Fatalf("without the CSRF header: %d %s", refused.status, refused.body)
	}

	// Without a captcha the installation asks none, and its route is not there.
	if answer := a.do(t, browser, http.MethodGet, "/auth/captcha", nil); !answer.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the captcha without a key: %d", answer.status)
	}

	registered := a.postBefore(t, browser, "/auth/registrations", map[string]any{"email": "ada@example.com", "captcha": "", "returnTo": "/invitations/abc"})
	if registered.status != http.StatusAccepted {
		t.Fatalf("registration: %d %s", registered.status, registered.body)
	}
	if cookie := cookieNamed(registered, "__Host-nacho-return"); cookie == nil || !cookie.HttpOnly || !cookie.Secure || strings.Contains(cookie.Value, "invitations") {
		t.Errorf("the cookie that keeps where to return: %+v", cookie)
	}
	if bad := a.postBefore(t, browser, "/auth/registrations", map[string]any{"email": "not an address", "captcha": ""}); bad.status != http.StatusBadRequest {
		t.Errorf("a malformed address: %d", bad.status)
	}

	token := a.secretIn(t, "ada@example.com", 1)
	short := a.postBefore(t, browser, "/auth/passwords", map[string]string{"token": token, "password": "short"})
	if !short.failed(t, http.StatusBadRequest, "invalid_request") || len(short.fields(t)) != 1 || short.fields(t)[0] != "password: too_short" {
		t.Errorf("a short password: %d %v", short.status, short.fields(t))
	}
	set := a.postBefore(t, browser, "/auth/passwords", map[string]string{"token": token, "password": "correct horse battery"})
	var result struct {
		SignedIn bool    `json:"signedIn"`
		ReturnTo *string `json:"returnTo"`
	}
	if set.status != http.StatusOK || json.Unmarshal(set.body, &result) != nil || !result.SignedIn || result.ReturnTo == nil || *result.ReturnTo != "/invitations/abc" {
		t.Fatalf("password: %d %s", set.status, set.body)
	}
	if cookie := cookieNamed(set, "__Host-nacho-session"); cookie == nil || !cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode {
		t.Errorf("the session cookie: %+v", cookie)
	}
	if account := a.do(t, browser, http.MethodGet, "/api/v1/account", nil); account.status != http.StatusOK {
		t.Fatalf("the account after registering: %d", account.status)
	}
	if again := a.postBefore(t, browser, "/auth/passwords", map[string]string{"token": token, "password": "correct horse battery"}); !again.failed(t, http.StatusGone, "link_invalid") {
		t.Errorf("the link again: %d %s", again.status, again.body)
	}

	// Signing in replaces the session the browser held.
	before := a.sessionCount(t)
	other := a.browser(t)
	if wrong := a.postBefore(t, other, "/auth/sign-ins", map[string]string{"email": "ada@example.com", "password": "wrong password"}); !wrong.failed(t, http.StatusUnauthorized, "invalid_credentials") {
		t.Errorf("a wrong password: %d %s", wrong.status, wrong.body)
	}
	if unknown := a.postBefore(t, other, "/auth/sign-ins", map[string]string{"email": "nobody@example.com", "password": "wrong password"}); !unknown.failed(t, http.StatusUnauthorized, "invalid_credentials") {
		t.Errorf("an unknown address: %d %s", unknown.status, unknown.body)
	}
	signedIn := a.postBefore(t, browser, "/auth/sign-ins", map[string]string{"email": "Ada@Example.com", "password": "correct horse battery"})
	if signedIn.status != http.StatusOK || !strings.Contains(string(signedIn.body), `"next":"done"`) || cookieNamed(signedIn, "__Host-nacho-session") == nil {
		t.Fatalf("sign-in: %d %s", signedIn.status, signedIn.body)
	}
	if after := a.sessionCount(t); after != before {
		t.Errorf("%d sessions after signing in again in the same browser, want %d", after, before)
	}

	// A reset: the link goes to the address, the new password ends every session.
	if reset := a.postBefore(t, other, "/auth/password-resets", map[string]string{"email": "ada@example.com"}); reset.status != http.StatusAccepted {
		t.Fatalf("reset: %d", reset.status)
	}
	if reset := a.postBefore(t, other, "/auth/password-resets", map[string]string{"email": "nobody@example.com"}); reset.status != http.StatusAccepted {
		t.Errorf("reset of an unknown address: %d", reset.status)
	}
	resetToken := a.secretIn(t, "ada@example.com", 2)
	if !strings.Contains(a.outbox.To("ada@example.com")[1].Body, "/reset-password#") {
		t.Error("the link of a reset leads elsewhere")
	}
	newPassword := a.postBefore(t, other, "/auth/passwords", map[string]string{"token": resetToken, "password": "a new horse battery"})
	if newPassword.status != http.StatusOK || !strings.Contains(string(newPassword.body), `"signedIn":false`) || cookieNamed(newPassword, "__Host-nacho-session") != nil {
		t.Fatalf("new password: %d %s", newPassword.status, newPassword.body)
	}
	if account := a.do(t, browser, http.MethodGet, "/api/v1/account", nil); account.status != http.StatusUnauthorized {
		t.Errorf("a session outlived the reset: %d", account.status)
	}
	if answer := a.postBefore(t, other, "/auth/sign-in-codes", map[string]string{"code": "123456"}); !answer.failed(t, http.StatusUnauthorized, "sign_in_expired") {
		t.Errorf("a second step without a first: %d %s", answer.status, answer.body)
	}
}

// /auth/login and /auth/register lead to the pages of the client, with an invitation's address filled in.
func TestTheRoutesOfTheSignInLeadToThePages(t *testing.T) {
	a := newBuiltInApp(t, installation.Settings{})
	browser := a.browser(t)
	for path, want := range map[string]string{
		"/auth/login":                                        "/sign-in",
		"/auth/login?returnTo=%2Fs%2Facme":                   "/sign-in?returnTo=%2Fs%2Facme",
		"/auth/register":                                     "/register",
		"/auth/register?returnTo=%2Fs%2Facme":                "/register?returnTo=%2Fs%2Facme",
		"/auth/login?returnTo=https%3A%2F%2Fevil.example%2F": "/sign-in",
	} {
		answer := a.do(t, browser, http.MethodGet, path, nil)
		if answer.status != http.StatusSeeOther || answer.header.Get("Location") != want {
			t.Errorf("%s: %d to %q, want %q", path, answer.status, answer.header.Get("Location"), want)
		}
	}
	challenge := strings.Repeat("A", 43)
	app := a.do(t, browser, http.MethodGet, "/auth/app?"+url.Values{"challenge": {challenge}, "state": {strings.Repeat("s", 32)}, "register": {"1"}}.Encode(), nil)
	location, err := url.Parse(app.header.Get("Location"))
	if err != nil || location.Path != "/register" || !strings.HasPrefix(location.Query().Get("returnTo"), "/app-sign-in?") {
		t.Errorf("the desktop app's sign-in: %d to %q", app.status, app.header.Get("Location"))
	}

	off := newBuiltInApp(t, installation.Settings{Registration: installation.Registration{Mode: installation.RegistrationOff}})
	if answer := off.do(t, off.browser(t), http.MethodGet, "/auth/register", nil); answer.header.Get("Location") != "/sign-in" {
		t.Errorf("registration off: to %q", answer.header.Get("Location"))
	}
	if answer := off.postBefore(t, off.browser(t), "/auth/registrations", map[string]string{"email": "ada@example.com", "captcha": ""}); !answer.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("registering where nobody registers: %d %s", answer.status, answer.body)
	}
}

// Where Keycloak signs people in, the routes of the built-in sign-in do not exist.
func TestTheBuiltInRoutesAreNotThereWithKeycloak(t *testing.T) {
	a := newApp(t)
	browser := a.browser(t)
	for _, path := range []string{"/auth/registrations", "/auth/sign-ins", "/auth/sign-in-codes", "/auth/password-resets", "/auth/passwords", "/auth/email-confirmations", "/auth/identity-confirmations"} {
		if answer := a.postBefore(t, browser, path, map[string]string{}); !answer.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s: %d %s", path, answer.status, answer.body)
		}
	}
	if answer := a.do(t, browser, http.MethodGet, "/auth/captcha", nil); !answer.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("/auth/captcha: %d", answer.status)
	}
}
