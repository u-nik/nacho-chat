package auth

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/google/uuid"
	"golang.org/x/oauth2"
	"golang.org/x/sync/singleflight"
)

// ErrSessionEnded means the identity provider no longer accepts the refresh token: the person signed out
// there, an admin ended the session, or it ran out.
var ErrSessionEnded = errors.New("auth: session ended at the identity provider")

// Tokens is what the application keeps from an answer of the identity provider. Access and ID token are
// used once and dropped.
type Tokens struct {
	Subject       string
	Email         string
	EmailVerified bool
	// Name is what Keycloak knows as the name of the person: set after a sign-in through Google or
	// Microsoft, empty for somebody who registered with an e-mail address.
	Name string
	// IdentityProvider is the alias of the provider Keycloak handed the sign-in to; empty for a sign-in
	// with a password.
	IdentityProvider string
	// SessionID names the session at Keycloak (claim sid). Keycloak refers to it when it ends the session.
	SessionID string
	// PlatformAdmin says whether the person has the realm role PlatformAdminRole. It is nil when the answer
	// carried no ID token: then it says nothing about the role.
	PlatformAdmin *bool
	RefreshToken  string
	AccessExpiry  time.Time
	RefreshExpiry time.Time
}

// PlatformAdminRole is the realm role of platform admins (docs/specification.md 5.4). The realm puts it, and
// no other realm role, into the ID token of the application as the claim nacho_roles, a list that is missing
// for whoever has no such role (.infra/templates/keycloak-realm.yaml).
const PlatformAdminRole = "platform-admin"

// AuthRequest is one sign-in on its way to Keycloak.
type AuthRequest struct {
	State    string
	Nonce    string
	Verifier string
	// Register opens the registration form instead of the sign-in form.
	Register bool
	// LoginHint presets the e-mail address of the form.
	LoginHint string
}

// LogoutToken is what Keycloak says when it ends sessions on its own: the session, or without one every
// session of the person.
type LogoutToken struct {
	Subject   string
	SessionID string
}

// IdentityProvider is the part of Keycloak the application talks to.
type IdentityProvider interface {
	// AuthCodeURL returns where to send the browser.
	AuthCodeURL(ctx context.Context, request AuthRequest) (string, error)
	Exchange(ctx context.Context, code, verifier, nonce string) (Tokens, error)
	// Refresh returns ErrSessionEnded when the session is over, any other error when the answer is unknown.
	Refresh(ctx context.Context, refreshToken string) (Tokens, error)
	// Logout ends the session at the provider. A session that is over already is not an error.
	Logout(ctx context.Context, refreshToken string) error
	// VerifyLogoutToken checks a logout token as Keycloak sends it over the back channel.
	VerifyLogoutToken(ctx context.Context, raw string) (LogoutToken, error)
}

// AccountConsoleURL returns where Keycloak lets people of the realm behind issuer manage their sign-in.
func AccountConsoleURL(issuer string) string {
	return strings.TrimRight(issuer, "/") + "/account"
}

// fallbackSessionLifetime applies when the provider does not say how long a refresh token lives.
const fallbackSessionLifetime = 24 * time.Hour

type OIDC struct {
	issuer       string
	clientID     string
	clientSecret string
	redirectURL  string
	httpClient   *http.Client
	now          func() time.Time
	// provider is set for a provider of the built-in sign-in (NewProviderOIDC), unset for Keycloak.
	isProvider bool
	options    ProviderOptions

	provider  atomic.Pointer[oidcProvider]
	discovery singleflight.Group
}

type oidcProvider struct {
	oauth      oauth2.Config
	verifier   *oidc.IDTokenVerifier
	endSession string
}

func NewOIDC(issuer, clientID, clientSecret, redirectURL string) *OIDC {
	return &OIDC{
		issuer:       issuer,
		clientID:     clientID,
		clientSecret: clientSecret,
		redirectURL:  redirectURL,
		httpClient:   &http.Client{Timeout: 10 * time.Second},
		now:          time.Now,
	}
}

// ProviderOptions is what sets a provider of the built-in sign-in apart from Keycloak (docs/specification.md 5.3).
type ProviderOptions struct {
	// FollowSession: the session keeps the provider's refresh token and ends with the provider's session. Only then
	// does the provider need an end-session endpoint and a refresh token in every answer.
	FollowSession bool
	// Microsoft: the issuer differs per tenant. Under a tenant alias (common, organizations, consumers) the discovery
	// document names a placeholder as its issuer, and each token's issuer must match its own tenant (tid).
	Microsoft bool
}

// NewProviderOIDC speaks OpenID Connect to a provider of the built-in sign-in. Its claims make nobody a platform
// admin: the list of the installation does that.
func NewProviderOIDC(issuer, clientID, clientSecret, redirectURL string, options ProviderOptions) *OIDC {
	o := NewOIDC(issuer, clientID, clientSecret, redirectURL)
	o.isProvider = true
	o.options = options
	return o
}

// followsSession reports whether the session follows the provider: Keycloak's always does.
func (o *OIDC) followsSession() bool {
	return !o.isProvider || o.options.FollowSession
}

// microsoftIssuer is the issuer of a token of Microsoft's tenant tid.
func microsoftIssuer(tid string) string {
	return "https://login.microsoftonline.com/" + tid + "/v2.0"
}

// microsoftTenant is the tenant of a configured Microsoft issuer, https://login.microsoftonline.com/<tenant>/v2.0: a
// tenant's ID or one of the aliases common, organizations and consumers.
func microsoftTenant(issuer string) string {
	segments := strings.Split(strings.Trim(issuer, "/"), "/")
	if len(segments) < 2 {
		return ""
	}
	return segments[len(segments)-2]
}

// load discovers the provider on first use and keeps it. The role starts without Keycloak; sign-in works
// as soon as Keycloak answers. Callers that arrive together share one discovery, and each waits no longer
// than its own ctx allows.
func (o *OIDC) load(ctx context.Context) (*oidcProvider, error) {
	if provider := o.provider.Load(); provider != nil {
		return provider, nil
	}
	result := o.discovery.DoChan("", func() (any, error) {
		// A discovery may have finished between the look above and this call.
		if provider := o.provider.Load(); provider != nil {
			return provider, nil
		}
		return o.discover()
	})
	select {
	case <-ctx.Done():
		return nil, fmt.Errorf("discover identity provider: %w", ctx.Err())
	case discovered := <-result:
		if discovered.Err != nil {
			return nil, discovered.Err
		}
		return discovered.Val.(*oidcProvider), nil
	}
}

func (o *OIDC) discover() (*oidcProvider, error) {
	// The key set keeps this context for later key downloads, so it must not carry a deadline; the HTTP
	// client bounds every request.
	ctx := oidc.ClientContext(context.Background(), o.httpClient)
	if o.options.Microsoft {
		// Under a tenant alias the document names "{tenantid}" as its issuer; tokens checks each one's own.
		ctx = oidc.InsecureIssuerURLContext(ctx, o.issuer)
	}
	discovered, err := oidc.NewProvider(ctx, o.issuer)
	if err != nil {
		return nil, fmt.Errorf("discover identity provider: %w", err)
	}
	var metadata struct {
		EndSession string `json:"end_session_endpoint"`
	}
	if err := discovered.Claims(&metadata); err != nil {
		return nil, fmt.Errorf("read identity provider metadata: %w", err)
	}
	if metadata.EndSession == "" && o.followsSession() {
		return nil, errors.New("identity provider metadata has no end_session_endpoint")
	}
	// No offline_access, also for a provider that the session follows: an offline token outlives the provider's
	// session, and its end would no longer end Nacho's.
	scopes := []string{oidc.ScopeOpenID, "email", "profile"}
	provider := &oidcProvider{
		oauth: oauth2.Config{
			ClientID:     o.clientID,
			ClientSecret: o.clientSecret,
			Endpoint:     discovered.Endpoint(),
			RedirectURL:  o.redirectURL,
			Scopes:       scopes,
		},
		verifier:   discovered.Verifier(&oidc.Config{ClientID: o.clientID, SkipIssuerCheck: o.options.Microsoft}),
		endSession: metadata.EndSession,
	}
	o.provider.Store(provider)
	return provider, nil
}

func (o *OIDC) withClient(ctx context.Context) context.Context {
	return context.WithValue(ctx, oauth2.HTTPClient, o.httpClient)
}

func (o *OIDC) AuthCodeURL(ctx context.Context, request AuthRequest) (string, error) {
	provider, err := o.load(ctx)
	if err != nil {
		return "", err
	}
	options := []oauth2.AuthCodeOption{oidc.Nonce(request.Nonce), oauth2.S256ChallengeOption(request.Verifier)}
	if request.Register {
		options = append(options, oauth2.SetAuthURLParam("prompt", "create"))
	}
	if request.LoginHint != "" {
		options = append(options, oauth2.SetAuthURLParam("login_hint", request.LoginHint))
	}
	return provider.oauth.AuthCodeURL(request.State, options...), nil
}

func (o *OIDC) Exchange(ctx context.Context, code, verifier, nonce string) (Tokens, error) {
	provider, err := o.load(ctx)
	if err != nil {
		return Tokens{}, err
	}
	token, err := provider.oauth.Exchange(o.withClient(ctx), code, oauth2.VerifierOption(verifier))
	if err != nil {
		return Tokens{}, fmt.Errorf("exchange code: %w", err)
	}
	tokens, err := o.tokens(ctx, provider, token, nonce)
	if err != nil {
		return Tokens{}, err
	}
	if tokens.Subject == "" {
		return Tokens{}, errors.New("token response has no id token")
	}
	return tokens, nil
}

func (o *OIDC) Refresh(ctx context.Context, refreshToken string) (Tokens, error) {
	provider, err := o.load(ctx)
	if err != nil {
		return Tokens{}, err
	}
	token, err := provider.oauth.TokenSource(o.withClient(ctx), &oauth2.Token{RefreshToken: refreshToken}).Token()
	if err != nil {
		var retrieve *oauth2.RetrieveError
		if errors.As(err, &retrieve) && retrieve.ErrorCode == "invalid_grant" {
			return Tokens{}, ErrSessionEnded
		}
		return Tokens{}, fmt.Errorf("refresh token: %w", err)
	}
	return o.tokens(ctx, provider, token, "")
}

// tokens verifies the ID token, if the answer has one, and reads what the application keeps. nonce is
// checked when given.
func (o *OIDC) tokens(ctx context.Context, provider *oidcProvider, token *oauth2.Token, nonce string) (Tokens, error) {
	if token.RefreshToken == "" && o.followsSession() {
		return Tokens{}, errors.New("token response has no refresh token")
	}
	now := o.now()
	tokens := Tokens{
		RefreshToken:  token.RefreshToken,
		AccessExpiry:  token.Expiry,
		RefreshExpiry: now.Add(fallbackSessionLifetime),
	}
	if tokens.AccessExpiry.IsZero() {
		tokens.AccessExpiry = now.Add(time.Minute)
	}
	if seconds, ok := token.Extra("refresh_expires_in").(float64); ok && seconds > 0 {
		tokens.RefreshExpiry = now.Add(time.Duration(seconds) * time.Second)
	}

	raw, _ := token.Extra("id_token").(string)
	if raw == "" {
		return tokens, nil
	}
	idToken, err := provider.verifier.Verify(oidc.ClientContext(ctx, o.httpClient), raw)
	if err != nil {
		return Tokens{}, fmt.Errorf("verify id token: %w", err)
	}
	if nonce != "" && subtle.ConstantTimeCompare([]byte(idToken.Nonce), []byte(nonce)) != 1 {
		return Tokens{}, errors.New("id token nonce does not match the login")
	}
	var claims struct {
		Email         string `json:"email"`
		EmailVerified bool   `json:"email_verified"`
		Name          string `json:"name"`
		Tenant        string `json:"tid"`
		// A mapper of the client copies the provider of the session into this claim
		// (.infra/templates/keycloak-realm.yaml).
		IdentityProvider string   `json:"idp"`
		SessionID        string   `json:"sid"`
		Roles            []string `json:"nacho_roles"`
	}
	if err := idToken.Claims(&claims); err != nil {
		return Tokens{}, fmt.Errorf("read id token claims: %w", err)
	}
	if o.options.Microsoft {
		tenant := microsoftTenant(o.issuer)
		alias := tenant == "common" || tenant == "organizations" || tenant == "consumers"
		// A tenant's ID is a GUID; the token's issuer is that tenant's, and a configured tenant takes only its own.
		if _, err := uuid.Parse(claims.Tenant); err != nil || idToken.Issuer != microsoftIssuer(claims.Tenant) || (!alias && !strings.EqualFold(claims.Tenant, tenant)) {
			return Tokens{}, errors.New("id token of another Microsoft tenant")
		}
	}
	tokens.Subject = idToken.Subject
	tokens.Email = claims.Email
	tokens.EmailVerified = claims.EmailVerified
	tokens.Name = claims.Name
	tokens.SessionID = claims.SessionID
	if o.isProvider {
		// The provider's own sign-in, not one brokered through Keycloak; and only the installation's list makes
		// platform admins.
		return tokens, nil
	}
	tokens.IdentityProvider = claims.IdentityProvider
	platformAdmin := slices.Contains(claims.Roles, PlatformAdminRole)
	tokens.PlatformAdmin = &platformAdmin
	return tokens, nil
}

// backchannelLogoutEvent is the member of the claim "events" that makes a token a logout token (OpenID
// Connect Back-Channel Logout 1.0, 2.4).
const backchannelLogoutEvent = "http://schemas.openid.net/event/backchannel-logout"

// VerifyLogoutToken accepts a token only if Keycloak signed it for this client and it is a logout token:
// an ID token, which is signed the same way, must not end sessions, and a logout token must not sign in.
func (o *OIDC) VerifyLogoutToken(ctx context.Context, raw string) (LogoutToken, error) {
	provider, err := o.load(ctx)
	if err != nil {
		return LogoutToken{}, err
	}
	token, err := provider.verifier.Verify(oidc.ClientContext(ctx, o.httpClient), raw)
	if err != nil {
		return LogoutToken{}, fmt.Errorf("verify logout token: %w", err)
	}
	var claims struct {
		Events    map[string]json.RawMessage `json:"events"`
		Nonce     *string                    `json:"nonce"`
		SessionID string                     `json:"sid"`
	}
	if err := token.Claims(&claims); err != nil {
		return LogoutToken{}, fmt.Errorf("read logout token claims: %w", err)
	}
	if _, ok := claims.Events[backchannelLogoutEvent]; !ok {
		return LogoutToken{}, errors.New("token is no logout token")
	}
	if claims.Nonce != nil {
		return LogoutToken{}, errors.New("logout token carries a nonce")
	}
	if token.Subject == "" && claims.SessionID == "" {
		return LogoutToken{}, errors.New("logout token names neither a person nor a session")
	}
	return LogoutToken{Subject: token.Subject, SessionID: claims.SessionID}, nil
}

// Logout ends the session at Keycloak over the back channel, so that the next sign-in asks for the
// password again.
func (o *OIDC) Logout(ctx context.Context, refreshToken string) error {
	provider, err := o.load(ctx)
	if err != nil {
		return err
	}
	if provider.endSession == "" || refreshToken == "" {
		// A provider that only signs in: its session is its own.
		return nil
	}
	form := url.Values{
		"client_id":     {o.clientID},
		"client_secret": {o.clientSecret},
		"refresh_token": {refreshToken},
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, provider.endSession, strings.NewReader(form.Encode()))
	if err != nil {
		return err
	}
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	response, err := o.httpClient.Do(request)
	if err != nil {
		return fmt.Errorf("logout at identity provider: %w", err)
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode < 300 {
		return nil
	}
	var answer struct {
		Error string `json:"error"`
	}
	// The body is read only for its error code; one that cannot be read counts as unknown.
	_ = json.NewDecoder(io.LimitReader(response.Body, 4096)).Decode(&answer)
	if response.StatusCode == http.StatusBadRequest && answer.Error == "invalid_grant" {
		// Keycloak no longer knows the refresh token: that session is over already.
		return nil
	}
	if o.isProvider && response.StatusCode >= 400 && response.StatusCode < 500 && response.StatusCode != http.StatusTooManyRequests {
		// A provider that takes no sign-out over the back channel, as Keycloak does: trying again changes nothing.
		slog.WarnContext(ctx, "provider refuses the sign-out over the back channel", "status", response.StatusCode)
		return nil
	}
	return fmt.Errorf("logout at identity provider: status %d", response.StatusCode)
}
