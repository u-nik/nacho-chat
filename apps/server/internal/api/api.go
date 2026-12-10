// Package api implements the operations of openapi/openapi.yaml. The interface comes from the generated
// package openapi; a new route starts in the YAML file (task server:generate). The handlers here only
// translate: who asks, what they sent, and which response object carries the answer. Rules live in the
// packages behind them.
package api

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/accounts"
	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/buildinfo"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/commands"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/pictures"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// csrfHeader must be present on every writing request. A page of another origin cannot set it without a
// preflight, which the server never grants.
const csrfHeader = "X-Nacho-Csrf"

// maxBodyBytes bounds the body of a request. The generated code reads a body before the session is
// checked, so this bound is what keeps a stranger from making the server read without end. Nothing the API
// takes as JSON comes close to it; a longer body cannot be read and is answered as invalid_request.
const maxBodyBytes = 64 << 10

// largerBodies lists the routes whose body is a picture instead of JSON, by the pattern they are mounted
// under. Their body is read by the operation itself, after the session is checked; one byte more than a
// picture may have lets it tell a picture that is too large from one that just fits.
var largerBodies = map[string]int64{
	"PUT /api/v1/account/avatar":                             pictures.MaxBytes + 1,
	"PUT /api/v1/spaces/{spaceId}/icon":                      pictures.MaxBytes + 1,
	"PUT /api/v1/spaces/{spaceId}/members/{memberId}/avatar": pictures.MaxBytes + 1,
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
}

// Limits brakes frequent actions (ratelimit.Set): Allow takes one action of a class for an account, or says
// how long it has to wait.
type Limits interface {
	Allow(class ratelimit.Class, key string) (bool, time.Duration)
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
	"RunCommand":             ratelimit.Commands,
	"SearchMessages":         ratelimit.Search,
	"PutReaction":            ratelimit.Reactions,
	"DeleteReaction":         ratelimit.Reactions,
	"PutPin":                 ratelimit.Reactions,
	"DeletePin":              ratelimit.Reactions,
	"ListMembers":            ratelimit.Members,
	"ListAuditEvents":        ratelimit.Members,
	"PutAccountAvatar":       ratelimit.Pictures,
	"DeleteAccountAvatar":    ratelimit.Pictures,
	"PutSpaceIcon":           ratelimit.Pictures,
	"DeleteSpaceIcon":        ratelimit.Pictures,
	"PutMemberAvatar":        ratelimit.Pictures,
	"DeleteMemberAvatar":     ratelimit.Pictures,
	"PutNotificationLevel":   ratelimit.Notifications,
	"PutPushSubscription":    ratelimit.Notifications,
	"DeletePushSubscription": ratelimit.Notifications,
	"ListNotifications":      ratelimit.Notifications,
	"GetNotification":        ratelimit.Notifications,
	"GetAccountExport":       ratelimit.Exports,
	"GetSpaceExport":         ratelimit.Exports,
}

// followingPages are the operations whose pages after the first go in a bucket of their own: reading the
// member list of a large space to the end is one look at it, not a hundred actions. The audit log shares the
// class of the member list, but each of its pages is loaded on request and counts there.
var followingPages = map[string]ratelimit.Class{
	"ListMembers": ratelimit.MemberPages,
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
	accounts *accounts.Service
	spaces   *spaces.Service
	chat     *chat.Service
	commands *commands.Service
}

var _ openapi.StrictServerInterface = (*Server)(nil)

// Register mounts the API on mux, everything under /api/. Paths there that no operation claims answer in
// the uniform error format instead of falling through to the web client. limits brakes the frequent actions;
// nil leaves them free.
func Register(mux *http.ServeMux, sessions *auth.Manager, public *urls.Public, limits Limits, accountService *accounts.Service, spaceService *spaces.Service, chatService *chat.Service) {
	server := &Server{
		sessions: sessions, accounts: accountService, spaces: spaceService, chat: chatService,
		commands: commands.NewService(accountService, spaceService, chatService),
	}
	guard := &guard{sessions: sessions, public: public, limits: limits}
	strict := openapi.NewStrictHandlerWithOptions(server, []openapi.StrictMiddlewareFunc{guard.middleware},
		openapi.StrictHTTPServerOptions{
			RequestErrorHandlerFunc: func(w http.ResponseWriter, r *http.Request, _ error) {
				apierror.Write(w, r, apierror.InvalidRequest("request cannot be read"))
			},
			ResponseErrorHandlerFunc: apierror.Write,
		})
	routes := http.NewServeMux()
	openapi.HandlerWithOptions(strict, openapi.StdHTTPServerOptions{
		BaseRouter:  routes,
		Middlewares: []openapi.MiddlewareFunc{limitBody},
		ErrorHandlerFunc: func(w http.ResponseWriter, r *http.Request, _ error) {
			apierror.Write(w, r, apierror.InvalidRequest("parameter is invalid"))
		},
	})
	routes.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		apierror.Write(w, r, apierror.NotFound())
	})
	mux.Handle("/api/", noPage(routes))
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
	public   *urls.Public
	limits   Limits
}

func safeMethod(method string) bool {
	return method == http.MethodGet || method == http.MethodHead || method == http.MethodOptions
}

type languageKey struct{}

// middleware runs before every operation: first the checks that need no database (origin and CSRF header
// of writing requests), then the session, then the rate limit of the account.
func (g *guard) middleware(next openapi.StrictHandlerFunc, operationID string) openapi.StrictHandlerFunc {
	return func(ctx context.Context, w http.ResponseWriter, r *http.Request, request any) (any, error) {
		if !safeMethod(r.Method) {
			if r.Header.Get(csrfHeader) != "1" || !g.public.OriginAllowed(r.Header.Get("Origin")) {
				return nil, apierror.OriginRejected()
			}
		}
		if publicOperations[operationID] {
			return next(ctx, w, r, request)
		}
		identity, err := g.sessions.Authenticate(ctx, r)
		if errors.Is(err, auth.ErrNoSession) {
			return nil, apierror.Unauthenticated()
		}
		if err != nil {
			return nil, err
		}
		if class, limited := limitedOperations[operationID]; limited && g.limits != nil {
			if pages, ok := followingPages[operationID]; ok && followingPage(r) {
				class = pages
			}
			if allowed, wait := g.limits.Allow(class, identity.AccountID.String()); !allowed {
				return nil, apierror.RateLimited(wait)
			}
		}
		ctx = context.WithValue(ctx, languageKey{}, locale.FromAcceptLanguage(r.Header.Get("Accept-Language")))
		return next(auth.WithIdentity(ctx, identity), w, r, request)
	}
}

// actor returns who asks: the account of the session, the language its browser prefers and whether the
// session belongs to a platform admin.
func actor(ctx context.Context) (spaces.Actor, error) {
	identity, ok := auth.IdentityFrom(ctx)
	if !ok {
		return spaces.Actor{}, apierror.Unauthenticated()
	}
	language, _ := ctx.Value(languageKey{}).(string)
	return spaces.Actor{AccountID: identity.AccountID, Language: language, PlatformAdmin: identity.PlatformAdmin}, nil
}

// caller returns whose profile a request is about.
func caller(who spaces.Actor) accounts.Caller {
	return accounts.Caller{AccountID: who.AccountID, PlatformAdmin: who.PlatformAdmin}
}

func missingBody() error {
	return apierror.InvalidRequest("request body is missing")
}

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
	if !ok {
		return nil, apierror.Unauthenticated()
	}
	if err := s.sessions.End(ctx, identity.SessionID); err != nil {
		return nil, err
	}
	return openapi.DeleteSession204Response{
		Headers: openapi.DeleteSession204ResponseHeaders{SetCookie: auth.ExpiredSessionCookie().String()},
	}, nil
}
