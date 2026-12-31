package spaces

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// Deleting an account (docs/specification.md 3.1, 5.3). api begins it in one transaction: it makes sure no
// space is left without an active owner, marks the account, ends its sessions and queues account_delete.
// From then on the account signs in no more and counts nowhere as owner. The job leaves a mark in the object
// store that outlives a rebuild of the database (deletion_marks.go) and takes the person out of every space; last
// goes the row of the account.

// AccountDeletionCheck names the spaces in which the account is the last active owner: while there are
// any, it cannot be deleted.
func (s *Service) AccountDeletionCheck(ctx context.Context, accountID uuid.UUID) (openapi.AccountDeletionCheck, error) {
	check := openapi.AccountDeletionCheck{LastOwnerOf: []openapi.OwnedSpace{}}
	err := s.tenants.AsAccount(ctx, accountID, func(work *tenant.Account) error {
		blocking, err := lastOwnerOf(ctx, work, false)
		check.LastOwnerOf = append([]openapi.OwnedSpace{}, blocking...)
		return err
	})
	return check, err
}

// DeleteAccount begins the deletion of the account. email confirms which account is meant.
func (s *Service) DeleteAccount(ctx context.Context, accountID uuid.UUID, email string) error {
	return s.tenants.AsAccount(ctx, accountID, func(work *tenant.Account) error {
		account, err := work.Queries.LockAccount(ctx, accountID)
		if errors.Is(err, pgx.ErrNoRows) {
			// Its deletion has begun, perhaps through a second request that waited for the lock: the account is
			// signed out.
			return apierror.Unauthenticated()
		}
		if err != nil {
			return fmt.Errorf("lock account: %w", err)
		}
		if !strings.EqualFold(strings.TrimSpace(email), account.Email) {
			return apierror.InvalidFields([]apierror.FieldError{{Field: "email", Code: apierror.FieldInvalid}})
		}
		blocking, err := lastOwnerOf(ctx, work, true)
		if err != nil {
			return err
		}
		if len(blocking) > 0 {
			return apierror.LastOwner()
		}
		if _, err := work.Queries.MarkAccountDeleted(ctx, accountID); err != nil {
			return fmt.Errorf("mark account deleted: %w", err)
		}
		return s.endAndQueue(ctx, work, accountID)
	})
}

// redoAccountDeletion begins again the deletion of an account that a rebuilt database has forgotten. The
// person asked for it, so neither the address nor the last owner is asked again: a space in which the account
// is the last active owner in the rebuilt state stays without one, and the log names it.
func (s *Service) redoAccountDeletion(ctx context.Context, accountID uuid.UUID) error {
	return s.tenants.AsAccount(ctx, accountID, func(work *tenant.Account) error {
		_, err := work.Queries.LockAccount(ctx, accountID)
		if errors.Is(err, pgx.ErrNoRows) {
			// The account is gone, or its deletion has begun meanwhile.
			return nil
		}
		if err != nil {
			return fmt.Errorf("lock account: %w", err)
		}
		orphaned, err := lastOwnerOf(ctx, work, true)
		if err != nil {
			return err
		}
		if _, err := work.Queries.MarkAccountDeleted(ctx, accountID); err != nil {
			return fmt.Errorf("mark account deleted: %w", err)
		}
		for _, space := range orphaned {
			slog.WarnContext(ctx, "a deletion done again leaves a space without an active owner", "spaceId", space.Id)
		}
		return s.endAndQueue(ctx, work, accountID)
	})
}

// endAndQueue ends every session and every connected application of an account whose deletion has begun and queues
// account_delete: Every browser of the person is signed out at once.
func (s *Service) endAndQueue(ctx context.Context, work *tenant.Account, accountID uuid.UUID) error {
	ended, err := work.Queries.DeleteSessionsOfAccount(ctx, accountID)
	if err != nil {
		return fmt.Errorf("end sessions: %w", err)
	}
	for _, sessionID := range ended {
		work.Outbox.Emit(events.SessionEnded(sessionID), nil)
	}
	if err := chat.LeaveCallsOfSessions(ctx, work.Tx, s.jobs, ended); err != nil {
		return err
	}
	_, err = work.Queries.EndAppConnections(ctx, dbgen.EndAppConnectionsParams{
		AccountID: accountID, Reason: audit.ConnectionAccountDeleted, ByPerson: true,
	})
	if err != nil {
		return fmt.Errorf("end connected applications: %w", err)
	}
	if _, err := s.jobs.InsertTx(ctx, work.Tx, AccountDeleteArgs{AccountID: accountID}, nil); err != nil {
		return fmt.Errorf("queue deletion of account: %w", err)
	}
	return nil
}

// lastOwnerOf returns the live spaces in which the account of the transaction is the only active owner.
// With lock, each space is locked first, in the order of their IDs, as every change to its members does:
// two owners of one space who delete their accounts at the same moment cannot both leave it.
func lastOwnerOf(ctx context.Context, work *tenant.Account, lock bool) ([]openapi.OwnedSpace, error) {
	owned, err := work.Queries.ListOwnOwnedSpaces(ctx)
	if err != nil {
		return nil, fmt.Errorf("list owned spaces: %w", err)
	}
	byID := slices.Clone(owned)
	slices.SortFunc(byID, func(a, b dbgen.ListOwnOwnedSpacesRow) int { return strings.Compare(a.ID.String(), b.ID.String()) })
	last := map[uuid.UUID]bool{}
	for _, space := range byID {
		if err := tenant.Enter(ctx, work.Tx, space.ID); err != nil {
			return nil, err
		}
		if lock {
			if _, err := work.Queries.LockSpace(ctx, space.ID); err != nil {
				return nil, fmt.Errorf("lock space: %w", err)
			}
		}
		owners, err := work.Queries.CountActiveOwners(ctx, space.ID)
		if err != nil {
			return nil, fmt.Errorf("count owners: %w", err)
		}
		last[space.ID] = owners <= 1
	}
	blocking := []openapi.OwnedSpace{}
	for _, space := range owned {
		if last[space.ID] {
			blocking = append(blocking, openapi.OwnedSpace{Id: space.ID, Slug: space.Slug, Name: space.Name})
		}
	}
	return blocking, nil
}

// AccountDeleteArgs finishes the deletion of an account that api has begun.
type AccountDeleteArgs struct {
	AccountID uuid.UUID `json:"accountId"`
}

func (AccountDeleteArgs) Kind() string { return "account_delete" }

// accountDeleteTimeout bounds one run; a person in fifty spaces is a hundred short transactions.
const accountDeleteTimeout = 5 * time.Minute

type AccountDeleteWorker struct {
	river.WorkerDefaults[AccountDeleteArgs]
	tenants *tenant.Tenants
	spaces  *Service
	marks   MarkStore
}

func NewAccountDeleteWorker(tenants *tenant.Tenants, spaces *Service, marks MarkStore) *AccountDeleteWorker {
	return &AccountDeleteWorker{tenants: tenants, spaces: spaces, marks: marks}
}

func (w *AccountDeleteWorker) Timeout(*river.Job[AccountDeleteArgs]) time.Duration {
	return accountDeleteTimeout
}

// Work leaves the mark of the deletion, removes the person from every space, then the account, and with it its
// password and its links to identity providers. Each step can be done again: a run that breaks off starts over and
// skips what is done. A deletion that a release with Keycloak began finishes without deleting the user there
// (docs/specification.md 5.3).
func (w *AccountDeleteWorker) Work(ctx context.Context, job *river.Job[AccountDeleteArgs]) error {
	accountID := job.Args.AccountID
	var deletedAt *time.Time
	err := w.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		var err error
		deletedAt, err = queries.GetAccountBeingDeleted(ctx, accountID)
		return err
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("load account: %w", err)
	}
	if deletedAt == nil {
		return river.JobCancel(errors.New("the account is not being deleted"))
	}
	// The mark first: Whatever the job does after it, a rebuild of the database cannot take back.
	if err := markDeletion(ctx, w.marks, accountID, *deletedAt); err != nil {
		return fmt.Errorf("mark deletion: %w", err)
	}
	var memberships []dbgen.ListAllOwnMembershipsRow
	err = w.tenants.AsAccount(ctx, accountID, func(work *tenant.Account) error {
		var err error
		memberships, err = work.Queries.ListAllOwnMemberships(ctx)
		return err
	})
	if err != nil {
		return fmt.Errorf("list memberships: %w", err)
	}
	for _, membership := range memberships {
		// What only the person read goes first, while the membership still leads to it.
		for _, step := range []func(context.Context, *tenant.Scope, uuid.UUID, uuid.UUID) error{w.spaces.forgetOwnChat, w.spaces.leaveForGood} {
			err := w.tenants.InSpaceAsSystem(ctx, membership.SpaceID, func(scope *tenant.Scope) error {
				if err := db.AllowLonger(ctx, scope.Tx, accountDeleteTimeout); err != nil {
					return err
				}
				return step(ctx, scope, accountID, membership.ID)
			})
			if err != nil && !errors.Is(err, tenant.ErrSpaceGone) {
				return fmt.Errorf("leave space %s: %w", membership.SpaceID, err)
			}
		}
	}
	var deleted bool
	err = w.tenants.Unbound(ctx, func(tx pgx.Tx, queries *dbgen.Queries) error {
		if err := db.AllowLonger(ctx, tx, accountDeleteTimeout); err != nil {
			return err
		}
		// Every space that holds a stand-in of the account forgets it, with the account (docs/specification.md 3.27).
		if err := w.spaces.channels.ForgetAccount(ctx, tx, queries, accountID); err != nil {
			return err
		}
		var err error
		deleted, err = queries.DeleteAccount(ctx, accountID)
		return err
	})
	if err != nil {
		return fmt.Errorf("delete account: %w", err)
	}
	if !deleted {
		// A membership came about meanwhile; the next run takes it out too.
		return errors.New("the account still has memberships")
	}
	return nil
}

// forgetOwnChat deletes the conversation the member of a deleted account has with nobody but themselves
// (chat.Service.ForgetOwnChat).
func (s *Service) forgetOwnChat(ctx context.Context, scope *tenant.Scope, _, memberID uuid.UUID) error {
	if err := scope.Lock(ctx); err != nil {
		return err
	}
	change := chat.Change{Tx: scope.Tx, Queries: scope.Queries, Outbox: scope.Outbox, SpaceID: scope.Space.ID, Actor: memberID}
	return s.channels.ForgetOwnChat(ctx, change, memberID)
}

// leaveForGood takes the member of a deleted account out of the space as RemoveMember does, and then cuts
// the membership off the account: the row stays as the author of what the member wrote, without a name.
func (s *Service) leaveForGood(ctx context.Context, scope *tenant.Scope, accountID, memberID uuid.UUID) error {
	if err := scope.Lock(ctx); err != nil {
		return err
	}
	spaceID := scope.Space.ID
	change := chat.Change{Tx: scope.Tx, Queries: scope.Queries, Outbox: scope.Outbox, SpaceID: spaceID, Actor: memberID}
	// The channels before the member, as everywhere (AGENTS.md).
	if err := s.channels.MemberLeaving(ctx, change, memberID); err != nil {
		return err
	}
	// What they wrote stays, what it said before does not, also for a member who had left before.
	if err := s.channels.ForgetVersions(ctx, change, accountID); err != nil {
		return err
	}
	target, err := scope.Queries.LockMember(ctx, dbgen.LockMemberParams{SpaceID: spaceID, ID: memberID})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("lock member: %w", err)
	}
	if target.AccountID == nil || *target.AccountID != accountID {
		return nil
	}
	// The guests who share a channel with the member are read before the member leaves it.
	noted, err := noteGuests(ctx, scope.Queries, scope.Outbox, spaceID, memberID)
	if err != nil {
		return err
	}
	leaving := target.Status != statusRemoved
	if leaving {
		data := lastRole(authz.Stored(target.Role, target.RoleID, target.RoleName, target.RolePermissions))
		data["reason"] = "account_deleted"
		err := audit.Record(ctx, scope.Queries, spaceID, audit.Event{
			Action:     audit.MemberLeft,
			Actor:      memberID,
			TargetType: audit.TargetMember,
			Target:     memberID,
			Data:       data,
		})
		if err != nil {
			return err
		}
		if err := s.channels.MemberLeft(ctx, change, memberID); err != nil {
			return err
		}
		if err := leaveGroups(ctx, scope, memberID); err != nil {
			return err
		}
	}
	if err := forgetMemberAvatar(ctx, scope, target); err != nil {
		return err
	}
	err = scope.Queries.AnonymizeMembership(ctx, dbgen.AnonymizeMembershipParams{SpaceID: spaceID, ID: memberID})
	if err != nil {
		return fmt.Errorf("anonymize member: %w", err)
	}
	if err := scope.Queries.ForgetInviterName(ctx, dbgen.ForgetInviterNameParams{SpaceID: spaceID, CreatedBy: memberID}); err != nil {
		return fmt.Errorf("forget name of inviter: %w", err)
	}
	// What MemberLeft clears for whoever leaves, also for a member who had left before it did.
	if err := s.channels.ForgetMember(ctx, change, memberID); err != nil {
		return err
	}
	// Nobody learns any more what they had seen in direct messages, and a job deletes it (docs/specification.md 3.13).
	if _, err := s.jobs.InsertTx(ctx, scope.Tx, chat.SeenForgetArgs{SpaceID: spaceID, MemberID: &memberID}, nil); err != nil {
		return fmt.Errorf("queue deletion of what was seen: %w", err)
	}
	noted.tell()
	if target.AvatarID != nil || target.HasCustomStatus {
		noted.show(memberID)
	}
	if !leaving || !holdsOwnerRole(target.Role) {
		return nil
	}
	// The other owners hear of it as when an owner leaves (docs/specification.md 3.3): the member is the
	// one who acts.
	scope.Member = authz.Member{ID: memberID, SpaceID: spaceID, AccountID: accountID}.As(authz.BuiltIn(authz.Role(target.Role)), tenant.SettingsOf(scope.Space))
	return s.notifyOwners(ctx, scope, NoticeOwnerRevoked, memberID, nil, Actor{AccountID: accountID})
}
