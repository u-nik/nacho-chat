//go:build integration

package api_test

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
)

func (a *app) account(t *testing.T, who *person) (openapi.Account, answer) {
	t.Helper()
	got := a.call(t, who, http.MethodGet, "/api/v1/account", nil)
	return into[openapi.Account](t, got, http.StatusOK), got
}

// A provider such as Google or Microsoft knows the name of a person, and the profile starts with it.
// After that the name belongs to the profile: a later sign-in does not overwrite what the person chose.
func TestFirstSignInTakesTheNameOfTheProviderOnce(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := &person{client: a.browser(t)}
	tokens := authtest.Tokens("kc-ada", "ada@example.com", "refresh-1")
	tokens.Name = "  Ada Lovelace "
	a.signInWith(t, ada.client, tokens)

	account, got := a.account(t, ada)
	if account.Name != "Ada Lovelace" || account.Locale != openapi.LocaleAuto || account.Email != "ada@example.com" {
		t.Fatalf("account after the first sign-in = %+v", account)
	}
	if account.Etag == "" || got.header.Get("ETag") != account.Etag {
		t.Errorf("ETag header %q and etag of the body %q differ", got.header.Get("ETag"), account.Etag)
	}

	renamed := a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"name": "Ada"}, ifMatch(account.Etag))
	if name := into[openapi.Account](t, renamed, http.StatusOK).Name; name != "Ada" {
		t.Fatalf("name after the change = %q", name)
	}
	again := authtest.Tokens("kc-ada", "ada@example.com", "refresh-2")
	again.Name = "Augusta Ada King"
	phone := &person{client: a.browser(t)}
	a.signInWith(t, phone.client, again)
	if account, _ := a.account(t, phone); account.Name != "Ada" {
		t.Errorf("a later sign-in changed the name to %q", account.Name)
	}

	// Somebody who registered with an address has no name yet; the web client asks for it.
	grace := &person{client: a.browser(t)}
	a.signIn(t, grace.client, "kc-grace", "grace@example.com")
	if account, _ := a.account(t, grace); account.Name != "" {
		t.Errorf("account without a name at the provider got %q", account.Name)
	}
	// A name the profile would not take from a form is not taken from a token either.
	odd := &person{client: a.browser(t)}
	tokens = authtest.Tokens("kc-odd", "odd@example.com", "refresh-odd")
	tokens.Name = "Odd\nName"
	a.signInWith(t, odd.client, tokens)
	if account, _ := a.account(t, odd); account.Name != "" {
		t.Errorf("a name with a line break became %q", account.Name)
	}
}

func TestProfileChangesAreBasedOnTheStateThatWasRead(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	account, _ := a.account(t, ada)

	if got := a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"name": "Countess"}); !got.failed(t, http.StatusPreconditionRequired, "precondition_required") {
		t.Errorf("without If-Match: status %d, body %q", got.status, got.body)
	}
	for _, stale := range []string{`"999"`, `W/` + account.Etag, "*", "nonsense"} {
		got := a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"name": "Countess"}, ifMatch(stale))
		if !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
			t.Errorf("If-Match %s: status %d, body %q", stale, got.status, got.body)
		}
	}

	changed := a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"name": "Countess", "locale": "de"}, ifMatch(account.Etag))
	updated := into[openapi.Account](t, changed, http.StatusOK)
	if updated.Name != "Countess" || updated.Locale != openapi.LocaleDe || updated.Etag == account.Etag {
		t.Fatalf("after the change: %+v (etag before %s)", updated, account.Etag)
	}
	if changed.header.Get("ETag") != updated.Etag {
		t.Errorf("ETag header %q and etag of the body %q differ", changed.header.Get("ETag"), updated.Etag)
	}
	// The second tab still holds the old state and must not overwrite the first.
	if got := a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"name": "Ada"}, ifMatch(account.Etag)); !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
		t.Errorf("change based on the replaced state: status %d, body %q", got.status, got.body)
	}
	// Saving what is there already changes nothing, not even the version.
	same := a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"name": "Countess"}, ifMatch(updated.Etag))
	if etag := into[openapi.Account](t, same, http.StatusOK).Etag; etag != updated.Etag {
		t.Errorf("a change without effect moved the etag from %s to %s", updated.Etag, etag)
	}

	for name, attempt := range map[string]struct {
		body   object
		fields []string
	}{
		"empty name":       {object{"name": "   "}, []string{"name: required"}},
		"long name":        {object{"name": strings.Repeat("a", 81)}, []string{"name: too_long"}},
		"name with break":  {object{"name": "A\nB"}, []string{"name: invalid"}},
		"unknown language": {object{"locale": "tlh"}, []string{"locale: invalid"}},
		"both wrong":       {object{"name": "", "locale": "xx"}, []string{"name: required", "locale: invalid"}},
	} {
		got := a.call(t, ada, http.MethodPatch, "/api/v1/account", attempt.body, ifMatch(updated.Etag))
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), attempt.fields) {
			t.Errorf("%s: status %d, fields %v, want %v", name, got.status, got.fields(t), attempt.fields)
		}
	}
	if account, _ := a.account(t, ada); account.Name != "Countess" || account.Etag != updated.Etag {
		t.Errorf("rejected changes left the account as %+v", account)
	}
}

// The skin tone for emoji is a setting of the account like the language: saved with the profile against the
// state that was read, and the same on every device (docs/specification.md 3.9).
func TestTheSkinToneForEmojiIsPartOfTheProfile(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	tone := func(account openapi.Account) string {
		t.Helper()
		if account.EmojiSkinTone == nil {
			t.Fatalf("the profile names no skin tone: %+v", account)
		}
		return string(*account.EmojiSkinTone)
	}
	account, _ := a.account(t, ada)
	if got := tone(account); got != "none" {
		t.Fatalf("skin tone of a new account = %q, want none", got)
	}

	if got := a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"emojiSkinTone": "medium"}); !got.failed(t, http.StatusPreconditionRequired, "precondition_required") {
		t.Errorf("without If-Match: status %d, body %q", got.status, got.body)
	}
	updated := into[openapi.Account](t, a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"emojiSkinTone": "medium_dark"}, ifMatch(account.Etag)), http.StatusOK)
	if tone(updated) != "medium_dark" || updated.Etag == account.Etag || updated.Name != account.Name || updated.Locale != account.Locale {
		t.Fatalf("after the change: %+v (etag before %s)", updated, account.Etag)
	}
	// It counts as a change of the profile: whoever still holds the state before it does not overwrite it.
	if got := a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"emojiSkinTone": "light"}, ifMatch(account.Etag)); !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
		t.Errorf("change based on the replaced state: status %d, body %q", got.status, got.body)
	}
	// Another device of the account reads the same.
	phone := &person{client: a.browser(t)}
	a.signIn(t, phone.client, "kc-ada", ada.email)
	if seen, _ := a.account(t, phone); tone(seen) != "medium_dark" || seen.Etag != updated.Etag {
		t.Errorf("the other device sees %+v", seen)
	}
	// Saving what is there already changes nothing, and a change of something else leaves the tone.
	same := into[openapi.Account](t, a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"emojiSkinTone": "medium_dark"}, ifMatch(updated.Etag)), http.StatusOK)
	if same.Etag != updated.Etag {
		t.Errorf("a change without effect moved the etag from %s to %s", updated.Etag, same.Etag)
	}
	renamed := into[openapi.Account](t, a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"name": "Countess"}, ifMatch(updated.Etag)), http.StatusOK)
	if tone(renamed) != "medium_dark" || renamed.Name != "Countess" {
		t.Errorf("after a new name: %+v", renamed)
	}

	for name, value := range map[string]any{"unknown tone": "green", "empty": "", "a number": 3, "a modifier": "🏽"} {
		got := a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"emojiSkinTone": value}, ifMatch(renamed.Etag))
		if !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	if got := a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"emojiSkinTone": "green"}, ifMatch(renamed.Etag)); !slices.Equal(got.fields(t), []string{"emojiSkinTone: invalid"}) {
		t.Errorf("unknown tone: fields %v", got.fields(t))
	}
	// Back to the neutral one.
	reset := into[openapi.Account](t, a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"emojiSkinTone": "none"}, ifMatch(renamed.Etag)), http.StatusOK)
	if tone(reset) != "none" || reset.Etag == renamed.Etag {
		t.Errorf("after the reset: %+v", reset)
	}
}

// The sound is no channel of its own, but it is saved with the profile like the channels: off for a new
// account, and only what the request names changes.
func TestThePlayingOfASoundIsSavedWithTheProfile(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	account, _ := a.account(t, ada)
	if sound := account.Notifications.Sound; sound == nil || *sound {
		t.Fatalf("a new account has the sound %v, want false", sound)
	}

	changed := into[openapi.Account](t, a.call(t, ada, http.MethodPatch, "/api/v1/account",
		object{"notifications": object{"sound": true}}, ifMatch(account.Etag)), http.StatusOK)
	notifications := changed.Notifications
	if notifications.Sound == nil || !*notifications.Sound || !notifications.Browser || !notifications.Push || !notifications.Email {
		t.Fatalf("after switching the sound on: %+v", notifications)
	}
	if changed.Etag == account.Etag {
		t.Errorf("switching the sound on kept the etag %s", changed.Etag)
	}
	// Saving the same again changes nothing, not even the version; another channel leaves the sound as it is.
	same := into[openapi.Account](t, a.call(t, ada, http.MethodPatch, "/api/v1/account",
		object{"notifications": object{"sound": true}}, ifMatch(changed.Etag)), http.StatusOK)
	if same.Etag != changed.Etag {
		t.Errorf("a change without effect moved the etag from %s to %s", changed.Etag, same.Etag)
	}
	other := into[openapi.Account](t, a.call(t, ada, http.MethodPatch, "/api/v1/account",
		object{"notifications": object{"email": false}}, ifMatch(same.Etag)), http.StatusOK)
	if other.Notifications.Sound == nil || !*other.Notifications.Sound || other.Notifications.Email {
		t.Errorf("after switching email off: %+v", other.Notifications)
	}
	if again, _ := a.account(t, ada); again.Notifications.Sound == nil || !*again.Notifications.Sound {
		t.Errorf("the profile reads the sound as %v", again.Notifications.Sound)
	}
}

func (a *app) backchannelLogout(token string) *httptest.ResponseRecorder {
	form := url.Values{}
	if token != "" {
		form.Set("logout_token", token)
	}
	request := httptest.NewRequest(http.MethodPost, auth.ProviderBackchannelLogoutPath+testProvider, strings.NewReader(form.Encode()))
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	recorder := httptest.NewRecorder()
	a.internal.ServeHTTP(recorder, request)
	return recorder
}

// A session follows the provider it began at: once its token has run out, the next request renews it there, and it ends
// where the provider says that it is over (docs/specification.md 5.3).
func TestASessionIsRenewedAtTheProviderItFollows(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	runOut := func() {
		t.Helper()
		a.sql(t, "update sessions set token_expires_at = now() - interval '1 second'")
	}
	a.idp.SetOnRefresh(func(string) (auth.Tokens, error) { return authtest.Tokens("kc-ada", ada.email, "refresh-next"), nil })
	runOut()
	if got := a.call(t, ada, http.MethodGet, "/api/v1/account", nil); got.status != http.StatusOK {
		t.Errorf("after the renewal: status %d, body %q", got.status, got.body)
	}
	a.idp.SetOnRefresh(nil)
	runOut()
	if got := a.call(t, ada, http.MethodGet, "/api/v1/account", nil); got.status != http.StatusUnauthorized {
		t.Errorf("after the provider ended the session: status %d, body %q", got.status, got.body)
	}
	if got, want := a.idp.Refreshed(), []string{"refresh-ada", "refresh-next"}; !slices.Equal(got, want) {
		t.Errorf("renewed with %v, want %v", got, want)
	}
}

// An admin ends a session at a provider that the sessions follow, or the person signs out there: the provider tells
// the application, and the session here ends with it (docs/specification.md 5.3).
func TestAProviderEndsSessionsOverTheBackChannel(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	signIn := func(subject, refresh, sid string) *person {
		t.Helper()
		who := &person{client: a.browser(t)}
		tokens := authtest.Tokens(subject, subject+"@example.com", refresh)
		tokens.SessionID = sid
		a.signInWith(t, who.client, tokens)
		return who
	}
	laptop := signIn("kc-ada", "refresh-1", "sid-laptop")
	phone := signIn("kc-ada", "refresh-2", "sid-phone")
	grace := signIn("kc-grace", "refresh-3", "sid-grace")
	signedIn := func(who *person) bool {
		t.Helper()
		return a.call(t, who, http.MethodGet, "/api/v1/account", nil).status == http.StatusOK
	}

	if n := a.count(t, "select count(*) from sessions where identity_provider = 'test' and keycloak_session_id = 'test:sid-laptop'"); n != 1 {
		t.Errorf("%d sessions remember the sign-in at the provider, want 1", n)
	}

	a.idp.LogoutTokens = map[string]auth.LogoutToken{
		"session-token": {Subject: "kc-ada", SessionID: "sid-laptop"},
		"person-token":  {Subject: "kc-ada"},
	}
	// Anything the provider did not sign ends nothing.
	for name, token := range map[string]string{"no token": "", "a token of somebody else": "forged"} {
		if response := a.backchannelLogout(token); response.Code != http.StatusBadRequest {
			t.Errorf("%s: status %d, want 400", name, response.Code)
		}
	}
	if !signedIn(laptop) || !signedIn(phone) || !signedIn(grace) {
		t.Fatal("a rejected logout token ended a session")
	}

	if response := a.backchannelLogout("session-token"); response.Code != http.StatusOK || response.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("logout of one session: status %d, Cache-Control %q", response.Code, response.Header().Get("Cache-Control"))
	}
	if signedIn(laptop) {
		t.Error("the session the provider ended is still valid")
	}
	if !signedIn(phone) || !signedIn(grace) {
		t.Error("ending one session at the provider ended others")
	}
	// The provider has ended it itself; nothing goes back there.
	if n := a.count(t, "select count(*) from river.river_job where kind = $1", auth.ProviderLogoutArgs{}.Kind()); n != 0 {
		t.Errorf("%d sign-outs queued for the provider after it reported the end itself", n)
	}

	if response := a.backchannelLogout("person-token"); response.Code != http.StatusOK {
		t.Fatalf("logout of a person: status %d", response.Code)
	}
	if signedIn(phone) {
		t.Error("a session of the person the provider signed out everywhere is still valid")
	}
	if !signedIn(grace) {
		t.Error("signing one person out ended the session of another")
	}
	// Telling twice is fine.
	if response := a.backchannelLogout("session-token"); response.Code != http.StatusOK {
		t.Errorf("repeated logout: status %d", response.Code)
	}

	// The route exists on the internal port only.
	public := a.request(t, a.browser(t), http.MethodPost, auth.ProviderBackchannelLogoutPath+testProvider,
		map[string]string{"Content-Type": "application/x-www-form-urlencoded"}, strings.NewReader("logout_token=person-token"))
	if public.status == http.StatusOK {
		t.Error("the back channel answers on the public port")
	}
}
