package accounts

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/pictures"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// noteAvatar says at the account which picture counts, nil for none, and lets change store or remove the
// picture itself in the same transaction. The account comes first: of two uploads at the same moment the
// second waits there, and what it brings counts in both places. The spaces of the account hear of it after
// the commit.
func (s *Service) noteAvatar(ctx context.Context, caller Caller, picture *uuid.UUID, change func(*dbgen.Queries) error) (openapi.Account, error) {
	var row dbgen.NoteAccountAvatarRow
	err := s.tenants.AsAccount(ctx, caller.AccountID, func(work *tenant.Account) error {
		var err error
		row, err = work.Queries.NoteAccountAvatar(ctx, dbgen.NoteAccountAvatarParams{ID: caller.AccountID, AvatarID: picture})
		if errors.Is(err, pgx.ErrNoRows) {
			// The session outlived its account.
			return apierror.Unauthenticated()
		}
		if err != nil {
			return fmt.Errorf("note avatar: %w", err)
		}
		if err := change(work.Queries); err != nil {
			return err
		}
		return s.announce(ctx, work)
	})
	if err != nil {
		return openapi.Account{}, err
	}
	return s.view(caller, dbgen.GetAccountRow(row)), nil
}

// SetAvatar makes the uploaded image the picture of the account, in every space it is a member of. Others
// see it at once where their browsers show the member. There is no right to check before decoding it: whoever
// is signed in may give their account a picture.
func (s *Service) SetAvatar(ctx context.Context, caller Caller, upload []byte) (openapi.Account, error) {
	picture, err := pictures.New(ctx, upload)
	if err != nil {
		return openapi.Account{}, err
	}
	return s.noteAvatar(ctx, caller, &picture.ID, func(queries *dbgen.Queries) error {
		err := queries.SetAccountAvatar(ctx, dbgen.SetAccountAvatarParams{
			AccountID: caller.AccountID, ID: picture.ID, MediaType: picture.ContentType, Data: picture.Data,
		})
		if err != nil {
			return fmt.Errorf("store avatar: %w", err)
		}
		return nil
	})
}

// RemoveAvatar takes the picture of the account away; without one nothing changes.
func (s *Service) RemoveAvatar(ctx context.Context, caller Caller) (openapi.Account, error) {
	return s.noteAvatar(ctx, caller, nil, func(queries *dbgen.Queries) error {
		if err := queries.DeleteAccountAvatar(ctx, caller.AccountID); err != nil {
			return fmt.Errorf("remove avatar: %w", err)
		}
		return nil
	})
}

// Avatar returns the picture of the account itself.
func (s *Service) Avatar(ctx context.Context, accountID uuid.UUID) (pictures.Picture, error) {
	row, err := s.queries.GetAccountAvatar(ctx, accountID)
	if errors.Is(err, pgx.ErrNoRows) {
		return pictures.Picture{}, apierror.NotFound()
	}
	if err != nil {
		return pictures.Picture{}, fmt.Errorf("load avatar: %w", err)
	}
	return pictures.Picture{ID: row.ID, ContentType: row.MediaType, Data: row.Data}, nil
}
