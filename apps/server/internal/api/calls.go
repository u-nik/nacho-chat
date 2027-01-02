package api

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
	"github.com/u-nik/nacho-chat/apps/server/internal/media"
)

// CallEventsPath is where the media server reports who joins and leaves the rooms of calls (docs/specification.md
// 3.29). The route lies on the internal port of api, which only the media server and the monitoring reach.
const CallEventsPath = "/calls/events"

func (s *Server) StartCall(ctx context.Context, request openapi.StartCallRequestObject) (openapi.StartCallResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	var given openapi.NewCall
	if request.Body != nil {
		given = *request.Body
	}
	call, created, err := s.chat.StartCall(ctx, who.Principal(), request.SpaceId, request.ConversationId, given)
	if err != nil {
		return nil, err
	}
	if !created {
		return openapi.StartCall200JSONResponse(call), nil
	}
	return openapi.StartCall201JSONResponse(call), nil
}

func (s *Server) CreateCallToken(ctx context.Context, request openapi.CreateCallTokenRequestObject) (openapi.CreateCallTokenResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	// Only a signed-in person gets here (x-token: forbidden): the call is theirs until this session ends.
	identity, ok := auth.IdentityFrom(ctx)
	if !ok {
		return nil, apierror.Unauthenticated()
	}
	token, err := s.chat.JoinCall(ctx, who.Principal(), identity.SessionID, request.SpaceId, request.ConversationId, request.CallId)
	if err != nil {
		return nil, err
	}
	return openapi.CreateCallToken200JSONResponse(token), nil
}

// callEvents returns the handler for CallEventsPath. The media server calls it from inside the cluster without a
// cookie or an origin: the signature over the report is what counts, made with the secret api shares with it.
func callEvents(server *media.Server, calls *chat.Service) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, media.MaxEventSize))
		if err != nil {
			apierror.Write(w, r, apierror.InvalidRequest("the report cannot be read"))
			return
		}
		event, err := server.Event(r.Header.Get("Authorization"), body)
		if errors.Is(err, media.ErrUnsigned) {
			slog.WarnContext(ctx, "report of the media server rejected", "requestId", httpx.RequestID(ctx))
			apierror.Write(w, r, apierror.Unauthenticated())
			return
		}
		if err != nil {
			apierror.Write(w, r, apierror.InvalidRequest("the report cannot be read"))
			return
		}
		if err := calls.CallEvent(ctx, event); err != nil {
			apierror.Write(w, r, err)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
	})
}
