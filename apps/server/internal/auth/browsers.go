package auth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
)

// The browsers an account is known in (docs/specification.md 5.3, "Known browsers"): whoever signs in with the
// password, or sets one, gets a cookie, and attempts from that browser count on a counter of its own, so that wrong
// passwords from elsewhere do not keep the owner of the account out. The cookie replaces no factor and opens nothing: it
// only says which counter an attempt counts on, and its counter locks as the account's does.

const (
	// BrowserCookie holds, sealed, the accounts known in this browser, each with the row of its counter.
	BrowserCookie = "__Host-nacho-browser"
	// browserLifetime is how long an account stays known in a browser after its last sign-in with the password there.
	browserLifetime = 90 * 24 * time.Hour
	// maxBrowserAccounts bounds the cookie, which goes with every request: the accounts signed in last stay.
	maxBrowserAccounts = 5
	purposeBrowser     = "known-browser"
)

// errNoAttempt means an attempt is refused before anything is checked: the counter it counts on is locked, or the
// account has no password, or there is no such account.
var errNoAttempt = errors.New("auth: no attempt at the moment")

// accountBrowser is an account known in a browser: which one, and the row that counts the browser's attempts.
type accountBrowser struct {
	Account uuid.UUID `json:"a"`
	Browser uuid.UUID `json:"b"`
}

type browserKey struct{}

// WithBrowser adds to ctx which accounts the browser of r says it is known to; the built-in sign-in checks that.
func WithBrowser(ctx context.Context, r *http.Request) context.Context {
	cookie, err := r.Cookie(BrowserCookie)
	if err != nil {
		return ctx
	}
	return context.WithValue(ctx, browserKey{}, cookie.Value)
}

// NewBrowserCookie returns the cookie for a value the built-in sign-in returned as Browser.
func NewBrowserCookie(value string) *http.Cookie {
	return &http.Cookie{
		Name:     BrowserCookie,
		Value:    value,
		Path:     "/",
		MaxAge:   int(browserLifetime.Seconds()),
		Secure:   true,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
	}
}

// browserAccounts returns the accounts the cookie of ctx names; none without a cookie, or for one that Nacho did not
// seal.
func (b *BuiltIn) browserAccounts(ctx context.Context) []accountBrowser {
	value, _ := ctx.Value(browserKey{}).(string)
	if value == "" {
		return nil
	}
	opened, ok := openSealed(b.box, purposeBrowser, value)
	var accounts []accountBrowser
	if !ok || !decodes(opened, &accounts) {
		return nil
	}
	return accounts
}

// attempt is one try with a password, a one-time code or a passkey, counted as a failure before it is checked, on the
// counter of the browser or on that of the account.
type attempt struct {
	account uuid.UUID
	// browser is the row that counts the attempt, uuid.Nil where the account's counter does.
	browser uuid.UUID
	// hash is the password to check against, changed when it was set.
	hash    string
	changed time.Time
	// counted is the count with this attempt.
	counted int32
}

// claimAttempt counts an attempt before it is checked, so that attempts at once cannot outrun the lockout: on the
// browser's counter where the account is known in the browser of ctx, whatever the account's says, otherwise on the
// account's. errNoAttempt if that counter is locked: a browser that locked itself out does not go on at the account's
// expense. A cookie that names other accounts makes no difference, not even in the number of queries, so that it tells
// nobody whether an address has an account.
func (b *BuiltIn) claimAttempt(ctx context.Context, queries *dbgen.Queries, accountID uuid.UUID) (attempt, error) {
	for _, known := range b.browserAccounts(ctx) {
		if known.Account != accountID {
			continue
		}
		row, err := queries.ClaimBrowserAttempt(ctx, dbgen.ClaimBrowserAttemptParams{ID: known.Browser, AccountID: accountID})
		if err == nil {
			return attempt{account: accountID, browser: known.Browser, hash: row.PasswordHash, changed: row.ChangedAt, counted: row.FailedAttempts}, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return attempt{}, fmt.Errorf("count attempt of the browser: %w", err)
		}
		locked, err := queries.BrowserIsKnown(ctx, dbgen.BrowserIsKnownParams{ID: known.Browser, AccountID: accountID})
		if err != nil {
			return attempt{}, fmt.Errorf("look up browser: %w", err)
		}
		if locked {
			return attempt{}, errNoAttempt
		}
	}
	row, err := queries.ClaimSignInAttempt(ctx, accountID)
	if errors.Is(err, pgx.ErrNoRows) {
		return attempt{}, errNoAttempt
	}
	if err != nil {
		return attempt{}, fmt.Errorf("count attempt: %w", err)
	}
	return attempt{account: accountID, hash: row.PasswordHash, changed: row.ChangedAt, counted: row.FailedAttempts}, nil
}

// release takes back only this attempt, with a lockout it set: the right password of an account with a second
// factor.
func (a attempt) release(ctx context.Context, queries *dbgen.Queries) error {
	var err error
	if a.browser != uuid.Nil {
		err = queries.ReleaseBrowserAttempt(ctx, dbgen.ReleaseBrowserAttemptParams{ID: a.browser, Counted: a.counted})
	} else {
		err = queries.ReleaseSignInAttempt(ctx, dbgen.ReleaseSignInAttemptParams{AccountID: a.account, Counted: a.counted})
	}
	if err != nil {
		return fmt.Errorf("release attempt: %w", err)
	}
	return nil
}

// succeeded starts the count over that the attempt counted on, and only that one: what the owner does in a browser the
// account is known in gives nobody elsewhere another ten attempts.
func (a attempt) succeeded(ctx context.Context, queries *dbgen.Queries) error {
	var err error
	if a.browser != uuid.Nil {
		err = queries.NoteBrowserAttemptSucceeded(ctx, a.browser)
	} else {
		err = queries.NoteSignedIn(ctx, a.account)
	}
	if err != nil {
		return fmt.Errorf("end the count: %w", err)
	}
	return nil
}

// rememberOnly makes the account known in the browser of ctx and in no other: the password is a new one, and the cookies
// from before it hold no more.
func (b *BuiltIn) rememberOnly(ctx context.Context, queries *dbgen.Queries, accountID uuid.UUID) (string, error) {
	if err := queries.DeleteAccountBrowsers(ctx, accountID); err != nil {
		return "", fmt.Errorf("forget browsers: %w", err)
	}
	return b.remember(ctx, queries, accountID)
}

// remember makes the account known in the browser of ctx and returns the new value of its cookie, with a row and a
// counter of its own: a cookie the browser had for the account before, or a copy of it that somebody else holds, holds
// no more. The count starts at nothing, so only what a password checked or set leads here, never a sign-in through a
// provider: whoever has only that would get ten guesses at the password with each. The transaction of queries holds the
// account already.
func (b *BuiltIn) remember(ctx context.Context, queries *dbgen.Queries, accountID uuid.UUID) (string, error) {
	id, err := uuid.NewV7()
	if err != nil {
		return "", err
	}
	err = queries.AddAccountBrowser(ctx, dbgen.AddAccountBrowserParams{ID: id, AccountID: accountID, ExpiresAt: b.now().Add(browserLifetime)})
	if err != nil {
		return "", fmt.Errorf("remember browser: %w", err)
	}
	accounts := []accountBrowser{{Account: accountID, Browser: id}}
	for _, known := range b.browserAccounts(ctx) {
		if known.Account == accountID {
			if err := queries.DeleteAccountBrowser(ctx, dbgen.DeleteAccountBrowserParams{ID: known.Browser, AccountID: accountID}); err != nil {
				return "", fmt.Errorf("replace browser: %w", err)
			}
			continue
		}
		if len(accounts) < maxBrowserAccounts {
			accounts = append(accounts, known)
		}
	}
	payload, err := json.Marshal(accounts)
	if err != nil {
		return "", err
	}
	return encodeSealed(b.box.Seal(purposeBrowser, payload)), nil
}
