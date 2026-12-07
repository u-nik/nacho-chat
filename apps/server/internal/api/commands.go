package api

import (
	"context"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func (s *Server) ListCommands(ctx context.Context, request openapi.ListCommandsRequestObject) (openapi.ListCommandsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.commands.List(ctx, who, request.SpaceId)
	if err != nil {
		return nil, err
	}
	return openapi.ListCommands200JSONResponse(list), nil
}

func (s *Server) RunCommand(ctx context.Context, request openapi.RunCommandRequestObject) (openapi.RunCommandResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	result, err := s.commands.Run(ctx, who, request.SpaceId, request.ConversationId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.RunCommand200JSONResponse(result), nil
}
