// Package spaces holds what happens to a space and to the people in it: creating and deleting spaces,
// members and their roles, invitations. Every entry point checks the right of the acting member itself, so
// that REST routes and, later, slash commands share one set of rules (docs/spezifikation.md 3.2 to 3.4).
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
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// Limits. Clients read them from x-limits of openapi/openapi.yaml; a test keeps both in step. They are
// counted exactly, from rows that exist anyway (docs/spezifikation.md 5.7).
const (
	MaxSpacesPerAccount          = 50
	MaxSpacesCreatedPerDay       = 5
	MaxInvitationsPerSpaceAndDay = 200
	EmailInvitationDays          = 7

	// deletionGrace is how long a deleted space can be restored before worker removes it for good.
	deletionGrace = 30 * 24 * time.Hour
	day           = 24 * time.Hour

	maxNameLength = 80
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
	now     func() time.Time
}

func NewService(tenants *tenant.Tenants, jobs Jobs, box *secret.Box, public *urls.Public) *Service {
	return &Service{tenants: tenants, jobs: jobs, box: box, public: public, now: time.Now}
}

// Actor is who asks for something.
type Actor struct {
	AccountID uuid.UUID
	// Language is what the browser of the request prefers, "de" or "en". E-mails that follow from the
	// request use it for recipients who have not chosen a language themselves.
	Language string
}

// slugTaken reports whether err is the refusal of a slug another space already has.
func slugTaken(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "spaces_slug_key"
}

// checkMembershipLimit refuses one more space for an account that is in as many as an account may be. The
// caller holds the lock on the account, or on the space when it reactivates somebody else.
func checkMembershipLimit(ctx context.Context, queries *dbgen.Queries, accountID uuid.UUID) error {
	count, err := queries.CountActiveMemberships(ctx, accountID)
	if err != nil {
		return fmt.Errorf("count memberships: %w", err)
	}
	if count >= MaxSpacesPerAccount {
		return apierror.LimitReached("an account can be a member of at most 50 spaces")
	}
	return nil
}

func spaceView(space dbgen.Space, memberID uuid.UUID, role authz.Role) openapi.Space {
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
			InvitationLinksEnabled:   space.InvitationLinksEnabled,
		},
		Membership: openapi.SpaceMembership{MemberId: memberID, Role: openapi.Role(role)},
		CreatedAt:  space.CreatedAt,
	}
	if space.DeletedAt != nil && space.PurgeAt != nil {
		view.Deletion = &openapi.SpaceDeletion{DeletedAt: *space.DeletedAt, PurgeAt: *space.PurgeAt}
	}
	return view
}

func scopeView(scope *tenant.Scope) openapi.Space {
	return spaceView(scope.Space, scope.Member.ID, scope.Member.Role)
}
