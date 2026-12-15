package api

import (
	"context"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/pictures"
)

// The bots of a space and their tokens (docs/specification.md 3.22). Only a signed-in person manages them;
// the description marks every operation here x-token: forbidden.

func botRoute(spaceID, botID uuid.UUID) string {
	return spaceRoute(spaceID) + "/bots/" + botID.String()
}

func (s *Server) ListBots(ctx context.Context, request openapi.ListBotsRequestObject) (openapi.ListBotsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.spaces.ListBots(ctx, who, request.SpaceId, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListBots200JSONResponse(list), nil
}

func (s *Server) CreateBot(ctx context.Context, request openapi.CreateBotRequestObject) (openapi.CreateBotResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	bot, err := s.spaces.CreateBot(ctx, who, request.SpaceId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.CreateBot201JSONResponse{
		Body:    bot,
		Headers: openapi.CreateBot201ResponseHeaders{Location: botRoute(request.SpaceId, bot.Id)},
	}, nil
}

func (s *Server) GetBot(ctx context.Context, request openapi.GetBotRequestObject) (openapi.GetBotResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	bot, err := s.spaces.GetBot(ctx, who, request.SpaceId, request.BotId)
	if err != nil {
		return nil, err
	}
	return openapi.GetBot200JSONResponse{Body: bot, Headers: openapi.GetBot200ResponseHeaders{ETag: bot.Etag}}, nil
}

func (s *Server) UpdateBot(ctx context.Context, request openapi.UpdateBotRequestObject) (openapi.UpdateBotResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	bot, err := s.spaces.UpdateBot(ctx, who, request.SpaceId, request.BotId, request.Params.IfMatch, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.UpdateBot200JSONResponse{Body: bot, Headers: openapi.UpdateBot200ResponseHeaders{ETag: bot.Etag}}, nil
}

func (s *Server) DeleteBot(ctx context.Context, request openapi.DeleteBotRequestObject) (openapi.DeleteBotResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.spaces.RemoveBot(ctx, who, request.SpaceId, request.BotId); err != nil {
		return nil, err
	}
	return openapi.DeleteBot204Response{}, nil
}

func (s *Server) PutBotPicture(ctx context.Context, request openapi.PutBotPictureRequestObject) (openapi.PutBotPictureResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	upload, err := pictures.Read(request.Body)
	if err != nil {
		return nil, err
	}
	bot, err := s.spaces.SetBotPicture(ctx, who, request.SpaceId, request.BotId, upload)
	if err != nil {
		return nil, err
	}
	return openapi.PutBotPicture200JSONResponse(bot), nil
}

func (s *Server) DeleteBotPicture(ctx context.Context, request openapi.DeleteBotPictureRequestObject) (openapi.DeleteBotPictureResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	bot, err := s.spaces.RemoveBotPicture(ctx, who, request.SpaceId, request.BotId)
	if err != nil {
		return nil, err
	}
	return openapi.DeleteBotPicture200JSONResponse(bot), nil
}

func (s *Server) ListBotTokens(ctx context.Context, request openapi.ListBotTokensRequestObject) (openapi.ListBotTokensResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.spaces.ListBotTokens(ctx, who, request.SpaceId, request.BotId)
	if err != nil {
		return nil, err
	}
	return openapi.ListBotTokens200JSONResponse(list), nil
}

func (s *Server) CreateBotToken(ctx context.Context, request openapi.CreateBotTokenRequestObject) (openapi.CreateBotTokenResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	created, err := s.spaces.CreateBotToken(ctx, who, request.SpaceId, request.BotId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.CreateBotToken201JSONResponse{
		Body:    created,
		Headers: openapi.CreateBotToken201ResponseHeaders{Location: botRoute(request.SpaceId, request.BotId) + "/tokens/" + created.Token.Id.String()},
	}, nil
}

func (s *Server) GetBotToken(ctx context.Context, request openapi.GetBotTokenRequestObject) (openapi.GetBotTokenResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	token, err := s.spaces.GetBotToken(ctx, who, request.SpaceId, request.BotId, request.TokenId)
	if err != nil {
		return nil, err
	}
	return openapi.GetBotToken200JSONResponse(token), nil
}

func (s *Server) DeleteBotToken(ctx context.Context, request openapi.DeleteBotTokenRequestObject) (openapi.DeleteBotTokenResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.spaces.RevokeBotToken(ctx, who, request.SpaceId, request.BotId, request.TokenId); err != nil {
		return nil, err
	}
	return openapi.DeleteBotToken204Response{}, nil
}
