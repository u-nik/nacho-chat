//go:build integration

package auth_test

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
)

// Who may confirm the link that a sign-in through a provider sent (docs/specification.md 5.3, #194).

// asked begins a sign-in through provider with the address, as f.browser, and returns the secret of the link it sent.
func (f *providerFixture) asked(t *testing.T, provider *auth.Provider, subject, email string) string {
	t.Helper()
	tokens := providerTokens(subject, email, "")
	tokens.EmailVerified = false
	tokens.Username = "grace.h"
	result, err := f.signIn.SignInThrough(context.Background(), provider, tokens, f.browser, "en")
	if err != nil || result.SessionToken != "" || !result.LinkSent {
		t.Fatalf("SignInThrough %s: %+v, %v", email, result, err)
	}
	return f.identityLink(t, email)
}

// signedIn is another browser than f.browser, signed in with the session of token.
func (f *providerFixture) signedIn(t *testing.T, token string) auth.LinkVisitor {
	t.Helper()
	identity, err := f.manager.Authenticate(context.Background(), requestWith(token))
	if err != nil {
		t.Fatal(err)
	}
	other, _ := secret.NewToken()
	return auth.LinkVisitor{Browser: other, Account: identity.AccountID, Session: identity.SessionID}
}

func (f *providerFixture) identities(t *testing.T, accountID uuid.UUID) (n int) {
	t.Helper()
	if err := f.db.Pool.QueryRow(context.Background(), "select count(*) from account_identities where account_id = $1", accountID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func (f *providerFixture) lookUp(t *testing.T, link string, visitor auth.LinkVisitor) auth.IdentityLink {
	t.Helper()
	found, err := f.signIn.LookUpIdentity(context.Background(), link, visitor)
	if err != nil {
		t.Fatalf("LookUpIdentity: %v", err)
	}
	return found
}

// In the browser that began the sign-in, the link works as it is, and its page names what it links.
func TestALinkWorksInTheBrowserThatBeganTheSignIn(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	ctx := context.Background()
	accountID, _ := f.register(t, "owner@example.com", "correct horse battery")
	link := f.asked(t, f.untrusted, "sub-owner", "owner@example.com")

	found := f.lookUp(t, link, f.here())
	if found.Provider != "partner" || found.Identity != "grace.h" || found.Email != "owner@example.com" || !found.Existing ||
		found.Step != auth.LinkConfirm || !found.Here || found.SignedIn || found.Password || len(found.Providers) != 0 {
		t.Errorf("the page of the link: %+v", found)
	}
	if confirmed, err := f.signIn.ConfirmIdentity(ctx, link, f.here()); err != nil || confirmed.Provider != "partner" || confirmed.SessionToken != "" {
		t.Fatalf("ConfirmIdentity: %+v, %v", confirmed, err)
	}
	if n := f.identities(t, accountID); n != 1 {
		t.Errorf("%d identities linked, want 1", n)
	}
	if _, err := f.signIn.LookUpIdentity(ctx, link, f.here()); !errors.Is(err, auth.ErrLinkInvalid) {
		t.Errorf("the page of a used link: %v", err)
	}
}

// In another browser, whoever opens the link links nothing to an account that exists: not without a session, not with
// that of another account, only with one of the account itself.
func TestALinkInAnotherBrowserAsksForTheAccount(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	ctx := context.Background()
	accountID, _ := f.register(t, "owner@example.com", "correct horse battery")
	_, strangerSession := f.register(t, "stranger@example.com", "another horse battery")
	if err := f.signIn.LinkToAccount(ctx, accountID, f.trusted, "company-owner"); err != nil {
		t.Fatal(err)
	}
	link := f.asked(t, f.untrusted, "sub-attacker", "owner@example.com")
	elsewhere, _ := secret.NewToken()

	for name, visitor := range map[string]auth.LinkVisitor{
		"without a cookie":                    {},
		"with the cookie of another browser":  {Browser: elsewhere},
		"with a cookie that is none":          {Browser: "none"},
		"with the session of another account": f.signedIn(t, strangerSession),
	} {
		found := f.lookUp(t, link, visitor)
		if found.Step != auth.LinkSignIn || !found.Password || !slices.Equal(found.Providers, []string{"company"}) || found.SignedIn {
			t.Errorf("%s: the page says %+v", name, found)
		}
		if stranger := visitor.Account != uuid.Nil; (found.SignedInAs == "stranger@example.com") != stranger {
			t.Errorf("%s: signed in as %q", name, found.SignedInAs)
		}
		if _, err := f.signIn.ConfirmIdentity(ctx, link, visitor); !errors.Is(err, auth.ErrLinkOtherBrowser) {
			t.Errorf("%s: ConfirmIdentity %v", name, err)
		}
		if n := f.identities(t, accountID); n != 1 {
			t.Fatalf("%s: %d identities linked, want the one from before", name, n)
		}
	}

	// The link still holds: the person signs in to the account there and confirms.
	own, err := f.signIn.SignIn(ctx, "owner@example.com", "correct horse battery")
	if err != nil {
		t.Fatal(err)
	}
	visitor := f.signedIn(t, own.SessionToken)
	if found := f.lookUp(t, link, visitor); found.Step != auth.LinkConfirm || found.Here || !found.SignedIn || found.SignedInAs != "" {
		t.Errorf("signed in to the account: %+v", found)
	}
	// A session that ended after the page asked confirms nothing.
	if _, err := f.db.Pool.Exec(ctx, "delete from sessions where id = $1", visitor.Session); err != nil {
		t.Fatal(err)
	}
	if _, err := f.signIn.ConfirmIdentity(ctx, link, visitor); !errors.Is(err, auth.ErrLinkOtherBrowser) || f.identities(t, accountID) != 1 {
		t.Errorf("with a session that has ended: %v", err)
	}
	if own, err = f.signIn.SignIn(ctx, "owner@example.com", "correct horse battery"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.signIn.ConfirmIdentity(ctx, link, f.signedIn(t, own.SessionToken)); err != nil {
		t.Fatalf("signed in to the account: %v", err)
	}
	if n := f.identities(t, accountID); n != 2 {
		t.Errorf("%d identities linked, want 2", n)
	}
	// The person hears of it: once for the provider linked before, once for this one.
	f.deliver(t)
	notices := 0
	for _, message := range f.outbox.To("owner@example.com") {
		if message.Subject == "A new way into your account on Nacho" {
			notices++
		}
	}
	if notices != 2 {
		t.Errorf("%d notices of a linked provider, want 2", notices)
	}
}

// An account that would only be created is created in the browser that began the sign-in and nowhere else, whoever is
// signed in there.
func TestALinkCreatesNoAccountInAnotherBrowser(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	ctx := context.Background()
	_, strangerSession := f.register(t, "stranger@example.com", "another horse battery")
	link := f.asked(t, f.untrusted, "sub-new", "new@example.com")
	accounts := func() (n int) {
		if err := f.db.Pool.QueryRow(ctx, "select count(*) from accounts where email = 'new@example.com'").Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	for name, visitor := range map[string]auth.LinkVisitor{"without a session": {}, "with a session": f.signedIn(t, strangerSession)} {
		found := f.lookUp(t, link, visitor)
		if found.Step != auth.LinkOtherBrowser || found.Existing || found.Email != "new@example.com" || found.Identity != "grace.h" || found.Password || found.SignedInAs != "" {
			t.Errorf("%s: the page says %+v", name, found)
		}
		if _, err := f.signIn.ConfirmIdentity(ctx, link, visitor); !errors.Is(err, auth.ErrLinkOtherBrowser) || accounts() != 0 {
			t.Errorf("%s: %v, %d accounts", name, err, accounts())
		}
	}
	if found := f.lookUp(t, link, f.here()); found.Step != auth.LinkConfirm || found.Existing {
		t.Errorf("in the browser that began: %+v", found)
	}
	if confirmed, err := f.signIn.ConfirmIdentity(ctx, link, f.here()); err != nil || confirmed.SessionToken == "" || accounts() != 1 {
		t.Errorf("in the browser that began: %+v, %v", confirmed, err)
	}
}

// A link from before the release names no browser and counts as opened in another one. So does one that a pod of that
// release wrote over a link of this one: it leaves the columns it does not know as they were, and neither the browser
// nor the identity of the sign-in before counts for the new one.
func TestALinkOfTheReleaseBeforeCountsAsOpenedInAnotherBrowser(t *testing.T) {
	t.Parallel()
	for name, change := range map[string]string{
		"written before": "update email_links set browser_hash = null, identity = null, details_of = null where purpose = 'link_identity'",
		"written over by a pod of the release before": "update email_links set id = gen_random_uuid(), subject = 'sub-of-the-other' where purpose = 'link_identity'",
	} {
		t.Run(name, func(t *testing.T) {
			f := newProviders(t, installation.Registration{})
			ctx := context.Background()
			accountID, session := f.register(t, "owner@example.com", "correct horse battery")
			links := map[string]string{
				"owner@example.com": f.asked(t, f.untrusted, "sub-owner", "owner@example.com"),
				"new@example.com":   f.asked(t, f.untrusted, "sub-new", "new@example.com"),
			}
			if _, err := f.db.Pool.Exec(ctx, change); err != nil {
				t.Fatal(err)
			}
			if found := f.lookUp(t, links["owner@example.com"], f.here()); found.Step != auth.LinkSignIn || found.Identity == "grace.h" || found.Identity == "" {
				t.Errorf("an account that exists: %+v", found)
			}
			if found := f.lookUp(t, links["new@example.com"], f.here()); found.Step != auth.LinkOtherBrowser || found.Identity == "grace.h" || found.Identity == "" {
				t.Errorf("a new address: %+v", found)
			}
			for address, link := range links {
				if _, err := f.signIn.ConfirmIdentity(ctx, link, f.here()); !errors.Is(err, auth.ErrLinkOtherBrowser) {
					t.Errorf("%s: %v", address, err)
				}
			}
			if n := f.identities(t, accountID); n != 0 {
				t.Errorf("%d identities linked", n)
			}
			if _, err := f.signIn.ConfirmIdentity(ctx, links["owner@example.com"], f.signedIn(t, session)); err != nil || f.identities(t, accountID) != 1 {
				t.Errorf("signed in to the account: %v", err)
			}
		})
	}
}

// "This was not me" makes the link invalid, for whoever holds it and in every browser; a link that was used says so
// instead of claiming that nothing was linked.
func TestARejectedLinkLinksNothing(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	ctx := context.Background()
	accountID, session := f.register(t, "owner@example.com", "correct horse battery")
	for address, provider := range map[string]*auth.Provider{"owner@example.com": f.untrusted, "new@example.com": f.trusted} {
		link := f.asked(t, provider, "sub-"+address, address)
		if _, err := f.signIn.RejectIdentity(ctx, link, ""); err != nil {
			t.Fatalf("RejectIdentity %s: %v", address, err)
		}
		for name, visitor := range map[string]auth.LinkVisitor{"here": f.here(), "signed in": f.signedIn(t, session)} {
			if _, err := f.signIn.ConfirmIdentity(ctx, link, visitor); !errors.Is(err, auth.ErrLinkInvalid) {
				t.Errorf("%s, %s: %v", address, name, err)
			}
		}
		if _, err := f.signIn.LookUpIdentity(ctx, link, f.here()); !errors.Is(err, auth.ErrLinkInvalid) {
			t.Errorf("%s: the page of a rejected link: %v", address, err)
		}
		if _, err := f.signIn.RejectIdentity(ctx, link, ""); !errors.Is(err, auth.ErrLinkInvalid) {
			t.Errorf("%s: rejected twice: %v", address, err)
		}
	}
	if n := f.identities(t, accountID); n != 0 {
		t.Errorf("%d identities linked", n)
	}
	used := f.asked(t, f.untrusted, "sub-owner", "owner@example.com")
	if _, err := f.signIn.ConfirmIdentity(ctx, used, f.here()); err != nil {
		t.Fatal(err)
	}
	if _, err := f.signIn.RejectIdentity(ctx, used, ""); !errors.Is(err, auth.ErrLinkInvalid) {
		t.Errorf("rejecting a used link: %v", err)
	}
	// Rejecting takes no link of another purpose.
	if err := f.signIn.RequestReset(ctx, "owner@example.com", "en"); err != nil {
		t.Fatal(err)
	}
	reset := f.link(t, "owner@example.com")
	if _, err := f.signIn.RejectIdentity(ctx, reset, ""); !errors.Is(err, auth.ErrLinkInvalid) {
		t.Errorf("rejecting the link of a reset: %v", err)
	}
	if _, err := f.signIn.SetPassword(ctx, reset, "a new horse battery"); err != nil {
		t.Errorf("the link of a reset after that: %v", err)
	}
}

// The page says at once that a link holds no more where confirming it could only fail: one-time codes turned on since,
// an account whose deletion has begun, another identity of the provider linked meanwhile.
func TestThePageOfALinkThatCannotWorkSaysSo(t *testing.T) {
	t.Parallel()
	for name, change := range map[string]string{
		"one-time codes":       "insert into account_totp (account_id, secret) values ($1, '\\x00')",
		"a deletion":           "update accounts set deleted_at = now() where id = $1",
		"another identity":     "insert into account_identities (account_id, provider, subject) values ($1, 'partner', 'sub-other')",
		"a link that ran out":  "update email_links set expires_at = now() where account_id = $1",
		"a provider that went": "update email_links set provider = 'gone' where account_id = $1",
	} {
		t.Run(name, func(t *testing.T) {
			f := newProviders(t, installation.Registration{})
			accountID, _ := f.register(t, "owner@example.com", "correct horse battery")
			link := f.asked(t, f.untrusted, "sub-owner", "owner@example.com")
			if _, err := f.db.Pool.Exec(context.Background(), change, accountID); err != nil {
				t.Fatal(err)
			}
			if _, err := f.signIn.LookUpIdentity(context.Background(), link, f.here()); !errors.Is(err, auth.ErrLinkInvalid) {
				t.Errorf("LookUpIdentity: %v", err)
			}
		})
	}
}

// Where people sign in with no password, the page offers none, and only providers the installation still has.
func TestThePageOfALinkOffersOnlyWaysInThatWork(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	ctx := context.Background()
	accountID, _ := f.register(t, "owner@example.com", "correct horse battery")
	link := f.asked(t, f.untrusted, "sub-owner", "owner@example.com")
	if _, err := f.db.Pool.Exec(ctx, "insert into account_identities (account_id, provider, subject) values ($1, 'removed', 'sub-removed')", accountID); err != nil {
		t.Fatal(err)
	}
	f.signIn.WithProviders(auth.NewProviders([]*auth.Provider{f.trusted, f.untrusted}), false)
	found := f.lookUp(t, link, auth.LinkVisitor{})
	if found.Step != auth.LinkSignIn || found.Password || len(found.Providers) != 0 {
		t.Errorf("no way in left: %+v", found)
	}
}

// The password sign-in in the browser that began, or the settings, may link the identity before anybody opens the link:
// then the link holds no more, and nobody hears that nothing was linked. The link of another identity stays.
func TestALinkGoesOnceItsIdentityIsLinked(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	ctx := context.Background()
	accountID, _ := f.register(t, "owner@example.com", "correct horse battery")
	tokens := providerTokens("sub-owner", "owner@example.com", "")
	tokens.EmailVerified = false
	waiting, err := f.signIn.SignInThrough(ctx, f.untrusted, tokens, f.browser, "en")
	if err != nil {
		t.Fatal(err)
	}
	link := f.identityLink(t, "owner@example.com")
	if err := f.signIn.LinkToAccount(ctx, accountID, f.trusted, "company-owner"); err != nil {
		t.Fatal(err)
	}
	if found := f.lookUp(t, link, f.here()); found.Step != auth.LinkConfirm {
		t.Errorf("after another identity was linked: %+v", found)
	}
	own, err := f.signIn.SignIn(ctx, "owner@example.com", "correct horse battery")
	if err != nil {
		t.Fatal(err)
	}
	if done, err := f.signIn.LinkPending(ctx, waiting.Pending, own.SessionToken); err != nil || !done {
		t.Fatalf("LinkPending: %v, %v", done, err)
	}
	if _, err := f.signIn.LookUpIdentity(ctx, link, f.here()); !errors.Is(err, auth.ErrLinkInvalid) {
		t.Errorf("LookUpIdentity: %v", err)
	}
	if _, err := f.signIn.RejectIdentity(ctx, link, ""); !errors.Is(err, auth.ErrLinkInvalid) {
		t.Errorf("RejectIdentity: %v", err)
	}
}
