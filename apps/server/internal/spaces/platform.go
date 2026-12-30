package spaces

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// What platform admins see of the spaces of the installation and do to them (docs/specification.md 3.37). A platform
// admin is a member of none of them through that: what they read comes from functions of the schema that return the
// listed columns and nothing else, and what they change goes in as the system.

const (
	// MaxSuspensionReasonLength is how many characters the reason of a suspension takes.
	MaxSuspensionReasonLength = 500
	// maxPlatformSearchLength is how long the text is that the list is searched for: no name is longer.
	maxPlatformSearchLength = validate.MaxNameLength
)

// platformCursor is the last space of a page: the list runs from the newest space down, by its ID.
type platformCursor struct {
	ID *uuid.UUID `json:"i"`
}

// administers refuses whoever is no platform admin, with the answer for something that does not exist. The guard of the
// API does so before (internal/api); no way in rests on that alone.
func administers(actor Actor) error {
	if !actor.PlatformAdmin || actor.AccountID == uuid.Nil {
		return apierror.NotFound()
	}
	return nil
}

// ListPlatformSpaces returns a page of all spaces, the newest first, for a platform admin.
func (s *Service) ListPlatformSpaces(ctx context.Context, actor Actor, query, cursor *string, limit *int) (openapi.PlatformSpaceList, error) {
	var list openapi.PlatformSpaceList
	if err := administers(actor); err != nil {
		return list, err
	}
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	var position platformCursor
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	search := ""
	if query != nil {
		fields := &validate.Fields{}
		search = fields.Line("query", *query, 0, maxPlatformSearchLength)
		if err := fields.Err(); err != nil {
			return list, err
		}
	}
	err = s.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		list = openapi.PlatformSpaceList{Items: []openapi.PlatformSpace{}}
		rows, err := queries.ListPlatformSpaces(ctx, dbgen.ListPlatformSpacesParams{
			Search: search, BeforeID: position.ID, UploadingSince: chat.UploadingSince(s.now()), MaxRows: int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list spaces of the installation: %w", err)
		}
		rows, more := page.Next(rows, size)
		for _, row := range rows {
			list.Items = append(list.Items, platformSpaceView(row))
		}
		if more {
			list.NextCursor, err = page.Encode(platformCursor{ID: &rows[len(rows)-1].SpaceID})
		}
		return err
	})
	return list, err
}

// GetPlatformSpace returns a space with its owners for a platform admin. It says who somebody is, so it is recorded.
func (s *Service) GetPlatformSpace(ctx context.Context, actor Actor, spaceID uuid.UUID) (openapi.PlatformSpaceDetail, error) {
	var detail openapi.PlatformSpaceDetail
	if err := administers(actor); err != nil {
		return detail, err
	}
	err := s.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		var err error
		if detail, err = s.platformSpace(ctx, queries, spaceID); err != nil {
			return err
		}
		return recordOnSpace(ctx, queries, actor, audit.PlatformSpaceViewed, spaceID, nil)
	})
	return detail, err
}

// platformSpace reads what a platform admin sees of one space.
func (s *Service) platformSpace(ctx context.Context, queries *dbgen.Queries, spaceID uuid.UUID) (openapi.PlatformSpaceDetail, error) {
	detail := openapi.PlatformSpaceDetail{Owners: []openapi.PlatformSpaceOwner{}}
	rows, err := queries.ListPlatformSpaces(ctx, dbgen.ListPlatformSpacesParams{
		Wanted: &spaceID, UploadingSince: chat.UploadingSince(s.now()), MaxRows: 1,
	})
	if err != nil {
		return detail, fmt.Errorf("load space of the installation: %w", err)
	}
	if len(rows) == 0 {
		return detail, apierror.NotFound()
	}
	detail.Space = platformSpaceView(rows[0])
	owners, err := queries.ListPlatformSpaceOwners(ctx, spaceID)
	if err != nil {
		return detail, fmt.Errorf("list owners of a space of the installation: %w", err)
	}
	for _, owner := range owners {
		detail.Owners = append(detail.Owners, openapi.PlatformSpaceOwner{Name: owner.Name, Email: owner.Email})
	}
	return detail, nil
}

// known returns a time the schema gave, nil for the epoch, which stands for none (internal/db/queries/platform.sql).
func known(at time.Time) *time.Time {
	if at.Unix() == 0 {
		return nil
	}
	return &at
}

func platformSpaceView(row dbgen.ListPlatformSpacesRow) openapi.PlatformSpace {
	view := openapi.PlatformSpace{
		Id: row.SpaceID, Name: row.Name, Slug: row.Slug, Plan: row.Plan, CreatedAt: row.CreatedAt,
		Members: int(row.Members), Guests: int(row.Guests), StorageUsed: row.StorageUsed, LastMessageAt: known(row.LastMessageAt),
	}
	if at := known(row.SuspendedAt); at != nil {
		view.Suspension = &openapi.SpaceSuspension{SuspendedAt: *at, Reason: &row.SuspensionReason}
	}
	if at := known(row.DeletedAt); at != nil {
		view.Deletion = &openapi.SpaceDeletion{DeletedAt: *at, PurgeAt: row.PurgeAt, PurgeStartedAt: known(row.PurgeStartedAt)}
	}
	return view
}

func recordOnSpace(ctx context.Context, queries *dbgen.Queries, actor Actor, action string, spaceID uuid.UUID, data map[string]any) error {
	return audit.RecordPlatform(ctx, queries, audit.PlatformEvent{
		Action: action, Actor: actor.AccountID, TargetType: audit.TargetSpace, Target: spaceID, Data: data,
	})
}

// recordByOperator writes into the log of the space what a platform admin did to it, without who it was.
func recordByOperator(ctx context.Context, scope *tenant.Scope, action string) error {
	return audit.Record(ctx, scope.Queries, scope.Space.ID, audit.Event{
		Action: action, TargetType: audit.TargetSpace, Target: scope.Space.ID, Data: audit.ByOperator,
	})
}

// changeAsPlatformAdmin runs change in the space, which it holds like every change to it (Scope.Lock), and returns how a
// platform admin sees the space afterwards. The answer names the owners: a change that finds nothing to do records that
// the space was looked at.
func (s *Service) changeAsPlatformAdmin(ctx context.Context, actor Actor, spaceID uuid.UUID, change func(scope *tenant.Scope) error) (openapi.PlatformSpaceDetail, error) {
	var detail openapi.PlatformSpaceDetail
	if err := administers(actor); err != nil {
		return detail, err
	}
	err := s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := change(scope); err != nil {
			return err
		}
		var err error
		detail, err = s.platformSpace(ctx, scope.Queries, spaceID)
		return err
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return detail, apierror.NotFound()
	}
	return detail, err
}

// Suspend closes a space to everybody but its owners, who read why. For one that is suspended already, it changes the
// reason.
func (s *Service) Suspend(ctx context.Context, actor Actor, spaceID uuid.UUID, body openapi.SpaceSuspensionRequest) (openapi.PlatformSpaceDetail, error) {
	if err := administers(actor); err != nil {
		return openapi.PlatformSpaceDetail{}, err
	}
	fields := &validate.Fields{}
	reason := fields.Text("reason", body.Reason, 1, MaxSuspensionReasonLength)
	if err := fields.Err(); err != nil {
		return openapi.PlatformSpaceDetail{}, err
	}
	return s.changeAsPlatformAdmin(ctx, actor, spaceID, func(scope *tenant.Scope) error {
		suspended := scope.Space.SuspendedAt != nil
		if suspended && scope.Space.SuspensionReason != nil && *scope.Space.SuspensionReason == reason {
			return recordOnSpace(ctx, scope.Queries, actor, audit.PlatformSpaceViewed, spaceID, nil)
		}
		space, err := scope.Queries.SetSpaceSuspension(ctx, dbgen.SetSpaceSuspensionParams{ID: spaceID, SuspendedAt: s.now(), Reason: reason})
		if err != nil {
			return fmt.Errorf("suspend space: %w", err)
		}
		scope.Space = space
		// The reason goes from the space with the suspension; the log is where it can still be read.
		if err := recordOnSpace(ctx, scope.Queries, actor, audit.PlatformSpaceSuspended, spaceID, map[string]any{"reason": reason}); err != nil {
			return err
		}
		if suspended {
			spaceChanged(scope.Outbox, spaceID)
			return nil
		}
		if err := recordByOperator(ctx, scope, audit.SpaceSuspended); err != nil {
			return err
		}
		// Whoever has the space open hears it there, before their connection drops the space. A bot has no account to be
		// told through: its connections end, and its tokens open no new one until the space is open again.
		spaceChanged(scope.Outbox, spaceID)
		tokens, err := scope.Queries.ListValidTokensOfSpace(ctx, spaceID)
		if err != nil {
			return fmt.Errorf("list tokens of suspended space: %w", err)
		}
		for _, tokenID := range tokens {
			tokenEnded(scope.Outbox, tokenID)
		}
		return s.tellMembers(ctx, scope)
	})
}

// Unsuspend opens a suspended space to its members again.
func (s *Service) Unsuspend(ctx context.Context, actor Actor, spaceID uuid.UUID) (openapi.PlatformSpaceDetail, error) {
	return s.changeAsPlatformAdmin(ctx, actor, spaceID, func(scope *tenant.Scope) error {
		if scope.Space.SuspendedAt == nil {
			return apierror.NotFound()
		}
		space, err := scope.Queries.ClearSpaceSuspension(ctx, spaceID)
		if err != nil {
			return fmt.Errorf("lift suspension of space: %w", err)
		}
		scope.Space = space
		if err := recordOnSpace(ctx, scope.Queries, actor, audit.PlatformSpaceUnsuspended, spaceID, nil); err != nil {
			return err
		}
		if err := recordByOperator(ctx, scope, audit.SpaceUnsuspended); err != nil {
			return err
		}
		return s.tellMembers(ctx, scope)
	})
}

// tellMembers has a job tell the account of every member that the space opened, closed or went, the way it does after a
// restore: with that, their connections look anew at what they listen to, and drop or take up the space before the
// browser loads it (docs/specification.md 5.8). An owner whose connection still follows a suspended space gets no other
// event when it opens: a browser that loaded the space on that one would miss what is written until its connection
// listens again.
func (s *Service) tellMembers(ctx context.Context, scope *tenant.Scope) error {
	if _, err := s.jobs.InsertTx(ctx, scope.Tx, RestoreNotifyArgs{SpaceID: scope.Space.ID}, nil); err != nil {
		return fmt.Errorf("queue notice to the members of a space: %w", err)
	}
	return nil
}

// DeleteAsPlatformAdmin starts the deletion an owner starts with Delete, with the same grace period, and tells the
// owners. For a space that is deleted already, it changes nothing.
func (s *Service) DeleteAsPlatformAdmin(ctx context.Context, actor Actor, spaceID uuid.UUID, body openapi.SpaceDeletionRequest) (openapi.PlatformSpaceDetail, error) {
	return s.changeAsPlatformAdmin(ctx, actor, spaceID, func(scope *tenant.Scope) error {
		if body.Slug != scope.Space.Slug {
			return apierror.InvalidFields([]apierror.FieldError{{Field: "slug", Code: apierror.FieldInvalid}})
		}
		if scope.Space.DeletedAt != nil {
			return recordOnSpace(ctx, scope.Queries, actor, audit.PlatformSpaceViewed, spaceID, nil)
		}
		if _, err := s.beginDeletion(ctx, scope, audit.ByOperator); err != nil {
			return err
		}
		if err := recordOnSpace(ctx, scope.Queries, actor, audit.PlatformSpaceDeleted, spaceID, nil); err != nil {
			return err
		}
		// The owners do not learn who it was, nor in which language that person reads.
		return s.queueOwnerNotices(ctx, scope, OwnerNoticeArgs{Notice: NoticeSpaceDeletedByOperator}, nil)
	})
}

const (
	// PlatformAuditCleanupInterval is how often worker removes old entries of the log of the platform admins.
	PlatformAuditCleanupInterval = 24 * time.Hour
	// platformAuditRetention is how long such an entry stays (docs/specification.md 3.37).
	platformAuditRetention      = 400 * day
	platformAuditCleanupBatch   = 1000
	maxPlatformAuditBatches     = 100
	platformAuditCleanupTimeout = 5 * time.Minute
)

// PlatformAuditCleanupArgs removes the entries of the log of the platform admins that are too old to keep. The job is
// periodic and carries nothing.
type PlatformAuditCleanupArgs struct{}

func (PlatformAuditCleanupArgs) Kind() string { return "platform_audit_cleanup" }

func (PlatformAuditCleanupArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: queue.Maintenance}
}

type PlatformAuditCleanupWorker struct {
	river.WorkerDefaults[PlatformAuditCleanupArgs]
	tenants *tenant.Tenants
	now     func() time.Time
}

func NewPlatformAuditCleanupWorker(tenants *tenant.Tenants) *PlatformAuditCleanupWorker {
	return &PlatformAuditCleanupWorker{tenants: tenants, now: time.Now}
}

func (w *PlatformAuditCleanupWorker) Timeout(*river.Job[PlatformAuditCleanupArgs]) time.Duration {
	return platformAuditCleanupTimeout
}

func (w *PlatformAuditCleanupWorker) Work(ctx context.Context, _ *river.Job[PlatformAuditCleanupArgs]) error {
	createdBefore := w.now().Add(-platformAuditRetention)
	total := 0
	for range maxPlatformAuditBatches {
		var removed int32
		// The application may only add to the log: the schema removes what is old through a function of its own.
		err := w.tenants.Unbound(ctx, func(tx pgx.Tx, queries *dbgen.Queries) error {
			if err := db.AllowLonger(ctx, tx, platformAuditCleanupTimeout); err != nil {
				return err
			}
			var err error
			removed, err = queries.RemoveOldPlatformAuditEvents(ctx, dbgen.RemoveOldPlatformAuditEventsParams{
				CreatedBefore: createdBefore, MaxRows: platformAuditCleanupBatch,
			})
			return err
		})
		if err != nil {
			return fmt.Errorf("remove old entries of the platform log: %w", err)
		}
		total += int(removed)
		if removed < platformAuditCleanupBatch {
			break
		}
	}
	if total > 0 {
		slog.InfoContext(ctx, "old entries of the platform log removed", "count", total)
	}
	return nil
}
