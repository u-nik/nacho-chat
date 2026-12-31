package spaces

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/customstatus"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/jsonstream"
	"github.com/u-nik/nacho-chat/apps/server/internal/retention"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// Information and export, for an account and for a space (docs/specification.md 4.3). An export is one
// JSON file that goes out piece by piece: the first part is read and checked before the first byte, so
// that a refusal is still an ordinary error; the rest follows page by page, each in a short transaction
// of its own. Nothing holds a transaction open for as long as the download takes, and what changes in
// the meantime is in the file or not yet.

// exportPage is how many rows a page of an export reads.
const exportPage = 500

// exportMemberPage is how many members a page of the export of a space reads: each can bring a picture of
// their own, up to a few hundred kilobytes, and a page is held in memory until it is written.
const exportMemberPage = 50

// exportEmojiPage is how many emoji a page of the export of a space reads: an animated one brings more than half a
// megabyte.
const exportEmojiPage = 20

// exportPartTimeout is what one statement of an export may take, longer than the others of api: a page has to look
// through what a person wrote in years, and a file that breaks off is of no use.
const exportPartTimeout = time.Minute

// Export is a file that is written after its first part has been checked.
type Export struct {
	// Filename is the name the browser saves the file under.
	Filename string
	write    func(ctx context.Context, w *jsonstream.Writer) error
}

// WriteTo writes the file. An error after the first byte cannot become an error response; the caller
// breaks the connection off instead, so that nobody takes a part for the whole.
func (e *Export) WriteTo(ctx context.Context, w *jsonstream.Writer) error {
	if err := e.write(ctx, w); err != nil {
		return err
	}
	return w.Close()
}

// ExportAccount is what Nacho holds about the account: the profile, its sessions, connected
// applications and push subscriptions, the settings its web client keeps with it, and in every space where it is an active member, the membership and what it wrote there.
func (s *Service) ExportAccount(ctx context.Context, accountID uuid.UUID) (*Export, error) {
	var (
		account  openapi.ExportedAccount
		signIn   openapi.ExportedSignIn
		sessions []openapi.ExportedSession
		pushes   []openapi.ExportedPushSubscription
		settings []openapi.ExportedClientSetting
		spaces   []dbgen.ListSpacesForExportRow
		apps     []openapi.ExportedConnectedApplication
	)
	err := s.tenants.AsAccount(ctx, accountID, func(work *tenant.Account) error {
		row, err := work.Queries.GetAccountForExport(ctx, accountID)
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.Unauthenticated()
		}
		if err != nil {
			return fmt.Errorf("load account: %w", err)
		}
		account = openapi.ExportedAccount{
			Id:                row.ID,
			Email:             row.Email,
			Name:              row.Name,
			Locale:            openapi.Locale(row.Locale),
			Notifications:     openapi.NotificationChannels{Browser: row.NotifyBrowser, Push: row.NotifyPush, Email: row.NotifyEmail, Sound: &row.NotifySound},
			EmojiSkinTone:     openapi.EmojiSkinTone(row.EmojiSkinTone),
			ColorScheme:       openapi.ColorScheme(row.ColorScheme),
			TimeZoneChosen:    row.TimeZoneChosen,
			ShowLocalTime:     row.ShowLocalTime,
			ShowSeen:          row.ShowSeen,
			WorkingHours:      row.Quiet.Working().API(),
			PausedUntil:       row.Quiet.PausedUntil,
			NotifyAnywayUntil: row.Quiet.AnywayUntil,
			QuietTimeEndedAt:  row.Quiet.EndedAt,
			CreatedAt:         row.CreatedAt,
		}
		if row.TimeZone != "" {
			account.TimeZone = &row.TimeZone
		}
		avatar, err := work.Queries.GetAccountAvatar(ctx, accountID)
		switch {
		case err == nil:
			account.Avatar = &openapi.ExportedPicture{MediaType: openapi.ExportedPictureMediaType(avatar.MediaType), Data: avatar.Data}
		case !errors.Is(err, pgx.ErrNoRows):
			return fmt.Errorf("load avatar: %w", err)
		}
		security, err := work.Queries.GetAccountSecurity(ctx, accountID)
		if err != nil {
			return fmt.Errorf("load sign-in: %w", err)
		}
		passkeys, err := work.Queries.ListPasskeys(ctx, accountID)
		if err != nil {
			return fmt.Errorf("list passkeys: %w", err)
		}
		identities, err := work.Queries.ListAccountIdentities(ctx, accountID)
		if err != nil {
			return fmt.Errorf("list identities: %w", err)
		}
		browsers, err := work.Queries.ListAccountBrowsers(ctx, accountID)
		if err != nil {
			return fmt.Errorf("list known browsers: %w", err)
		}
		signIn = openapi.ExportedSignIn{
			EmailConfirmedAt:  security.EmailConfirmedAt,
			PasswordChangedAt: security.PasswordChangedAt,
			OneTimeCodesSince: security.OneTimeCodesSince,
			RecoveryCodesLeft: int(security.RecoveryCodesLeft),
			Passkeys:          make([]openapi.ExportedPasskey, 0, len(passkeys)),
			Providers:         make([]openapi.ExportedSignInProvider, 0, len(identities)),
			KnownBrowsers:     make([]openapi.ExportedKnownBrowser, 0, len(browsers)),
		}
		for _, browser := range browsers {
			signIn.KnownBrowsers = append(signIn.KnownBrowsers, openapi.ExportedKnownBrowser{Since: browser.CreatedAt, ExpiresAt: browser.ExpiresAt})
		}
		for _, passkey := range passkeys {
			signIn.Passkeys = append(signIn.Passkeys, openapi.ExportedPasskey{Name: passkey.Name, AddedAt: passkey.CreatedAt})
		}
		for _, identity := range identities {
			signIn.Providers = append(signIn.Providers, openapi.ExportedSignInProvider{Provider: identity.Provider, Since: identity.CreatedAt})
		}
		sessionRows, err := work.Queries.ListSessionsForExport(ctx, accountID)
		if err != nil {
			return fmt.Errorf("list sessions: %w", err)
		}
		sessions = make([]openapi.ExportedSession, 0, len(sessionRows))
		for _, session := range sessionRows {
			sessions = append(sessions, openapi.ExportedSession{IdentityProvider: session.IdentityProvider, CreatedAt: session.CreatedAt, ExpiresAt: session.ExpiresAt})
		}
		if apps, err = connectedApplications(ctx, work.Queries, accountID); err != nil {
			return err
		}
		pushRows, err := work.Queries.ListPushSubscriptionsForExport(ctx, accountID)
		if err != nil {
			return fmt.Errorf("list push subscriptions: %w", err)
		}
		pushes = make([]openapi.ExportedPushSubscription, 0, len(pushRows))
		for _, push := range pushRows {
			pushes = append(pushes, openapi.ExportedPushSubscription{Service: pushService(push.Endpoint), CreatedAt: push.CreatedAt})
		}
		settingRows, err := work.Queries.ListClientSettingsForExport(ctx, accountID)
		if err != nil {
			return fmt.Errorf("list client settings: %w", err)
		}
		settings = make([]openapi.ExportedClientSetting, 0, len(settingRows))
		for _, setting := range settingRows {
			settings = append(settings, openapi.ExportedClientSetting{Key: setting.Key, Value: json.RawMessage(setting.Value), UpdatedAt: setting.UpdatedAt})
		}
		if spaces, err = work.Queries.ListSpacesForExport(ctx); err != nil {
			return fmt.Errorf("list spaces: %w", err)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	now := s.now()
	return &Export{
		Filename: fmt.Sprintf("nacho-account-%s.json", now.UTC().Format(time.DateOnly)),
		write: func(ctx context.Context, w *jsonstream.Writer) error {
			w.Object("")
			w.Value("format", openapi.NachoAccountExport)
			w.Value("version", openapi.AccountExportVersionN1)
			w.Value("exportedAt", now)
			w.Value("account", account)
			w.Value("signIn", signIn)
			w.Value("sessions", sessions)
			w.Value("connectedApplications", apps)
			w.Value("pushSubscriptions", pushes)
			w.Value("clientSettings", settings)
			w.Array("spaces")
			for _, space := range spaces {
				if err := s.exportOwnPart(ctx, accountID, space, w); err != nil {
					return err
				}
			}
			w.End()
			w.End()
			return w.Err()
		},
	}, nil
}

// connectedApplications are the applications an account connected (docs/specification.md 3.30), without their tokens.
func connectedApplications(ctx context.Context, queries *dbgen.Queries, accountID uuid.UUID) ([]openapi.ExportedConnectedApplication, error) {
	rows, err := queries.ListAppConnections(ctx, accountID)
	if err != nil {
		return nil, fmt.Errorf("list connected applications: %w", err)
	}
	reached, err := queries.ListSpacesOfAppConnections(ctx, dbgen.ListSpacesOfAppConnectionsParams{AccountID: accountID, WithDeleted: true})
	if err != nil {
		return nil, fmt.Errorf("list spaces of connected applications: %w", err)
	}
	applications := make([]openapi.ExportedConnectedApplication, 0, len(rows))
	for _, row := range rows {
		application := openapi.ExportedConnectedApplication{
			ClientId: row.ClientID, Name: row.Application, Scopes: row.Scopes, Spaces: []openapi.ExportedSpaceReference{},
			IdentityProvider: row.IdentityProvider, ConnectedAt: row.CreatedAt, LastUsedAt: row.LastUsedAt, ExpiresAt: row.ExpiresAt,
		}
		if row.Host != "" {
			application.Host = &row.Host
		}
		for _, space := range reached {
			if space.ConnectionID == row.ID {
				application.Spaces = append(application.Spaces, openapi.ExportedSpaceReference{Id: space.Space.ID, Name: space.Space.Name})
			}
		}
		applications = append(applications, application)
	}
	return applications, nil
}

// pushService names the push service of an endpoint without the endpoint itself: whoever knows it can
// wake the browser.
func pushService(endpoint string) string {
	address, err := url.Parse(endpoint)
	if err != nil || address.Host == "" {
		return ""
	}
	return address.Scheme + "://" + address.Host
}

// exportOwnPart writes what the account is and wrote in one space, also in one that is deleted and can still
// be restored: what Nacho holds is there until the space is removed for good. A space the account has left
// since the list was read is left out.
func (s *Service) exportOwnPart(ctx context.Context, accountID uuid.UUID, space dbgen.ListSpacesForExportRow, w *jsonstream.Writer) error {
	var (
		membership    openapi.ExportedMembership
		conversations []openapi.ExportedConversationMembership
		all           []uuid.UUID
	)
	// read runs fn for one part, in a transaction of its own.
	read := func(fn func(scope *tenant.Scope) error) error {
		return s.tenants.InSpace(ctx, tenant.Person(accountID), space.ID, tenant.OwnPart, func(scope *tenant.Scope) error {
			if err := db.AllowLonger(ctx, scope.Tx, exportPartTimeout); err != nil {
				return err
			}
			return fn(scope)
		})
	}
	err := read(func(scope *tenant.Scope) error {
		row, err := scope.Queries.GetMembershipForExport(ctx, dbgen.GetMembershipForExportParams{SpaceID: space.ID, ID: scope.Member.ID})
		if err != nil {
			return fmt.Errorf("load membership: %w", err)
		}
		// The channel groups, the sections of the sidebar and the keywords belong to the membership like the colors:
		// here, and not in the export of the space.
		groups, err := chat.OwnChannelGroups(ctx, scope)
		if err != nil {
			return err
		}
		sections, err := chat.OwnSidebarSections(ctx, scope)
		if err != nil {
			return err
		}
		keywords, err := chat.OwnKeywords(ctx, scope)
		if err != nil {
			return err
		}
		membership = openapi.ExportedMembership{
			MemberId: row.ID, Role: openapi.Role(row.Role), CustomRole: chat.CustomRole(authz.Stored(row.Role, row.RoleID, row.RoleName, row.RolePermissions)),
			DisplayName: row.DisplayName, Title: row.Title, Phone: row.Phone, Away: row.Away, JoinedAt: row.CreatedAt,
			Avatar: exportedPicture(row.AvatarMediaType, row.AvatarData), Colors: colorsView(row.Colors), ChannelGroups: groups,
			SidebarSections: sections, ActivityVisitedAt: row.ActivityVisitedAt, Keywords: &keywords,
			CustomStatus: customstatus.Row{
				Emoji: row.CustomStatusEmoji, Text: row.CustomStatusText, Until: row.CustomStatusUntil,
				EmojiID: row.StatusEmojiID, EmojiName: row.StatusEmojiName, EmojiImage: row.StatusEmojiImage, EmojiAnimated: row.StatusEmojiAnimated,
			}.View(space.ID, row.Status == statusActive, s.now()),
		}
		rows, err := scope.Queries.ListConversationsForExport(ctx, dbgen.ListConversationsForExportParams{SpaceID: space.ID, MemberID: scope.Member.ID})
		if err != nil {
			return fmt.Errorf("list conversations: %w", err)
		}
		conversations, all = []openapi.ExportedConversationMembership{}, nil
		for _, row := range rows {
			// What the account wrote counts in every conversation that still exists, also in one it has left.
			all = append(all, row.ID)
			if row.JoinedAt == nil {
				continue
			}
			joined := openapi.ExportedConversationMembership{
				Id: row.ID, Kind: openapi.ConversationKind(row.Kind), Name: row.Name, JoinedAt: *row.JoinedAt, NamedPoster: row.MayPost,
				Favorite: row.Favorite,
			}
			if row.LastReadSeq != nil {
				joined.LastReadSeq = *row.LastReadSeq
			}
			if row.NotificationLevel != nil {
				level := openapi.NotificationLevel(*row.NotificationLevel)
				joined.NotificationLevel = &level
			}
			if row.Kind == "dm" || row.Kind == "group_dm" {
				joined.LastSeenSeq = row.SeenSeq
			}
			conversations = append(conversations, joined)
		}
		return nil
	})
	var refusal *apierror.Error
	if errors.As(err, &refusal) && refusal.Code == apierror.CodeNotFound {
		return nil
	}
	if err != nil {
		return err
	}
	w.Object("")
	w.Value("id", space.ID)
	w.Value("slug", space.Slug)
	w.Value("name", space.Name)
	if space.DeletedAt != nil {
		w.Value("deletedAt", *space.DeletedAt)
	}
	w.Value("membership", membership)
	w.Value("conversations", conversations)
	w.Array("messages")
	author := membership.MemberId
	after := uuid.Nil
	for len(all) > 0 {
		var page []openapi.ExportedMessage
		err := read(func(scope *tenant.Scope) error {
			var err error
			page, err = exportMessages(ctx, scope, all, &author, after, s.now())
			return err
		})
		if err != nil {
			return err
		}
		for _, message := range page {
			w.Value("", message)
		}
		if err := w.Flush(); err != nil {
			return err
		}
		if len(page) < exportPage {
			break
		}
		after = page[len(page)-1].Id
	}
	w.End()
	w.Array("reactions")
	afterMessage, afterKey := uuid.Nil, ""
	for len(all) > 0 {
		var page []dbgen.ListOwnReactionsForExportRow
		err := read(func(scope *tenant.Scope) error {
			var err error
			page, err = scope.Queries.ListOwnReactionsForExport(ctx, dbgen.ListOwnReactionsForExportParams{
				SpaceID: space.ID, MemberID: author, ConversationIds: all,
				AfterMessage: afterMessage, AfterKey: afterKey, MaxRows: exportPage,
			})
			if err != nil {
				return fmt.Errorf("list own reactions: %w", err)
			}
			return nil
		})
		if err != nil {
			return err
		}
		for _, reaction := range page {
			w.Value("", openapi.ExportedOwnReaction{
				MessageId: reaction.MessageID, ConversationId: reaction.ConversationID, Emoji: reaction.Emoji, CreatedAt: reaction.CreatedAt,
			})
		}
		if err := w.Flush(); err != nil {
			return err
		}
		if len(page) < exportPage {
			break
		}
		afterMessage, afterKey = page[len(page)-1].MessageID, page[len(page)-1].EmojiKey
	}
	w.End()
	w.Array("acknowledgements")
	afterGiven, afterGivenAt := uuid.Nil, time.Date(1, 1, 1, 0, 0, 0, 0, time.UTC)
	for len(all) > 0 {
		var page []dbgen.ListOwnAcknowledgementsForExportRow
		err := read(func(scope *tenant.Scope) error {
			var err error
			page, err = scope.Queries.ListOwnAcknowledgementsForExport(ctx, dbgen.ListOwnAcknowledgementsForExportParams{
				SpaceID: space.ID, MemberID: author, ConversationIds: all,
				AfterAt: afterGivenAt, AfterMessage: afterGiven, MaxRows: exportPage,
			})
			if err != nil {
				return fmt.Errorf("list own acknowledgements: %w", err)
			}
			return nil
		})
		if err != nil {
			return err
		}
		for _, given := range page {
			w.Value("", openapi.ExportedOwnAcknowledgement{
				MessageId: given.MessageID, ConversationId: given.ConversationID, AcknowledgedAt: given.AcknowledgedAt,
			})
		}
		if err := w.Flush(); err != nil {
			return err
		}
		if len(page) < exportPage {
			break
		}
		afterGiven, afterGivenAt = page[len(page)-1].MessageID, page[len(page)-1].AcknowledgedAt
	}
	w.End()
	w.Array("pins")
	afterPin := uuid.Nil
	for len(all) > 0 {
		var page []dbgen.ListOwnPinsForExportRow
		err := read(func(scope *tenant.Scope) error {
			var err error
			page, err = scope.Queries.ListOwnPinsForExport(ctx, dbgen.ListOwnPinsForExportParams{
				SpaceID: space.ID, MemberID: author, ConversationIds: all, AfterMessage: afterPin, MaxRows: exportPage,
			})
			if err != nil {
				return fmt.Errorf("list own pins: %w", err)
			}
			return nil
		})
		if err != nil {
			return err
		}
		for _, pin := range page {
			w.Value("", openapi.ExportedOwnPin{MessageId: pin.MessageID, ConversationId: pin.ConversationID, PinnedAt: pin.PinnedAt})
		}
		if err := w.Flush(); err != nil {
			return err
		}
		if len(page) < exportPage {
			break
		}
		afterPin = page[len(page)-1].MessageID
	}
	w.End()
	w.Array("links")
	afterLink := uuid.Nil
	for len(all) > 0 {
		var page []dbgen.ConversationLink
		err := read(func(scope *tenant.Scope) error {
			var err error
			page, err = scope.Queries.ListOwnConversationLinksForExport(ctx, dbgen.ListOwnConversationLinksForExportParams{
				SpaceID: space.ID, MemberID: author, ConversationIds: all, AfterID: afterLink, MaxRows: exportPage,
			})
			if err != nil {
				return fmt.Errorf("list own links: %w", err)
			}
			return nil
		})
		if err != nil {
			return err
		}
		for _, link := range page {
			view := openapi.ExportedOwnLink{ConversationId: link.ConversationID, Title: link.Title, Url: link.Url, AddedAt: link.CreatedAt}
			if link.Emoji != "" {
				view.Emoji = &link.Emoji
			}
			w.Value("", view)
		}
		if err := w.Flush(); err != nil {
			return err
		}
		if len(page) < exportPage {
			break
		}
		afterLink = page[len(page)-1].ID
	}
	w.End()
	w.Array("scheduledMessages")
	afterAt, afterID := time.Date(1, 1, 1, 0, 0, 0, 0, time.UTC), uuid.Nil
	for {
		var page []openapi.ExportedScheduledMessage
		err := read(func(scope *tenant.Scope) error {
			var err error
			page, err = exportScheduled(ctx, scope, author, afterAt, afterID)
			return err
		})
		if err != nil {
			return err
		}
		for _, scheduled := range page {
			w.Value("", scheduled)
		}
		if err := w.Flush(); err != nil {
			return err
		}
		if len(page) < exportPage {
			break
		}
		afterAt, afterID = page[len(page)-1].SendAt, page[len(page)-1].Id
	}
	w.End()
	w.Array("drafts")
	afterDraft := uuid.Nil
	for {
		var page []dbgen.Draft
		err := read(func(scope *tenant.Scope) error {
			var err error
			page, err = scope.Queries.ListDraftsOfMember(ctx, dbgen.ListDraftsOfMemberParams{
				SpaceID: space.ID, MemberID: author, After: afterDraft, MaxRows: exportPage,
			})
			if err != nil {
				return fmt.Errorf("list own drafts: %w", err)
			}
			return nil
		})
		if err != nil {
			return err
		}
		for _, draft := range page {
			w.Value("", openapi.ExportedDraft{
				ConversationId: draft.ConversationID, ThreadRootId: draft.ThreadRootID, Text: draft.Text,
				FilesOnDevice: int(draft.FileCount), ChangedAt: draft.ChangedAt,
			})
		}
		if err := w.Flush(); err != nil {
			return err
		}
		if len(page) < exportPage {
			break
		}
		afterDraft = page[len(page)-1].ID
	}
	w.End()
	w.Array("savedMessages")
	afterSaved := uuid.Nil
	for len(all) > 0 {
		var page []dbgen.ListOwnSavedMessagesForExportRow
		err := read(func(scope *tenant.Scope) error {
			var err error
			page, err = scope.Queries.ListOwnSavedMessagesForExport(ctx, dbgen.ListOwnSavedMessagesForExportParams{
				SpaceID: space.ID, MemberID: author, ConversationIds: all, AfterMessage: afterSaved, MaxRows: exportPage,
			})
			if err != nil {
				return fmt.Errorf("list own saved messages: %w", err)
			}
			return nil
		})
		if err != nil {
			return err
		}
		for _, saved := range page {
			w.Value("", openapi.ExportedSavedMessage{
				MessageId: saved.MessageID, ConversationId: saved.ConversationID, SavedAt: saved.SavedAt, RemindAt: saved.RemindAt,
			})
		}
		if err := w.Flush(); err != nil {
			return err
		}
		if len(page) < exportPage {
			break
		}
		afterSaved = page[len(page)-1].MessageID
	}
	w.End()
	w.Array("openings")
	afterOpening := uuid.Nil
	for len(all) > 0 {
		var page []dbgen.ListOwnOpeningsForExportRow
		err := read(func(scope *tenant.Scope) error {
			var err error
			page, err = scope.Queries.ListOwnOpeningsForExport(ctx, dbgen.ListOwnOpeningsForExportParams{
				SpaceID: space.ID, MemberID: author, ConversationIds: all, AfterMessage: afterOpening, MaxRows: exportPage,
			})
			if err != nil {
				return fmt.Errorf("list own openings: %w", err)
			}
			return nil
		})
		if err != nil {
			return err
		}
		for _, opening := range page {
			w.Value("", openapi.ExportedOpening{MessageId: opening.MessageID, ConversationId: opening.ConversationID, OpenedAt: opening.OpenedAt})
		}
		if err := w.Flush(); err != nil {
			return err
		}
		if len(page) < exportPage {
			break
		}
		afterOpening = page[len(page)-1].MessageID
	}
	w.End()
	w.Array("messageVersions")
	afterEdited, afterNumber := uuid.Nil, int32(0)
	for len(all) > 0 {
		var page []dbgen.ListOwnMessageVersionsForExportRow
		err := read(func(scope *tenant.Scope) error {
			var err error
			page, err = scope.Queries.ListOwnMessageVersionsForExport(ctx, dbgen.ListOwnMessageVersionsForExportParams{
				SpaceID: space.ID, AuthorID: author, ConversationIds: all, AfterMessage: afterEdited, AfterNumber: afterNumber, MaxRows: exportPage,
			})
			if err != nil {
				return fmt.Errorf("list what own messages said before: %w", err)
			}
			return nil
		})
		if err != nil {
			return err
		}
		for _, version := range page {
			w.Value("", openapi.ExportedMessageVersion{
				MessageId: version.MessageID, ConversationId: version.ConversationID, Number: int(version.Number),
				Body: version.Body, Via: version.Via, AppliedAt: version.AppliedAt,
			})
		}
		if err := w.Flush(); err != nil {
			return err
		}
		if len(page) < exportPage {
			break
		}
		afterEdited, afterNumber = page[len(page)-1].MessageID, page[len(page)-1].Number
	}
	w.End()
	w.Array("workflowRuns")
	afterRun := uuid.Nil
	for {
		var page []dbgen.ListOwnWorkflowRunsForExportRow
		err := read(func(scope *tenant.Scope) error {
			var err error
			page, err = scope.Queries.ListOwnWorkflowRunsForExport(ctx, dbgen.ListOwnWorkflowRunsForExportParams{
				SpaceID: space.ID, MemberID: &author, After: afterRun, MaxRows: exportPage,
			})
			if err != nil {
				return fmt.Errorf("list own runs of workflows: %w", err)
			}
			return nil
		})
		if err != nil {
			return err
		}
		for _, run := range page {
			w.Value("", openapi.ExportedWorkflowRun{
				Id: run.ID, WorkflowId: run.WorkflowID, WorkflowName: run.WorkflowName, ConversationId: run.ConversationID,
				State: run.State, StartedAt: run.StartedAt, EndedAt: run.EndedAt,
			})
		}
		if err := w.Flush(); err != nil {
			return err
		}
		if len(page) < exportPage {
			break
		}
		afterRun = page[len(page)-1].ID
	}
	w.End()
	w.Array("choices")
	choiceAt, choiceMessage := time.Date(1, 1, 1, 0, 0, 0, 0, time.UTC), uuid.Nil
	for len(all) > 0 {
		var page []dbgen.ListOwnChoicesForExportRow
		err := read(func(scope *tenant.Scope) error {
			var err error
			page, err = scope.Queries.ListOwnChoicesForExport(ctx, dbgen.ListOwnChoicesForExportParams{
				SpaceID: space.ID, MemberID: &author, ConversationIds: all, AfterAt: choiceAt, AfterMessage: choiceMessage, MaxRows: exportPage,
			})
			if err != nil {
				return fmt.Errorf("list own choices: %w", err)
			}
			return nil
		})
		if err != nil {
			return err
		}
		for _, choice := range page {
			exported := openapi.ExportedOwnChoice{MessageId: choice.MessageID, ConversationId: choice.ConversationID, ChosenAt: choice.ChosenAt}
			if choice.ButtonID != nil {
				exported.ButtonId = *choice.ButtonID
			}
			var buttons []openapi.MessageButton
			if err := json.Unmarshal(choice.Buttons, &buttons); err != nil {
				return fmt.Errorf("read buttons: %w", err)
			}
			for _, button := range buttons {
				if button.Id == exported.ButtonId {
					exported.Label = button.Label
				}
			}
			if exported.Answers, err = exportWaitingAnswers(choice.Form, choice.Answers); err != nil {
				return err
			}
			w.Value("", exported)
		}
		if err := w.Flush(); err != nil {
			return err
		}
		if len(page) < exportPage {
			break
		}
		choiceAt, choiceMessage = page[len(page)-1].ChosenAt, page[len(page)-1].MessageID
	}
	w.End()
	w.Array("formAnswers")
	afterForm := uuid.Nil
	for {
		var page []dbgen.ListOwnFormAnswersForExportRow
		err := read(func(scope *tenant.Scope) error {
			var err error
			page, err = scope.Queries.ListOwnFormAnswersForExport(ctx, dbgen.ListOwnFormAnswersForExportParams{
				SpaceID: space.ID, MemberID: author.String(), After: afterForm, MaxRows: exportPage,
			})
			if err != nil {
				return fmt.Errorf("list own answers of forms: %w", err)
			}
			return nil
		})
		if err != nil {
			return err
		}
		for _, run := range page {
			answers, err := exportFormAnswers(run, author)
			if err != nil {
				return err
			}
			for _, one := range answers {
				w.Value("", one)
			}
		}
		if err := w.Flush(); err != nil {
			return err
		}
		if len(page) < exportPage {
			break
		}
		afterForm = page[len(page)-1].ID
	}
	w.End()
	w.End()
	return w.Err()
}

// exportFormAnswers reads the answers member gave in the forms of a run that has not ended (docs/specification.md 3.1,
// 3.25): each form step of the run's copy of its steps whose variable steps.<key>.member names them, with the answer of
// each of its fields. The variables of buttons name who chose the same way; the type of the step tells them apart.
func exportFormAnswers(run dbgen.ListOwnFormAnswersForExportRow, member uuid.UUID) ([]openapi.ExportedFormAnswers, error) {
	var steps []openapi.WorkflowStep
	if err := json.Unmarshal(run.Steps, &steps); err != nil {
		return nil, fmt.Errorf("read steps of run: %w", err)
	}
	// A variable as the engine keeps it (workflows' value: its type and its value); spaces cannot import workflows,
	// which imports spaces. The access request's integration test reads the answers back through this.
	type held struct {
		Type  string `json:"type"`
		Value string `json:"value"`
	}
	values := map[string]held{}
	if err := json.Unmarshal(run.Variables, &values); err != nil {
		return nil, fmt.Errorf("read variables of run: %w", err)
	}
	var found []openapi.ExportedFormAnswers
	for _, step := range steps {
		if kind, err := step.Discriminator(); err != nil || kind != string(openapi.WorkflowStepFormTypeForm) {
			continue
		}
		form, err := step.AsWorkflowStepForm()
		if err != nil || form.Key == nil {
			continue
		}
		prefix := "steps." + *form.Key + "."
		if filler := values[prefix+chat.FormFiller]; filler.Type != "member" || filler.Value != member.String() {
			continue
		}
		exported := openapi.ExportedFormAnswers{
			RunId: run.ID, WorkflowId: run.WorkflowID, WorkflowName: run.WorkflowName, StepId: form.Id,
			Answers: []openapi.ExportedFormAnswer{},
		}
		if form.Title != nil {
			exported.Title = *form.Title
		}
		if form.Fields != nil {
			for _, field := range *form.Fields {
				exported.Answers = append(exported.Answers, openapi.ExportedFormAnswer{
					Key: field.Key, Label: field.Label, Value: values[prefix+field.Key].Value,
				})
			}
		}
		found = append(found, exported)
	}
	return found, nil
}

// exportWaitingAnswers reads the answers of a form sent that wait for the run that takes them, each with the label of
// its field; nil for buttons and once the run has them.
func exportWaitingAnswers(rawForm, rawAnswers []byte) (*[]openapi.ExportedFormAnswer, error) {
	if rawForm == nil || rawAnswers == nil {
		return nil, nil
	}
	var form openapi.Form
	if err := json.Unmarshal(rawForm, &form); err != nil {
		return nil, fmt.Errorf("read form: %w", err)
	}
	answers := map[string]string{}
	if err := json.Unmarshal(rawAnswers, &answers); err != nil {
		return nil, fmt.Errorf("read answers of form: %w", err)
	}
	found := make([]openapi.ExportedFormAnswer, 0, len(form.Fields))
	for _, field := range form.Fields {
		found = append(found, openapi.ExportedFormAnswer{Key: field.Key, Label: field.Label, Value: answers[field.Key]})
	}
	return &found, nil
}

// exportScheduled reads a page of the member's scheduled messages after (afterAt, afterID), with their files.
func exportScheduled(ctx context.Context, scope *tenant.Scope, author uuid.UUID, afterAt time.Time, afterID uuid.UUID) ([]openapi.ExportedScheduledMessage, error) {
	queries, spaceID := scope.Queries, scope.Space.ID
	rows, err := queries.ListScheduledMessagesOfMember(ctx, dbgen.ListScheduledMessagesOfMemberParams{
		SpaceID: spaceID, AuthorID: author, AfterAt: afterAt, AfterID: afterID, MaxRows: exportPage,
	})
	if err != nil {
		return nil, fmt.Errorf("list scheduled messages: %w", err)
	}
	if len(rows) == 0 {
		return nil, nil
	}
	ids := make([]uuid.UUID, len(rows))
	for i, row := range rows {
		ids[i] = row.ID
	}
	fileRows, err := queries.ListFilesOfScheduledMessages(ctx, dbgen.ListFilesOfScheduledMessagesParams{SpaceID: spaceID, ScheduledMessageIds: ids})
	if err != nil {
		return nil, fmt.Errorf("list files of scheduled messages: %w", err)
	}
	files := map[uuid.UUID][]openapi.ExportedFile{}
	for _, row := range fileRows {
		files[*row.ScheduledMessageID] = append(files[*row.ScheduledMessageID], exportedFile(scope.Space, row))
	}
	page := make([]openapi.ExportedScheduledMessage, len(rows))
	for i, row := range rows {
		page[i] = openapi.ExportedScheduledMessage{
			Id: row.ID, ConversationId: row.ConversationID, ThreadRootId: row.ThreadRootID, Body: row.Body,
			SendAt: row.SendAt, State: openapi.ScheduledMessageState(row.State), CreatedAt: row.CreatedAt,
			Files: files[row.ID], Via: row.Via, AlsoInConversation: &row.AlsoInConversation,
			Priority: (*openapi.MessagePriority)(row.Priority), AcknowledgementRequested: &row.AcknowledgementRequested,
		}
		if row.Failure != nil {
			failure := openapi.ScheduledMessageFailure(*row.Failure)
			page[i].Failure = &failure
		}
		if page[i].Files == nil {
			page[i].Files = []openapi.ExportedFile{}
		}
	}
	return page, nil
}

// exportedFile is a file as an export lists it. It has an address only while it can be fetched there:
// released, and in a space that is not deleted (getFileContent).
func exportedFile(space dbgen.Space, row dbgen.File) openapi.ExportedFile {
	file := openapi.ExportedFile{
		Id: row.ID, Name: row.Name, Size: row.Size, MediaType: row.MediaType, Status: openapi.FileStatus(row.Status),
		UploaderId: row.UploaderID, CreatedAt: row.CreatedAt,
	}
	if chat.Downloadable(row.Status) && space.DeletedAt == nil {
		address := urls.FileContent(space.ID.String(), row.ID.String(), false)
		file.ContentPath = &address
	}
	return file
}

// exportMessages reads a page of the messages and replies in conversations of the scope's space, with
// their reactions, acknowledgements and files; with author only those of this member.
func exportMessages(ctx context.Context, scope *tenant.Scope, conversations []uuid.UUID, author *uuid.UUID, after uuid.UUID, now time.Time) ([]openapi.ExportedMessage, error) {
	queries, spaceID := scope.Queries, scope.Space.ID
	rows, err := queries.ListMessagesForExport(ctx, dbgen.ListMessagesForExportParams{
		SpaceID: spaceID, ConversationIds: conversations, AuthorID: author, After: after, MaxRows: exportPage,
	})
	if err != nil {
		return nil, fmt.Errorf("list messages: %w", err)
	}
	if len(rows) == 0 {
		return nil, nil
	}
	ids := make([]uuid.UUID, len(rows))
	for i, row := range rows {
		ids[i] = row.ID
	}
	reactionRows, err := queries.ListReactionsForExport(ctx, dbgen.ListReactionsForExportParams{SpaceID: spaceID, MessageIds: ids})
	if err != nil {
		return nil, fmt.Errorf("list reactions: %w", err)
	}
	reactions := map[uuid.UUID][]openapi.ExportedReaction{}
	for _, row := range reactionRows {
		groups := reactions[row.MessageID]
		found := false
		for i := range groups {
			if groups[i].Emoji == row.Emoji {
				groups[i].MemberIds = append(groups[i].MemberIds, row.MemberID)
				found = true
				break
			}
		}
		if !found {
			groups = append(groups, openapi.ExportedReaction{Emoji: row.Emoji, MemberIds: []uuid.UUID{row.MemberID}})
		}
		reactions[row.MessageID] = groups
	}
	givenRows, err := queries.ListAcknowledgementsForExport(ctx, dbgen.ListAcknowledgementsForExportParams{SpaceID: spaceID, MessageIds: ids})
	if err != nil {
		return nil, fmt.Errorf("list acknowledgements: %w", err)
	}
	given := map[uuid.UUID][]openapi.ExportedAcknowledgement{}
	for _, row := range givenRows {
		given[row.MessageID] = append(given[row.MessageID], openapi.ExportedAcknowledgement{MemberId: row.MemberID, AcknowledgedAt: row.AcknowledgedAt})
	}
	fileRows, err := queries.ListAttachments(ctx, dbgen.ListAttachmentsParams{SpaceID: spaceID, MessageIds: ids})
	if err != nil {
		return nil, fmt.Errorf("list files: %w", err)
	}
	files := map[uuid.UUID][]openapi.ExportedFile{}
	for _, row := range fileRows {
		if row.MessageID == nil {
			continue
		}
		files[*row.MessageID] = append(files[*row.MessageID], exportedFile(scope.Space, row))
	}
	actions, err := exportActions(ctx, scope, ids, now)
	if err != nil {
		return nil, err
	}
	forwards, err := exportForwards(ctx, scope, ids, conversations, author != nil)
	if err != nil {
		return nil, err
	}
	selfDeleting, texts, err := exportSelfDeleting(ctx, scope, ids, author)
	if err != nil {
		return nil, err
	}
	page := make([]openapi.ExportedMessage, len(rows))
	for i, row := range rows {
		page[i] = openapi.ExportedMessage{
			Id: row.ID, ConversationId: row.ConversationID, ThreadRootId: row.ThreadRootID, Seq: row.Seq, ConversationSeq: row.ConversationSeq,
			Kind: openapi.MessageKind(row.Kind), AuthorId: row.AuthorID, Body: row.Body,
			CreatedAt: row.CreatedAt, EditedAt: row.EditedAt,
			Reactions: reactions[row.ID], Files: files[row.ID], Actions: actions[row.ID], Via: row.Via,
			Forwarded: forwards[row.ID], Priority: (*openapi.MessagePriority)(row.Priority),
		}
		if row.AcknowledgementRequested {
			acknowledgements := given[row.ID]
			if acknowledgements == nil {
				acknowledgements = []openapi.ExportedAcknowledgement{}
			}
			page[i].Acknowledgements = &acknowledgements
		}
		if ending, ok := selfDeleting[row.ID]; ok {
			page[i].SelfDeleting, page[i].Body = &ending, texts[row.ID]
		}
		if page[i].Reactions == nil {
			page[i].Reactions = []openapi.ExportedReaction{}
		}
		// The files of a copy go with the original, before a job has deleted them.
		if page[i].Files == nil || (page[i].Forwarded != nil && page[i].Forwarded.OriginalDeleted) {
			page[i].Files = []openapi.ExportedFile{}
		}
	}
	return page, nil
}

// exportSelfDeleting reads which of the messages delete themselves (docs/specification.md 3.7), and what they say: only in
// the export of their author, who reads it anywhere else as well. The export of a space names no text.
func exportSelfDeleting(ctx context.Context, scope *tenant.Scope, ids []uuid.UUID, author *uuid.UUID) (map[uuid.UUID]openapi.SelfDeleting, map[uuid.UUID]string, error) {
	rows, err := scope.Queries.ListSelfDeletingAmong(ctx, dbgen.ListSelfDeletingAmongParams{SpaceID: scope.Space.ID, MessageIds: ids})
	if err != nil {
		return nil, nil, fmt.Errorf("list self-deleting messages: %w", err)
	}
	found := make(map[uuid.UUID]openapi.SelfDeleting, len(rows))
	for _, row := range rows {
		found[row.MessageID] = openapi.SelfDeleting{ReadableSeconds: openapi.ReadableSeconds(row.ReadableSeconds), EndsAt: row.EndsAt}
	}
	if author == nil || len(found) == 0 {
		return found, nil, nil
	}
	said, err := scope.Queries.ListOwnSelfDeletingTexts(ctx, dbgen.ListOwnSelfDeletingTextsParams{
		SpaceID: scope.Space.ID, MessageIds: ids, MemberID: *author,
	})
	if err != nil {
		return nil, nil, fmt.Errorf("list texts of self-deleting messages: %w", err)
	}
	texts := make(map[uuid.UUID]string, len(said))
	for _, row := range said {
		texts[row.MessageID] = row.Body
	}
	return found, texts, nil
}

// exportForwards reads what messages forward (docs/specification.md 3.32), by message. Where the original stands is in the
// file only if its conversation is. In the export of what a person wrote (own), somebody else's text and who that is are
// left out, as everywhere there, and so is the place of an original the person cannot read (any more).
func exportForwards(ctx context.Context, scope *tenant.Scope, ids, conversations []uuid.UUID, own bool) (map[uuid.UUID]*openapi.ExportedForward, error) {
	rows, err := scope.Queries.ListForwards(ctx, dbgen.ListForwardsParams{SpaceID: scope.Space.ID, MessageIds: ids, ReaderID: scope.Member.ID})
	if err != nil {
		return nil, fmt.Errorf("list forwarded messages: %w", err)
	}
	found := make(map[uuid.UUID]*openapi.ExportedForward, len(rows))
	for _, row := range rows {
		carried := row.MessageForward
		exported := &openapi.ExportedForward{
			Kind: openapi.MessageKind(carried.Kind), CreatedAt: carried.SaidAt, Withheld: []openapi.WithheldFile{}, OriginalDeleted: row.Gone,
		}
		found[carried.MessageID] = exported
		told := !own || (carried.AuthorID != nil && *carried.AuthorID == scope.Member.ID)
		if told {
			exported.AuthorId, exported.AuthorName = carried.AuthorID, carried.AuthorName
		}
		if row.Gone {
			continue
		}
		if told {
			exported.Body, exported.Via = carried.Body, carried.Via
			if err := json.Unmarshal(carried.Withheld, &exported.Withheld); err != nil {
				return nil, fmt.Errorf("read files left out: %w", err)
			}
		}
		// For a copy from another space, the message that brought it is no original.
		if carried.AuthorID != nil && slices.Contains(conversations, *carried.OriginalConversationID) && (!own || row.Reads) {
			exported.ConversationId, exported.MessageId = carried.OriginalConversationID, carried.OriginalID
		}
	}
	return found, nil
}

// exportActions reads the buttons of messages with who may choose and the outcome (docs/specification.md 3.7), by
// message.
func exportActions(ctx context.Context, scope *tenant.Scope, ids []uuid.UUID, now time.Time) (map[uuid.UUID]*openapi.ExportedActions, error) {
	rows, err := scope.Queries.ListActionsForExport(ctx, dbgen.ListActionsForExportParams{SpaceID: scope.Space.ID, MessageIds: ids})
	if err != nil {
		return nil, fmt.Errorf("list buttons: %w", err)
	}
	found := make(map[uuid.UUID]*openapi.ExportedActions, len(rows))
	for _, row := range rows {
		exported := &openapi.ExportedActions{
			Kind: openapi.ActionsButtons, State: chat.ShownState(row.State, row.ExpiresAt, now), Everyone: row.Choosers == nil,
			MemberIds: []uuid.UUID{}, ExpiresAt: row.ExpiresAt,
		}
		if row.IsForm {
			exported.Kind = openapi.ActionsForm
		}
		if err := json.Unmarshal(row.Buttons, &exported.Buttons); err != nil {
			return nil, fmt.Errorf("read buttons: %w", err)
		}
		if row.Choosers != nil {
			exported.MemberIds = row.Choosers
		}
		if row.ButtonID != nil && row.ChosenBy != nil && row.ChosenAt != nil {
			exported.Choice = &openapi.ExportedChoice{At: *row.ChosenAt, ButtonId: *row.ButtonID, MemberId: *row.ChosenBy}
		}
		found[row.MessageID] = exported
	}
	return found, nil
}

// ExportSpace is everything in the space that the owner can read: settings, members, the public channels
// and the conversations the owner belongs to, with their messages, and the audit log. Only owners export,
// also from a space that is deleted, until worker begins to remove it for good; the export goes into the audit
// log. An owner who loses the role meanwhile gets no further page, nor does anybody once the removal has begun.
func (s *Service) ExportSpace(ctx context.Context, accountID, spaceID uuid.UUID) (*Export, error) {
	var (
		exporter      uuid.UUID
		space         openapi.ExportedSpace
		conversations []dbgen.ListConversationsForExportRow
	)
	err := s.asExporter(ctx, accountID, spaceID, func(scope *tenant.Scope) error {
		exporter = scope.Member.ID
		view := spaceView(scope.Space, scope.Member)
		space = openapi.ExportedSpace{
			Id: scope.Space.ID, Slug: scope.Space.Slug, Name: scope.Space.Name, Icon: scope.Space.Icon,
			Settings: view.Settings, Retention: view.Retention, CreatedAt: scope.Space.CreatedAt, DeletedAt: scope.Space.DeletedAt,
		}
		icon, err := scope.Queries.GetSpaceIcon(ctx, spaceID)
		switch {
		case err == nil:
			space.IconImage = &openapi.ExportedPicture{MediaType: openapi.ExportedPictureMediaType(icon.MediaType), Data: icon.Data}
		case !errors.Is(err, pgx.ErrNoRows):
			return fmt.Errorf("load icon: %w", err)
		}
		rows, err := scope.Queries.ListConversationsForExport(ctx, dbgen.ListConversationsForExportParams{SpaceID: spaceID, MemberID: scope.Member.ID})
		if err != nil {
			return fmt.Errorf("list conversations: %w", err)
		}
		// The owner exports what they see: every public channel, a private channel or a direct conversation
		// only as a member of it.
		conversations = nil
		for _, row := range rows {
			if chat.SeesConversation(scope.Member, row.Kind, row.JoinedAt != nil) {
				conversations = append(conversations, row)
			}
		}
		return audit.Record(ctx, scope.Queries, spaceID, audit.Event{
			Action: audit.SpaceExported, Actor: scope.Member.ID, TargetType: audit.TargetSpace, Target: spaceID,
		})
	})
	if err != nil {
		return nil, err
	}
	now := s.now()
	return &Export{
		Filename: fmt.Sprintf("nacho-%s-%s.json", space.Slug, now.UTC().Format(time.DateOnly)),
		write: func(ctx context.Context, w *jsonstream.Writer) error {
			w.Object("")
			w.Value("format", openapi.NachoSpaceExport)
			w.Value("version", openapi.SpaceExportVersionN1)
			w.Value("exportedAt", now)
			w.Value("exportedBy", exporter)
			w.Value("space", space)
			steps := []func(context.Context, uuid.UUID, uuid.UUID, []dbgen.ListConversationsForExportRow, *jsonstream.Writer) error{
				s.exportRoles, s.exportMembers, s.exportConversations, s.exportSpaceMessages, s.exportAuditEvents, s.exportWorkflows,
				s.exportCustomEmoji,
			}
			for _, step := range steps {
				if err := step(ctx, accountID, spaceID, conversations, w); err != nil {
					return err
				}
			}
			w.End()
			return w.Err()
		},
	}, nil
}

// asExporter runs fn for a part of the export of a space, as long as the account may export it.
func (s *Service) asExporter(ctx context.Context, accountID, spaceID uuid.UUID, fn func(scope *tenant.Scope) error) error {
	return s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.IncludingDeleted, func(scope *tenant.Scope) error {
		if !scope.Member.CanAsOwner(authz.ExportSpace) {
			return apierror.Forbidden()
		}
		if scope.Space.PurgeStartedAt != nil {
			return apierror.SpacePurgeStarted()
		}
		if err := db.AllowLonger(ctx, scope.Tx, exportPartTimeout); err != nil {
			return err
		}
		return fn(scope)
	})
}

// exportedPicture is a picture of the file, nil if a left join found none.
func exportedPicture(mediaType *string, data []byte) *openapi.ExportedPicture {
	if mediaType == nil {
		return nil
	}
	return &openapi.ExportedPicture{MediaType: openapi.ExportedPictureMediaType(*mediaType), Data: data}
}

// exportPages writes the array key page by page: read returns the next page of size rows after the last row of
// the one before (nil at first), and the rows to write.
func exportPages[T any](ctx context.Context, s *Service, accountID, spaceID uuid.UUID, w *jsonstream.Writer, key string, size int, read func(scope *tenant.Scope, last *T) ([]T, error), item func(T) any) error {
	w.Array(key)
	var last *T
	for {
		var page []T
		err := s.asExporter(ctx, accountID, spaceID, func(scope *tenant.Scope) error {
			var err error
			page, err = read(scope, last)
			return err
		})
		if err != nil {
			return err
		}
		for _, row := range page {
			w.Value("", item(row))
		}
		if err := w.Flush(); err != nil {
			return err
		}
		if len(page) < size {
			break
		}
		last = &page[len(page)-1]
	}
	w.End()
	return w.Err()
}

// exportRoles writes the roles the space made for itself, with everything that is stored of them: a permission only a newer
// release knows as well.
func (s *Service) exportRoles(ctx context.Context, accountID, spaceID uuid.UUID, _ []dbgen.ListConversationsForExportRow, w *jsonstream.Writer) error {
	var roles []dbgen.ListSpaceRolesRow
	err := s.asExporter(ctx, accountID, spaceID, func(scope *tenant.Scope) error {
		var err error
		if roles, err = scope.Queries.ListSpaceRoles(ctx, spaceID); err != nil {
			return fmt.Errorf("list roles: %w", err)
		}
		return nil
	})
	if err != nil {
		return err
	}
	w.Array("roles")
	for _, row := range roles {
		role := row.SpaceRole
		w.Value("", openapi.ExportedRole{
			Id: role.ID, Name: role.Name, Description: role.Description, Permissions: role.Permissions, CreatedAt: role.CreatedAt,
		})
	}
	w.End()
	return w.Flush()
}

func (s *Service) exportMembers(ctx context.Context, accountID, spaceID uuid.UUID, _ []dbgen.ListConversationsForExportRow, w *jsonstream.Writer) error {
	return exportPages(ctx, s, accountID, spaceID, w, "members", exportMemberPage,
		func(scope *tenant.Scope, last *dbgen.ListMembersForExportRow) ([]dbgen.ListMembersForExportRow, error) {
			after := uuid.Nil
			if last != nil {
				after = last.ID
			}
			rows, err := scope.Queries.ListMembersForExport(ctx, dbgen.ListMembersForExportParams{SpaceID: spaceID, After: after, MaxRows: exportMemberPage})
			if err != nil {
				return nil, fmt.Errorf("list members: %w", err)
			}
			return rows, nil
		},
		func(row dbgen.ListMembersForExportRow) any {
			return openapi.ExportedMember{
				Id: row.ID, Kind: openapi.MemberKind(row.Kind), Name: row.Name, DisplayName: row.DisplayName, Title: row.Title,
				Phone: row.Phone, Email: row.Email,
				Role: openapi.Role(row.Role), CustomRoleId: spaceRoleID(authz.Stored(row.Role, row.RoleID, nil, nil)), Status: openapi.MemberStatus(row.Status), JoinedAt: row.CreatedAt,
				Avatar: exportedPicture(row.AvatarMediaType, row.AvatarData),
			}
		})
}

// exportConversations writes the conversations of the file with their members, pins and links, a page of
// conversations at a time.
func (s *Service) exportConversations(ctx context.Context, accountID, spaceID uuid.UUID, conversations []dbgen.ListConversationsForExportRow, w *jsonstream.Writer) error {
	w.Array("conversations")
	for start := 0; start < len(conversations); start += exportPage {
		batch := conversations[start:min(start+exportPage, len(conversations))]
		var members, posters [][]uuid.UUID
		var pins [][]openapi.ExportedPin
		var links [][]openapi.ExportedLink
		err := s.asExporter(ctx, accountID, spaceID, func(scope *tenant.Scope) error {
			members, posters = make([][]uuid.UUID, len(batch)), make([][]uuid.UUID, len(batch))
			pins = make([][]openapi.ExportedPin, len(batch))
			links = make([][]openapi.ExportedLink, len(batch))
			for i, conversation := range batch {
				belonging, err := scope.Queries.ListConversationMemberIDs(ctx, dbgen.ListConversationMemberIDsParams{SpaceID: spaceID, ConversationID: conversation.ID})
				if err != nil {
					return fmt.Errorf("list members of conversation: %w", err)
				}
				members[i], posters[i] = make([]uuid.UUID, 0, len(belonging)), []uuid.UUID{}
				for _, member := range belonging {
					members[i] = append(members[i], member.MemberID)
					if member.MayPost {
						posters[i] = append(posters[i], member.MemberID)
					}
				}
				rows, err := scope.Queries.ListPinsForExport(ctx, dbgen.ListPinsForExportParams{SpaceID: spaceID, ConversationID: conversation.ID})
				if err != nil {
					return fmt.Errorf("list pins of conversation: %w", err)
				}
				pins[i] = make([]openapi.ExportedPin, 0, len(rows))
				for _, row := range rows {
					pins[i] = append(pins[i], openapi.ExportedPin{MessageId: row.MessageID, PinnedBy: row.PinnedBy, PinnedAt: row.PinnedAt})
				}
				added, err := chat.ConversationLinksOf(ctx, scope, conversation.ID)
				if err != nil {
					return err
				}
				links[i] = make([]openapi.ExportedLink, 0, len(added))
				for _, link := range added {
					links[i] = append(links[i], openapi.ExportedLink{
						Title: link.Title, Url: link.Url, Emoji: link.Emoji, AddedBy: link.CreatedBy, AddedAt: link.CreatedAt,
					})
				}
			}
			return nil
		})
		if err != nil {
			return err
		}
		for i, row := range batch {
			w.Value("", openapi.ExportedConversation{
				Id: row.ID, Kind: openapi.ConversationKind(row.Kind), Name: row.Name, Topic: row.Topic,
				Description: row.Description, IsDefault: row.IsDefault, IsMain: row.IsMain, CreatedBy: row.CreatedBy,
				CreatedAt: row.CreatedAt, ArchivedAt: row.ArchivedAt, PostingRestricted: &row.PostingRestricted,
				RepliesRestricted: &row.RepliesRestricted, NamedPosterIds: &posters[i], MemberIds: members[i], Pins: pins[i], Links: &links[i],
				Retention: chat.RetentionView(retention.Exception{
					Own: row.RetentionOwn, Days: row.RetentionDays,
					BeforeOwn: row.RetentionBeforeOwn, Before: row.RetentionBeforeDays, From: row.RetentionFrom,
				}, s.now()),
			})
		}
		if err := w.Flush(); err != nil {
			return err
		}
	}
	w.End()
	return w.Err()
}

func (s *Service) exportSpaceMessages(ctx context.Context, accountID, spaceID uuid.UUID, conversations []dbgen.ListConversationsForExportRow, w *jsonstream.Writer) error {
	ids := make([]uuid.UUID, len(conversations))
	for i, conversation := range conversations {
		ids[i] = conversation.ID
	}
	return exportPages(ctx, s, accountID, spaceID, w, "messages", exportPage,
		func(scope *tenant.Scope, last *openapi.ExportedMessage) ([]openapi.ExportedMessage, error) {
			after := uuid.Nil
			if last != nil {
				after = last.Id
			}
			return exportMessages(ctx, scope, ids, nil, after, s.now())
		},
		func(message openapi.ExportedMessage) any { return message })
}

func (s *Service) exportAuditEvents(ctx context.Context, accountID, spaceID uuid.UUID, _ []dbgen.ListConversationsForExportRow, w *jsonstream.Writer) error {
	return exportPages(ctx, s, accountID, spaceID, w, "auditEvents", exportPage,
		func(scope *tenant.Scope, last *openapi.ExportedAuditEvent) ([]openapi.ExportedAuditEvent, error) {
			after := uuid.Nil
			if last != nil {
				after = last.Id
			}
			rows, err := scope.Queries.ListAuditEventsForExport(ctx, dbgen.ListAuditEventsForExportParams{SpaceID: spaceID, After: after, MaxRows: exportPage})
			if err != nil {
				return nil, fmt.Errorf("list audit events: %w", err)
			}
			events := make([]openapi.ExportedAuditEvent, len(rows))
			for i, row := range rows {
				data := map[string]any{}
				if err := json.Unmarshal(row.Data, &data); err != nil {
					return nil, fmt.Errorf("read audit event: %w", err)
				}
				events[i] = openapi.ExportedAuditEvent{
					Id: row.ID, ActorId: row.ActorID, Action: row.Action, TargetType: row.TargetType,
					TargetId: row.TargetID, Data: data, CreatedAt: row.CreatedAt,
				}
			}
			return events, nil
		},
		func(event openapi.ExportedAuditEvent) any { return event })
}

// exportCustomEmoji writes the emoji of the space with their pictures and animations, also the removed ones that are
// still kept: the messages of the file may show them (docs/specification.md 3.28).
func (s *Service) exportCustomEmoji(ctx context.Context, accountID, spaceID uuid.UUID, _ []dbgen.ListConversationsForExportRow, w *jsonstream.Writer) error {
	return exportPages(ctx, s, accountID, spaceID, w, "customEmoji", exportEmojiPage,
		func(scope *tenant.Scope, last *dbgen.ListCustomEmojiForExportRow) ([]dbgen.ListCustomEmojiForExportRow, error) {
			after := uuid.Nil
			if last != nil {
				after = last.ID
			}
			rows, err := scope.Queries.ListCustomEmojiForExport(ctx, dbgen.ListCustomEmojiForExportParams{SpaceID: spaceID, After: after, MaxRows: exportEmojiPage})
			if err != nil {
				return nil, fmt.Errorf("list emoji: %w", err)
			}
			return rows, nil
		},
		func(row dbgen.ListCustomEmojiForExportRow) any {
			emoji := openapi.ExportedCustomEmoji{
				Id: row.ID, Name: row.Name, CreatedBy: row.CreatedBy, CreatedAt: row.CreatedAt, RemovedAt: row.RemovedAt,
				Image: openapi.ExportedPicture{MediaType: openapi.ExportedPictureMediaType(row.MediaType), Data: row.Data},
			}
			if row.Animation != nil {
				emoji.Animation = &openapi.ExportedAnimation{MediaType: openapi.Imagegif, Data: row.Animation}
			}
			return emoji
		})
}

// exportWorkflows writes the workflows of the space that are not removed, with trigger and steps as they are
// stored, and the channels they are switched on in as far as the file carries those channels. Their runs are not
// in it (docs/specification.md 3.15, 3.25).
func (s *Service) exportWorkflows(ctx context.Context, accountID, spaceID uuid.UUID, conversations []dbgen.ListConversationsForExportRow, w *jsonstream.Writer) error {
	carried := make([]uuid.UUID, len(conversations))
	for i, conversation := range conversations {
		carried[i] = conversation.ID
	}
	return exportPages(ctx, s, accountID, spaceID, w, "workflows", exportPage,
		func(scope *tenant.Scope, last *openapi.ExportedWorkflow) ([]openapi.ExportedWorkflow, error) {
			after := uuid.Nil
			if last != nil {
				after = last.Id
			}
			rows, err := scope.Queries.ListWorkflowsForExport(ctx, dbgen.ListWorkflowsForExportParams{SpaceID: spaceID, After: after, MaxRows: exportPage})
			if err != nil {
				return nil, fmt.Errorf("list workflows: %w", err)
			}
			ids := make([]uuid.UUID, len(rows))
			for i, row := range rows {
				ids[i] = row.ID
			}
			activations, err := scope.Queries.ListWorkflowChannelsForExport(ctx, dbgen.ListWorkflowChannelsForExportParams{
				SpaceID: spaceID, WorkflowIds: ids, ConversationIds: carried,
			})
			if err != nil {
				return nil, fmt.Errorf("list channels of workflows: %w", err)
			}
			channels := map[uuid.UUID][]openapi.ExportedWorkflowChannel{}
			for _, row := range activations {
				channels[row.WorkflowID] = append(channels[row.WorkflowID], openapi.ExportedWorkflowChannel{
					ConversationId: row.ConversationID, ActivatedBy: row.ActivatedBy, ActivatedAt: row.ActivatedAt,
				})
			}
			page := make([]openapi.ExportedWorkflow, len(rows))
			for i, row := range rows {
				page[i] = openapi.ExportedWorkflow{
					Id: row.ID, Name: row.Name, Description: row.Description, Emoji: row.Emoji, TimeZone: row.TimeZone,
					BotId: row.MemberID, State: openapi.WorkflowState(row.State), MentionChannel: row.MentionChannel,
					CreatedBy: row.CreatedBy, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt, Channels: channels[row.ID],
				}
				if err := page[i].Trigger.UnmarshalJSON(row.Trigger); err != nil {
					return nil, fmt.Errorf("read trigger of workflow: %w", err)
				}
				if err := json.Unmarshal(row.Steps, &page[i].Steps); err != nil {
					return nil, fmt.Errorf("read steps of workflow: %w", err)
				}
				if page[i].Channels == nil {
					page[i].Channels = []openapi.ExportedWorkflowChannel{}
				}
			}
			return page, nil
		},
		func(workflow openapi.ExportedWorkflow) any { return workflow })
}
