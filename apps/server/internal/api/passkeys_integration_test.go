//go:build integration

package api_test

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

// Passkeys (docs/specification.md 5.3, #158) through HTTP: added in the settings, used at the sign-in, named in the
// access request.

func attestation(made auth.PasskeyAttestation) object {
	return object{"id": made.ID, "clientDataJSON": made.ClientDataJSON, "attestationObject": made.AttestationObject, "transports": made.Transports}
}

func assertion(answer auth.PasskeyAssertion) object {
	return object{
		"id": answer.ID, "clientDataJSON": answer.ClientDataJSON, "authenticatorData": answer.AuthenticatorData,
		"signature": answer.Signature, "userHandle": answer.UserHandle,
	}
}

func TestPasskeysThroughHTTP(t *testing.T) {
	t.Parallel()
	a := newBuiltInApp(t, everybody)
	a.startWorker(t)
	const password = "correct horse battery"
	browser := a.registered(t, "grace@example.com", password, 0)

	// The password comes before the authenticator.
	if answer := a.sendJSON(t, browser, http.MethodPost, "/api/v1/account/passkey-setups", object{"password": "wrong horse battery"}); !answer.failed(t, http.StatusUnauthorized, "invalid_credentials") {
		t.Errorf("a wrong password: %d %s", answer.status, answer.body)
	}
	setup := into[openapi.PasskeySetup](t, a.sendJSON(t, browser, http.MethodPost, "/api/v1/account/passkey-setups", object{"password": password}), http.StatusOK)
	if setup.Options.Rp.Id != passkeyHost || setup.Options.User.Name != "grace@example.com" || len(setup.Options.PubKeyCredParams) == 0 ||
		setup.Options.Attestation != "none" || setup.Options.ExcludeCredentials == nil || setup.Options.Timeout != 300_000 {
		t.Errorf("the options for the browser: %+v", setup.Options)
	}
	authenticator := authtest.NewAuthenticator("https://" + passkeyHost)
	made := attestation(authenticator.Make(setup.Options.Challenge, setup.Options.User.Id))
	if answer := a.sendJSON(t, browser, http.MethodPost, "/api/v1/account/passkeys", object{"setupToken": setup.SetupToken, "name": "", "credential": made}); !answer.failed(t, http.StatusBadRequest, "invalid_request") || strings.Join(answer.fields(t), ",") != "name: required" {
		t.Errorf("no name: %d %s", answer.status, answer.body)
	}
	created := into[openapi.CreatedPasskey](t, a.sendJSON(t, browser, http.MethodPost, "/api/v1/account/passkeys", object{"setupToken": setup.SetupToken, "name": "Laptop", "credential": made}), http.StatusOK)
	if created.Passkey.Name != "Laptop" || created.RecoveryCodes == nil || len(*created.RecoveryCodes) != 10 {
		t.Fatalf("the passkey: %+v", created)
	}
	security := into[openapi.AccountSecurity](t, a.do(t, browser, http.MethodGet, "/api/v1/account/security", nil), http.StatusOK)
	if len(security.Passkeys) != 1 || security.Passkeys[0].Id != created.Passkey.Id || security.RecoveryCodesLeft != 10 || security.OneTimeCodes != nil {
		t.Errorf("security with a passkey: %+v", security)
	}

	// The access request names it by name and date, and carries nothing of its key.
	export := a.do(t, browser, http.MethodGet, "/api/v1/account/export", nil)
	file := into[openapi.AccountExport](t, export, http.StatusOK)
	if file.SignIn == nil || len(file.SignIn.Passkeys) != 1 || file.SignIn.Passkeys[0].Name != "Laptop" || !file.SignIn.Passkeys[0].AddedAt.Equal(created.Passkey.AddedAt) {
		t.Errorf("the sign-in in the export: %+v", file.SignIn)
	}
	if strings.Contains(string(export.body), made["id"].(string)) {
		t.Error("the export carries the ID of the credential")
	}

	// Another browser signs in with the password and the passkey.
	other := a.browser(t)
	if answer := a.postBefore(t, other, "/auth/passkey-challenges", object{}); !answer.failed(t, http.StatusUnauthorized, "sign_in_expired") {
		t.Errorf("a challenge without a first step: %d %s", answer.status, answer.body)
	}
	first := a.postBefore(t, other, "/auth/sign-ins", object{"email": "grace@example.com", "password": password})
	outcome := into[openapi.SignInOutcome](t, first, http.StatusOK)
	if outcome.Next != openapi.SignInCode || outcome.SecondFactors == nil || len(*outcome.SecondFactors) != 1 || (*outcome.SecondFactors)[0] != openapi.SecondFactorPasskey {
		t.Errorf("after the password: %s", first.body)
	}
	if cookieNamed(first, "__Host-nacho-session") != nil {
		t.Fatal("the password alone signed in")
	}
	challenge := into[openapi.PasskeyChallenge](t, a.postBefore(t, other, "/auth/passkey-challenges", object{}), http.StatusOK)
	if challenge.Options.RpId != passkeyHost || len(challenge.Options.AllowCredentials) != 1 || challenge.Options.AllowCredentials[0].Id != made["id"] ||
		strings.Join(challenge.Options.AllowCredentials[0].Transports, ",") != "internal" {
		t.Errorf("the options for the browser: %+v", challenge.Options)
	}
	elsewhere := *authenticator
	elsewhere.Origin = "https://chat.evil.example"
	refused := a.postBefore(t, other, "/auth/sign-in-passkeys", object{"challengeToken": challenge.ChallengeToken, "credential": assertion(elsewhere.Answer(challenge.Options.Challenge))})
	if !refused.failed(t, http.StatusUnauthorized, "invalid_credentials") || cookieNamed(refused, "__Host-nacho-session") != nil {
		t.Errorf("an answer for another address: %d %s", refused.status, refused.body)
	}
	challenge = into[openapi.PasskeyChallenge](t, a.postBefore(t, other, "/auth/passkey-challenges", object{}), http.StatusOK)
	answer := object{"challengeToken": challenge.ChallengeToken, "credential": assertion(authenticator.Answer(challenge.Options.Challenge))}
	signedIn := a.postBefore(t, other, "/auth/sign-in-passkeys", answer)
	if done := into[openapi.SignInOutcome](t, signedIn, http.StatusOK); done.Next != openapi.SignInDone || cookieNamed(signedIn, "__Host-nacho-session") == nil {
		t.Fatalf("the passkey: %d %s", signedIn.status, signedIn.body)
	}
	if cookie := cookieNamed(signedIn, auth.BrowserCookie); cookie == nil || cookie.Value == "" || cookie.MaxAge <= 0 {
		t.Errorf("the browser is not known after the passkey: %+v", cookie)
	}
	if cookie := cookieNamed(signedIn, "__Host-nacho-sign-in"); cookie == nil || cookie.MaxAge >= 0 {
		t.Errorf("the cookie of the step stays: %+v", cookie)
	}
	if account := a.do(t, other, http.MethodGet, "/api/v1/account", nil); account.status != http.StatusOK {
		t.Errorf("the account after signing in: %d", account.status)
	}

	// Removing it leads back to the password alone. Another account cannot.
	stranger := a.registered(t, "stranger@example.com", password, 0)
	path := "/api/v1/account/passkeys/" + created.Passkey.Id.String()
	if answer := a.sendJSON(t, stranger, http.MethodDelete, path, object{"password": password}); !answer.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("removed by another account: %d %s", answer.status, answer.body)
	}
	if answer := a.sendJSON(t, browser, http.MethodDelete, path, object{"password": password}); answer.status != http.StatusNoContent {
		t.Fatalf("removing: %d %s", answer.status, answer.body)
	}
	again := a.postBefore(t, a.browser(t), "/auth/sign-ins", object{"email": "grace@example.com", "password": password})
	if outcome := into[openapi.SignInOutcome](t, again, http.StatusOK); outcome.Next != openapi.SignInDone || outcome.SecondFactors != nil {
		t.Errorf("the password after the removal: %s", again.body)
	}
	// The link, and a notice each of the passkey added and removed.
	a.mails(t, "grace@example.com", 3)
}

// An identity of a provider that waits for the password sign-in is linked once the passkey completes it.
func TestAPasskeyCompletesTheSignInThatLinksAProvider(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	const password = "correct horse battery"
	browser := a.registered(t, "grace@example.com", password, 0)
	setup := into[openapi.PasskeySetup](t, a.sendJSON(t, browser, http.MethodPost, "/api/v1/account/passkey-setups", object{"password": password}), http.StatusOK)
	authenticator := authtest.NewAuthenticator("https://" + passkeyHost)
	into[openapi.CreatedPasskey](t, a.sendJSON(t, browser, http.MethodPost, "/api/v1/account/passkeys",
		object{"setupToken": setup.SetupToken, "name": "Laptop", "credential": attestation(authenticator.Make(setup.Options.Challenge, setup.Options.User.Id))}), http.StatusOK)

	other := a.browser(t)
	a.idp.AddCode("code-grace", authtest.Tokens("sub-grace", "grace@example.com", "refresh-grace"))
	a.do(t, other, http.MethodGet, auth.ProviderLoginPath+testProvider, nil)
	back := a.do(t, other, http.MethodGet, auth.ProviderCallbackPath+testProvider+"?code=code-grace&state="+url.QueryEscape(a.idp.LastAuth().State), nil)
	if back.status != http.StatusSeeOther || cookieNamed(back, auth.PendingIdentityCookie) == nil || cookieNamed(back, "__Host-nacho-session") != nil {
		t.Fatalf("the provider's sign-in of an address with an account: %d to %q", back.status, back.header.Get("Location"))
	}
	if outcome := into[openapi.SignInOutcome](t, a.postBefore(t, other, "/auth/sign-ins", object{"email": "grace@example.com", "password": password}), http.StatusOK); outcome.Next != openapi.SignInCode {
		t.Fatalf("after the password: %+v", outcome)
	}
	challenge := into[openapi.PasskeyChallenge](t, a.postBefore(t, other, "/auth/passkey-challenges", object{}), http.StatusOK)
	signedIn := a.postBefore(t, other, "/auth/sign-in-passkeys", object{"challengeToken": challenge.ChallengeToken, "credential": assertion(authenticator.Answer(challenge.Options.Challenge))})
	if signedIn.status != http.StatusOK {
		t.Fatalf("the passkey: %d %s", signedIn.status, signedIn.body)
	}
	security := into[openapi.AccountSecurity](t, a.do(t, other, http.MethodGet, "/api/v1/account/security", nil), http.StatusOK)
	if len(security.Providers) != 1 || security.Providers[0].Provider != testProvider {
		t.Errorf("the linked providers: %+v", security.Providers)
	}
}

// A refused passkey counts for its address like a wrong password, and an address that failed too often gets no further
// answer checked (docs/specification.md 5.3, "Brake per IP address"). What the brake refuses counts as a refused sign-in.
func TestRefusedPasskeysAreBrakedPerAddress(t *testing.T) {
	t.Parallel()
	registry := prometheus.NewRegistry()
	a := newAppOf(t, testenv.Database(t), func(deps *api.Dependencies) {
		deps.Installation, deps.Providers, deps.Metrics = everybody, nil, registry
	})
	a.startWorker(t)
	const password = "correct horse battery"
	browser := a.registered(t, "grace@example.com", password, 0)
	setup := into[openapi.PasskeySetup](t, a.sendJSON(t, browser, http.MethodPost, "/api/v1/account/passkey-setups", object{"password": password}), http.StatusOK)
	authenticator := authtest.NewAuthenticator("https://" + passkeyHost)
	into[openapi.CreatedPasskey](t, a.sendJSON(t, browser, http.MethodPost, "/api/v1/account/passkeys",
		object{"setupToken": setup.SetupToken, "name": "Laptop", "credential": attestation(authenticator.Make(setup.Options.Challenge, setup.Options.User.Id))}), http.StatusOK)
	a.limits.Set.Store(ratelimit.NewSet(ratelimit.Rules{ratelimit.SignInFailures: {Burst: 2, Every: time.Hour}}, nil))

	// The installation of the tests names one proxy: the last entry of X-Forwarded-For is the browser's address.
	other := a.browser(t)
	send := func(path string, body any) answer {
		header := a.writing()
		header["Content-Type"] = "application/json"
		header["X-Forwarded-For"] = "203.0.113.7"
		return a.request(t, other, http.MethodPost, path, header, jsonBody(t, body))
	}
	if first := send("/auth/sign-ins", object{"email": "grace@example.com", "password": password}); first.status != http.StatusOK {
		t.Fatalf("the password: %d %s", first.status, first.body)
	}
	challenge := into[openapi.PasskeyChallenge](t, send("/auth/passkey-challenges", object{}), http.StatusOK)
	wrong := object{"challengeToken": challenge.ChallengeToken, "credential": assertion(authenticator.Answer("another challenge"))}
	for range 2 {
		if refused := send("/auth/sign-in-passkeys", wrong); !refused.failed(t, http.StatusUnauthorized, "invalid_credentials") {
			t.Fatalf("an answer to another challenge: %d %s", refused.status, refused.body)
		}
	}
	for _, path := range []string{"/auth/sign-in-passkeys", "/auth/passkey-challenges"} {
		if braked := send(path, wrong); !braked.failed(t, http.StatusTooManyRequests, "rate_limited") || braked.header.Get("Retry-After") == "" {
			t.Errorf("%s after two failures: %d %s, Retry-After %q", path, braked.status, braked.body, braked.header.Get("Retry-After"))
		}
	}
	// The two refused answers and the braked one; asking for a challenge is no sign-in.
	families, err := registry.Gather()
	if err != nil {
		t.Fatal(err)
	}
	var counted float64
	for _, family := range families {
		if family.GetName() == "nacho_sign_in_failures_total" {
			counted = family.GetMetric()[0].GetCounter().GetValue()
		}
	}
	if counted != 3 {
		t.Errorf("%v refused sign-ins counted, want 3", counted)
	}
}
