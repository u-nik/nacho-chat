package auth

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// A script or a service acts as a bot of one space with one of the bot's tokens, sent as
// `Authorization: Bearer nacho_bot_…` (docs/specification.md 3.22, 5.3). The database keeps only the hash of
// a token; nothing here ever writes a token to a log.

// ErrNoToken means the token a request presents does not count: it is malformed, unknown, expired or
// revoked, or its bot was removed or its space deleted.
var ErrNoToken = errors.New("auth: no valid token")

// Token is a bot's token that authenticated a request.
type Token struct {
	ID uuid.UUID
	// SpaceID is the space of the bot, the only one the token reaches.
	SpaceID uuid.UUID
	// MemberID is the bot, a member of SpaceID.
	MemberID uuid.UUID
	Scopes   []string
	// LastUsedAt is the hour of the last use as the lookup found it; nil for a token never used.
	LastUsedAt *time.Time
}

// Allows reports whether the token was given the scope.
func (t Token) Allows(scope string) bool {
	return slices.Contains(t.Scopes, scope)
}

// bearer is the scheme in the header Authorization that names a token; RFC 9110 compares it without regard to
// case.
const bearer = "bearer"

// PresentedToken returns the token of a bot or of a connected application the header Authorization of the request
// carries: the scheme Bearer and a value with the prefix of such a token. present is false without one. Such a value
// counts as a presented token even when the rest cannot be one, and so do several of them: that request is not one
// without credentials, and which of them it acts with is not for the server to guess. Anything else in the header,
// such as the Basic or the Bearer that a proxy in front of the installation forwards, is no token and left
// alone, as before bots. Which kind a token is, whoever looks it up finds out: the API and /ws know only bots, the MCP
// endpoint only connected applications (docs/specification.md 5.3).
func PresentedToken(r *http.Request) (value string, present bool) {
	return bearerOf(r, func(value string) bool {
		return strings.HasPrefix(value, secret.BotTokenPrefix) || strings.HasPrefix(value, secret.ConnectionTokenPrefix)
	})
}

// BearerToken returns what the header Authorization of the request carries in the scheme Bearer, whatever it looks like:
// for the MCP endpoint, where nothing but a token gets in, and one that is none is refused as one. Several of them count
// as one that does not hold.
func BearerToken(r *http.Request) (value string, present bool) {
	return bearerOf(r, func(string) bool { return true })
}

func bearerOf(r *http.Request, counts func(value string) bool) (value string, present bool) {
	var found []string
	for _, header := range r.Header.Values("Authorization") {
		scheme, rest, _ := strings.Cut(header, " ")
		rest = strings.TrimSpace(rest)
		if strings.EqualFold(scheme, bearer) && counts(rest) {
			found = append(found, rest)
		}
	}
	switch len(found) {
	case 0:
		return "", false
	case 1:
		return found[0], true
	default:
		return "", true
	}
}

// HasSessionCookie reports whether the request carries a session cookie, whether or not it is valid.
func HasSessionCookie(r *http.Request) bool {
	_, err := r.Cookie(SessionCookie)
	return err == nil
}

// BotTokens finds the bot behind a token.
type BotTokens struct {
	tenants *tenant.Tenants
	now     func() time.Time
}

func NewBotTokens(tenants *tenant.Tenants) *BotTokens {
	return &BotTokens{tenants: tenants, now: time.Now}
}

// Lookup returns the token that value is, with its bot and its scopes. It writes nothing: realtime uses it
// as well.
func (t *BotTokens) Lookup(ctx context.Context, value string) (Token, error) {
	hash, ok := secret.HashBotToken(value)
	if !ok {
		return Token{}, ErrNoToken
	}
	var token Token
	err := t.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		row, err := queries.BotOfToken(ctx, hash)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNoToken
		}
		if err != nil {
			return fmt.Errorf("look up token: %w", err)
		}
		token = Token{ID: row.ID, SpaceID: row.SpaceID, MemberID: row.MemberID, Scopes: row.Scopes, LastUsedAt: row.LastUsedAt}
		return nil
	})
	return token, err
}

// Touch notes that the token was used in this hour, unless that is noted already: a busy bot writes its
// token at most once an hour (docs/specification.md 3.22).
func (t *BotTokens) Touch(ctx context.Context, token Token) error {
	hour := t.now().Truncate(time.Hour)
	if token.LastUsedAt != nil && !token.LastUsedAt.Before(hour) {
		return nil
	}
	return t.tenants.InSpace(ctx, tenant.Bot(token.MemberID), token.SpaceID, tenant.Live, func(scope *tenant.Scope) error {
		err := scope.Queries.TouchBotToken(ctx, dbgen.TouchBotTokenParams{SpaceID: token.SpaceID, ID: token.ID})
		if err != nil {
			return fmt.Errorf("note use of token: %w", err)
		}
		return nil
	})
}

// Active reports whether the token still counts: neither revoked nor expired, its bot still a member and its
// space not deleted. An error means the database did not answer.
func (t *BotTokens) Active(ctx context.Context, token Token) (bool, error) {
	var valid bool
	err := t.tenants.InSpace(ctx, tenant.Bot(token.MemberID), token.SpaceID, tenant.Live, func(scope *tenant.Scope) error {
		var err error
		valid, err = scope.Queries.BotTokenIsValid(ctx, dbgen.BotTokenIsValidParams{SpaceID: token.SpaceID, ID: token.ID})
		if err != nil {
			return fmt.Errorf("check token: %w", err)
		}
		return nil
	})
	var apiErr *apierror.Error
	if errors.As(err, &apiErr) && apiErr.Code == apierror.CodeNotFound {
		return false, nil
	}
	return valid, err
}
