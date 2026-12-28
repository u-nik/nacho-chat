package spaces

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/customstatus"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// States of a membership as the database stores them.
const (
	statusActive      = "active"
	statusDeactivated = "deactivated"
	statusRemoved     = "removed"
)

// Kinds of members as the database stores them (docs/specification.md 3.22).
const (
	kindPerson   = "person"
	kindBot      = "bot"
	kindExternal = "external"
	kindImported = "imported"
)

// memberRow is what the queries for one member and for a page of them have in common.
type memberRow struct {
	ID           uuid.UUID
	Kind         string
	Held         authz.Held
	Status       string
	DisplayName  string
	CreatedAt    time.Time
	AccountName  string
	AccountEmail string
	AvatarID     *uuid.UUID
	GuestUntil   *time.Time
	SpaceAvatar  bool
	// Title and Phone are what the member says about themselves; empty when they say nothing.
	Title string
	Phone string
	// TimeZone is empty as well while the account does not let others see its local time.
	TimeZone string
	// ExternalSpace is the name of the other space an external member belongs to (docs/specification.md 3.27).
	ExternalSpace *string
	CustomStatus  customstatus.Row
}

// memberName is the name a member goes by in the space.
func memberName(displayName, accountName string) string {
	if displayName != "" {
		return displayName
	}
	return accountName
}

// Lengths of what a member says about themselves on their profile card, in characters.
const (
	MaxMemberTitleLength = 100
	MaxMemberPhoneLength = 40
)

// memberView shows a member to viewer. The address and the phone number are a person's, for whom authz lets see
// them, and no longer for anybody once the member has been removed; the end date of a guest is for those who manage
// guests and for the guest themselves. A role of the space is for everybody who sees the whole space.
func memberView(viewer authz.Member, spaceID uuid.UUID, row memberRow) openapi.Member {
	view := openapi.Member{
		Id:          row.ID,
		Kind:        openapi.MemberKind(row.Kind),
		Role:        openapi.Role(row.Held.Role),
		Status:      openapi.MemberStatus(row.Status),
		Name:        memberName(row.DisplayName, row.AccountName),
		DisplayName: row.DisplayName,
		SpaceAvatar: row.SpaceAvatar,
		JoinedAt:    row.CreatedAt,
	}
	if viewer.SeesWholeSpace() {
		view.CustomRole = chat.CustomRole(row.Held)
	}
	if row.Kind == kindPerson && row.AccountEmail != "" && row.Status != statusRemoved && viewer.SeesEmail(row.ID) {
		email := row.AccountEmail
		view.Email = &email
	}
	describeMember(&view, viewer, row)
	if row.GuestUntil != nil && row.Held.Role == authz.RoleGuest && viewer.SeesGuestUntil(row.ID) {
		until := *row.GuestUntil
		view.GuestUntil = &until
	}
	if row.AvatarID != nil {
		address := urls.MemberAvatar(spaceID.String(), row.ID.String(), row.AvatarID.String())
		view.AvatarUrl = &address
	}
	if row.Kind == kindExternal {
		view.ExternalSpace = row.ExternalSpace
	}
	view.CustomStatus = row.CustomStatus.View(spaceID, row.Status == statusActive, time.Now())
	return view
}

// describeMember adds what the profile card of a person says beyond name and address (docs/specification.md 3.3): the
// name of their account next to another one in the space, title, phone number and time zone. A bot, somebody of another
// space and somebody of an imported workspace have none of it, and of a former member only the name is left.
func describeMember(view *openapi.Member, viewer authz.Member, row memberRow) {
	if row.Kind != kindPerson || row.Status == statusRemoved {
		return
	}
	if row.AccountName != "" && row.AccountName != view.Name {
		view.AccountName = &row.AccountName
	}
	if row.Title != "" {
		view.Title = &row.Title
	}
	if row.Phone != "" && viewer.SeesPhone(row.ID) {
		view.Phone = &row.Phone
	}
	if row.TimeZone != "" && row.Status == statusActive && viewer.SeesTimeZones() {
		view.TimeZone = &row.TimeZone
	}
}

func loadMember(ctx context.Context, queries *dbgen.Queries, viewer authz.Member, spaceID, memberID uuid.UUID) (openapi.Member, error) {
	view, _, err := loadMemberWithRole(ctx, queries, viewer, spaceID, memberID)
	return view, err
}

// loadMemberWithRole is loadMember for a caller who asks what may be done to the member: that depends on what their role
// allows, which the view does not say.
func loadMemberWithRole(ctx context.Context, queries *dbgen.Queries, viewer authz.Member, spaceID, memberID uuid.UUID) (openapi.Member, authz.Held, error) {
	row, err := queries.GetMember(ctx, dbgen.GetMemberParams{SpaceID: spaceID, ID: memberID})
	if errors.Is(err, pgx.ErrNoRows) {
		return openapi.Member{}, authz.Held{}, apierror.NotFound()
	}
	if err != nil {
		return openapi.Member{}, authz.Held{}, fmt.Errorf("load member: %w", err)
	}
	held := authz.Stored(row.Role, row.RoleID, row.RoleName, row.RolePermissions)
	view := memberView(viewer, spaceID, memberRow{
		ID: row.ID, Kind: row.Kind, Held: held, Status: row.Status, DisplayName: row.DisplayName,
		CreatedAt: row.CreatedAt, AccountName: row.AccountName, AccountEmail: row.AccountEmail, AvatarID: row.AvatarID,
		GuestUntil:    row.GuestUntil,
		SpaceAvatar:   row.SpaceAvatar,
		Title:         row.Title,
		Phone:         row.Phone,
		TimeZone:      row.TimeZone,
		ExternalSpace: row.ExternalSpace,
		CustomStatus: customstatus.Row{
			Emoji: row.CustomStatusEmoji, Text: row.CustomStatusText, Until: row.CustomStatusUntil,
			EmojiID: row.StatusEmojiID, EmojiName: row.StatusEmojiName, EmojiImage: row.StatusEmojiImage, EmojiAnimated: row.StatusEmojiAnimated,
		},
	})
	if row.Kind == kindImported && viewer.SeesImportedAddress() {
		view.Email, err = queries.GetImportedMemberEmail(ctx, dbgen.GetImportedMemberEmailParams{SpaceID: spaceID, MemberID: memberID})
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return openapi.Member{}, authz.Held{}, fmt.Errorf("load address of stand-in: %w", err)
		}
	}
	return view, held, nil
}

type memberCursor struct {
	Name string    `json:"n"`
	ID   uuid.UUID `json:"i"`
}

// MemberFilter narrows the member list. Query keeps names that contain the text, whatever the case: whoever
// picks or mentions somebody searches this way instead of loading the whole list. Status keeps the members
// with that status, Role those with that role, RoleID those with that role of the space, Outside those who do not belong
// to that conversation: whom one may still add. Inside keeps those who do: whom a channel may name among whoever may post.
type MemberFilter struct {
	Query  *string
	Status *openapi.ListMembersParamsStatus
	Role   *openapi.Role
	RoleID *uuid.UUID
	// Bots, if set, lets through only the bots of the space or only everybody else.
	Bots    *bool
	Outside *uuid.UUID
	Inside  *uuid.UUID
}

// ListMembers returns a page of the active and deactivated members of a space, by name, as filter narrows
// it. A conversation in filter that the actor may not see is not_found, as it is everywhere else, and so is a role of the
// space that does not exist, which every one is for a guest. A guest gets only whom they see (chat.SeesMember).
func (s *Service) ListMembers(ctx context.Context, actor Actor, spaceID uuid.UUID, filter MemberFilter, cursor *string, limit *int) (openapi.MemberList, error) {
	var list openapi.MemberList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	search := ""
	if query := filter.Query; query != nil {
		if !utf8.ValidString(*query) || strings.ContainsRune(*query, 0) || utf8.RuneCountInString(*query) > validate.MaxNameLength {
			return list, apierror.InvalidFields([]apierror.FieldError{{Field: "query", Code: apierror.FieldInvalid}})
		}
		// The case is folded where the names are: two ways of folding would not agree on every letter.
		search = strings.TrimSpace(*query)
	}
	status := ""
	if filter.Status != nil {
		if !filter.Status.Valid() {
			return list, apierror.InvalidFields([]apierror.FieldError{{Field: "status", Code: apierror.FieldInvalid}})
		}
		status = string(*filter.Status)
	}
	role := ""
	if filter.Role != nil {
		if !authz.Role(*filter.Role).Valid() {
			return list, apierror.InvalidFields([]apierror.FieldError{{Field: "role", Code: apierror.FieldInvalid}})
		}
		role = string(*filter.Role)
	}
	var position memberCursor
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	// PostgreSQL takes no text with a zero byte; a cursor the server handed out never has one.
	if strings.ContainsRune(position.Name, 0) {
		return list, page.InvalidCursor()
	}
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.MemberList{Items: []openapi.Member{}}
		for _, conversation := range []*uuid.UUID{filter.Outside, filter.Inside} {
			if conversation == nil {
				continue
			}
			if err := chat.CheckVisible(ctx, scope, *conversation); err != nil {
				return err
			}
		}
		var guest *uuid.UUID
		if !scope.Member.SeesWholeSpace() {
			guest = &scope.Member.ID
		}
		if filter.RoleID != nil {
			if guest != nil {
				return apierror.NotFound()
			}
			if _, err := loadRole(ctx, scope, *filter.RoleID); err != nil {
				return err
			}
		}
		rows, err := scope.Queries.ListMembers(ctx, dbgen.ListMembersParams{
			SpaceID:   spaceID,
			Status:    status,
			Role:      role,
			RoleID:    filter.RoleID,
			Bots:      filter.Bots,
			Guest:     guest,
			ViewerID:  scope.Member.ID,
			Outside:   filter.Outside,
			Inside:    filter.Inside,
			Search:    search,
			AfterName: position.Name,
			AfterID:   position.ID,
			MaxRows:   int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list members: %w", err)
		}
		rows, more := page.Next(rows, size)
		for _, row := range rows {
			list.Items = append(list.Items, memberView(scope.Member, spaceID, memberRow{
				ID: row.ID, Kind: row.Kind, Held: authz.Stored(row.Role, row.RoleID, row.RoleName, row.RolePermissions),
				Status: row.Status, DisplayName: row.DisplayName,
				CreatedAt: row.CreatedAt, AccountName: row.AccountName, AccountEmail: row.AccountEmail, AvatarID: row.AvatarID,
				GuestUntil:    row.GuestUntil,
				SpaceAvatar:   row.SpaceAvatar,
				Title:         row.Title,
				Phone:         row.Phone,
				TimeZone:      row.TimeZone,
				ExternalSpace: row.ExternalSpace,
				CustomStatus: customstatus.Row{
					Emoji: row.CustomStatusEmoji, Text: row.CustomStatusText, Until: row.CustomStatusUntil,
					EmojiID: row.StatusEmojiID, EmojiName: row.StatusEmojiName, EmojiImage: row.StatusEmojiImage, EmojiAnimated: row.StatusEmojiAnimated,
				},
			}))
		}
		if more {
			last := rows[len(rows)-1]
			if list.NextCursor, err = page.Encode(memberCursor{Name: last.SortName, ID: last.ID}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}

// GetMember returns one member, also one that has been removed: messages keep pointing at it. Whoever may
// remove the member, and the member itself, also learns how many private channels removing, deactivating or
// leaving would delete or leave without an active member, and with the right to invite how many open invitations
// the member created: the web client says so before it asks (docs/specification.md 3.4, 3.5). A guest gets only
// whom they see (chat.SeesMember).
func (s *Service) GetMember(ctx context.Context, actor Actor, spaceID, memberID uuid.UUID) (openapi.Member, error) {
	var view openapi.Member
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		seen, err := chat.SeesMember(ctx, scope, memberID)
		if err != nil {
			return err
		}
		if !seen {
			return apierror.NotFound()
		}
		var held authz.Held
		view, held, err = loadMemberWithRole(ctx, scope.Queries, scope.Member, spaceID, memberID)
		if err != nil {
			return err
		}
		if view.Status == openapi.MemberStatusRemoved || !scope.Member.CanRemove(memberID, held) {
			return nil
		}
		view.PrivateChannelsAsOnlyMember, view.PrivateChannelsAsOnlyActiveMember, err = chat.PrivateChannelsLeftBehind(ctx, scope, memberID, held)
		if err != nil {
			return err
		}
		view.OpenInvitations, err = openInvitationsOf(ctx, scope, memberID, held)
		return err
	})
	return view, err
}

// lockedMember returns the member to be changed, locked, for a caller that holds the lock of the space
// (Scope.Lock), which puts every change to roles and memberships of a space in a row. What scope knows about
// who acts is as of that lock, so rights are checked after it. A removed member is gone as far as managing
// members goes.
func lockedMember(ctx context.Context, scope *tenant.Scope, memberID uuid.UUID) (dbgen.LockMemberRow, error) {
	target, err := scope.Queries.LockMember(ctx, dbgen.LockMemberParams{SpaceID: scope.Space.ID, ID: memberID})
	if errors.Is(err, pgx.ErrNoRows) {
		return dbgen.LockMemberRow{}, apierror.NotFound()
	}
	if err != nil {
		return dbgen.LockMemberRow{}, fmt.Errorf("lock member: %w", err)
	}
	if target.Status == statusRemoved {
		return dbgen.LockMemberRow{}, apierror.NotFound()
	}
	return target, nil
}

func holdsOwnerRole(role string) bool {
	return role == string(authz.RoleOwner)
}

// activeOwner reports whether the role also applies: a deactivated owner keeps it without its power.
func activeOwner(role, status string) bool {
	return holdsOwnerRole(role) && status == statusActive
}

// keepAnOwner refuses a change that would take the last active owner from the space. The caller holds the
// lock on the space, so the count cannot change underneath.
func keepAnOwner(ctx context.Context, scope *tenant.Scope) error {
	owners, err := scope.Queries.CountActiveOwners(ctx, scope.Space.ID)
	if err != nil {
		return fmt.Errorf("count owners: %w", err)
	}
	if owners <= 1 {
		return apierror.LastOwner()
	}
	return nil
}

// roleAskedFor returns the role a change gives, a built-in one or the one of the space with roleID; nil if it gives none.
// The caller holds the lock of the space, under which no role of the space changes, and checks with CanSetRole whether the
// actor may give it. One the space does not have is not_found, but only for whoever may give roles at all: nobody else
// learns which there are.
func roleAskedFor(ctx context.Context, scope *tenant.Scope, role *openapi.Role, roleID *uuid.UUID) (*authz.Held, error) {
	switch {
	case role != nil:
		held := authz.BuiltIn(authz.Role(*role))
		return &held, nil
	case roleID != nil:
		if !scope.Member.Can(authz.ManageMembers) {
			return nil, apierror.Forbidden()
		}
		row, err := loadRole(ctx, scope, *roleID)
		if err != nil {
			return nil, err
		}
		held := heldRole(row.SpaceRole)
		return &held, nil
	}
	return nil, nil
}

// spaceRoleID is what a membership with the role stores next to it: nil for a built-in one.
func spaceRoleID(held authz.Held) *uuid.UUID {
	if held.Own == nil {
		return nil
	}
	return &held.Own.ID
}

// sameRole reports whether two members have the same role.
func sameRole(one, other authz.Held) bool {
	if one.Own == nil || other.Own == nil {
		return one.Role == other.Role && one.Own == other.Own
	}
	return one.Own.ID == other.Own.ID
}

// lastRole is what the audit log says about the role of whoever is gone, by the rule of roleChange.
func lastRole(held authz.Held) map[string]any {
	data := map[string]any{"role": string(held.Role)}
	if held.Own != nil {
		data["roleName"] = held.Own.Name
	}
	return data
}

// roleChange is what the audit log says about a change of role: a role of the space goes by the name it has right now, since
// it may be called something else, or be gone, when somebody reads the log.
func roleChange(from, to authz.Held) map[string]any {
	data := map[string]any{"from": string(from.Role), "to": string(to.Role)}
	if from.Own != nil {
		data["fromRole"] = from.Own.Name
	}
	if to.Own != nil {
		data["toRole"] = to.Own.Name
	}
	return data
}

// UpdateMember changes role, status, display name, title, phone number, away status or colors of a member. Whoever sends a field
// needs the right to change it, whether or not the value differs from what is stored. A member who becomes a
// guest leaves the main channel and the groups of the space; a guest who becomes a member joins the default
// channels. Either way, and on reactivation, the end date of the guest goes.
func (s *Service) UpdateMember(ctx context.Context, actor Actor, spaceID, memberID uuid.UUID, body openapi.MemberUpdate) (openapi.Member, error) {
	fields := &validate.Fields{}
	var displayName *string
	if body.DisplayName != nil {
		value := fields.Line("displayName", *body.DisplayName, 0, validate.MaxNameLength)
		displayName = &value
	}
	var title, phone *string
	if body.Title != nil {
		value := fields.Line("title", *body.Title, 0, MaxMemberTitleLength)
		title = &value
	}
	if body.Phone != nil {
		value := fields.Line("phone", *body.Phone, 0, MaxMemberPhoneLength)
		phone = &value
	}
	if body.Role != nil && !authz.Role(*body.Role).Valid() {
		fields.Add("role", apierror.FieldInvalid)
	}
	var roleID *uuid.UUID
	if body.RoleId.Given() {
		// A member has one role: whoever sends two leaves open which.
		if id, err := body.RoleId.RoleID(); err != nil || body.Role != nil {
			fields.Add("roleId", apierror.FieldInvalid)
		} else {
			roleID = &id
		}
	}
	if body.Status != nil && !body.Status.Valid() {
		fields.Add("status", apierror.FieldInvalid)
	}
	// Absent changes nothing; null (a nil value) takes the colors away.
	var colors *string
	if body.Colors.Given() {
		given, err := body.Colors.Colors()
		if err != nil {
			fields.Add("colors", apierror.FieldInvalid)
		} else if given != nil {
			stored := checkedColors(fields, *given)
			colors = &stored
		}
	}
	if err := fields.Err(); err != nil {
		return openapi.Member{}, err
	}

	var view openapi.Member
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		// A guest learns nothing about whom they do not see, not even that they lack the right.
		seen, err := chat.SeesMember(ctx, scope, memberID)
		if err != nil {
			return err
		}
		if !seen {
			return apierror.NotFound()
		}
		given, err := roleAskedFor(ctx, scope, body.Role, roleID)
		if err != nil {
			return err
		}
		change := chat.Change{Tx: scope.Tx, Queries: scope.Queries, Outbox: scope.Outbox, SpaceID: spaceID, Actor: scope.Member.ID}
		becomesGuest, stopsBeingGuest, err := s.lockChannelsForRole(ctx, scope, change, memberID, given)
		if err != nil {
			return err
		}
		target, err := lockedMember(ctx, scope, memberID)
		if err != nil {
			return err
		}
		// A bot keeps the role Member and is changed and removed as a bot (bots.go), by those who may manage
		// bots; the routes of members do not reach it. Nor do they reach an external member, who stands for
		// somebody another space manages (docs/specification.md 3.27).
		if target.Kind == kindBot || target.Kind == kindExternal {
			return apierror.Forbidden()
		}
		current := authz.Stored(target.Role, target.RoleID, target.RoleName, target.RolePermissions)
		held := current
		next := dbgen.UpdateMembershipParams{
			SpaceID: spaceID, ID: memberID,
			Role: target.Role, Status: target.Status, DisplayName: target.DisplayName, GuestUntil: target.GuestUntil,
		}
		if displayName != nil {
			if !scope.Member.CanRename(target.ID) {
				return apierror.Forbidden()
			}
			next.DisplayName = *displayName
		}
		if given != nil {
			if !scope.Member.CanSetRole(current, *given) {
				return apierror.Forbidden()
			}
			held = *given
			next.Role = string(held.Role)
		}
		next.RoleID = spaceRoleID(held)
		if body.Status != nil {
			if !scope.Member.CanSetStatus(target.ID, current) {
				return apierror.Forbidden()
			}
			next.Status = string(*body.Status)
		}
		if body.Away != nil {
			// Away is what somebody says about themselves; nobody says it for them.
			if target.ID != scope.Member.ID {
				return apierror.Forbidden()
			}
			rows, err := scope.Queries.SetMemberAway(ctx, dbgen.SetMemberAwayParams{SpaceID: spaceID, ID: memberID, Away: *body.Away})
			if err != nil {
				return fmt.Errorf("set member away: %w", err)
			}
			if rows > 0 {
				// The other members see it in the status of the member, which realtime reads anew for the
				// connections of the account; its own tabs load their spaces again (docs/specification.md 5.8).
				membershipsChanged(scope.Outbox, target.AccountID)
			}
		}
		if body.Colors.Given() {
			// Colors of one's own are only the member's: nobody else sets them or sees them.
			if target.ID != scope.Member.ID {
				return apierror.Forbidden()
			}
			rows, err := scope.Queries.SetMemberColors(ctx, dbgen.SetMemberColorsParams{SpaceID: spaceID, ID: memberID, Colors: colors})
			if err != nil {
				return fmt.Errorf("set member colors: %w", err)
			}
			if rows > 0 {
				// Every tab and device of the account applies them without reloading (docs/specification.md 5.8).
				membershipsChanged(scope.Outbox, target.AccountID)
			}
		}
		if title != nil || phone != nil {
			// What the profile card says about somebody comes from them; nobody writes it for others.
			if target.ID != scope.Member.ID {
				return apierror.Forbidden()
			}
			rows, err := scope.Queries.SetMemberDetails(ctx, dbgen.SetMemberDetailsParams{SpaceID: spaceID, ID: memberID, Title: title, Phone: phone})
			if err != nil {
				return fmt.Errorf("set member details: %w", err)
			}
			if rows > 0 {
				// The other tabs of the account show them in its form. Nobody else is told: a card loads the member
				// when it opens (docs/specification.md 5.8).
				membershipsChanged(scope.Outbox, target.AccountID)
			}
		}
		roleMoved := !sameRole(current, held)
		if !roleMoved && next.Status == target.Status && next.DisplayName == target.DisplayName {
			view, err = loadMember(ctx, scope.Queries, scope.Member, spaceID, memberID)
			return err
		}
		// The end date belongs to a guest, and to a stay that has not been extended: whoever lets a guest
		// back in or makes them a member takes it away.
		if next.Role != string(authz.RoleGuest) || (next.Status == statusActive && target.Status != statusActive) {
			next.GuestUntil = nil
		}

		wasOwner, isOwner := activeOwner(target.Role, target.Status), activeOwner(next.Role, next.Status)
		if wasOwner && !isOwner {
			if err := keepAnOwner(ctx, scope); err != nil {
				return err
			}
		}
		// The limit of spaces per account does not apply here: it bounds what an account does itself, and
		// answering with it would tell this space about the other spaces of the member.
		if err := scope.Queries.UpdateMembership(ctx, next); err != nil {
			return fmt.Errorf("update member: %w", err)
		}
		if next.Status == statusActive && target.Status != statusActive && target.AccountID != nil {
			err := scope.Queries.ForgetImportedAddress(ctx, dbgen.ForgetImportedAddressParams{SpaceID: spaceID, AccountID: *target.AccountID})
			if err != nil {
				return fmt.Errorf("forget whom a stand-in stood for: %w", err)
			}
		}

		if roleMoved {
			err := audit.Record(ctx, scope.Queries, spaceID, audit.Event{
				Action:     audit.MemberRoleChanged,
				Actor:      scope.Member.ID,
				TargetType: audit.TargetMember,
				Target:     memberID,
				Data:       roleChange(current, held),
			})
			if err != nil {
				return err
			}
		}
		if next.Status != target.Status {
			action := audit.MemberDeactivated
			if next.Status == statusActive {
				action = audit.MemberReactivated
			}
			err := audit.Record(ctx, scope.Queries, spaceID, audit.Event{
				Action:     action,
				Actor:      scope.Member.ID,
				TargetType: audit.TargetMember,
				Target:     memberID,
			})
			if err != nil {
				return err
			}
		}
		// What owners hear says what happened: a role given or taken, or an owner locked out and let back in.
		// What triggers a notice goes by the role, not by whether the role applies right now: an owner who
		// is deactivated was told that the role stays, so losing it is news as well. Who gets it goes by
		// access: the active owners, and the one it is about (ListOwnerAccounts).
		hadRole, hasRole := holdsOwnerRole(target.Role), holdsOwnerRole(next.Role)
		switch {
		case !hadRole && hasRole:
			err = s.notifyOwners(ctx, scope, NoticeOwnerAppointed, memberID, target.AccountID, actor)
		case hadRole && !hasRole:
			err = s.notifyOwners(ctx, scope, NoticeOwnerRevoked, memberID, target.AccountID, actor)
		case !hasRole || next.Status == target.Status:
		case next.Status == statusActive:
			err = s.notifyOwners(ctx, scope, NoticeOwnerReactivated, memberID, target.AccountID, actor)
		default:
			err = s.notifyOwners(ctx, scope, NoticeOwnerDeactivated, memberID, target.AccountID, actor)
		}
		if err != nil {
			return err
		}
		// Whoever is locked out, or becomes a guest, stops listening to the space before it hears of that;
		// whoever is let back in listens before their browser asks (docs/specification.md 5.8).
		moved := roleMoved || next.Status != target.Status
		lockedOut := (next.Status != target.Status && next.Status != statusActive) || becomesGuest
		if moved && lockedOut {
			membershipsChanged(scope.Outbox, target.AccountID)
			// Nor are they in the calls they may no longer be in (docs/specification.md 3.29).
			if err := s.channels.LeaveCalls(ctx, change, memberID); err != nil {
				return err
			}
		}
		switch {
		case becomesGuest:
			if err := s.channels.BecameGuest(ctx, change, memberID); err != nil {
				return err
			}
			// The groups of the space are not a guest's to see or to belong to (docs/specification.md 3.3).
			if err := leaveGroups(ctx, scope, memberID); err != nil {
				return err
			}
		case stopsBeingGuest:
			if err := s.channels.BecameMember(ctx, change, memberID); err != nil {
				return err
			}
		}
		// members.changed reports a new display name for one more release: tabs of the previous one know no
		// other event for it (docs/specification.md 5.8).
		if err := membersChanged(ctx, scope.Queries, scope.Outbox, spaceID, memberID); err != nil {
			return err
		}
		// The mark "Guest" goes with the name wherever a member is shown: a browser that shows the member loads
		// them once, as for a new name, instead of reloading every history. So does the status of their own, which
		// nobody is shown while they are deactivated.
		statusMoved := target.HasCustomStatus && next.Status != target.Status
		if next.DisplayName != target.DisplayName || becomesGuest || stopsBeingGuest || statusMoved {
			if err := s.memberUpdated(ctx, scope, memberID, next.Role == string(authz.RoleGuest)); err != nil {
				return err
			}
		}
		if moved && !lockedOut {
			membershipsChanged(scope.Outbox, target.AccountID)
		}
		view, err = loadMember(ctx, scope.Queries, scope.Member, spaceID, memberID)
		return err
	})
	return view, err
}

// lockChannelsForRole locks the channels a change of role moves the member into or out of, before the
// member is locked (AGENTS.md): the main channel for a member who becomes a guest, the default channels for
// a guest who becomes a member. It reports which of the two the change is, as far as the actor may make it;
// the caller holds the lock of the space, under which no role changes, and checks the right again.
func (s *Service) lockChannelsForRole(ctx context.Context, scope *tenant.Scope, change chat.Change, memberID uuid.UUID, given *authz.Held) (becomesGuest, stopsBeingGuest bool, err error) {
	if given == nil {
		return false, false, nil
	}
	current, err := scope.Queries.GetMember(ctx, dbgen.GetMemberParams{SpaceID: scope.Space.ID, ID: memberID})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, false, apierror.NotFound()
	}
	if err != nil {
		return false, false, fmt.Errorf("load member: %w", err)
	}
	from, to := authz.Stored(current.Role, current.RoleID, current.RoleName, current.RolePermissions), *given
	if current.Status == statusRemoved || from.Role == to.Role || !scope.Member.CanSetRole(from, to) {
		return false, false, nil
	}
	switch {
	case to.Role == authz.RoleGuest:
		return true, false, s.channels.BecomingGuest(ctx, change)
	case from.Role == authz.RoleGuest:
		return false, true, s.channels.MemberJoining(ctx, change)
	}
	return false, false, nil
}

// RemoveMember ends a membership: one's own to leave the space, somebody else's to remove them. The row
// stays, so that what the member wrote keeps its author. revokeInvitations also ends the open invitations the
// member created, for whoever may revoke invitations.
func (s *Service) RemoveMember(ctx context.Context, actor Actor, spaceID, memberID uuid.UUID, revokeInvitations bool) error {
	return s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		// A guest learns nothing about whom they do not see, not even that they lack the right.
		seen, err := chat.SeesMember(ctx, scope, memberID)
		if err != nil {
			return err
		}
		if !seen {
			return apierror.NotFound()
		}
		// The channels the member is taken out of are locked before the member is, as everywhere
		// (AGENTS.md): a message that is being sent there holds the channel and waits for nobody.
		change := chat.Change{Tx: scope.Tx, Queries: scope.Queries, Outbox: scope.Outbox, SpaceID: spaceID, Actor: scope.Member.ID}
		if err := s.channels.MemberLeaving(ctx, change, memberID); err != nil {
			return err
		}
		target, err := lockedMember(ctx, scope, memberID)
		if err != nil {
			return err
		}
		if target.Kind == kindBot || target.Kind == kindExternal {
			return apierror.Forbidden()
		}
		self := target.ID == scope.Member.ID
		held := authz.Stored(target.Role, target.RoleID, target.RoleName, target.RolePermissions)
		if !scope.Member.CanRemove(target.ID, held) {
			return apierror.Forbidden()
		}
		if revokeInvitations && !scope.Member.Can(authz.InviteMembers) {
			return apierror.Forbidden()
		}
		// The guests who share a channel with the member are read before the member leaves it.
		noted, err := noteGuests(ctx, scope.Queries, scope.Outbox, spaceID, memberID)
		if err != nil {
			return err
		}
		wasOwner := activeOwner(target.Role, target.Status)
		if wasOwner {
			if err := keepAnOwner(ctx, scope); err != nil {
				return err
			}
		}
		// The role goes with the membership, one of the space as well: whoever comes back gets the one their new
		// invitation gives.
		err = scope.Queries.UpdateMembership(ctx, dbgen.UpdateMembershipParams{
			SpaceID: spaceID, ID: memberID,
			Role: string(authz.RoleMember), Status: statusRemoved, DisplayName: target.DisplayName,
		})
		if err != nil {
			return fmt.Errorf("remove member: %w", err)
		}
		if err := forgetMemberAvatar(ctx, scope, target); err != nil {
			return err
		}
		// The colors of one's own go with the membership, like its picture.
		if _, err := scope.Queries.SetMemberColors(ctx, dbgen.SetMemberColorsParams{SpaceID: spaceID, ID: memberID}); err != nil {
			return fmt.Errorf("remove member colors: %w", err)
		}
		if target.AccountID != nil {
			err := scope.Queries.LeaveAppConnections(ctx, dbgen.LeaveAppConnectionsParams{SpaceID: spaceID, AccountID: *target.AccountID})
			if err != nil {
				return fmt.Errorf("take space out of connected applications: %w", err)
			}
		}
		action := audit.MemberRemoved
		if self {
			action = audit.MemberLeft
		}
		err = audit.Record(ctx, scope.Queries, spaceID, audit.Event{
			Action:     action,
			Actor:      scope.Member.ID,
			TargetType: audit.TargetMember,
			Target:     memberID,
			Data:       lastRole(held),
		})
		if err != nil {
			return err
		}
		// First what takes the connections of the one who goes off the space: nothing the leaving causes
		// there is for them any more (docs/specification.md 5.8).
		membershipsChanged(scope.Outbox, target.AccountID)
		if err := s.channels.MemberLeft(ctx, change, memberID); err != nil {
			return err
		}
		if err := leaveGroups(ctx, scope, memberID); err != nil {
			return err
		}
		if revokeInvitations {
			if err := revokeInvitationsOf(ctx, scope, memberID); err != nil {
				return err
			}
		}
		noted.tell()
		// Their picture in the space went with the membership, and so did the status of their own: whoever shows them
		// shows the picture of the account and no status.
		if target.AvatarID != nil || target.HasCustomStatus {
			noted.show(memberID)
		}
		// Also for an owner who was deactivated: the role was still theirs.
		if holdsOwnerRole(target.Role) {
			return s.notifyOwners(ctx, scope, NoticeOwnerRevoked, memberID, target.AccountID, actor)
		}
		return nil
	})
}
