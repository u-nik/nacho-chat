package auth

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
)

// Mailbox says where e-mail to an account goes now (docs/specification.md 5.3): to the address Keycloak holds for the
// person, once it is verified there; without Keycloak, to the account's own address. worker asks before every e-mail
// to an account, so an address the person changed at Keycloak counts even if they have not opened Nacho since. The
// copy in the database follows, as it does when api renews a token.
type Mailbox struct {
	directory Directory
	queries   *dbgen.Queries
}

func NewMailbox(directory Directory, queries *dbgen.Queries) *Mailbox {
	return &Mailbox{directory: directory, queries: queries}
}

// Address returns the address for an e-mail to the account; stored is the copy the caller has read. ok is
// false if no e-mail should go: Keycloak no longer knows the person, or knows no verified address. An
// error means Keycloak did not answer; the job tries again later.
func (m *Mailbox) Address(ctx context.Context, accountID uuid.UUID, keycloakID, stored string) (address string, ok bool, err error) {
	if m.directory == nil {
		// The installation signs people in itself: the address is the account's own (docs/specification.md 5.3).
		return stored, stored != "", nil
	}
	user, err := m.directory.User(ctx, keycloakID)
	if errors.Is(err, ErrUnknownUser) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	if user.Email == "" || !user.EmailVerified {
		return "", false, nil
	}
	if user.Email != stored {
		err := m.queries.ReleaseEmailOfOthers(ctx, dbgen.ReleaseEmailOfOthersParams{Email: user.Email, KeycloakID: keycloakID})
		if err != nil {
			return "", false, fmt.Errorf("release e-mail address: %w", err)
		}
		err = m.queries.UpdateAccountEmail(ctx, dbgen.UpdateAccountEmailParams{ID: accountID, Email: user.Email})
		if err != nil {
			return "", false, fmt.Errorf("store e-mail address: %w", err)
		}
	}
	return user.Email, true, nil
}
