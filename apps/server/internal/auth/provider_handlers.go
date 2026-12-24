package auth

import (
	"context"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"

	"github.com/google/uuid"
	"golang.org/x/oauth2"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// The routes of the identity providers of the built-in sign-in (docs/specification.md 5.3, phase 4).
const (
	// ProviderLoginPath + id starts a sign-in at a provider; the buttons of the sign-in page lead there.
	ProviderLoginPath = "/auth/login/"
	// ProviderCallbackPath + id is where a provider sends the browser back; its client names it as redirect URI.
	ProviderCallbackPath = "/auth/callback/"
	// ProviderBackchannelLogoutPath + id is where a provider that the sessions follow reports a session it ended, on
	// the internal port only.
	ProviderBackchannelLogoutPath = "/auth/backchannel-logout/"
)

// More reasons for the sign-in error page (apps/web/src/routes/login-failed.tsx).
const (
	// reasonClosed: the provider creates accounts only where the registration allows the address, and it does not.
	reasonClosed = "closed"
	// reasonTaken: the identity a link from the settings brought signs another account in already.
	reasonTaken = "taken"
	// reasonNoAddress: the provider reported no address the sign-in can confirm.
	reasonNoAddress = "no_address"
)

// The outcomes the sign-in page explains after a provider (urls.SignInPath, query "linking").
const (
	// linkingAccount: the address has an account; its password sign-in links, or a link that went there. The same
	// whether the account has a second factor (then no link goes) or not: the answer tells no one which.
	linkingAccount = "account"
	// linkingConfirm: a new address; the link sent to it creates the account.
	linkingConfirm = "confirm"
)

// WithProviders sets the providers of the built-in sign-in and the sign-in that applies their rules, and returns h.
func (h *Handlers) WithProviders(providers *Providers, builtIn *BuiltIn) *Handlers {
	h.providers = providers
	h.builtIn = builtIn
	return h
}

func (h *Handlers) registerProviders(mux *http.ServeMux) {
	mux.HandleFunc("GET "+ProviderLoginPath+"{provider}", h.providerBegin)
	mux.HandleFunc("GET "+ProviderCallbackPath+"{provider}", h.providerCallback)
}

func (h *Handlers) provider(r *http.Request) (*Provider, bool) {
	if h.builtIn == nil {
		return nil, false
	}
	return h.providers.Get(r.PathValue("provider"))
}

// providerBegin sends the browser to a provider. Someone signed in goes straight to the target, unless they asked to
// link the provider from their settings or the target asks for a new sign-in (signsInAgain).
func (h *Handlers) providerBegin(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	provider, ok := h.provider(r)
	if !ok {
		h.fail(w, r, reasonUnavailable)
		return
	}
	returnTo := r.URL.Query().Get("returnTo")
	if len(returnTo) > maxReturnToBytes {
		returnTo = ""
	}
	returnTo = urls.LocalPath(returnTo, "/")
	link := false
	identity, err := h.sessions.Authenticate(ctx, r)
	again := false
	if err == nil {
		again, err = h.signsInAgain(ctx, identity, returnTo)
	}
	switch {
	case err == nil && again:
	case err == nil:
		if _, session, ok := h.linkIntent(r, provider.ID); !ok || session != identity.SessionID {
			h.redirect(w, r, returnTo)
			return
		}
		link = true
	case !errors.Is(err, ErrNoSession):
		slog.ErrorContext(ctx, "check session before sign-in", "requestId", httpx.RequestID(ctx), "error", err)
		h.fail(w, r, reasonUnavailable)
		return
	}
	state := loginState{
		State:    secret.RandomString(32),
		Nonce:    secret.RandomString(32),
		Verifier: oauth2.GenerateVerifier(),
		ReturnTo: returnTo,
		Expires:  h.now().Add(loginLifetime).Unix(),
		Provider: provider.ID,
		Link:     link,
	}
	request := AuthRequest{State: state.State, Nonce: state.Nonce, Verifier: state.Verifier}
	if email, _, found := h.invitedAddress(ctx, returnTo); found {
		request.LoginHint = email
	}
	idpCtx, cancel := context.WithTimeout(ctx, idpTimeout)
	defer cancel()
	target, err := provider.IDP.AuthCodeURL(idpCtx, request)
	if err != nil {
		slog.ErrorContext(ctx, "start sign-in at provider", "requestId", httpx.RequestID(ctx), "provider", provider.ID, "error", err)
		h.fail(w, r, reasonUnavailable)
		return
	}
	payload, err := json.Marshal(state)
	if err != nil {
		h.fail(w, r, reasonUnavailable)
		return
	}
	http.SetCookie(w, h.loginCookie(base64.RawURLEncoding.EncodeToString(h.box.Seal(purposeLogin, payload)), int(loginLifetime.Seconds())))
	h.redirect(w, r, target)
}

// linkIntent reads the intent to link provider that the settings set in this browser.
func (h *Handlers) linkIntent(r *http.Request, provider string) (account, session uuid.UUID, ok bool) {
	cookie, err := r.Cookie(LinkIntentCookie)
	if err != nil {
		return account, session, false
	}
	return h.builtIn.LinkIntent(cookie.Value, provider)
}

func (h *Handlers) providerCookie(name, value string, maxAge int) *http.Cookie {
	return &http.Cookie{Name: name, Value: value, Path: "/", MaxAge: maxAge, Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode}
}

// providerCallback finishes a sign-in at a provider under the rules of the built-in sign-in (BuiltIn.SignInThrough),
// or links the provider to the account that asked for it in its settings.
func (h *Handlers) providerCallback(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	requestID := httpx.RequestID(ctx)
	provider, ok := h.provider(r)
	query := r.URL.Query()
	state, stateOK := h.readLoginState(r)
	http.SetCookie(w, h.loginCookie("", -1))
	if !ok || !stateOK || state.Provider != provider.ID || subtle.ConstantTimeCompare([]byte(state.State), []byte(query.Get("state"))) != 1 {
		h.fail(w, r, reasonExpired)
		return
	}
	if query.Get("error") != "" {
		slog.InfoContext(ctx, "sign-in declined at provider", "requestId", requestID, "provider", provider.ID)
		h.fail(w, r, reasonDenied)
		return
	}
	code := query.Get("code")
	if code == "" {
		h.fail(w, r, reasonExpired)
		return
	}
	exchangeCtx, cancel := context.WithTimeout(ctx, idpTimeout)
	defer cancel()
	tokens, err := provider.IDP.Exchange(exchangeCtx, code, state.Verifier, state.Nonce)
	if err != nil {
		slog.ErrorContext(ctx, "finish sign-in at provider", "requestId", requestID, "provider", provider.ID, "error", err)
		h.fail(w, r, reasonUnavailable)
		return
	}
	if state.Link {
		h.finishLink(w, r, provider, tokens)
		return
	}

	browser := linkBrowser(r)
	result, err := h.builtIn.SignInThrough(ctx, provider, tokens, browser, locale.FromAcceptLanguage(r.Header.Get("Accept-Language")))
	switch {
	case errors.Is(err, ErrNoAddress):
		slog.WarnContext(ctx, "sign-in at provider without a usable address rejected", "requestId", requestID, "provider", provider.ID)
		h.fail(w, r, reasonNoAddress)
		return
	case errors.Is(err, ErrRegistrationClosed):
		h.fail(w, r, reasonClosed)
		return
	case errors.Is(err, ErrAccountDeleted):
		h.fail(w, r, reasonDeleted)
		return
	case errors.Is(err, ErrSecondStepExpired):
		h.fail(w, r, reasonExpired)
		return
	case err != nil:
		slog.ErrorContext(ctx, "sign-in at provider", "requestId", requestID, "provider", provider.ID, "error", err)
		h.fail(w, r, reasonUnavailable)
		return
	}
	if result.SessionToken != "" {
		// A session this browser still holds is replaced, not kept next to the new one.
		if previous, err := h.sessions.Lookup(ctx, r); err == nil {
			if err := h.sessions.remove(ctx, previous.SessionID); err != nil {
				slog.WarnContext(ctx, "remove previous session", "requestId", requestID, "error", err)
			}
		}
		http.SetCookie(w, NewSessionCookie(result.SessionToken))
		h.redirect(w, r, urls.LocalPath(state.ReturnTo, "/"))
		return
	}
	// Whether an email went or not: the cookie tells no more than the page does.
	http.SetCookie(w, h.providerCookie(LinkBrowserCookie, browser, int(LinkLifetime.Seconds())))
	linking := linkingConfirm
	if result.Existing {
		http.SetCookie(w, h.providerCookie(PendingIdentityCookie, result.Pending, int(PendingIdentityLifetime.Seconds())))
		// The same answer whether the email went, the limit kept it back, or a second factor leaves it out.
		linking = linkingAccount
	} else if state.ReturnTo != "/" {
		// The page of the link leads there for a new account, in this browser.
		http.SetCookie(w, h.providerCookie(ReturnCookie, SealReturn(h.box, state.ReturnTo, h.now()), int(ReturnLifetime.Seconds())))
	}
	page := url.Values{"provider": {provider.ID}, "linking": {linking}, "email": {result.Email}}
	if state.ReturnTo != "/" {
		page.Set("returnTo", state.ReturnTo)
	}
	h.redirect(w, r, urls.SignInPath+"?"+page.Encode())
}

// finishLink links the identity to the account whose settings asked for it, if this browser is still signed in to the
// session that asked.
func (h *Handlers) finishLink(w http.ResponseWriter, r *http.Request, provider *Provider, tokens Tokens) {
	ctx := r.Context()
	http.SetCookie(w, h.providerCookie(LinkIntentCookie, "", -1))
	identity, err := h.sessions.Authenticate(ctx, r)
	account, session, ok := h.linkIntent(r, provider.ID)
	if err != nil || !ok || session != identity.SessionID || account != identity.AccountID {
		h.fail(w, r, reasonExpired)
		return
	}
	err = h.builtIn.LinkToAccount(ctx, identity.AccountID, provider, tokens.Subject)
	if errors.Is(err, ErrIdentityTaken) {
		h.fail(w, r, reasonTaken)
		return
	}
	if err != nil {
		slog.ErrorContext(ctx, "link provider", "requestId", httpx.RequestID(ctx), "provider", provider.ID, "error", err)
		h.fail(w, r, reasonUnavailable)
		return
	}
	h.redirect(w, r, "/account?"+url.Values{"linked": {provider.ID}}.Encode())
}

// ProviderBackchannelLogout serves the back-channel reports of the providers that sessions follow, on the internal
// port: each provider's token is checked with that provider.
func (h *Handlers) ProviderBackchannelLogout() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		provider, ok := h.provider(r)
		if !ok || !provider.FollowSession {
			apierror.Write(w, r, apierror.NotFound())
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, maxLogoutTokenBytes)
		if err := r.ParseForm(); err != nil {
			apierror.Write(w, r, apierror.InvalidRequest("request cannot be read"))
			return
		}
		raw := r.PostForm.Get("logout_token")
		if raw == "" {
			apierror.Write(w, r, apierror.InvalidRequest("logout_token is missing"))
			return
		}
		verifyCtx, cancel := context.WithTimeout(ctx, idpTimeout)
		token, err := provider.IDP.VerifyLogoutToken(verifyCtx, raw)
		cancel()
		if err != nil {
			slog.WarnContext(ctx, "logout token rejected", "requestId", httpx.RequestID(ctx), "provider", provider.ID, "error", err)
			apierror.Write(w, r, apierror.InvalidRequest("logout_token is invalid"))
			return
		}
		if err := h.sessions.EndByIdentityProvider(ctx, provider.ID, token); err != nil {
			apierror.Write(w, r, err)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
	})
}
