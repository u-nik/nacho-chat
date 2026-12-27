package api

import (
	"context"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// The import of a Slack workspace (docs/specification.md 3.34). The archive itself never comes through here: the browser
// puts it into the object store.

func importRoute(spaceID, importID uuid.UUID) string {
	return spaceRoute(spaceID) + "/imports/" + importID.String()
}

func (s *Server) ListSpaceImports(ctx context.Context, request openapi.ListSpaceImportsRequestObject) (openapi.ListSpaceImportsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.imports.List(ctx, who.Principal(), request.SpaceId, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListSpaceImports200JSONResponse(list), nil
}

func (s *Server) CreateSpaceImport(ctx context.Context, request openapi.CreateSpaceImportRequestObject) (openapi.CreateSpaceImportResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	created, err := s.imports.Create(ctx, who.Principal(), request.SpaceId, who.Language, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.CreateSpaceImport201JSONResponse{
		Body:    created,
		Headers: openapi.CreateSpaceImport201ResponseHeaders{Location: importRoute(request.SpaceId, created.Import.Id)},
	}, nil
}

func (s *Server) GetSpaceImport(ctx context.Context, request openapi.GetSpaceImportRequestObject) (openapi.GetSpaceImportResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	found, err := s.imports.Get(ctx, who.Principal(), request.SpaceId, request.ImportId)
	if err != nil {
		return nil, err
	}
	return openapi.GetSpaceImport200JSONResponse(found), nil
}

func (s *Server) PutSpaceImportCompletion(ctx context.Context, request openapi.PutSpaceImportCompletionRequestObject) (openapi.PutSpaceImportCompletionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	current, err := s.imports.Complete(ctx, who.Principal(), request.SpaceId, request.ImportId)
	if err != nil {
		return nil, err
	}
	return openapi.PutSpaceImportCompletion200JSONResponse(current), nil
}

func (s *Server) ListImportChannels(ctx context.Context, request openapi.ListImportChannelsRequestObject) (openapi.ListImportChannelsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.imports.ListChannels(ctx, who.Principal(), request.SpaceId, request.ImportId, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListImportChannels200JSONResponse(list), nil
}

func (s *Server) ListImportPeople(ctx context.Context, request openapi.ListImportPeopleRequestObject) (openapi.ListImportPeopleResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.imports.ListPeople(ctx, who.Principal(), request.SpaceId, request.ImportId, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListImportPeople200JSONResponse(list), nil
}

func (s *Server) PutSpaceImportSelection(ctx context.Context, request openapi.PutSpaceImportSelectionRequestObject) (openapi.PutSpaceImportSelectionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	started, err := s.imports.Start(ctx, who.Principal(), request.SpaceId, request.ImportId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.PutSpaceImportSelection200JSONResponse(started), nil
}

func (s *Server) PutSpaceImportCancellation(ctx context.Context, request openapi.PutSpaceImportCancellationRequestObject) (openapi.PutSpaceImportCancellationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	current, err := s.imports.Cancel(ctx, who.Principal(), request.SpaceId, request.ImportId)
	if err != nil {
		return nil, err
	}
	return openapi.PutSpaceImportCancellation200JSONResponse(current), nil
}
