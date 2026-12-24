package auth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Signing in through identity providers of the built-in sign-in (docs/specification.md 5.3, phase 4). An identity
// (provider and subject) links to one account. A new address gets an account at once where the provider is trusted
// and has confirmed it, otherwise after the link sent to it; an address that has an account links the identity only
// after the link sent to it, or after signing in with the account's password in the same browser. An account with a
// second factor gets no such link: its email alone must not pass over it. Who may confirm the link is in
// identity_links.go.

const (
	// LinkIdentity is the purpose of the link that links an identity of a provider to an account, or creates the
	// account for it.
	LinkIdentity = "link_identity"
	// PendingIdentityCookie holds, sealed, the identity that waits for the password sign-in of the account of its
	// address in this browser.
	PendingIdentityCookie = "__Host-nacho-pending"
	// LinkIntentCookie holds, sealed, that the signed-in account asked to link a provider from its settings.
	LinkIntentCookie = "__Host-nacho-link"
	// PendingIdentityLifetime is how long the pending identity waits; LinkIntentLifetime how long a link from the
	// settings may take at the provider.
	PendingIdentityLifetime = 30 * time.Minute
	LinkIntentLifetime      = 10 * time.Minute

	purposePendingIdentity = "pending-identity"
	purposeLinkIntent      = "identity-link"
)

var (
	// ErrNoAddress means the provider reported no address the sign-in can use.
	ErrNoAddress = errors.New("auth: the provider reported no usable address")
	// ErrIdentityTaken means the identity signs another account in already, or the account has another identity of
	// the provider.
	ErrIdentityTaken = errors.New("auth: the identity is linked elsewhere")
	// ErrLastWayIn means unlinking the provider would leave the account no way to sign in.
	ErrLastWayIn = errors.New("auth: the last way to sign in")
)

// WithProviders sets the providers of the built-in sign-in, and whether people sign in with a password too, and
// returns b.
func (b *BuiltIn) WithProviders(providers *Providers, password bool) *BuiltIn {
	b.providers = providers
	b.passwordOff = !password
	return b
}

// PasswordSignIn reports whether people sign in with a password of Nacho's own.
func (b *BuiltIn) PasswordSignIn() bool {
	return !b.passwordOff
}

// ProviderSignIn is what a sign-in through a provider came to.
type ProviderSignIn struct {
	// SessionToken: signed in.
	SessionToken string
	// Existing: the address has an account. The identity waits, sealed in Pending, for the account's password sign-in
	// in this browser; LinkSent says whether a link went to the address as well.
	Existing bool
	Pending  string
	// LinkSent: a link went to the address, to link the identity or to confirm the address of a new account. An account
	// with a second factor gets none: only its password sign-in links the identity. The answer to the browser does not
	// say which (review of #164).
	LinkSent bool
	// Email is the address the provider reported.
	Email string
}

type pendingIdentity struct {
	Provider string    `json:"p"`
	Subject  string    `json:"s"`
	Account  uuid.UUID `json:"a"`
	Expires  int64     `json:"e"`
}

type linkIntent struct {
	Provider string    `json:"p"`
	Account  uuid.UUID `json:"a"`
	Session  uuid.UUID `json:"x"`
	Expires  int64     `json:"e"`
}

// SignInThrough finishes a sign-in through provider with the tokens it answered with. browser is the value of
// LinkBrowserCookie that names the browser, for a link it leads to; language is the page's, for an email to an address
// without an account.
func (b *BuiltIn) SignInThrough(ctx context.Context, provider *Provider, tokens Tokens, browser, language string) (ProviderSignIn, error) {
	linked, err := b.queries.GetIdentityAccount(ctx, dbgen.GetIdentityAccountParams{Provider: provider.ID, Subject: tokens.Subject})
	switch {
	case err == nil && linked.Deleting:
		return ProviderSignIn{}, ErrAccountDeleted
	case err == nil:
		token, err := b.sessions.startProvider(ctx, b.queries, linked.ID, provider, tokens)
		return ProviderSignIn{SessionToken: token}, err
	case !errors.Is(err, pgx.ErrNoRows):
		return ProviderSignIn{}, fmt.Errorf("look up identity: %w", err)
	}

	email := strings.TrimSpace(tokens.Email)
	if _, err := checkAddress(email); err != nil || !ConfirmableAddress(email) {
		return ProviderSignIn{}, ErrNoAddress
	}
	trusted := provider.EmailTrusted && tokens.EmailVerified
	existing, err := b.queries.GetSignInAccount(ctx, email)
	switch {
	case err == nil:
		return b.pendOnAccount(ctx, provider, tokens, existing, email, browser)
	case !errors.Is(err, pgx.ErrNoRows):
		return ProviderSignIn{}, fmt.Errorf("look up address: %w", err)
	}
	if provider.Accounts == ProvidersOnlyForRegistration && !b.registration.Allows(email) {
		return ProviderSignIn{}, ErrRegistrationClosed
	}
	if !trusted {
		return b.sendNewIdentityLink(ctx, provider, tokens, email, browser, language)
	}
	var token string
	err = db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		queries := b.queries.WithTx(tx)
		id, err := uuid.NewV7()
		if err != nil {
			return err
		}
		created, err := queries.CreateProviderAccount(ctx, dbgen.CreateProviderAccountParams{ID: id, Email: email, Name: claimedName(tokens.Name)})
		if errors.Is(err, pgx.ErrNoRows) {
			// Another account took the address meanwhile: this sign-in starts again and links instead.
			return ErrSecondStepExpired
		}
		if err != nil {
			return fmt.Errorf("create account: %w", err)
		}
		if _, err := b.link(ctx, queries, created, provider.ID, tokens.Subject); err != nil {
			return err
		}
		token, err = b.sessions.startProvider(ctx, queries, created, provider, tokens)
		return err
	})
	return ProviderSignIn{SessionToken: token}, err
}

// pendOnAccount answers an identity whose address has an account: it waits for the account's password sign-in in this
// browser, and a link goes to the address unless the account has a second factor.
func (b *BuiltIn) pendOnAccount(ctx context.Context, provider *Provider, tokens Tokens, account dbgen.GetSignInAccountRow, email, browser string) (ProviderSignIn, error) {
	payload, err := json.Marshal(pendingIdentity{Provider: provider.ID, Subject: tokens.Subject, Account: account.ID, Expires: b.now().Add(PendingIdentityLifetime).Unix()})
	if err != nil {
		return ProviderSignIn{}, err
	}
	result := ProviderSignIn{Existing: true, Pending: encodeSealed(b.box.Seal(purposePendingIdentity, payload)), Email: email}
	// Where people sign in with no password, no second factor guards anything a link could pass over.
	if (account.HasTotp || account.HasPasskeys) && b.PasswordSignIn() {
		return result, nil
	}
	err = db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		result.LinkSent = false
		queries := b.queries.WithTx(tx)
		if err := queries.LockAccountLinks(ctx, account.ID); err != nil {
			return fmt.Errorf("lock links: %w", err)
		}
		allowed, err := queries.CountEmailSend(ctx, addressHash(email))
		if err != nil || !allowed {
			return err
		}
		mail, err := queries.GetMailAccount(ctx, account.ID)
		if err != nil {
			return fmt.Errorf("load account: %w", err)
		}
		id, err := uuid.NewV7()
		if err != nil {
			return err
		}
		browserHash, _ := secret.HashToken(browser)
		identity := claimedIdentity(tokens)
		// To the address as the account carries it, however the provider spelled it.
		err = queries.RequestIdentityLink(ctx, dbgen.RequestIdentityLinkParams{
			ID: id, AccountID: &account.ID, Email: mail.Email, Locale: mailLanguage(mail.Locale), ExpiresAt: b.now().Add(LinkLifetime),
			Provider: &provider.ID, Subject: &tokens.Subject, BrowserHash: browserHash, Identity: &identity,
		})
		if err != nil {
			return fmt.Errorf("request link: %w", err)
		}
		result.LinkSent = true
		return b.queue(ctx, tx, SignInLinkArgs{LinkID: id})
	})
	return result, err
}

// sendNewIdentityLink sends the link that confirms a new address a provider reported without vouching for it.
func (b *BuiltIn) sendNewIdentityLink(ctx context.Context, provider *Provider, tokens Tokens, email, browser, language string) (ProviderSignIn, error) {
	result := ProviderSignIn{Email: email}
	err := db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		result.LinkSent = false
		queries := b.queries.WithTx(tx)
		allowed, err := queries.CountEmailSend(ctx, addressHash(email))
		if err != nil || !allowed {
			return err
		}
		id, err := uuid.NewV7()
		if err != nil {
			return err
		}
		browserHash, _ := secret.HashToken(browser)
		name, identity := claimedName(tokens.Name), claimedIdentity(tokens)
		err = queries.RequestNewIdentityLink(ctx, dbgen.RequestNewIdentityLinkParams{
			ID: id, Email: email, Locale: mailLanguage(language), ExpiresAt: b.now().Add(LinkLifetime),
			Provider: &provider.ID, Subject: &tokens.Subject, Name: &name, BrowserHash: browserHash, Identity: &identity,
		})
		if err != nil {
			return fmt.Errorf("request link: %w", err)
		}
		result.LinkSent = true
		return b.queue(ctx, tx, SignInLinkArgs{LinkID: id})
	})
	return result, err
}

// link links an identity to an account in queries and reports whether it is new; ErrIdentityTaken if it signs another
// account in already or the account has another identity of the provider.
func (b *BuiltIn) link(ctx context.Context, queries *dbgen.Queries, accountID uuid.UUID, provider, subject string) (bool, error) {
	linked, err := queries.LinkIdentity(ctx, dbgen.LinkIdentityParams{AccountID: accountID, Provider: provider, Subject: subject})
	if err != nil {
		return false, fmt.Errorf("link identity: %w", err)
	}
	if linked == 1 {
		return true, nil
	}
	owner, err := queries.GetIdentityAccount(ctx, dbgen.GetIdentityAccountParams{Provider: provider, Subject: subject})
	if err == nil && owner.ID == accountID {
		// Linked already, as asked: nothing new to tell.
		return false, nil
	}
	return false, ErrIdentityTaken
}

// LinkPending links the identity that waited for the password sign-in that started the session of sessionToken in this
// browser, and reports whether it did: a sealed value of another account, one that ran out or a provider no longer
// configured link nothing.
func (b *BuiltIn) LinkPending(ctx context.Context, sealed, sessionToken string) (bool, error) {
	hash, ok := secret.HashToken(sessionToken)
	if !ok || sealed == "" {
		return false, nil
	}
	session, err := b.queries.GetSessionByTokenHash(ctx, hash)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("load session: %w", err)
	}
	accountID := session.AccountID
	pending, ok := b.openPending(sealed)
	if !ok || pending.Account != accountID {
		return false, nil
	}
	if _, ok := b.providers.Get(pending.Provider); !ok {
		return false, nil
	}
	err = b.linkAndTell(ctx, accountID, pending.Provider, pending.Subject)
	if errors.Is(err, ErrIdentityTaken) {
		return false, nil
	}
	return err == nil, err
}

// openPending returns the identity that waits in a sealed value, unless its time has run out.
func (b *BuiltIn) openPending(sealed string) (pendingIdentity, bool) {
	var pending pendingIdentity
	opened, ok := openSealed(b.box, purposePendingIdentity, sealed)
	ok = ok && decodes(opened, &pending) && b.now().Unix() < pending.Expires
	return pending, ok
}

// linkAndTell links an identity to an account under the lock of its links, and tells the address. A link in an email
// that would link the same identity goes: its page would offer to turn down what is linked by now.
func (b *BuiltIn) linkAndTell(ctx context.Context, accountID uuid.UUID, provider, subject string) error {
	return db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		queries := b.queries.WithTx(tx)
		if err := queries.LockAccountLinks(ctx, accountID); err != nil {
			return fmt.Errorf("lock account: %w", err)
		}
		linked, err := b.link(ctx, queries, accountID, provider, subject)
		if err != nil {
			return err
		}
		if err := queries.DeleteIdentityLink(ctx, dbgen.DeleteIdentityLinkParams{AccountID: accountID, Provider: provider, Subject: subject}); err != nil {
			return fmt.Errorf("delete link: %w", err)
		}
		if !linked {
			return nil
		}
		return b.queue(ctx, tx, SignInNoticeArgs{AccountID: accountID, Notice: NoticeProviderLinked})
	})
}

// IdentityConfirmation is what opening a link_identity link came to.
type IdentityConfirmation struct {
	// Provider is the provider whose identity is linked now.
	Provider string
	// SessionToken: a new account, signed in. An account that existed is linked and signs in through the provider
	// next, so that a link in an email alone signs nobody in to an account that was there before.
	SessionToken string
}

// ConfirmIdentity takes a link_identity link: it links the identity to the account the link went to, or creates the
// account for the address it confirmed, linked to the identity. ErrLinkOtherBrowser, with the link as it was, where the
// visitor may not confirm it (LinkVisitor.step).
func (b *BuiltIn) ConfirmIdentity(ctx context.Context, token string, visitor LinkVisitor) (IdentityConfirmation, error) {
	hash, ok := secret.HashToken(token)
	if !ok {
		return IdentityConfirmation{}, ErrLinkInvalid
	}
	var result IdentityConfirmation
	err := db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		result = IdentityConfirmation{}
		queries := b.queries.WithTx(tx)
		link, provider, err := b.identityLink(ctx, queries, hash)
		if err != nil {
			return err
		}
		if visitor.step(link) != LinkConfirm {
			return ErrLinkOtherBrowser
		}
		if err := takeIdentityLink(ctx, queries, link.AccountID, hash); err != nil {
			return err
		}
		if !visitor.began(link) {
			// The session is what confirms it here: it may have ended while this waited for the account.
			if _, err := queries.GetSessionStart(ctx, visitor.Session); errors.Is(err, pgx.ErrNoRows) {
				return ErrLinkOtherBrowser
			} else if err != nil {
				return fmt.Errorf("look up session: %w", err)
			}
		}
		result.Provider = provider.ID
		var accountID uuid.UUID
		if link.AccountID != nil {
			accountID = *link.AccountID
			// A second factor set up since the link went: its email alone must not pass over it.
			if passes, err := b.passesOver(ctx, queries, accountID); err != nil {
				return err
			} else if passes {
				return ErrLinkInvalid
			}
		} else {
			if provider.Accounts == ProvidersOnlyForRegistration && !b.registration.Allows(link.Email) {
				return ErrRegistrationClosed
			}
			id, err := uuid.NewV7()
			if err != nil {
				return err
			}
			accountID, err = queries.CreateProviderAccount(ctx, dbgen.CreateProviderAccountParams{ID: id, Email: link.Email, Name: link.Name})
			if errors.Is(err, pgx.ErrNoRows) {
				// Another way gave the address an account meanwhile.
				return ErrLinkInvalid
			}
			if err != nil {
				return fmt.Errorf("create account: %w", err)
			}
		}
		linked, err := b.link(ctx, queries, accountID, provider.ID, link.Subject)
		if errors.Is(err, ErrIdentityTaken) {
			return ErrLinkInvalid
		}
		if err != nil {
			return err
		}
		if link.AccountID != nil {
			if !linked {
				return nil
			}
			return b.queue(ctx, tx, SignInNoticeArgs{AccountID: accountID, Notice: NoticeProviderLinked})
		}
		result.SessionToken, err = b.sessions.startOwnThrough(ctx, queries, accountID, provider.ID)
		return err
	})
	return result, err
}

// RequestIdentityLink lets the signed-in account link provider from its settings: the password confirms it, or a fresh
// sign-in where the account has none. It returns the sealed intent the sign-in at the provider is checked against.
func (b *BuiltIn) RequestIdentityLink(ctx context.Context, accountID, sessionID uuid.UUID, providerID, password string) (string, error) {
	if _, ok := b.providers.Get(providerID); !ok {
		fields := &validate.Fields{}
		fields.Add("provider", apierror.FieldInvalid)
		return "", fields.Err()
	}
	if _, err := b.confirmPassword(ctx, accountID, sessionID, password); err != nil {
		return "", err
	}
	payload, err := json.Marshal(linkIntent{Provider: providerID, Account: accountID, Session: sessionID, Expires: b.now().Add(LinkIntentLifetime).Unix()})
	if err != nil {
		return "", err
	}
	return encodeSealed(b.box.Seal(purposeLinkIntent, payload)), nil
}

// LinkIntent is the account and session that asked to link provider, if sealed is such an intent that still holds.
func (b *BuiltIn) LinkIntent(sealed, provider string) (account, session uuid.UUID, ok bool) {
	opened, ok := openSealed(b.box, purposeLinkIntent, sealed)
	var intent linkIntent
	if !ok || json.Unmarshal(opened, &intent) != nil || intent.Provider != provider || b.now().Unix() >= intent.Expires {
		return uuid.Nil, uuid.Nil, false
	}
	return intent.Account, intent.Session, true
}

// LinkToAccount links the identity a sign-in at provider reported to the account that asked for it in its settings.
func (b *BuiltIn) LinkToAccount(ctx context.Context, accountID uuid.UUID, provider *Provider, subject string) error {
	return b.linkAndTell(ctx, accountID, provider.ID, subject)
}

// UnlinkIdentity removes the link of the account to provider after the password confirms it, unless it is the last
// way to sign in. The sessions signed in through the provider end, all but the one that asks.
func (b *BuiltIn) UnlinkIdentity(ctx context.Context, accountID, sessionID uuid.UUID, providerID, password string) error {
	checked, err := b.confirmPassword(ctx, accountID, sessionID, password)
	if err != nil {
		return err
	}
	var ended []uuid.UUID
	err = db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		queries := b.queries.WithTx(tx)
		if err := queries.LockAccountLinks(ctx, accountID); err != nil {
			return fmt.Errorf("lock account: %w", err)
		}
		if err := b.stillCheckedBy(ctx, queries, accountID, checked); err != nil {
			return err
		}
		ways, err := queries.GetWaysIn(ctx, accountID)
		if err != nil {
			return fmt.Errorf("count ways in: %w", err)
		}
		// Only providers the installation still has are ways in; the password only where people sign in with one.
		identities, err := queries.ListAccountIdentities(ctx, accountID)
		if err != nil {
			return fmt.Errorf("list identities: %w", err)
		}
		others := 0
		for _, identity := range identities {
			if _, configured := b.providers.Get(identity.Provider); configured && identity.Provider != providerID {
				others++
			}
		}
		passwordWayIn := ways.HasPassword && b.PasswordSignIn()
		if others == 0 && !passwordWayIn {
			return ErrLastWayIn
		}
		removed, err := queries.UnlinkIdentity(ctx, dbgen.UnlinkIdentityParams{AccountID: accountID, Provider: providerID})
		if err != nil {
			return fmt.Errorf("unlink identity: %w", err)
		}
		if removed == 0 {
			return apierror.NotFound()
		}
		if ended, err = b.sessions.endThroughTx(ctx, tx, accountID, providerID, sessionID); err != nil {
			return err
		}
		if err := endConnectionsTx(ctx, tx, accountID, &providerID, true); err != nil {
			return err
		}
		if err := queries.DetachSessionFromProvider(ctx, dbgen.DetachSessionFromProviderParams{ID: sessionID, Provider: providerID}); err != nil {
			return fmt.Errorf("detach session: %w", err)
		}
		return b.queue(ctx, tx, SignInNoticeArgs{AccountID: accountID, Notice: NoticeProviderUnlinked})
	})
	if err != nil {
		return err
	}
	b.sessions.announceEnded(ctx, ended)
	return nil
}

// decodes reports whether value is the JSON of target.
func decodes(value []byte, target any) bool {
	return json.Unmarshal(value, target) == nil
}

// ReturnCookie carries, sealed, the page that wanted a registration or a sign-in through a provider that waits for a
// link: the page of the link leads there when it is opened in the same browser.
const (
	ReturnCookie   = "__Host-nacho-return"
	ReturnLifetime = time.Hour
	purposeReturn  = "registration-return"
)

type returnState struct {
	ReturnTo string `json:"r"`
	Expires  int64  `json:"e"`
}

// SealReturn seals the page that wanted the sign-in for ReturnCookie.
func SealReturn(box *secret.Box, returnTo string, now time.Time) string {
	payload, err := json.Marshal(returnState{ReturnTo: returnTo, Expires: now.Add(ReturnLifetime).Unix()})
	if err != nil {
		return ""
	}
	return encodeSealed(box.Seal(purposeReturn, payload))
}

// OpenReturn opens what SealReturn sealed: a page of this application, while it holds.
func OpenReturn(box *secret.Box, value string, now time.Time) (string, bool) {
	opened, ok := openSealed(box, purposeReturn, value)
	var state returnState
	if !ok || !decodes(opened, &state) || now.Unix() >= state.Expires {
		return "", false
	}
	returnTo := urls.LocalPath(state.ReturnTo, "")
	return returnTo, returnTo != ""
}
