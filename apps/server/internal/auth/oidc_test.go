package auth_test

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
)

// keycloak answers the three requests OIDC sends over the back channel.
type keycloak struct {
	*httptest.Server
	discoveries atomic.Int32
	// discovered gets a value for every discovery that has arrived.
	discovered chan struct{}
	// hold keeps a discovery waiting until release is called; nil answers at once.
	hold    chan struct{}
	release func()
	// forms are the bodies the token endpoint and the end of session received.
	forms chan url.Values
	// keys is the key set the provider publishes; a test that verifies signatures sets it before its first
	// request.
	keys string
	// token is the answer of the token endpoint; a test that needs the address of the provider in it sets it
	// before its first request.
	token answer
}

type answer struct {
	status int
	body   string
}

// newKeycloak starts a provider whose token endpoint and end of session give the answers passed in. With
// holdDiscovery the discovery waits for release.
func newKeycloak(t *testing.T, token, endSession answer, holdDiscovery bool) *keycloak {
	t.Helper()
	fake := &keycloak{discovered: make(chan struct{}, 16), forms: make(chan url.Values, 16), release: func() {}, token: token}
	if holdDiscovery {
		fake.hold = make(chan struct{})
		fake.release = sync.OnceFunc(func() { close(fake.hold) })
	}
	reply := func(a answer) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if err := r.ParseForm(); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			fake.forms <- r.PostForm
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(a.status)
			_, _ = io.WriteString(w, a.body)
		}
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		fake.discoveries.Add(1)
		fake.discovered <- struct{}{}
		if fake.hold != nil {
			select {
			case <-fake.hold:
			case <-r.Context().Done():
				return
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{
			"issuer": "`+fake.URL+`",
			"authorization_endpoint": "`+fake.URL+`/auth",
			"token_endpoint": "`+fake.URL+`/token",
			"jwks_uri": "`+fake.URL+`/keys",
			"end_session_endpoint": "`+fake.URL+`/logout"
		}`)
	})
	mux.HandleFunc("GET /keys", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, fake.keys)
	})
	mux.HandleFunc("POST /token", func(w http.ResponseWriter, r *http.Request) { reply(fake.token)(w, r) })
	mux.HandleFunc("POST /logout", reply(endSession))
	fake.Server = httptest.NewServer(mux)
	// Close waits for running requests, so a discovery still held has to go first.
	t.Cleanup(func() {
		fake.release()
		fake.Close()
	})
	return fake
}

func (k *keycloak) client() *auth.OIDC {
	return auth.NewOIDC(k.URL, "nacho", "client-secret", "https://app.nacho.example/auth/callback")
}

// Keycloak may take long over the first request after a start. Everyone who arrives meanwhile waits for
// the same discovery, and nobody longer than their own request allows: one slow answer must not queue up
// every sign-in and every renewal behind it.
func TestDiscoveryIsSharedAndWaitsNoLongerThanTheCaller(t *testing.T) {
	fake := newKeycloak(t, answer{}, answer{}, true)
	idp := fake.client()

	const callers = 3
	results := make(chan error, callers)
	for range callers {
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
			defer cancel()
			_, err := idp.AuthCodeURL(ctx, auth.AuthRequest{State: "state", Nonce: "nonce", Verifier: "verifier"})
			results <- err
		}()
	}
	for range callers {
		select {
		case err := <-results:
			if !errors.Is(err, context.DeadlineExceeded) {
				t.Errorf("error = %v, want the deadline of the caller", err)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("a caller waited for the provider past its own deadline")
		}
	}
	select {
	case <-fake.discovered:
	case <-time.After(5 * time.Second):
		t.Fatal("the provider was never asked")
	}
	if got := fake.discoveries.Load(); got != 1 {
		t.Errorf("%d discoveries for %d callers that arrived together, want 1", got, callers)
	}

	// The discovery nobody waits for any more still finishes, and its answer is kept: whoever comes next
	// gets it without asking the provider again.
	fake.release()
	for range 2 {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		target, err := idp.AuthCodeURL(ctx, auth.AuthRequest{State: "state", Nonce: "nonce", Verifier: "verifier"})
		cancel()
		if err != nil {
			t.Fatalf("sign-in after the provider answered: %v", err)
		}
		if !strings.HasPrefix(target, fake.URL+"/auth?") {
			t.Errorf("sign-in address = %q, want the authorization endpoint of the provider", target)
		}
	}
	if got := fake.discoveries.Load(); got != 1 {
		t.Errorf("%d discoveries after the provider answered the first, want 1", got)
	}
}

// worker repeats the job that ends a session at Keycloak until Logout returns no error. A refresh token
// Keycloak no longer knows means that session is over, so the job is done; every other refusal is not.
func TestLogoutTellsAnEndedSessionFromARefusal(t *testing.T) {
	cases := map[string]struct {
		answer  answer
		wantErr bool
	}{
		"ended now":         {answer{http.StatusNoContent, ""}, false},
		"ended before":      {answer{http.StatusBadRequest, `{"error":"invalid_grant","error_description":"Invalid refresh token"}`}, false},
		"request refused":   {answer{http.StatusBadRequest, `{"error":"invalid_request"}`}, true},
		"refusal, no body":  {answer{http.StatusBadRequest, ""}, true},
		"client refused":    {answer{http.StatusUnauthorized, `{"error":"invalid_grant"}`}, true},
		"provider failed":   {answer{http.StatusInternalServerError, ""}, true},
		"provider overload": {answer{http.StatusServiceUnavailable, `{"error":"invalid_grant"}`}, true},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			fake := newKeycloak(t, answer{}, tc.answer, false)

			err := fake.client().Logout(context.Background(), "refresh-token")
			if (err != nil) != tc.wantErr {
				t.Fatalf("error = %v, want an error: %t", err, tc.wantErr)
			}
			form := <-fake.forms
			if form.Get("refresh_token") != "refresh-token" || form.Get("client_id") != "nacho" || form.Get("client_secret") != "client-secret" {
				t.Errorf("end of session was asked with the fields %v", fieldNames(form))
			}
		})
	}
}

// A session ends here only when Keycloak says its refresh token is no longer good. An answer that says
// nothing about the session keeps it, so that an outage of Keycloak signs nobody out.
func TestRefreshTellsAnEndedSessionFromAnOutage(t *testing.T) {
	t.Run("ended", func(t *testing.T) {
		fake := newKeycloak(t, answer{http.StatusBadRequest, `{"error":"invalid_grant"}`}, answer{}, false)
		if _, err := fake.client().Refresh(context.Background(), "refresh-token"); !errors.Is(err, auth.ErrSessionEnded) {
			t.Fatalf("error = %v, want ErrSessionEnded", err)
		}
	})
	for name, refusal := range map[string]answer{
		"provider failed": {http.StatusInternalServerError, ""},
		"client refused":  {http.StatusUnauthorized, `{"error":"invalid_client"}`},
	} {
		t.Run(name, func(t *testing.T) {
			fake := newKeycloak(t, refusal, answer{}, false)
			_, err := fake.client().Refresh(context.Background(), "refresh-token")
			if err == nil || errors.Is(err, auth.ErrSessionEnded) {
				t.Fatalf("error = %v, want one that keeps the session", err)
			}
		})
	}
	t.Run("renewed", func(t *testing.T) {
		fake := newKeycloak(t, answer{http.StatusOK, `{
			"access_token": "access", "token_type": "Bearer", "expires_in": 300,
			"refresh_token": "next", "refresh_expires_in": 1800
		}`}, answer{}, false)

		before := time.Now()
		tokens, err := fake.client().Refresh(context.Background(), "refresh-token")
		if err != nil {
			t.Fatal(err)
		}
		if tokens.RefreshToken != "next" {
			t.Error("the refresh token of the answer was not taken over")
		}
		if got := tokens.AccessExpiry.Sub(before).Round(time.Minute); got != 5*time.Minute {
			t.Errorf("access token runs for %s, want 5m", got)
		}
		if got := tokens.RefreshExpiry.Sub(before).Round(time.Minute); got != 30*time.Minute {
			t.Errorf("refresh token runs for %s, want 30m", got)
		}
		if form := <-fake.forms; form.Get("grant_type") != "refresh_token" || form.Get("refresh_token") != "refresh-token" {
			t.Errorf("token endpoint was asked with the fields %v", fieldNames(form))
		}
		if tokens.PlatformAdmin != nil {
			t.Errorf("an answer without an ID token says the person is platform admin: %t", *tokens.PlatformAdmin)
		}
	})
}

// The realm puts the realm role of platform admins, and no other, into the ID token as a list; without the
// role the claim is missing.
func TestIDTokenSaysWhetherThePersonIsAPlatformAdmin(t *testing.T) {
	for name, tc := range map[string]struct {
		roles any
		want  bool
	}{
		"the role":             {[]string{"platform-admin"}, true},
		"the role among more":  {[]string{"other", "platform-admin"}, true},
		"another role":         {[]string{"platform-admins"}, false},
		"an empty list":        {[]string{}, false},
		"no claim":             {nil, false},
		"a client role's name": {[]string{"nacho-web:platform-admin"}, false},
	} {
		t.Run(name, func(t *testing.T) {
			fake := newKeycloak(t, answer{}, answer{}, false)
			key := newSigner(t, "realm-key")
			fake.keys = key.keySet()
			claims := map[string]any{
				"iss": fake.URL, "aud": "nacho", "sub": "kc-ada", "sid": "session-1",
				"iat": time.Now().Unix(), "exp": time.Now().Add(5 * time.Minute).Unix(),
				"email": "ada@example.com", "email_verified": true,
			}
			if tc.roles != nil {
				claims["nacho_roles"] = tc.roles
			}
			fake.token = answer{http.StatusOK, `{
				"access_token": "access", "token_type": "Bearer", "expires_in": 300,
				"refresh_token": "next", "refresh_expires_in": 1800, "id_token": "` + key.sign(t, claims) + `"
			}`}

			tokens, err := fake.client().Refresh(context.Background(), "refresh-token")
			if err != nil {
				t.Fatal(err)
			}
			if tokens.PlatformAdmin == nil || *tokens.PlatformAdmin != tc.want {
				t.Errorf("PlatformAdmin = %v, want %t", tokens.PlatformAdmin, tc.want)
			}
		})
	}
}

// fieldNames lists what a form carried without its values, which are credentials.
func fieldNames(form url.Values) []string {
	names := make([]string, 0, len(form))
	for name := range form {
		names = append(names, name)
	}
	return names
}
