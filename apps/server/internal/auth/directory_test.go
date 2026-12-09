package auth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"testing"
)

// fakeKeycloak answers the token endpoint and the admin API of one realm as far as the directory uses them.
type fakeKeycloak struct {
	mu     sync.Mutex
	users  map[string]DirectoryUser
	tokens int
	// valid is the token the admin API takes; an empty one takes the last issued.
	valid string
	calls []string
}

func (k *fakeKeycloak) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if r.URL.Path == "/realms/nacho/protocol/openid-connect/token" {
		if r.Method != http.MethodPost || r.FormValue("grant_type") != "client_credentials" ||
			r.FormValue("client_id") != "nacho-worker" || r.FormValue("client_secret") != "worker-secret" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		k.tokens++
		k.valid = fmt.Sprintf("token-%d", k.tokens)
		_ = json.NewEncoder(w).Encode(map[string]any{"access_token": k.valid, "expires_in": 300})
		return
	}
	k.calls = append(k.calls, r.Method+" "+r.URL.EscapedPath())
	if r.Header.Get("Authorization") != "Bearer "+k.valid {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	const prefix = "/admin/realms/nacho/users/"
	id, ok := cut(r.URL.Path, prefix)
	user, known := k.users[id]
	switch {
	case !ok:
		w.WriteHeader(http.StatusNotFound)
	case !known:
		w.WriteHeader(http.StatusNotFound)
	case r.Method == http.MethodGet:
		_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "email": user.Email, "emailVerified": user.EmailVerified})
	case r.Method == http.MethodDelete:
		delete(k.users, id)
		w.WriteHeader(http.StatusNoContent)
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

func cut(path, prefix string) (string, bool) {
	if len(path) <= len(prefix) || path[:len(prefix)] != prefix {
		return "", false
	}
	return path[len(prefix):], true
}

func newDirectory(t *testing.T, keycloak *fakeKeycloak) *KeycloakDirectory {
	t.Helper()
	server := httptest.NewServer(keycloak)
	t.Cleanup(server.Close)
	base, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	return NewKeycloakDirectory(base, "nacho", "nacho-worker", "worker-secret")
}

func TestTheDirectoryReadsAndDeletesUsersWithOneTokenWhileItLasts(t *testing.T) {
	keycloak := &fakeKeycloak{users: map[string]DirectoryUser{"kc-ada": {Email: "ada@example.com", EmailVerified: true}}}
	directory := newDirectory(t, keycloak)
	ctx := context.Background()

	user, err := directory.User(ctx, "kc-ada")
	if err != nil || user != (DirectoryUser{Email: "ada@example.com", EmailVerified: true}) {
		t.Fatalf("User = %+v, %v", user, err)
	}
	if err := directory.DeleteUser(ctx, "kc-ada"); err != nil {
		t.Fatalf("DeleteUser: %v", err)
	}
	// Gone already is no error for deleting, and a clear answer for reading.
	if err := directory.DeleteUser(ctx, "kc-ada"); err != nil {
		t.Errorf("DeleteUser of a user that is gone: %v", err)
	}
	if _, err := directory.User(ctx, "kc-ada"); !errors.Is(err, ErrUnknownUser) {
		t.Errorf("User of a user that is gone: %v, want ErrUnknownUser", err)
	}
	if keycloak.tokens != 1 {
		t.Errorf("%d tokens fetched for four calls, want one", keycloak.tokens)
	}
}

// An existing Keycloak may be served under a path prefix (docs/specification.md 5.3): token endpoint and admin
// API lie below it.
func TestTheDirectoryReachesAKeycloakUnderAPathPrefix(t *testing.T) {
	keycloak := &fakeKeycloak{users: map[string]DirectoryUser{"kc-ada": {Email: "ada@example.com"}}}
	server := httptest.NewServer(http.StripPrefix("/auth", keycloak))
	t.Cleanup(server.Close)
	base, err := url.Parse(server.URL + "/auth")
	if err != nil {
		t.Fatal(err)
	}
	directory := NewKeycloakDirectory(base, "nacho", "nacho-worker", "worker-secret")
	if user, err := directory.User(context.Background(), "kc-ada"); err != nil || user.Email != "ada@example.com" {
		t.Fatalf("User = %+v, %v", user, err)
	}
	if err := directory.DeleteUser(context.Background(), "kc-ada"); err != nil || keycloak.tokens != 1 {
		t.Errorf("DeleteUser: %v, %d tokens", err, keycloak.tokens)
	}
}

func TestTheDirectoryFetchesANewTokenOnceWhenKeycloakRefusesTheOld(t *testing.T) {
	keycloak := &fakeKeycloak{users: map[string]DirectoryUser{"kc-ada": {Email: "ada@example.com"}}}
	directory := newDirectory(t, keycloak)
	ctx := context.Background()
	if _, err := directory.User(ctx, "kc-ada"); err != nil {
		t.Fatal(err)
	}
	// Keycloak restarted: the cached token is worthless.
	keycloak.mu.Lock()
	keycloak.valid, keycloak.tokens = "after-restart", 0
	keycloak.mu.Unlock()
	if _, err := directory.User(ctx, "kc-ada"); err != nil {
		t.Fatalf("User after Keycloak refused the token: %v", err)
	}
	if keycloak.tokens != 1 {
		t.Errorf("%d new tokens, want one", keycloak.tokens)
	}
}

func TestTheDirectoryEscapesTheIDOfAUser(t *testing.T) {
	keycloak := &fakeKeycloak{users: map[string]DirectoryUser{}}
	directory := newDirectory(t, keycloak)
	if _, err := directory.User(context.Background(), "../../roles"); !errors.Is(err, ErrUnknownUser) {
		t.Fatalf("User: %v, want ErrUnknownUser", err)
	}
	if want := "GET /admin/realms/nacho/users/..%2F..%2Froles"; len(keycloak.calls) != 1 || keycloak.calls[0] != want {
		t.Errorf("calls = %v, want [%s]", keycloak.calls, want)
	}
}

func TestTheDirectorySaysWhenItsClientIsRefused(t *testing.T) {
	keycloak := &fakeKeycloak{users: map[string]DirectoryUser{}}
	server := httptest.NewServer(keycloak)
	t.Cleanup(server.Close)
	base, _ := url.Parse(server.URL)
	directory := NewKeycloakDirectory(base, "nacho", "nacho-worker", "wrong")
	err := directory.DeleteUser(context.Background(), "kc-ada")
	if err == nil || errors.Is(err, ErrUnknownUser) {
		t.Fatalf("DeleteUser with a wrong secret: %v", err)
	}
	if want := "keycloak: token of the admin client: status 401"; err.Error() != want {
		t.Errorf("error = %q, want %q: the secret stays out of it", err, want)
	}
}
