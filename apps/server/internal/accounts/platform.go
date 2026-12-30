package accounts

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// FindForPlatformAdmin says whether there is an account with an address, when it last signed in and in how many spaces
// it is, and nothing else (docs/specification.md 3.37); caller has to be a platform admin. The question is recorded
// with the account it found, never with the address.
func (s *Service) FindForPlatformAdmin(ctx context.Context, caller Caller, email string) (openapi.PlatformAccount, error) {
	var found openapi.PlatformAccount
	if !caller.PlatformAdmin {
		return found, apierror.NotFound()
	}
	fields := &validate.Fields{}
	address := fields.Email("email", email)
	if err := fields.Err(); err != nil {
		return found, err
	}
	err := s.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		found = openapi.PlatformAccount{}
		row, err := queries.GetPlatformAccount(ctx, address)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("look up account: %w", err)
		}
		if err == nil {
			found = openapi.PlatformAccount{Exists: true, Spaces: int(row.Spaces)}
			// The epoch stands for none (internal/db/queries/platform.sql).
			if row.LastSignedInAt.Unix() != 0 {
				found.LastSignedInAt = &row.LastSignedInAt
			}
		}
		return audit.RecordPlatform(ctx, queries, audit.PlatformEvent{
			Action: audit.PlatformAccountLookedUp, Actor: caller.AccountID, TargetType: audit.TargetAccount, Target: row.AccountID,
			Data: map[string]any{"found": found.Exists},
		})
	})
	return found, err
}
