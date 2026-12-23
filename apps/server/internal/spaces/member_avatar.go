package spaces

import (
	"context"
	"fmt"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/pictures"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// ownPicture refuses whoever is not the member themselves: the picture is what somebody shows of themselves, and
// nobody sets it for them. A guest learns nothing about whom they do not see, not even that the picture is not
// theirs to set.
func ownPicture(ctx context.Context, scope *tenant.Scope, memberID uuid.UUID) error {
	if memberID == scope.Member.ID {
		return nil
	}
	seen, err := chat.SeesMember(ctx, scope, memberID)
	if err != nil {
		return err
	}
	if !seen {
		return apierror.NotFound()
	}
	member, err := loadMember(ctx, scope.Queries, scope.Member, scope.Space.ID, memberID)
	if err != nil {
		return err
	}
	if member.Status == openapi.MemberStatusRemoved {
		return apierror.NotFound()
	}
	return apierror.Forbidden()
}

// noteMemberAvatar says at the membership which picture of its own counts in the space, nil for none, and lets
// change store or remove the picture itself in the same transaction. Like the display name, only the member
// sets it, and it waits its turn behind every change to the members of the space: a member who is removed
// meanwhile keeps no picture there.
func (s *Service) noteMemberAvatar(ctx context.Context, actor Actor, spaceID, memberID uuid.UUID, picture *uuid.UUID, change func(*dbgen.Queries) error) (openapi.Member, error) {
	var view openapi.Member
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := ownPicture(ctx, scope, memberID); err != nil {
			return err
		}
		target, err := lockedMember(ctx, scope, memberID)
		if err != nil {
			return err
		}
		if picture == nil && target.AvatarID == nil {
			view, err = loadMember(ctx, scope.Queries, scope.Member, spaceID, memberID)
			return err
		}
		err = scope.Queries.NoteMemberAvatar(ctx, dbgen.NoteMemberAvatarParams{SpaceID: spaceID, ID: memberID, AvatarID: picture})
		if err != nil {
			return fmt.Errorf("note member avatar: %w", err)
		}
		if err := change(scope.Queries); err != nil {
			return err
		}
		if err := s.memberUpdated(ctx, scope, memberID, target.Role == string(authz.RoleGuest)); err != nil {
			return err
		}
		view, err = loadMember(ctx, scope.Queries, scope.Member, spaceID, memberID)
		return err
	})
	return view, err
}

// SetMemberAvatar makes the uploaded image the member's picture in the space, in place of the one of their
// account.
func (s *Service) SetMemberAvatar(ctx context.Context, actor Actor, spaceID, memberID uuid.UUID, upload []byte) (openapi.Member, error) {
	err := s.mayStorePicture(ctx, actor, spaceID, func(scope *tenant.Scope) error {
		return ownPicture(ctx, scope, memberID)
	})
	if err != nil {
		return openapi.Member{}, err
	}
	picture, err := pictures.New(ctx, upload)
	if err != nil {
		return openapi.Member{}, err
	}
	return s.noteMemberAvatar(ctx, actor, spaceID, memberID, &picture.ID, func(queries *dbgen.Queries) error {
		err := queries.SetMemberAvatar(ctx, dbgen.SetMemberAvatarParams{
			SpaceID: spaceID, MemberID: memberID, ID: picture.ID, MediaType: picture.ContentType, Data: picture.Data,
		})
		if err != nil {
			return fmt.Errorf("store member avatar: %w", err)
		}
		return nil
	})
}

// RemoveMemberAvatar takes the member's picture in the space away: the one of their account counts there again.
// Without a picture of their own nothing changes.
func (s *Service) RemoveMemberAvatar(ctx context.Context, actor Actor, spaceID, memberID uuid.UUID) (openapi.Member, error) {
	return s.noteMemberAvatar(ctx, actor, spaceID, memberID, nil, func(queries *dbgen.Queries) error {
		if err := queries.DeleteMemberAvatar(ctx, dbgen.DeleteMemberAvatarParams{SpaceID: spaceID, MemberID: memberID}); err != nil {
			return fmt.Errorf("remove member avatar: %w", err)
		}
		return nil
	})
}

// forgetMemberAvatar takes the picture of its own away from a member who leaves the space, whichever way: it
// belongs to the membership. target is the member as locked; the caller holds the lock of the space and, if
// target had a picture, tells the space with memberUpdated once the member no longer hears it.
func forgetMemberAvatar(ctx context.Context, scope *tenant.Scope, target dbgen.LockMemberRow) error {
	if target.AvatarID == nil {
		return nil
	}
	spaceID := scope.Space.ID
	if err := scope.Queries.NoteMemberAvatar(ctx, dbgen.NoteMemberAvatarParams{SpaceID: spaceID, ID: target.ID}); err != nil {
		return fmt.Errorf("note member avatar: %w", err)
	}
	if err := scope.Queries.DeleteMemberAvatar(ctx, dbgen.DeleteMemberAvatarParams{SpaceID: spaceID, MemberID: target.ID}); err != nil {
		return fmt.Errorf("remove member avatar: %w", err)
	}
	return nil
}

// MemberAvatar returns the picture a member shows in the space, for the members of the space: their own there,
// otherwise the one of their account. A member that has been removed keeps showing the latter: messages keep
// pointing at them. A guest gets the picture only of whom they see (chat.SeesMember).
func (s *Service) MemberAvatar(ctx context.Context, actor Actor, spaceID, memberID uuid.UUID) (pictures.Picture, error) {
	var picture pictures.Picture
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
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
