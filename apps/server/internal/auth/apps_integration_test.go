//go:build integration

package auth_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// handlers builds the routes of the sign-in on the fixture's database.
func (f *fixture) handlers(t *testing.T) http.Handler {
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
	auth.NewHandlers(f.manager, box, urls.New(origin), nil, installation.Registration{}).
		WithProviders(auth.NewProviders([]*auth.Provider{f.provider}), f.signIn).Register(mux)
	return mux
}

func sessionCookie(token string) *http.Cookie {
	return &http.Cookie{Name: auth.SessionCookie, Value: token}
}

// codes counts the codes of the desktop sign-in that are stored.
func (f *fixture) codes(t *testing.T) (n int) {
	t.Helper()
	if err := f.db.Pool.QueryRow(context.Background(), "select count(*) from app_sign_in_codes").Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// expectConfirmation checks that the browser goes to the page where the person confirms the app, with nothing but
// what the app sent.
func expectConfirmation(t *testing.T, response *http.Response) {
	t.Helper()
	target := location(t, response)
	want := "/app-sign-in?" + url.Values{"challenge": {appChallenge(appVerifier)}, "state": {appState}}.Encode()
	if target.String() != want {
		t.Errorf("Location = %q, want %q", target, want)
	}
}

// issue is what the person's confirmation does (AppConfirmPath), without the page.
func (f *fixture) issue(t *testing.T, browser auth.Identity) string {
	t.Helper()
	code, expires, err := f.manager.IssueAppCode(context.Background(), browser.SessionID, appChallenge(appVerifier))
	if err != nil {
		t.Fatal(err)
	}
	if left := time.Until(expires); left < time.Minute || left > 2*time.Minute {
		t.Errorf("the code holds for %s, want two minutes", left)
	}
	return code
}

// appCookie reads the session cookie from the answer of the exchange; the answer itself sets none.
func appCookie(t *testing.T, response *http.Response) *http.Cookie {
	t.Helper()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", response.StatusCode)
	}
	if len(response.Cookies()) != 0 || response.Header.Get("Cache-Control") != "no-store" {
		t.Errorf("headers = %v, want no cookie and no-store", response.Header)
	}
	var answer auth.AppSession
	if err := json.NewDecoder(response.Body).Decode(&answer); err != nil {
		t.Fatal(err)
	}
	cookie, err := http.ParseSetCookie(answer.Cookie)
	if err != nil {
		t.Fatalf("cookie %q: %v", answer.Cookie, err)
	}
	return cookie
}

// A signed-in browser does not hand the app anything by itself: it goes to the confirmation, and no code exists yet.
func TestAppSignInOfASignedInBrowserAsksFirst(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	handler := f.handlers(t)
	browserToken, _ := f.start(t, authtest.Tokens("kc-1", "ada@example.com", "refresh-1"))

	expectConfirmation(t, get(handler, appBeginTarget(appChallenge(appVerifier), appState), sessionCookie(browserToken)))
	if n := f.codes(t); n != 0 {
		t.Errorf("%d codes, want none before the person confirms", n)
	}
}

// After the confirmation, the app exchanges the code itself for a session of its own of the same account. The code
// holds once.
func TestAppSignInHandsTheAppASessionOfItsOwn(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	ctx := context.Background()
	handler := f.handlers(t)
	_, browser := f.start(t, authtest.Tokens("kc-1", "ada@example.com", "refresh-1"))
	code := f.issue(t, browser)

	cookie := appCookie(t, post(handler, "/auth/app/session", url.Values{"code": {code}, "verifier": {appVerifier}}))
	if cookie.Name != auth.SessionCookie || !cookie.Secure || !cookie.HttpOnly || cookie.Path != "/" ||
		cookie.Domain != "" || cookie.SameSite != http.SameSiteLaxMode || cookie.MaxAge <= 0 {
		t.Errorf("session cookie = %+v, want the one the browser gets", cookie)
	}
	app, err := f.manager.Authenticate(ctx, requestWith(cookie.Value))
	if err != nil {
		t.Fatalf("the app's session does not sign in: %v", err)
	}
	if app.AccountID != browser.AccountID || app.SessionID == browser.SessionID {
		t.Errorf("app's session = %+v, browser's = %+v", app, browser)
	}

	again := post(handler, "/auth/app/session", url.Values{"code": {code}, "verifier": {appVerifier}})
	if again.StatusCode != http.StatusBadRequest || len(again.Cookies()) != 0 {
		t.Errorf("second exchange: status %d, cookies %v, want 400 and none", again.StatusCode, again.Cookies())
	}
}

// A browser that is sent to the exchange with someone else's code does not end up signed in as that person: the
// exchange takes no GET and never sets a cookie.
func TestABrowserSentToTheExchangeStaysWhoItIs(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	handler := f.handlers(t)
	_, attacker := f.start(t, authtest.Tokens("kc-1", "mallory@example.com", "refresh-1"))
	victimToken, _ := f.start(t, authtest.Tokens("kc-2", "ada@example.com", "refresh-2"))
	code := f.issue(t, attacker)

	response := get(handler, "/auth/app/session?"+url.Values{"code": {code}, "verifier": {appVerifier}}.Encode(), sessionCookie(victimToken))
	if response.StatusCode != http.StatusMethodNotAllowed || len(response.Cookies()) != 0 {
		t.Errorf("GET: status %d, cookies %v, want 405 and none", response.StatusCode, response.Cookies())
	}
	if _, err := f.manager.Authenticate(context.Background(), requestWith(victimToken)); err != nil {
		t.Errorf("the victim's own session ended: %v", err)
	}
}

// The exchange waits for a deletion of the account that is under way, or refuses an account marked for deletion.
func TestAppCodeOfAnAccountBeingDeletedHoldsNothing(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	ctx := context.Background()
	_, browser := f.start(t, authtest.Tokens("kc-1", "ada@example.com", "refresh-1"))
	code := f.issue(t, browser)
	if _, err := f.db.Pool.Exec(ctx, "update accounts set deleted_at = now() where id = $1", browser.AccountID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.manager.StartFromAppCode(ctx, code, appVerifier); !errors.Is(err, auth.ErrInvalidAppCode) {
		t.Errorf("exchange for an account being deleted: %v, want ErrInvalidAppCode", err)
	}
}

// Whoever catches the code on its way into the app lacks the verifier. A wrong one uses the code up all the same.
func TestAppCodeNeedsTheVerifierOfItsChallenge(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	ctx := context.Background()
	_, browser := f.start(t, authtest.Tokens("kc-1", "ada@example.com", "refresh-1"))
	code, _, err := f.manager.IssueAppCode(ctx, browser.SessionID, appChallenge(appVerifier))
	if err != nil {
		t.Fatal(err)
	}

	other := "x" + appVerifier[1:]
	if _, err := f.manager.StartFromAppCode(ctx, code, other); !errors.Is(err, auth.ErrInvalidAppCode) {
		t.Fatalf("exchange with another verifier: %v, want ErrInvalidAppCode", err)
	}
	if _, err := f.manager.StartFromAppCode(ctx, code, appVerifier); !errors.Is(err, auth.ErrInvalidAppCode) {
		t.Errorf("the code still holds after a wrong verifier: %v", err)
	}
}

func TestAppCodeHoldsTwoMinutes(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		after time.Duration
		valid bool
	}{
		"just before":    {2*time.Minute - time.Second, true},
		"at the minute":  {2 * time.Minute, false},
		"long after":     {time.Hour, false},
		"right after it": {0, true},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			ctx := context.Background()
			now := time.Now()
			f.manager.SetNow(func() time.Time { return now })
			_, browser := f.start(t, authtest.Tokens("kc-1", "ada@example.com", "refresh-1"))
			code, _, err := f.manager.IssueAppCode(ctx, browser.SessionID, appChallenge(appVerifier))
			if err != nil {
				t.Fatal(err)
			}

			now = now.Add(tc.after)
			_, err = f.manager.StartFromAppCode(ctx, code, appVerifier)
			if tc.valid && err != nil {
				t.Errorf("exchange after %s: %v", tc.after, err)
			}
			if !tc.valid && !errors.Is(err, auth.ErrInvalidAppCode) {
				t.Errorf("exchange after %s: %v, want ErrInvalidAppCode", tc.after, err)
			}
		})
	}
}

// A session has one code at a time: a second confirmation replaces the first one's code.
func TestNewAppCodeReplacesTheOneBefore(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	ctx := context.Background()
	_, browser := f.start(t, authtest.Tokens("kc-1", "ada@example.com", "refresh-1"))
	first, _, err := f.manager.IssueAppCode(ctx, browser.SessionID, appChallenge(appVerifier))
	if err != nil {
		t.Fatal(err)
	}
	second, _, err := f.manager.IssueAppCode(ctx, browser.SessionID, appChallenge(appVerifier))
	if err != nil {
		t.Fatal(err)
	}

	if _, err := f.manager.StartFromAppCode(ctx, first, appVerifier); !errors.Is(err, auth.ErrInvalidAppCode) {
		t.Errorf("the replaced code still holds: %v", err)
	}
	if _, err := f.manager.StartFromAppCode(ctx, second, appVerifier); err != nil {
		t.Errorf("the new code does not hold: %v", err)
	}
	var codes int
	if err := f.db.Pool.QueryRow(ctx, "select count(*) from app_sign_in_codes").Scan(&codes); err != nil {
		t.Fatal(err)
	}
	if codes != 0 {
		t.Errorf("%d codes left, want none", codes)
	}
}

// Whoever signed out in the browser between the code and the exchange hands the app nothing.
func TestAppCodeOfAnEndedSessionHoldsNothing(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	ctx := context.Background()
	_, browser := f.start(t, authtest.Tokens("kc-1", "ada@example.com", "refresh-1"))
	code, _, err := f.manager.IssueAppCode(ctx, browser.SessionID, appChallenge(appVerifier))
	if err != nil {
		t.Fatal(err)
	}
	if err := f.manager.End(ctx, browser.SessionID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.manager.StartFromAppCode(ctx, code, appVerifier); !errors.Is(err, auth.ErrInvalidAppCode) {
		t.Errorf("exchange after the sign-out: %v, want ErrInvalidAppCode", err)
	}
}

// The app's session belongs to the same sign-in at the provider: when the provider ends that one, both end.
func TestAppSessionEndsWithTheSignInAtTheProvider(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	ctx := context.Background()
	tokens := authtest.Tokens("kc-1", "ada@example.com", "refresh-1")
	tokens.SessionID = "kc-session-1"
	browserToken, browser := f.start(t, tokens)
	code, _, err := f.manager.IssueAppCode(ctx, browser.SessionID, appChallenge(appVerifier))
	if err != nil {
		t.Fatal(err)
	}
	appToken, err := f.manager.StartFromAppCode(ctx, code, appVerifier)
	if err != nil {
		t.Fatal(err)
	}
	app, err := f.manager.Lookup(ctx, requestWith(appToken))
	if err != nil {
		t.Fatal(err)
	}

	if err := f.manager.EndByIdentityProvider(ctx, f.provider.ID, auth.LogoutToken{Subject: "kc-1", SessionID: "kc-session-1"}); err != nil {
		t.Fatal(err)
	}
	for name, token := range map[string]string{"browser": browserToken, "app": appToken} {
		if _, err := f.manager.Authenticate(ctx, requestWith(token)); !errors.Is(err, auth.ErrNoSession) {
			t.Errorf("the %s's session survived: %v", name, err)
		}
	}
	f.expectEnded(t, app.SessionID)
}

// Signing out in the browser ends the app's session at once, and the other way round: both are one sign-in at the
// provider, whose report through the back channel would otherwise end the other only later. Another sign-in stays.
func TestSigningOutEndsTheAppsSessionAtOnce(t *testing.T) {
	t.Parallel()
	for _, signsOut := range []string{"browser", "app"} {
		t.Run(signsOut, func(t *testing.T) {
			f := newFixture(t)
			ctx := context.Background()
			tokens := authtest.Tokens("kc-1", "ada@example.com", "refresh-1")
			tokens.SessionID = "kc-session-1"
			browserToken, browser := f.start(t, tokens)
			other := authtest.Tokens("kc-1", "ada@example.com", "refresh-2")
			other.SessionID = "kc-session-2"
			otherToken, _ := f.start(t, other)
			code, _, err := f.manager.IssueAppCode(ctx, browser.SessionID, appChallenge(appVerifier))
			if err != nil {
				t.Fatal(err)
			}
			appToken, err := f.manager.StartFromAppCode(ctx, code, appVerifier)
			if err != nil {
				t.Fatal(err)
			}
			app, err := f.manager.Lookup(ctx, requestWith(appToken))
			if err != nil {
				t.Fatal(err)
			}
			ending := map[string]uuid.UUID{"browser": browser.SessionID, "app": app.SessionID}[signsOut]

			if err := f.manager.End(ctx, ending); err != nil {
				t.Fatal(err)
			}
			for name, token := range map[string]string{"browser": browserToken, "app": appToken} {
				if _, err := f.manager.Authenticate(ctx, requestWith(token)); !errors.Is(err, auth.ErrNoSession) {
					t.Errorf("the %s's session survived: %v", name, err)
				}
			}
			if _, err := f.manager.Authenticate(ctx, requestWith(otherToken)); err != nil {
				t.Errorf("another sign-in ended as well: %v", err)
			}
			if n := f.queuedLogouts(t); n != 1 {
				t.Errorf("%d sign-outs at the provider queued, want 1", n)
			}
		})
	}
}

// A copy for the app that is under way while the person signs out ends with the sign-out, whether it is the browser's
// session that ends or an earlier copy on the same sign-in: the sign-out waits for the copy instead of deleting past
// it.
func TestAppSessionUnderWayEndsWithTheSignOut(t *testing.T) {
	t.Parallel()
	for _, signsOut := range []string{"browser", "app"} {
		t.Run(signsOut, func(t *testing.T) {
			f := newFixture(t)
			ctx := context.Background()
			tokens := authtest.Tokens("kc-1", "ada@example.com", "refresh-1")
			tokens.SessionID = "kc-session-1"
			_, browser := f.start(t, tokens)
			ending := browser.SessionID
			if signsOut == "app" {
				code, _, err := f.manager.IssueAppCode(ctx, browser.SessionID, appChallenge(appVerifier))
				if err != nil {
					t.Fatal(err)
				}
				appToken, err := f.manager.StartFromAppCode(ctx, code, appVerifier)
				if err != nil {
					t.Fatal(err)
				}
				app, err := f.manager.Lookup(ctx, requestWith(appToken))
				if err != nil {
					t.Fatal(err)
				}
				ending = app.SessionID
			}
			tx, err := f.db.Pool.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = tx.Rollback(ctx) }()
			copyID := uuid.Must(uuid.NewV7())
			copyToken, tokenHash := secret.NewToken()
			if _, err := dbgen.New(tx).CreateSessionFrom(ctx, dbgen.CreateSessionFromParams{
				ID: copyID, TokenHash: tokenHash, FromID: browser.SessionID,
			}); err != nil {
				t.Fatal(err)
			}

			ended := make(chan error, 1)
			go func() { ended <- f.manager.End(ctx, ending) }()
			select {
			case err := <-ended:
				t.Fatalf("the sign-out did not wait for the copy under way: %v", err)
			case <-time.After(300 * time.Millisecond):
			}
			if err := tx.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			if err := <-ended; err != nil {
				t.Fatal(err)
			}
			if _, err := f.manager.Authenticate(ctx, requestWith(copyToken)); !errors.Is(err, auth.ErrNoSession) {
				t.Errorf("the copy survived the sign-out: %v", err)
			}
			f.expectEnded(t, copyID)
		})
	}
}

// A copy for the app that is under way while the provider ends the sign-in ends with it: the end waits for the
// copy instead of deleting past it.
func TestAppSessionUnderWayEndsWithTheSignInAtTheProvider(t *testing.T) {
	t.Parallel()
	for name, token := range map[string]auth.LogoutToken{
		"session": {Subject: "kc-1", SessionID: "kc-session-1"},
		"subject": {Subject: "kc-1"},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			ctx := context.Background()
			tokens := authtest.Tokens("kc-1", "ada@example.com", "refresh-1")
			tokens.SessionID = "kc-session-1"
			_, browser := f.start(t, tokens)
			tx, err := f.db.Pool.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = tx.Rollback(ctx) }()
			copyID := uuid.Must(uuid.NewV7())
			appToken, tokenHash := secret.NewToken()
			if _, err := dbgen.New(tx).CreateSessionFrom(ctx, dbgen.CreateSessionFromParams{
				ID: copyID, TokenHash: tokenHash, FromID: browser.SessionID,
			}); err != nil {
				t.Fatal(err)
			}

			ended := make(chan error, 1)
			go func() { ended <- f.manager.EndByIdentityProvider(ctx, f.provider.ID, token) }()
			select {
			case err := <-ended:
				t.Fatalf("the end did not wait for the copy under way: %v", err)
			case <-time.After(300 * time.Millisecond):
			}
			if err := tx.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			if err := <-ended; err != nil {
				t.Fatal(err)
			}
			if _, err := f.manager.Authenticate(ctx, requestWith(appToken)); !errors.Is(err, auth.ErrNoSession) {
				t.Errorf("the copy survived the end at the provider: %v", err)
			}
			f.expectEnded(t, copyID)
		})
	}
}

// The app's session renews itself like any other, and the browser's goes on.
func TestAppSessionRenewsItself(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	ctx := context.Background()
	browserToken, browser := f.start(t, expired("kc-1", "ada@example.com", "refresh-1"))
	f.idp.SetOnRefresh(func(string) (auth.Tokens, error) {
		return authtest.Tokens("kc-1", "ada@example.com", "refresh-2"), nil
	})
	code, _, err := f.manager.IssueAppCode(ctx, browser.SessionID, appChallenge(appVerifier))
	if err != nil {
		t.Fatal(err)
	}
	appToken, err := f.manager.StartFromAppCode(ctx, code, appVerifier)
	if err != nil {
		t.Fatal(err)
	}

	for name, token := range map[string]string{"app": appToken, "browser": browserToken} {
		if _, err := f.manager.Authenticate(ctx, requestWith(token)); err != nil {
			t.Errorf("the %s's session did not renew: %v", name, err)
		}
	}
	refreshed := f.idp.Refreshed()
	if len(refreshed) != 2 || refreshed[0] != "refresh-1" || refreshed[1] != "refresh-1" {
		t.Errorf("renewed with %v, want the browser's refresh token once for each session", refreshed)
	}
}

// Without a session the browser signs in first, here at a provider; its callback opens the browser's session and leads
// to the confirmation as well.
func TestCallbackOfAnAppSignInLeadsToTheConfirmation(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	ctx := context.Background()
	handler := f.handlers(t)
	f.idp.AuthURL = "https://auth.nacho.example/auth"
	f.idp.AddCode("provider-code", authtest.Tokens("kc-1", "ada@example.com", "refresh-1"))
	page := location(t, get(handler, appBeginTarget(appChallenge(appVerifier), appState)))
	cookie, state := begin(t, handler, f.idp, auth.ProviderLoginPath+f.provider.ID+"?"+url.Values{"returnTo": {page.Query().Get("returnTo")}}.Encode())

	response := get(handler, auth.ProviderCallbackPath+f.provider.ID+"?code=provider-code&state="+state, cookie)
	expectConfirmation(t, response)
	browserCookie := cookieNamed(response, auth.SessionCookie)
	if browserCookie == nil {
		t.Fatal("the browser got no session")
	}
	if _, err := f.manager.Lookup(ctx, requestWith(browserCookie.Value)); err != nil {
		t.Fatal(err)
	}
	if n := f.codes(t); n != 0 {
		t.Errorf("%d codes, want none before the person confirms", n)
	}
}

// confirmedLink reads the link into the app from the answer to the confirmation.
func confirmedLink(t *testing.T, response *http.Response) *url.URL {
	t.Helper()
	link := location(t, response)
	if response.Header.Get("Cache-Control") != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", response.Header.Get("Cache-Control"))
	}
	if link.Scheme != "nacho" || link.Host != "app.nacho.example" || link.Path != auth.AppSessionPath ||
		link.Query().Get("state") != appState || link.Query().Get("code") == "" {
		t.Fatalf("Location = %q, want the link into the app with a code", link)
	}
	return link
}

func confirmation(account string) url.Values {
	return url.Values{"challenge": {appChallenge(appVerifier)}, "state": {appState}, "account": {account}}
}

// The person's confirmation leads the browser into the app with the code; no script of the page sees it on the way.
func TestAppConfirmationLeadsIntoTheAppWithACode(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	ctx := context.Background()
	handler := f.handlers(t)
	token, browser := f.start(t, authtest.Tokens("kc-1", "ada@example.com", "refresh-1"))

	link := confirmedLink(t, confirmApp(handler, "https://app.nacho.example", confirmation(browser.AccountID.String()), sessionCookie(token)))
	cookie := appCookie(t, post(handler, auth.AppSessionPath, url.Values{"code": {link.Query().Get("code")}, "verifier": {appVerifier}}))
	app, err := f.manager.Authenticate(ctx, requestWith(cookie.Value))
	if err != nil || app.AccountID != browser.AccountID || app.SessionID == browser.SessionID {
		t.Errorf("app's session = %+v (%v), browser's = %+v", app, err, browser)
	}
}

// If another account signed in since the page showed whom the app would sign in as, the page asks again.
func TestAppConfirmationForAnotherAccountAsksAgain(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	handler := f.handlers(t)
	token, _ := f.start(t, authtest.Tokens("kc-1", "ada@example.com", "refresh-1"))
	_, other := f.start(t, authtest.Tokens("kc-2", "grace@example.com", "refresh-2"))

	target := location(t, confirmApp(handler, "https://app.nacho.example", confirmation(other.AccountID.String()), sessionCookie(token)))
	want := "/app-sign-in?" + url.Values{"challenge": {appChallenge(appVerifier)}, "changed": {"true"}, "state": {appState}}.Encode()
	if target.String() != want {
		t.Errorf("Location = %q, want %q", target, want)
	}
	if n := f.codes(t); n != 0 {
		t.Errorf("%d codes, want none", n)
	}
}

// A browser signed out since the page loaded goes back to the page, which offers the sign-in. Not straight to the
// identity provider: the browser would stop that redirect of the form at the CSP's form-action.
func TestAppConfirmationWithoutSessionSignsInFirst(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	handler := f.handlers(t)
	_, browser := f.start(t, authtest.Tokens("kc-1", "ada@example.com", "refresh-1"))

	target := location(t, confirmApp(handler, "https://app.nacho.example", confirmation(browser.AccountID.String())))
	want := "/app-sign-in?" + url.Values{"challenge": {appChallenge(appVerifier)}, "state": {appState}}.Encode()
	if target.String() != want {
		t.Errorf("Location = %q, want %q", target, want)
	}
	if n := f.codes(t); n != 0 {
		t.Errorf("%d codes, want none", n)
	}
}
