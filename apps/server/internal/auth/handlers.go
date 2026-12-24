package auth

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// AppPath is where the desktop app sends the system browser to sign in for it; AppSessionPath is where the app
// exchanges the code the person handed it there for a session of its own (docs/specification.md 5.3, apps.go). Apps
// of every earlier release rely on both, with their parameters and answers, and on /auth/login and /auth/register,
// which the app takes to the system browser (apps/desktop/src-tauri/src/signin.rs, policy.rs, check.rs): a change keeps
// the old way working next to the new one (docs/specification.md 5.12).
const (
	AppPath        = "/auth/app"
	AppSessionPath = "/auth/app/session"
	// AppConfirmPath is where the page of the web client sends the person's confirmation (appConfirm). Only that page
	// uses it, in the same release.
	AppConfirmPath = "/auth/app/confirm"
)

// maxLogoutTokenBytes bounds the body of a back-channel logout; a logout token is a few hundred bytes.
const maxLogoutTokenBytes = 16 << 10

const (
	loginCookie  = "__Host-nacho-login"
	purposeLogin = "login-state"
	// A sign-in at a provider may wait for an e-mail of the provider in the middle, such as a confirmation of the
	// address. The login state has to outlast it.
	loginLifetime = time.Hour
	// The desktop app holds a return address to the same limit (apps/desktop/src-tauri/src/signin.rs, MAX_RETURN_TO).
	maxReturnToBytes = 2000
	// failedPath is a route of the web client; it shows why the sign-in did not work.
	failedPath = "/login-failed"
	// appConfirmPath is a route of the web client: there the person confirms that the desktop app may sign in.
	appConfirmPath = "/app-sign-in"
	// maxAppSessionBytes bounds the form with which the app exchanges its code, and the form of the confirmation.
	maxAppSessionBytes = 4 << 10
)

// Reasons the web client can show on its sign-in error page. They are part of the contract with the
// client (apps/web/src/routes/login-failed.tsx).
const (
	reasonExpired     = "expired"
	reasonDenied      = "denied"
	reasonUnavailable = "unavailable"
	// reasonDeleted: the person deleted the account, and it is still being deleted; a sign-in at a provider still
	// succeeds there.
	reasonDeleted = "deleted"
)

// loginState travels in an encrypted cookie from the start of a sign-in at a provider (ProviderLoginPath) to its
// callback. Nothing is written to the database before the person has signed in.
type loginState struct {
	State    string `json:"s"`
	Nonce    string `json:"n"`
	Verifier string `json:"v"`
	ReturnTo string `json:"r"`
	Expires  int64  `json:"e"`
	// Provider is the provider of the built-in sign-in the browser signs in at (ProviderCallbackPath), Link that it
	// links it to the account whose settings asked for it.
	Provider string `json:"p,omitempty"`
	Link     bool   `json:"l,omitempty"`
}

// InvitationLookup tells the sign-in whom the invitation behind a token is for: the invited address and
// whether an account with it exists. ok is false when the token leads to no invitation bound to an address.
type InvitationLookup func(ctx context.Context, token string) (email string, registered bool, ok bool, err error)

type Handlers struct {
	sessions *Manager
	box      *secret.Box
	public   *urls.Public
	invited  InvitationLookup
	// registration is who may register; the sign-in does not open a form that would refuse.
	registration installation.Registration
	// providers are the identity providers of the built-in sign-in, whose rules builtIn applies (WithProviders).
	providers *Providers
	builtIn   *BuiltIn
	now       func() time.Time
}

// NewHandlers builds the routes of the sign-in (docs/specification.md 5.3). invited may be nil; then nobody is preset.
func NewHandlers(sessions *Manager, box *secret.Box, public *urls.Public, invited InvitationLookup, registration installation.Registration) *Handlers {
	return &Handlers{sessions: sessions, box: box, public: public, invited: invited, registration: registration, now: time.Now}
}

func (h *Handlers) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /auth/login", func(w http.ResponseWriter, r *http.Request) { h.begin(w, r, false) })
	// Where nobody registers, an old link or bookmark to the registration leads to the sign-in.
	mux.HandleFunc("GET /auth/register", func(w http.ResponseWriter, r *http.Request) { h.begin(w, r, h.registration.Offered()) })
	mux.HandleFunc("GET "+AppPath, h.appBegin)
	mux.HandleFunc("POST "+AppConfirmPath, h.appConfirm)
	mux.HandleFunc("POST "+AppSessionPath, h.appSession)
	h.registerProviders(mux)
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

// begin leads the browser to the sign-in (toPage). Someone who is already signed in goes straight to the target, unless
// it asks for a new sign-in (signsInAgain).
func (h *Handlers) begin(w http.ResponseWriter, r *http.Request, register bool) {
	returnTo := r.URL.Query().Get("returnTo")
	if len(returnTo) > maxReturnToBytes {
		returnTo = ""
	}
	returnTo = urls.LocalPath(returnTo, "/")

	identity, err := h.sessions.Authenticate(r.Context(), r)
	again := false
	if err == nil {
		again, err = h.signsInAgain(r.Context(), identity, returnTo)
	}
	if err == nil && !again {
		h.redirect(w, r, returnTo)
		return
	}
	if err != nil && !errors.Is(err, ErrNoSession) {
		slog.ErrorContext(r.Context(), "check session before sign-in", "requestId", httpx.RequestID(r.Context()), "error", err)
		h.fail(w, r, reasonUnavailable)
		return
	}
	h.toPage(w, r, returnTo, returnTo, register)
}

// signsInAgain reports whether somebody who is signed in signs in once more before they go to returnTo: the page that
// connects an application, where they have no password to confirm with and signed in more than ten minutes ago, and the
// page of a sign-in's link, which sends only somebody who is signed in to another account. The new session replaces the
// one they have.
func (h *Handlers) signsInAgain(ctx context.Context, identity Identity, returnTo string) (bool, error) {
	path, _, _ := strings.Cut(returnTo, "?")
	if path == urls.ConfirmIdentityPath {
		return true, nil
	}
	if path != urls.ConnectApplicationPath || h.builtIn == nil {
		return false, nil
	}
	confirmation, err := h.builtIn.ConfirmationOf(ctx, identity.AccountID, identity.SessionID)
	return confirmation == ConfirmationSignIn, err
}

// toPage leads the browser to the page of the built-in sign-in: the registration where it is asked for and offered,
// otherwise the sign-in. next is where the page goes once the person is signed in. An invitation by email behind
// preset fills in its address and decides between the two (docs/specification.md 3.4, 3.17): whoever holds the link
// has got it from the e-mail to that address.
func (h *Handlers) toPage(w http.ResponseWriter, r *http.Request, next, preset string, register bool) {
	query := url.Values{}
	if next != "/" {
		query.Set("returnTo", next)
	}
	register = register && h.registration.Offered()
	if email, registered, found := h.invitedAddress(r.Context(), preset); found {
		query.Set("email", email)
		register = !registered && h.registration.Allows(email)
	}
	if h.builtIn != nil && !h.builtIn.PasswordSignIn() && len(h.providers.List()) == 1 {
		// Only one way in: straight to the provider.
		target := ProviderLoginPath + h.providers.List()[0].ID
		if next != "/" {
			target += "?" + url.Values{"returnTo": {next}}.Encode()
		}
		h.redirect(w, r, target)
		return
	}
	page := urls.SignInPath
	if register {
		page = urls.RegisterPath
	}
	if encoded := query.Encode(); encoded != "" {
		page += "?" + encoded
	}
	h.redirect(w, r, page)
}

// invitedAddress returns the address of the invitation by email that returnTo leads to, and whether an account has it.
func (h *Handlers) invitedAddress(ctx context.Context, returnTo string) (email string, registered, found bool) {
	token, ok := urls.InvitationToken(returnTo)
	if !ok || h.invited == nil {
		return "", false, false
	}
	ctx, cancel := context.WithTimeout(ctx, storeTimeout)
	defer cancel()
	email, registered, found, err := h.invited(ctx, token)
	if err != nil {
		slog.WarnContext(ctx, "look up invitation before sign-in", "requestId", httpx.RequestID(ctx), "error", err)
		return "", false, false
	}
	return email, registered, found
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

// appBegin signs the browser in for the desktop app (docs/specification.md 5.3). A browser that is signed in goes to
// the page where the person confirms the app; otherwise the sign-in comes first, with the registration if the app asks
// for it and the installation offers it. returnTo is the page that wanted the sign-in in the app: an
// invitation there presets the form, as on the web.
func (h *Handlers) appBegin(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	app, ok := parseAppRequest(query.Get("challenge"), query.Get("state"))
	if !ok {
		h.fail(w, r, reasonExpired)
		return
	}
	_, err := h.sessions.Authenticate(r.Context(), r)
	if errors.Is(err, ErrNoSession) {
		returnTo := query.Get("returnTo")
		if len(returnTo) > maxReturnToBytes {
			returnTo = ""
		}
		returnTo = urls.LocalPath(returnTo, "/")
		register := query.Get("register") == "1" && h.registration.Offered()
		// The pages of the sign-in lead to the confirmation once the person is signed in; the app's own return address
		// only presets the form.
		h.toPage(w, r, appConfirmPath+"?"+url.Values{"challenge": {app.Challenge}, "state": {app.State}}.Encode(), returnTo, register)
		return
	}
	if err != nil {
		slog.ErrorContext(r.Context(), "check session before sign-in of the desktop app", "requestId", httpx.RequestID(r.Context()), "error", err)
		h.fail(w, r, reasonUnavailable)
		return
	}
	h.confirmApp(w, r, app)
}

// confirmApp leads the browser to the page of the web client where the person confirms that the desktop app may sign
// in with this browser's session. Only the confirmation there gives the app a code (appConfirm): a program that merely
// opens AppPath in the browser gets nothing.
func (h *Handlers) confirmApp(w http.ResponseWriter, r *http.Request, app appRequest) {
	h.redirect(w, r, appConfirmPath+"?"+url.Values{"challenge": {app.Challenge}, "state": {app.State}}.Encode())
}

// appConfirm gives the desktop app a sign-in from this browser's session, once the person has confirmed it on the page
// of the web client (docs/specification.md 5.3). The page posts a form here as a navigation of the whole page, and the
// answer leads the browser into the app with the code, as a link nacho://<host>/auth/app/session. The code never
// reaches a script of the page: fetch sees only an opaque redirect, and a request that follows it fails at the scheme.
// No script on the origin can so take a session elsewhere, which the cookie's HttpOnly keeps from it (4.2). The origin
// keeps other sites out, and the account the page showed must still be the session's: otherwise the page asks again.
func (h *Handlers) appConfirm(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if !h.public.OriginAllowed(r.Header.Get("Origin")) {
		apierror.Write(w, r, apierror.OriginRejected())
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxAppSessionBytes)
	if err := r.ParseForm(); err != nil {
		h.fail(w, r, reasonExpired)
		return
	}
	app, ok := parseAppRequest(r.PostForm.Get("challenge"), r.PostForm.Get("state"))
	if !ok {
		h.fail(w, r, reasonExpired)
		return
	}
	again := url.Values{"challenge": {app.Challenge}, "state": {app.State}}
	browser, err := h.sessions.Authenticate(ctx, r)
	if errors.Is(err, ErrNoSession) {
		// Signed out since the page loaded: back to the page, which offers the sign-in and then asks once more. Not
		// to AppPath, which would go on to the identity provider: the browser checks every redirect of a form
		// against the CSP's form-action (web.go), which allows only this origin and nacho:, and would stop there.
		h.redirect(w, r, appConfirmPath+"?"+again.Encode())
		return
	}
	if err != nil {
		slog.ErrorContext(ctx, "check session for the desktop app's sign-in", "requestId", httpx.RequestID(ctx), "error", err)
		h.fail(w, r, reasonUnavailable)
		return
	}
	if r.PostForm.Get("account") != browser.AccountID.String() {
		again.Set("changed", "true")
		h.redirect(w, r, appConfirmPath+"?"+again.Encode())
		return
	}
	code, _, err := h.sessions.IssueAppCode(ctx, browser.SessionID, app.Challenge)
	if err != nil {
		slog.ErrorContext(ctx, "issue code of the desktop sign-in", "requestId", httpx.RequestID(ctx), "error", err)
		h.fail(w, r, reasonUnavailable)
		return
	}
	link := url.URL{
		Scheme:   "nacho",
		Host:     h.public.Host(),
		Path:     AppSessionPath,
		RawQuery: url.Values{"code": {code}, "state": {app.State}}.Encode(),
	}
	h.redirect(w, r, link.String())
}

// appSession is where the desktop app exchanges a code and its verifier for a session of its own. The app calls it
// itself, not from its web view: the answer carries the cookie for the app to put into its web view and sets none. A
// browser sent here with someone else's code and verifier therefore does not end up signed in as that person.
func (h *Handlers) appSession(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	r.Body = http.MaxBytesReader(w, r.Body, maxAppSessionBytes)
	if err := r.ParseForm(); err != nil {
		apierror.Write(w, r, apierror.InvalidRequest("request cannot be read"))
		return
	}
	token, err := h.sessions.StartFromAppCode(ctx, r.PostForm.Get("code"), r.PostForm.Get("verifier"))
	if errors.Is(err, ErrInvalidAppCode) {
		slog.InfoContext(ctx, "code of the desktop sign-in rejected", "requestId", httpx.RequestID(ctx))
		apierror.Write(w, r, apierror.InvalidRequest("the code is unknown, used up or expired, or the verifier does not fit it"))
		return
	}
	if err != nil {
		apierror.Write(w, r, fmt.Errorf("start session of the desktop app: %w", err))
		return
	}
	payload, err := json.Marshal(AppSession{Cookie: NewSessionCookie(token).String()})
	if err != nil {
		apierror.Write(w, r, fmt.Errorf("encode session of the desktop app: %w", err))
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(payload)
}

// AppSession is the answer of AppSessionPath: the session cookie as a Set-Cookie value, which the app puts into its
// web view as it is (apps/desktop/src-tauri/src/check.rs, session_cookie). The server alone decides its name and
// attributes.
type AppSession struct {
	Cookie string `json:"cookie"`
}
