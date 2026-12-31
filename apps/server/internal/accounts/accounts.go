// Package accounts holds the profile of an account: what the application knows about a person across
// spaces, through which channels they want to be notified, and which of their browsers take Web Push.
// Address, password and second factors belong to the sign-in (internal/auth, docs/specification.md 5.3).
package accounts

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/push"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

type Service struct {
	pool    *pgxpool.Pool
	queries *dbgen.Queries
	// tenants runs what changes how the account appears in its spaces, and tells them after the commit.
	tenants *tenant.Tenants
	push    *push.Sender
	// spaceCreation says who may create spaces, which the profile tells the web client.
	spaceCreation installation.SpaceCreation
	// jobs takes what a new name or picture asks of the spaces the account shares conversations with, and the e-mails
	// that waited for the end of a quiet time.
	jobs Jobs
	now  func() time.Time
}

// Jobs is the part of the job client the service needs.
type Jobs interface {
	InsertManyTx(ctx context.Context, tx pgx.Tx, params []river.InsertManyParams) ([]*rivertype.JobInsertResult, error)
}

// NewService builds the service. pushSender says whether the environment offers Web Push and which
// addresses of browsers it takes.
func NewService(pool *pgxpool.Pool, tenants *tenant.Tenants, pushSender *push.Sender, spaceCreation installation.SpaceCreation, jobs Jobs) *Service {
	return &Service{pool: pool, queries: dbgen.New(pool), tenants: tenants, push: pushSender, spaceCreation: spaceCreation, jobs: jobs, now: time.Now}
}

// maxAnnouncedSpaces bounds in how many spaces a new name or picture is announced. The limit of spaces per
// account keeps the number far below it; realtime reads the same list with the same bound.
const maxAnnouncedSpaces = 1000

// announce tells every space in which the account is an active member that its name or picture has
// changed: the browsers there load the member once and show the new one wherever they show it
// (docs/specification.md 5.8). The events go out after the commit of the transaction. The spaces the account
// shares conversations with see it through the copies (3.27): a job per space looks for them, since this
// transaction sees no space.
func (s *Service) announce(ctx context.Context, work *tenant.Account) error {
	memberships, err := work.Queries.ListOwnMemberships(ctx, maxAnnouncedSpaces)
	if err != nil {
		return fmt.Errorf("list memberships of account: %w", err)
	}
	shown := make([]river.InsertManyParams, 0, len(memberships))
	for _, membership := range memberships {
		work.Outbox.Emit(events.ToSpace(membership.SpaceID), openapi.MemberUpdatedEvent{
			Type: openapi.MemberUpdated, SpaceId: membership.SpaceID, MemberId: membership.ID,
		})
		shown = append(shown, river.InsertManyParams{Args: chat.SharedMemberShownArgs{SpaceID: membership.SpaceID, MemberID: membership.ID}})
	}
	if len(shown) == 0 || s.jobs == nil {
		return nil
	}
	if _, err := s.jobs.InsertManyTx(ctx, work.Tx, shown); err != nil {
		return fmt.Errorf("queue copies of the new name: %w", err)
	}
	return nil
}

// showSeenChanged follows the switch that decides whether the person shows and sees who has seen a direct message
// (docs/specification.md 3.13): every answer obeys it from the commit on. The person's own pages reload their
// conversations; per space, a job deletes what was stored and tells the others.
func (s *Service) showSeenChanged(ctx context.Context, work *tenant.Account) error {
	memberships, err := work.Queries.ListAllOwnMemberships(ctx)
	if err != nil {
		return fmt.Errorf("list memberships of account: %w", err)
	}
	jobs := make([]river.InsertManyParams, 0, len(memberships))
	for _, membership := range memberships {
		work.Outbox.Emit(events.ToMember(membership.SpaceID, membership.ID), openapi.ConversationsChangedEvent{
			Type: openapi.ConversationsChanged, SpaceId: membership.SpaceID,
		})
		// Also in the spaces they have left: what they had seen there is stored as well.
		jobs = append(jobs, river.InsertManyParams{Args: chat.SeenForgetArgs{SpaceID: membership.SpaceID, MemberID: &membership.ID}})
	}
	if len(jobs) == 0 || s.jobs == nil {
		return nil
	}
	if _, err := s.jobs.InsertManyTx(ctx, work.Tx, jobs); err != nil {
		return fmt.Errorf("queue deletion of what was seen: %w", err)
	}
	return nil
}

// Caller is whose profile it is: the account of a session, and whether the session belongs to a platform
// admin.
type Caller struct {
	AccountID     uuid.UUID
	PlatformAdmin bool
}

// view returns the profile as the caller sees it. Whether they may create spaces depends on their session,
// so every answer with the profile says it, not only the first.
func (s *Service) view(caller Caller, row dbgen.GetAccountRow) openapi.Account {
	view := accountView(row, s.now())
	mayCreate := s.spaceCreation.Allows(caller.PlatformAdmin)
	view.CanCreateSpaces = &mayCreate
	return view
}

func accountView(row dbgen.GetAccountRow, now time.Time) openapi.Account {
	skinTone := openapi.EmojiSkinTone(row.EmojiSkinTone)
	scheme := openapi.ColorScheme(row.ColorScheme)
	hours := row.Quiet.Working().API()
	quietTime := row.Quiet.At(now, row.TimeZone).API()
	pausedBy := row.Quiet.PausedBy(now)
	view := openapi.Account{
		Id:     row.ID,
		Etag:   etag.Of(row.Version),
		Email:  row.Email,
		Name:   row.Name,
		Locale: openapi.Locale(row.Locale),
		Notifications: openapi.NotificationChannels{
			Browser: row.NotifyBrowser, Push: row.NotifyPush, Email: row.NotifyEmail, Sound: &row.NotifySound,
		},
		EmojiSkinTone:    &skinTone,
		ColorScheme:      &scheme,
		TimeZoneChosen:   &row.TimeZoneChosen,
		ShowLocalTime:    &row.ShowLocalTime,
		ShowSeen:         &row.ShowSeen,
		WorkingHours:     &hours,
		QuietTime:        &quietTime,
		PausedByStatusOf: &pausedBy,
		CreatedAt:        row.CreatedAt,
	}
	if row.TimeZone != "" {
		view.TimeZone = &row.TimeZone
	}
	if row.Quiet.Paused(now) {
		view.PausedUntil = row.Quiet.PausedUntil
	}
	if row.AvatarID != nil {
		address := urls.AccountAvatar(row.AvatarID.String())
		view.AvatarUrl = &address
	}
	return view
}

func (s *Service) load(ctx context.Context, accountID uuid.UUID) (dbgen.GetAccountRow, error) {
	row, err := s.queries.GetAccount(ctx, accountID)
	if errors.Is(err, pgx.ErrNoRows) {
		// The session outlived its account.
		return dbgen.GetAccountRow{}, apierror.Unauthenticated()
	}
	if err != nil {
		return dbgen.GetAccountRow{}, fmt.Errorf("load account: %w", err)
	}
	return row, nil
}

// Get returns the profile of the account.
func (s *Service) Get(ctx context.Context, caller Caller) (openapi.Account, error) {
	row, err := s.load(ctx, caller.AccountID)
	if err != nil {
		return openapi.Account{}, err
	}
	return s.view(caller, row), nil
}

// Update changes name, language, notification channels, sound, the skin tone for emoji, the color scheme, the time
// zone, whether others see the local time, whether direct messages show what was seen, and the quiet times of the profile,
// based on the state the caller has read.
func (s *Service) Update(ctx context.Context, caller Caller, ifMatch *string, body openapi.AccountUpdate) (openapi.Account, error) {
	fields := &validate.Fields{}
	update := dbgen.UpdateAccountProfileParams{ID: caller.AccountID}
	if body.Name != nil {
		name := fields.Line("name", *body.Name, 1, validate.MaxNameLength)
		update.Name = &name
	}
	if body.Locale != nil {
		setting := string(*body.Locale)
		if !locale.IsSetting(setting) {
			fields.Add("locale", apierror.FieldInvalid)
		}
		update.Locale = &setting
	}
	if body.Notifications != nil {
		update.NotifyBrowser = body.Notifications.Browser
		update.NotifyPush = body.Notifications.Push
		update.NotifyEmail = body.Notifications.Email
		update.NotifySound = body.Notifications.Sound
	}
	if body.EmojiSkinTone != nil {
		if !body.EmojiSkinTone.Valid() {
			fields.Add("emojiSkinTone", apierror.FieldInvalid)
		}
		skinTone := string(*body.EmojiSkinTone)
		update.EmojiSkinTone = &skinTone
	}
	if body.ColorScheme != nil {
		if !body.ColorScheme.Valid() {
			fields.Add("colorScheme", apierror.FieldInvalid)
		}
		scheme := string(*body.ColorScheme)
		update.ColorScheme = &scheme
	}
	update.ShowLocalTime = body.ShowLocalTime
	update.ShowSeen = body.ShowSeen
	now := s.now()
	checkQuiet(fields, body, now)
	if err := fields.Err(); err != nil {
		return openapi.Account{}, err
	}
	version, err := etag.Version(ifMatch)
	if err != nil {
		return openapi.Account{}, err
	}
	update.Version = version

	current, err := s.load(ctx, caller.AccountID)
	if err != nil {
		return openapi.Account{}, err
	}
	if current.Version != version {
		return openapi.Account{}, apierror.PreconditionFailed()
	}
	after, err := quietAfter(current, body, now)
	if err != nil {
		return openapi.Account{}, err
	}
	quietChanged, err := after.changes(current, &update)
	if err != nil {
		return openapi.Account{}, err
	}
	same := func(wanted *bool, is bool) bool { return wanted == nil || *wanted == is }
	if !quietChanged && (update.Name == nil || *update.Name == current.Name) && (update.Locale == nil || *update.Locale == current.Locale) &&
		(update.EmojiSkinTone == nil || *update.EmojiSkinTone == current.EmojiSkinTone) &&
		(update.ColorScheme == nil || *update.ColorScheme == current.ColorScheme) &&
		same(update.NotifyBrowser, current.NotifyBrowser) && same(update.NotifyPush, current.NotifyPush) && same(update.NotifyEmail, current.NotifyEmail) &&
		same(update.NotifySound, current.NotifySound) && same(update.ShowLocalTime, current.ShowLocalTime) &&
		same(update.ShowSeen, current.ShowSeen) {
		return s.view(caller, current), nil
	}
	var row dbgen.UpdateAccountProfileRow
	err = s.tenants.AsAccount(ctx, caller.AccountID, func(work *tenant.Account) error {
		var err error
		// The version is part of the condition again: another tab may have saved since the read above, so a
		// row that comes back was what current says before.
		row, err = work.Queries.UpdateAccountProfile(ctx, update)
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.PreconditionFailed()
		}
		if err != nil {
			return fmt.Errorf("update account: %w", err)
		}
		// Language, notification channels and the color scheme are nobody else's business; whether they see the local
		// time the others learn when they open the profile card, which loads the member (docs/specification.md 3.3).
		if row.Name != current.Name {
			if err := s.announce(ctx, work); err != nil {
				return err
			}
		}
		if row.ShowSeen != current.ShowSeen {
			if err := s.showSeenChanged(ctx, work); err != nil {
				return err
			}
		}
		if !quietChanged {
			return nil
		}
		before := quietSettings{timeZone: current.TimeZone, chosen: current.TimeZoneChosen, rules: current.Quiet}
		return announceQuiet(ctx, work, s.jobs, current.ID, before, after, now)
	})
	if err != nil {
		return openapi.Account{}, err
	}
	return s.view(caller, dbgen.GetAccountRow(row)), nil
}
