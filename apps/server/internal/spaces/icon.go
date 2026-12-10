package spaces

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/pictures"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// iconImage is the name of the picture of a space in the audit log, next to the fields of an update.
const iconImage = "iconImage"

// noteIcon says at the space which picture counts, nil for none, and lets change store or remove the
// picture itself. Whoever may change the space may; like every change to it, this one waits its turn.
func (s *Service) noteIcon(ctx context.Context, actor Actor, spaceID uuid.UUID, picture *uuid.UUID, change func(*tenant.Scope) error) (openapi.Space, error) {
	var view openapi.Space
	err := s.tenants.InSpace(ctx, actor.AccountID, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if !scope.Member.Can(authz.UpdateSpace, scope.Settings()) {
			return apierror.Forbidden()
		}
		if picture == nil && scope.Space.IconImageID == nil {
			view = scopeView(scope)
			return nil
		}
		space, err := scope.Queries.NoteSpaceIcon(ctx, dbgen.NoteSpaceIconParams{ID: spaceID, IconImageID: picture})
		if err != nil {
			return fmt.Errorf("note icon: %w", err)
		}
		if err := change(scope); err != nil {
			return err
		}
		err = audit.Record(ctx, scope.Queries, spaceID, audit.Event{
			Action:     audit.SpaceUpdated,
			Actor:      scope.Member.ID,
			TargetType: audit.TargetSpace,
			Target:     spaceID,
			Data:       map[string]any{"changed": []string{iconImage}},
		})
		if err != nil {
			return err
		}
		spaceChanged(scope.Outbox, spaceID)
		view = spaceView(space, scope.Member)
		return nil
	})
	return view, err
}

// SetIcon makes the uploaded image the icon of the space. It takes precedence over the emoji, which stays.
func (s *Service) SetIcon(ctx context.Context, actor Actor, spaceID uuid.UUID, upload []byte) (openapi.Space, error) {
	picture, err := pictures.New(upload)
	if err != nil {
		return openapi.Space{}, err
	}
	return s.noteIcon(ctx, actor, spaceID, &picture.ID, func(scope *tenant.Scope) error {
		err := scope.Queries.SetSpaceIcon(ctx, dbgen.SetSpaceIconParams{
			SpaceID: spaceID, ID: picture.ID, MediaType: picture.ContentType, Data: picture.Data,
		})
		if err != nil {
			return fmt.Errorf("store icon: %w", err)
		}
		return nil
	})
}

// RemoveIcon takes the picture of the space away: the emoji counts again. Without a picture nothing changes.
func (s *Service) RemoveIcon(ctx context.Context, actor Actor, spaceID uuid.UUID) (openapi.Space, error) {
	return s.noteIcon(ctx, actor, spaceID, nil, func(scope *tenant.Scope) error {
		if err := scope.Queries.DeleteSpaceIcon(ctx, spaceID); err != nil {
			return fmt.Errorf("remove icon: %w", err)
		}
		return nil
	})
}

func pictureOf(id uuid.UUID, mediaType string, data []byte, err error) (pictures.Picture, error) {
	if errors.Is(err, pgx.ErrNoRows) {
		return pictures.Picture{}, apierror.NotFound()
	}
	if err != nil {
		return pictures.Picture{}, fmt.Errorf("load picture: %w", err)
	}
	return pictures.Picture{ID: id, ContentType: mediaType, Data: data}, nil
}

// Icon returns the picture of the space for one of its members; owners also get that of a space that is
// deleted and can still be restored, as they get the space itself.
func (s *Service) Icon(ctx context.Context, actor Actor, spaceID uuid.UUID) (pictures.Picture, error) {
	var picture pictures.Picture
	err := s.tenants.InSpace(ctx, actor.AccountID, spaceID, tenant.IncludingDeleted, func(scope *tenant.Scope) error {
		row, err := scope.Queries.GetSpaceIcon(ctx, spaceID)
		picture, err = pictureOf(row.ID, row.MediaType, row.Data, err)
		return err
	})
	return picture, err
}

// MemberAvatar returns the picture of the account behind a member, for the members of the space. A member
// that has been removed keeps showing it: messages keep pointing at them. A guest gets the picture only of
// whom they see (chat.SeesMember).
func (s *Service) MemberAvatar(ctx context.Context, actor Actor, spaceID, memberID uuid.UUID) (pictures.Picture, error) {
	var picture pictures.Picture
	err := s.tenants.InSpace(ctx, actor.AccountID, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		seen, err := chat.SeesMember(ctx, scope, memberID)
		if err != nil {
			return err
		}
		if !seen {
			return apierror.NotFound()
		}
		row, err := scope.Queries.GetMemberAvatar(ctx, dbgen.GetMemberAvatarParams{SpaceID: spaceID, MemberID: memberID})
		picture, err = pictureOf(row.ID, row.MediaType, row.Data, err)
		return err
	})
	return picture, err
}
