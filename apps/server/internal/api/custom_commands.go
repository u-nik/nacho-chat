package api

import (
	"context"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// The custom slash commands of a space (docs/specification.md 3.10). Only a signed-in person manages them; the
// description marks every operation here x-token: forbidden. A command runs through RunCommand; the later answers
// of its system come in outside /api/v1 (hooks.go).

func customCommandRoute(spaceID, commandID uuid.UUID) string {
	return spaceRoute(spaceID) + "/custom-commands/" + commandID.String()
}

func (s *Server) ListCustomCommands(ctx context.Context, request openapi.ListCustomCommandsRequestObject) (openapi.ListCustomCommandsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.spaces.ListCustomCommands(ctx, who, request.SpaceId)
	if err != nil {
		return nil, err
	}
	return openapi.ListCustomCommands200JSONResponse(list), nil
}

func (s *Server) CreateCustomCommand(ctx context.Context, request openapi.CreateCustomCommandRequestObject) (openapi.CreateCustomCommandResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	created, err := s.spaces.CreateCustomCommand(ctx, who, request.SpaceId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.CreateCustomCommand201JSONResponse{
		Body:    created,
		Headers: openapi.CreateCustomCommand201ResponseHeaders{Location: customCommandRoute(request.SpaceId, created.Command.Id)},
	}, nil
}

func (s *Server) GetCustomCommand(ctx context.Context, request openapi.GetCustomCommandRequestObject) (openapi.GetCustomCommandResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	command, err := s.spaces.GetCustomCommand(ctx, who, request.SpaceId, request.CommandId)
	if err != nil {
		return nil, err
	}
	return openapi.GetCustomCommand200JSONResponse{Body: command, Headers: openapi.GetCustomCommand200ResponseHeaders{ETag: command.Etag}}, nil
}

func (s *Server) UpdateCustomCommand(ctx context.Context, request openapi.UpdateCustomCommandRequestObject) (openapi.UpdateCustomCommandResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	command, err := s.spaces.UpdateCustomCommand(ctx, who, request.SpaceId, request.CommandId, request.Params.IfMatch, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.UpdateCustomCommand200JSONResponse{Body: command, Headers: openapi.UpdateCustomCommand200ResponseHeaders{ETag: command.Etag}}, nil
}

func (s *Server) DeleteCustomCommand(ctx context.Context, request openapi.DeleteCustomCommandRequestObject) (openapi.DeleteCustomCommandResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.spaces.RemoveCustomCommand(ctx, who, request.SpaceId, request.CommandId); err != nil {
		return nil, err
	}
	return openapi.DeleteCustomCommand204Response{}, nil
}
