package auth_test

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
)

// provider is an identity provider of the built-in sign-in: its discovery document leaves out the end of session,
// and its token endpoint answers with a signed ID token and, if refresh is set, a refresh token.
type provider struct {
	*httptest.Server
	signer  signer
	issuer  string
	claims  map[string]any
	refresh bool
	// noIDToken leaves the ID token out of the token endpoint's answer.
	noIDToken bool
}

func newProvider(t *testing.T, path string, documentIssuer func(url string) string) *provider {
	t.Helper()
	fake := &provider{signer: newSigner(t, "provider-key")}
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+path+"/.well-known/openid-configuration", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{
			"issuer": "`+documentIssuer(fake.URL+path)+`",
			"authorization_endpoint": "`+fake.URL+`/auth",
			"token_endpoint": "`+fake.URL+`/token",
			"jwks_uri": "`+fake.URL+`/keys"
		}`)
	})
	mux.HandleFunc("GET /keys", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, fake.signer.keySet())
	})
	mux.HandleFunc("POST /token", func(w http.ResponseWriter, _ *http.Request) {
		body := `{"access_token":"access","token_type":"Bearer","expires_in":300`
		if !fake.noIDToken {
			body += `,"id_token":"` + fake.signer.sign(t, fake.claims) + `"`
		}
		if fake.refresh {
			body += `,"refresh_token":"refresh"`
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, body+"}")
	})
	fake.Server = httptest.NewServer(mux)
	fake.issuer = fake.URL + path
	t.Cleanup(fake.Close)
	return fake
}

func idClaims(issuer string) map[string]any {
	now := time.Now()
	return map[string]any{
		"iss": issuer, "aud": "nacho", "sub": "subject-1", "nonce": "nonce", "iat": now.Unix(), "exp": now.Add(time.Minute).Unix(),
		"email": "ada@example.com", "email_verified": true, "name": "Ada", "nacho_roles": []string{"platform-admin"},
	}
}

// A provider that only signs in needs no end of session and gives no refresh token; its claims make nobody a platform
// admin. One that follows the session needs both.
func TestAProviderThatOnlySignsInNeedsNoEndOfSession(t *testing.T) {
	fake := newProvider(t, "", func(url string) string { return url })
	fake.claims = idClaims(fake.issuer)
	signInOnly := auth.NewProviderOIDC(fake.issuer, "nacho", "secret", "https://app.nacho.example/auth/callback/company", auth.ProviderOptions{})
	tokens, err := signInOnly.Exchange(context.Background(), "code", "verifier", "nonce")
	if err != nil {
		t.Fatalf("Exchange: %v", err)
	}
	if tokens.Subject != "subject-1" || tokens.Email != "ada@example.com" || !tokens.EmailVerified || tokens.RefreshToken != "" {
		t.Errorf("tokens: %+v", tokens)
	}
	if tokens.PlatformAdmin != nil || tokens.IdentityProvider != "" {
		t.Errorf("a provider's claims count for roles: %+v", tokens)
	}
	if err := signInOnly.Logout(context.Background(), "refresh"); err != nil {
		t.Errorf("Logout without an end of session: %v", err)
	}

	following := auth.NewProviderOIDC(fake.issuer, "nacho", "secret", "https://app.nacho.example/auth/callback/company", auth.ProviderOptions{FollowSession: true})
	if _, err := following.AuthCodeURL(context.Background(), auth.AuthRequest{State: "s", Nonce: "n", Verifier: "v"}); err == nil || !strings.Contains(err.Error(), "end_session_endpoint") {
		t.Errorf("a provider that follows the session without an end of session: %v", err)
	}
}

// Microsoft's issuer differs per tenant: under the alias common the document names a placeholder, and each token's
// issuer must be that of its own tenant.
func TestMicrosoftTokensCarryTheIssuerOfTheirTenant(t *testing.T) {
	fake := newProvider(t, "/common/v2.0", func(string) string { return "https://login.microsoftonline.com/{tenantid}/v2.0" })
	idp := auth.NewProviderOIDC(fake.issuer, "nacho", "secret", "https://app.nacho.example/auth/callback/microsoft", auth.ProviderOptions{Microsoft: true})
	for name, tc := range map[string]struct {
		iss, tid string
		ok       bool
	}{
		"its own tenant":  {iss: "https://login.microsoftonline.com/2f4a7c1e-0d3b-4c5a-9e6f-1a2b3c4d5e6f/v2.0", tid: "2f4a7c1e-0d3b-4c5a-9e6f-1a2b3c4d5e6f", ok: true},
		"another tenant":  {iss: "https://login.microsoftonline.com/8b9c0d1e-2f3a-4b5c-6d7e-8f9a0b1c2d3e/v2.0", tid: "2f4a7c1e-0d3b-4c5a-9e6f-1a2b3c4d5e6f"},
		"no tenant":       {iss: "https://login.microsoftonline.com/2f4a7c1e-0d3b-4c5a-9e6f-1a2b3c4d5e6f/v2.0"},
		"somebody else's": {iss: "https://sso.example.com", tid: "2f4a7c1e-0d3b-4c5a-9e6f-1a2b3c4d5e6f"},
		"the placeholder": {iss: "https://login.microsoftonline.com/{tenantid}/v2.0", tid: "{tenantid}"},
	} {
		t.Run(name, func(t *testing.T) {
			fake.claims = idClaims(tc.iss)
			if tc.tid != "" {
				fake.claims["tid"] = tc.tid
			}
			_, err := idp.Exchange(context.Background(), "code", "verifier", "nonce")
			if (err == nil) != tc.ok {
				t.Errorf("Exchange: %v, want ok %v", err, tc.ok)
			}
		})
	}
}

// A sign-in at a provider takes only an ID token that belongs to it: one with the nonce of another sign-in, or an answer
// without an ID token, signs nobody in (review of #164).
func TestATokenThatDoesNotFitTheSignInSignsNobodyIn(t *testing.T) {
	fake := newProvider(t, "", func(url string) string { return url })
	idp := auth.NewProviderOIDC(fake.issuer, "nacho", "secret", "https://app.nacho.example/auth/callback/company", auth.ProviderOptions{})
	fake.claims = idClaims(fake.issuer)
	if _, err := idp.Exchange(context.Background(), "code", "verifier", "nonce"); err != nil {
		t.Fatalf("the token of this sign-in: %v", err)
	}
	if _, err := idp.Exchange(context.Background(), "code", "verifier", "the nonce of another sign-in"); err == nil || !strings.Contains(err.Error(), "nonce") {
		t.Errorf("a token with another nonce: %v", err)
	}
	fake.noIDToken = true
	if _, err := idp.Exchange(context.Background(), "code", "verifier", "nonce"); err == nil || !strings.Contains(err.Error(), "id token") {
		t.Errorf("an answer without an ID token: %v", err)
	}
}

// A Microsoft provider set to one tenant by its ID takes only tokens of that tenant: go-oidc's check of the issuer is
// off for Microsoft, so this is the only guard of an installation restricted to its organization (review of #164).
func TestAMicrosoftProviderOfOneTenantRefusesAnother(t *testing.T) {
	const own, other = "2f4a7c1e-0d3b-4c5a-9e6f-1a2b3c4d5e6f", "8b9c0d1e-2f3a-4b5c-6d7e-8f9a0b1c2d3e"
	fake := newProvider(t, "/"+own+"/v2.0", func(string) string { return "https://login.microsoftonline.com/" + own + "/v2.0" })
	idp := auth.NewProviderOIDC(fake.issuer, "nacho", "secret", "https://app.nacho.example/auth/callback/microsoft", auth.ProviderOptions{Microsoft: true})
	for tenant, ok := range map[string]bool{own: true, strings.ToUpper(own): true, other: false} {
		fake.claims = idClaims("https://login.microsoftonline.com/" + tenant + "/v2.0")
		fake.claims["tid"] = tenant
		if _, err := idp.Exchange(context.Background(), "code", "verifier", "nonce"); (err == nil) != ok {
			t.Errorf("a token of the tenant %s: %v, want ok %v", tenant, err, ok)
		}
	}
}
