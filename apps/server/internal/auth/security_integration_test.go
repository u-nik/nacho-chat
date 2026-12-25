//go:build integration

package auth_test

import (
	"context"
	"encoding/base32"
	"errors"
	"net/url"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// signedIn signs an account in once more and returns the token and the session's ID.
func (f *builtInFixture) signedIn(t *testing.T, address, password string) (string, uuid.UUID) {
	t.Helper()
	result, err := f.signIn.SignIn(context.Background(), address, password)
	if err != nil || result.SessionToken == "" {
		t.Fatalf("SignIn: %+v, %v", result, err)
	}
	return result.SessionToken, f.sessionOf(t, result.SessionToken)
}

func (f *builtInFixture) sessionOf(t *testing.T, token string) uuid.UUID {
	t.Helper()
	identity, err := f.manager.Authenticate(context.Background(), requestWith(token))
	if err != nil {
		t.Fatal(err)
	}
	return identity.SessionID
}

func (f *builtInFixture) lastSubject(t *testing.T, address string) string {
	t.Helper()
	f.deliver(t)
	messages := f.outbox.To(address)
	if len(messages) == 0 {
		t.Fatalf("no email to %s", address)
	}
	return messages[len(messages)-1].Subject
}

// A new password needs the current one, which counts toward the lockout like a sign-in; the other sessions end, the
// one that changed it stays, and the address gets a notice.
func TestChangingThePasswordEndsTheOtherSessions(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	accountID, here := f.register(t, "changer@example.com", "correct horse battery")
	hereID := f.sessionOf(t, here)
	there, _ := f.signedIn(t, "changer@example.com", "correct horse battery")

	if _, err := f.signIn.ChangePassword(ctx, accountID, hereID, "wrong horse battery", "a new horse battery"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("a wrong current password: %v", err)
	}
	if failures := f.failures(t, accountID); failures != 1 {
		t.Errorf("failures after a wrong current password: %d", failures)
	}
	if _, err := f.signIn.ChangePassword(ctx, accountID, hereID, "correct horse battery", "short"); !fieldError(err, "newPassword", "too_short") {
		t.Errorf("a short new password: %v", err)
	}
	if _, err := f.signIn.ChangePassword(ctx, accountID, hereID, "correct horse battery", "Changer@Example.com"); !fieldError(err, "newPassword", "not_allowed") {
		t.Errorf("the address as the new password: %v", err)
	}
	if _, err := f.signIn.ChangePassword(ctx, accountID, hereID, "correct horse battery", "a new horse battery"); err != nil {
		t.Fatalf("ChangePassword: %v", err)
	}
	if failures := f.failures(t, accountID); failures != 0 {
		t.Errorf("failures after the right current password: %d", failures)
	}
	if _, err := f.manager.Authenticate(ctx, requestWith(here)); err != nil {
		t.Errorf("the session that changed the password ended: %v", err)
	}
	if _, err := f.manager.Authenticate(ctx, requestWith(there)); !errors.Is(err, auth.ErrNoSession) {
		t.Errorf("another session outlived the change: %v", err)
	}
	if subject := f.lastSubject(t, "changer@example.com"); !strings.Contains(subject, "password on Nacho was changed") {
		t.Errorf("no notice of the change: %s", subject)
	}
	if _, err := f.signIn.SignIn(ctx, "changer@example.com", "correct horse battery"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("the old password: %v", err)
	}
	f.signedIn(t, "changer@example.com", "a new horse battery")
}

// An account without a password (one that only a provider signs in, or one created from the command line before its
// password) sets one without a current password, but only within ten minutes of signing in.
func TestWithoutAPasswordAChangeNeedsAFreshSignIn(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	accountID, err := f.signIn.CreateAccount(ctx, "fresh@example.com", "en")
	if err != nil {
		t.Fatal(err)
	}
	token, err := f.manager.StartOwn(ctx, accountID)
	if err != nil {
		t.Fatal(err)
	}
	sessionID := f.sessionOf(t, token)
	if _, err := f.db.Pool.Exec(ctx, "update sessions set created_at = now() - interval '11 minutes' where id = $1", sessionID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.signIn.ChangePassword(ctx, accountID, sessionID, "", "a fresh horse battery"); !errors.Is(err, auth.ErrReauthenticationRequired) {
		t.Errorf("a session older than ten minutes: %v", err)
	}
	if _, err := f.db.Pool.Exec(ctx, "update sessions set created_at = now() where id = $1", sessionID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.signIn.ChangePassword(ctx, accountID, sessionID, "", "a fresh horse battery"); err != nil {
		t.Fatalf("a fresh session: %v", err)
	}
	f.signedIn(t, "fresh@example.com", "a fresh horse battery")
	if _, err := f.signIn.ChangePassword(ctx, accountID, sessionID, "", "another horse battery"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("with a password, an empty current one: %v", err)
	}
}

// A new address changes only through the link that went to it; the old address gets a notice, and the answer does
// not tell whether another account carries the address.
func TestAnAddressChangesThroughALinkToIt(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	accountID, session := f.register(t, "old@example.com", "correct horse battery")
	sessionID := f.sessionOf(t, session)
	f.register(t, "taken@example.com", "another horse battery")
	before := len(f.outbox.To("taken@example.com"))

	if err := f.signIn.RequestEmailChange(ctx, accountID, sessionID, "OLD@example.com", "correct horse battery", "en"); !fieldError(err, "email", "reserved") {
		t.Errorf("the current address: %v", err)
	}
	if err := f.signIn.RequestEmailChange(ctx, accountID, sessionID, "new@example.com", "wrong horse battery", "en"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("a wrong password: %v", err)
	}
	if err := f.signIn.RequestEmailChange(ctx, accountID, sessionID, "Taken@example.com", "correct horse battery", "en"); err != nil {
		t.Errorf("an address another account carries: %v", err)
	}
	f.deliver(t)
	if len(f.outbox.To("taken@example.com")) != before {
		t.Error("an address another account carries got an email")
	}
	if err := f.signIn.RequestEmailChange(ctx, accountID, sessionID, "New@example.com", "correct horse battery", "en"); err != nil {
		t.Fatalf("RequestEmailChange: %v", err)
	}
	token := f.link(t, "New@example.com")
	if subject := f.lastSubject(t, "New@example.com"); subject != "Confirm your new email address" {
		t.Errorf("the link's email: %s", subject)
	}
	var email string
	if err := f.db.Pool.QueryRow(ctx, "select email from accounts where id = $1", accountID).Scan(&email); err != nil || email != "old@example.com" {
		t.Errorf("the address before the link: %q, %v", email, err)
	}
	if err := f.signIn.ConfirmEmailChange(ctx, token); err != nil {
		t.Fatalf("ConfirmEmailChange: %v", err)
	}
	if err := f.db.Pool.QueryRow(ctx, "select email from accounts where id = $1", accountID).Scan(&email); err != nil || email != "New@example.com" {
		t.Errorf("the address after the link: %q, %v", email, err)
	}
	if subject := f.lastSubject(t, "old@example.com"); subject != "The email address of your account on Nacho changed" {
		t.Errorf("no notice to the old address: %s", subject)
	}
	if err := f.signIn.ConfirmEmailChange(ctx, token); !errors.Is(err, auth.ErrLinkInvalid) {
		t.Errorf("the link again: %v", err)
	}
	f.signedIn(t, "new@example.com", "correct horse battery")
	if _, err := f.signIn.SignIn(ctx, "old@example.com", "correct horse battery"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("the old address: %v", err)
	}

	// An address that another account took after the link went holds no more.
	if err := f.signIn.RequestEmailChange(ctx, accountID, sessionID, "contested@example.com", "correct horse battery", "en"); err != nil {
		t.Fatal(err)
	}
	contested := f.link(t, "contested@example.com")
	f.register(t, "contested@example.com", "a third horse battery")
	if err := f.signIn.ConfirmEmailChange(ctx, contested); !errors.Is(err, auth.ErrLinkInvalid) {
		t.Errorf("an address taken meanwhile: %v", err)
	}
	for _, other := range []string{"", "garbage"} {
		if err := f.signIn.ConfirmEmailChange(ctx, other); !errors.Is(err, auth.ErrLinkInvalid) {
			t.Errorf("link %q: %v", other, err)
		}
	}
}

// One-time codes go on with a code of the app for the proposed secret and the password; they bring ten recovery codes,
// which new ones replace, and going off removes both.
func TestOneTimeCodesGoOnWithACodeOfTheApp(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	accountID, session := f.register(t, "guarded@example.com", "correct horse battery")
	sessionID := f.sessionOf(t, session)
	otherID, _ := f.register(t, "other@example.com", "another horse battery")

	setup, err := f.signIn.ProposeOneTimeCodes(ctx, accountID)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(setup.URI, "otpauth://totp/Nacho:guarded@example.com?") || !strings.Contains(setup.URI, "secret="+setup.Secret) {
		t.Errorf("the address for the app: %s", setup.URI)
	}
	key, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(setup.Secret)
	if err != nil || len(key) != auth.TOTPSecretBytes {
		t.Fatalf("the secret: %v", err)
	}
	if _, err := f.signIn.EnableOneTimeCodes(ctx, accountID, sessionID, setup.Token, "000000", "correct horse battery"); !fieldError(err, "code", "invalid") {
		t.Errorf("a wrong code: %v", err)
	}
	if _, err := f.signIn.EnableOneTimeCodes(ctx, otherID, sessionID, setup.Token, auth.TOTPNow(key), "another horse battery"); !fieldError(err, "setupToken", "invalid") {
		t.Errorf("the proposal of another account: %v", err)
	}
	if _, err := f.signIn.EnableOneTimeCodes(ctx, accountID, sessionID, setup.Token, auth.TOTPNow(key), "wrong horse battery"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("a wrong password: %v", err)
	}
	codes, err := f.signIn.EnableOneTimeCodes(ctx, accountID, sessionID, setup.Token, auth.TOTPNow(key), "correct horse battery")
	if err != nil || len(codes) != 10 {
		t.Fatalf("EnableOneTimeCodes: %v, %v", codes, err)
	}
	if subject := f.lastSubject(t, "guarded@example.com"); subject != "The two-factor sign-in of your account changed" {
		t.Errorf("no notice: %s", subject)
	}
	security, err := f.signIn.Security(ctx, accountID)
	if err != nil || security.OneTimeCodesSince == nil || security.RecoveryCodesLeft != 10 || security.PasswordChangedAt == nil {
		t.Errorf("Security: %+v, %v", security, err)
	}

	// Signing in asks for the second step now, and a recovery code takes its place once.
	result, err := f.signIn.SignIn(ctx, "guarded@example.com", "correct horse battery")
	if err != nil || result.SecondStep == "" {
		t.Fatalf("SignIn: %+v, %v", result, err)
	}
	if signedIn, err := f.signIn.SecondStep(ctx, result.SecondStep, codes[0]); err != nil || signedIn.SessionToken == "" {
		t.Errorf("a recovery code: %v", err)
	}

	renewed, err := f.signIn.RenewRecoveryCodes(ctx, accountID, sessionID, "correct horse battery")
	if err != nil || len(renewed) != 10 {
		t.Fatalf("RenewRecoveryCodes: %v, %v", renewed, err)
	}
	if subject := f.lastSubject(t, "guarded@example.com"); subject != "The two-factor sign-in of your account changed" || len(f.outbox.To("guarded@example.com")) != 3 {
		t.Errorf("no notice of the new recovery codes: %s", subject)
	}
	result, _ = f.signIn.SignIn(ctx, "guarded@example.com", "correct horse battery")
	if _, err := f.signIn.SecondStep(ctx, result.SecondStep, codes[1]); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("an old recovery code: %v", err)
	}
	if _, err := f.signIn.SecondStep(ctx, result.SecondStep, renewed[1]); err != nil {
		t.Errorf("a new recovery code: %v", err)
	}

	if err := f.signIn.DisableOneTimeCodes(ctx, accountID, sessionID, "wrong horse battery"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("turning off with a wrong password: %v", err)
	}
	if err := f.signIn.DisableOneTimeCodes(ctx, accountID, sessionID, "correct horse battery"); err != nil {
		t.Fatalf("DisableOneTimeCodes: %v", err)
	}
	if security, err := f.signIn.Security(ctx, accountID); err != nil || security.OneTimeCodesSince != nil || security.RecoveryCodesLeft != 0 {
		t.Errorf("Security after turning off: %+v, %v", security, err)
	}
	f.signedIn(t, "guarded@example.com", "correct horse battery")
	if _, err := f.signIn.RenewRecoveryCodes(ctx, accountID, sessionID, "correct horse battery"); err == nil {
		t.Error("recovery codes without one-time codes")
	}
}

// What whoever runs the installation does from the command line: an account that gets a link to set its password,
// removing a second factor that is lost, ending every session.
func TestTheOperatorsCommands(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{Mode: installation.RegistrationOff}, nil)
	ctx := context.Background()
	accountID, err := f.signIn.CreateAccount(ctx, " Made@Example.com ", "en")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.signIn.CreateAccount(ctx, "made@example.com", "en"); !errors.Is(err, auth.ErrAccountExists) {
		t.Errorf("a second account with the address: %v", err)
	}
	if _, err := f.signIn.CreateAccount(ctx, "not an address", "en"); err == nil {
		t.Error("an account for something that is no address")
	}
	if subject := f.lastSubject(t, "Made@Example.com"); subject != "Your account on Nacho" {
		t.Errorf("the link's email: %s", subject)
	}
	if _, err := f.signIn.SetPassword(ctx, f.link(t, "Made@Example.com"), "correct horse battery"); err != nil {
		t.Fatalf("SetPassword: %v", err)
	}
	token, _ := f.signedIn(t, "made@example.com", "correct horse battery")

	key := []byte("12345678901234567890")
	if _, err := f.db.Pool.Exec(ctx, "insert into account_totp (account_id, secret) values ($1, $2)", accountID, f.box.Seal(auth.PurposeTOTPSecret, key)); err != nil {
		t.Fatal(err)
	}
	if id, had, err := f.signIn.RemoveSecondFactor(ctx, "MADE@example.com"); err != nil || id != accountID || !had {
		t.Fatalf("RemoveSecondFactor: %v, %v, %v", id, had, err)
	}
	if _, had, err := f.signIn.RemoveSecondFactor(ctx, "made@example.com"); err != nil || had {
		t.Errorf("RemoveSecondFactor without one-time codes: %v, %v", had, err)
	}
	if subject := f.lastSubject(t, "Made@Example.com"); subject != "The two-factor sign-in of your account changed" {
		t.Errorf("no notice: %s", subject)
	}
	if result, err := f.signIn.SignIn(ctx, "made@example.com", "correct horse battery"); err != nil || result.SecondStep != "" {
		t.Errorf("a sign-in after the removal: %+v, %v", result, err)
	}

	id, ended, err := f.signIn.EndSessions(ctx, "made@example.com")
	if err != nil || id != accountID || ended < 2 {
		t.Fatalf("EndSessions: %v, %d, %v", id, ended, err)
	}
	if _, err := f.manager.Authenticate(ctx, requestWith(token)); !errors.Is(err, auth.ErrNoSession) {
		t.Errorf("a session outlived EndSessions: %v", err)
	}
	for _, unknown := range []func() error{
		func() error { _, _, err := f.signIn.RemoveSecondFactor(ctx, "nobody@example.com"); return err },
		func() error { _, _, err := f.signIn.EndSessions(ctx, "nobody@example.com"); return err },
	} {
		if err := unknown(); !errors.Is(err, auth.ErrNoAccount) {
			t.Errorf("an unknown address: %v", err)
		}
	}
	// An empty address names no account, not one that carries none (review of #164).
	if _, err := f.db.Pool.Exec(ctx, "update accounts set email = '' where id = $1", accountID); err != nil {
		t.Fatal(err)
	}
	for _, empty := range []func() error{
		func() error { _, _, err := f.signIn.RemoveSecondFactor(ctx, " "); return err },
		func() error { _, _, err := f.signIn.EndSessions(ctx, ""); return err },
	} {
		if err := empty(); err == nil || errors.Is(err, auth.ErrNoAccount) {
			t.Errorf("an empty address: %v, want it refused as no address", err)
		}
	}
}

// A link to set the password of an account made by the operator signs nobody in once the account has one-time codes:
// the email alone must not pass over them (review of #164). The password is set all the same.
func TestASetPasswordLinkPassesNoOneTimeCodes(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{Mode: installation.RegistrationOff}, nil)
	ctx := context.Background()
	accountID, err := f.signIn.CreateAccount(ctx, "guarded@example.com", "en")
	if err != nil {
		t.Fatal(err)
	}
	link := f.link(t, "guarded@example.com")
	if _, err := f.db.Pool.Exec(ctx, "insert into account_totp (account_id, secret) values ($1, $2)", accountID, f.box.Seal(auth.PurposeTOTPSecret, []byte("12345678901234567890"))); err != nil {
		t.Fatal(err)
	}
	result, err := f.signIn.SetPassword(ctx, link, "correct horse battery")
	if err != nil || result.SessionToken != "" || result.Reset {
		t.Fatalf("SetPassword: %+v, %v", result, err)
	}
	if signed, err := f.signIn.SignIn(ctx, "guarded@example.com", "correct horse battery"); err != nil || signed.SecondStep == "" {
		t.Errorf("the password, then the code: %+v, %v", signed, err)
	}
}

// A link of the sign-in holds only for its own purpose, and only until it runs out (review of #164): the link to a new
// address sets no password, a link to set or reset a password confirms no address, and an expired link to a new
// address or to set a password changes nothing. An account that carried no address takes a new one without a notice.
func TestALinkHoldsOnlyForItsPurpose(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	accountID, session := f.register(t, "purpose@example.com", "correct horse battery")
	sessionID := f.sessionOf(t, session)
	if err := f.signIn.RequestEmailChange(ctx, accountID, sessionID, "moved@example.com", "correct horse battery", "en"); err != nil {
		t.Fatal(err)
	}
	change := f.link(t, "moved@example.com")
	if _, err := f.signIn.SetPassword(ctx, change, "a password through the wrong link"); !errors.Is(err, auth.ErrLinkInvalid) {
		t.Errorf("the link to a new address used to set a password: %v", err)
	}
	if err := f.signIn.RequestReset(ctx, "purpose@example.com", "en"); err != nil {
		t.Fatal(err)
	}
	reset := f.link(t, "purpose@example.com")
	if err := f.signIn.ConfirmEmailChange(ctx, reset); !errors.Is(err, auth.ErrLinkInvalid) {
		t.Errorf("a reset link used to confirm an address: %v", err)
	}
	if err := f.signIn.Register(ctx, "newcomer@example.com", "", "en"); err != nil {
		t.Fatal(err)
	}
	if err := f.signIn.ConfirmEmailChange(ctx, f.link(t, "newcomer@example.com")); !errors.Is(err, auth.ErrLinkInvalid) {
		t.Errorf("a link to register used to confirm an address: %v", err)
	}
	var email string
	if err := f.db.Pool.QueryRow(ctx, "select email from accounts where id = $1", accountID).Scan(&email); err != nil || email != "purpose@example.com" {
		t.Errorf("the address after links of other purposes: %q, %v", email, err)
	}
	// Both links still hold for their own purpose: the wrong use took neither.
	if result, err := f.signIn.SetPassword(ctx, reset, "a new horse battery"); err != nil || !result.Reset {
		t.Fatalf("the reset link for a reset: %+v, %v", result, err)
	}

	// Expired: the link to a new address, and the link to set the password of an account made by the operator.
	_, session = f.register(t, "late@example.com", "correct horse battery")
	lateID := f.sessionOf(t, session)
	var lateAccount uuid.UUID
	if err := f.db.Pool.QueryRow(ctx, "select id from accounts where email = 'late@example.com'").Scan(&lateAccount); err != nil {
		t.Fatal(err)
	}
	if err := f.signIn.RequestEmailChange(ctx, lateAccount, lateID, "later@example.com", "correct horse battery", "en"); err != nil {
		t.Fatal(err)
	}
	expiredChange := f.link(t, "later@example.com")
	if _, err := f.signIn.CreateAccount(ctx, "made@example.com", "en"); err != nil {
		t.Fatal(err)
	}
	expiredSet := f.link(t, "made@example.com")
	if _, err := f.db.Pool.Exec(ctx, "update email_links set expires_at = now() - interval '1 second'"); err != nil {
		t.Fatal(err)
	}
	if err := f.signIn.ConfirmEmailChange(ctx, expiredChange); !errors.Is(err, auth.ErrLinkInvalid) {
		t.Errorf("an expired link to a new address: %v", err)
	}
	if _, err := f.signIn.SetPassword(ctx, expiredSet, "correct horse battery"); !errors.Is(err, auth.ErrLinkInvalid) {
		t.Errorf("an expired link to set a password: %v", err)
	}
	if _, err := f.signIn.SignIn(ctx, "made@example.com", "correct horse battery"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("a password through an expired link: %v", err)
	}

	// No address before: the new one takes without a notice, which would have nowhere to go.
	if _, err := f.db.Pool.Exec(ctx, "update accounts set email = '' where id = $1", lateAccount); err != nil {
		t.Fatal(err)
	}
	if err := f.signIn.RequestEmailChange(ctx, lateAccount, lateID, "found@example.com", "correct horse battery", "en"); err != nil {
		t.Fatal(err)
	}
	if err := f.signIn.ConfirmEmailChange(ctx, f.link(t, "found@example.com")); err != nil {
		t.Errorf("a new address for an account that carried none: %v", err)
	}
}

// A reset or a new password voids a new address asked for before: whoever asked for it with a password they should not
// have had cannot finish the change after the owner took the account back.
func TestAResetVoidsAPendingAddress(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	accountID, session := f.register(t, "owner@example.com", "correct horse battery")
	sessionID := f.sessionOf(t, session)

	if err := f.signIn.RequestEmailChange(ctx, accountID, sessionID, "intruder@example.com", "correct horse battery", "en"); err != nil {
		t.Fatal(err)
	}
	pending := f.link(t, "intruder@example.com")
	if err := f.signIn.RequestReset(ctx, "owner@example.com", "en"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.signIn.SetPassword(ctx, f.link(t, "owner@example.com"), "a new horse battery"); err != nil {
		t.Fatal(err)
	}
	if err := f.signIn.ConfirmEmailChange(ctx, pending); !errors.Is(err, auth.ErrLinkInvalid) {
		t.Errorf("a new address asked for before the reset: %v", err)
	}

	// The same for a new password in the settings.
	_, sessionID = f.signedIn(t, "owner@example.com", "a new horse battery")
	if err := f.signIn.RequestEmailChange(ctx, accountID, sessionID, "intruder@example.com", "a new horse battery", "en"); err != nil {
		t.Fatal(err)
	}
	pending = f.link(t, "intruder@example.com")
	if _, err := f.signIn.ChangePassword(ctx, accountID, sessionID, "a new horse battery", "a third horse battery"); err != nil {
		t.Fatal(err)
	}
	if err := f.signIn.ConfirmEmailChange(ctx, pending); !errors.Is(err, auth.ErrLinkInvalid) {
		t.Errorf("a new address asked for before the new password: %v", err)
	}
}

// A link that somebody asks for at the moment the account's links go does not stay behind: neither one that replaces a
// link the change is about to remove, nor one to the address the account is just giving up.
func TestNoLinkOutlivesAChangeAtTheSameMoment(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	hold := func(t *testing.T) (pgx.Tx, int) {
		t.Helper()
		tx, err := f.db.Pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = tx.Rollback(ctx) })
		var holder int
		if err := tx.QueryRow(ctx, "select pg_backend_pid()").Scan(&holder); err != nil {
			t.Fatal(err)
		}
		return tx, holder
	}
	links := func(t *testing.T, accountID uuid.UUID) (n int) {
		t.Helper()
		if err := f.db.Pool.QueryRow(ctx, "select count(*) from email_links where account_id = $1", accountID).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	t.Run("replaced", func(t *testing.T) {
		accountID, session := f.register(t, "replaced@example.com", "correct horse battery")
		sessionID := f.sessionOf(t, session)
		if err := f.signIn.RequestReset(ctx, "replaced@example.com", "en"); err != nil {
			t.Fatal(err)
		}
		// The way a pod of the previous release replaces it: without the lock of the account.
		tx, holder := hold(t)
		tag, err := tx.Exec(ctx, "update email_links set id = gen_random_uuid(), token_hash = null where account_id = $1", accountID)
		if err != nil || tag.RowsAffected() != 1 {
			t.Fatalf("replace the link: %d, %v", tag.RowsAffected(), err)
		}
		done := make(chan error, 1)
		go func() {
			_, err := f.signIn.ChangePassword(ctx, accountID, sessionID, "correct horse battery", "a new horse battery")
			done <- err
		}()
		f.waitFor(t, holder)
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		if err := <-done; err != nil {
			t.Fatalf("ChangePassword: %v", err)
		}
		if n := links(t, accountID); n != 0 {
			t.Errorf("%d links are left after the new password, want 0", n)
		}
	})

	t.Run("to the address before", func(t *testing.T) {
		accountID, _ := f.register(t, "before@example.com", "correct horse battery")
		tx, holder := hold(t)
		if _, err := tx.Exec(ctx, "update accounts set email = 'after@example.com' where id = $1", accountID); err != nil {
			t.Fatal(err)
		}
		done := make(chan error, 1)
		go func() { done <- f.signIn.RequestReset(ctx, "before@example.com", "en") }()
		f.waitFor(t, holder)
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		if err := <-done; err != nil {
			t.Fatalf("RequestReset: %v", err)
		}
		if n := links(t, accountID); n != 0 {
			t.Errorf("%d links to the address before, want 0", n)
		}
	})
}

// A locked account changes nothing in its settings, not even with the right password: the lockout holds as at the
// sign-in.
func TestALockedAccountChangesNothing(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	accountID, session := f.register(t, "locked@example.com", "correct horse battery")
	sessionID := f.sessionOf(t, session)
	if _, err := f.db.Pool.Exec(ctx, "update account_credentials set failed_attempts = 10, locked_until = now() + interval '5 minutes' where account_id = $1", accountID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.signIn.ChangePassword(ctx, accountID, sessionID, "correct horse battery", "a new horse battery"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("a new password while locked: %v", err)
	}
	if err := f.signIn.RequestEmailChange(ctx, accountID, sessionID, "elsewhere@example.com", "correct horse battery", "en"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("a new address while locked: %v", err)
	}
	if _, err := f.signIn.SignIn(ctx, "locked@example.com", "correct horse battery"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("the old password works after the attempts: %v", err)
	}
}

// A notice to an old address that will not go out goes, and the address with it: when the mail server refuses it for
// good, and after the last attempt; until then it waits for the next one.
func TestANoticeThatCannotGoLeavesNoAddress(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	moved := func(from, to string) uuid.UUID {
		t.Helper()
		accountID, session := f.register(t, from, "correct horse battery")
		if err := f.signIn.RequestEmailChange(ctx, accountID, f.sessionOf(t, session), to, "correct horse battery", "en"); err != nil {
			t.Fatal(err)
		}
		token := f.link(t, to)
		if err := f.signIn.ConfirmEmailChange(ctx, token); err != nil {
			t.Fatal(err)
		}
		var id uuid.UUID
		if err := f.db.Pool.QueryRow(ctx, "select id from email_notices where account_id = $1", accountID).Scan(&id); err != nil {
			t.Fatal(err)
		}
		if _, err := f.db.Pool.Exec(ctx, "delete from river.river_job where kind = $1", auth.EmailNoticeArgs{}.Kind()); err != nil {
			t.Fatal(err)
		}
		return id
	}
	work := func(id uuid.UUID, attempt int) error {
		return f.moved.Work(ctx, &river.Job[auth.EmailNoticeArgs]{JobRow: &rivertype.JobRow{Attempt: attempt, MaxAttempts: 25}, Args: auth.EmailNoticeArgs{NoticeID: id}})
	}
	left := func(id uuid.UUID) bool {
		t.Helper()
		var n int
		if err := f.db.Pool.QueryRow(ctx, "select count(*) from email_notices where id = $1", id).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n == 1
	}

	refused := moved("closed@example.com", "open@example.com")
	f.outbox.Refuse("closed@example.com")
	var cancel *river.JobCancelError
	if err := work(refused, 1); !errors.As(err, &cancel) {
		t.Errorf("a refused notice: %v", err)
	}
	if left(refused) {
		t.Error("a refused notice keeps the old address")
	}

	unreachable := moved("far@example.com", "near@example.com")
	f.outbox.SetFail(true)
	if err := work(unreachable, 1); err == nil || errors.As(err, &cancel) || !left(unreachable) {
		t.Errorf("the first failed attempt: %v, left %v", err, left(unreachable))
	}
	if err := work(unreachable, 25); err == nil || left(unreachable) {
		t.Errorf("the last failed attempt: %v, left %v", err, left(unreachable))
	}

	// A pod that stops costs no attempt (docs/specification.md 5.9): the notice waits for another, also at the last one,
	// and one that went out while the pod stopped does not go out again.
	f.outbox.SetFail(false)
	stopping := moved("old@example.com", "new@example.com")
	f.outbox.SetFail(true)
	atLast := func(ctx context.Context, sender mail.Sender) error {
		worker := auth.NewEmailNoticeWorker(f.db.Pool, urls.New(&url.URL{Scheme: "https", Host: "chat.example"}), sender)
		return worker.Work(ctx, &river.Job[auth.EmailNoticeArgs]{
			JobRow: &rivertype.JobRow{Attempt: 25, MaxAttempts: 25}, Args: auth.EmailNoticeArgs{NoticeID: stopping},
		})
	}
	stopped, stop := context.WithCancel(ctx)
	if err := atLast(stopped, stoppingMail{Sender: f.outbox, stop: stop}); err == nil || !left(stopping) {
		t.Errorf("an attempt that the stop cut off: %v, left %v", err, left(stopping))
	}
	f.outbox.SetFail(false)
	stopped, stop = context.WithCancel(ctx)
	if err := atLast(stopped, stoppingMail{Sender: f.outbox, stop: stop}); err != nil || left(stopping) {
		t.Errorf("a notice that went out while the pod stopped: %v, left %v", err, left(stopping))
	}
}

// stoppingMail is a mail server during whose answer the pod stops.
type stoppingMail struct {
	mail.Sender
	stop func()
}

func (m stoppingMail) Send(ctx context.Context, message mail.Message) error {
	defer m.stop()
	return m.Sender.Send(ctx, message)
}
