// Package accounts holds the profile of an account: what the application knows about a person across
// spaces. Address, password and second factors live in Keycloak (docs/spezifikation.md 5.3).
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
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

const maxNameLength = 80

type Service struct {
	queries *dbgen.Queries
}

func NewService(pool *pgxpool.Pool) *Service {
	return &Service{queries: dbgen.New(pool)}
}

func accountView(row dbgen.GetAccountRow) openapi.Account {
	return openapi.Account{
		Id:        row.ID,
		Etag:      etag.Of(row.Version),
		Email:     row.Email,
		Name:      row.Name,
		Locale:    openapi.Locale(row.Locale),
		CreatedAt: row.CreatedAt,
	}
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

// Update changes name and language of the profile, based on the state the caller has read.
func (s *Service) Update(ctx context.Context, accountID uuid.UUID, ifMatch *string, body openapi.AccountUpdate) (openapi.Account, error) {
	fields := &validate.Fields{}
	update := dbgen.UpdateAccountProfileParams{ID: accountID}
	if body.Name != nil {
		name := fields.Line("name", *body.Name, 1, maxNameLength)
		update.Name = &name
	}
	if body.Locale != nil {
		if !body.Locale.Valid() {
			fields.Add("locale", apierror.FieldInvalid)
		}
		locale := string(*body.Locale)
		update.Locale = &locale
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
	if (update.Name == nil || *update.Name == current.Name) && (update.Locale == nil || *update.Locale == current.Locale) {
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
