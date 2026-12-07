package api

import (
	"bytes"
	"context"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/pictures"
)

// The pictures of accounts and spaces (docs/spezifikation.md 5.10). Unlike files they come from the
// application itself: the server has written each one anew, so nothing a person uploaded reaches a
// browser under the origin of the application.

func (s *Server) GetAccountAvatar(ctx context.Context, request openapi.GetAccountAvatarRequestObject) (openapi.GetAccountAvatarResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	picture, err := s.accounts.Avatar(ctx, who.AccountID)
	if err != nil {
		return nil, err
	}
	return openapi.GetAccountAvatar200ImageResponse{
		Body:          bytes.NewReader(picture.Data),
		ContentType:   picture.ContentType,
		ContentLength: int64(len(picture.Data)),
		Headers:       openapi.GetAccountAvatar200ResponseHeaders{CacheControl: picture.CacheControl(request.Params.V)},
	}, nil
}

func (s *Server) PutAccountAvatar(ctx context.Context, request openapi.PutAccountAvatarRequestObject) (openapi.PutAccountAvatarResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	upload, err := pictures.Read(request.Body)
	if err != nil {
		return nil, err
	}
	account, err := s.accounts.SetAvatar(ctx, who.AccountID, upload)
	if err != nil {
		return nil, err
	}
	return openapi.PutAccountAvatar200JSONResponse(account), nil
}

func (s *Server) DeleteAccountAvatar(ctx context.Context, _ openapi.DeleteAccountAvatarRequestObject) (openapi.DeleteAccountAvatarResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	account, err := s.accounts.RemoveAvatar(ctx, who.AccountID)
	if err != nil {
		return nil, err
	}
	return openapi.DeleteAccountAvatar200JSONResponse(account), nil
}

func (s *Server) GetMemberAvatar(ctx context.Context, request openapi.GetMemberAvatarRequestObject) (openapi.GetMemberAvatarResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	picture, err := s.spaces.MemberAvatar(ctx, who, request.SpaceId, request.MemberId)
	if err != nil {
		return nil, err
	}
	return openapi.GetMemberAvatar200ImageResponse{
		Body:          bytes.NewReader(picture.Data),
		ContentType:   picture.ContentType,
		ContentLength: int64(len(picture.Data)),
		Headers:       openapi.GetMemberAvatar200ResponseHeaders{CacheControl: picture.CacheControl(request.Params.V)},
	}, nil
}

func (s *Server) GetSpaceIcon(ctx context.Context, request openapi.GetSpaceIconRequestObject) (openapi.GetSpaceIconResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	picture, err := s.spaces.Icon(ctx, who, request.SpaceId)
	if err != nil {
		return nil, err
	}
	return openapi.GetSpaceIcon200ImageResponse{
		Body:          bytes.NewReader(picture.Data),
		ContentType:   picture.ContentType,
		ContentLength: int64(len(picture.Data)),
		Headers:       openapi.GetSpaceIcon200ResponseHeaders{CacheControl: picture.CacheControl(request.Params.V)},
	}, nil
}

func (s *Server) PutSpaceIcon(ctx context.Context, request openapi.PutSpaceIconRequestObject) (openapi.PutSpaceIconResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	upload, err := pictures.Read(request.Body)
	if err != nil {
		return nil, err
	}
	space, err := s.spaces.SetIcon(ctx, who, request.SpaceId, upload)
	if err != nil {
		return nil, err
	}
	return openapi.PutSpaceIcon200JSONResponse(space), nil
}

func (s *Server) DeleteSpaceIcon(ctx context.Context, request openapi.DeleteSpaceIconRequestObject) (openapi.DeleteSpaceIconResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	space, err := s.spaces.RemoveIcon(ctx, who, request.SpaceId)
	if err != nil {
		return nil, err
	}
	return openapi.DeleteSpaceIcon200JSONResponse(space), nil
}
