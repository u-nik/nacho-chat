package spaces

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Limits of the roles a space makes for itself (docs/specification.md 3.3). Clients read them from x-limits.
const (
	MaxRolesPerSpace         = 50
	MaxRoleNameLength        = 40
	MaxRoleDescriptionLength = 250
)

// reservedRoleNames are what the clients call the four roles every space has, in every language: a role of the space with
// such a name would read like one of them, and whoever gives it would give something else.
var reservedRoleNames = func() []string {
	var names []string
	for _, role := range authz.Roles() {
		names = append(names, string(role))
	}
	for _, language := range locale.Languages {
		for _, name := range []string{"roles.owner", "roles.admin", "roles.member", "roles.guest"} {
			names = append(names, strings.ToLower(locale.In(language).Say(name)))
		}
	}
	return names
}()

// roleNameTaken reports whether err is the refusal of a name another role of the space already has.
func roleNameTaken(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "space_roles_name_key"
}

func permissionViews(permissions []authz.Permission) []openapi.Permission {
	views := make([]openapi.Permission, 0, len(permissions))
	for _, permission := range permissions {
		views = append(views, openapi.Permission(permission))
	}
	return views
}

// heldRole is the role of the space as somebody has it, for what the permission layer says about it.
func heldRole(role dbgen.SpaceRole) authz.Held {
	return authz.Stored(string(authz.RoleMember), &role.ID, &role.Name, role.Permissions)
}

func roleView(role dbgen.SpaceRole, memberCount int32) openapi.SpaceRole {
	return openapi.SpaceRole{
		Id: role.ID, Etag: etag.Of(role.Version), Name: role.Name, Description: role.Description,
		// The settings of the space say nothing about a role of its own.
		Permissions: permissionViews(authz.PermissionsOf(heldRole(role), authz.Settings{})),
		MemberCount: int(memberCount), CreatedAt: role.CreatedAt,
	}
}

// seesRoles refuses whoever does not see what is everybody's in the space: which roles it made for itself is closed to a
// guest, like its groups (docs/specification.md 3.3).
func seesRoles(scope *tenant.Scope) error {
	if !scope.Member.SeesWholeSpace() {
		return apierror.Forbidden()
	}
	return nil
}

// lockForRoles puts a change to the roles of the space behind the lock every change to roles and members takes first, and
// lets only whoever may make it through: what scope knows about who acts is as of that lock.
func lockForRoles(ctx context.Context, scope *tenant.Scope) error {
	if err := scope.Lock(ctx); err != nil {
		return err
	}
	if !scope.Member.CanAsOwner(authz.EditRoles) {
		return apierror.Forbidden()
	}
	return nil
}

// lockRole returns the role as it is now, locked, if it still has the version the caller has read.
func lockRole(ctx context.Context, scope *tenant.Scope, roleID uuid.UUID, version int32) (dbgen.SpaceRole, error) {
	role, err := scope.Queries.LockSpaceRole(ctx, dbgen.LockSpaceRoleParams{SpaceID: scope.Space.ID, ID: roleID})
	if errors.Is(err, pgx.ErrNoRows) {
		return role, apierror.NotFound()
	}
	if err != nil {
		return role, fmt.Errorf("lock role: %w", err)
	}
	if role.Version != version {
		return role, apierror.PreconditionFailed()
	}
	return role, nil
}

func loadRole(ctx context.Context, scope *tenant.Scope, roleID uuid.UUID) (dbgen.GetSpaceRoleRow, error) {
	row, err := scope.Queries.GetSpaceRole(ctx, dbgen.GetSpaceRoleParams{SpaceID: scope.Space.ID, ID: roleID})
	if errors.Is(err, pgx.ErrNoRows) {
		return row, apierror.NotFound()
	}
	if err != nil {
		return row, fmt.Errorf("load role: %w", err)
	}
	return row, nil
}

func recordRole(ctx context.Context, scope *tenant.Scope, action string, roleID uuid.UUID, data map[string]any) error {
	return audit.Record(ctx, scope.Queries, scope.Space.ID, audit.Event{
		Action: action, Actor: scope.Member.ID, TargetType: audit.TargetRole, Target: roleID, Data: data,
	})
}

// ListRoles returns the four roles every space has, with what they allow in this one, and the roles it made for itself.
// The space has at most MaxRolesPerSpace of them, so there are no pages.
func (s *Service) ListRoles(ctx context.Context, actor Actor, spaceID uuid.UUID) (openapi.SpaceRoleList, error) {
	var list openapi.SpaceRoleList
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.SpaceRoleList{BuiltIn: []openapi.BuiltInRole{}, Items: []openapi.SpaceRole{}}
		if err := seesRoles(scope); err != nil {
			return err
		}
		rows, err := scope.Queries.CountBuiltInRoles(ctx, spaceID)
		if err != nil {
			return fmt.Errorf("count members by role: %w", err)
		}
		counts := make(map[authz.Role]int, len(rows))
		for _, row := range rows {
			counts[authz.Role(row.Role)] = int(row.MemberCount)
		}
		for _, role := range authz.Roles() {
			allowed := authz.PermissionsOf(authz.BuiltIn(role), tenant.SettingsOf(scope.Space))
			list.BuiltIn = append(list.BuiltIn, openapi.BuiltInRole{
				Role: openapi.Role(role), Permissions: permissionViews(allowed), MemberCount: counts[role],
			})
		}
		roles, err := scope.Queries.ListSpaceRoles(ctx, spaceID)
		if err != nil {
			return fmt.Errorf("list roles: %w", err)
		}
		for _, row := range roles {
			list.Items = append(list.Items, roleView(row.SpaceRole, row.MemberCount))
		}
		return nil
	})
	return list, err
}

// GetRole returns one role of the space.
func (s *Service) GetRole(ctx context.Context, actor Actor, spaceID, roleID uuid.UUID) (openapi.SpaceRole, error) {
	var view openapi.SpaceRole
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := seesRoles(scope); err != nil {
			return err
		}
		row, err := loadRole(ctx, scope, roleID)
		if err != nil {
			return err
		}
		view = roleView(row.SpaceRole, row.MemberCount)
		return nil
	})
	return view, err
}

// roleFields checks name, description and permissions of a role; nil leaves a field as it is. The permissions come back
// once each, in the order they are listed everywhere: one the server does not know is refused, since nobody could say what
// it gives.
func roleFields(fields *validate.Fields, name, description *string, permissions *[]openapi.Permission) (string, string, []string) {
	var checkedName, checkedDescription string
	if name != nil {
		checkedName = fields.Line("name", *name, 1, MaxRoleNameLength)
		if slices.Contains(reservedRoleNames, strings.ToLower(checkedName)) {
			fields.Add("name", apierror.FieldReserved)
		}
	}
	if description != nil {
		checkedDescription = fields.Line("description", *description, 0, MaxRoleDescriptionLength)
	}
	allowed := []string{}
	if permissions != nil {
		known := authz.Permissions()
		for _, permission := range *permissions {
			if !slices.Contains(known, authz.Permission(permission)) {
				fields.Add("permissions", apierror.FieldInvalid)
				break
			}
		}
		for _, permission := range known {
			if slices.Contains(*permissions, openapi.Permission(permission)) {
				allowed = append(allowed, string(permission))
			}
		}
	}
	return checkedName, checkedDescription, allowed
}

// CreateRole makes a role nobody has yet.
func (s *Service) CreateRole(ctx context.Context, actor Actor, spaceID uuid.UUID, body openapi.SpaceRoleCreate) (openapi.SpaceRole, error) {
	fields := &validate.Fields{}
	name, description, permissions := roleFields(fields, &body.Name, body.Description, &body.Permissions)
	if body.Permissions == nil {
		fields.Add("permissions", apierror.FieldRequired)
	}
	if err := fields.Err(); err != nil {
		return openapi.SpaceRole{}, err
	}
	id, err := uuid.NewV7()
	if err != nil {
		return openapi.SpaceRole{}, err
	}
	var view openapi.SpaceRole
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := lockForRoles(ctx, scope); err != nil {
			return err
		}
		count, err := scope.Queries.CountSpaceRoles(ctx, spaceID)
		if err != nil {
			return fmt.Errorf("count roles: %w", err)
		}
		if count >= MaxRolesPerSpace {
			return apierror.LimitReached(fmt.Sprintf("a space has at most %d roles of its own", MaxRolesPerSpace))
		}
		role, err := scope.Queries.CreateSpaceRole(ctx, dbgen.CreateSpaceRoleParams{
			SpaceID: spaceID, ID: id, Name: name, Description: description, Permissions: permissions,
		})
		if roleNameTaken(err) {
			return apierror.RoleNameTaken()
		}
		if err != nil {
			return fmt.Errorf("create role: %w", err)
		}
		if err := recordRole(ctx, scope, audit.RoleCreated, id, map[string]any{"name": name, "permissions": permissions}); err != nil {
			return err
		}
		spaceChanged(scope.Outbox, spaceID)
		view = roleView(role, 0)
		return nil
	})
	return view, err
}

// UpdateRole changes name, description and permissions of a role, based on the version the caller has read. Whoever has the
// role may from their next request on what it allows then: nothing holds on to what it allowed before.
func (s *Service) UpdateRole(ctx context.Context, actor Actor, spaceID, roleID uuid.UUID, ifMatch *string, body openapi.SpaceRoleUpdate) (openapi.SpaceRole, error) {
	fields := &validate.Fields{}
	name, description, permissions := roleFields(fields, body.Name, body.Description, body.Permissions)
	if err := fields.Err(); err != nil {
		return openapi.SpaceRole{}, err
	}
	version, err := etag.Version(ifMatch)
	if err != nil {
		return openapi.SpaceRole{}, err
	}
	var view openapi.SpaceRole
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := lockForRoles(ctx, scope); err != nil {
			return err
		}
		role, err := lockRole(ctx, scope, roleID, version)
		if err != nil {
			return err
		}
		next := dbgen.UpdateSpaceRoleParams{
			SpaceID: spaceID, ID: roleID, Version: version,
			Name: role.Name, Description: role.Description, Permissions: role.Permissions,
		}
		var changed []string
		// The lists of members name the role of each, and the list of who may post in a channel asks what it allows.
		listed := false
		if body.Name != nil && name != role.Name {
			next.Name = name
			changed = append(changed, "name")
			listed = true
		}
		if body.Description != nil && description != role.Description {
			next.Description = description
			changed = append(changed, "description")
		}
		data := map[string]any{"name": next.Name}
		if body.Permissions != nil {
			// What is stored may name a permission only a newer release knows. Whoever sends the list has not seen it, so
			// the role no longer has it, and the log says so.
			added, removed := without(permissions, role.Permissions), without(role.Permissions, permissions)
			if len(added)+len(removed) > 0 {
				next.Permissions = permissions
				changed = append(changed, "permissions")
				data["added"], data["removed"] = added, removed
				listed = listed || slices.Contains(slices.Concat(added, removed), string(authz.ManageChannels))
			}
		}
		if len(changed) > 0 {
			data["changed"] = changed
			if _, err := scope.Queries.UpdateSpaceRole(ctx, next); roleNameTaken(err) {
				return apierror.RoleNameTaken()
			} else if errors.Is(err, pgx.ErrNoRows) {
				return apierror.PreconditionFailed()
			} else if err != nil {
				return fmt.Errorf("update role: %w", err)
			}
			if err := recordRole(ctx, scope, audit.RoleUpdated, roleID, data); err != nil {
				return err
			}
			spaceChanged(scope.Outbox, spaceID)
			if listed {
				if err := membersChanged(ctx, scope.Queries, scope.Outbox, spaceID); err != nil {
					return err
				}
			}
		}
		row, err := loadRole(ctx, scope, roleID)
		if err != nil {
			return err
		}
		view = roleView(row.SpaceRole, row.MemberCount)
		return nil
	})
	return view, err
}

// without returns what of some is not in others.
func without(some, others []string) []string {
	rest := []string{}
	for _, one := range some {
		if !slices.Contains(others, one) {
			rest = append(rest, one)
		}
	}
	return rest
}

// DeleteRole deletes a role, based on the version the caller has read. Whoever has it is a plain member from then on.
func (s *Service) DeleteRole(ctx context.Context, actor Actor, spaceID, roleID uuid.UUID, ifMatch *string) error {
	version, err := etag.Version(ifMatch)
	if err != nil {
		return err
	}
	return s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := lockForRoles(ctx, scope); err != nil {
			return err
		}
		role, err := lockRole(ctx, scope, roleID, version)
		if err != nil {
			return err
		}
		had, err := scope.Queries.TakeSpaceRole(ctx, dbgen.TakeSpaceRoleParams{SpaceID: spaceID, RoleID: roleID})
		if err != nil {
			return fmt.Errorf("take role from its members: %w", err)
		}
		if _, err := scope.Queries.DeleteSpaceRole(ctx, dbgen.DeleteSpaceRoleParams{SpaceID: spaceID, ID: roleID}); err != nil {
			return fmt.Errorf("delete role: %w", err)
		}
		err = recordRole(ctx, scope, audit.RoleDeleted, roleID, map[string]any{
			"name": role.Name, "permissions": role.Permissions, "members": had,
		})
		if err != nil {
			return err
		}
		// Everybody loads the Space again, and with it what they may there themselves; the members of the space, who has
		// which role. No guest hears of the members: they do not see a role of the space, and none of them had one.
		spaceChanged(scope.Outbox, spaceID)
		return membersChanged(ctx, scope.Queries, scope.Outbox, spaceID)
	})
}
