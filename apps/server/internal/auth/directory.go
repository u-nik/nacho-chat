package auth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// Directory is the part of the admin API of Keycloak the application uses (docs/specification.md 5.3): the
// address a person has now, and removing a person for good. Only worker holds it.
type Directory interface {
	// User returns what Keycloak knows of the person now; ErrUnknownUser if it no longer knows them.
	User(ctx context.Context, keycloakID string) (DirectoryUser, error)
	// DeleteUser removes the person with their password, second factors and sessions. One that is gone
	// already is no error: the job that calls it runs again after an interruption.
	DeleteUser(ctx context.Context, keycloakID string) error
}

// DirectoryUser is what the application takes from Keycloak about a person.
type DirectoryUser struct {
	Email         string
	EmailVerified bool
}

// ErrUnknownUser means Keycloak knows no user with this ID.
var ErrUnknownUser = errors.New("auth: keycloak does not know the user")

const (
	// directoryTimeout bounds one call; the jobs that make it try again later.
	directoryTimeout = 10 * time.Second
	// tokenMargin is how long before its end a token of the client is no longer used.
	tokenMargin = 30 * time.Second
	// maxDirectoryBody bounds what is read of an answer: a user is a few kilobytes.
	maxDirectoryBody = 1 << 20
)

// KeycloakDirectory speaks to the admin API of the realm with a client of its own, which may view and
// manage users and nothing else (client credentials, templates/keycloak-realm.yaml). It reaches Keycloak
// inside the cluster: the ingress does not lead to the admin API.
type KeycloakDirectory struct {
	base         string
	realm        string
	clientID     string
	clientSecret string
	client       *http.Client
	now          func() time.Time

	mu     sync.Mutex
	token  string
	expiry time.Time
}

// NewKeycloakDirectory builds the client. base is scheme and host of Keycloak, with the path prefix it may be
// served under, such as http://nacho-keycloak:8080 or http://keycloak.sso:8080/auth; realm is the realm of the
// application.
func NewKeycloakDirectory(base *url.URL, realm, clientID, clientSecret string) *KeycloakDirectory {
	return &KeycloakDirectory{
		base:         strings.TrimSuffix(base.String(), "/"),
		realm:        realm,
		clientID:     clientID,
		clientSecret: clientSecret,
		client:       &http.Client{Timeout: directoryTimeout},
		now:          time.Now,
	}
}

func (d *KeycloakDirectory) User(ctx context.Context, keycloakID string) (DirectoryUser, error) {
	response, err := d.call(ctx, http.MethodGet, keycloakID)
	if err != nil {
		return DirectoryUser{}, err
	}
	defer func() { _ = response.Body.Close() }()
	switch response.StatusCode {
	case http.StatusOK:
	case http.StatusNotFound:
		return DirectoryUser{}, ErrUnknownUser
	default:
		return DirectoryUser{}, fmt.Errorf("keycloak: read user: status %d", response.StatusCode)
	}
	var user struct {
		Email         string `json:"email"`
		EmailVerified bool   `json:"emailVerified"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, maxDirectoryBody)).Decode(&user); err != nil {
		return DirectoryUser{}, fmt.Errorf("keycloak: read user: %w", err)
	}
	return DirectoryUser(user), nil
}

func (d *KeycloakDirectory) DeleteUser(ctx context.Context, keycloakID string) error {
	response, err := d.call(ctx, http.MethodDelete, keycloakID)
	if err != nil {
		return err
	}
	defer func() { _ = response.Body.Close() }()
	switch response.StatusCode {
	case http.StatusNoContent, http.StatusNotFound:
		return nil
	default:
		return fmt.Errorf("keycloak: delete user: status %d", response.StatusCode)
	}
}

// call sends a request about one user. A token Keycloak no longer takes, after a restart or a new secret,
// is fetched anew once.
func (d *KeycloakDirectory) call(ctx context.Context, method, keycloakID string) (*http.Response, error) {
	address := d.base + "/admin/realms/" + url.PathEscape(d.realm) + "/users/" + url.PathEscape(keycloakID)
	for attempt := 0; ; attempt++ {
		token, err := d.accessToken(ctx)
		if err != nil {
			return nil, err
		}
		request, err := http.NewRequestWithContext(ctx, method, address, nil)
		if err != nil {
			return nil, fmt.Errorf("keycloak: %w", err)
		}
		request.Header.Set("Authorization", "Bearer "+token)
		response, err := d.client.Do(request)
		if err != nil {
			return nil, fmt.Errorf("keycloak: %s user: %w", strings.ToLower(method), err)
		}
		if response.StatusCode != http.StatusUnauthorized || attempt > 0 {
			return response, nil
		}
		_ = response.Body.Close()
		d.forget(token)
	}
}

// accessToken returns a token of the client, from the cache while it lasts.
func (d *KeycloakDirectory) accessToken(ctx context.Context) (string, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.token != "" && d.now().Before(d.expiry) {
		return d.token, nil
	}
	form := url.Values{
		"grant_type":    {"client_credentials"},
		"client_id":     {d.clientID},
		"client_secret": {d.clientSecret},
	}
	address := d.base + "/realms/" + url.PathEscape(d.realm) + "/protocol/openid-connect/token"
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, address, strings.NewReader(form.Encode()))
	if err != nil {
		return "", fmt.Errorf("keycloak: %w", err)
	}
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	response, err := d.client.Do(request)
	if err != nil {
		return "", fmt.Errorf("keycloak: token of the admin client: %w", err)
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode != http.StatusOK {
		// The body may name the client; the status says enough.
		return "", fmt.Errorf("keycloak: token of the admin client: status %d", response.StatusCode)
	}
	var answer struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int    `json:"expires_in"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, maxDirectoryBody)).Decode(&answer); err != nil {
		return "", fmt.Errorf("keycloak: token of the admin client: %w", err)
	}
	if answer.AccessToken == "" {
		return "", errors.New("keycloak: token of the admin client: no access token")
	}
	d.token = answer.AccessToken
	d.expiry = d.now().Add(time.Duration(answer.ExpiresIn)*time.Second - tokenMargin)
	return d.token, nil
}

// forget drops a token Keycloak refused, unless another call has fetched a new one meanwhile.
func (d *KeycloakDirectory) forget(token string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.token == token {
		d.token = ""
	}
}
