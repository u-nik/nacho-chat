package api

import (
	"context"
	"io"
	"net/http"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/clienterrors"
	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// The errors of the web client (docs/specification.md 4.4). The client reports its own through an operation; the
// browser reports what the content security policy blocked to a route beside the description: the form of those
// requests is that of the standards, they carry no CSRF header, and nobody but a browser sends them. Both answer
// not_found where the installation takes no reports.

// CreateClientError notes a report of the web client. What does not fit is refused without a word about the value,
// which could be content, and leaves no line in the log but that of the request.
func (s *Server) CreateClientError(ctx context.Context, request openapi.CreateClientErrorRequestObject) (openapi.CreateClientErrorResponseObject, error) {
	if s.clientErrors == nil {
		return nil, apierror.NotFound()
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	report, err := clienterrors.Read(*request.Body)
	if err != nil {
		return nil, apierror.InvalidRequest(err.Error())
	}
	var userAgent string
	if request.Params.UserAgent != nil {
		userAgent = *request.Params.UserAgent
	}
	s.clientErrors.Take(ctx, report, userAgent)
	return openapi.CreateClientError204Response{}, nil
}

// policyReports takes the violations of the content security policy from the browser. Any other site can name this route
// as the report-uri of its own policy, and the browsers of its visitors then send here without a preflight: they say so
// in Sec-Fetch-Site. Origin says nothing, WebKit sends null for the application's own pages too. The Reporting API names
// neither, but asks before it sends to another origin, and nothing here allows that.
func policyReports(log *clienterrors.Log, public *urls.Public, guard *guard) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" {
			apierror.Write(w, r, apierror.OriginRejected())
			return
		}
		raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxBodyBytes))
		if err != nil {
			apierror.Write(w, r, apierror.InvalidRequest("the body cannot be read or is larger than 64 KiB"))
			return
		}
		violations, err := clienterrors.ReadViolations(r.Header.Get("Content-Type"), raw, public.AllowedOrigins())
		if err != nil {
			apierror.Write(w, r, apierror.InvalidRequest("the body holds no report of the content security policy"))
			return
		}
		for i, violation := range violations {
			allowed, wait := guard.allowReport(r.Context(), r, ratelimit.ClientErrors)
			if !allowed && i == 0 {
				apierror.Write(w, r, apierror.RateLimited(wait))
				return
			}
			if !allowed {
				break
			}
			log.TakeViolation(r.Context(), r.URL.Query().Get("build"), violation, r.UserAgent())
		}
		w.WriteHeader(http.StatusNoContent)
	})
}

// allowReport takes one report from the bucket of class of the session the request carries. Without one that holds, and
// also when the database does not say, it goes into the bucket of the IP address the request comes from. Where the
// installation does not name its proxies, that may be everybody's: strangers together then report no more than one.
func (g *guard) allowReport(ctx context.Context, r *http.Request, class ratelimit.Class) (bool, time.Duration) {
	if g.limits == nil {
		return true, 0
	}
	if identity, err := g.sessions.Lookup(ctx, r); err == nil {
		return g.limits.Allow(class, identity.SessionID.String())
	}
	address, _ := httpx.ClientAddress(r, g.trustedProxies)
	return g.limits.Allow(ratelimit.StrangerErrors, addressKey(address))
}
