//go:build integration

package auth_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
)

// Passkeys as the second factor of the built-in sign-in (docs/specification.md 5.3, #158), with an authenticator in
// software.

const (
	passkeyOrigin   = "https://chat.example"
	passkeyPassword = "correct horse battery"
)

// owner is a signed-in person with a password.
type owner struct {
	address            string
	accountID, session uuid.UUID
}

func (f *builtInFixture) owner(t *testing.T, address string) owner {
	t.Helper()
	accountID, token := f.register(t, address, passkeyPassword)
	return owner{address: address, accountID: accountID, session: f.sessionOf(t, token)}
}

// addPasskey adds a new passkey to an account and returns its authenticator, its ID and the recovery codes, if any.
func (f *builtInFixture) addPasskey(t *testing.T, who owner, name string) (*authtest.Authenticator, uuid.UUID, []string) {
	t.Helper()
	ctx := context.Background()
	setup, err := f.signIn.PreparePasskey(ctx, who.accountID, who.session, passkeyPassword)
	if err != nil {
		t.Fatalf("PreparePasskey: %v", err)
	}
	authenticator := authtest.NewAuthenticator(passkeyOrigin)
	added, codes, err := f.signIn.AddPasskey(ctx, who.accountID, who.session, setup.Token, name, authenticator.Make(setup.Options.Challenge.String(), handleOf(who)))
	if err != nil {
		t.Fatalf("AddPasskey: %v", err)
	}
	return authenticator, added.ID, codes
}

func handleOf(who owner) string { return base64.RawURLEncoding.EncodeToString(who.accountID[:]) }

// passwordStep signs in with the password and returns what carries the sign-in to the second factor.
func (f *builtInFixture) passwordStep(t *testing.T, who owner) string {
	t.Helper()
	return f.passwordStepFrom(t, context.Background(), who)
}

// passwordStepFrom is the same in the browser of ctx (browserWith).
func (f *builtInFixture) passwordStepFrom(t *testing.T, ctx context.Context, who owner) string {
	t.Helper()
	result, err := f.signIn.SignIn(ctx, who.address, passkeyPassword)
	if err != nil || result.SecondStep == "" || result.SessionToken != "" || result.Browser != "" {
		t.Fatalf("the password of an account with a passkey: %+v, %v", result, err)
	}
	return result.SecondStep
}

func (f *builtInFixture) challenge(t *testing.T, step string) auth.PasskeyRequest {
	t.Helper()
	request, err := f.signIn.ChallengePasskeys(context.Background(), step)
	if err != nil {
		t.Fatalf("ChallengePasskeys: %v", err)
	}
	return request
}

func notFound(err error) bool {
	var apiErr *apierror.Error
	return errors.As(err, &apiErr) && apiErr.Code == apierror.NotFound().Code
}

// A person adds a passkey after confirming it with the password, and signs in with the password and the passkey; its
// recovery codes take its place, and without it the password alone signs in again.
func TestAPasskeyIsTheSecondFactor(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	who := f.owner(t, "keyed@example.com")
	authenticator, passkeyID, codes := f.addPasskey(t, who, "  My laptop ")
	if len(codes) != 10 {
		t.Errorf("%d recovery codes with the first second factor, want 10", len(codes))
	}
	if subject := f.lastSubject(t, who.address); subject != "The two-factor sign-in of your account changed" {
		t.Errorf("no notice: %s", subject)
	}
	security, err := f.signIn.Security(ctx, who.accountID)
	if err != nil || len(security.Passkeys) != 1 || security.Passkeys[0].ID != passkeyID || security.Passkeys[0].Name != "My laptop" ||
		security.Passkeys[0].AddedAt.IsZero() || security.OneTimeCodesSince != nil || security.RecoveryCodesLeft != 10 {
		t.Errorf("Security: %+v, %v", security, err)
	}

	// The password alone leads to the second step, which says what the account has.
	result, err := f.signIn.SignIn(ctx, who.address, passkeyPassword)
	if err != nil || result.SessionToken != "" || result.SecondStep == "" || !result.Passkeys || result.OneTimeCodes {
		t.Fatalf("SignIn: %+v, %v", result, err)
	}
	request := f.challenge(t, result.SecondStep)
	if request.Options.RelyingPartyID != "chat.example" || len(request.Options.AllowedCredentials) != 1 {
		t.Errorf("the options for the browser: %+v", request.Options)
	}
	authenticator.Counter = 7
	signedIn, err := f.signIn.SignInWithPasskey(ctx, result.SecondStep, request.Token, authenticator.Answer(request.Options.Challenge.String()))
	if err != nil || f.sessionOf(t, signedIn.SessionToken) == uuid.Nil {
		t.Fatalf("SignInWithPasskey: %v", err)
	}
	var counter int64
	if err := f.db.Pool.QueryRow(ctx, "select sign_count from account_passkeys where id = $1", passkeyID).Scan(&counter); err != nil || counter != 7 {
		t.Errorf("the counter stored: %d, %v; want 7", counter, err)
	}
	if n := f.failures(t, who.accountID); n != 0 {
		t.Errorf("%d attempts counted after the sign-in", n)
	}

	// The account has no one-time codes: the other way takes a recovery code, once, and nothing else.
	if _, err := f.signIn.SecondStep(ctx, f.passwordStep(t, who), "123456"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("six digits without one-time codes: %v", err)
	}
	if signedIn, err := f.signIn.SecondStep(ctx, f.passwordStep(t, who), codes[0]); err != nil || signedIn.SessionToken == "" {
		t.Errorf("a recovery code: %v", err)
	}
	if _, err := f.signIn.SecondStep(ctx, f.passwordStep(t, who), codes[0]); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("the recovery code again: %v", err)
	}
	renewed, err := f.signIn.RenewRecoveryCodes(ctx, who.accountID, who.session, passkeyPassword)
	if err != nil || len(renewed) != 10 {
		t.Errorf("RenewRecoveryCodes: %v, %v", renewed, err)
	}

	// Removing it asks for the password and takes the recovery codes along; a sign-in in between starts again.
	step := f.passwordStep(t, who)
	request = f.challenge(t, step)
	if err := f.signIn.RemovePasskey(ctx, who.accountID, who.session, passkeyID, "wrong horse battery"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("removing with a wrong password: %v", err)
	}
	if err := f.signIn.RemovePasskey(ctx, who.accountID, who.session, passkeyID, passkeyPassword); err != nil {
		t.Fatalf("RemovePasskey: %v", err)
	}
	if err := f.signIn.RemovePasskey(ctx, who.accountID, who.session, passkeyID, passkeyPassword); !notFound(err) {
		t.Errorf("removing it again: %v", err)
	}
	authenticator.Counter++
	if _, err := f.signIn.SignInWithPasskey(ctx, step, request.Token, authenticator.Answer(request.Options.Challenge.String())); !errors.Is(err, auth.ErrSecondStepExpired) {
		t.Errorf("a passkey that was removed: %v", err)
	}
	if _, err := f.signIn.ChallengePasskeys(ctx, step); !notFound(err) {
		t.Errorf("a challenge without a passkey: %v", err)
	}
	if security, err := f.signIn.Security(ctx, who.accountID); err != nil || len(security.Passkeys) != 0 || security.RecoveryCodesLeft != 0 {
		t.Errorf("Security without the passkey: %+v, %v", security, err)
	}
	f.signedIn(t, who.address, passkeyPassword)
}

// What an authenticator answers holds only for the challenge of this sign-in, for this account and this installation,
// and only with a counter that goes up. Everything else is refused alike and counts toward the lockout.
func TestAnAnswerOfAPasskeyThatDoesNotHold(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	who, other := f.owner(t, "keyed@example.com"), f.owner(t, "other@example.com")
	mine, _, _ := f.addPasskey(t, who, "Laptop")
	theirs, _, _ := f.addPasskey(t, other, "Laptop")
	mine.Counter, theirs.Counter = 5, 5
	signedIn := func(step string, request auth.PasskeyRequest, answer auth.PasskeyAssertion) error {
		_, err := f.signIn.SignInWithPasskey(ctx, step, request.Token, answer)
		return err
	}
	step := f.passwordStep(t, who)
	request := f.challenge(t, step)
	first := mine.Answer(request.Options.Challenge.String())
	if err := signedIn(step, request, first); err != nil {
		t.Fatalf("the first answer: %v", err)
	}

	for name, attempt := range map[string]func(t *testing.T) error{
		"the same answer again": func(*testing.T) error { return signedIn(step, request, first) },
		"a new answer to a challenge answered before": func(*testing.T) error {
			mine.Counter = 6
			return signedIn(step, request, mine.Answer(request.Options.Challenge.String()))
		},
		"a challenge that ran out": func(t *testing.T) error {
			step := f.passwordStep(t, who)
			// The challenge is a minute older than the password: its time is over, that of the sign-in is not.
			f.signIn.SetNow(func() time.Time { return time.Now().Add(-time.Minute) })
			request := f.challenge(t, step)
			f.signIn.SetNow(func() time.Time { return time.Now().Add(auth.SecondStepLifetime - 30*time.Second) })
			defer f.signIn.SetNow(time.Now)
			mine.Counter = 6
			return signedIn(step, request, mine.Answer(request.Options.Challenge.String()))
		},
		"the challenge of another account": func(t *testing.T) error {
			request := f.challenge(t, f.passwordStep(t, other))
			mine.Counter = 6
			return signedIn(f.passwordStep(t, who), request, mine.Answer(request.Options.Challenge.String()))
		},
		"another challenge than the one signed": func(t *testing.T) error {
			step := f.passwordStep(t, who)
			signed, sent := f.challenge(t, step), f.challenge(t, step)
			mine.Counter = 6
			return signedIn(step, sent, mine.Answer(signed.Options.Challenge.String()))
		},
		"a challenge for adding a passkey": func(t *testing.T) error {
			setup, err := f.signIn.PreparePasskey(ctx, who.accountID, who.session, passkeyPassword)
			if err != nil {
				t.Fatal(err)
			}
			mine.Counter = 6
			return signedIn(f.passwordStep(t, who), auth.PasskeyRequest{Token: setup.Token}, mine.Answer(setup.Options.Challenge.String()))
		},
		"no challenge": func(t *testing.T) error {
			return signedIn(f.passwordStep(t, who), auth.PasskeyRequest{}, mine.Answer(""))
		},
		"the passkey of another account": func(t *testing.T) error {
			step := f.passwordStep(t, who)
			request := f.challenge(t, step)
			theirs.Counter = 6
			return signedIn(step, request, theirs.Answer(request.Options.Challenge.String()))
		},
		"an answer for another host name": func(t *testing.T) error {
			step := f.passwordStep(t, who)
			request := f.challenge(t, step)
			elsewhere := *mine
			elsewhere.Counter, elsewhere.Origin, elsewhere.RPID = 6, "https://chat.evil.example", "chat.evil.example"
			return signedIn(step, request, elsewhere.Answer(request.Options.Challenge.String()))
		},
		"an answer a page elsewhere asked for": func(t *testing.T) error {
			step := f.passwordStep(t, who)
			request := f.challenge(t, step)
			elsewhere := *mine
			elsewhere.Counter, elsewhere.Origin = 6, "https://sub.chat.example"
			return signedIn(step, request, elsewhere.Answer(request.Options.Challenge.String()))
		},
		"a passkey of another host name": func(t *testing.T) error {
			step := f.passwordStep(t, who)
			request := f.challenge(t, step)
			elsewhere := *mine
			elsewhere.Counter, elsewhere.RPID = 6, "chat.evil.example"
			return signedIn(step, request, elsewhere.Answer(request.Options.Challenge.String()))
		},
		"a counter that goes backwards": func(t *testing.T) error {
			step := f.passwordStep(t, who)
			request := f.challenge(t, step)
			mine.Counter = 4
			return signedIn(step, request, mine.Answer(request.Options.Challenge.String()))
		},
		"a counter that stands still": func(t *testing.T) error {
			step := f.passwordStep(t, who)
			request := f.challenge(t, step)
			mine.Counter = 5
			return signedIn(step, request, mine.Answer(request.Options.Challenge.String()))
		},
		"a counter that is gone": func(t *testing.T) error {
			step := f.passwordStep(t, who)
			request := f.challenge(t, step)
			mine.Counter = 0
			return signedIn(step, request, mine.Answer(request.Options.Challenge.String()))
		},
		"a signature of something else": func(t *testing.T) error {
			step := f.passwordStep(t, who)
			request := f.challenge(t, step)
			mine.Counter = 6
			answer := mine.Answer(request.Options.Challenge.String())
			answer.Signature = first.Signature
			return signedIn(step, request, answer)
		},
		"a passkey that says it can be copied now": func(t *testing.T) error {
			step := f.passwordStep(t, who)
			request := f.challenge(t, step)
			changed := *mine
			changed.Counter, changed.Synced = 6, true
			return signedIn(step, request, changed.Answer(request.Options.Challenge.String()))
		},
		"nothing that is an answer": func(t *testing.T) error {
			step := f.passwordStep(t, who)
			return signedIn(step, f.challenge(t, step), auth.PasskeyAssertion{ID: "%", ClientDataJSON: "x"})
		},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := f.db.Pool.Exec(ctx, "update account_credentials set failed_attempts = 0, locked_until = null"); err != nil {
				t.Fatal(err)
			}
			var before, after int
			count := func(into *int) {
				if err := f.db.Pool.QueryRow(ctx, "select count(*) from sessions").Scan(into); err != nil {
					t.Fatal(err)
				}
			}
			count(&before)
			if err := attempt(t); !errors.Is(err, auth.ErrInvalidCredentials) {
				t.Errorf("%v, want it refused", err)
			}
			count(&after)
			if n := f.failures(t, who.accountID); n != 1 || after != before {
				t.Errorf("%d attempts counted and %d new sessions, want 1 and 0", n, after-before)
			}
		})
	}

	// None of it changed the passkey: with a counter that goes up it still signs in.
	step = f.passwordStep(t, who)
	request = f.challenge(t, step)
	mine.Counter = 6
	if err := signedIn(step, request, mine.Answer(request.Options.Challenge.String())); err != nil {
		t.Errorf("the passkey afterwards: %v", err)
	}
	// The step itself is over with its time and with a new password, as for a code.
	request = f.challenge(t, step)
	mine.Counter = 7
	if err := signedIn("", request, mine.Answer(request.Options.Challenge.String())); !errors.Is(err, auth.ErrSecondStepExpired) {
		t.Errorf("without a first step: %v", err)
	}
	if _, err := f.signIn.ChangePassword(ctx, who.accountID, who.session, passkeyPassword, "a new horse battery"); err != nil {
		t.Fatal(err)
	}
	if err := signedIn(step, request, mine.Answer(request.Options.Challenge.String())); !errors.Is(err, auth.ErrSecondStepExpired) {
		t.Errorf("after a new password: %v", err)
	}
}

// An authenticator that keeps no counter, as those that copy a passkey to other devices, reports 0 each time.
func TestAPasskeyWithoutACounterSignsInAgainAndAgain(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	who := f.owner(t, "synced@example.com")
	setup, err := f.signIn.PreparePasskey(ctx, who.accountID, who.session, passkeyPassword)
	if err != nil {
		t.Fatal(err)
	}
	authenticator := authtest.NewAuthenticator(passkeyOrigin)
	authenticator.Synced = true
	if _, _, err := f.signIn.AddPasskey(ctx, who.accountID, who.session, setup.Token, "Phone", authenticator.Make(setup.Options.Challenge.String(), handleOf(who))); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		step := f.passwordStep(t, who)
		request := f.challenge(t, step)
		if _, err := f.signIn.SignInWithPasskey(ctx, step, request.Token, authenticator.Answer(request.Options.Challenge.String())); err != nil {
			t.Errorf("a passkey without a counter: %v", err)
		}
	}
}

// One answer sent many times at once signs in once: the challenge is used up in the transaction that starts the session.
func TestOneAnswerSentAtOnceSignsInOnce(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	who := f.owner(t, "burst@example.com")
	authenticator, _, _ := f.addPasskey(t, who, "Laptop")
	step := f.passwordStep(t, who)
	request := f.challenge(t, step)
	answer := authenticator.Answer(request.Options.Challenge.String())
	var wg sync.WaitGroup
	results := make(chan error, 8)
	for range cap(results) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := f.signIn.SignInWithPasskey(ctx, step, request.Token, answer)
			results <- err
		}()
	}
	wg.Wait()
	close(results)
	signedIn := 0
	for err := range results {
		switch {
		case err == nil:
			signedIn++
		case !errors.Is(err, auth.ErrInvalidCredentials):
			t.Errorf("one of the answers: %v", err)
		}
	}
	if signedIn != 1 {
		t.Errorf("%d sign-ins with one answer, want 1", signedIn)
	}
}

// A second factor set up while a sign-in checks the password counts for that sign-in: it was there before the session.
func TestASignInAsksForTheFactorAddedMeanwhile(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	for factor, insert := range map[string]string{
		"passkey": `insert into account_passkeys (id, account_id, credential_id, public_key, sign_count, backup_eligible, name)
			values (gen_random_uuid(), $1, '\x01', '\x02', 0, false, 'Laptop')`,
		"one-time codes": "insert into account_totp (account_id, secret) values ($1, '\\x01')",
	} {
		t.Run(factor, func(t *testing.T) {
			who := f.owner(t, strings.ReplaceAll(factor, " ", "-")+"@example.com")
			// What the settings hold while they store the factor: the account first (lockSecondFactors, AddPasskey).
			settings, err := f.db.Pool.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = settings.Rollback(ctx) }()
			var holder int
			if err := settings.QueryRow(ctx, "select pg_backend_pid()").Scan(&holder); err != nil {
				t.Fatal(err)
			}
			if _, err := settings.Exec(ctx, "select id from accounts where id = $1 for no key update", who.accountID); err != nil {
				t.Fatal(err)
			}
			if _, err := settings.Exec(ctx, insert, who.accountID); err != nil {
				t.Fatal(err)
			}
			type answer struct {
				result auth.SignInResult
				err    error
			}
			done := make(chan answer, 1)
			go func() {
				result, err := f.signIn.SignIn(ctx, who.address, passkeyPassword)
				done <- answer{result, err}
			}()
			f.waitFor(t, holder)
			if err := settings.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			got := <-done
			if got.err != nil || got.result.SessionToken != "" || got.result.SecondStep == "" ||
				got.result.Passkeys != (factor == "passkey") || got.result.OneTimeCodes == got.result.Passkeys {
				t.Errorf("the sign-in after it: %+v, %v; want the step for it and no session", got.result, got.err)
			}
		})
	}
}

// A passkey counts on the same counters as a one-time code: refused ones from a known browser on that browser's, even
// while the account is locked, and the one that passes makes the browser known anew.
func TestAPasskeyCountsOnTheBrowserToo(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	who := f.owner(t, "ada@example.com")
	known := f.signInFrom(t, "", who.address)
	authenticator, _, _ := f.addPasskey(t, who, "Laptop")
	// Whoever knows the password and has no passkey locks the account.
	f.refusePasskeys(t, browserWith(""), who, 10)
	if !f.lockedOut(t, "", who.address, passkeyPassword) {
		t.Fatal("ten refused passkeys did not lock the account")
	}

	ctx := browserWith(known)
	step := f.passwordStepFrom(t, ctx, who)
	if _, err := f.signIn.SignInWithPasskey(ctx, step, f.challenge(t, step).Token, auth.PasskeyAssertion{}); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Fatalf("no answer of a passkey: %v", err)
	}
	if counts := f.browserFailures(t, who.accountID); counts[len(counts)-1] != 1 {
		t.Errorf("the browsers counted %v after a refused passkey, want 1 for the last one", counts)
	}
	request := f.challenge(t, step)
	signedIn, err := f.signIn.SignInWithPasskey(ctx, step, request.Token, authenticator.Answer(request.Options.Challenge.String()))
	if err != nil || signedIn.SessionToken == "" || signedIn.Browser == "" || signedIn.Browser == known {
		t.Fatalf("the passkey from the known browser: %+v, %v", signedIn, err)
	}
	if n := f.failures(t, who.accountID); n != 10 {
		t.Errorf("%d failures of the account after its owner signed in, want the 10 from elsewhere", n)
	}
	// The account is still locked: only the cookie from the passkey step passes, the one before holds no more.
	if !f.lockedOut(t, known, who.address, passkeyPassword) || f.lockedOut(t, signedIn.Browser, who.address, passkeyPassword) {
		t.Error("the passkey did not replace the cookie of the known browser")
	}
	f.refusePasskeys(t, browserWith(signedIn.Browser), who, 10)
	if !f.lockedOut(t, signedIn.Browser, who.address, passkeyPassword) {
		t.Error("ten refused passkeys did not lock the browser")
	}
}

// refusePasskeys signs in with the password in the browser of ctx and answers so many times without a passkey.
func (f *builtInFixture) refusePasskeys(t *testing.T, ctx context.Context, who owner, times int) {
	t.Helper()
	step := f.passwordStepFrom(t, ctx, who)
	for range times {
		if _, err := f.signIn.SignInWithPasskey(ctx, step, f.challenge(t, step).Token, auth.PasskeyAssertion{}); !errors.Is(err, auth.ErrInvalidCredentials) {
			t.Fatalf("no answer of a passkey: %v", err)
		}
	}
}

// Adding a passkey needs the password first, and an answer to the challenge made for this session, account and
// installation.
func TestAddingAPasskeyNeedsThePasswordAndItsOwnChallenge(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	who, other := f.owner(t, "keyed@example.com"), f.owner(t, "other@example.com")
	if _, err := f.signIn.PreparePasskey(ctx, who.accountID, who.session, "wrong horse battery"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("a wrong password: %v", err)
	}
	if n := f.failures(t, who.accountID); n != 1 {
		t.Errorf("%d attempts counted after a wrong password, want 1", n)
	}
	prepare := func(t *testing.T, who owner) auth.PasskeySetup {
		t.Helper()
		setup, err := f.signIn.PreparePasskey(ctx, who.accountID, who.session, passkeyPassword)
		if err != nil {
			t.Fatal(err)
		}
		return setup
	}
	add := func(who owner, token, name string, answer auth.PasskeyAttestation) error {
		_, _, err := f.signIn.AddPasskey(ctx, who.accountID, who.session, token, name, answer)
		return err
	}
	make := func(authenticator *authtest.Authenticator, setup auth.PasskeySetup, who owner) auth.PasskeyAttestation {
		return authenticator.Make(setup.Options.Challenge.String(), handleOf(who))
	}
	for _, tc := range []struct {
		name, field, code string
		attempt           func(t *testing.T) error
	}{
		{"no name", "name", "required", func(t *testing.T) error {
			setup := prepare(t, who)
			return add(who, setup.Token, " ", make(authtest.NewAuthenticator(passkeyOrigin), setup, who))
		}},
		{"a name that is too long", "name", "too_long", func(t *testing.T) error {
			setup := prepare(t, who)
			return add(who, setup.Token, strings.Repeat("ä", auth.MaxPasskeyNameLength+1), make(authtest.NewAuthenticator(passkeyOrigin), setup, who))
		}},
		{"the challenge of another account", "setupToken", "invalid", func(t *testing.T) error {
			setup := prepare(t, other)
			return add(who, setup.Token, "Laptop", make(authtest.NewAuthenticator(passkeyOrigin), setup, who))
		}},
		{"the challenge of another session", "setupToken", "invalid", func(t *testing.T) error {
			_, session := f.signedIn(t, who.address, passkeyPassword)
			setup := prepare(t, owner{address: who.address, accountID: who.accountID, session: session})
			return add(who, setup.Token, "Laptop", make(authtest.NewAuthenticator(passkeyOrigin), setup, who))
		}},
		{"a challenge that ran out", "setupToken", "invalid", func(t *testing.T) error {
			setup := prepare(t, who)
			f.signIn.SetNow(func() time.Time { return time.Now().Add(5 * time.Minute) })
			defer f.signIn.SetNow(time.Now)
			return add(who, setup.Token, "Laptop", make(authtest.NewAuthenticator(passkeyOrigin), setup, who))
		}},
		{"no challenge", "setupToken", "invalid", func(t *testing.T) error {
			return add(who, "", "Laptop", make(authtest.NewAuthenticator(passkeyOrigin), prepare(t, who), who))
		}},
		{"another challenge than the one signed", "credential", "invalid", func(t *testing.T) error {
			signed, sent := prepare(t, who), prepare(t, who)
			return add(who, sent.Token, "Laptop", make(authtest.NewAuthenticator(passkeyOrigin), signed, who))
		}},
		{"a passkey for another host name", "credential", "invalid", func(t *testing.T) error {
			setup := prepare(t, who)
			return add(who, setup.Token, "Laptop", make(authtest.NewAuthenticator("https://chat.evil.example"), setup, who))
		}},
		{"nothing that is a passkey", "credential", "invalid", func(t *testing.T) error {
			return add(who, prepare(t, who).Token, "Laptop", auth.PasskeyAttestation{ID: "AA", ClientDataJSON: "e30", AttestationObject: "oA"})
		}},
		{"an answer longer than any passkey needs", "credential", "invalid", func(t *testing.T) error {
			setup := prepare(t, who)
			answer := make(authtest.NewAuthenticator(passkeyOrigin), setup, who)
			clientData, err := base64.RawURLEncoding.DecodeString(answer.ClientDataJSON)
			if err != nil {
				t.Fatal(err)
			}
			// It holds in all but its length: a browser may say more than the server reads.
			more := `{"more":"` + strings.Repeat("x", 8<<10) + `",` + string(clientData[1:])
			answer.ClientDataJSON = base64.RawURLEncoding.EncodeToString([]byte(more))
			return add(who, setup.Token, "Laptop", answer)
		}},
		{"a public key that every sign-in would take long to check", "credential", "invalid", func(t *testing.T) error {
			setup := prepare(t, who)
			authenticator := authtest.NewAuthenticator(passkeyOrigin)
			// A key of RSA with 40,960 bits (RFC 8230).
			authenticator.PublicKey = map[int]any{1: 3, 3: -257, -1: bytes.Repeat([]byte{0xff}, 5<<10), -2: []byte{1, 0, 1}}
			return add(who, setup.Token, "Laptop", make(authenticator, setup, who))
		}},
		{"a passkey after another answer to its challenge", "setupToken", "invalid", func(t *testing.T) error {
			setup := prepare(t, who)
			if err := add(who, setup.Token, "Laptop", make(authtest.NewAuthenticator("https://chat.evil.example"), setup, who)); !fieldError(err, "credential", "invalid") {
				t.Errorf("the first answer: %v", err)
			}
			return add(who, setup.Token, "Laptop", make(authtest.NewAuthenticator(passkeyOrigin), setup, who))
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := tc.attempt(t); !fieldError(err, tc.field, tc.code) {
				t.Errorf("%v, want %s: %s", err, tc.field, tc.code)
			}
		})
	}
	if security, err := f.signIn.Security(ctx, who.accountID); err != nil || len(security.Passkeys) != 0 || security.RecoveryCodesLeft != 0 {
		t.Fatalf("something was stored all the same: %+v, %v", security, err)
	}

	// A challenge adds one passkey, and a passkey is there once in the installation, whoever sends it.
	authenticator, setup := authtest.NewAuthenticator(passkeyOrigin), prepare(t, who)
	if err := add(who, setup.Token, "Laptop", make(authenticator, setup, who)); err != nil {
		t.Fatal(err)
	}
	if err := add(who, setup.Token, "Laptop", make(authtest.NewAuthenticator(passkeyOrigin), setup, who)); !fieldError(err, "setupToken", "invalid") {
		t.Errorf("a second passkey for one challenge: %v", err)
	}
	again := prepare(t, who)
	if len(again.Options.CredentialExcludeList) != 1 {
		t.Errorf("%d passkeys the browser is told of, want the one that is there", len(again.Options.CredentialExcludeList))
	}
	if err := add(who, again.Token, "Laptop", make(authenticator, again, who)); !fieldError(err, "credential", "invalid") {
		t.Errorf("the same passkey again: %v", err)
	}
	foreign := prepare(t, other)
	if err := add(other, foreign.Token, "Laptop", make(authenticator, foreign, other)); !fieldError(err, "credential", "invalid") {
		t.Errorf("the passkey of another account: %v", err)
	}

	// A new password ends a challenge that the old one confirmed.
	late := prepare(t, who)
	if _, err := f.signIn.ChangePassword(ctx, who.accountID, who.session, passkeyPassword, "a new horse battery"); err != nil {
		t.Fatal(err)
	}
	if err := add(who, late.Token, "Phone", make(authtest.NewAuthenticator(passkeyOrigin), late, who)); !fieldError(err, "setupToken", "invalid") {
		t.Errorf("a challenge from before the new password: %v", err)
	}
}

// Whoever has one-time codes and a passkey signs in with either. The recovery codes belong to both: adding the second
// leaves them, and they go with the last.
func TestOneTimeCodesAndPasskeysSideBySide(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	who := f.owner(t, "both@example.com")
	key := []byte("12345678901234567890")
	if _, err := f.db.Pool.Exec(ctx, "insert into account_totp (account_id, secret) values ($1, $2)", who.accountID, f.box.Seal(auth.PurposeTOTPSecret, key)); err != nil {
		t.Fatal(err)
	}
	codes, err := f.signIn.RenewRecoveryCodes(ctx, who.accountID, who.session, passkeyPassword)
	if err != nil {
		t.Fatal(err)
	}
	authenticator, passkeyID, more := f.addPasskey(t, who, "Laptop")
	if more != nil {
		t.Errorf("new recovery codes with the second second factor: %v", more)
	}
	result, err := f.signIn.SignIn(ctx, who.address, passkeyPassword)
	if err != nil || !result.Passkeys || !result.OneTimeCodes {
		t.Fatalf("SignIn: %+v, %v", result, err)
	}
	if _, err := f.signIn.SecondStep(ctx, result.SecondStep, auth.TOTPNow(key)); err != nil {
		t.Errorf("a one-time code: %v", err)
	}
	step := f.passwordStep(t, who)
	request := f.challenge(t, step)
	if _, err := f.signIn.SignInWithPasskey(ctx, step, request.Token, authenticator.Answer(request.Options.Challenge.String())); err != nil {
		t.Errorf("the passkey: %v", err)
	}

	if err := f.signIn.DisableOneTimeCodes(ctx, who.accountID, who.session, passkeyPassword); err != nil {
		t.Fatal(err)
	}
	if security, err := f.signIn.Security(ctx, who.accountID); err != nil || security.OneTimeCodesSince != nil || security.RecoveryCodesLeft != 10 {
		t.Errorf("the recovery codes once only the passkey is left: %+v, %v", security, err)
	}
	if _, err := f.signIn.SecondStep(ctx, f.passwordStep(t, who), codes[0]); err != nil {
		t.Errorf("a recovery code from before the passkey: %v", err)
	}
	if err := f.signIn.RemovePasskey(ctx, who.accountID, who.session, passkeyID, passkeyPassword); err != nil {
		t.Fatal(err)
	}
	if security, err := f.signIn.Security(ctx, who.accountID); err != nil || security.RecoveryCodesLeft != 0 {
		t.Errorf("recovery codes without a second factor: %+v, %v", security, err)
	}

	// Whoever runs the installation removes what the person lost, a passkey too.
	f.addPasskey(t, who, "Phone")
	if id, had, err := f.signIn.RemoveSecondFactor(ctx, who.address); err != nil || id != who.accountID || !had {
		t.Errorf("RemoveSecondFactor: %v, %t, %v", id, had, err)
	}
	f.signedIn(t, who.address, passkeyPassword)
}

// The email alone does not pass over a passkey either: a link to set a password signs nobody in, and a provider's
// identity is linked only after the sign-in.
func TestNoEmailPassesOverAPasskey(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	ctx := context.Background()
	who := f.owner(t, "guarded@example.com")
	if _, err := f.signIn.SignInThrough(ctx, f.trusted, providerTokens("sub-late", who.address, ""), f.browser, "en"); err != nil {
		t.Fatal(err)
	}
	link := f.identityLink(t, who.address)
	f.addPasskey(t, who, "Laptop")
	f.deliver(t)
	if _, err := f.signIn.ConfirmIdentity(ctx, link, f.here()); !errors.Is(err, auth.ErrLinkInvalid) {
		t.Errorf("a link from before the passkey: %v", err)
	}
	before := len(f.outbox.To(who.address))
	result, err := f.signIn.SignInThrough(ctx, f.trusted, providerTokens("sub-guarded", who.address, ""), f.browser, "en")
	f.deliver(t)
	if err != nil || !result.Existing || result.LinkSent || result.Pending == "" || len(f.outbox.To(who.address)) != before {
		t.Errorf("an account with a passkey: %+v, %v", result, err)
	}

	made, err := f.signIn.CreateAccount(ctx, "made@example.com", "en")
	if err != nil {
		t.Fatal(err)
	}
	setPassword := f.link(t, "made@example.com")
	_, err = f.db.Pool.Exec(ctx, `insert into account_passkeys (id, account_id, credential_id, public_key, sign_count, backup_eligible, name)
		values ($1, $2, '\x01', '\x02', 0, false, 'Laptop')`, uuid.New(), made)
	if err != nil {
		t.Fatal(err)
	}
	if set, err := f.signIn.SetPassword(ctx, setPassword, passkeyPassword); err != nil || set.SessionToken != "" {
		t.Errorf("SetPassword with a passkey there: %+v, %v", set, err)
	}
}

// An account has at most twenty passkeys, also when the last ones are added at once.
func TestAnAccountHasAtMostTwentyPasskeys(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	who := f.owner(t, "collector@example.com")
	for i := range auth.MaxPasskeysPerAccount - 1 {
		f.addPasskey(t, who, fmt.Sprintf("Key %d", i+1))
	}
	limit := func(err error) bool {
		var apiErr *apierror.Error
		return errors.As(err, &apiErr) && apiErr.Code == apierror.LimitReached("").Code
	}
	// Three challenges for the one place that is left, all made before the first passkey takes it.
	type attempt struct {
		token string
		made  auth.PasskeyAttestation
	}
	attempts := make([]attempt, 3)
	for i := range attempts {
		setup, err := f.signIn.PreparePasskey(ctx, who.accountID, who.session, passkeyPassword)
		if err != nil {
			t.Fatal(err)
		}
		attempts[i] = attempt{setup.Token, authtest.NewAuthenticator(passkeyOrigin).Make(setup.Options.Challenge.String(), handleOf(who))}
	}
	answers := make(chan error, len(attempts))
	for _, one := range attempts {
		go func() {
			_, _, err := f.signIn.AddPasskey(ctx, who.accountID, who.session, one.token, "One more", one.made)
			answers <- err
		}()
	}
	added := 0
	for range cap(answers) {
		if err := <-answers; err == nil {
			added++
		} else if !limit(err) {
			t.Errorf("one more than there is place for: %v", err)
		}
	}
	if security, err := f.signIn.Security(ctx, who.accountID); err != nil || added != 1 || len(security.Passkeys) != auth.MaxPasskeysPerAccount {
		t.Errorf("%d added at once, %d there, %v; want 1 and %d", added, len(security.Passkeys), err, auth.MaxPasskeysPerAccount)
	}
	if _, err := f.signIn.PreparePasskey(ctx, who.accountID, who.session, passkeyPassword); !limit(err) {
		t.Errorf("a challenge for one more: %v", err)
	}
}

// The passkeys of an account go with it, and used challenges once they would have run out anyway.
func TestPasskeysAndUsedChallengesGo(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	who := f.owner(t, "leaving@example.com")
	f.addPasskey(t, who, "Laptop")
	count := func(table string) int {
		t.Helper()
		var n int
		if err := f.db.Pool.QueryRow(ctx, "select count(*) from "+table).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	queries := dbgen.New(f.db.Pool)
	if err := queries.DeleteExpiredSignInBrakes(ctx); err != nil {
		t.Fatal(err)
	}
	if n := count("used_passkey_challenges"); n != 1 {
		t.Errorf("%d used challenges while they hold, want 1", n)
	}
	if _, err := f.db.Pool.Exec(ctx, "update used_passkey_challenges set expires_at = now() - interval '1 second'"); err != nil {
		t.Fatal(err)
	}
	if err := queries.DeleteExpiredSignInBrakes(ctx); err != nil {
		t.Fatal(err)
	}
	if n := count("used_passkey_challenges"); n != 0 {
		t.Errorf("%d used challenges after they ran out", n)
	}
	if _, err := f.db.Owner(t).Exec(ctx, "delete from accounts where id = $1", who.accountID); err != nil {
		t.Fatal(err)
	}
	if n := count("account_passkeys"); n != 0 {
		t.Errorf("%d passkeys of a deleted account", n)
	}
}
