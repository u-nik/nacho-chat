package spaces

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// spaceCursor is the place of a space in the list of an account: living ones first, then by name.
type spaceCursor struct {
	Deleted bool      `json:"d"`
	Name    string    `json:"n"`
	ID      uuid.UUID `json:"i"`
}

// List returns a page of the spaces the account is an active member of. Through an application, those its connection
// reaches; a page can then hold fewer than asked for and still have a next one.
func (s *Service) List(ctx context.Context, actor Actor, cursor *string, limit *int) (openapi.SpaceList, error) {
	var list openapi.SpaceList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	var position spaceCursor
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	// PostgreSQL takes no text with a zero byte; a cursor the server handed out never has one.
	if strings.ContainsRune(position.Name, 0) {
		return list, page.InvalidCursor()
	}
	err = s.tenants.AsAccount(ctx, actor.AccountID, func(work *tenant.Account) error {
		list = openapi.SpaceList{Items: []openapi.Space{}}
		reaches, err := work.Reaches(ctx, actor.Principal())
		if err != nil {
			return err
		}
		rows, err := work.Queries.ListSpacesOfAccount(ctx, dbgen.ListSpacesOfAccountParams{
			AccountID:    &actor.AccountID,
			AfterDeleted: position.Deleted,
			AfterName:    position.Name,
			AfterID:      position.ID,
			MaxRows:      int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list spaces: %w", err)
		}
		rows, more := page.Next(rows, size)
		for _, row := range rows {
			if !reaches(row.Space.ID) {
				continue
			}
			member := authz.Member{
				ID: row.MemberID, SpaceID: row.Space.ID, AccountID: actor.AccountID, Away: row.MemberAway, Colors: row.MemberColors,
			}.As(authz.Stored(row.MemberRole, row.RoleID, row.RoleName, row.RolePermissions), tenant.SettingsOf(row.Space))
			list.Items = append(list.Items, spaceView(row.Space, member))
		}
		if more {
			last := rows[len(rows)-1]
			position := spaceCursor{Deleted: last.Space.DeletedAt != nil, Name: last.SortName, ID: last.Space.ID}
			if list.NextCursor, err = page.Encode(position); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}

// Create makes a space and its creator the first owner.
func (s *Service) Create(ctx context.Context, actor Actor, body openapi.SpaceCreate) (openapi.Space, error) {
	fields := &validate.Fields{}
	name := fields.Line("name", body.Name, 1, validate.MaxNameLength)
	slug := checkSlug(fields, "slug", body.Slug)
	icon := ""
	if body.Icon != nil {
		icon = fields.Emoji("icon", *body.Icon)
	}
	if err := fields.Err(); err != nil {
		return openapi.Space{}, err
	}
	// The installation may leave creating spaces to its platform admins (docs/specification.md 3.17).
	if !s.installation.SpaceCreation.Allows(actor.PlatformAdmin) {
		return openapi.Space{}, apierror.Forbidden()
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
	err = s.tenants.AsAccount(ctx, actor.AccountID, func(work *tenant.Account) error {
		tx, queries := work.Tx, work.Queries
		// The lock puts everything in a row that changes how many spaces the account has, so two requests
		// that arrive together cannot both slip under a limit.
		account, err := lockAccount(ctx, queries, actor.AccountID)
		if err != nil {
			return err
		}
		// Members of a space are shown by name; nobody gets into one without.
		if account.Name == "" {
			return apierror.NameRequired()
		}
		if err := checkMembershipLimit(ctx, queries); err != nil {
			return err
		}
		created, err := queries.OwnSpacesCreatedSince(ctx, s.now().Add(-day))
		if err != nil {
			return fmt.Errorf("count new spaces: %w", err)
		}
		if created >= MaxSpacesCreatedPerDay {
			return apierror.LimitReached("an account can create at most 5 spaces a day")
		}

		if err := tenant.Enter(ctx, tx, spaceID); err != nil {
			return err
		}
		// The first channel is named in the language of whoever creates the space, and its search stems
		// words in that language until somebody says otherwise, if it is one the search knows.
		language := locale.Resolve(account.Locale, actor.Language)
		space, err := queries.CreateSpace(ctx, dbgen.CreateSpaceParams{
			ID:             spaceID,
			Slug:           slug,
			Name:           name,
			Icon:           icon,
			CreatedBy:      &actor.AccountID,
			SearchLanguage: searchLanguage(language),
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
		change := chat.Change{Tx: tx, Queries: queries, Outbox: work.Outbox, SpaceID: spaceID}
		if err := s.channels.SpaceCreated(ctx, change, memberID, language); err != nil {
			return err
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
		membershipsChanged(work.Outbox, &actor.AccountID)
		owner := authz.Member{ID: memberID, SpaceID: spaceID, AccountID: actor.AccountID}
		view = spaceView(space, owner.As(authz.BuiltIn(authz.RoleOwner), tenant.SettingsOf(space)))
		return nil
	})
	return view, err
}

// searchLanguage is the language in which the search of a new space stems words, for somebody who reads language: the
// database has dictionaries for fewer languages than the application has texts (docs/specification.md 5.11).
func searchLanguage(language string) string {
	if openapi.SearchLanguage(language).Valid() {
		return language
	}
	return locale.Fallback
}

// Get returns a space as one of its members sees it. Owners also get a space that is deleted and can still
// be restored; that is where they take the deletion back. Whoever manages the space also gets its numbers, in which
// guests count apart from members, and what its files take up.
func (s *Service) Get(ctx context.Context, actor Actor, spaceID uuid.UUID) (openapi.Space, error) {
	var view openapi.Space
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.IncludingDeleted, func(scope *tenant.Scope) error {
		view = scopeView(scope)
		if !scope.Member.SeesUsage() {
			return nil
		}
		counts, err := scope.Queries.CountMembersAndGuests(ctx, spaceID)
		if err != nil {
			return fmt.Errorf("count members: %w", err)
		}
		taken, err := chat.StorageOf(ctx, scope, s.now())
		if err != nil {
			return err
		}
		view.Usage = &openapi.SpaceUsage{Members: int(counts.Members), Guests: int(counts.Guests), Storage: &taken}
		return nil
	})
	return view, err
}

// The settings whose change means more than the setting itself, in the spelling of the API.
const (
	searchLanguageSetting = "settings.searchLanguage"
	connectAppsSetting    = "settings.membersMayConnectApps"
	showSeenSetting       = "settings.showSeen"
	selfDeletingSetting   = "settings.selfDeletingMessages"
	formulasSetting       = "settings.formulas"
)

// changedFields names what an update would change, in the spelling of the API.
func changedFields(space dbgen.Space, update dbgen.UpdateSpaceParams) []string {
	var changed []string
	if update.Name != nil && *update.Name != space.Name {
		changed = append(changed, "name")
	}
	if update.Icon != nil && *update.Icon != space.Icon {
		changed = append(changed, "icon")
	}
	if update.SearchLanguage != nil && *update.SearchLanguage != space.SearchLanguage {
		changed = append(changed, searchLanguageSetting)
	}
	for _, setting := range []struct {
		name    string
		next    *bool
		current bool
	}{
		{"settings.membersMayInvite", update.MembersMayInvite, space.MembersMayInvite},
		{"settings.membersMayCreateChannels", update.MembersMayCreateChannels, space.MembersMayCreateChannels},
		{"settings.membersMayMentionChannel", update.MembersMayMentionChannel, space.MembersMayMentionChannel},
		{"settings.guestsMayMentionChannel", update.GuestsMayMentionChannel, space.GuestsMayMentionChannel},
		{"settings.membersMayManageBots", update.MembersMayManageBots, space.MembersMayManageBots},
		{"settings.membersMayManageGroups", update.MembersMayManageGroups, space.MembersMayManageGroups},
		{"settings.membersMayAddEmoji", update.MembersMayAddEmoji, space.MembersMayAddEmoji},
		{connectAppsSetting, update.MembersMayConnectApps, space.MembersMayConnectApps},
		{"settings.invitationLinksEnabled", update.InvitationLinksEnabled, space.InvitationLinksEnabled},
		{"settings.linkPreviews", update.LinkPreviews, space.LinkPreviews},
		{showSeenSetting, update.ShowSeen, space.ShowSeen},
		{selfDeletingSetting, update.SelfDeletingMessages, space.SelfDeletingMessages},
		{formulasSetting, update.Formulas, space.Formulas},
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
		name := fields.Line("name", *body.Name, 1, validate.MaxNameLength)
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
		update.GuestsMayMentionChannel = body.Settings.GuestsMayMentionChannel
		update.MembersMayManageBots = body.Settings.MembersMayManageBots
		update.MembersMayManageGroups = body.Settings.MembersMayManageGroups
		update.MembersMayAddEmoji = body.Settings.MembersMayAddEmoji
		update.MembersMayConnectApps = body.Settings.MembersMayConnectApps
		update.InvitationLinksEnabled = body.Settings.InvitationLinksEnabled
		update.LinkPreviews = body.Settings.LinkPreviews
		update.ShowSeen = body.Settings.ShowSeen
		update.SelfDeletingMessages = body.Settings.SelfDeletingMessages
		update.Formulas = body.Settings.Formulas
		if language := body.Settings.SearchLanguage; language != nil {
			if !language.Valid() {
				fields.Add(searchLanguageSetting, apierror.FieldInvalid)
			}
			update.SearchLanguage = (*string)(language)
		}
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
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if !scope.Member.Can(authz.ManageSpace) {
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
		// Whoever changes settings does not decide these along with them.
		if slices.Contains(changed, connectAppsSetting) && !scope.Member.CanAsOwner(authz.OpenToApps) {
			return apierror.Forbidden()
		}
		if slices.Contains(changed, selfDeletingSetting) && !scope.Member.CanAsOwner(authz.AllowSelfDeleting) {
			return apierror.Forbidden()
		}
		if slices.Contains(changed, formulasSetting) && !scope.Member.CanAsOwner(authz.AllowFormulas) {
			return apierror.Forbidden()
		}
		// The version is part of the condition again, as the second line behind the lock.
		space, err := scope.Queries.UpdateSpace(ctx, update)
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.PreconditionFailed()
		}
		if err != nil {
			return fmt.Errorf("update space: %w", err)
		}
		// Nor does anybody give all members, or take from them, what their own role does not allow: the refusal takes the
		// change back.
		if !scope.Member.CanSwitch(tenant.SettingsOf(scope.Space), tenant.SettingsOf(space)) {
			return apierror.Forbidden()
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
		change := chat.Change{Tx: scope.Tx, Queries: scope.Queries, Outbox: scope.Outbox, SpaceID: spaceID, Actor: scope.Member.ID}
		if slices.Contains(changed, searchLanguageSetting) {
			if err := s.channels.SearchLanguageChanged(ctx, change); err != nil {
				return err
			}
		}
		if slices.Contains(changed, showSeenSetting) {
			if err := s.channels.ShowSeenChanged(ctx, change, space.ShowSeen); err != nil {
				return err
			}
		}
		spaceChanged(scope.Outbox, spaceID)
		// Whoever manages the space has what they may from their role, not from the settings that just changed.
		view = spaceView(space, scope.Member)
		return nil
	})
	return view, err
}

func deletionView(space dbgen.Space) (openapi.SpaceDeletion, bool) {
	if space.DeletedAt == nil || space.PurgeAt == nil {
		return openapi.SpaceDeletion{}, false
	}
	return openapi.SpaceDeletion{DeletedAt: *space.DeletedAt, PurgeAt: *space.PurgeAt, PurgeStartedAt: space.PurgeStartedAt}, true
}

// Delete takes a space out of use. Its data stays for the grace period, during which any owner can take
// the deletion back; worker removes the space after that. It reports whether this call deleted the space;
// for a space that is deleted already it returns the deletion there is.
func (s *Service) Delete(ctx context.Context, actor Actor, spaceID uuid.UUID, body openapi.SpaceDeletionRequest) (openapi.SpaceDeletion, bool, error) {
	var deletion openapi.SpaceDeletion
	var created bool
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.IncludingDeleted, func(scope *tenant.Scope) error {
		created = false
		// Deleting waits its turn like every change to members and roles: who stopped being an owner a
		// moment ago deletes nothing any more, and of two owners who delete at once the second finds the
		// deletion of the first.
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if !scope.Member.CanAsOwner(authz.DeleteSpace) {
			return apierror.Forbidden()
		}
		if body.Slug != scope.Space.Slug {
			return apierror.InvalidFields([]apierror.FieldError{{Field: "slug", Code: apierror.FieldInvalid}})
		}
		if existing, deleted := deletionView(scope.Space); deleted {
			deletion = existing
			return nil
		}
		// The channels it shares with other spaces end their connections, as if the space ended them itself;
		// restoring it does not bring them back (docs/specification.md 3.27).
		change := chat.Change{Tx: scope.Tx, Queries: scope.Queries, Outbox: scope.Outbox, SpaceID: spaceID, Actor: scope.Member.ID}
		if err := s.channels.SpaceDeleting(ctx, change); err != nil {
			return err
		}
		now := s.now()
		purgeAt := now.Add(deletionGrace)
		space, err := scope.Queries.MarkSpaceDeleted(ctx, dbgen.MarkSpaceDeletedParams{ID: spaceID, DeletedAt: &now, PurgeAt: &purgeAt})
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
		if err := s.notifyOwners(ctx, scope, NoticeSpaceDeleted, uuid.Nil, nil, actor); err != nil {
			return err
		}
		spaceChanged(scope.Outbox, spaceID)
		deletion, created = deletionView(space)
		return nil
	})
	return deletion, created, err
}

// Deletion returns since when a space is deleted and until when it can be restored.
func (s *Service) Deletion(ctx context.Context, actor Actor, spaceID uuid.UUID) (openapi.SpaceDeletion, error) {
	var deletion openapi.SpaceDeletion
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.IncludingDeleted, func(scope *tenant.Scope) error {
		if !scope.Member.CanAsOwner(authz.DeleteSpace) {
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

// Restore takes the deletion of a space back. A deleted space does not count towards the spaces of an
// account, so bringing one back is one more space for whoever does it and is checked like creating one.
func (s *Service) Restore(ctx context.Context, actor Actor, spaceID uuid.UUID) error {
	return s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.IncludingDeleted, func(scope *tenant.Scope) error {
		// The account first, then the space: the order every change keeps.
		if _, err := lockAccount(ctx, scope.Queries, actor.AccountID); err != nil {
			return err
		}
		begun := func() bool {
			return scope.Space.PurgeStartedAt != nil && scope.Member.CanAsOwner(authz.DeleteSpace)
		}
		// Also before the lock: the last step of the removal holds the space for as long as it takes, and a removal that
		// has begun is never taken back.
		if begun() {
			return apierror.SpacePurgeStarted()
		}
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if !scope.Member.CanAsOwner(authz.DeleteSpace) {
			return apierror.Forbidden()
		}
		if scope.Space.DeletedAt == nil {
			return apierror.NotFound()
		}
		if begun() {
			return apierror.SpacePurgeStarted()
		}
		if err := checkMembershipLimit(ctx, scope.Queries); err != nil {
			return err
		}
		restored, err := scope.Queries.RestoreSpace(ctx, spaceID)
		if err != nil {
			return fmt.Errorf("restore space: %w", err)
		}
		if restored == 0 {
			// Past the grace period: the space belongs to the job that removes it, which has not begun yet.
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
		// Nobody is connected to a deleted space: the accounts of its members hear that it is back. The other
		// tabs of whoever brings it back at once, everybody else through a job that goes through the members
		// a page at a time, however large the space is.
		membershipsChanged(scope.Outbox, &actor.AccountID)
		if _, err := s.jobs.InsertTx(ctx, scope.Tx, RestoreNotifyArgs{SpaceID: spaceID, RestoredBy: actor.AccountID}, nil); err != nil {
			return fmt.Errorf("queue notice to members of restored space: %w", err)
		}
		return s.notifyOwners(ctx, scope, NoticeSpaceRestored, uuid.Nil, nil, actor)
	})
}
