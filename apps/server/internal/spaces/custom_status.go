package spaces

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/accounts"
	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/customstatus"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// The status a member gives themselves in a space (docs/specification.md 3.13): an emoji, a text and an end. When it is
// shown, internal/customstatus says; here is what the member changes, and the job that clears it at its end.

// givenStatus is a status as a request asks for it.
type givenStatus struct {
	emoji string
	// emojiID is the emoji of the space that takes the place of emoji; nil without one.
	emojiID *uuid.UUID
	text    string
	until   *time.Time
	// pause: the notifications of the account are paused until then.
	pause bool
}

// checkCustomStatus checks a status as far as that needs nothing of the space. The text comes from a stranger for
// everybody else: one line by the rules of a name, and no token that a message would read as a mention.
func checkCustomStatus(body openapi.CustomStatusUpdate, now time.Time) (givenStatus, error) {
	fields := &validate.Fields{}
	given := givenStatus{emoji: customstatus.DefaultEmoji}
	if body.Text != nil {
		given.text = fields.Line("text", *body.Text, 0, customstatus.MaxLength)
		if chat.HasToken(given.text) {
			fields.Add("text", apierror.FieldInvalid)
		}
	}
	switch emoji := body.Emoji; {
	case emoji == nil || *emoji == "":
		if given.text == "" {
			fields.Add("text", apierror.FieldRequired)
		}
	case validate.IsEmoji(*emoji):
		given.emoji = *emoji
	default:
		id, ok := chat.CustomEmojiOf(*emoji)
		if !ok {
			fields.Add("emoji", apierror.FieldInvalid)
		}
		given.emojiID = &id
	}
	if body.ExpiresAt != nil {
		// PostgreSQL keeps microseconds, and so does the answer.
		until := body.ExpiresAt.UTC().Truncate(time.Microsecond)
		if !until.After(now) || until.After(now.AddDate(0, 0, customstatus.MaxDays)) {
			fields.Add("expiresAt", apierror.FieldInvalid)
		}
		given.until = &until
	}
	if given.pause = body.PauseNotifications != nil && *body.PauseNotifications; given.pause && given.until == nil {
		fields.Add("expiresAt", apierror.FieldRequired)
	}
	return given, fields.Err()
}

// SetCustomStatus gives the acting member a status in the space, in place of the one they had.
func (s *Service) SetCustomStatus(ctx context.Context, actor Actor, spaceID uuid.UUID, body openapi.CustomStatusUpdate) (openapi.Member, error) {
	given, err := checkCustomStatus(body, s.now())
	if err != nil {
		return openapi.Member{}, err
	}
	return s.changeCustomStatus(ctx, actor, spaceID, &given)
}

// ClearCustomStatus takes the status of the acting member away, and the pause it began. Without one nothing changes.
func (s *Service) ClearCustomStatus(ctx context.Context, actor Actor, spaceID uuid.UUID) (openapi.Member, error) {
	return s.changeCustomStatus(ctx, actor, spaceID, nil)
}

// changeCustomStatus sets the status of the acting member, none for nil. The account is locked first, for the pause that
// goes with a status, then the member, then come the jobs (AGENTS.md).
func (s *Service) changeCustomStatus(ctx context.Context, actor Actor, spaceID uuid.UUID, given *givenStatus) (openapi.Member, error) {
	var view openapi.Member
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		memberID := scope.Member.ID
		next := dbgen.SetCustomStatusParams{SpaceID: spaceID, ID: memberID}
		var pausedUntil *time.Time
		if given != nil {
			next.Emoji, next.EmojiID, next.Text, next.Until = given.emoji, given.emojiID, given.text, given.until
			if given.pause {
				pausedUntil = given.until
			}
		}
		pause, err := accounts.PauseWithStatus(ctx, scope, actor.AccountID, pausedUntil, s.now())
		if err != nil {
			return err
		}
		current, err := scope.Queries.LockCustomStatus(ctx, dbgen.LockCustomStatusParams{SpaceID: spaceID, ID: memberID})
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && current.Status != statusActive) {
			// Somebody took them out of the space while this waited.
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("lock status of member: %w", err)
		}
		if next.EmojiID != nil {
			live, err := scope.Queries.IsLiveCustomEmoji(ctx, dbgen.IsLiveCustomEmojiParams{SpaceID: spaceID, ID: *next.EmojiID})
			if err != nil {
				return fmt.Errorf("check emoji of status: %w", err)
			}
			if !live {
				return apierror.InvalidFields([]apierror.FieldError{{Field: "emoji", Code: apierror.FieldInvalid}})
			}
		}
		if !sameStatus(current, next) {
			if next.Job, err = s.replaceStatusJob(ctx, scope, current.CustomStatusJob, next.Until); err != nil {
				return err
			}
			if err := scope.Queries.SetCustomStatus(ctx, next); err != nil {
				return fmt.Errorf("set status of member: %w", err)
			}
			if err := showMember(ctx, scope, memberID, current.Role == string(authz.RoleGuest)); err != nil {
				return err
			}
		}
		if err := pause.Announce(ctx, scope, s.jobs); err != nil {
			return err
		}
		view, err = loadMember(ctx, scope.Queries, scope.Member, spaceID, memberID)
		return err
	})
	return view, err
}

func sameStatus(current dbgen.LockCustomStatusRow, next dbgen.SetCustomStatusParams) bool {
	sameID := (current.CustomStatusEmojiID == nil) == (next.EmojiID == nil) &&
		(next.EmojiID == nil || *current.CustomStatusEmojiID == *next.EmojiID)
	sameEnd := (current.CustomStatusUntil == nil) == (next.Until == nil) &&
		(next.Until == nil || current.CustomStatusUntil.Equal(*next.Until))
	return sameID && sameEnd && current.CustomStatusEmoji == next.Emoji && current.CustomStatusText == next.Text
}

// replaceStatusJob takes back the job that would have ended the status before and queues the one that ends the new
// status, if it has an end; the row names it. A job that is running right now stays: it waits for the row and then finds
// that it names another.
func (s *Service) replaceStatusJob(ctx context.Context, scope *tenant.Scope, before *int64, until *time.Time) (*int64, error) {
	if before != nil {
		_, err := s.jobs.JobDeleteTx(ctx, scope.Tx, *before)
		if err != nil && !errors.Is(err, rivertype.ErrNotFound) && !errors.Is(err, rivertype.ErrJobRunning) {
			return nil, fmt.Errorf("drop job of the status before: %w", err)
		}
	}
	if until == nil {
		return nil, nil
	}
	queued, err := s.jobs.InsertTx(ctx, scope.Tx, CustomStatusEndArgs{SpaceID: scope.Space.ID, MemberID: scope.Member.ID},
		&river.InsertOpts{ScheduledAt: *until})
	if err != nil {
		return nil, fmt.Errorf("queue end of status: %w", err)
	}
	return &queued.Job.ID, nil
}

// CustomStatusEndArgs clears the status of a member at its end. The member names the job that does it; any other does
// nothing.
type CustomStatusEndArgs struct {
	SpaceID  uuid.UUID `json:"spaceId"`
	MemberID uuid.UUID `json:"memberId"`
}

func (CustomStatusEndArgs) Kind() string { return "custom_status_end" }

type CustomStatusEndWorker struct {
	river.WorkerDefaults[CustomStatusEndArgs]
	tenants *tenant.Tenants
}

func NewCustomStatusEndWorker(tenants *tenant.Tenants) *CustomStatusEndWorker {
	return &CustomStatusEndWorker{tenants: tenants}
}

// Work clears the status and has the browsers show the member without it. Nobody has seen it since its end
// (internal/customstatus), so a late run harms nobody. A pause that the status began has ended with it.
func (w *CustomStatusEndWorker) Work(ctx context.Context, job *river.Job[CustomStatusEndArgs]) error {
	spaceID, memberID := job.Args.SpaceID, job.Args.MemberID
	err := w.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		current, err := scope.Queries.LockCustomStatus(ctx, dbgen.LockCustomStatusParams{SpaceID: spaceID, ID: memberID})
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && (current.CustomStatusJob == nil || *current.CustomStatusJob != job.ID)) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("lock status of member: %w", err)
		}
		if err := scope.Queries.SetCustomStatus(ctx, dbgen.SetCustomStatusParams{SpaceID: spaceID, ID: memberID}); err != nil {
			return fmt.Errorf("clear status of member: %w", err)
		}
		return showMember(ctx, scope, memberID, current.Role == string(authz.RoleGuest))
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}
