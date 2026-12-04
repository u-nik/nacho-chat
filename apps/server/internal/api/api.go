// Package api implements the operations of openapi/openapi.yaml. The interface comes from the generated
// package openapi; a new route starts in the YAML file (task server:generate).
package api

import (
	"context"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/buildinfo"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// csrfHeader must be present on every writing request. A page of another origin cannot set it without a
// preflight, which the server never grants.
const csrfHeader = "X-Nacho-Csrf"

// publicOperations need no session. Everything else is protected, so a new operation is closed until it
// is listed here; a test compares the list with `security: []` in the API description.
var publicOperations = map[string]bool{
	"GetVersion": true,
}

type Server struct {
	queries  *dbgen.Queries
	sessions *auth.Manager
}

var _ openapi.StrictServerInterface = (*Server)(nil)

// Register mounts the API on mux. Paths under /api/ that no operation claims answer in the uniform error
// format instead of falling through to the web client.
func Register(mux *http.ServeMux, pool *pgxpool.Pool, sessions *auth.Manager, public *urls.Public) {
	server := &Server{queries: dbgen.New(pool), sessions: sessions}
	guard := &guard{sessions: sessions, public: public}
	strict := openapi.NewStrictHandlerWithOptions(server, []openapi.StrictMiddlewareFunc{guard.middleware},
		openapi.StrictHTTPServerOptions{
			RequestErrorHandlerFunc: func(w http.ResponseWriter, r *http.Request, _ error) {
				apierror.Write(w, r, apierror.InvalidRequest("request cannot be read"))
			},
			ResponseErrorHandlerFunc: apierror.Write,
		})
	openapi.HandlerWithOptions(strict, openapi.StdHTTPServerOptions{
		BaseRouter: mux,
		ErrorHandlerFunc: func(w http.ResponseWriter, r *http.Request, _ error) {
			apierror.Write(w, r, apierror.InvalidRequest("parameter is invalid"))
		},
	})
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		apierror.Write(w, r, apierror.NotFound())
	})
}

type guard struct {
	sessions *auth.Manager
	public   *urls.Public
}

func safeMethod(method string) bool {
	return method == http.MethodGet || method == http.MethodHead || method == http.MethodOptions
}

// middleware runs before every operation: first the checks that need no database (origin and CSRF header
// of writing requests), then the session.
func (g *guard) middleware(next openapi.StrictHandlerFunc, operationID string) openapi.StrictHandlerFunc {
	return func(ctx context.Context, w http.ResponseWriter, r *http.Request, request any) (any, error) {
		w.Header().Set("Cache-Control", "no-store")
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
		return next(auth.WithIdentity(ctx, identity), w, r, request)
	}
}

func (s *Server) GetVersion(context.Context, openapi.GetVersionRequestObject) (openapi.GetVersionResponseObject, error) {
	return openapi.GetVersion200JSONResponse{Build: buildinfo.Build}, nil
}

func (s *Server) GetAccount(ctx context.Context, _ openapi.GetAccountRequestObject) (openapi.GetAccountResponseObject, error) {
	identity, ok := auth.IdentityFrom(ctx)
	if !ok {
		return nil, apierror.Unauthenticated()
	}
	account, err := s.queries.GetAccount(ctx, identity.AccountID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.Unauthenticated()
	}
	if err != nil {
		return nil, err
	}
	return openapi.GetAccount200JSONResponse{
		Id:        account.ID,
		Email:     account.Email,
		CreatedAt: account.CreatedAt,
	}, nil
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
