package api

import (
	"context"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
)

func (s *Server) GetAccountDeletion(ctx context.Context, _ openapi.GetAccountDeletionRequestObject) (openapi.GetAccountDeletionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	check, err := s.spaces.AccountDeletionCheck(ctx, who.AccountID)
	if err != nil {
		return nil, err
	}
	return openapi.GetAccountDeletion200JSONResponse(check), nil
}

// PutAccountDeletion begins the deletion of the account. Every session of it ends, this one too, so the
// answer drops the cookie as signing out does.
func (s *Server) PutAccountDeletion(ctx context.Context, request openapi.PutAccountDeletionRequestObject) (openapi.PutAccountDeletionResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	if err := s.spaces.DeleteAccount(ctx, who.AccountID, request.Body.Email); err != nil {
		return nil, err
	}
	return openapi.PutAccountDeletion204Response{
		Headers: openapi.PutAccountDeletion204ResponseHeaders{SetCookie: auth.ExpiredSessionCookie().String()},
	}, nil
}
