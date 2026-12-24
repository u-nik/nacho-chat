package auth

import (
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
)

// Who may confirm the link that a sign-in through a provider sent (docs/specification.md 5.3): whoever holds the link
// alone links nothing to an account. Somebody else may have begun the sign-in with the address of the account, and the
// link would then let them in. So it works in the browser that began the sign-in, which a cookie of its own names, and
// elsewhere only for somebody who is signed in to the account; an account that would only be created is not created
// elsewhere.

// LinkBrowserCookie names the browser that began a sign-in through a provider, as a random value whose hash the link
// keeps. It lives as long as the link.
const LinkBrowserCookie = "__Host-nacho-identity"

// ErrLinkOtherBrowser means the link was opened in another browser than the one that began the sign-in, where nobody
// is signed in to its account.
var ErrLinkOtherBrowser = errors.New("auth: the link belongs to a sign-in of another browser")

// LinkVisitor is the browser a link was opened in: the value of its LinkBrowserCookie, and the account and session it
// is signed in with, if it is.
type LinkVisitor struct {
	Browser          string
	Account, Session uuid.UUID
}

// LinkStep is what the page of a link can do in the browser it was opened in.
type LinkStep string

const (
	// LinkConfirm: confirm it.
	LinkConfirm LinkStep = "confirm"
	// LinkSignIn: sign in to the account of the link first.
	LinkSignIn LinkStep = "sign_in"
	// LinkOtherBrowser: nothing; the link creates an account only in the browser that began the sign-in.
	LinkOtherBrowser LinkStep = "other_browser"
)

// IdentityLink is what the page of a link says about it before anybody confirms it.
type IdentityLink struct {
	// Provider is the provider's ID, Identity what it calls the identity (claimedIdentity).
	Provider, Identity string
	// Email is the address of the account the identity will be linked to; Existing says whether that account is there
	// or will be created.
	Email    string
	Existing bool
	// Here: the sign-in began in this browser.
	Here bool
	Step LinkStep
	// SignedIn: this browser is signed in to the account of the link.
	SignedIn bool
	// For LinkSignIn: how the account signs in, and the address of another account this browser is signed in to.
	Password   bool
	Providers  []string
	SignedInAs string
}

// linkBrowser is the value that names the browser of r. One it holds already stays: a further sign-in, whose email the
// limit may keep back, leaves the links sent before to this browser.
func linkBrowser(r *http.Request) string {
	if cookie, err := r.Cookie(LinkBrowserCookie); err == nil {
		if _, ok := secret.HashToken(cookie.Value); ok {
			return cookie.Value
		}
	}
	browser, _ := secret.NewToken()
	return browser
}

// began reports whether the sign-in of link began in the browser of the visitor. A link of the release before names no
// browser: nobody began it.
func (v LinkVisitor) began(link dbgen.GetIdentityLinkRow) bool {
	hash, ok := secret.HashToken(v.Browser)
	return ok && subtle.ConstantTimeCompare(hash, link.BrowserHash) == 1
}

func (v LinkVisitor) step(link dbgen.GetIdentityLinkRow) LinkStep {
	switch {
	case v.began(link):
		return LinkConfirm
	case link.AccountID == nil:
		return LinkOtherBrowser
	case v.Account == *link.AccountID:
		return LinkConfirm
	}
	return LinkSignIn
}

// identityLink returns the link of a secret and its provider, or ErrLinkInvalid: unknown, used, expired, meant for
// something else, or of a provider the installation no longer has.
func (b *BuiltIn) identityLink(ctx context.Context, queries *dbgen.Queries, hash []byte) (dbgen.GetIdentityLinkRow, *Provider, error) {
	link, err := queries.GetIdentityLink(ctx, hash)
	if errors.Is(err, pgx.ErrNoRows) {
		return link, nil, ErrLinkInvalid
	}
	if err != nil {
		return link, nil, fmt.Errorf("look up link: %w", err)
	}
	provider, ok := b.providers.Get(link.Provider)
	if !ok {
		return link, nil, ErrLinkInvalid
	}
	return link, provider, nil
}

// passesOver reports whether linking an identity to the account through an email would pass over its one-time codes.
// Where people sign in with no password, the codes guard nothing.
func (b *BuiltIn) passesOver(ctx context.Context, queries *dbgen.Queries, accountID uuid.UUID) (bool, error) {
	if !b.PasswordSignIn() {
		return false, nil
	}
	guarded, err := queries.AccountHasOneTimeCodes(ctx, accountID)
	if err != nil {
		return false, fmt.Errorf("look up one-time codes: %w", err)
	}
	return guarded, nil
}

// LookUpIdentity says what a link stands for and what the visitor's browser can do with it; it changes nothing.
func (b *BuiltIn) LookUpIdentity(ctx context.Context, token string, visitor LinkVisitor) (IdentityLink, error) {
	hash, ok := secret.HashToken(token)
	if !ok {
		return IdentityLink{}, ErrLinkInvalid
	}
	link, provider, err := b.identityLink(ctx, b.queries, hash)
	if err != nil {
		return IdentityLink{}, err
	}
	result := IdentityLink{Provider: provider.ID, Identity: link.Identity, Email: link.Email, Here: visitor.began(link), Step: visitor.step(link)}
	if link.AccountID == nil {
		return result, nil
	}
	accountID := *link.AccountID
	result.Existing, result.SignedIn = true, visitor.Account == accountID
	if result.Email, err = b.queries.GetAccountEmail(ctx, accountID); errors.Is(err, pgx.ErrNoRows) {
		// Its deletion has begun.
		return IdentityLink{}, ErrLinkInvalid
	} else if err != nil {
		return IdentityLink{}, fmt.Errorf("load account: %w", err)
	}
	if passes, err := b.passesOver(ctx, b.queries, accountID); err != nil {
		return IdentityLink{}, err
	} else if passes {
		return IdentityLink{}, ErrLinkInvalid
	}
	identities, err := b.queries.ListAccountIdentities(ctx, accountID)
	if err != nil {
		return IdentityLink{}, fmt.Errorf("list identities: %w", err)
	}
	for _, identity := range identities {
		if identity.Provider == provider.ID && identity.Subject != link.Subject {
			// The account has another identity of the provider: nobody has to sign in to hear that at the end.
			return IdentityLink{}, ErrLinkInvalid
		}
		if _, configured := b.providers.Get(identity.Provider); configured {
			result.Providers = append(result.Providers, identity.Provider)
		}
	}
	if result.Step != LinkSignIn {
		result.Providers = nil
		return result, nil
	}
	ways, err := b.queries.GetWaysIn(ctx, accountID)
	if err != nil {
		return IdentityLink{}, fmt.Errorf("look up password: %w", err)
	}
	result.Password = ways.HasPassword && b.PasswordSignIn()
	if visitor.Account != uuid.Nil {
		result.SignedInAs, err = b.queries.GetAccountEmail(ctx, visitor.Account)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return IdentityLink{}, fmt.Errorf("load account of the session: %w", err)
		}
	}
	return result, nil
}

// RejectIdentity makes a link invalid for somebody who did not begin its sign-in, and reports whether pending, the
// browser's PendingIdentityCookie, holds the same identity: it must go too, or the next sign-in with the password there
// would link what was turned down. ErrLinkInvalid if the link is invalid already: it may have been used, and then the
// identity is linked.
func (b *BuiltIn) RejectIdentity(ctx context.Context, token, pending string) (waits bool, err error) {
	hash, ok := secret.HashToken(token)
	if !ok {
		return false, ErrLinkInvalid
	}
	err = db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		queries := b.queries.WithTx(tx)
		link, err := queries.GetIdentityLink(ctx, hash)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrLinkInvalid
		}
		if err != nil {
			return fmt.Errorf("look up link: %w", err)
		}
		waiting, ok := b.openPending(pending)
		waits = ok && link.AccountID != nil && waiting.Account == *link.AccountID && waiting.Provider == link.Provider && waiting.Subject == link.Subject
		return takeIdentityLink(ctx, queries, link.AccountID, hash)
	})
	return waits && err == nil, err
}

// takeIdentityLink uses a link up, under the lock of the links of its account where it has one.
func takeIdentityLink(ctx context.Context, queries *dbgen.Queries, accountID *uuid.UUID, hash []byte) error {
	if accountID != nil {
		if err := queries.LockAccountLinks(ctx, *accountID); err != nil {
			return fmt.Errorf("lock links: %w", err)
		}
	}
	if _, err := queries.TakeEmailLink(ctx, hash); errors.Is(err, pgx.ErrNoRows) {
		return ErrLinkInvalid
	} else if err != nil {
		return fmt.Errorf("take link: %w", err)
	}
	return nil
}
