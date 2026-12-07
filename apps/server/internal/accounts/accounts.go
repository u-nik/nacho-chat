// Package accounts holds the profile of an account: what the application knows about a person across
// spaces, through which channels they want to be notified, and which of their browsers take Web Push.
// Address, password and second factors live in Keycloak (docs/specification.md 5.3).
package accounts

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
	"github.com/u-nik/nacho-chat/apps/server/internal/push"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

type Service struct {
	pool    *pgxpool.Pool
	queries *dbgen.Queries
	push    *push.Sender
}

// NewService builds the service. pushSender says whether the environment offers Web Push and which
// addresses of browsers it takes.
func NewService(pool *pgxpool.Pool, pushSender *push.Sender) *Service {
	return &Service{pool: pool, queries: dbgen.New(pool), push: pushSender}
}

func accountView(row dbgen.GetAccountRow) openapi.Account {
	view := openapi.Account{
		Id:     row.ID,
		Etag:   etag.Of(row.Version),
		Email:  row.Email,
		Name:   row.Name,
		Locale: openapi.Locale(row.Locale),
		Notifications: openapi.NotificationChannels{
			Browser: row.NotifyBrowser, Push: row.NotifyPush, Email: row.NotifyEmail,
		},
		CreatedAt: row.CreatedAt,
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
func (s *Service) Get(ctx context.Context, accountID uuid.UUID) (openapi.Account, error) {
	row, err := s.load(ctx, accountID)
	if err != nil {
		return openapi.Account{}, err
	}
	return accountView(row), nil
}

// Update changes name, language and notification channels of the profile, based on the state the caller
// has read.
func (s *Service) Update(ctx context.Context, accountID uuid.UUID, ifMatch *string, body openapi.AccountUpdate) (openapi.Account, error) {
	fields := &validate.Fields{}
	update := dbgen.UpdateAccountProfileParams{ID: accountID}
	if body.Name != nil {
		name := fields.Line("name", *body.Name, 1, validate.MaxNameLength)
		update.Name = &name
	}
	if body.Locale != nil {
		if !body.Locale.Valid() {
			fields.Add("locale", apierror.FieldInvalid)
		}
		locale := string(*body.Locale)
		update.Locale = &locale
	}
	if body.Notifications != nil {
		update.NotifyBrowser = body.Notifications.Browser
		update.NotifyPush = body.Notifications.Push
		update.NotifyEmail = body.Notifications.Email
	}
	if err := fields.Err(); err != nil {
		return openapi.Account{}, err
	}
	version, err := etag.Version(ifMatch)
	if err != nil {
		return openapi.Account{}, err
	}
	update.Version = version

	current, err := s.load(ctx, accountID)
	if err != nil {
		return openapi.Account{}, err
	}
	if current.Version != version {
		return openapi.Account{}, apierror.PreconditionFailed()
	}
	same := func(wanted *bool, is bool) bool { return wanted == nil || *wanted == is }
	if (update.Name == nil || *update.Name == current.Name) && (update.Locale == nil || *update.Locale == current.Locale) &&
		same(update.NotifyBrowser, current.NotifyBrowser) && same(update.NotifyPush, current.NotifyPush) && same(update.NotifyEmail, current.NotifyEmail) {
		return accountView(current), nil
	}
	// The version is part of the condition again: another tab may have saved since the read above.
	row, err := s.queries.UpdateAccountProfile(ctx, update)
	if errors.Is(err, pgx.ErrNoRows) {
		return openapi.Account{}, apierror.PreconditionFailed()
	}
	if err != nil {
		return openapi.Account{}, fmt.Errorf("update account: %w", err)
	}
	return accountView(dbgen.GetAccountRow(row)), nil
}
