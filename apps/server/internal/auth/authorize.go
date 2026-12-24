package auth

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// The routes an application goes through to be connected (docs/specification.md 5.3): two documents say where they
// are, AuthorizePath leads the person to the page that asks them, authorizeConfirmPath takes their decision, and the
// application exchanges the code at TokenPath. What an application sends is checked before the person sees it, and the
// page shows only what was checked: it travels sealed.

const (
	// AuthorizePath is where an application sends the browser, TokenPath where it exchanges a code or a refresh token,
	// RevokePath where it gives its access back.
	AuthorizePath = "/auth/authorize"
	TokenPath     = "/auth/token"
	RevokePath    = "/auth/revoke"
	// authorizeConfirmPath is where the page of the web client sends the person's decision. Only that page uses it, in
	// the same release.
	authorizeConfirmPath = "/auth/authorize/confirm"

	// purposePending seals what an application sent, while the person signs in; purposeRequest what was checked of it, for
	// the page.
	purposePending = "authorize-pending"
	purposeRequest = "authorize-request"
	// authorizeLifetime is how long the person has from the application to their decision, a sign-in in between.
	authorizeLifetime = time.Hour
	// maxStateLength bounds what an application gets back unchanged, maxRequestLength all it sends: sealed, that is part
	// of the address the sign-in leads back to (maxReturnToBytes).
	maxStateLength   = 600
	maxRequestLength = 1300
	// maxConfirmBytes bounds the decision: the request, the password and the IDs of the Spaces; maxTokenBytes what an
	// application sends to be exchanged.
	maxConfirmBytes = 32 << 10
	maxTokenBytes   = 16 << 10
)

// Problems the page that asks shows. They are part of the contract with the client
// (apps/web/src/routes/connect-application.tsx).
const (
	// problemRequest: what the application sent is malformed or lacks something.
	problemRequest = "request"
	// problemApplication: the application cannot be recognized; problemReturn: the way back is not one of its own.
	problemApplication = "application"
	problemReturn      = "return_address"
	problemExpired     = "expired"
	problemUnavailable = "unavailable"
	// problemWait: too many attempts in a short time.
	problemWait = "wait"
	// problemAccount: the browser signed in as somebody else since the page asked.
	problemAccount = "account"
	// problemPassword: it is not the person's; problemPasswordRequired: they entered none, and the page may not have
	// asked for one, because the sign-in was recent enough when it loaded.
	problemPassword         = "password"
	problemPasswordRequired = "password_required"
	problemSignIn           = "sign_in"
	problemSpaces           = "spaces"
	problemLimit            = "limit"
)

// ConnectionLimits brakes how often a person has applications looked up and passwords checked (ratelimit.Set).
type ConnectionLimits interface {
	Allow(class ratelimit.Class, key string) (bool, time.Duration)
}

// ConnectionRequest is what an application asked for, checked: the application is known and the way back its own.
type ConnectionRequest struct {
	ClientID    string `json:"c"`
	Name        string `json:"n"`
	Host        string `json:"h,omitempty"`
	RedirectURI string `json:"r"`
	State       string `json:"s,omitempty"`
	Challenge   string `json:"p"`
	Expires     int64  `json:"e"`
}

// ReturnHost is the host the browser goes back to with the answer.
func (r ConnectionRequest) ReturnHost() string {
	if address, ok := returnAddress(r.RedirectURI); ok {
		return strings.ToLower(address.Host)
	}
	return ""
}

// ReturnsToDevice says that the browser goes back to a program on the person's own computer.
func (r ConnectionRequest) ReturnsToDevice() bool {
	address, ok := returnAddress(r.RedirectURI)
	return ok && loopback(address)
}

type pendingRequest struct {
	Query   string `json:"q"`
	Expires int64  `json:"e"`
}

func seal(box *secret.Box, purpose string, value any) (string, error) {
	payload, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(box.Seal(purpose, payload)), nil
}

func unseal(box *secret.Box, purpose, sealed string, value any) bool {
	raw, err := base64.RawURLEncoding.DecodeString(sealed)
	if err != nil {
		return false
	}
	payload, err := box.Open(purpose, raw)
	return err == nil && json.Unmarshal(payload, value) == nil
}

// Authorization leads people and applications through connecting (docs/specification.md 5.3). It exists only where the
// installation has connected applications.
type Authorization struct {
	handlers     *Handlers
	connections  *Connections
	applications *Applications
	limits       ConnectionLimits
	appName      string
	now          func() time.Time
}

// NewAuthorization returns the routes of connecting. handlers is the sign-in it leads through, appName the name of the
// installation for the applications.
func NewAuthorization(handlers *Handlers, connections *Connections, applications *Applications, limits ConnectionLimits, appName string) *Authorization {
	return &Authorization{handlers: handlers, connections: connections, applications: applications, limits: limits, appName: appName, now: time.Now}
}

// Connections are the connections the routes make.
func (a *Authorization) Connections() *Connections {
	return a.connections
}

// Endpoint is the address the tokens of a connection hold for: what a person enters in an application.
func (a *Authorization) Endpoint() string {
	return a.handlers.public.MCP()
}

// Register mounts the routes on mux.
func (a *Authorization) Register(mux *http.ServeMux) {
	// Applications look for the document of the endpoint under its path first and at the root then.
	mux.HandleFunc("GET "+urls.ResourceMetadataPath, a.resourceMetadata)
	mux.HandleFunc("GET "+urls.ResourceMetadataRootPath, a.resourceMetadata)
	mux.HandleFunc("GET "+urls.AuthorizationMetadataPath, a.serverMetadata)
	mux.HandleFunc("GET "+AuthorizePath, a.authorize)
	mux.HandleFunc("POST "+authorizeConfirmPath, a.confirm)
	mux.HandleFunc("POST "+TokenPath, a.token)
	mux.HandleFunc("POST "+RevokePath, a.revoke)
}

func (a *Authorization) public() *urls.Public { return a.handlers.public }

// resourceMetadata says where tokens for the MCP endpoint come from (RFC 9728).
func (a *Authorization) resourceMetadata(w http.ResponseWriter, _ *http.Request) {
	writeMetadata(w, map[string]any{
		"resource":                 a.public().MCP(),
		"resource_name":            a.appName,
		"authorization_servers":    []string{a.public().Origin()},
		"scopes_supported":         ConnectionScopes(),
		"bearer_methods_supported": []string{"header"},
	})
}

// serverMetadata says how an application gets a token (RFC 8414): with a code and PKCE, introduced by its document.
func (a *Authorization) serverMetadata(w http.ResponseWriter, _ *http.Request) {
	writeMetadata(w, map[string]any{
		"issuer":                                         a.public().Origin(),
		"authorization_endpoint":                         a.public().Absolute(AuthorizePath),
		"token_endpoint":                                 a.public().Absolute(TokenPath),
		"revocation_endpoint":                            a.public().Absolute(RevokePath),
		"scopes_supported":                               ConnectionScopes(),
		"response_types_supported":                       []string{"code"},
		"response_modes_supported":                       []string{"query"},
		"grant_types_supported":                          []string{"authorization_code", "refresh_token"},
		"code_challenge_methods_supported":               []string{"S256"},
		"token_endpoint_auth_methods_supported":          []string{"none"},
		"revocation_endpoint_auth_methods_supported":     []string{"none"},
		"client_id_metadata_document_supported":          true,
		"authorization_response_iss_parameter_supported": true,
	})
}

func writeMetadata(w http.ResponseWriter, document map[string]any) {
	w.Header().Set("Cache-Control", "public, max-age=300")
	writeJSON(w, http.StatusOK, document)
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	header := w.Header()
	header.Set("Content-Type", "application/json")
	header.Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	// A failed write means whoever asked is gone.
	_ = json.NewEncoder(w).Encode(value)
}

// authorize leads the browser an application sends to the page that asks the person. A browser without a session signs
// in first, and the application is looked up only then: nobody without an account makes the server call an address. It
// goes back to the application only with the person's decision; whatever is wrong with the request, the page says it, so
// that nobody uses this address to lead people elsewhere.
func (a *Authorization) authorize(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	query := r.URL.Query()
	if sealed := query.Get("continue"); sealed != "" {
		// Back from the sign-in: what the application sent then.
		var pending pendingRequest
		if !unseal(a.handlers.box, purposePending, sealed, &pending) || a.now().Unix() >= pending.Expires {
			a.problem(w, r, problemExpired)
			return
		}
		parsed, err := url.ParseQuery(pending.Query)
		if err != nil {
			a.problem(w, r, problemRequest)
			return
		}
		query = parsed
	}
	query, ok := asked(query)
	if !ok {
		a.problem(w, r, problemRequest)
		return
	}
	request, ok := a.parse(query)
	if !ok {
		a.problem(w, r, problemRequest)
		return
	}
	identity, err := a.handlers.sessions.Authenticate(ctx, r)
	if errors.Is(err, ErrNoSession) {
		a.signInFirst(w, r, query)
		return
	}
	if err != nil {
		slog.ErrorContext(ctx, "check session before connecting an application", "requestId", httpx.RequestID(ctx), "error", err)
		a.problem(w, r, problemUnavailable)
		return
	}
	if _, known := a.applications.Known(request.ClientID); !known {
		if allowed, _ := a.limits.Allow(ratelimit.Credentials, identity.AccountID.String()); !allowed {
			a.problem(w, r, problemWait)
			return
		}
	}
	application, err := a.applications.Find(ctx, request.ClientID)
	if err != nil {
		slog.InfoContext(ctx, "application not recognized", "requestId", httpx.RequestID(ctx))
		a.problem(w, r, problemApplication)
		return
	}
	if _, err := application.Returns(request.RedirectURI); err != nil {
		a.problem(w, r, problemReturn)
		return
	}
	request.Name, request.Host = application.Name, application.Host
	request.Expires = a.now().Add(authorizeLifetime).Unix()
	sealed, err := seal(a.handlers.box, purposeRequest, request)
	if err != nil {
		a.problem(w, r, problemUnavailable)
		return
	}
	page := urls.ConnectApplicationPath + "?" + url.Values{"request": {sealed}}.Encode()
	// Whoever has to sign in once more comes back to this address: with a long name of the application on top of a long
	// request, the sign-in would lead elsewhere.
	if len(page) > maxReturnToBytes {
		a.problem(w, r, problemRequest)
		return
	}
	a.handlers.redirect(w, r, page)
}

// asked returns what counts of a request, everything else left out; ok is false where a parameter comes twice, which has
// no one meaning (RFC 6749, 3.1).
func asked(query url.Values) (counts url.Values, ok bool) {
	counts = url.Values{}
	for _, name := range []string{"client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state", "resource"} {
		if len(query[name]) > 1 {
			return nil, false
		}
		if query.Has(name) {
			counts.Set(name, query.Get(name))
		}
	}
	return counts, true
}

// parse reads what an application asks for. The way back and the application itself are checked later.
func (a *Authorization) parse(query url.Values) (ConnectionRequest, bool) {
	request := ConnectionRequest{
		ClientID: query.Get("client_id"), RedirectURI: query.Get("redirect_uri"), State: query.Get("state"),
		Challenge: query.Get("code_challenge"),
	}
	_, challenge := challengeBytes(request.Challenge)
	_, address := returnAddress(request.RedirectURI)
	valid := challenge && address && query.Get("code_challenge_method") == "S256" && query.Get("response_type") == "code" &&
		request.ClientID != "" && len(request.ClientID) <= maxClientIDLength && len(request.State) <= maxStateLength &&
		len(query.Encode()) <= maxRequestLength &&
		query.Get("resource") == a.public().MCP()
	return request, valid
}

// signInFirst leads to the sign-in, and from there back here with what the application sent.
func (a *Authorization) signInFirst(w http.ResponseWriter, r *http.Request, query url.Values) {
	next, err := a.resuming(query)
	if err != nil {
		a.problem(w, r, problemUnavailable)
		return
	}
	a.handlers.toPage(w, r, next, "", false)
}

// resuming is the page that goes on with query after a sign-in: the sign-in leads only to pages of the client, and this
// one goes on to AuthorizePath.
func (a *Authorization) resuming(query url.Values) (string, error) {
	sealed, err := seal(a.handlers.box, purposePending, pendingRequest{Query: query.Encode(), Expires: a.now().Add(authorizeLifetime).Unix()})
	if err != nil {
		return "", err
	}
	return urls.ConnectApplicationPath + "?" + url.Values{"continue": {sealed}}.Encode(), nil
}

func (a *Authorization) problem(w http.ResponseWriter, r *http.Request, problem string) {
	a.handlers.redirect(w, r, urls.ConnectApplicationPath+"?"+url.Values{"problem": {problem}}.Encode())
}

// Request opens what the page that asks holds; ok is false for anything this installation did not seal within the last
// hour.
func (a *Authorization) Request(sealed string) (ConnectionRequest, bool) {
	var request ConnectionRequest
	if !unseal(a.handlers.box, purposeRequest, sealed, &request) || a.now().Unix() >= request.Expires {
		return ConnectionRequest{}, false
	}
	return request, true
}

// confirm takes the person's decision from the page, a form sent as a navigation of the whole page, as the desktop
// app's hand-over does: the answer leads the browser back to the application with the code, which no script of the page
// sees (docs/specification.md 4.2).
func (a *Authorization) confirm(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	// Only a navigation of a whole window gets the answer, which holds the code: browsers say what a request is for, and
	// no script can say otherwise. One that fetches the answer, or loads it into a frame, could read it.
	if !a.public().OriginAllowed(r.Header.Get("Origin")) || r.Header.Get("Sec-Fetch-Dest") != "document" {
		apierror.Write(w, r, apierror.OriginRejected())
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxConfirmBytes)
	if err := r.ParseForm(); err != nil {
		a.problem(w, r, problemRequest)
		return
	}
	form := r.PostForm
	sealed := form.Get("request")
	request, ok := a.Request(sealed)
	if !ok {
		a.problem(w, r, problemExpired)
		return
	}
	if form.Get("decision") != "allow" {
		a.leave(w, r, request, url.Values{"error": {"access_denied"}})
		return
	}
	// The page asks again. What the person chose is not in the address: the page keeps it itself, since anybody can make
	// a link that has something chosen already.
	ask := func(problem string) {
		a.handlers.redirect(w, r, urls.ConnectApplicationPath+"?"+url.Values{"request": {sealed}, "problem": {problem}}.Encode())
	}
	identity, err := a.handlers.sessions.Authenticate(ctx, r)
	if errors.Is(err, ErrNoSession) {
		// Signed out since the page loaded: the page offers the sign-in. Not a redirect there, which the browser would
		// check against the form-action of the page (web.go) where a provider signs people in.
		ask(problemSignIn)
		return
	}
	if err != nil {
		slog.ErrorContext(ctx, "check session for a connection", "requestId", httpx.RequestID(ctx), "error", err)
		ask(problemUnavailable)
		return
	}
	if form.Get("account") != identity.AccountID.String() {
		ask(problemAccount)
		return
	}
	if allowed, _ := a.limits.Allow(ratelimit.Credentials, identity.AccountID.String()); !allowed {
		ask(problemWait)
		return
	}
	consent := Consent{
		Application: Application{ClientID: request.ClientID, Name: request.Name, Host: request.Host},
		RedirectURI: request.RedirectURI, Resource: a.public().MCP(), Challenge: request.Challenge,
		SpaceIDs: spaceIDs(form["space"]), Write: form.Get("write") == "true",
	}
	code, err := a.connections.Allow(WithBrowser(ctx, r), identity, consent, form.Get("password"))
	switch {
	case errors.Is(err, ErrNoSession), errors.Is(err, ErrReauthenticationRequired):
		ask(problemSignIn)
	case errors.Is(err, ErrPasswordRequired):
		ask(problemPasswordRequired)
	case errors.Is(err, ErrInvalidCredentials):
		ask(problemPassword)
	case errors.Is(err, ErrNoSpaceChosen):
		ask(problemSpaces)
	case errors.Is(err, ErrTooManyConnections):
		ask(problemLimit)
	case err != nil:
		slog.ErrorContext(ctx, "allow a connection", "requestId", httpx.RequestID(ctx), "error", err)
		ask(problemUnavailable)
	default:
		a.leave(w, r, request, url.Values{"code": {code}})
	}
}

// spaceIDs reads the Spaces chosen on the page; what is no ID stays in the list as one nobody has, so that a choice
// that cannot be read allows nothing instead of less than the person saw.
func spaceIDs(values []string) []uuid.UUID {
	ids := make([]uuid.UUID, 0, len(values))
	for _, value := range values {
		id, err := uuid.Parse(value)
		if err != nil {
			id = uuid.Nil
		}
		if !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}
	return ids
}

// leaving is the answer that leads the browser back to an application: a page of its own that goes on at once, with the
// address as a link where a browser does not. No redirect: browsers check every redirect that follows a form against the
// form-action of its page, also those of the application's own address to wherever it goes on. leavingPolicy gives it an
// origin of its own (sandbox), so that no script of the installation's reads it from another window; allow-scripts is what
// lets a page in a sandbox go on by itself, and with nothing to load it runs none.
const leaving = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta http-equiv="refresh" content="0; url=%[1]s"><title>%[2]s</title></head>
<body><p><a href="%[1]s">%[2]s</a></p></body></html>
`

const leavingPolicy = "sandbox allow-scripts allow-top-navigation; default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

// leave leads the browser back to the application with answer, its state and who answers (RFC 9207).
func (a *Authorization) leave(w http.ResponseWriter, r *http.Request, request ConnectionRequest, answer url.Values) {
	address, ok := returnAddress(request.RedirectURI)
	if !ok {
		a.problem(w, r, problemReturn)
		return
	}
	if request.State != "" {
		answer.Set("state", request.State)
	}
	answer.Set("iss", a.public().Origin())
	// What the address carries already stays as the application wrote it.
	if address.RawQuery != "" {
		address.RawQuery += "&"
	}
	address.RawQuery += answer.Encode()
	header := w.Header()
	header.Set("Cache-Control", "no-store")
	header.Set("Content-Type", "text/html; charset=utf-8")
	header.Set("Content-Security-Policy", leavingPolicy)
	header.Set("Referrer-Policy", "no-referrer")
	header.Set("X-Content-Type-Options", "nosniff")
	// The address is https, or http on the person's own computer (returnAddress), and visible ASCII. A failed write means
	// the browser is gone.
	_, _ = fmt.Fprintf(w, leaving, html.EscapeString(address.String()), html.EscapeString(request.Name))
}

// tokenError is how the token endpoint refuses, in the words of OAuth 2.1 (RFC 6749, 5.2; RFC 8707), which the
// applications know, instead of the error format of the API.
type tokenError struct {
	Error       string `json:"error"`
	Description string `json:"error_description,omitempty"`
}

func (a *Authorization) refuse(w http.ResponseWriter, r *http.Request, err error) {
	w.Header().Set("Cache-Control", "no-store")
	switch {
	case errors.Is(err, ErrInvalidGrant):
		writeJSON(w, http.StatusBadRequest, tokenError{Error: "invalid_grant", Description: "the code or token does not hold"})
	case errors.Is(err, ErrInvalidTarget):
		writeJSON(w, http.StatusBadRequest, tokenError{Error: "invalid_target", Description: "tokens hold only for " + a.public().MCP()})
	default:
		slog.ErrorContext(r.Context(), "exchange with a connected application", "requestId", httpx.RequestID(r.Context()), "error", err)
		writeJSON(w, http.StatusInternalServerError, tokenError{Error: "server_error"})
	}
}

// exchangeForm reads what an application sends to TokenPath or RevokePath. Each parameter counts once.
func exchangeForm(w http.ResponseWriter, r *http.Request) (url.Values, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, maxTokenBytes)
	if err := r.ParseForm(); err != nil {
		return nil, false
	}
	for _, values := range r.PostForm {
		if len(values) > 1 {
			return nil, false
		}
	}
	return r.PostForm, true
}

func invalidExchange(w http.ResponseWriter, code, description string) {
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusBadRequest, tokenError{Error: code, Description: description})
}

// token exchanges a code or a refresh token. The application calls it itself, without a cookie; no page of another
// origin reads the answer.
func (a *Authorization) token(w http.ResponseWriter, r *http.Request) {
	form, ok := exchangeForm(w, r)
	if !ok {
		invalidExchange(w, "invalid_request", "the request cannot be read")
		return
	}
	var tokens ConnectionTokens
	var err error
	switch form.Get("grant_type") {
	case "authorization_code":
		tokens, err = a.connections.Exchange(r.Context(), form.Get("code"), form.Get("client_id"), form.Get("redirect_uri"),
			form.Get("resource"), form.Get("code_verifier"))
	case "refresh_token":
		tokens, err = a.connections.Refresh(r.Context(), form.Get("refresh_token"), form.Get("client_id"), form.Get("resource"), a.public().MCP())
	case "":
		invalidExchange(w, "invalid_request", "grant_type is missing")
		return
	default:
		invalidExchange(w, "unsupported_grant_type", "authorization_code and refresh_token are supported")
		return
	}
	if err != nil {
		a.refuse(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{
		"access_token":  tokens.Access,
		"token_type":    "Bearer",
		"expires_in":    int(tokens.ExpiresIn.Seconds()),
		"refresh_token": tokens.Refresh,
		"scope":         strings.Join(tokens.Scopes, " "),
	})
}

// revoke takes back what an application no longer wants (RFC 7009). The answer is the same whether the value was a
// token or not.
func (a *Authorization) revoke(w http.ResponseWriter, r *http.Request) {
	form, ok := exchangeForm(w, r)
	if !ok || form.Get("token") == "" {
		invalidExchange(w, "invalid_request", "token is missing")
		return
	}
	if err := a.connections.Revoke(r.Context(), form.Get("token")); err != nil {
		a.refuse(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
}

// Page is what the page that asks shows, for the person of a session.
type Page struct {
	Request      ConnectionRequest
	Spaces       []ConnectableSpace
	Confirmation Confirmation
}

// Page returns what the page that asks shows; ok is false once the request has run out.
func (a *Authorization) Page(ctx context.Context, identity Identity, sealed string) (page Page, ok bool, err error) {
	if page.Request, ok = a.Request(sealed); !ok {
		return Page{}, false, nil
	}
	if page.Spaces, err = a.connections.Spaces(ctx, identity.AccountID); err != nil {
		return Page{}, false, err
	}
	if page.Confirmation, err = a.connections.builtIn.ConfirmationOf(ctx, identity.AccountID, identity.SessionID); err != nil {
		return Page{}, false, err
	}
	return page, true, nil
}
