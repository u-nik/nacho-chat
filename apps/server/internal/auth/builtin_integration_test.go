//go:build integration

package auth_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/prometheus/client_golang/prometheus/testutil"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail/mailtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// builtInFixture is the built-in sign-in against a database of its own, with the jobs that send its emails run by
// hand into an outbox.
type builtInFixture struct {
	*fixture
	box      *secret.Box
	passkeys *auth.Passkeys
	signIn   *auth.BuiltIn
	outbox   *mailtest.Outbox
	links    *auth.SignInMailWorker
	notices  *auth.SignInNoticeWorker
	moved    *auth.EmailNoticeWorker
}

var testParams = auth.PasswordParams{Memory: 64, Passes: 1, Lanes: 1, SaltLen: 16, KeyLen: 32}

func newBuiltIn(t *testing.T, registration installation.Registration, captcha *auth.Captcha) *builtInFixture {
	t.Helper()
	f := newFixture(t)
	box, err := secret.NewBox([][]byte{bytes.Repeat([]byte{3}, 32)})
	if err != nil {
		t.Fatal(err)
	}
	jobs := f.jobs
	passwords, err := auth.NewPasswords(testParams)
	if err != nil {
		t.Fatal(err)
	}
	public := urls.New(&url.URL{Scheme: "https", Host: "chat.example"})
	outbox := &mailtest.Outbox{}
	passkeys, err := auth.NewPasskeys(public)
	if err != nil {
		t.Fatal(err)
	}
	return &builtInFixture{
		fixture:  f,
		box:      box,
		passkeys: passkeys,
		signIn:   auth.NewBuiltIn(f.db.Pool, f.manager, passwords, captcha, box, jobs, registration).WithPasskeys(passkeys),
		outbox:   outbox,
		links:    auth.NewSignInMailWorker(f.db.Pool, public, outbox),
		notices:  auth.NewSignInNoticeWorker(f.db.Pool, public, outbox),
		moved:    auth.NewEmailNoticeWorker(f.db.Pool, public, outbox),
	}
}

// deliver runs the queued email jobs of the sign-in, as worker would, and removes them from the queue.
func (f *builtInFixture) deliver(t *testing.T) {
	t.Helper()
	ctx := context.Background()
	rows, err := f.db.Pool.Query(ctx, `with taken as (delete from river.river_job where kind in ($1, $2, $3) returning id, kind, args)
		select kind, args from taken order by id`,
		auth.SignInLinkArgs{}.Kind(), auth.SignInNoticeArgs{}.Kind(), auth.EmailNoticeArgs{}.Kind())
	if err != nil {
		t.Fatal(err)
	}
	type job struct {
		kind string
		args []byte
	}
	jobs, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (job, error) {
		var j job
		return j, row.Scan(&j.kind, &j.args)
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, j := range jobs {
		switch j.kind {
		case auth.SignInLinkArgs{}.Kind():
			var args auth.SignInLinkArgs
			if err := decodeArgs(j.args, &args); err != nil {
				t.Fatal(err)
			}
			if err := f.links.Work(ctx, &river.Job[auth.SignInLinkArgs]{Args: args}); err != nil {
				t.Fatalf("send link: %v", err)
			}
		case auth.EmailNoticeArgs{}.Kind():
			var args auth.EmailNoticeArgs
			if err := decodeArgs(j.args, &args); err != nil {
				t.Fatal(err)
			}
			if err := f.moved.Work(ctx, &river.Job[auth.EmailNoticeArgs]{JobRow: &rivertype.JobRow{Attempt: 1, MaxAttempts: 25}, Args: args}); err != nil {
				t.Fatalf("send notice to the old address: %v", err)
			}
		default:
			var args auth.SignInNoticeArgs
			if err := decodeArgs(j.args, &args); err != nil {
				t.Fatal(err)
			}
			if err := f.notices.Work(ctx, &river.Job[auth.SignInNoticeArgs]{Args: args}); err != nil {
				t.Fatalf("send notice: %v", err)
			}
		}
	}
}

var linkPattern = regexp.MustCompile(`https://chat\.example/(create-password|reset-password|confirm-email)#([A-Za-z0-9_-]+)`)

// link returns the secret of the newest link in an email to address.
func (f *builtInFixture) link(t *testing.T, address string) string {
	t.Helper()
	f.deliver(t)
	messages := f.outbox.To(address)
	for i := len(messages) - 1; i >= 0; i-- {
		if match := linkPattern.FindStringSubmatch(messages[i].Body); match != nil {
			return match[2]
		}
	}
	t.Fatalf("no email with a link to %s", address)
	return ""
}

// register goes the whole way: the request, the link, the password. It returns the account and the session's token.
func (f *builtInFixture) register(t *testing.T, address, password string) (uuid.UUID, string) {
	t.Helper()
	ctx := context.Background()
	if err := f.signIn.Register(ctx, address, "", "en"); err != nil {
		t.Fatalf("Register: %v", err)
	}
	result, err := f.signIn.SetPassword(ctx, f.link(t, address), password)
	if err != nil || result.SessionToken == "" {
		t.Fatalf("SetPassword: %+v, %v", result, err)
	}
	identity, err := f.manager.Authenticate(ctx, requestWith(result.SessionToken))
	if err != nil {
		t.Fatal(err)
	}
	return identity.AccountID, result.SessionToken
}

func fieldError(err error, field, code string) bool {
	var apiErr *apierror.Error
	if !errors.As(err, &apiErr) {
		return false
	}
	for _, f := range apiErr.Fields {
		if f.Field == field && f.Code == code {
			return true
		}
	}
	return false
}

// Registering: a link to the address, and only the link leads to the password; the account exists from then on, with
// its address confirmed, and the browser is signed in. The link holds once.
func TestRegisteringGoesThroughALinkToTheAddress(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	if err := f.signIn.Register(ctx, "Ada@Example.com", "", "de"); err != nil {
		t.Fatal(err)
	}
	var accounts int
	if err := f.db.Pool.QueryRow(ctx, "select count(*) from accounts").Scan(&accounts); err != nil || accounts != 0 {
		t.Fatalf("%d accounts before the link was used, %v", accounts, err)
	}
	token := f.link(t, "Ada@Example.com")
	messages := f.outbox.To("Ada@Example.com")
	if len(messages) != 1 || !strings.Contains(messages[0].Subject, "Bestätige") {
		t.Errorf("the email to register: %+v", messages)
	}
	var stored []byte
	if err := f.db.Pool.QueryRow(ctx, "select token_hash from email_links").Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if hash, _ := secret.HashToken(token); !bytes.Equal(hash, stored) || bytes.Contains(stored, []byte(token)) {
		t.Error("the link is stored otherwise than as the hash of its secret")
	}

	// A password the rules refuse leaves the link as it was.
	if _, err := f.signIn.SetPassword(ctx, token, "short"); !fieldError(err, "password", apierror.FieldTooShort) {
		t.Errorf("a short password: %v", err)
	}
	if _, err := f.signIn.SetPassword(ctx, token, "ada@example.com"); !fieldError(err, "password", apierror.FieldNotAllowed) {
		t.Errorf("the address as password: %v", err)
	}
	result, err := f.signIn.SetPassword(ctx, token, "correct horse battery")
	if err != nil || result.SessionToken == "" || result.Reset {
		t.Fatalf("SetPassword: %+v, %v", result, err)
	}
	identity, err := f.manager.Authenticate(ctx, requestWith(result.SessionToken))
	if err != nil {
		t.Fatal(err)
	}
	var email string
	var confirmed time.Time
	if err := f.db.Pool.QueryRow(ctx, "select email, email_confirmed_at from accounts where id = $1", identity.AccountID).Scan(&email, &confirmed); err != nil {
		t.Fatal(err)
	}
	if email != "Ada@Example.com" || time.Since(confirmed) > time.Minute {
		t.Errorf("account %q, confirmed %v", email, confirmed)
	}
	if _, err := f.signIn.SetPassword(ctx, token, "correct horse battery"); !errors.Is(err, auth.ErrLinkInvalid) {
		t.Errorf("the link a second time: %v", err)
	}
	if _, err := f.signIn.SetPassword(ctx, "not-a-link", "correct horse battery"); !errors.Is(err, auth.ErrLinkInvalid) {
		t.Errorf("a made-up link: %v", err)
	}
}

// The answer does not say whether the address has an account: the address that has one gets a notice instead of a
// link. A second request replaces the first link.
func TestRegisteringAnAddressWithAnAccountSendsANoticeInstead(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	f.register(t, "taken@example.com", "correct horse battery")
	if err := f.signIn.Register(ctx, "TAKEN@example.com", "", "en"); err != nil {
		t.Fatalf("the answer for an address with an account: %v", err)
	}
	f.deliver(t)
	messages := f.outbox.To("taken@example.com")
	if last := messages[len(messages)-1]; !strings.Contains(last.Subject, "already have an account") || linkPattern.MatchString(last.Body) {
		t.Errorf("the second email: %s / %s", last.Subject, last.Body)
	}

	// Two requests for one address: the first link no longer holds.
	if err := f.signIn.Register(ctx, "twice@example.com", "", "en"); err != nil {
		t.Fatal(err)
	}
	first := f.link(t, "twice@example.com")
	if err := f.signIn.Register(ctx, "twice@example.com", "", "en"); err != nil {
		t.Fatal(err)
	}
	second := f.link(t, "twice@example.com")
	if _, err := f.signIn.SetPassword(ctx, first, "correct horse battery"); !errors.Is(err, auth.ErrLinkInvalid) {
		t.Errorf("the replaced link: %v", err)
	}
	if _, err := f.signIn.SetPassword(ctx, second, "correct horse battery"); err != nil {
		t.Errorf("the newer link: %v", err)
	}
}

// At most five emails of the sign-in go to an address in an hour; the answer stays the same.
func TestAtMostFiveEmailsGoToAnAddressInAnHour(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	for range 7 {
		if err := f.signIn.Register(ctx, "flood@example.com", "", "en"); err != nil {
			t.Fatal(err)
		}
		f.deliver(t)
	}
	if n := len(f.outbox.To("flood@example.com")); n != 5 {
		t.Errorf("%d emails, want 5", n)
	}
	var hashed []byte
	if err := f.db.Pool.QueryRow(ctx, "select address_hash from email_sends").Scan(&hashed); err != nil || bytes.Contains(hashed, []byte("flood")) {
		t.Errorf("the count names the address: %v", err)
	}
	// An hour later the count starts over.
	if _, err := f.db.Pool.Exec(ctx, "update email_sends set window_started_at = now() - interval '61 minutes'"); err != nil {
		t.Fatal(err)
	}
	if err := f.signIn.RequestReset(ctx, "flood@example.com", "en"); err != nil {
		t.Fatal(err)
	}
	if err := f.signIn.Register(ctx, "flood@example.com", "", "en"); err != nil {
		t.Fatal(err)
	}
	f.deliver(t)
	if n := len(f.outbox.To("flood@example.com")); n != 6 {
		t.Errorf("%d emails after the hour, want 6", n)
	}
}

// Who may register follows registration.mode; an address whose lower case is another one's is refused.
func TestWhoMayRegister(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	off := newBuiltIn(t, installation.Registration{Mode: installation.RegistrationOff}, nil)
	if err := off.signIn.Register(ctx, "ada@example.com", "", "en"); !errors.Is(err, auth.ErrRegistrationClosed) {
		t.Errorf("registration off: %v", err)
	}
	domains := newBuiltIn(t, installation.Registration{Mode: installation.RegistrationDomains, Domains: []string{"example.com"}}, nil)
	if err := domains.signIn.Register(ctx, "ada@other.example", "", "en"); !fieldError(err, "email", apierror.FieldNotAllowed) {
		t.Errorf("another domain: %v", err)
	}
	if err := domains.signIn.Register(ctx, "ada@EXAMPLE.com", "", "en"); err != nil {
		t.Errorf("a listed domain: %v", err)
	}
	for _, address := range []string{"admin@İnternal.example", "\u212Aelvin@example.com", "ada@bücher.example", "nope"} {
		if err := domains.signIn.Register(ctx, address, "", "en"); err == nil {
			t.Errorf("%q could register", address)
		}
	}
}

// A solved captcha counts once per installation; without one the registration is refused.
func TestACaptchaCountsOnce(t *testing.T) {
	t.Parallel()
	captcha, err := auth.NewCaptcha([]byte("0123456789abcdef0123456789abcdef"), 6, 15*time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	f := newBuiltIn(t, installation.Registration{}, captcha)
	ctx := context.Background()
	payload, err := auth.SolveCaptcha(captcha)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.signIn.Register(ctx, "bot@example.com", "", "en"); !errors.Is(err, auth.ErrCaptcha) {
		t.Errorf("without a solution: %v", err)
	}
	if err := f.signIn.Register(ctx, "bot@example.com", payload, "en"); err != nil {
		t.Fatalf("with a solution: %v", err)
	}
	if err := f.signIn.Register(ctx, "bot2@example.com", payload, "en"); !errors.Is(err, auth.ErrCaptcha) {
		t.Errorf("the same solution again: %v", err)
	}
}

// signing in: a wrong password counts, ten in a row lock the account, during the lockout not even the right one gets
// in, and an unknown address answers like a wrong password.
func TestTheLockoutAfterTenFailures(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	accountID, _ := f.register(t, "guarded@example.com", "correct horse battery")
	if _, err := f.signIn.SignIn(ctx, "nobody@example.com", "correct horse battery"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("an unknown address: %v", err)
	}
	for i := range 9 {
		if _, err := f.signIn.SignIn(ctx, "guarded@example.com", "wrong password"); !errors.Is(err, auth.ErrInvalidCredentials) {
			t.Fatalf("failure %d: %v", i+1, err)
		}
	}
	// Nine failures: the right one still gets in, and the count starts over.
	if result, err := f.signIn.SignIn(ctx, "Guarded@Example.com", "correct horse battery"); err != nil || result.SessionToken == "" {
		t.Fatalf("after nine failures: %+v, %v", result, err)
	}
	for range 10 {
		_, _ = f.signIn.SignIn(ctx, "guarded@example.com", "wrong password")
	}
	var lockedUntil time.Time
	if err := f.db.Pool.QueryRow(ctx, "select locked_until from account_credentials where account_id = $1", accountID).Scan(&lockedUntil); err != nil {
		t.Fatal(err)
	}
	if wait := time.Until(lockedUntil); wait < 50*time.Second || wait > time.Minute+5*time.Second {
		t.Errorf("locked for %v, want a minute", wait)
	}
	if _, err := f.signIn.SignIn(ctx, "guarded@example.com", "correct horse battery"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("the right password during the lockout: %v", err)
	}
	// Every further failure adds a minute, 15 at most.
	if _, err := f.db.Pool.Exec(ctx, "update account_credentials set locked_until = now() - interval '1 second', failed_attempts = 30 where account_id = $1", accountID); err != nil {
		t.Fatal(err)
	}
	_, _ = f.signIn.SignIn(ctx, "guarded@example.com", "wrong password")
	if err := f.db.Pool.QueryRow(ctx, "select locked_until from account_credentials where account_id = $1", accountID).Scan(&lockedUntil); err != nil {
		t.Fatal(err)
	}
	if wait := time.Until(lockedUntil); wait < 14*time.Minute || wait > 15*time.Minute+5*time.Second {
		t.Errorf("locked for %v, want 15 minutes", wait)
	}
	// Every refusal counts for the alert on failed sign-ins, the unknown address and the lockout as well; the sign-in
	// that went through does not.
	if got := testutil.ToFloat64(f.signIn); got != 22 {
		t.Errorf("%v refused sign-ins counted, want 22", got)
	}
}

// Signing in makes a new session; its sign-in has a name of its own, so that signing out ends the desktop app's copy
// with it.
func TestASessionOfTheBuiltInSignInEndsWithItsCopy(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	f.register(t, "copied@example.com", "correct horse battery")
	result, err := f.signIn.SignIn(ctx, "copied@example.com", "correct horse battery")
	if err != nil {
		t.Fatal(err)
	}
	browser, err := f.manager.Authenticate(ctx, requestWith(result.SessionToken))
	if err != nil {
		t.Fatal(err)
	}
	verifier := strings.Repeat("w", 43)
	sum := sha256.Sum256([]byte(verifier))
	code, _, err := f.manager.IssueAppCode(ctx, browser.SessionID, base64.RawURLEncoding.EncodeToString(sum[:]))
	if err != nil {
		t.Fatal(err)
	}
	app, err := f.manager.StartFromAppCode(ctx, code, verifier)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.manager.End(ctx, browser.SessionID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.manager.Authenticate(ctx, requestWith(app)); !errors.Is(err, auth.ErrNoSession) {
		t.Errorf("the app's copy outlived the sign-out: %v", err)
	}
}

// A reset: a link to an account's address, a new password, every session ends, a notice goes to the address, and
// nobody is signed in by it. An address without an account gets nothing, and the answer is the same.
func TestAResetEndsEverySession(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	_, session := f.register(t, "forgetful@example.com", "correct horse battery")
	if err := f.signIn.RequestReset(ctx, "nobody@example.com", "en"); err != nil {
		t.Errorf("an address without an account: %v", err)
	}
	if err := f.signIn.RequestReset(ctx, "Forgetful@example.com", "en"); err != nil {
		t.Fatal(err)
	}
	token := f.link(t, "forgetful@example.com")
	if len(f.outbox.To("nobody@example.com")) != 0 {
		t.Error("an address without an account got an email")
	}
	result, err := f.signIn.SetPassword(ctx, token, "a new horse battery")
	if err != nil || !result.Reset || result.SessionToken != "" {
		t.Fatalf("SetPassword: %+v, %v", result, err)
	}
	if _, err := f.manager.Authenticate(ctx, requestWith(session)); !errors.Is(err, auth.ErrNoSession) {
		t.Errorf("a session outlived the reset: %v", err)
	}
	f.deliver(t)
	messages := f.outbox.To("forgetful@example.com")
	if last := messages[len(messages)-1]; !strings.Contains(last.Subject, "password on Nacho was changed") {
		t.Errorf("no notice of the change: %s", last.Subject)
	}
	if _, err := f.signIn.SignIn(ctx, "forgetful@example.com", "correct horse battery"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("the old password: %v", err)
	}
	if result, err := f.signIn.SignIn(ctx, "forgetful@example.com", "a new horse battery"); err != nil || result.SessionToken == "" {
		t.Errorf("the new password: %+v, %v", result, err)
	}

	// A link that ran out holds no more.
	if err := f.signIn.RequestReset(ctx, "forgetful@example.com", "en"); err != nil {
		t.Fatal(err)
	}
	late := f.link(t, "forgetful@example.com")
	if _, err := f.db.Pool.Exec(ctx, "update email_links set expires_at = now() - interval '1 second'"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.signIn.SetPassword(ctx, late, "yet another battery"); !errors.Is(err, auth.ErrLinkInvalid) {
		t.Errorf("an expired link: %v", err)
	}
}

// With one-time codes the password leads to the second step; the code counts once, a wrong one counts toward the
// lockout, and a recovery code takes the code's place once.
func TestTheSecondStepTakesAOneTimeCodeOrARecoveryCode(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	accountID, _ := f.register(t, "careful@example.com", "correct horse battery")
	key := []byte("12345678901234567890")
	if _, err := f.db.Pool.Exec(ctx, "insert into account_totp (account_id, secret) values ($1, $2)", accountID, f.box.Seal(auth.PurposeTOTPSecret, key)); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Pool.Exec(ctx, "insert into account_recovery_codes (account_id, code_hash) values ($1, $2)", accountID, auth.HashRecoveryCode(accountID, "ab3def4gh2")); err != nil {
		t.Fatal(err)
	}
	firstStep := func() string {
		t.Helper()
		result, err := f.signIn.SignIn(ctx, "careful@example.com", "correct horse battery")
		if err != nil || result.SecondStep == "" || result.SessionToken != "" {
			t.Fatalf("password of an account with one-time codes: %+v, %v", result, err)
		}
		return result.SecondStep
	}
	step := firstStep()
	if _, err := f.signIn.SecondStep(ctx, step, "000000"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("a wrong code: %v", err)
	}
	code := auth.TOTPNow(key)
	signedIn, err := f.signIn.SecondStep(ctx, step, code)
	if err != nil || signedIn.SessionToken == "" {
		t.Fatalf("the right code: %v", err)
	}
	if _, err := f.signIn.SecondStep(ctx, firstStep(), code); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("the same code again: %v", err)
	}
	if signedIn, err := f.signIn.SecondStep(ctx, firstStep(), "AB3D-EF4G H2"); err != nil || signedIn.SessionToken == "" {
		t.Errorf("a recovery code: %v", err)
	}
	var failures int
	if err := f.db.Pool.QueryRow(ctx, "select failed_attempts from account_credentials where account_id = $1", accountID).Scan(&failures); err != nil || failures != 0 {
		t.Errorf("failures after a sign-in: %d, %v", failures, err)
	}
	if _, err := f.signIn.SecondStep(ctx, firstStep(), "ab3def4gh2"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("the recovery code again: %v", err)
	}
	for _, sealed := range []string{"", "garbage", base64.RawURLEncoding.EncodeToString([]byte("forged"))} {
		if _, err := f.signIn.SecondStep(ctx, sealed, code); !errors.Is(err, auth.ErrSecondStepExpired) {
			t.Errorf("second step %q: %v", sealed, err)
		}
	}
}

func decodeArgs(raw []byte, args any) error {
	return json.Unmarshal(raw, args)
}

func (f *builtInFixture) failures(t *testing.T, accountID uuid.UUID) int {
	t.Helper()
	var n int
	if err := f.db.Pool.QueryRow(context.Background(), "select failed_attempts from account_credentials where account_id = $1", accountID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// Attempts at once do not outrun the lockout: each counts before its password is checked, and once ten have counted,
// the others are refused unchecked (review of phase 2).
func TestABurstOfSignInsStopsAtTheLockout(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	accountID, _ := f.register(t, "burst@example.com", "correct horse battery")
	var wg sync.WaitGroup
	results := make(chan error, 40)
	for i := range 40 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := f.signIn.SignIn(ctx, "burst@example.com", fmt.Sprintf("wrong password %d", i))
			results <- err
		}()
	}
	wg.Wait()
	close(results)
	for err := range results {
		if !errors.Is(err, auth.ErrInvalidCredentials) {
			t.Errorf("an attempt of the burst: %v", err)
		}
	}
	if n := f.failures(t, accountID); n != 10 {
		t.Errorf("%d attempts counted, want the 10 the lockout lets through", n)
	}
	if _, err := f.signIn.SignIn(ctx, "burst@example.com", "correct horse battery"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("the right password right after the burst: %v", err)
	}
}

// The second step holds the same line: codes tried at once take their turns and stop at the lockout; and a password
// reset between the two steps ends the step.
func TestTheSecondStepStopsAtTheLockoutAndEndsWithAReset(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	accountID, _ := f.register(t, "steps@example.com", "correct horse battery")
	key := []byte("12345678901234567890")
	if _, err := f.db.Pool.Exec(ctx, "insert into account_totp (account_id, secret) values ($1, $2)", accountID, f.box.Seal(auth.PurposeTOTPSecret, key)); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Pool.Exec(ctx, "update account_credentials set failed_attempts = 3, last_failed_at = now() where account_id = $1", accountID); err != nil {
		t.Fatal(err)
	}
	result, err := f.signIn.SignIn(ctx, "steps@example.com", "correct horse battery")
	if err != nil || result.SecondStep == "" {
		t.Fatalf("first step: %+v, %v", result, err)
	}
	// The right password takes back only its own attempt: whoever guesses codes cannot reset the count with it.
	if n := f.failures(t, accountID); n != 3 {
		t.Errorf("%d attempts counted after the password, want the 3 before it", n)
	}
	var wg sync.WaitGroup
	for i := range 30 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = f.signIn.SecondStep(ctx, result.SecondStep, fmt.Sprintf("%06d", 100000+i))
		}()
	}
	wg.Wait()
	if n := f.failures(t, accountID); n != 10 {
		t.Errorf("%d attempts counted after the burst of codes, want 10", n)
	}
	if _, err := f.signIn.SecondStep(ctx, result.SecondStep, auth.TOTPNow(key)); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("the right code during the lockout: %v", err)
	}

	// After the lockout, a reset between the two steps ends the step.
	if _, err := f.db.Pool.Exec(ctx, "update account_credentials set failed_attempts = 0, locked_until = null where account_id = $1", accountID); err != nil {
		t.Fatal(err)
	}
	result, err = f.signIn.SignIn(ctx, "steps@example.com", "correct horse battery")
	if err != nil {
		t.Fatal(err)
	}
	if err := f.signIn.RequestReset(ctx, "steps@example.com", "en"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.signIn.SetPassword(ctx, f.link(t, "steps@example.com"), "a new horse battery"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.signIn.SecondStep(ctx, result.SecondStep, auth.TOTPNow(key)); !errors.Is(err, auth.ErrSecondStepExpired) {
		t.Errorf("the second step after a reset: %v", err)
	}
}

// Every sign-in with a code seals the secret anew with the newest key: once a rotation removes the old key, the codes
// of an account that signed in meanwhile still work. One that did not gets its code refused, and a recovery code still
// signs it in.
func TestASignInWithACodeSealsTheSecretWithTheNewestKey(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	oldKey, newKey := bytes.Repeat([]byte{3}, 32), bytes.Repeat([]byte{4}, 32)
	signInWith := func(keys ...[]byte) *auth.BuiltIn {
		box, err := secret.NewBox(keys)
		if err != nil {
			t.Fatal(err)
		}
		passwords, err := auth.NewPasswords(testParams)
		if err != nil {
			t.Fatal(err)
		}
		return auth.NewBuiltIn(f.db.Pool, f.manager, passwords, nil, box, f.jobs, installation.Registration{})
	}
	key := []byte("12345678901234567890")
	accounts := map[string]uuid.UUID{}
	for _, address := range []string{"active@example.com", "away@example.com"} {
		accountID, _ := f.register(t, address, "correct horse battery")
		accounts[address] = accountID
		if _, err := f.db.Pool.Exec(ctx, "insert into account_totp (account_id, secret) values ($1, $2)", accountID, f.box.Seal(auth.PurposeTOTPSecret, key)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := f.db.Pool.Exec(ctx, "insert into account_recovery_codes (account_id, code_hash) values ($1, $2)", accounts["away@example.com"], auth.HashRecoveryCode(accounts["away@example.com"], "ab3def4gh2")); err != nil {
		t.Fatal(err)
	}
	codeStep := func(signIn *auth.BuiltIn, address, code string) error {
		t.Helper()
		result, err := signIn.SignIn(ctx, address, "correct horse battery")
		if err != nil || result.SecondStep == "" {
			t.Fatalf("SignIn %s: %+v, %v", address, result, err)
		}
		_, err = signIn.SecondStep(ctx, result.SecondStep, code)
		return err
	}

	// While both keys are there, the active account signs in with a code.
	if err := codeStep(signInWith(newKey, oldKey), "active@example.com", auth.TOTPNow(key)); err != nil {
		t.Fatalf("a code while both keys are there: %v", err)
	}
	// The old key is gone.
	onlyNew := signInWith(newKey)
	if _, err := f.db.Pool.Exec(ctx, "update account_totp set last_step = 0 where account_id = $1", accounts["active@example.com"]); err != nil {
		t.Fatal(err)
	}
	if err := codeStep(onlyNew, "active@example.com", auth.TOTPNow(key)); err != nil {
		t.Errorf("a code after the rotation, for an account that signed in meanwhile: %v", err)
	}
	if err := codeStep(onlyNew, "away@example.com", auth.TOTPNow(key)); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("a code after the rotation, for an account that did not sign in: %v", err)
	}
	if err := codeStep(onlyNew, "away@example.com", "ab3def4gh2"); err != nil {
		t.Errorf("a recovery code after the rotation: %v", err)
	}
}

// The right password of an account with one-time codes does not lock out its own code: with nine failures before it,
// or thirteen whose lockout has run out, the password and the right code still sign in (review of #164). The failures
// before it end only with the code.
func TestTheRightPasswordDoesNotLockOutItsCode(t *testing.T) {
	t.Parallel()
	for _, before := range []int{9, 13} {
		t.Run(fmt.Sprintf("%d failures before", before), func(t *testing.T) {
			f := newBuiltIn(t, installation.Registration{}, nil)
			ctx := context.Background()
			accountID, _ := f.register(t, "owner@example.com", "correct horse battery")
			key := []byte("12345678901234567890")
			if _, err := f.db.Pool.Exec(ctx, "insert into account_totp (account_id, secret) values ($1, $2)", accountID, f.box.Seal(auth.PurposeTOTPSecret, key)); err != nil {
				t.Fatal(err)
			}
			_, err := f.db.Pool.Exec(ctx, `update account_credentials set failed_attempts = $2, last_failed_at = now(),
				locked_until = now() - interval '1 second' where account_id = $1`, accountID, before)
			if err != nil {
				t.Fatal(err)
			}
			result, err := f.signIn.SignIn(ctx, "owner@example.com", "correct horse battery")
			if err != nil || result.SecondStep == "" {
				t.Fatalf("the right password: %+v, %v", result, err)
			}
			if n := f.failures(t, accountID); n != before {
				t.Errorf("%d attempts counted after the right password, want %d", n, before)
			}
			signedIn, err := f.signIn.SecondStep(ctx, result.SecondStep, auth.TOTPNow(key))
			if err != nil || signedIn.SessionToken == "" {
				t.Fatalf("the right code: %v", err)
			}
			if n := f.failures(t, accountID); n != 0 {
				t.Errorf("%d attempts counted after the sign-in, want 0", n)
			}
		})
	}
}

// Failures are forgotten twelve hours after the last one, as Keycloak's realm forgot them (docs/specification.md 5.3).
func TestFailuresAreForgottenTwelveHoursAfterTheLast(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	accountID, _ := f.register(t, "forgetful@example.com", "correct horse battery")
	for _, tc := range []struct {
		ago  string
		want int
	}{{"13 hours", 1}, {"11 hours", 13}} {
		_, err := f.db.Pool.Exec(ctx, `update account_credentials set failed_attempts = 12, locked_until = null,
			last_failed_at = now() - $2::interval where account_id = $1`, accountID, tc.ago)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.signIn.SignIn(ctx, "forgetful@example.com", "wrong password"); !errors.Is(err, auth.ErrInvalidCredentials) {
			t.Fatalf("a wrong password: %v", err)
		}
		var locked bool
		if err := f.db.Pool.QueryRow(ctx, "select coalesce(locked_until > now(), false) from account_credentials where account_id = $1", accountID).Scan(&locked); err != nil {
			t.Fatal(err)
		}
		if n := f.failures(t, accountID); n != tc.want || locked != (tc.want >= 10) {
			t.Errorf("twelve failures, the last %s ago, and one more: %d counted, locked %t; want %d", tc.ago, n, locked, tc.want)
		}
	}
}

// waitFor returns once somebody waits for a lock that the session holder of the database has.
func (f *builtInFixture) waitFor(t *testing.T, holder int) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		var waiting int
		if err := f.db.Pool.QueryRow(context.Background(), "select count(*) from pg_stat_activity where $1 = any(pg_blocking_pids(pid))", holder).Scan(&waiting); err != nil {
			t.Fatal(err)
		}
		if waiting > 0 {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("nobody waited for the lock")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// A sign-in that ends locks the account before its password and its one-time codes, as a reset and the settings do
// (AGENTS.md): one that comes while a reset holds the account waits for it instead of deadlocking with it, and then
// finds the password changed (review of #164).
func TestASignInLocksTheAccountBeforeItsPassword(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	key := []byte("12345678901234567890")
	for _, step := range []string{"password", "code"} {
		t.Run(step, func(t *testing.T) {
			address := "ordered-" + step + "@example.com"
			accountID, _ := f.register(t, address, "correct horse battery")
			var second string
			if step == "code" {
				if _, err := f.db.Pool.Exec(ctx, "insert into account_totp (account_id, secret) values ($1, $2)", accountID, f.box.Seal(auth.PurposeTOTPSecret, key)); err != nil {
					t.Fatal(err)
				}
				result, err := f.signIn.SignIn(ctx, address, "correct horse battery")
				if err != nil || result.SecondStep == "" {
					t.Fatalf("first step: %+v, %v", result, err)
				}
				second = result.SecondStep
			}
			// What a reset holds while it changes the password: the account first.
			reset, err := f.db.Pool.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = reset.Rollback(ctx) }()
			var holder int
			if err := reset.QueryRow(ctx, "select pg_backend_pid()").Scan(&holder); err != nil {
				t.Fatal(err)
			}
			if _, err := reset.Exec(ctx, "select id from accounts where id = $1 for no key update", accountID); err != nil {
				t.Fatal(err)
			}
			done := make(chan error, 1)
			go func() {
				if step == "password" {
					_, err := f.signIn.SignIn(ctx, address, "correct horse battery")
					done <- err
					return
				}
				_, err := f.signIn.SecondStep(ctx, second, auth.TOTPNow(key))
				done <- err
			}()
			f.waitFor(t, holder)
			// The reset goes on to the codes and the password; the sign-in holds neither.
			_, err = reset.Exec(ctx, `update account_credentials set changed_at = now() + interval '1 second',
				password_hash = '$argon2id$v=19$m=64,t=1,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo' where account_id = $1`, accountID)
			if err != nil {
				t.Fatalf("the reset locks the password: %v", err)
			}
			if _, err := reset.Exec(ctx, "select account_id from account_totp where account_id = $1 for update", accountID); err != nil {
				t.Fatalf("the reset locks the one-time codes: %v", err)
			}
			if err := reset.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			want := auth.ErrInvalidCredentials
			if step == "code" {
				want = auth.ErrSecondStepExpired
			}
			if err := <-done; !errors.Is(err, want) {
				t.Errorf("the sign-in after the reset: %v, want %v", err, want)
			}
		})
	}
}

// A link of the sign-in holds only for its own purpose and account, and only until it runs out (review of #164): an
// expired link to register creates no account, and one account's reset leaves another's password and sessions alone.
func TestALinkHoldsOnlyForItsAccountAndUntilItRunsOut(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	if err := f.signIn.Register(ctx, "late@example.com", "", "en"); err != nil {
		t.Fatal(err)
	}
	late := f.link(t, "late@example.com")
	if _, err := f.db.Pool.Exec(ctx, "update email_links set expires_at = now() - interval '1 second'"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.signIn.SetPassword(ctx, late, "correct horse battery"); !errors.Is(err, auth.ErrLinkInvalid) {
		t.Errorf("an expired link to register: %v", err)
	}
	var accounts int
	if err := f.db.Pool.QueryRow(ctx, "select count(*) from accounts where lower(email) = 'late@example.com'").Scan(&accounts); err != nil || accounts != 0 {
		t.Errorf("%d accounts after the expired link, %v", accounts, err)
	}

	_, adaSession := f.register(t, "ada@example.com", "ada's horse battery")
	_, bobSession := f.register(t, "bob@example.com", "bob's horse battery")
	if err := f.signIn.RequestReset(ctx, "ada@example.com", "en"); err != nil {
		t.Fatal(err)
	}
	if result, err := f.signIn.SetPassword(ctx, f.link(t, "ada@example.com"), "ada's new battery"); err != nil || !result.Reset {
		t.Fatalf("Ada's reset: %+v, %v", result, err)
	}
	if _, err := f.manager.Authenticate(ctx, requestWith(adaSession)); !errors.Is(err, auth.ErrNoSession) {
		t.Errorf("Ada's session outlived her reset: %v", err)
	}
	if _, err := f.manager.Authenticate(ctx, requestWith(bobSession)); err != nil {
		t.Errorf("Ada's reset ended Bob's session: %v", err)
	}
	if result, err := f.signIn.SignIn(ctx, "bob@example.com", "bob's horse battery"); err != nil || result.SessionToken == "" {
		t.Errorf("Bob's password after Ada's reset: %+v, %v", result, err)
	}
}

// Whoever sets a password, by a registration, the first link of a made account, a reset or in the settings, cannot
// take a common or a simple one, their own name included. The link stays good for the next attempt.
func TestNobodySetsACommonOrASimplePassword(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	named := func(accountID uuid.UUID) {
		t.Helper()
		if _, err := f.db.Pool.Exec(ctx, "update accounts set name = 'Grace Hopper' where id = $1", accountID); err != nil {
			t.Fatal(err)
		}
	}
	refused := func(field string, set func(password string) error, passwords map[string]string) {
		t.Helper()
		for password, code := range passwords {
			if err := set(password); !fieldError(err, field, code) {
				t.Errorf("%q: %v, want %s", password, err, code)
			}
		}
	}
	through := func(token string) func(string) error {
		return func(password string) error {
			_, err := f.signIn.SetPassword(ctx, token, password)
			return err
		}
	}
	unnamed := map[string]string{"Password123": "too_common", "cdefghijklmnop": "too_simple", "nacho-2026!": "too_simple"}
	withName := map[string]string{"Password123": "too_common", "cdefghijklmnop": "too_simple", "hopper-1906": "too_simple"}

	// A registration: there is no account yet, and so no name.
	if err := f.signIn.Register(ctx, "grace@example.com", "", "en"); err != nil {
		t.Fatal(err)
	}
	token := f.link(t, "grace@example.com")
	refused("password", through(token), unnamed)
	result, err := f.signIn.SetPassword(ctx, token, "correct horse battery")
	if err != nil || result.SessionToken == "" {
		t.Fatalf("a good password after the refused ones: %+v, %v", result, err)
	}
	identity, err := f.manager.Authenticate(ctx, requestWith(result.SessionToken))
	if err != nil {
		t.Fatal(err)
	}
	named(identity.AccountID)

	// The settings.
	refused("newPassword", func(password string) error {
		_, err := f.signIn.ChangePassword(ctx, identity.AccountID, identity.SessionID, "correct horse battery", password)
		return err
	}, withName)

	// A reset.
	if err := f.signIn.RequestReset(ctx, "grace@example.com", "en"); err != nil {
		t.Fatal(err)
	}
	token = f.link(t, "grace@example.com")
	refused("password", through(token), withName)
	f.signedIn(t, "grace@example.com", "correct horse battery")
	if result, err := f.signIn.SetPassword(ctx, token, "a new horse battery"); err != nil || !result.Reset {
		t.Errorf("a good password after the refused ones: %+v, %v", result, err)
	}

	// The first password of an account made from the command line.
	made, err := f.signIn.CreateAccount(ctx, "made@example.com", "en")
	if err != nil {
		t.Fatal(err)
	}
	named(made)
	token = f.link(t, "made@example.com")
	refused("password", through(token), withName)
	if _, err := f.signIn.SetPassword(ctx, token, "correct horse battery"); err != nil {
		t.Errorf("a good password after the refused ones: %v", err)
	}
}

// The check applies when a password is set: one from before it still signs in, and still counts as the current one.
func TestACommonPasswordFromBeforeTheCheckStillSignsIn(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	accountID, _ := f.register(t, "early@example.com", "correct horse battery")
	passwords, err := auth.NewPasswords(testParams)
	if err != nil {
		t.Fatal(err)
	}
	hash, err := passwords.Hash(ctx, "Password123")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Pool.Exec(ctx, "update account_credentials set password_hash = $1 where account_id = $2", hash, accountID); err != nil {
		t.Fatal(err)
	}
	_, session := f.signedIn(t, "early@example.com", "Password123")
	if _, err := f.signIn.ChangePassword(ctx, accountID, session, "Password123", "a new horse battery"); err != nil {
		t.Errorf("changing it: %v", err)
	}
}
