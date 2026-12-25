//go:build integration

package auth_test

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
)

// providerFixture is the built-in sign-in with three providers: trusted and following the session, not trusted, and
// trusted but creating accounts only where the registration allows.
type providerFixture struct {
	*builtInFixture
	idp                           *authtest.IdentityProvider
	trusted, untrusted, forSignUp *auth.Provider
	// browser is the browser the sign-ins of a test begin in.
	browser string
}

// here is the browser the sign-ins began in, signed in to nothing.
func (f *providerFixture) here() auth.LinkVisitor {
	return auth.LinkVisitor{Browser: f.browser}
}

func newProviders(t *testing.T, registration installation.Registration) *providerFixture {
	t.Helper()
	f := &providerFixture{builtInFixture: newBuiltIn(t, registration, nil), idp: &authtest.IdentityProvider{}}
	f.browser, _ = secret.NewToken()
	f.trusted = &auth.Provider{ID: "company", Name: "Company", EmailTrusted: true, Accounts: "all", FollowSession: true, IDP: f.idp}
	f.untrusted = &auth.Provider{ID: "partner", Name: "Partner", Accounts: "all", IDP: f.idp}
	f.forSignUp = &auth.Provider{ID: "school", Name: "School", EmailTrusted: true, Accounts: auth.ProvidersOnlyForRegistration, IDP: f.idp}
	providers := auth.NewProviders([]*auth.Provider{f.trusted, f.untrusted, f.forSignUp})
	f.manager = auth.NewManager(f.db.Pool, f.box, f.conn, f.jobs).WithProviders(providers)
	passwords, err := auth.NewPasswords(testParams)
	if err != nil {
		t.Fatal(err)
	}
	f.signIn = auth.NewBuiltIn(f.db.Pool, f.manager, passwords, nil, f.box, f.jobs, registration).WithProviders(providers, true).WithPasskeys(f.passkeys)
	return f
}

var identityLinkPattern = regexp.MustCompile(`https://chat\.example/confirm-identity#([A-Za-z0-9_-]+)`)

// identityLink returns the secret of the newest identity link in an email to address.
func (f *providerFixture) identityLink(t *testing.T, address string) string {
	t.Helper()
	f.deliver(t)
	messages := f.outbox.To(address)
	for i := len(messages) - 1; i >= 0; i-- {
		if match := identityLinkPattern.FindStringSubmatch(messages[i].Body); match != nil {
			return match[1]
		}
	}
	t.Fatalf("no email with an identity link to %s", address)
	return ""
}

func providerTokens(subject, email, sid string) auth.Tokens {
	tokens := authtest.Tokens(subject, email, "refresh-"+subject)
	tokens.Name = "Grace Hopper"
	tokens.SessionID = sid
	return tokens
}

func (f *providerFixture) accountOf(t *testing.T, token string) uuid.UUID {
	t.Helper()
	identity, err := f.manager.Authenticate(context.Background(), requestWith(token))
	if err != nil {
		t.Fatalf("Authenticate: %v", err)
	}
	return identity.AccountID
}

// A trusted provider's confirmed new address gets an account at once, with the provider's name, and the identity
// signs it in from then on; the session follows the provider.
func TestATrustedProviderCreatesTheAccount(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	ctx := context.Background()
	result, err := f.signIn.SignInThrough(ctx, f.trusted, providerTokens("sub-1", "grace@example.com", "sid-1"), f.browser, "en")
	if err != nil || result.SessionToken == "" {
		t.Fatalf("SignInThrough: %+v, %v", result, err)
	}
	accountID := f.accountOf(t, result.SessionToken)
	var name, provider string
	var refresh []byte
	if err := f.db.Pool.QueryRow(ctx, "select a.name, s.identity_provider, s.refresh_token from accounts a join sessions s on s.account_id = a.id where a.id = $1", accountID).Scan(&name, &provider, &refresh); err != nil {
		t.Fatal(err)
	}
	if name != "Grace Hopper" || provider != "company" || len(refresh) == 0 {
		t.Errorf("account %q, session through %q with %d bytes of refresh token", name, provider, len(refresh))
	}
	again, err := f.signIn.SignInThrough(ctx, f.trusted, providerTokens("sub-1", "changed@example.com", "sid-2"), f.browser, "en")
	if err != nil || f.accountOf(t, again.SessionToken) != accountID {
		t.Errorf("the identity's second sign-in: %+v, %v", again, err)
	}
	if _, err := f.signIn.SignInThrough(ctx, f.trusted, providerTokens("sub-9", "not an address", ""), f.browser, "en"); !errors.Is(err, auth.ErrNoAddress) {
		t.Errorf("no usable address: %v", err)
	}
}

// A provider that is not trusted, or one that has not confirmed the address, gets the account only after the link
// sent to the address; the link creates it, linked, and signs in.
func TestAnUntrustedProviderConfirmsTheAddressWithALink(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	ctx := context.Background()
	for _, tc := range []struct {
		provider *auth.Provider
		email    string
		verified bool
	}{{f.untrusted, "ada@example.com", true}, {f.trusted, "linus@example.com", false}} {
		tokens := providerTokens("sub-"+tc.email, tc.email, "")
		tokens.EmailVerified = tc.verified
		result, err := f.signIn.SignInThrough(ctx, tc.provider, tokens, f.browser, "en")
		if err != nil || result.SessionToken != "" || !result.LinkSent || result.Existing {
			t.Fatalf("SignInThrough %s: %+v, %v", tc.email, result, err)
		}
		link := f.identityLink(t, tc.email)
		confirmed, err := f.signIn.ConfirmIdentity(ctx, link, f.here())
		if err != nil || confirmed.SessionToken == "" || confirmed.Provider != tc.provider.ID {
			t.Fatalf("ConfirmIdentity %s: %+v, %v", tc.email, confirmed, err)
		}
		if _, err := f.signIn.ConfirmIdentity(ctx, link, f.here()); !errors.Is(err, auth.ErrLinkInvalid) {
			t.Errorf("the link again: %v", err)
		}
		next, err := f.signIn.SignInThrough(ctx, tc.provider, tokens, f.browser, "en")
		if err != nil || f.accountOf(t, next.SessionToken) != f.accountOf(t, confirmed.SessionToken) {
			t.Errorf("the identity's next sign-in: %+v, %v", next, err)
		}
	}
}

// An address that has an account links the identity after the link sent to it, which signs nobody in, or after the
// account's password sign-in in the same browser; an account with one-time codes gets no link.
func TestAnAddressWithAnAccountLinksOnlyAfterItsLinkOrItsPassword(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	ctx := context.Background()
	accountID, _ := f.register(t, "owner@example.com", "correct horse battery")

	result, err := f.signIn.SignInThrough(ctx, f.trusted, providerTokens("sub-owner", "Owner@example.com", ""), f.browser, "en")
	if err != nil || !result.Existing || !result.LinkSent || result.Pending == "" || result.SessionToken != "" {
		t.Fatalf("SignInThrough: %+v, %v", result, err)
	}
	confirmed, err := f.signIn.ConfirmIdentity(ctx, f.identityLink(t, "owner@example.com"), f.here())
	if err != nil || confirmed.SessionToken != "" {
		t.Fatalf("ConfirmIdentity: %+v, %v", confirmed, err)
	}
	linked, err := f.signIn.SignInThrough(ctx, f.trusted, providerTokens("sub-owner", "owner@example.com", ""), f.browser, "en")
	if err != nil || f.accountOf(t, linked.SessionToken) != accountID {
		t.Errorf("after the link: %+v, %v", linked, err)
	}

	// The password sign-in in the same browser links what waited.
	pending, err := f.signIn.SignInThrough(ctx, f.untrusted, providerTokens("partner-owner", "owner@example.com", ""), f.browser, "en")
	if err != nil || pending.Pending == "" {
		t.Fatal(pending, err)
	}
	otherID, _ := f.register(t, "other@example.com", "another horse battery")
	other, err := f.signIn.SignIn(ctx, "other@example.com", "another horse battery")
	if err != nil {
		t.Fatal(err)
	}
	if done, err := f.signIn.LinkPending(ctx, pending.Pending, other.SessionToken); err != nil || done {
		t.Errorf("another account's sign-in linked the identity: %v, %v (account %v)", done, err, otherID)
	}
	own, err := f.signIn.SignIn(ctx, "owner@example.com", "correct horse battery")
	if err != nil {
		t.Fatal(err)
	}
	if done, err := f.signIn.LinkPending(ctx, pending.Pending, own.SessionToken); err != nil || !done {
		t.Fatalf("LinkPending: %v, %v", done, err)
	}
	if next, err := f.signIn.SignInThrough(ctx, f.untrusted, providerTokens("partner-owner", "owner@example.com", ""), f.browser, "en"); err != nil || f.accountOf(t, next.SessionToken) != accountID {
		t.Errorf("after the password sign-in: %+v, %v", next, err)
	}
	f.deliver(t)
	linkedNotices := 0
	for _, message := range f.outbox.To("owner@example.com") {
		if message.Subject == "A new way into your account on Nacho" {
			linkedNotices++
		}
	}
	if linkedNotices != 2 {
		t.Errorf("%d notices of a linked provider, want one per provider", linkedNotices)
	}
	// The same identity once more through the password: linked already, and no second notice.
	again, err := f.signIn.SignInThrough(ctx, f.untrusted, providerTokens("partner-owner", "owner@example.com", ""), f.browser, "en")
	if err != nil || again.SessionToken == "" {
		t.Fatal(again, err)
	}

	// One-time codes: the email alone must not pass over the second factor.
	guarded, _ := f.register(t, "guarded@example.com", "correct horse battery")
	if _, err := f.db.Pool.Exec(ctx, "insert into account_totp (account_id, secret) values ($1, $2)", guarded, f.box.Seal(auth.PurposeTOTPSecret, []byte("12345678901234567890"))); err != nil {
		t.Fatal(err)
	}
	before := len(f.outbox.To("guarded@example.com"))
	result, err = f.signIn.SignInThrough(ctx, f.trusted, providerTokens("sub-guarded", "guarded@example.com", ""), f.browser, "en")
	f.deliver(t)
	if err != nil || !result.Existing || result.LinkSent || result.Pending == "" || len(f.outbox.To("guarded@example.com")) != before {
		t.Errorf("an account with one-time codes: %+v, %v", result, err)
	}
}

// A provider that creates accounts only where the registration allows creates none where nobody registers; an
// address that has an account still links.
func TestAProviderForRegistrationCreatesNoAccountWhereNobodyRegisters(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{Mode: installation.RegistrationOff})
	ctx := context.Background()
	if _, err := f.signIn.SignInThrough(ctx, f.forSignUp, providerTokens("sub-new", "new@example.com", ""), f.browser, "en"); !errors.Is(err, auth.ErrRegistrationClosed) {
		t.Errorf("a new address: %v", err)
	}
	var accounts int
	if err := f.db.Pool.QueryRow(ctx, "select count(*) from accounts where lower(email) = 'new@example.com'").Scan(&accounts); err != nil || accounts != 0 {
		t.Errorf("%d accounts, %v", accounts, err)
	}
	// "all" creates it all the same: the provider decides who may sign in.
	if result, err := f.signIn.SignInThrough(ctx, f.trusted, providerTokens("sub-new", "new@example.com", ""), f.browser, "en"); err != nil || result.SessionToken == "" {
		t.Errorf("a provider for all: %+v, %v", result, err)
	}
	accountID, err := f.signIn.CreateAccount(ctx, "existing@example.com", "en")
	if err != nil {
		t.Fatal(err)
	}
	result, err := f.signIn.SignInThrough(ctx, f.forSignUp, providerTokens("sub-existing", "existing@example.com", ""), f.browser, "en")
	if err != nil || !result.Existing || !result.LinkSent {
		t.Fatalf("an address with an account: %+v, %v (account %v)", result, err, accountID)
	}
	// The link sent to the address links the account, which the provider then signs in: what the two browser cases of
	// "without registration" tested at Keycloak (review of #164).
	confirmed, err := f.signIn.ConfirmIdentity(ctx, f.identityLink(t, "existing@example.com"), f.here())
	if err != nil || confirmed.SessionToken != "" {
		t.Fatalf("ConfirmIdentity: %+v, %v", confirmed, err)
	}
	signedIn, err := f.signIn.SignInThrough(ctx, f.forSignUp, providerTokens("sub-existing", "existing@example.com", ""), f.browser, "en")
	if err != nil || signedIn.SessionToken == "" || f.accountOf(t, signedIn.SessionToken) != accountID {
		t.Errorf("the provider after the link: %+v, %v", signedIn, err)
	}
	if err := f.db.Pool.QueryRow(ctx, "select count(*) from accounts where lower(email) = 'new@example.com' and id <> $1", accountID).Scan(&accounts); err != nil || accounts != 1 {
		t.Errorf("%d accounts for the address the provider for all created, %v", accounts, err)
	}
}

// Unlinking keeps a way to sign in, and ends the sessions signed in through the provider but the one that asks.
func TestUnlinkingKeepsAWayIn(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	ctx := context.Background()
	result, err := f.signIn.SignInThrough(ctx, f.trusted, providerTokens("sub-only", "only@example.com", "s-1"), f.browser, "en")
	if err != nil {
		t.Fatal(err)
	}
	identity, err := f.manager.Authenticate(ctx, requestWith(result.SessionToken))
	if err != nil {
		t.Fatal(err)
	}
	if err := f.signIn.UnlinkIdentity(ctx, identity.AccountID, identity.SessionID, "company", ""); !errors.Is(err, auth.ErrLastWayIn) {
		t.Errorf("the last way in: %v", err)
	}

	accountID, session := f.register(t, "both@example.com", "correct horse battery")
	sessionID := f.sessionOf(t, session)
	intent, err := f.signIn.RequestIdentityLink(ctx, accountID, sessionID, "company", "correct horse battery")
	if err != nil {
		t.Fatal(err)
	}
	if account, asked, ok := f.signIn.LinkIntent(intent, "company"); !ok || account != accountID || asked != sessionID {
		t.Fatalf("LinkIntent: %v %v %v", account, asked, ok)
	}
	if _, _, ok := f.signIn.LinkIntent(intent, "partner"); ok {
		t.Error("an intent for another provider")
	}
	if err := f.signIn.LinkToAccount(ctx, accountID, f.trusted, "sub-only"); !errors.Is(err, auth.ErrIdentityTaken) {
		t.Errorf("an identity another account has: %v", err)
	}
	if err := f.signIn.LinkToAccount(ctx, accountID, f.trusted, "sub-both"); err != nil {
		t.Fatal(err)
	}
	through, err := f.signIn.SignInThrough(ctx, f.trusted, providerTokens("sub-both", "both@example.com", "s-2"), f.browser, "en")
	if err != nil {
		t.Fatal(err)
	}
	if err := f.signIn.UnlinkIdentity(ctx, accountID, sessionID, "company", "correct horse battery"); err != nil {
		t.Fatalf("UnlinkIdentity: %v", err)
	}
	if _, err := f.manager.Authenticate(ctx, requestWith(through.SessionToken)); !errors.Is(err, auth.ErrNoSession) {
		t.Errorf("a session through the unlinked provider outlived it: %v", err)
	}
	if _, err := f.manager.Authenticate(ctx, requestWith(session)); err != nil {
		t.Errorf("the session that asked ended: %v", err)
	}
	if err := f.signIn.UnlinkIdentity(ctx, accountID, sessionID, "company", "correct horse battery"); err == nil {
		t.Error("unlinking twice")
	}
}

// A provider's back-channel report ends only the sessions it follows, of its own sign-in or of the person.
func TestTheBackChannelOfAProviderEndsOnlyItsSessions(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	ctx := context.Background()
	first, _ := f.signIn.SignInThrough(ctx, f.trusted, providerTokens("sub-b", "b@example.com", "shared-sid"), f.browser, "en")
	second, _ := f.signIn.SignInThrough(ctx, f.trusted, providerTokens("sub-b", "b@example.com", "other-sid"), f.browser, "en")
	if err := f.manager.EndByIdentityProvider(ctx, "partner", auth.LogoutToken{SessionID: "shared-sid"}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.manager.Authenticate(ctx, requestWith(first.SessionToken)); err != nil {
		t.Errorf("another provider's report ended the session: %v", err)
	}
	if err := f.manager.EndByIdentityProvider(ctx, "company", auth.LogoutToken{SessionID: "shared-sid"}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.manager.Authenticate(ctx, requestWith(first.SessionToken)); !errors.Is(err, auth.ErrNoSession) {
		t.Errorf("the report of its sign-in: %v", err)
	}
	if _, err := f.manager.Authenticate(ctx, requestWith(second.SessionToken)); err != nil {
		t.Errorf("a report of another sign-in ended this one: %v", err)
	}
	if err := f.manager.EndByIdentityProvider(ctx, "company", auth.LogoutToken{Subject: "sub-b"}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.manager.Authenticate(ctx, requestWith(second.SessionToken)); !errors.Is(err, auth.ErrNoSession) {
		t.Errorf("the report about the person: %v", err)
	}
}

// A session the provider follows renews at it and follows a confirmed address that no other account carries; it ends
// when the provider says so.
func TestASessionAProviderFollowsRenewsAtIt(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	ctx := context.Background()
	f.register(t, "taken@example.com", "correct horse battery")
	tokens := providerTokens("sub-r", "renew@example.com", "sid-r")
	result, err := f.signIn.SignInThrough(ctx, f.trusted, tokens, f.browser, "en")
	if err != nil {
		t.Fatal(err)
	}
	accountID := f.accountOf(t, result.SessionToken)
	expire := func() {
		t.Helper()
		if _, err := f.db.Pool.Exec(ctx, "update sessions set token_expires_at = now() - interval '1 second' where account_id = $1", accountID); err != nil {
			t.Fatal(err)
		}
	}
	email := func() string {
		var value string
		if err := f.db.Pool.QueryRow(ctx, "select email from accounts where id = $1", accountID).Scan(&value); err != nil {
			t.Fatal(err)
		}
		return value
	}
	f.idp.OnRefresh = func(string) (auth.Tokens, error) {
		return providerTokens("sub-r", "taken@example.com", "sid-r"), nil
	}
	expire()
	f.accountOf(t, result.SessionToken)
	if got := email(); got != "renew@example.com" {
		t.Errorf("an address another account carries was followed: %s", got)
	}
	f.idp.OnRefresh = func(string) (auth.Tokens, error) {
		return providerTokens("sub-r", "moved@example.com", "sid-r"), nil
	}
	expire()
	f.accountOf(t, result.SessionToken)
	if got := email(); got != "moved@example.com" {
		t.Errorf("the provider's new address: %s", got)
	}
	// As a change of address: the old address gets a notice, once, even if the sign-in renews again.
	expire()
	f.accountOf(t, result.SessionToken)
	f.deliver(t)
	notices := 0
	for _, message := range f.outbox.To("renew@example.com") {
		if message.Subject == "The email address of your account on Nacho changed" {
			notices++
		}
	}
	if notices != 1 {
		t.Errorf("%d notices to the old address, want 1", notices)
	}
	// An account that carried no address takes the provider's without a notice, which would have nowhere to go.
	if _, err := f.db.Pool.Exec(ctx, "update accounts set email = '' where id = $1", accountID); err != nil {
		t.Fatal(err)
	}
	f.idp.OnRefresh = func(string) (auth.Tokens, error) {
		return providerTokens("sub-r", "found@example.com", "sid-r"), nil
	}
	expire()
	f.accountOf(t, result.SessionToken)
	if got := email(); got != "found@example.com" {
		t.Errorf("the provider's address for an account that carried none: %q", got)
	}
	// The provider ended the sign-in: the session ends at its next renewal.
	f.idp.OnRefresh = nil
	expire()
	if _, err := f.manager.Authenticate(ctx, requestWith(result.SessionToken)); !errors.Is(err, auth.ErrNoSession) {
		t.Errorf("a session the provider no longer renews: %v", err)
	}
}

// Where a renewal changes the address, the request that caused it already goes by the new one: an account that leaves
// the list of the platform admins is none any more, and one that comes onto it is one (docs/specification.md 5.3).
func TestARenewalDecidesAnewWhoIsAPlatformAdmin(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	f.manager.WithPlatformAdmins(installation.PlatformAdmins{"admin@example.com"})
	ctx := context.Background()
	result, err := f.signIn.SignInThrough(ctx, f.trusted, providerTokens("sub-p", "admin@example.com", "sid-p"), f.browser, "en")
	if err != nil {
		t.Fatal(err)
	}
	accountID := f.accountOf(t, result.SessionToken)
	for _, step := range []struct {
		address string
		admin   bool
	}{{"admin@example.com", true}, {"former@example.com", false}, {"admin@example.com", true}} {
		f.idp.OnRefresh = func(string) (auth.Tokens, error) { return providerTokens("sub-p", step.address, "sid-p"), nil }
		if _, err := f.db.Pool.Exec(ctx, "update sessions set token_expires_at = now() - interval '1 second' where account_id = $1", accountID); err != nil {
			t.Fatal(err)
		}
		identity, err := f.manager.Authenticate(ctx, requestWith(result.SessionToken))
		if err != nil || identity.AccountID != accountID || identity.PlatformAdmin != step.admin {
			t.Errorf("the request whose renewal brought %s: %+v, %v; want platform admin %t", step.address, identity, err, step.admin)
		}
	}
}

// One-time codes turned on after a link went make the link hold no more: the email alone must not pass over them.
func TestALinkHoldsNoMoreOnceOneTimeCodesAreOn(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	ctx := context.Background()
	accountID, _ := f.register(t, "late@example.com", "correct horse battery")
	if _, err := f.signIn.SignInThrough(ctx, f.trusted, providerTokens("sub-late", "late@example.com", ""), f.browser, "en"); err != nil {
		t.Fatal(err)
	}
	link := f.identityLink(t, "late@example.com")
	if _, err := f.db.Pool.Exec(ctx, "insert into account_totp (account_id, secret) values ($1, $2)", accountID, f.box.Seal(auth.PurposeTOTPSecret, []byte("12345678901234567890"))); err != nil {
		t.Fatal(err)
	}
	if _, err := f.signIn.ConfirmIdentity(ctx, link, f.here()); !errors.Is(err, auth.ErrLinkInvalid) {
		t.Errorf("a link after one-time codes went on: %v", err)
	}
}

// Only providers the installation still has count as a way in; the session that unlinks the provider it signed in
// through stays, as a session of Nacho's own.
func TestUnlinkingCountsOnlyProvidersThatAreThere(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	ctx := context.Background()
	result, err := f.signIn.SignInThrough(ctx, f.trusted, providerTokens("sub-gone", "gone@example.com", "sid-gone"), f.browser, "en")
	if err != nil {
		t.Fatal(err)
	}
	identity, err := f.manager.Authenticate(ctx, requestWith(result.SessionToken))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Pool.Exec(ctx, "insert into account_identities (account_id, provider, subject) values ($1, 'removed', 'sub-gone')", identity.AccountID); err != nil {
		t.Fatal(err)
	}
	if err := f.signIn.UnlinkIdentity(ctx, identity.AccountID, identity.SessionID, "company", ""); !errors.Is(err, auth.ErrLastWayIn) {
		t.Errorf("a provider the installation no longer has counted as a way in: %v", err)
	}
	if err := f.signIn.LinkToAccount(ctx, identity.AccountID, f.untrusted, "partner-gone"); err != nil {
		t.Fatal(err)
	}
	if err := f.signIn.UnlinkIdentity(ctx, identity.AccountID, identity.SessionID, "company", ""); err != nil {
		t.Fatalf("UnlinkIdentity: %v", err)
	}
	var refresh []byte
	if err := f.db.Pool.QueryRow(ctx, "select refresh_token from sessions where id = $1", identity.SessionID).Scan(&refresh); err != nil || len(refresh) != 0 {
		t.Errorf("the session that unlinked its provider still follows it: %d bytes, %v", len(refresh), err)
	}
	if _, err := f.manager.Authenticate(ctx, requestWith(result.SessionToken)); err != nil {
		t.Errorf("the session that unlinked its provider ended: %v", err)
	}
}

// Where people sign in with no password, an old password confirms nothing: a fresh sign-in does.
func TestWithThePasswordOffAFreshSignInConfirms(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	ctx := context.Background()
	accountID, session := f.register(t, "former@example.com", "correct horse battery")
	sessionID := f.sessionOf(t, session)
	f.signIn.WithProviders(auth.NewProviders([]*auth.Provider{f.trusted, f.untrusted}), false)
	if _, err := f.signIn.RequestIdentityLink(ctx, accountID, sessionID, "company", "wrong horse battery"); err != nil {
		t.Errorf("a fresh session with the password off: %v", err)
	}
	if _, err := f.db.Pool.Exec(ctx, "update sessions set created_at = now() - interval '11 minutes' where id = $1", sessionID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.signIn.RequestIdentityLink(ctx, accountID, sessionID, "company", "correct horse battery"); !errors.Is(err, auth.ErrReauthenticationRequired) {
		t.Errorf("an old session with the old password: %v", err)
	}
}

// A sign-in through the identity of an account whose deletion has begun says so.
func TestAnAccountBeingDeletedSaysSoAtItsProvider(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	ctx := context.Background()
	result, err := f.signIn.SignInThrough(ctx, f.trusted, providerTokens("sub-del", "del@example.com", ""), f.browser, "en")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Pool.Exec(ctx, "update accounts set deleted_at = now() where id = $1", f.accountOf(t, result.SessionToken)); err != nil {
		t.Fatal(err)
	}
	if _, err := f.signIn.SignInThrough(ctx, f.trusted, providerTokens("sub-del", "del@example.com", ""), f.browser, "en"); !errors.Is(err, auth.ErrAccountDeleted) {
		t.Errorf("SignInThrough: %v", err)
	}
}

// A session with a refresh token renews only through the provider that follows it. One whose provider is no longer
// configured, one whose provider does not follow sessions, and one of Keycloak's from a release before (no provider,
// a sign-in name without a colon) end at their next renewal, without asking anybody (docs/specification.md 5.3, phase
// 5; review of #164).
func TestASessionNoConfiguredProviderFollowsEndsAtItsRenewal(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	ctx := context.Background()
	n := 0
	for name, change := range map[string]string{
		"a provider that is gone":             "update sessions set identity_provider = 'gone', keycloak_session_id = 'gone:sid' where id = $1",
		"a provider that only signs in":       "update sessions set identity_provider = 'partner', keycloak_session_id = 'partner:sid' where id = $1",
		"Keycloak's, from a release before":   "update sessions set identity_provider = '', keycloak_session_id = '0b6c7f1e-5d0f-4b8e-9c55-7a1f2d1c9e3a' where id = $1",
		"Keycloak's, brokered to google then": "update sessions set identity_provider = 'google', keycloak_session_id = '' where id = $1",
	} {
		n++
		address := fmt.Sprintf("renewed-%d@example.com", n)
		t.Run(name, func(t *testing.T) {
			result, err := f.signIn.SignInThrough(ctx, f.trusted, providerTokens("sub-"+address, address, "sid"), f.browser, "en")
			if err != nil || result.SessionToken == "" {
				t.Fatalf("SignInThrough: %+v, %v", result, err)
			}
			identity, err := f.manager.Authenticate(ctx, requestWith(result.SessionToken))
			if err != nil {
				t.Fatal(err)
			}
			if _, err := f.db.Pool.Exec(ctx, change, identity.SessionID); err != nil {
				t.Fatal(err)
			}
			if _, err := f.db.Pool.Exec(ctx, "update sessions set token_expires_at = now() - interval '1 second' where id = $1", identity.SessionID); err != nil {
				t.Fatal(err)
			}
			renewals := len(f.idp.Refreshed())
			if _, err := f.manager.Authenticate(ctx, requestWith(result.SessionToken)); !errors.Is(err, auth.ErrNoSession) {
				t.Errorf("the renewal: %v, want the session ended", err)
			}
			if n := len(f.idp.Refreshed()); n != renewals {
				t.Errorf("%d renewals asked of a provider, want none", n-renewals)
			}
			var left int
			if err := f.db.Pool.QueryRow(ctx, "select count(*) from sessions where id = $1", identity.SessionID).Scan(&left); err != nil || left != 0 {
				t.Errorf("%d sessions left, %v", left, err)
			}
		})
	}
}
