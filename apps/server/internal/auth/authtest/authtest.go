// Package authtest provides an identity provider for tests: it answers what the test tells it to and
// records what the application asked for. Only tests import it.
package authtest

import (
	"context"
	"errors"
	"net/url"
	"sync"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
)

// IdentityProvider stands in for Keycloak. The zero value signs nobody in; set the fields a test needs.
type IdentityProvider struct {
	mu sync.Mutex

	// AuthURL is where AuthCodeURL sends the browser.
	AuthURL string
	// Codes maps an authorization code to the answer of Exchange.
	Codes map[string]auth.Tokens
	// OnRefresh answers Refresh; without it every refresh token has ended.
	OnRefresh func(refreshToken string) (auth.Tokens, error)
	// Fail makes every call fail the way an unreachable provider does.
	Fail bool
	// Hang makes Refresh wait until its caller gives up, the way a provider does that accepts the
	// connection and never answers.
	Hang bool

	// LogoutTokens maps a logout token to what it says; any other token is refused.
	LogoutTokens map[string]auth.LogoutToken

	refreshed []string
	loggedOut []string
	lastAuth  auth.AuthRequest
}

var errUnreachable = errors.New("authtest: identity provider is unreachable")

func (p *IdentityProvider) AuthCodeURL(_ context.Context, request auth.AuthRequest) (string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.Fail {
		return "", errUnreachable
	}
	p.lastAuth = request
	query := url.Values{"state": {request.State}}
	if request.Register {
		query.Set("prompt", "create")
	}
	if request.LoginHint != "" {
		query.Set("login_hint", request.LoginHint)
	}
	return p.AuthURL + "?" + query.Encode(), nil
}

func (p *IdentityProvider) VerifyLogoutToken(_ context.Context, raw string) (auth.LogoutToken, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.Fail {
		return auth.LogoutToken{}, errUnreachable
	}
	token, ok := p.LogoutTokens[raw]
	if !ok {
		return auth.LogoutToken{}, errors.New("authtest: logout token is not one of the provider")
	}
	return token, nil
}

func (p *IdentityProvider) Exchange(_ context.Context, code, verifier, nonce string) (auth.Tokens, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.Fail {
		return auth.Tokens{}, errUnreachable
	}
	tokens, ok := p.Codes[code]
	if !ok || verifier != p.lastAuth.Verifier || nonce != p.lastAuth.Nonce {
		return auth.Tokens{}, errors.New("authtest: code, verifier or nonce does not match the sign-in")
	}
	return tokens, nil
}

func (p *IdentityProvider) Refresh(ctx context.Context, refreshToken string) (auth.Tokens, error) {
	p.mu.Lock()
	hang := p.Hang
	p.mu.Unlock()
	if hang {
		<-ctx.Done()
	}

	p.mu.Lock()
	defer p.mu.Unlock()
	p.refreshed = append(p.refreshed, refreshToken)
	if hang {
		return auth.Tokens{}, ctx.Err()
	}
	if p.Fail {
		return auth.Tokens{}, errUnreachable
	}
	if p.OnRefresh == nil {
		return auth.Tokens{}, auth.ErrSessionEnded
	}
	return p.OnRefresh(refreshToken)
}

func (p *IdentityProvider) Logout(_ context.Context, refreshToken string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.Fail {
		return errUnreachable
	}
	p.loggedOut = append(p.loggedOut, refreshToken)
	return nil
}

// SetFail switches Fail. Unlike the field it may be called while requests or jobs run.
func (p *IdentityProvider) SetFail(fail bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.Fail = fail
}

// SetOnRefresh replaces OnRefresh. Unlike the field it may be called while requests or jobs run.
func (p *IdentityProvider) SetOnRefresh(answer func(refreshToken string) (auth.Tokens, error)) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.OnRefresh = answer
}

// AddCode makes Exchange answer code with tokens. Unlike the fields it may be called while requests run.
func (p *IdentityProvider) AddCode(code string, tokens auth.Tokens) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.Codes == nil {
		p.Codes = map[string]auth.Tokens{}
	}
	p.Codes[code] = tokens
}

// LastAuth returns the most recent sign-in the application started.
func (p *IdentityProvider) LastAuth() auth.AuthRequest {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.lastAuth
}

// Refreshed lists the refresh tokens the application presented, in order.
func (p *IdentityProvider) Refreshed() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]string(nil), p.refreshed...)
}

// LoggedOut lists the refresh tokens whose sessions the application ended at the provider.
func (p *IdentityProvider) LoggedOut() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]string(nil), p.loggedOut...)
}

// Tokens returns an answer as Keycloak gives it for a verified account that is no platform admin.
func Tokens(subject, email, refreshToken string) auth.Tokens {
	now := time.Now()
	platformAdmin := false
	return auth.Tokens{
		Subject:       subject,
		Email:         email,
		EmailVerified: true,
		PlatformAdmin: &platformAdmin,
		RefreshToken:  refreshToken,
		AccessExpiry:  now.Add(5 * time.Minute),
		RefreshExpiry: now.Add(30 * 24 * time.Hour),
	}
}

// Directory stands in for the admin API of Keycloak: the users it knows by their ID, which were deleted,
// and a switch for Keycloak not answering.
type Directory struct {
	mu      sync.Mutex
	users   map[string]auth.DirectoryUser
	deleted []string
	fail    bool
}

func NewDirectory() *Directory {
	return &Directory{users: map[string]auth.DirectoryUser{}}
}

func (d *Directory) User(_ context.Context, keycloakID string) (auth.DirectoryUser, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.fail {
		return auth.DirectoryUser{}, errUnreachable
	}
	user, ok := d.users[keycloakID]
	if !ok {
		return auth.DirectoryUser{}, auth.ErrUnknownUser
	}
	return user, nil
}

func (d *Directory) DeleteUser(_ context.Context, keycloakID string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.fail {
		return errUnreachable
	}
	delete(d.users, keycloakID)
	d.deleted = append(d.deleted, keycloakID)
	return nil
}

// SetUser puts a user in place or changes what Keycloak knows of them.
func (d *Directory) SetUser(keycloakID string, user auth.DirectoryUser) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.users[keycloakID] = user
}

// SetFail makes every call fail the way an unreachable Keycloak does.
func (d *Directory) SetFail(fail bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.fail = fail
}

// Deleted returns the IDs of the users deleted so far, in order.
func (d *Directory) Deleted() []string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]string(nil), d.deleted...)
}
