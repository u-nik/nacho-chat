package spaces

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Limits of user groups (docs/specification.md 3.21). Clients read them from x-limits.
const (
	MaxGroupsPerSpace         = 200
	MaxMembersPerGroup        = chat.MaxMembersPerGroup
	MaxGroupHandleLength      = chat.MaxChannelNameLength
	MaxGroupDescriptionLength = 1000
)

// reservedHandles are the words of the mentions of everybody (docs/specification.md 3.9).
var reservedHandles = []string{"channel", "here"}

// handleTaken reports whether err is the refusal of a handle another group of the space already has.
func handleTaken(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "user_groups_space_id_handle_key"
}

// belongs says whether the member who asks is in the group.
func groupView(group dbgen.UserGroup, memberCount int32, belongs bool) openapi.Group {
	return openapi.Group{
		Id:          group.ID,
		Etag:        etag.Of(group.Version),
		Handle:      group.Handle,
		Name:        group.Name,
		Description: group.Description,
		MemberCount: int(memberCount),
		Belongs:     belongs,
		CreatedBy:   group.CreatedBy,
		CreatedAt:   group.CreatedAt,
	}
}

// seesGroups refuses whoever does not see what is everybody's in the space: for a guest its groups do not
// exist, neither to read nor to belong to (docs/specification.md 3.3).
func seesGroups(scope *tenant.Scope) error {
	if !scope.Member.SeesWholeSpace() {
		return apierror.Forbidden()
	}
	return nil
}

func loadGroup(ctx context.Context, scope *tenant.Scope, groupID uuid.UUID) (openapi.Group, error) {
	if err := seesGroups(scope); err != nil {
		return openapi.Group{}, err
	}
	row, err := scope.Queries.GetGroup(ctx, dbgen.GetGroupParams{SpaceID: scope.Space.ID, ID: groupID, MemberID: scope.Member.ID})
	if errors.Is(err, pgx.ErrNoRows) {
		return openapi.Group{}, apierror.NotFound()
	}
	if err != nil {
		return openapi.Group{}, fmt.Errorf("load group: %w", err)
	}
	return groupView(row.UserGroup, row.MemberCount, row.Belongs), nil
}

// lockGroup puts every change to a group behind the lock of the space, which all changes to who is addressed
// take first, and returns the group as it is now. What scope knows about who acts is as of that lock, so
// rights are checked after it: whoever may not manage the group gets forbidden.
func lockGroup(ctx context.Context, scope *tenant.Scope, groupID uuid.UUID) (dbgen.UserGroup, error) {
	if err := scope.Lock(ctx); err != nil {
		return dbgen.UserGroup{}, err
	}
	if err := seesGroups(scope); err != nil {
		return dbgen.UserGroup{}, err
	}
	group, err := scope.Queries.LockGroup(ctx, dbgen.LockGroupParams{SpaceID: scope.Space.ID, ID: groupID})
	if errors.Is(err, pgx.ErrNoRows) {
		return group, apierror.NotFound()
	}
	if err != nil {
		return group, fmt.Errorf("lock group: %w", err)
	}
	if !scope.Member.CanManageGroup(group.CreatedBy) {
		return group, apierror.Forbidden()
	}
	return group, nil
}

func recordGroup(ctx context.Context, scope *tenant.Scope, action string, groupID uuid.UUID, data map[string]any) error {
	return audit.Record(ctx, scope.Queries, scope.Space.ID, audit.Event{
		Action:     action,
		Actor:      scope.Member.ID,
		TargetType: audit.TargetGroup,
		Target:     groupID,
		Data:       data,
	})
}

type groupCursor struct {
	Handle string    `json:"h"`
	ID     uuid.UUID `json:"i"`
}

// ListGroups returns a page of the groups of a space, by handle. Every member sees every group; a guest sees
// none (seesGroups).
func (s *Service) ListGroups(ctx context.Context, actor Actor, spaceID uuid.UUID, cursor *string, limit *int) (openapi.GroupList, error) {
	var list openapi.GroupList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	var position groupCursor
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	// PostgreSQL takes no text with a zero byte; a cursor the server handed out never has one.
	if strings.ContainsRune(position.Handle, 0) {
		return list, page.InvalidCursor()
	}
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.GroupList{Items: []openapi.Group{}}
		if err := seesGroups(scope); err != nil {
			return err
		}
		rows, err := scope.Queries.ListGroups(ctx, dbgen.ListGroupsParams{
			SpaceID: spaceID, MemberID: scope.Member.ID, AfterHandle: position.Handle, AfterID: position.ID, MaxRows: int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list groups: %w", err)
		}
		rows, more := page.Next(rows, size)
		for _, row := range rows {
			list.Items = append(list.Items, groupView(row.UserGroup, row.MemberCount, row.Belongs))
		}
		if more {
			last := rows[len(rows)-1].UserGroup
			list.NextCursor, err = page.Encode(groupCursor{Handle: last.Handle, ID: last.ID})
		}
		return err
	})
	return list, err
}

// GetGroup returns one group.
func (s *Service) GetGroup(ctx context.Context, actor Actor, spaceID, groupID uuid.UUID) (openapi.Group, error) {
	var view openapi.Group
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		var err error
		view, err = loadGroup(ctx, scope, groupID)
		return err
	})
	return view, err
}

// groupFields checks handle, name and description of a group; nil leaves a field as it is.
func groupFields(fields *validate.Fields, handle, name, description *string) (string, string, string) {
	var checkedHandle, checkedName, checkedDescription string
	if handle != nil {
		checkedHandle = chat.CheckHandle(fields, "handle", *handle)
		// @channel and @here address everybody: a group of that handle would read like them.
		if slices.Contains(reservedHandles, checkedHandle) {
			fields.Add("handle", apierror.FieldReserved)
		}
	}
	if name != nil {
		checkedName = fields.Line("name", *name, 1, validate.MaxNameLength)
	}
	if description != nil {
		checkedDescription = fields.Text("description", *description, 0, MaxGroupDescriptionLength)
	}
	return checkedHandle, checkedName, checkedDescription
}

// CreateGroup makes a group without members. Members create groups while the space lets them; whoever may
// create groups manages those they created.
func (s *Service) CreateGroup(ctx context.Context, actor Actor, spaceID uuid.UUID, body openapi.GroupCreate) (openapi.Group, error) {
	fields := &validate.Fields{}
	handle, name, description := groupFields(fields, &body.Handle, &body.Name, body.Description)
	if err := fields.Err(); err != nil {
		return openapi.Group{}, err
	}
	id, err := uuid.NewV7()
	if err != nil {
		return openapi.Group{}, err
	}
	var view openapi.Group
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		// Behind the lock the count of groups cannot change underneath.
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if !scope.Member.Can(authz.CreateGroups) {
			return apierror.Forbidden()
		}
		count, err := scope.Queries.CountGroups(ctx, spaceID)
		if err != nil {
			return fmt.Errorf("count groups: %w", err)
		}
		if count >= MaxGroupsPerSpace {
			return apierror.LimitReached("a space has at most 200 groups")
		}
		group, err := scope.Queries.CreateGroup(ctx, dbgen.CreateGroupParams{
			SpaceID: spaceID, ID: id, Handle: handle, Name: name, Description: description, CreatedBy: scope.Member.ID,
		})
		if handleTaken(err) {
			return apierror.GroupHandleTaken()
		}
		if err != nil {
			return fmt.Errorf("create group: %w", err)
		}
		if err := recordGroup(ctx, scope, audit.GroupCreated, id, nil); err != nil {
			return err
		}
		groupsChanged(scope.Outbox, spaceID)
		view = groupView(group, 0, false)
		return nil
	})
	return view, err
}

// UpdateGroup changes handle, name and description of a group, based on the version the caller has read.
// Whoever sends a field needs the right to change the group, whether or not the value differs.
func (s *Service) UpdateGroup(ctx context.Context, actor Actor, spaceID, groupID uuid.UUID, ifMatch *string, body openapi.GroupUpdate) (openapi.Group, error) {
	fields := &validate.Fields{}
	handle, name, description := groupFields(fields, body.Handle, body.Name, body.Description)
	if err := fields.Err(); err != nil {
		return openapi.Group{}, err
	}
	version, err := etag.Version(ifMatch)
	if err != nil {
		return openapi.Group{}, err
	}
	var view openapi.Group
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		group, err := lockGroup(ctx, scope, groupID)
		if err != nil {
			return err
		}
		if group.Version != version {
			return apierror.PreconditionFailed()
		}
		next := dbgen.UpdateGroupParams{
			SpaceID: spaceID, ID: groupID, Version: version,
			Handle: group.Handle, Name: group.Name, Description: group.Description,
		}
		var changed []string
		if body.Handle != nil && handle != group.Handle {
			next.Handle = handle
			changed = append(changed, "handle")
		}
		if body.Name != nil && name != group.Name {
			next.Name = name
			changed = append(changed, "name")
		}
		if body.Description != nil && description != group.Description {
			next.Description = description
			changed = append(changed, "description")
		}
		if len(changed) == 0 {
			view, err = loadGroup(ctx, scope, groupID)
			return err
		}
		if _, err := scope.Queries.UpdateGroup(ctx, next); handleTaken(err) {
			return apierror.GroupHandleTaken()
		} else if errors.Is(err, pgx.ErrNoRows) {
			return apierror.PreconditionFailed()
		} else if err != nil {
			return fmt.Errorf("update group: %w", err)
		}
		if err := recordGroup(ctx, scope, audit.GroupUpdated, groupID, map[string]any{"changed": changed}); err != nil {
			return err
		}
		groupsChanged(scope.Outbox, spaceID)
		view, err = loadGroup(ctx, scope, groupID)
		return err
	})
	return view, err
}

// DeleteGroup deletes a group with its members. Messages keep the token of the group as text, and whom they
// mentioned through it stays as it was.
func (s *Service) DeleteGroup(ctx context.Context, actor Actor, spaceID, groupID uuid.UUID) error {
	return s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, err := lockGroup(ctx, scope, groupID); err != nil {
			return err
		}
		if _, err := scope.Queries.DeleteGroup(ctx, dbgen.DeleteGroupParams{SpaceID: spaceID, ID: groupID}); err != nil {
			return fmt.Errorf("delete group: %w", err)
		}
		if err := recordGroup(ctx, scope, audit.GroupDeleted, groupID, nil); err != nil {
			return err
		}
		groupsChanged(scope.Outbox, spaceID)
		return nil
	})
}

type groupMemberCursor struct {
	Name string    `json:"n"`
	ID   uuid.UUID `json:"i"`
}

func groupMemberView(spaceID uuid.UUID, id uuid.UUID, kind, name, status string, held authz.Held, avatar *uuid.UUID, addedAt time.Time) openapi.GroupMember {
	ref := openapi.MemberRef{Id: id, Kind: openapi.MemberKind(kind), Name: name, Status: openapi.MemberStatus(status)}
	if avatar != nil {
		address := urls.MemberAvatar(spaceID.String(), id.String(), avatar.String())
		ref.AvatarUrl = &address
	}
	return openapi.GroupMember{Member: ref, Role: openapi.Role(held.Role), CustomRole: chat.CustomRole(held), AddedAt: addedAt}
}

// ListGroupMembers returns a page of the members of a group, by name. Every member of the space sees them.
func (s *Service) ListGroupMembers(ctx context.Context, actor Actor, spaceID, groupID uuid.UUID, cursor *string, limit *int) (openapi.GroupMemberList, error) {
	var list openapi.GroupMemberList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	var position groupMemberCursor
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	if strings.ContainsRune(position.Name, 0) {
		return list, page.InvalidCursor()
	}
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.GroupMemberList{Items: []openapi.GroupMember{}}
		if _, err := loadGroup(ctx, scope, groupID); err != nil {
			return err
		}
		rows, err := scope.Queries.ListGroupMembers(ctx, dbgen.ListGroupMembersParams{
			SpaceID: spaceID, GroupID: groupID, AfterName: position.Name, AfterID: position.ID, MaxRows: int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list members of group: %w", err)
		}
		rows, more := page.Next(rows, size)
		for _, row := range rows {
			held := authz.Stored(row.Role, row.RoleID, row.RoleName, nil)
			list.Items = append(list.Items, groupMemberView(spaceID, row.ID, row.Kind, row.Name, row.Status, held, row.AvatarID, row.AddedAt))
		}
		if more {
			last := rows[len(rows)-1]
			list.NextCursor, err = page.Encode(groupMemberCursor{Name: last.SortName, ID: last.ID})
		}
		return err
	})
	return list, err
}

// AddGroupMember puts an active member of the space into a group. It reports whether the member was added;
// for somebody who belongs to the group already it returns the membership there is.
func (s *Service) AddGroupMember(ctx context.Context, actor Actor, spaceID, groupID, memberID uuid.UUID) (openapi.GroupMember, bool, error) {
	var view openapi.GroupMember
	var added bool
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		added = false
		if _, err := lockGroup(ctx, scope, groupID); err != nil {
			return err
		}
		// The lock of the space holds the status and the role of the member as well: deactivating, removing
		// and turning somebody into a guest take it. A guest belongs to no group: for the groups of the space
		// they are not there, as the groups are not there for them (docs/specification.md 3.3).
		target, err := scope.Queries.GetMember(ctx, dbgen.GetMemberParams{SpaceID: spaceID, ID: memberID})
		// Nor does an external member, who stands for somebody of another space (3.27).
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && (target.Status != statusActive || !authz.JoinsGroups(authz.Role(target.Role)) || target.Kind == kindExternal)) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load member: %w", err)
		}
		held := authz.Stored(target.Role, target.RoleID, target.RoleName, target.RolePermissions)
		addedAt, err := scope.Queries.GetGroupMember(ctx, dbgen.GetGroupMemberParams{SpaceID: spaceID, GroupID: groupID, MemberID: memberID})
		switch {
		case err == nil:
			view = groupMemberView(spaceID, target.ID, target.Kind, memberName(target.DisplayName, target.AccountName), target.Status, held, target.AvatarID, addedAt)
			return nil
		case !errors.Is(err, pgx.ErrNoRows):
			return fmt.Errorf("look up member of group: %w", err)
		}
		count, err := scope.Queries.CountGroupMembers(ctx, dbgen.CountGroupMembersParams{SpaceID: spaceID, GroupID: groupID})
		if err != nil {
			return fmt.Errorf("count members of group: %w", err)
		}
		if count >= MaxMembersPerGroup {
			return apierror.LimitReached("a group has at most 1000 members")
		}
		if _, err := scope.Queries.AddGroupMember(ctx, dbgen.AddGroupMemberParams{SpaceID: spaceID, GroupID: groupID, MemberID: memberID}); err != nil {
			return fmt.Errorf("add member to group: %w", err)
		}
		if addedAt, err = scope.Queries.GetGroupMember(ctx, dbgen.GetGroupMemberParams{SpaceID: spaceID, GroupID: groupID, MemberID: memberID}); err != nil {
			return fmt.Errorf("load member of group: %w", err)
		}
		if err := recordGroup(ctx, scope, audit.GroupMemberAdded, groupID, map[string]any{"member": memberID.String()}); err != nil {
			return err
		}
		groupsChanged(scope.Outbox, spaceID)
		view = groupMemberView(spaceID, target.ID, target.Kind, memberName(target.DisplayName, target.AccountName), target.Status, held, target.AvatarID, addedAt)
		added = true
		return nil
	})
	return view, added, err
}

// RemoveGroupMember takes a member out of a group.
func (s *Service) RemoveGroupMember(ctx context.Context, actor Actor, spaceID, groupID, memberID uuid.UUID) error {
	return s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, err := lockGroup(ctx, scope, groupID); err != nil {
			return err
		}
		removed, err := scope.Queries.RemoveGroupMember(ctx, dbgen.RemoveGroupMemberParams{SpaceID: spaceID, GroupID: groupID, MemberID: memberID})
		if err != nil {
			return fmt.Errorf("remove member from group: %w", err)
		}
		if removed == 0 {
			return apierror.NotFound()
		}
		if err := recordGroup(ctx, scope, audit.GroupMemberRemoved, groupID, map[string]any{"member": memberID.String()}); err != nil {
			return err
		}
		groupsChanged(scope.Outbox, spaceID)
		return nil
	})
}

// leaveGroups takes somebody who leaves the space or is removed from it out of all its groups. The caller
// holds the lock of the space. The space hears members.changed for it, which makes browsers reload the groups
// as well: a second event would have every browser of the space load them twice.
func leaveGroups(ctx context.Context, scope *tenant.Scope, memberID uuid.UUID) error {
	if _, err := scope.Queries.RemoveMemberFromGroups(ctx, dbgen.RemoveMemberFromGroupsParams{SpaceID: scope.Space.ID, MemberID: memberID}); err != nil {
		return fmt.Errorf("remove member from groups: %w", err)
	}
	return nil
}
