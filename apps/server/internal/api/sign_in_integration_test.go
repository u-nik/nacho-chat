//go:build integration

package api_test

import (
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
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
	t.Parallel()
	a := newBuiltInApp(t, everybody)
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

// An account that wrong passwords from elsewhere lock is still used from the browser it was used in before, up to a new
// password in its settings (docs/specification.md 5.3, #195), and its refusals say nothing an outsider could read: a
// locked account, a wrong password and an unknown address answer alike, whatever cookie comes along.
func TestALockedAccountIsUsedFromABrowserItKnows(t *testing.T) {
	t.Parallel()
	a := newBuiltInApp(t, everybody)
	a.startWorker(t)
	const password = "correct horse battery"
	signIn := func(client *http.Client, address, password string) answer {
		t.Helper()
		return a.postBefore(t, client, "/auth/sign-ins", map[string]string{"email": address, "password": password})
	}
	ada := a.registered(t, "ada@example.com", password, 0)
	eve := a.registered(t, "eve@example.com", password, 0)
	stranger := a.browser(t)
	wrong := signIn(stranger, "ada@example.com", "wrong password")
	for range 9 {
		signIn(stranger, "ada@example.com", "wrong password")
	}

	var refusal struct{ Code, Error string }
	if !wrong.failed(t, http.StatusUnauthorized, "invalid_credentials") || json.Unmarshal(wrong.body, &refusal) != nil {
		t.Fatalf("a wrong password: %d %s", wrong.status, wrong.body)
	}
	for name, refused := range map[string]answer{
		"the locked account": signIn(stranger, "ada@example.com", password),
		"the locked account, with another account's cookie": signIn(eve, "ada@example.com", password),
		"an unknown address":                           signIn(stranger, "nobody@example.com", password),
		"an unknown address, with an account's cookie": signIn(eve, "nobody@example.com", password),
	} {
		var got struct{ Code, Error string }
		if refused.status != wrong.status || json.Unmarshal(refused.body, &got) != nil || got != refusal || len(refused.header.Values("Set-Cookie")) != 0 {
			t.Errorf("%s: %d %s, cookies %v; want the answer to a wrong password", name, refused.status, refused.body, refused.header.Values("Set-Cookie"))
		}
	}

	// Signing out does not make the browser unknown.
	if out := a.do(t, ada, http.MethodDelete, "/api/v1/session", a.writing()); out.status != http.StatusNoContent {
		t.Fatalf("sign-out: %d %s", out.status, out.body)
	}
	back := signIn(ada, "ada@example.com", password)
	if back.status != http.StatusOK {
		t.Fatalf("the locked account from the browser it registered in: %d %s", back.status, back.body)
	}
	cookie := cookieNamed(back, auth.BrowserCookie)
	if cookie == nil || !cookie.HttpOnly || !cookie.Secure || cookie.Path != "/" || cookie.Domain != "" || cookie.SameSite != http.SameSiteLaxMode || cookie.MaxAge != 90*24*60*60 {
		t.Errorf("the cookie of the known browser: %+v", cookie)
	}
	changed := a.sendJSON(t, ada, http.MethodPut, "/api/v1/account/password", map[string]string{"currentPassword": password, "newPassword": "a new horse battery"})
	if changed.status != http.StatusNoContent {
		t.Errorf("a new password while the account is locked from elsewhere: %d %s", changed.status, changed.body)
	}

	// What runs out after 90 days, worker removes; what still holds stays.
	a.sql(t, "update account_browsers set expires_at = now() - interval '1 second' where account_id = (select id from accounts where email = 'eve@example.com')")
	a.workNow(t, worker.SessionCleanupArgs{})
	eventually(t, "the removal of the browser that ran out", func() bool { return a.count(t, "select count(*) from account_browsers") == 1 })
}

// The link of a reset makes the browser known, before anybody signed in there; a sign-in through a provider does not.
func TestAResetMakesTheBrowserKnown(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	reset := a.browser(t)
	if answer := a.postBefore(t, reset, "/auth/password-resets", map[string]string{"email": ada.email}); answer.status != http.StatusAccepted {
		t.Fatalf("reset: %d %s", answer.status, answer.body)
	}
	set := a.postBefore(t, reset, "/auth/passwords", map[string]string{"token": a.secretIn(t, ada.email, 1), "password": "correct horse battery"})
	if set.status != http.StatusOK || cookieNamed(set, auth.BrowserCookie) == nil || cookieNamed(set, auth.SessionCookie) != nil {
		t.Fatalf("a new password through the link: %d %s, cookies %v", set.status, set.body, set.header.Values("Set-Cookie"))
	}
	provider := a.browser(t)
	a.sql(t, "update account_identities set subject = 'sub-of-ada' where account_id = $1", ada.id)
	if signedIn := a.signIn(t, provider, "sub-of-ada", ada.email); cookieNamed(signedIn, auth.BrowserCookie) != nil {
		t.Errorf("a sign-in through a provider: cookies %v", signedIn.header.Values("Set-Cookie"))
	}
	a.sql(t, "update account_credentials set failed_attempts = 10, last_failed_at = now(), locked_until = now() + interval '1 minute' where account_id = $1", ada.id)
	password := map[string]string{"email": ada.email, "password": "correct horse battery"}
	if answer := a.postBefore(t, provider, "/auth/sign-ins", password); !answer.failed(t, http.StatusUnauthorized, "invalid_credentials") {
		t.Errorf("the locked account from the browser of the provider: %d %s", answer.status, answer.body)
	}
	if answer := a.postBefore(t, reset, "/auth/sign-ins", password); answer.status != http.StatusOK {
		t.Errorf("the locked account from the browser of the reset: %d %s", answer.status, answer.body)
	}
}

// /auth/login and /auth/register lead to the pages of the client, with an invitation's address filled in.
func TestTheRoutesOfTheSignInLeadToThePages(t *testing.T) {
	t.Parallel()
	a := newBuiltInApp(t, everybody)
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

	off := newBuiltInApp(t, installation.Settings{
		Registration:  installation.Registration{Mode: installation.RegistrationOff},
		SpaceCreation: installation.SpaceCreationEveryone,
	})
	if answer := off.do(t, off.browser(t), http.MethodGet, "/auth/register", nil); answer.header.Get("Location") != "/sign-in" {
		t.Errorf("registration off: to %q", answer.header.Get("Location"))
	}
	if answer := off.postBefore(t, off.browser(t), "/auth/registrations", map[string]string{"email": "ada@example.com", "captcha": ""}); !answer.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("registering where nobody registers: %d %s", answer.status, answer.body)
	}
}

// An account from before the upgrade (docs/operations.md, "Upgrading to the built-in sign-in"): Keycloak held its
// password, so it has none here, only its user at Keycloak in keycloak_id, and migration 00054 ended its sessions. It
// gets in through "forgot password" and finds its Spaces (review of #164).
func TestAnAccountFromBeforeTheUpgradeGetsInThroughForgotPassword(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.sql(t, "delete from account_identities where account_id = $1", ada.id)
	a.sql(t, "update accounts set keycloak_id = 'f6a1c2d3-4b5e-4f60-8a71-9b2c3d4e5f60' where id = $1", ada.id)
	a.sql(t, "delete from sessions where account_id = $1", ada.id)
	if account := a.do(t, ada.client, http.MethodGet, "/api/v1/account", nil); account.status != http.StatusUnauthorized {
		t.Fatalf("the session from before the upgrade: %d", account.status)
	}

	browser := a.browser(t)
	if guess := a.postBefore(t, browser, "/auth/sign-ins", map[string]string{"email": ada.email, "password": "the password at Keycloak"}); !guess.failed(t, http.StatusUnauthorized, "invalid_credentials") {
		t.Errorf("a password before there is one: %d %s", guess.status, guess.body)
	}
	if reset := a.postBefore(t, browser, "/auth/password-resets", map[string]string{"email": ada.email}); reset.status != http.StatusAccepted {
		t.Fatalf("forgot password: %d", reset.status)
	}
	set := a.postBefore(t, browser, "/auth/passwords", map[string]string{"token": a.secretIn(t, ada.email, 1), "password": "correct horse battery"})
	if set.status != http.StatusOK || !strings.Contains(string(set.body), `"signedIn":false`) {
		t.Fatalf("the new password: %d %s", set.status, set.body)
	}
	signedIn := a.postBefore(t, browser, "/auth/sign-ins", map[string]string{"email": ada.email, "password": "correct horse battery"})
	if signedIn.status != http.StatusOK || !strings.Contains(string(signedIn.body), `"next":"done"`) {
		t.Fatalf("sign-in: %d %s", signedIn.status, signedIn.body)
	}
	back := &person{name: ada.name, email: ada.email, client: browser, id: ada.id}
	spaces := into[openapi.SpaceList](t, a.call(t, back, http.MethodGet, "/api/v1/spaces", nil), http.StatusOK)
	if len(spaces.Items) != 1 || spaces.Items[0].Id != acme.Id {
		t.Errorf("the Spaces after the upgrade: %+v, want Acme", spaces.Items)
	}
	if account := into[openapi.Account](t, a.call(t, back, http.MethodGet, "/api/v1/account", nil), http.StatusOK); account.Id != ada.id {
		t.Errorf("signed in as %s, want the account from before", account.Id)
	}
}

var identityLink = regexp.MustCompile(`https://\S+/confirm-identity#([A-Za-z0-9_-]{43})`)

// The link of a sign-in through a provider through HTTP (docs/specification.md 5.3, #194): the callback names the
// browser in a cookie of its own, and the link works there, or in a browser that is signed in to the account.
func TestTheLinkOfAProviderThroughHTTP(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	owner := a.registered(t, "owner@example.com", "correct horse battery", 0)
	a.registered(t, "other@example.com", "another horse battery", 0)
	a.registered(t, "further@example.com", "a third horse battery", 0)

	// begin signs in at the provider with an address that ends at a link and returns the browser and the link's secret.
	begin := func(browser *http.Client, subject, address string, mails int) (answer, string) {
		t.Helper()
		tokens := authtest.Tokens(subject, address, "refresh-"+subject)
		tokens.EmailVerified, tokens.Username = false, "grace.h"
		a.idp.AddCode("code-"+subject, tokens)
		a.do(t, browser, http.MethodGet, auth.ProviderLoginPath+testProvider, nil)
		back := a.do(t, browser, http.MethodGet, auth.ProviderCallbackPath+testProvider+"?code=code-"+url.QueryEscape(subject)+"&state="+url.QueryEscape(a.idp.LastAuth().State), nil)
		if back.status != http.StatusSeeOther || !strings.HasPrefix(back.header.Get("Location"), "/sign-in?") {
			t.Fatalf("the callback: %d, Location %q", back.status, back.header.Get("Location"))
		}
		match := identityLink.FindStringSubmatch(a.mails(t, address, mails)[mails-1].Body)
		if match == nil {
			t.Fatalf("the email to %s carries no link of an identity", address)
		}
		return back, match[1]
	}
	lookUp := func(browser *http.Client, token string) openapi.IdentityLookup {
		t.Helper()
		return into[openapi.IdentityLookup](t, a.postBefore(t, browser, "/auth/identity-lookups", map[string]string{"token": token}), http.StatusOK)
	}
	confirm := func(browser *http.Client, token string) answer {
		t.Helper()
		return a.postBefore(t, browser, "/auth/identity-confirmations", map[string]string{"token": token})
	}

	began := a.browser(t)
	back, link := begin(began, "sub-owner", "owner@example.com", 2)
	cookie := cookieNamed(back, auth.LinkBrowserCookie)
	if cookie == nil || !cookie.HttpOnly || !cookie.Secure || cookie.SameSite != http.SameSiteLaxMode || cookie.Path != "/" || cookie.Domain != "" || cookie.MaxAge != int(auth.LinkLifetime.Seconds()) {
		t.Fatalf("the cookie that names the browser: %+v", cookie)
	}
	if n := a.count(t, "select count(*) from email_links where browser_hash is not null and position(convert_to($1, 'UTF8') in browser_hash) = 0", cookie.Value); n != 1 {
		t.Errorf("%d links keep the hash of the cookie", n)
	}

	// Another browser: the page asks for the account, and confirming is refused without using the link up.
	elsewhere := a.browser(t)
	found := lookUp(elsewhere, link)
	if found.Next != openapi.IdentityLookupSignInFirst || found.Provider != testProvider || found.Identity != "grace.h" || found.Email != "owner@example.com" || !found.Existing || !found.SignIn.Password || found.SignIn.Providers == nil {
		t.Errorf("in another browser: %+v", found)
	}
	if refused := confirm(elsewhere, link); !refused.failed(t, http.StatusForbidden, "link_other_browser") {
		t.Errorf("confirmed in another browser: %d %s", refused.status, refused.body)
	}
	// The browser of the account, and the one that began: both may confirm.
	if found := lookUp(owner, link); found.Next != openapi.IdentityLookupConfirm || found.BeganHere || !found.SignedIn {
		t.Errorf("signed in to the account: %+v", found)
	}
	if found := lookUp(began, link); found.Next != openapi.IdentityLookupConfirm || !found.BeganHere || found.SignedIn {
		t.Errorf("in the browser that began: %+v", found)
	}
	// A further sign-in there keeps the cookie, so that the links sent before stay links of this browser.
	again, second := begin(began, "sub-owner", "owner@example.com", 3)
	if kept := cookieNamed(again, auth.LinkBrowserCookie); kept == nil || kept.Value != cookie.Value {
		t.Error("a further sign-in gave the browser another name")
	}
	if gone := a.postBefore(t, began, "/auth/identity-lookups", map[string]string{"token": link}); !gone.failed(t, http.StatusGone, "link_invalid") {
		t.Errorf("the link that was replaced: %d %s", gone.status, gone.body)
	}
	if done := confirm(owner, second); done.status != http.StatusOK || !strings.Contains(string(done.body), `"signedIn":false`) {
		t.Errorf("signed in to the account: %d %s", done.status, done.body)
	}

	// Turned down in the browser that began the sign-in, the identity waits for no password there either. Another
	// identity that waits stays.
	shared := a.browser(t)
	_, wrong := begin(shared, "sub-wrong", "other@example.com", 2)
	if rejected := a.postBefore(t, shared, "/auth/identity-rejections", map[string]string{"token": wrong}); rejected.status != http.StatusNoContent || cookieNamed(rejected, auth.PendingIdentityCookie) == nil {
		t.Errorf("rejected where it began: %d, cookies %v", rejected.status, rejected.header.Values("Set-Cookie"))
	}
	if in := a.postBefore(t, shared, "/auth/sign-ins", map[string]string{"email": "other@example.com", "password": "another horse battery"}); in.status != http.StatusOK {
		t.Fatalf("sign in: %d %s", in.status, in.body)
	}
	if n := a.count(t, "select count(*) from account_identities where subject = 'sub-wrong'"); n != 0 {
		t.Error("the password linked an identity that was turned down")
	}
	waiting := a.browser(t)
	_, theirs := begin(waiting, "sub-theirs", "other@example.com", 3)
	_, further := begin(a.browser(t), "sub-another", "further@example.com", 2)
	if rejected := a.postBefore(t, waiting, "/auth/identity-rejections", map[string]string{"token": further}); rejected.status != http.StatusNoContent || cookieNamed(rejected, auth.PendingIdentityCookie) != nil {
		t.Errorf("rejected the link of another identity: %d, cookies %v", rejected.status, rejected.header.Values("Set-Cookie"))
	}
	if found := lookUp(waiting, theirs); !found.BeganHere {
		t.Errorf("the link of the identity that still waits: %+v", found)
	}

	// "This was not me", in a browser that knows nothing of the sign-in.
	_, turnedDown := begin(a.browser(t), "sub-new", "new@example.com", 1)
	if found := lookUp(elsewhere, turnedDown); found.Next != openapi.IdentityLookupOtherBrowser || found.Existing {
		t.Errorf("a new address in another browser: %+v", found)
	}
	if rejected := a.postBefore(t, elsewhere, "/auth/identity-rejections", map[string]string{"token": turnedDown}); rejected.status != http.StatusNoContent {
		t.Errorf("rejected: %d %s", rejected.status, rejected.body)
	}
	if again := a.postBefore(t, elsewhere, "/auth/identity-rejections", map[string]string{"token": turnedDown}); !again.failed(t, http.StatusGone, "link_invalid") {
		t.Errorf("rejected twice: %d %s", again.status, again.body)
	}
}

// Whoever signs in for the page of a link is signed in to another account or to none: the way through a provider asks
// anew instead of leading straight back.
func TestThePageOfALinkAsksForANewSignIn(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	grace := a.person(t, "grace")
	straight := a.do(t, grace.client, http.MethodGet, auth.ProviderLoginPath+testProvider+"?returnTo=%2Fs%2Facme", nil)
	if straight.header.Get("Location") != "/s/acme" {
		t.Errorf("somebody signed in, to any other page: %q", straight.header.Get("Location"))
	}
	anew := a.do(t, grace.client, http.MethodGet, auth.ProviderLoginPath+testProvider+"?returnTo=%2Fconfirm-identity", nil)
	if !strings.HasPrefix(anew.header.Get("Location"), "https://auth.nacho.example/auth?") {
		t.Errorf("somebody signed in, to the page of a link: %q", anew.header.Get("Location"))
	}
}
