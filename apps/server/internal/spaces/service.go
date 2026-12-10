// Package spaces holds what happens to a space and to the people in it: creating and deleting spaces,
// members and their roles, invitations. Every entry point checks the right of the acting member itself, so
// that REST routes and, later, slash commands share one set of rules (docs/specification.md 3.2 to 3.4).
package spaces

import (
	"context"
	"errors"
	"fmt"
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

	// deletionGrace is how long a deleted space can be restored before worker removes it for good.
	deletionGrace = 30 * 24 * time.Hour
	day           = 24 * time.Hour
)

// Jobs is the part of the job client the service needs.
type Jobs interface {
	InsertTx(ctx context.Context, tx pgx.Tx, args river.JobArgs, opts *river.InsertOpts) (*rivertype.JobInsertResult, error)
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
	now          func() time.Time
}

func NewService(tenants *tenant.Tenants, jobs Jobs, box *secret.Box, public *urls.Public, channels *chat.Service, settings installation.Settings) *Service {
	return &Service{tenants: tenants, jobs: jobs, box: box, public: public, channels: channels, installation: settings, now: time.Now}
}

// What the browsers of the people concerned hear about a change (docs/specification.md 5.8). The events
// carry no content: whoever receives one loads again what it shows.

// spaceChanged tells the members of a space that its name, icon, settings or deletion have changed.
func spaceChanged(outbox *tenant.Outbox, spaceID uuid.UUID) {
	outbox.Emit(events.ToSpace(spaceID), openapi.SpaceChangedEvent{Type: openapi.SpaceChanged, SpaceId: spaceID})
}

// membersChanged tells the members of a space that somebody came or went, or changed role, status or name.
func membersChanged(outbox *tenant.Outbox, spaceID uuid.UUID) {
	outbox.Emit(events.ToSpace(spaceID), openapi.SpaceChangedEvent{Type: openapi.MembersChanged, SpaceId: spaceID})
}

// membershipsChanged tells an account that it is in other spaces than before, or in another role. A
// member whose account is gone has nobody to tell.
func membershipsChanged(outbox *tenant.Outbox, accountID *uuid.UUID) {
	if accountID == nil {
		return
	}
	outbox.Emit(events.ToAccount(*accountID), openapi.MembershipsChangedEvent{Type: openapi.MembershipsChanged})
}

// Actor is who asks for something: a person through the account of their session, or a bot through one of
// its tokens (Bot).
type Actor struct {
	AccountID uuid.UUID
	// Bot is the member ID of a bot that acts through a token; uuid.Nil for a person.
	Bot uuid.UUID
	// Language is what the browser of the request prefers, "de" or "en". It only counts while the account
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
			MembersMayManageBots:     space.MembersMayManageBots,
			InvitationLinksEnabled:   space.InvitationLinksEnabled,
			SearchLanguage:           openapi.SearchLanguage(space.SearchLanguage),
		},
		Membership: openapi.SpaceMembership{MemberId: member.ID, Role: openapi.Role(member.Role), Away: member.Away},
		CreatedAt:  space.CreatedAt,
	}
	if space.DeletedAt != nil && space.PurgeAt != nil {
		view.Deletion = &openapi.SpaceDeletion{DeletedAt: *space.DeletedAt, PurgeAt: *space.PurgeAt}
	}
	if space.IconImageID != nil {
		address := urls.SpaceIcon(space.ID.String(), space.IconImageID.String())
		view.IconUrl = &address
	}
	return view
}

func scopeView(scope *tenant.Scope) openapi.Space {
	return spaceView(scope.Space, scope.Member)
}
