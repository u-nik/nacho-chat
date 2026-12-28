package api

import (
	"bytes"
	"context"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/pictures"
)

// The pictures of accounts, members and spaces (docs/specification.md 5.10). Unlike files they come from the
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
	account, err := s.accounts.SetAvatar(ctx, caller(who), upload)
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
	account, err := s.accounts.RemoveAvatar(ctx, caller(who))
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

func (s *Server) PutMemberAvatar(ctx context.Context, request openapi.PutMemberAvatarRequestObject) (openapi.PutMemberAvatarResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	upload, err := pictures.Read(request.Body)
	if err != nil {
		return nil, err
	}
	member, err := s.spaces.SetMemberAvatar(ctx, who, request.SpaceId, request.MemberId, upload)
	if err != nil {
		return nil, err
	}
	return openapi.PutMemberAvatar200JSONResponse(member), nil
}

func (s *Server) DeleteMemberAvatar(ctx context.Context, request openapi.DeleteMemberAvatarRequestObject) (openapi.DeleteMemberAvatarResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	member, err := s.spaces.RemoveMemberAvatar(ctx, who, request.SpaceId, request.MemberId)
	if err != nil {
		return nil, err
	}
	return openapi.DeleteMemberAvatar200JSONResponse(member), nil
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

func (s *Server) GetInvitationIcon(ctx context.Context, request openapi.GetInvitationIconRequestObject) (openapi.GetInvitationIconResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	picture, err := s.spaces.InvitationIcon(ctx, who, request.Token)
	if err != nil {
		return nil, err
	}
	return openapi.GetInvitationIcon200ImageResponse{
		Body:          bytes.NewReader(picture.Data),
		ContentType:   picture.ContentType,
		ContentLength: int64(len(picture.Data)),
		Headers:       openapi.GetInvitationIcon200ResponseHeaders{CacheControl: picture.CacheControl(request.Params.V)},
	}, nil
}

func (s *Server) GetAccountInvitationIcon(ctx context.Context, request openapi.GetAccountInvitationIconRequestObject) (openapi.GetAccountInvitationIconResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	picture, err := s.spaces.AccountInvitationIcon(ctx, who, request.InvitationId)
	if err != nil {
		return nil, err
	}
	return openapi.GetAccountInvitationIcon200ImageResponse{
		Body:          bytes.NewReader(picture.Data),
		ContentType:   picture.ContentType,
		ContentLength: int64(len(picture.Data)),
		Headers:       openapi.GetAccountInvitationIcon200ResponseHeaders{CacheControl: picture.CacheControl(request.Params.V)},
	}, nil
}

func (s *Server) GetJoinableSpaceIcon(ctx context.Context, request openapi.GetJoinableSpaceIconRequestObject) (openapi.GetJoinableSpaceIconResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	picture, err := s.spaces.JoinableSpaceIcon(ctx, who, request.SpaceId)
	if err != nil {
		return nil, err
	}
	return openapi.GetJoinableSpaceIcon200ImageResponse{
		Body:          bytes.NewReader(picture.Data),
		ContentType:   picture.ContentType,
		ContentLength: int64(len(picture.Data)),
		Headers:       openapi.GetJoinableSpaceIcon200ResponseHeaders{CacheControl: picture.CacheControl(request.Params.V)},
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
