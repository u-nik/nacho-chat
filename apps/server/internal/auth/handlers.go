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
	"time"

	"golang.org/x/oauth2"

	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// CallbackPath is where Keycloak sends the browser back; it is registered as redirect URI of the client.
const CallbackPath = "/auth/callback"

const (
	loginCookie  = "__Host-nacho-login"
	purposeLogin = "login-state"
	// A registration waits for an e-mail in the middle: its link is valid for 30 minutes and setting the
	// password follows (.infra/templates/keycloak-realm.yaml). The login state has to outlast both.
	loginLifetime    = time.Hour
	maxReturnToBytes = 2000
	// failedPath is a route of the web client; it shows why the sign-in did not work.
	failedPath = "/login-failed"
)

// Reasons the web client can show on its sign-in error page. They are part of the contract with the
// client (apps/web/src/routes/login-failed.tsx).
const (
	reasonExpired     = "expired"
	reasonDenied      = "denied"
	reasonUnverified  = "unverified"
	reasonUnavailable = "unavailable"
)

// loginState travels in an encrypted cookie from /auth/login to /auth/callback. Nothing is written to the
// database before the person has signed in.
type loginState struct {
	State    string `json:"s"`
	Nonce    string `json:"n"`
	Verifier string `json:"v"`
	ReturnTo string `json:"r"`
	Expires  int64  `json:"e"`
}

type Handlers struct {
	sessions *Manager
	idp      IdentityProvider
	box      *secret.Box
	public   *urls.Public
	now      func() time.Time
}

func NewHandlers(sessions *Manager, idp IdentityProvider, box *secret.Box, public *urls.Public) *Handlers {
	return &Handlers{sessions: sessions, idp: idp, box: box, public: public, now: time.Now}
}

func (h *Handlers) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /auth/login", func(w http.ResponseWriter, r *http.Request) { h.begin(w, r, false) })
	mux.HandleFunc("GET /auth/register", func(w http.ResponseWriter, r *http.Request) { h.begin(w, r, true) })
	mux.HandleFunc("GET "+CallbackPath, h.callback)
}

func (h *Handlers) redirect(w http.ResponseWriter, r *http.Request, target string) {
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, target, http.StatusSeeOther)
}

func (h *Handlers) fail(w http.ResponseWriter, r *http.Request, reason string) {
	h.redirect(w, r, failedPath+"?reason="+url.QueryEscape(reason))
}

func (h *Handlers) loginCookie(value string, maxAge int) *http.Cookie {
	return &http.Cookie{
		Name:     loginCookie,
		Value:    value,
		Path:     "/",
		MaxAge:   maxAge,
		Secure:   true,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
	}
}

// begin sends the browser to Keycloak. Someone who is already signed in goes straight to the target.
func (h *Handlers) begin(w http.ResponseWriter, r *http.Request, register bool) {
	returnTo := r.URL.Query().Get("returnTo")
	if len(returnTo) > maxReturnToBytes {
		returnTo = ""
	}
	returnTo = urls.LocalPath(returnTo, "/")

	_, err := h.sessions.Authenticate(r.Context(), r)
	if err == nil {
		h.redirect(w, r, returnTo)
		return
	}
	if !errors.Is(err, ErrNoSession) {
		slog.ErrorContext(r.Context(), "check session before sign-in", "requestId", httpx.RequestID(r.Context()), "error", err)
		h.fail(w, r, reasonUnavailable)
		return
	}

	state := loginState{
		State:    secret.RandomString(32),
		Nonce:    secret.RandomString(32),
		Verifier: oauth2.GenerateVerifier(),
		ReturnTo: returnTo,
		Expires:  h.now().Add(loginLifetime).Unix(),
	}
	idpCtx, cancel := context.WithTimeout(r.Context(), idpTimeout)
	defer cancel()
	target, err := h.idp.AuthCodeURL(idpCtx, state.State, state.Nonce, state.Verifier, register)
	if err != nil {
		slog.ErrorContext(r.Context(), "start sign-in", "requestId", httpx.RequestID(r.Context()), "error", err)
		h.fail(w, r, reasonUnavailable)
		return
	}
	payload, err := json.Marshal(state)
	if err != nil {
		slog.ErrorContext(r.Context(), "encode login state", "requestId", httpx.RequestID(r.Context()), "error", err)
		h.fail(w, r, reasonUnavailable)
		return
	}
	sealed := base64.RawURLEncoding.EncodeToString(h.box.Seal(purposeLogin, payload))
	http.SetCookie(w, h.loginCookie(sealed, int(loginLifetime.Seconds())))
	h.redirect(w, r, target)
}

func (h *Handlers) readLoginState(r *http.Request) (loginState, bool) {
	cookie, err := r.Cookie(loginCookie)
	if err != nil {
		return loginState{}, false
	}
	sealed, err := base64.RawURLEncoding.DecodeString(cookie.Value)
	if err != nil {
		return loginState{}, false
	}
	payload, err := h.box.Open(purposeLogin, sealed)
	if err != nil {
		return loginState{}, false
	}
	var state loginState
	if err := json.Unmarshal(payload, &state); err != nil {
		return loginState{}, false
	}
	if h.now().Unix() >= state.Expires {
		return loginState{}, false
	}
	return state, true
}

// callback finishes the sign-in. It only accepts an answer that belongs to a login this very browser
// started: the state in the query must match the one in the encrypted cookie.
func (h *Handlers) callback(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	requestID := httpx.RequestID(ctx)
	query := r.URL.Query()

	state, ok := h.readLoginState(r)
	http.SetCookie(w, h.loginCookie("", -1))
	if !ok || subtle.ConstantTimeCompare([]byte(state.State), []byte(query.Get("state"))) != 1 {
		h.fail(w, r, reasonExpired)
		return
	}
	if query.Get("error") != "" {
		slog.InfoContext(ctx, "sign-in declined at identity provider", "requestId", requestID)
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
	tokens, err := h.idp.Exchange(exchangeCtx, code, state.Verifier, state.Nonce)
	if err != nil {
		slog.ErrorContext(ctx, "finish sign-in", "requestId", requestID, "error", err)
		h.fail(w, r, reasonUnavailable)
		return
	}
	// The realm verifies every address before the first sign-in; an unverified one must not become the
	// address of an account.
	if tokens.Email == "" || !tokens.EmailVerified {
		slog.WarnContext(ctx, "sign-in without verified e-mail address rejected", "requestId", requestID)
		h.fail(w, r, reasonUnverified)
		return
	}

	// A session this browser still holds is replaced, not kept next to the new one.
	if previous, err := h.sessions.Lookup(ctx, r); err == nil {
		if err := h.sessions.remove(ctx, previous.SessionID); err != nil {
			slog.WarnContext(ctx, "remove previous session", "requestId", requestID, "error", err)
		}
	}

	token, err := h.sessions.Start(ctx, tokens)
	if err != nil {
		slog.ErrorContext(ctx, "start session", "requestId", requestID, "error", err)
		h.fail(w, r, reasonUnavailable)
		return
	}
	http.SetCookie(w, NewSessionCookie(token))
	h.redirect(w, r, urls.LocalPath(state.ReturnTo, "/"))
}
