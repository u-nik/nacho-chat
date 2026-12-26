package api

import (
	"context"
	"strconv"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func fileRoute(spaceID, fileID uuid.UUID) string {
	return spaceRoute(spaceID) + "/files/" + fileID.String()
}

func (s *Server) CreateFile(ctx context.Context, request openapi.CreateFileRequestObject) (openapi.CreateFileResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	upload, err := s.chat.CreateFile(ctx, who.Principal(), request.SpaceId, request.ConversationId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.CreateFile201JSONResponse{
		Body:    upload,
		Headers: openapi.CreateFile201ResponseHeaders{Location: fileRoute(request.SpaceId, upload.File.Id)},
	}, nil
}

func (s *Server) ListConversationFiles(ctx context.Context, request openapi.ListConversationFilesRequestObject) (openapi.ListConversationFilesResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.chat.ListConversationFiles(ctx, who.Principal(), request.SpaceId, request.ConversationId, request.Params)
	if err != nil {
		return nil, err
	}
	return openapi.ListConversationFiles200JSONResponse(list), nil
}

func (s *Server) GetFile(ctx context.Context, request openapi.GetFileRequestObject) (openapi.GetFileResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	file, err := s.chat.GetFile(ctx, who.Principal(), request.SpaceId, request.FileId)
	if err != nil {
		return nil, err
	}
	return openapi.GetFile200JSONResponse(file), nil
}

func (s *Server) DeleteFile(ctx context.Context, request openapi.DeleteFileRequestObject) (openapi.DeleteFileResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.chat.DeleteFile(ctx, who.Principal(), request.SpaceId, request.FileId); err != nil {
		return nil, err
	}
	return openapi.DeleteFile204Response{}, nil
}

func (s *Server) PutFileCompletion(ctx context.Context, request openapi.PutFileCompletionRequestObject) (openapi.PutFileCompletionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	file, err := s.chat.CompleteFile(ctx, who.Principal(), request.SpaceId, request.FileId)
	if err != nil {
		return nil, err
	}
	return openapi.PutFileCompletion200JSONResponse(file), nil
}

func (s *Server) GetFileContent(ctx context.Context, request openapi.GetFileContentRequestObject) (openapi.GetFileContentResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	var variant openapi.FileVariant
	if request.Params.Variant != nil {
		variant = *request.Params.Variant
	}
	download := request.Params.Download != nil && *request.Params.Download
	address, lifetime, err := s.chat.FileContent(ctx, who.Principal(), request.SpaceId, request.FileId, variant, download)
	if err != nil {
		return nil, err
	}
	// The redirect is the same for a while and only for this browser: an image that scrolls back into view
	// does not ask again.
	return openapi.GetFileContent303Response{Headers: openapi.GetFileContent303ResponseHeaders{
		Location:     address,
		CacheControl: "private, max-age=" + strconv.Itoa(int(lifetime.Seconds())),
	}}, nil
}
