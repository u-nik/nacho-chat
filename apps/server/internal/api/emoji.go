package api

import (
	"bytes"
	"context"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/pictures"
)

// The emoji of a space (docs/specification.md 3.28). Like the icon of a space, their pictures come from the server
// itself: it wrote each one anew, so nothing a person uploaded reaches a browser.

func customEmojiRoute(spaceID, emojiID uuid.UUID) string {
	return spaceRoute(spaceID) + "/emoji/" + emojiID.String()
}

func (s *Server) ListCustomEmoji(ctx context.Context, request openapi.ListCustomEmojiRequestObject) (openapi.ListCustomEmojiResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.spaces.ListCustomEmoji(ctx, who, request.SpaceId, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListCustomEmoji200JSONResponse(list), nil
}

func (s *Server) CreateCustomEmoji(ctx context.Context, request openapi.CreateCustomEmojiRequestObject) (openapi.CreateCustomEmojiResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	upload, err := pictures.ReadAtMost(request.Body, pictures.EmojiBytes)
	if err != nil {
		return nil, err
	}
	emoji, err := s.spaces.CreateCustomEmoji(ctx, who, request.SpaceId, request.Params.Name, upload)
	if err != nil {
		return nil, err
	}
	return openapi.CreateCustomEmoji201JSONResponse{
		Body:    emoji,
		Headers: openapi.CreateCustomEmoji201ResponseHeaders{Location: customEmojiRoute(request.SpaceId, emoji.Id)},
	}, nil
}

func (s *Server) GetCustomEmoji(ctx context.Context, request openapi.GetCustomEmojiRequestObject) (openapi.GetCustomEmojiResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	emoji, err := s.spaces.GetCustomEmoji(ctx, who, request.SpaceId, request.EmojiId)
	if err != nil {
		return nil, err
	}
	return openapi.GetCustomEmoji200JSONResponse(emoji), nil
}

func (s *Server) DeleteCustomEmoji(ctx context.Context, request openapi.DeleteCustomEmojiRequestObject) (openapi.DeleteCustomEmojiResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.spaces.RemoveCustomEmoji(ctx, who, request.SpaceId, request.EmojiId); err != nil {
		return nil, err
	}
	return openapi.DeleteCustomEmoji204Response{}, nil
}

func (s *Server) GetCustomEmojiImage(ctx context.Context, request openapi.GetCustomEmojiImageRequestObject) (openapi.GetCustomEmojiImageResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	picture, err := s.spaces.CustomEmojiImage(ctx, who, request.SpaceId, request.EmojiId)
	if err != nil {
		return nil, err
	}
	return openapi.GetCustomEmojiImage200ImageResponse{
		Body:          bytes.NewReader(picture.Data),
		ContentType:   picture.ContentType,
		ContentLength: int64(len(picture.Data)),
		Headers:       openapi.GetCustomEmojiImage200ResponseHeaders{CacheControl: picture.CacheControl(request.Params.V)},
	}, nil
}

func (s *Server) GetCustomEmojiAnimation(ctx context.Context, request openapi.GetCustomEmojiAnimationRequestObject) (openapi.GetCustomEmojiAnimationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	animation, err := s.spaces.CustomEmojiAnimation(ctx, who, request.SpaceId, request.EmojiId)
	if err != nil {
		return nil, err
	}
	return openapi.GetCustomEmojiAnimation200ImagegifResponse{
		Body:          bytes.NewReader(animation.Data),
		ContentLength: int64(len(animation.Data)),
		Headers:       openapi.GetCustomEmojiAnimation200ResponseHeaders{CacheControl: animation.CacheControl(request.Params.V)},
	}, nil
}
