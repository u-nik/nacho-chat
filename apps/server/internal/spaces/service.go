// Package spaces holds what happens to a space and to the people in it: creating and deleting spaces,
// members and their roles, invitations. Every entry point checks the right of the acting member itself, so
// that REST routes and, later, slash commands share one set of rules (docs/specification.md 3.2 to 3.4).
package spaces

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// Limits. Clients read them from x-limits of openapi/openapi.yaml; a test keeps both in step. They are
// counted exactly, from rows that exist anyway (docs/specification.md 5.7).
const (
	MaxSpacesPerAccount          = 50
	MaxSpacesCreatedPerDay       = 5
	MaxInvitationsPerSpaceAndDay = 200
	EmailInvitationDays          = 7
	// MaxGuestChannels is how many channels one invitation can put a guest into.
	MaxGuestChannels = 20

	// deletionGrace is how long a deleted space can be restored before worker removes it for good.
	deletionGrace = 30 * 24 * time.Hour
	day           = 24 * time.Hour
)

// Jobs is the part of the job client the service needs.
type Jobs interface {
	InsertTx(ctx context.Context, tx pgx.Tx, args river.JobArgs, opts *river.InsertOpts) (*rivertype.JobInsertResult, error)
	InsertManyTx(ctx context.Context, tx pgx.Tx, params []river.InsertManyParams) ([]*rivertype.JobInsertResult, error)
	// JobDeleteTx takes back the job that would have ended a status that is gone.
	JobDeleteTx(ctx context.Context, tx pgx.Tx, id int64) (*rivertype.JobRow, error)
}

type Service struct {
	tenants *tenant.Tenants
	jobs    Jobs
	box     *secret.Box
	public  *urls.Public
	// channels follow who comes and goes: the main channel of a new space, the default channels of a new
	// member, and out of all of them for whoever leaves.
	channels *chat.Service
	// installation says who may create spaces.
	installation installation.Settings
	// commands are what the installation decides about custom commands (CustomCommands).
	commands commandSettings
	// subscriptions are what the installation decides about event subscriptions (EventSubscriptions).
	subscriptions subscriptionSettings
	// domains is how the domains of a space are proven (Domains).
	domains domainSettings
	now     func() time.Time
}

func NewService(tenants *tenant.Tenants, jobs Jobs, box *secret.Box, public *urls.Public, channels *chat.Service, settings installation.Settings) *Service {
	return &Service{tenants: tenants, jobs: jobs, box: box, public: public, channels: channels, installation: settings, now: time.Now}
}

// What the browsers of the people concerned hear about a change (docs/specification.md 5.8). The events
// carry no content: whoever receives one loads again what it shows.

// spaceChanged tells the members and the guests of a space that its name, icon, settings, deletion or suspension
// have changed.
func spaceChanged(outbox *tenant.Outbox, spaceID uuid.UUID) {
	event := openapi.SpaceChangedEvent{Type: openapi.SpaceChanged, SpaceId: spaceID}
	outbox.Emit(events.ToSpace(spaceID), event)
	outbox.Emit(events.ToGuests(spaceID), event)
}

// membersChanged tells the members of a space that somebody came or went, or changed role, status or name;
// the guests who share a conversation with one of whom it is about hear it on their own subject. The
// caller asks after the change where it adds what guests share, before it where it takes it away
// (notedGuests).
func membersChanged(ctx context.Context, queries *dbgen.Queries, outbox *tenant.Outbox, spaceID uuid.UUID, members ...uuid.UUID) error {
	outbox.Emit(events.ToSpace(spaceID), openapi.SpaceChangedEvent{Type: openapi.MembersChanged, SpaceId: spaceID})
	return chat.TellGuestsAbout(ctx, queries, outbox, spaceID, members...)
}

// notedGuests is membersChanged for a change that takes away what guests share with the member: who is to
// hear of it is read before the change, the events are emitted with tell after it.
type notedGuests struct {
	outbox  *tenant.Outbox
	spaceID uuid.UUID
	guests  []uuid.UUID
}

func noteGuests(ctx context.Context, queries *dbgen.Queries, outbox *tenant.Outbox, spaceID, member uuid.UUID) (notedGuests, error) {
	guests, err := chat.GuestsSharingWith(ctx, queries, spaceID, member)
	if err != nil {
		return notedGuests{}, err
	}
	return notedGuests{outbox: outbox, spaceID: spaceID, guests: guests}, nil
}

func (n notedGuests) tell() {
	n.outbox.Emit(events.ToSpace(n.spaceID), openapi.SpaceChangedEvent{Type: openapi.MembersChanged, SpaceId: n.spaceID})
	chat.TellGuests(n.outbox, n.spaceID, n.guests)
}

// show is memberUpdated for a member who has gone: the space hears it, and so do the guests who shared a
// conversation with them before they went, whom a list read now would no longer find.
func (n notedGuests) show(member uuid.UUID) {
	event := openapi.MemberUpdatedEvent{Type: openapi.MemberUpdated, SpaceId: n.spaceID, MemberId: member}
	n.outbox.Emit(events.ToSpace(n.spaceID), event)
	for _, guest := range n.guests {
		n.outbox.Emit(events.ToMember(n.spaceID, guest), event)
	}
}

// groupsChanged tells the members of a space that a group came, changed or went, or that somebody joined or
// left one. Mentions and the pickers of channels read the groups; every browser of the space reloads them.
// Guests do not hear it: the groups of the space are not theirs to see (docs/specification.md 3.3).
func groupsChanged(outbox *tenant.Outbox, spaceID uuid.UUID) {
	outbox.Emit(events.ToSpace(spaceID), openapi.SpaceChangedEvent{Type: openapi.GroupsChanged, SpaceId: spaceID})
}

// membershipsChanged tells an account that it is in other spaces than before, or in another role. A
// member whose account is gone has nobody to tell.
func membershipsChanged(outbox *tenant.Outbox, accountID *uuid.UUID) {
	if accountID == nil {
		return
	}
	outbox.Emit(events.ToAccount(*accountID), openapi.MembershipsChangedEvent{Type: openapi.MembershipsChanged})
}

// memberUpdated tells the members of a space that a member goes by another name or picture there (showMember).
// The copies of the conversations the member shares with other spaces show the new name or picture as well
// (docs/specification.md 3.27).
func (s *Service) memberUpdated(ctx context.Context, scope *tenant.Scope, memberID uuid.UUID, guest bool) error {
	if err := showMember(ctx, scope, memberID, guest); err != nil {
		return err
	}
	return s.channels.SharedMemberShown(ctx, scope.Tx, scope.Queries, scope.Space.ID, memberID)
}

// showMember has the browsers of the space show a member anew: they load the member once and show name, picture and
// status wherever they show the member; no list reloads for it. The guests who share a conversation with the member
// hear it on their own subject, and so does the member if they are a guest themselves (guest).
func showMember(ctx context.Context, scope *tenant.Scope, memberID uuid.UUID, guest bool) error {
	spaceID := scope.Space.ID
	scope.Emit(events.ToSpace(spaceID), openapi.MemberUpdatedEvent{Type: openapi.MemberUpdated, SpaceId: spaceID, MemberId: memberID})
	return chat.ShowGuestsMember(ctx, scope.Queries, scope.Outbox, spaceID, memberID, guest)
}

// maxInvitationAudience bounds how many members hear that the invitations of a space have changed: as many
// as a space has members at most (docs/specification.md 4.1). Whoever is beyond it sees the change when the
// list loads.
const maxInvitationAudience = 10000

// invitationsChanged tells whoever may see the invitations of the space that they have changed, each
// member on their own devices: the others in the space are not to learn that somebody is being invited.
// emails are the addresses of those that go to one, nil for a link: the account with such an address hears
// of it as well, so that the space switcher offers the invitation at once, or no longer; whoever invites
// learns nothing about whether there is one. space is as of the lock of the transaction, so the setting that
// lets members invite is the current one.
func invitationsChanged(ctx context.Context, queries *dbgen.Queries, outbox *tenant.Outbox, space dbgen.Space, emails ...*string) error {
	members, err := queries.ListInvitingMembers(ctx, dbgen.ListInvitingMembersParams{
		SpaceID: space.ID, MaxRows: maxInvitationAudience,
		Roles: authz.RolesWith(authz.InviteMembers, tenant.SettingsOf(space)), Permission: string(authz.InviteMembers),
	})
	if err != nil {
		return fmt.Errorf("list members who see invitations: %w", err)
	}
	if len(members) == maxInvitationAudience {
		slog.WarnContext(ctx, "space has more members who see invitations than hear of a change", "spaceId", space.ID)
	}
	spaceID := space.ID
	for _, memberID := range members {
		outbox.Emit(events.ToMember(space.ID, memberID), openapi.InvitationsChangedEvent{Type: openapi.InvitationsChanged, SpaceId: &spaceID})
	}
	var addresses []string
	for _, email := range emails {
		if email != nil {
			addresses = append(addresses, *email)
		}
	}
	if len(addresses) == 0 {
		return nil
	}
	accounts, err := queries.ListAccountsWithEmail(ctx, addresses)
	if err != nil {
		return fmt.Errorf("look up accounts of invited addresses: %w", err)
	}
	for _, accountID := range accounts {
		outbox.Emit(events.ToAccount(accountID), openapi.InvitationsChangedEvent{Type: openapi.InvitationsChanged})
	}
	return nil
}

// Actor is who asks for something: a person through the account of their session or through an application
// they connected (Connection), or a bot through one of its tokens (Bot).
type Actor struct {
	AccountID uuid.UUID
	// Bot is the member ID of a bot that acts through a token; uuid.Nil for a person.
	Bot uuid.UUID
	// Connection is the connection of the application the person acts through; uuid.Nil without one.
	Connection uuid.UUID
	// Language is what the browser of the request prefers, one of locale.Languages. It only counts while the account
	// has not chosen a language itself (languageOf).
	Language string
	// PlatformAdmin says whether the session of the request belongs to a platform admin.
	PlatformAdmin bool
}

// Principal is who acts, as tenant.InSpace takes it.
func (a Actor) Principal() tenant.Principal {
	if a.Bot != uuid.Nil {
		return tenant.Bot(a.Bot)
	}
	if a.Connection != uuid.Nil {
		return tenant.Application(a.AccountID, a.Connection)
	}
	return tenant.Person(a.AccountID)
}

// languageOf returns the language the acting person reads: the one their account has chosen, otherwise
// the one their browser prefers. E-mails that follow from what they do are written in it for recipients
// who have not chosen a language themselves.
func languageOf(ctx context.Context, queries *dbgen.Queries, actor Actor) (string, error) {
	account, err := queries.GetAccount(ctx, actor.AccountID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", apierror.Unauthenticated()
	}
	if err != nil {
		return "", fmt.Errorf("load acting account: %w", err)
	}
	return locale.Resolve(account.Locale, actor.Language), nil
}

// slugTaken reports whether err is the refusal of a slug another space already has.
func slugTaken(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "spaces_slug_key"
}

// checkMembershipLimit refuses one more space for the account of the transaction when it is in as many as
// an account may be. The limit bounds what an account does itself: creating a space, joining one and
// bringing a deleted one back. The caller holds the lock on the account. Spaces that are deleted do not
// count.
func checkMembershipLimit(ctx context.Context, queries *dbgen.Queries) error {
	count, err := queries.CountOwnActiveMemberships(ctx)
	if err != nil {
		return fmt.Errorf("count memberships: %w", err)
	}
	if count >= MaxSpacesPerAccount {
		return apierror.LimitReached("an account can be a member of at most 50 spaces")
	}
	return nil
}

func spaceView(space dbgen.Space, member authz.Member) openapi.Space {
	view := openapi.Space{
		Id:   space.ID,
		Etag: etag.Of(space.Version),
		Slug: space.Slug,
		Name: space.Name,
		Icon: space.Icon,
		Settings: openapi.SpaceSettings{
			MembersMayInvite:         space.MembersMayInvite,
			MembersMayCreateChannels: space.MembersMayCreateChannels,
			MembersMayMentionChannel: space.MembersMayMentionChannel,
			GuestsMayMentionChannel:  space.GuestsMayMentionChannel,
			MembersMayManageBots:     space.MembersMayManageBots,
			MembersMayManageGroups:   space.MembersMayManageGroups,
			MembersMayAddEmoji:       space.MembersMayAddEmoji,
			MembersMayConnectApps:    space.MembersMayConnectApps,
			InvitationLinksEnabled:   space.InvitationLinksEnabled,
			SearchLanguage:           openapi.SearchLanguage(space.SearchLanguage),
			LinkPreviews:             space.LinkPreviews,
		},
		Membership: openapi.SpaceMembership{
			MemberId: member.ID, Role: openapi.Role(member.Role()), Away: member.Away, Colors: colorsView(member.Colors),
			Permissions: permissionsView(member),
		},
		Retention: retentionView(space, time.Now()),
		CreatedAt: space.CreatedAt,
	}
	if deletion, deleted := deletionView(space); deleted {
		view.Deletion = &deletion
	}
	if space.SuspendedAt != nil {
		view.Suspension = &openapi.SpaceSuspension{SuspendedAt: *space.SuspendedAt}
		if !member.SeesClosedSpace() {
			// All a member learns is that the space is unavailable. Its picture is, too.
			return view
		}
		view.Suspension.Reason = space.SuspensionReason
	}
	if space.IconImageID != nil {
		address := urls.SpaceIcon(space.ID.String(), space.IconImageID.String())
		view.IconUrl = &address
	}
	return view
}

// permissionsView is what the member may beyond what everybody in the space may: the browser shows by it what is offered
// to them, and never works it out from the role.
func permissionsView(member authz.Member) *[]openapi.Permission {
	views := permissionViews(member.Permissions())
	return &views
}

func scopeView(scope *tenant.Scope) openapi.Space {
	return spaceView(scope.Space, scope.Member)
}
