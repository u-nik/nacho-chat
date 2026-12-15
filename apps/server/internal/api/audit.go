package api

import (
	"context"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
)

func (s *Server) ListAuditEvents(ctx context.Context, request openapi.ListAuditEventsRequestObject) (openapi.ListAuditEventsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	params := request.Params
	filter := spaces.AuditFilter{Actor: params.Actor, Since: params.Since, Until: params.Until}
	if params.Action != nil {
		filter.Actions = *params.Action
	}
	list, err := s.spaces.ListAuditEvents(ctx, who, request.SpaceId, filter, params.Cursor, params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListAuditEvents200JSONResponse(list), nil
}
