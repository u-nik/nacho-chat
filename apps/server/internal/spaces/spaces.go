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
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// List returns the spaces the account is an active member of.
func (s *Service) List(ctx context.Context, actor Actor) (openapi.SpaceList, error) {
	list := openapi.SpaceList{Items: []openapi.Space{}}
	err := s.tenants.AsAccount(ctx, actor.AccountID, func(_ pgx.Tx, queries *dbgen.Queries) error {
		rows, err := queries.ListSpacesOfAccount(ctx, &actor.AccountID)
		if err != nil {
			return fmt.Errorf("list spaces: %w", err)
		}
		for _, row := range rows {
			list.Items = append(list.Items, spaceView(row.Space, row.MemberID, authz.Role(row.MemberRole)))
		}
		return nil
	})
	return list, err
}

// Create makes a space and its creator the first owner.
func (s *Service) Create(ctx context.Context, actor Actor, body openapi.SpaceCreate) (openapi.Space, error) {
	fields := &validate.Fields{}
	name := fields.Line("name", body.Name, 1, maxNameLength)
	slug := checkSlug(fields, "slug", body.Slug)
	icon := ""
	if body.Icon != nil {
		icon = fields.Emoji("icon", *body.Icon)
	}
	if err := fields.Err(); err != nil {
		return openapi.Space{}, err
	}
	spaceID, err := uuid.NewV7()
	if err != nil {
		return openapi.Space{}, err
	}
	memberID, err := uuid.NewV7()
	if err != nil {
		return openapi.Space{}, err
	}

	var view openapi.Space
	err = s.tenants.AsAccount(ctx, actor.AccountID, func(tx pgx.Tx, queries *dbgen.Queries) error {
		// The lock puts everything in a row that changes how many spaces the account has, so two requests
		// that arrive together cannot both slip under a limit.
		if _, err := queries.LockAccount(ctx, actor.AccountID); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return apierror.Unauthenticated()
			}
			return fmt.Errorf("lock account: %w", err)
		}
		if err := checkMembershipLimit(ctx, queries, actor.AccountID); err != nil {
			return err
		}
		created, err := queries.SpacesCreatedSince(ctx, dbgen.SpacesCreatedSinceParams{
			AccountID: actor.AccountID,
			Since:     s.now().Add(-day),
		})
		if err != nil {
			return fmt.Errorf("count new spaces: %w", err)
		}
		if created >= MaxSpacesCreatedPerDay {
			return apierror.LimitReached("an account can create at most 5 spaces a day")
		}

		if err := tenant.Enter(ctx, tx, spaceID); err != nil {
			return err
		}
		space, err := queries.CreateSpace(ctx, dbgen.CreateSpaceParams{
			ID:        spaceID,
			Slug:      slug,
			Name:      name,
			Icon:      icon,
			CreatedBy: &actor.AccountID,
		})
		if slugTaken(err) {
			return apierror.SlugTaken()
		}
		if err != nil {
			return fmt.Errorf("create space: %w", err)
		}
		err = queries.CreateMembership(ctx, dbgen.CreateMembershipParams{
			SpaceID:   spaceID,
			ID:        memberID,
			AccountID: &actor.AccountID,
			Role:      string(authz.RoleOwner),
		})
		if err != nil {
			return fmt.Errorf("create first owner: %w", err)
		}
		err = audit.Record(ctx, queries, spaceID, audit.Event{
			Action:     audit.SpaceCreated,
			Actor:      memberID,
			TargetType: audit.TargetSpace,
			Target:     spaceID,
		})
		if err != nil {
			return err
		}
		view = spaceView(space, memberID, authz.RoleOwner)
		return nil
	})
	return view, err
}

// Get returns a space as one of its members sees it. Owners also get a space that is deleted and can still
// be restored; that is where they take the deletion back.
func (s *Service) Get(ctx context.Context, actor Actor, spaceID uuid.UUID) (openapi.Space, error) {
	var view openapi.Space
	err := s.tenants.InSpace(ctx, actor.AccountID, spaceID, tenant.IncludingDeleted, func(scope *tenant.Scope) error {
		view = scopeView(scope)
		return nil
	})
	return view, err
}

// changedFields names what an update would change, in the spelling of the API.
func changedFields(space dbgen.Space, update dbgen.UpdateSpaceParams) []string {
	var changed []string
	if update.Name != nil && *update.Name != space.Name {
		changed = append(changed, "name")
	}
	if update.Icon != nil && *update.Icon != space.Icon {
		changed = append(changed, "icon")
	}
	for _, setting := range []struct {
		name    string
		next    *bool
		current bool
	}{
		{"settings.membersMayInvite", update.MembersMayInvite, space.MembersMayInvite},
		{"settings.membersMayCreateChannels", update.MembersMayCreateChannels, space.MembersMayCreateChannels},
		{"settings.membersMayMentionChannel", update.MembersMayMentionChannel, space.MembersMayMentionChannel},
		{"settings.invitationLinksEnabled", update.InvitationLinksEnabled, space.InvitationLinksEnabled},
	} {
		if setting.next != nil && *setting.next != setting.current {
			changed = append(changed, setting.name)
		}
	}
	return changed
}

// Update changes name, icon and settings of a space, based on the state the caller has read.
func (s *Service) Update(ctx context.Context, actor Actor, spaceID uuid.UUID, ifMatch *string, body openapi.SpaceUpdate) (openapi.Space, error) {
	fields := &validate.Fields{}
	update := dbgen.UpdateSpaceParams{ID: spaceID}
	if body.Name != nil {
		name := fields.Line("name", *body.Name, 1, maxNameLength)
		update.Name = &name
	}
	if body.Icon != nil {
		icon := fields.Emoji("icon", *body.Icon)
		update.Icon = &icon
	}
	if body.Settings != nil {
		update.MembersMayInvite = body.Settings.MembersMayInvite
		update.MembersMayCreateChannels = body.Settings.MembersMayCreateChannels
		update.MembersMayMentionChannel = body.Settings.MembersMayMentionChannel
		update.InvitationLinksEnabled = body.Settings.InvitationLinksEnabled
	}
	if err := fields.Err(); err != nil {
		return openapi.Space{}, err
	}
	version, err := etag.Version(ifMatch)
	if err != nil {
		return openapi.Space{}, err
	}
	update.Version = version

	var view openapi.Space
	err = s.tenants.InSpace(ctx, actor.AccountID, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if !scope.Member.Can(authz.UpdateSpace, scope.Settings()) {
			return apierror.Forbidden()
		}
		if scope.Space.Version != version {
			return apierror.PreconditionFailed()
		}
		changed := changedFields(scope.Space, update)
		if len(changed) == 0 {
			view = scopeView(scope)
			return nil
		}
		// The version is part of the condition again: somebody may have saved since the read above.
		space, err := scope.Queries.UpdateSpace(ctx, update)
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.PreconditionFailed()
		}
		if err != nil {
			return fmt.Errorf("update space: %w", err)
		}
		err = audit.Record(ctx, scope.Queries, spaceID, audit.Event{
			Action:     audit.SpaceUpdated,
			Actor:      scope.Member.ID,
			TargetType: audit.TargetSpace,
			Target:     spaceID,
			Data:       map[string]any{"changed": changed},
		})
		if err != nil {
			return err
		}
		view = spaceView(space, scope.Member.ID, scope.Member.Role)
		return nil
	})
	return view, err
}

func deletionView(space dbgen.Space) (openapi.SpaceDeletion, bool) {
	if space.DeletedAt == nil || space.PurgeAt == nil {
		return openapi.SpaceDeletion{}, false
	}
	return openapi.SpaceDeletion{DeletedAt: *space.DeletedAt, PurgeAt: *space.PurgeAt}, true
}

// Delete takes a space out of use. Its data stays for the grace period, during which any owner can take
// the deletion back; worker removes the space after that.
func (s *Service) Delete(ctx context.Context, actor Actor, spaceID uuid.UUID, body openapi.SpaceDeletionRequest) (openapi.SpaceDeletion, error) {
	var deletion openapi.SpaceDeletion
	err := s.tenants.InSpace(ctx, actor.AccountID, spaceID, tenant.IncludingDeleted, func(scope *tenant.Scope) error {
		if !scope.Member.Can(authz.DeleteSpace, scope.Settings()) {
			return apierror.Forbidden()
		}
		if body.Slug != scope.Space.Slug {
			return apierror.InvalidFields([]apierror.FieldError{{Field: "slug", Code: apierror.FieldInvalid}})
		}
		if existing, deleted := deletionView(scope.Space); deleted {
			deletion = existing
			return nil
		}
		now := s.now()
		purgeAt := now.Add(deletionGrace)
		space, err := scope.Queries.MarkSpaceDeleted(ctx, dbgen.MarkSpaceDeletedParams{ID: spaceID, DeletedAt: &now, PurgeAt: &purgeAt})
		if errors.Is(err, pgx.ErrNoRows) {
			// Another owner deleted it between the check above and here; theirs is the deletion.
			space, err = scope.Queries.GetSpace(ctx, spaceID)
			if err != nil {
				return fmt.Errorf("load deleted space: %w", err)
			}
			existing, deleted := deletionView(space)
			if !deleted {
				return errors.New("space is neither deleted nor could it be")
			}
			deletion = existing
			return nil
		}
		if err != nil {
			return fmt.Errorf("delete space: %w", err)
		}
		err = audit.Record(ctx, scope.Queries, spaceID, audit.Event{
			Action:     audit.SpaceDeleted,
			Actor:      scope.Member.ID,
			TargetType: audit.TargetSpace,
			Target:     spaceID,
		})
		if err != nil {
			return err
		}
		if err := s.notifyOwners(ctx, scope, NoticeSpaceDeleted, uuid.Nil, nil, actor.Language); err != nil {
			return err
		}
		deletion, _ = deletionView(space)
		return nil
	})
	return deletion, err
}

// Deletion returns since when a space is deleted and until when it can be restored.
func (s *Service) Deletion(ctx context.Context, actor Actor, spaceID uuid.UUID) (openapi.SpaceDeletion, error) {
	var deletion openapi.SpaceDeletion
	err := s.tenants.InSpace(ctx, actor.AccountID, spaceID, tenant.IncludingDeleted, func(scope *tenant.Scope) error {
		if !scope.Member.Can(authz.DeleteSpace, scope.Settings()) {
			return apierror.Forbidden()
		}
		existing, deleted := deletionView(scope.Space)
		if !deleted {
			return apierror.NotFound()
		}
		deletion = existing
		return nil
	})
	return deletion, err
}

// Restore takes the deletion of a space back.
func (s *Service) Restore(ctx context.Context, actor Actor, spaceID uuid.UUID) error {
	return s.tenants.InSpace(ctx, actor.AccountID, spaceID, tenant.IncludingDeleted, func(scope *tenant.Scope) error {
		if !scope.Member.Can(authz.DeleteSpace, scope.Settings()) {
			return apierror.Forbidden()
		}
		if scope.Space.DeletedAt == nil {
			return apierror.NotFound()
		}
		restored, err := scope.Queries.RestoreSpace(ctx, spaceID)
		if err != nil {
			return fmt.Errorf("restore space: %w", err)
		}
		if restored == 0 {
			// Restored by another owner a moment ago, or past the grace period.
			return apierror.NotFound()
		}
		err = audit.Record(ctx, scope.Queries, spaceID, audit.Event{
			Action:     audit.SpaceRestored,
			Actor:      scope.Member.ID,
			TargetType: audit.TargetSpace,
			Target:     spaceID,
		})
		if err != nil {
			return err
		}
		return s.notifyOwners(ctx, scope, NoticeSpaceRestored, uuid.Nil, nil, actor.Language)
	})
}
