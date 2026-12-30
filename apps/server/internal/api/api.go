// Package api implements the operations of openapi/openapi.yaml. The interface comes from the generated
// package openapi; a new route starts in the YAML file (task server:generate). The handlers here only
// translate: who asks, what they sent, and which response object carries the answer. Rules live in the
// packages behind them.
package api

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/accounts"
	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/buildinfo"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/clienterrors"
	"github.com/u-nik/nacho-chat/apps/server/internal/commands"
	"github.com/u-nik/nacho-chat/apps/server/internal/imports"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/pictures"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/slack"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/workflows"
)

// csrfHeader must be present on every writing request. A page of another origin cannot set it without a
// preflight, which the server never grants.
const csrfHeader = "X-Nacho-Csrf"

// maxBodyBytes bounds the body of a request. The generated code reads a body before the session is
// checked, so this bound is what keeps a stranger from making the server read without end. Only the answers
// to a form, the file of a workflow and the channels of an import may be larger (largerBodies); a longer body cannot be
// read and is answered as invalid_request, also a workflow whose steps together are larger.
const maxBodyBytes = 64 << 10

// maxAnswersBytes bounds a body that carries the answers to a form: chat.MaxFormFields answers of up to
// chat.MaxFormLongTextLength characters, each up to four bytes in UTF-8, with room for the keys and the JSON
// around them.
const maxAnswersBytes = chat.MaxFormFields*chat.MaxFormLongTextLength*4 + 16<<10

// maxWorkflowFileBytes bounds a body that carries the file of a workflow as a string (WorkflowSource.file): a JSON file
// written as a string takes two bytes at the most for each of its own, for a quote, a backslash, a line break or a tab,
// with room for the rest of the request.
const maxWorkflowFileBytes = workflows.MaxFileBytes*2 + 16<<10

// maxSelectionBytes bounds a body that carries the channels an import shall write (SpaceImportSelection): as many as a
// Space may have, each with its ID in Slack and a name of chat.MaxChannelNameLength characters. JSON takes up to twelve
// bytes for a character, as two escapes. With room for the keys and the JSON around them.
const maxSelectionBytes = chat.MaxChannelsPerSpace*(slack.MaxID+chat.MaxChannelNameLength*12+64) + 1<<10

// largerBodies lists the routes whose body may be larger than maxBodyBytes, by the pattern they are mounted
// under. A picture instead of JSON is read by the operation itself, after the session is checked; one byte
// more than a picture may have lets it tell a picture that is too large from one that just fits. The answers
// to a form, the file a workflow is made from and the channels of an import are JSON that, within their limits, can be
// larger.
var largerBodies = map[string]int64{
	"PUT /api/v1/account/avatar":                                                                    pictures.MaxBytes + 1,
	"PUT /api/v1/spaces/{spaceId}/icon":                                                             pictures.MaxBytes + 1,
	"PUT /api/v1/spaces/{spaceId}/members/{memberId}/avatar":                                        pictures.MaxBytes + 1,
	"PUT /api/v1/spaces/{spaceId}/bots/{botId}/picture":                                             pictures.MaxBytes + 1,
	"POST /api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}/submissions": maxAnswersBytes,
	"POST /api/v1/spaces/{spaceId}/conversations/{conversationId}/workflow-runs":                    maxAnswersBytes,
	"POST /api/v1/spaces/{spaceId}/workflows":                                                       maxWorkflowFileBytes,
	"POST /api/v1/spaces/{spaceId}/emoji":                                                           pictures.EmojiBytes + 1,
	"PUT /api/v1/spaces/{spaceId}/imports/{importId}/selection":                                     maxSelectionBytes,
}

func limitBody(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		limit, larger := largerBodies[r.Pattern]
		if !larger {
			limit = maxBodyBytes
		}
		r.Body = http.MaxBytesReader(w, r.Body, limit)
		next.ServeHTTP(w, r)
	})
}

// publicOperations need no session. Everything else is protected, so a new operation is closed until it
// is listed here; a test compares the list with `security: []` in the API description.
var publicOperations = map[string]bool{
	"GetVersion": true,
	// The built-in sign-in (sign_in.go): before there is a session.
	"GetCaptchaChallenge":        true,
	"CreateRegistration":         true,
	"CreateSignIn":               true,
	"CreateSignInCode":           true,
	"CreatePasskeyChallenge":     true,
	"CreateSignInPasskey":        true,
	"CreatePasswordReset":        true,
	"CreatePassword":             true,
	"CreateEmailConfirmation":    true,
	"CreateIdentityLookup":       true,
	"CreateIdentityRejection":    true,
	"CreateIdentityConfirmation": true,
	// The errors of the web client (client_errors.go), also of the pages before the sign-in.
	"CreateClientError": true,
}

// signInOperations need no session but are closed to tokens (x-token: forbidden): a bot does not sign in, and an
// answer to a request with a token never sets a cookie (docs/specification.md 5.3). Nor does a bot run the web client.
var signInOperations = map[string]bool{
	"GetCaptchaChallenge":        true,
	"CreateRegistration":         true,
	"CreateSignIn":               true,
	"CreateSignInCode":           true,
	"CreatePasskeyChallenge":     true,
	"CreateSignInPasskey":        true,
	"CreatePasswordReset":        true,
	"CreatePassword":             true,
	"CreateEmailConfirmation":    true,
	"CreateIdentityLookup":       true,
	"CreateIdentityRejection":    true,
	"CreateIdentityConfirmation": true,
	"CreateClientError":          true,
}

// Limits brakes frequent actions (ratelimit.Set): Allow takes one action of a class for an account,
// AllowToken one for a bot's token with half the burst, or each says how long it has to wait. Return gives back one that
// Allow took and that does not count after all.
type Limits interface {
	Allow(class ratelimit.Class, key string) (bool, time.Duration)
	Return(class ratelimit.Class, key string)
	AllowToken(class ratelimit.Class, key string) (bool, time.Duration)
}

// Tokens finds the bot behind a token and notes when the token was last used (auth.BotTokens).
type Tokens interface {
	Lookup(ctx context.Context, value string) (auth.Token, error)
	Touch(ctx context.Context, token auth.Token) error
}

// limitedOperations are the frequent actions, each braked per account in a bucket of its class
// (docs/specification.md 5.7). Rare ones are counted exactly where they are stored.
var limitedOperations = map[string]ratelimit.Class{
	"CreateMessage":          ratelimit.Messages,
	"CreateReply":            ratelimit.Messages,
	"UpdateMessage":          ratelimit.Messages,
	"DeleteMessage":          ratelimit.Messages,
	"DeleteFile":             ratelimit.Messages,
	"CreateScheduledMessage": ratelimit.Messages,
	"UpdateScheduledMessage": ratelimit.Messages,
	"DeleteScheduledMessage": ratelimit.Messages,
	"PutDraft":               ratelimit.Drafts,
	"DeleteDraft":            ratelimit.Drafts,
	"PutThreadDraft":         ratelimit.Drafts,
	"DeleteThreadDraft":      ratelimit.Drafts,
	"DeleteLinkPreview":      ratelimit.Messages,
	"GetMessageForm":         ratelimit.Messages,
	"CreateFormSubmission":   ratelimit.Messages,
	"RunCommand":             ratelimit.Commands,
	// What /status does, in the same bucket.
	"PutCustomStatus":    ratelimit.Commands,
	"DeleteCustomStatus": ratelimit.Commands,
	// Each of these calls the address of an event subscription from api, as a command calls its system.
	"CreateEventSubscription":        ratelimit.Commands,
	"UpdateEventSubscription":        ratelimit.Commands,
	"PutEventSubscriptionActivation": ratelimit.Commands,
	"CreateEventDelivery":            ratelimit.Commands,
	"SearchMessages":                 ratelimit.Search,
	"PutReaction":                    ratelimit.Reactions,
	"DeleteReaction":                 ratelimit.Reactions,
	"PutPin":                         ratelimit.Reactions,
	"PutSavedMessage":                ratelimit.Reactions,
	"DeleteSavedMessage":             ratelimit.Reactions,
	"PutFavorite":                    ratelimit.Reactions,
	"DeleteFavorite":                 ratelimit.Reactions,
	// Starting a call writes its entry in the history; joining one asks for a token each time.
	"StartCall":                   ratelimit.Messages,
	"CreateCallToken":             ratelimit.Reactions,
	"DeletePin":                   ratelimit.Reactions,
	"CreateConversationLink":      ratelimit.Reactions,
	"UpdateConversationLink":      ratelimit.Reactions,
	"PutConversationLinkPosition": ratelimit.Reactions,
	"DeleteConversationLink":      ratelimit.Reactions,
	"CreateMessageChoice":         ratelimit.Reactions,
	"ListMembers":                 ratelimit.Members,
	"ListAuditEvents":             ratelimit.Members,
	"ListConversationFiles":       ratelimit.Members,
	"PutAccountAvatar":            ratelimit.Pictures,
	"DeleteAccountAvatar":         ratelimit.Pictures,
	"PutSpaceIcon":                ratelimit.Pictures,
	"DeleteSpaceIcon":             ratelimit.Pictures,
	"PutMemberAvatar":             ratelimit.Pictures,
	"DeleteMemberAvatar":          ratelimit.Pictures,
	"PutBotPicture":               ratelimit.Pictures,
	"DeleteBotPicture":            ratelimit.Pictures,
	"CreateCustomEmoji":           ratelimit.Pictures,
	"DeleteCustomEmoji":           ratelimit.Pictures,
	"PutNotificationLevel":        ratelimit.Notifications,
	"PutKeywords":                 ratelimit.Notifications,
	"PutPushSubscription":         ratelimit.Notifications,
	"DeletePushSubscription":      ratelimit.Notifications,
	"ListNotifications":           ratelimit.Notifications,
	"GetNotification":             ratelimit.Notifications,
	"GetSavedMessageNotification": ratelimit.Notifications,
	"GetAccountExport":            ratelimit.Exports,
	"GetSpaceExport":              ratelimit.Exports,
	"CreateWorkflowRun":           ratelimit.Workflows,
	"PutAccountPassword":          ratelimit.Credentials,
	"CreateEmailChange":           ratelimit.Credentials,
	"CreateOneTimeCodeSetup":      ratelimit.Credentials,
	"PutOneTimeCodes":             ratelimit.Credentials,
	"DeleteOneTimeCodes":          ratelimit.Credentials,
	"CreateRecoveryCodes":         ratelimit.Credentials,
	// Its preparation counts for CreatePasskey as well, which checks one answer for each: whoever is let begin is let
	// finish, with a passkey already on the device.
	"CreatePasskeySetup":    ratelimit.Credentials,
	"DeletePasskey":         ratelimit.Credentials,
	"CreateIdentityLink":    ratelimit.Credentials,
	"DeleteAccountIdentity": ratelimit.Credentials,
	// Per session, and without one per address (allowReport).
	"CreateClientError":             ratelimit.ClientErrors,
	"ListPlatformSpaces":            ratelimit.Administration,
	"GetPlatformSpace":              ratelimit.Administration,
	"PutPlatformSpaceSuspension":    ratelimit.Administration,
	"DeletePlatformSpaceSuspension": ratelimit.Administration,
	"PutPlatformSpaceDeletion":      ratelimit.Administration,
	"CreatePlatformAccountLookup":   ratelimit.Administration,
}

// followingPages are the classes whose pages after the first go in a bucket of their own: reading the member
// list of a large space to the end is one look at it, not a hundred actions.
var followingPages = map[ratelimit.Class]ratelimit.Class{
	ratelimit.Members: ratelimit.MemberPages,
}

// followingPage tells a page after the first of a plain list: one with a cursor and without a search. An
// empty cursor starts from the front, and a search is asked again whenever the typing rests; both stay in
// the bucket of the list itself.
func followingPage(r *http.Request) bool {
	query := r.URL.Query()
	return query.Get("cursor") != "" && query.Get("query") == ""
}

type Server struct {
	sessions *auth.Manager
	// builtIn is the sign-in of the installation (docs/specification.md 5.3); without it, its operations answer
	// not_found.
	builtIn *auth.BuiltIn
	// authorization connects applications (docs/specification.md 3.30); nil where the installation has none, and then its
	// operations answer not_found.
	authorization *auth.Authorization
	box           *secret.Box
	accounts      *accounts.Service
	spaces        *spaces.Service
	chat          *chat.Service
	commands      *commands.Service
	workflows     *workflows.Service
	imports       *imports.Service
	// clientErrors takes the reports of the web client; nil where the installation wants none, and then the operation
	// answers not_found.
	clientErrors *clienterrors.Log
}

var _ openapi.StrictServerInterface = (*Server)(nil)

// register mounts the API on mux, everything under /api/, and the calls of incoming webhooks, the answers of custom
// commands and the calls of the addresses of workflows under /hooks/. Paths there that no operation claims answer in the uniform error format instead of
// falling through to the web client. tokens finds the bots behind tokens; limits brakes the frequent actions, nil
// leaves them free; trustedProxies is how many proxies the installation names in front of api (sign_in_brake.go); caller calls the systems of custom commands, nil where the installation runs none; clientErrors
// takes the errors of the web client, nil where the installation wants no reports.
func register(mux *http.ServeMux, sessions *auth.Manager, builtIn *auth.BuiltIn, authorization *auth.Authorization, box *secret.Box, tokens Tokens, public *urls.Public, limits Limits, trustedProxies int, accountService *accounts.Service, spaceService *spaces.Service, chatService *chat.Service, caller commands.Caller, workflowService *workflows.Service, importService *imports.Service, clientErrors *clienterrors.Log) *Connected {
	server := &Server{
		sessions: sessions, builtIn: builtIn, authorization: authorization, box: box, accounts: accountService, spaces: spaceService, chat: chatService,
		commands: commands.NewService(accountService, spaceService, chatService, caller), workflows: workflowService, imports: importService,
		clientErrors: clientErrors,
	}
	guard := &guard{sessions: sessions, tokens: tokens, public: public, limits: limits, trustedProxies: trustedProxies, brakedSignIn: builtIn.CountBraked}
	strict := openapi.NewStrictHandlerWithOptions(server, []openapi.StrictMiddlewareFunc{guard.middleware},
		openapi.StrictHTTPServerOptions{
			RequestErrorHandlerFunc:  guard.unreadable("request cannot be read"),
			ResponseErrorHandlerFunc: apierror.Write,
		})
	routes := http.NewServeMux()
	openapi.HandlerWithOptions(strict, openapi.StdHTTPServerOptions{
		BaseRouter:       routes,
		Middlewares:      []openapi.MiddlewareFunc{limitBody},
		ErrorHandlerFunc: guard.unreadable("parameter is invalid"),
	})
	routes.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		apierror.Write(w, r, apierror.NotFound())
	})
	if clientErrors != nil {
		routes.Handle("POST "+urls.PolicyReportsPath, policyReports(clientErrors, public, guard))
	}
	mux.Handle("/api/", noPage(routes))
	// The operations of the built-in sign-in lie under /auth/, next to the routes that lead the browser there.
	for _, pattern := range SignInPaths {
		mux.Handle(pattern, noPage(routes))
	}
	registerHooks(mux, spaceService, workflowService, limits)
	return &Connected{guard: guard, server: server}
}

// noPage marks every answer under /api/ before anything else runs: also those that never reach an
// operation, because a parameter or the body cannot be read or no operation claims the path.
func noPage(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		header := w.Header()
		// An operation that may be kept says so itself.
		header.Set("Cache-Control", "no-store")
		// No answer of the API is a page: a browser takes each for what its type says and runs nothing in
		// it, also when somebody opens the address of a picture in a tab of its own.
		header.Set("X-Content-Type-Options", "nosniff")
		header.Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; sandbox")
		next.ServeHTTP(w, r)
	})
}

type guard struct {
	sessions *auth.Manager
	tokens   Tokens
	public   *urls.Public
	limits   Limits
	// trustedProxies is how many proxies the installation names in front of api, 0 for none named.
	trustedProxies int
	// brakedSignIn counts a sign-in that the brake refused, next to those the sign-in refuses itself.
	brakedSignIn func()
}

func safeMethod(method string) bool {
	return method == http.MethodGet || method == http.MethodHead || method == http.MethodOptions
}

type languageKey struct{}

// middleware runs before every operation: first the checks that need no database (origin and CSRF header
// of writing requests), then the session, then the rate limit of the account. A request with a bot's token
// goes its own way (asBot); one with a token and a session cookie is refused, so that nobody can tell which
// of the two it acts as (docs/specification.md 5.3).
func (g *guard) middleware(next openapi.StrictHandlerFunc, operationID string) openapi.StrictHandlerFunc {
	return func(ctx context.Context, w http.ResponseWriter, r *http.Request, request any) (any, error) {
		if value, presented := auth.PresentedToken(r); presented {
			if auth.HasSessionCookie(r) {
				return nil, apierror.InvalidRequest("a request carries the session cookie or a token, not both")
			}
			return g.asBot(ctx, w, r, request, next, operationID, value)
		}
		if !safeMethod(r.Method) {
			if r.Header.Get(csrfHeader) != "1" || !g.public.OriginAllowed(r.Header.Get("Origin")) {
				return nil, apierror.OriginRejected()
			}
		}
		if publicOperations[operationID] {
			// Reports of errors count as frequent actions; what takes a password or a code counts its failures (braked).
			if class, limited := limitedOperations[operationID]; limited {
				if allowed, wait := g.allowReport(ctx, r, class); !allowed {
					return nil, apierror.RateLimited(wait)
				}
			}
			return g.beforeSession(ctx, w, r, request, next, operationID)
		}
		identity, err := g.session(ctx, r)
		if err != nil {
			return nil, err
		}
		if class, limited := limitedOperations[operationID]; limited && g.limits != nil {
			if pages, ok := followingPages[class]; ok && followingPage(r) {
				class = pages
			}
			if allowed, wait := g.limits.Allow(class, identity.AccountID.String()); !allowed {
				return nil, apierror.RateLimited(wait)
			}
		}
		ctx = context.WithValue(ctx, languageKey{}, locale.FromAcceptLanguage(r.Header.Get("Accept-Language")))
		// A password in the settings counts on the counter of the browser, where the account is known in it.
		ctx = auth.WithBrowser(ctx, r)
		// A few operations of a signed-in person set a cookie too, such as the intent to link a provider.
		jar := &cookieJar{}
		ctx = context.WithValue(ctx, cookieJarKey{}, jar)
		response, err := next(auth.WithIdentity(ctx, identity), w, r, request)
		if err == nil {
			jar.write(w)
		}
		return response, err
	}
}

// session returns whose session the request carries. To everybody but platform admins, the administration does not exist
// (docs/specification.md 3.37); it goes by the path, so that no operation there can be forgotten.
func (g *guard) session(ctx context.Context, r *http.Request) (auth.Identity, error) {
	identity, err := g.sessions.Authenticate(ctx, r)
	if errors.Is(err, auth.ErrNoSession) {
		return auth.Identity{}, apierror.Unauthenticated()
	}
	if err != nil {
		return auth.Identity{}, err
	}
	if !identity.PlatformAdmin && strings.HasPrefix(r.URL.Path, platformRoute) {
		return auth.Identity{}, apierror.NotFound()
	}
	return identity, nil
}

// unreadable answers a request whose parameters or body cannot be read. No operation runs for one, and middleware
// neither, so who asks for the administration is looked at here.
func (g *guard) unreadable(message string) func(w http.ResponseWriter, r *http.Request, _ error) {
	return func(w http.ResponseWriter, r *http.Request, _ error) {
		var answer error = apierror.InvalidRequest(message)
		if strings.HasPrefix(r.URL.Path, platformRoute) {
			if _, err := g.session(r.Context(), r); err != nil {
				answer = err
			}
		}
		apierror.Write(w, r, answer)
	}
}

// beforeSession runs an operation that needs no session. It hands the operation the language of the browser, the accounts
// known in it, the session it holds, for a sign-in to replace and for the link of a sign-in through a provider to see,
// and a jar for the cookies it sets, which go out with its answer. Failures count for the IP address (braked).
func (g *guard) beforeSession(ctx context.Context, w http.ResponseWriter, r *http.Request, request any, next openapi.StrictHandlerFunc, operationID string) (any, error) {
	jar := &cookieJar{}
	ctx = context.WithValue(ctx, cookieJarKey{}, jar)
	ctx = context.WithValue(ctx, languageKey{}, locale.FromAcceptLanguage(r.Header.Get("Accept-Language")))
	ctx = auth.WithBrowser(ctx, r)
	ctx = context.WithValue(ctx, previousSessionKey{}, func() { g.sessions.EndReplaced(ctx, r) })
	ctx = context.WithValue(ctx, browserSessionKey{}, func() (auth.Identity, error) { return g.sessions.Authenticate(ctx, r) })
	response, err := g.braked(ctx, r, operationID, func() (any, error) { return next(ctx, w, r, request) })
	if err != nil {
		return response, err
	}
	jar.write(w)
	return response, nil
}

type previousSessionKey struct{}

// browserSessionKey holds how an operation that needs no session learns of the one the browser has all the same.
type browserSessionKey struct{}

// asBot authenticates a request with a bot's token. It needs neither the CSRF header nor an allowed origin:
// a token is no ambient credential that a page of another origin could make a browser send. What it may do
// is the operation's scope (operationScopes); whatever only a person may do is forbidden to it, whatever
// the token. Its frequent actions count in buckets of the token, at half the burst of a person.
func (g *guard) asBot(ctx context.Context, w http.ResponseWriter, r *http.Request, request any, next openapi.StrictHandlerFunc, operationID, value string) (any, error) {
	if signInOperations[operationID] {
		return nil, apierror.Forbidden()
	}
	if publicOperations[operationID] {
		return next(ctx, w, r, request)
	}
	if g.tokens == nil {
		return nil, apierror.Unauthenticated()
	}
	token, err := g.tokens.Lookup(ctx, value)
	if errors.Is(err, auth.ErrNoToken) {
		w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
		return nil, apierror.Unauthenticated()
	}
	if err != nil {
		return nil, err
	}
	scope, open := operationScopes[operationID]
	if !open {
		return nil, apierror.Forbidden()
	}
	if !token.Allows(string(scope)) {
		w.Header().Set("WWW-Authenticate", `Bearer error="insufficient_scope", scope="`+string(scope)+`"`)
		return nil, apierror.InsufficientScope(string(scope))
	}
	if class, limited := limitedOperations[operationID]; limited && g.limits != nil {
		if pages, ok := followingPages[class]; ok && followingPage(r) {
			class = pages
		}
		if allowed, wait := g.limits.AllowToken(class, token.ID.String()); !allowed {
			return nil, apierror.RateLimited(wait)
		}
	}
	// When the token was last used is worth a note, not a refused request: the operation reads and writes
	// in transactions of its own.
	if err := g.tokens.Touch(ctx, token); err != nil {
		slog.WarnContext(ctx, "note use of token", "tokenId", token.ID, "error", err)
	}
	ctx = context.WithValue(ctx, languageKey{}, locale.FromAcceptLanguage(r.Header.Get("Accept-Language")))
	return next(auth.WithIdentity(ctx, auth.Identity{Token: &token}), w, r, request)
}

// actor returns who asks: the account of the session, the language its browser prefers and whether the
// session belongs to a platform admin; the bot whose token the request carries; or the person an application acts as,
// who is never a platform admin there.
func actor(ctx context.Context) (spaces.Actor, error) {
	identity, ok := auth.IdentityFrom(ctx)
	if !ok {
		return spaces.Actor{}, apierror.Unauthenticated()
	}
	language, _ := ctx.Value(languageKey{}).(string)
	if identity.Token != nil {
		return spaces.Actor{Bot: identity.Token.MemberID, Language: language}, nil
	}
	if identity.Connection != nil {
		return spaces.Actor{AccountID: identity.AccountID, Connection: identity.Connection.ID, Language: language}, nil
	}
	return spaces.Actor{AccountID: identity.AccountID, Language: language, PlatformAdmin: identity.PlatformAdmin}, nil
}

// caller returns whose profile a request is about.
func caller(who spaces.Actor) accounts.Caller {
	return accounts.Caller{AccountID: who.AccountID, PlatformAdmin: who.PlatformAdmin}
}

func missingBody() error {
	return apierror.InvalidRequest("request body is missing")
}

// GetVersion names the build. The desktop app takes an object with a non-empty `build` as the sign of an installation
// of Nacho (apps/desktop/src-tauri/src/check.rs, is_version).
func (s *Server) GetVersion(context.Context, openapi.GetVersionRequestObject) (openapi.GetVersionResponseObject, error) {
	return openapi.GetVersion200JSONResponse{Build: buildinfo.Build}, nil
}

func (s *Server) GetAccount(ctx context.Context, _ openapi.GetAccountRequestObject) (openapi.GetAccountResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	account, err := s.accounts.Get(ctx, caller(who))
	if err != nil {
		return nil, err
	}
	return openapi.GetAccount200JSONResponse{Body: account, Headers: openapi.GetAccount200ResponseHeaders{ETag: account.Etag}}, nil
}

func (s *Server) UpdateAccount(ctx context.Context, request openapi.UpdateAccountRequestObject) (openapi.UpdateAccountResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	account, err := s.accounts.Update(ctx, caller(who), request.Params.IfMatch, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.UpdateAccount200JSONResponse{Body: account, Headers: openapi.UpdateAccount200ResponseHeaders{ETag: account.Etag}}, nil
}

func (s *Server) DeleteSession(ctx context.Context, _ openapi.DeleteSessionRequestObject) (openapi.DeleteSessionResponseObject, error) {
	identity, ok := auth.IdentityFrom(ctx)
	if !ok || identity.Token != nil {
		return nil, apierror.Unauthenticated()
	}
	if err := s.sessions.End(ctx, identity.SessionID); err != nil {
		return nil, err
	}
	return openapi.DeleteSession204Response{
		Headers: openapi.DeleteSession204ResponseHeaders{SetCookie: auth.ExpiredSessionCookie().String()},
	}, nil
}
