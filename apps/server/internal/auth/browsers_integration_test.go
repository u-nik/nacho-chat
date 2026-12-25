//go:build integration

package auth_test

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
)

// The browsers an account is known in (docs/specification.md 5.3, "Known browsers", #195).

const ownPassword = "correct horse battery"

// browserWith is a request's context from a browser that holds value as its cookie of the known accounts.
func browserWith(value string) context.Context {
	request := httptest.NewRequest(http.MethodPost, "/", nil)
	if value != "" {
		request.AddCookie(&http.Cookie{Name: auth.BrowserCookie, Value: value})
	}
	return auth.WithBrowser(context.Background(), request)
}

// signInFrom signs in with the right password in a browser that holds cookie and returns the cookie it gets.
func (f *builtInFixture) signInFrom(t *testing.T, cookie, address string) string {
	t.Helper()
	result, err := f.signIn.SignIn(browserWith(cookie), address, ownPassword)
	if err != nil || result.SessionToken == "" || result.Browser == "" {
		t.Fatalf("SignIn: %+v, %v", result, err)
	}
	return result.Browser
}

// lockedOut reports whether the right password is refused in a browser that holds cookie.
func (f *builtInFixture) lockedOut(t *testing.T, cookie, address, password string) bool {
	t.Helper()
	result, err := f.signIn.SignIn(browserWith(cookie), address, password)
	if err != nil && !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Fatalf("SignIn: %v", err)
	}
	if err == nil && result.SessionToken == "" && result.SecondStep == "" {
		t.Fatalf("SignIn: %+v", result)
	}
	return err != nil
}

// lockFromOutside guesses at an account from a browser it is not known in, until it is locked.
func (f *builtInFixture) lockFromOutside(t *testing.T, address string) {
	t.Helper()
	for range 10 {
		if !f.lockedOut(t, "", address, "wrong password") {
			t.Fatal("a wrong password signed in")
		}
	}
	if !f.lockedOut(t, "", address, ownPassword) {
		t.Fatal("ten failures did not lock the account")
	}
}

// browserFailures is the count of each browser an account is known in, the browser signed in last at the end.
func (f *builtInFixture) browserFailures(t *testing.T, accountID uuid.UUID) []int {
	t.Helper()
	var counts []int
	err := f.db.Pool.QueryRow(context.Background(), "select coalesce(array_agg(failed_attempts order by id), '{}') from account_browsers where account_id = $1", accountID).Scan(&counts)
	if err != nil {
		t.Fatal(err)
	}
	return counts
}

// Wrong passwords from elsewhere lock the account, and its owner still signs in from a browser used before: not from
// an unknown one, and not with the cookie another account got. What the owner does gives nobody elsewhere another ten
// attempts, and each sign-in replaces the cookie, so that a copy of the one before holds no more.
func TestALockedAccountSignsInFromAKnownBrowser(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	accountID, _ := f.register(t, "ada@example.com", ownPassword)
	f.register(t, "eve@example.com", ownPassword)
	known := f.signInFrom(t, "", "ada@example.com")
	eves := f.signInFrom(t, "", "eve@example.com")
	f.lockFromOutside(t, "ada@example.com")

	for name, cookie := range map[string]string{"no cookie": "", "garbage": "garbage", "the cookie of another account": eves} {
		if !f.lockedOut(t, cookie, "ada@example.com", ownPassword) {
			t.Errorf("%s got into the locked account", name)
		}
	}
	renewed := f.signInFrom(t, known, "ada@example.com")
	if n := f.failures(t, accountID); n != 10 {
		t.Errorf("%d failures of the account after its owner signed in, want the 10 from elsewhere", n)
	}
	if !f.lockedOut(t, "", "ada@example.com", ownPassword) {
		t.Error("the owner's sign-in lifted the lockout for everybody else")
	}
	if !f.lockedOut(t, known, "ada@example.com", ownPassword) {
		t.Error("the cookie from before the last sign-in still holds")
	}
	if f.lockedOut(t, renewed, "ada@example.com", ownPassword) {
		t.Error("the cookie of the last sign-in does not hold")
	}
}

// A browser keeps the accounts signed in to with it apart, and forgets the oldest beyond five.
func TestABrowserIsKnownToSeveralAccounts(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	cookie := ""
	address := func(i int) string { return fmt.Sprintf("person-%d@example.com", i) }
	for i := range 6 {
		f.register(t, address(i), ownPassword)
		cookie = f.signInFrom(t, cookie, address(i))
	}
	for i := range 6 {
		f.lockFromOutside(t, address(i))
	}
	for i := range 6 {
		if locked := f.lockedOut(t, cookie, address(i), ownPassword); locked != (i == 0) {
			t.Errorf("account %d of six, in the browser of all of them: locked out %t", i+1, locked)
		}
	}
}

// The counter of a known browser locks it as the account's locks the account: a stolen cookie is worth ten attempts,
// sent at once or not, and none of them counts for the account or falls back on its counter.
func TestAKnownBrowserLocksItself(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	accountID, _ := f.register(t, "ada@example.com", ownPassword)
	known := f.signInFrom(t, "", "ada@example.com")
	var wg sync.WaitGroup
	for i := range 40 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := f.signIn.SignIn(browserWith(known), "ada@example.com", fmt.Sprintf("wrong password %d", i))
			if !errors.Is(err, auth.ErrInvalidCredentials) {
				t.Errorf("an attempt of the burst: %v", err)
			}
		}()
	}
	wg.Wait()
	if counts := f.browserFailures(t, accountID); counts[len(counts)-1] != 10 {
		t.Errorf("the browsers counted %v, want 10 for the last one", counts)
	}
	if n := f.failures(t, accountID); n != 0 {
		t.Errorf("%d failures counted for the account, want none", n)
	}
	if !f.lockedOut(t, known, "ada@example.com", ownPassword) {
		t.Error("the right password got in from the locked browser")
	}
	if f.lockedOut(t, "", "ada@example.com", ownPassword) {
		t.Error("the lockout of one browser holds for another")
	}
}

// Both counters follow the same rule: how long they lock, up to which count, and when they forget.
func TestBothCountersLockAlike(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	ctx := context.Background()
	accountID, _ := f.register(t, "ada@example.com", ownPassword)
	known := f.signInFrom(t, "", "ada@example.com")
	for _, tc := range []struct {
		before  int
		ago     string
		counted int
		minutes float64
	}{
		{0, "1 minute", 1, 0},
		{8, "1 minute", 9, 0},
		{9, "1 minute", 10, 1},
		{12, "11 hours", 13, 4},
		{12, "13 hours", 1, 0},
		{30, "1 minute", 31, 15},
	} {
		for _, counter := range []struct{ name, table, cookie string }{
			{"account", "account_credentials", ""},
			{"browser", "account_browsers", known},
		} {
			_, err := f.db.Pool.Exec(ctx, "update "+counter.table+` set failed_attempts = $2, locked_until = null,
				last_failed_at = now() - $3::interval where account_id = $1`, accountID, tc.before, tc.ago)
			if err != nil {
				t.Fatal(err)
			}
			if !f.lockedOut(t, counter.cookie, "ada@example.com", "wrong password") {
				t.Fatal("a wrong password signed in")
			}
			var counted int
			var minutes float64
			err = f.db.Pool.QueryRow(ctx, "select failed_attempts, coalesce(extract(epoch from locked_until - last_failed_at), 0)::float8 / 60 from "+
				counter.table+" where account_id = $1 order by last_failed_at desc limit 1", accountID).Scan(&counted, &minutes)
			if err != nil {
				t.Fatal(err)
			}
			if counted != tc.counted || math.Abs(minutes-tc.minutes) > 0.01 {
				t.Errorf("%s with %d failures, the last %s ago, and one more: %d counted, locked for %v minutes; want %d and %v",
					counter.name, tc.before, tc.ago, counted, minutes, tc.counted, tc.minutes)
			}
		}
	}
}

// The cookies of an account hold no more once its password is a new one or all its sessions ended; the browser that
// set the password gets a new one, so that the lockout others cause does not keep its owner out right after.
func TestWhatVoidsTheCookiesOfAnAccount(t *testing.T) {
	t.Parallel()
	const next = "a new horse battery"
	for _, tc := range []struct {
		name string
		// void does it from the browser that holds here, and returns the cookie it gets and the password from then on.
		void func(t *testing.T, f *builtInFixture, accountID uuid.UUID, here string) (string, string)
	}{
		{"a new password in the settings", func(t *testing.T, f *builtInFixture, accountID uuid.UUID, here string) (string, string) {
			_, sessionID := f.signedIn(t, "ada@example.com", ownPassword)
			cookie, err := f.signIn.ChangePassword(browserWith(here), accountID, sessionID, ownPassword, next)
			if err != nil || cookie == "" {
				t.Fatalf("ChangePassword: %q, %v", cookie, err)
			}
			return cookie, next
		}},
		{"a reset", func(t *testing.T, f *builtInFixture, _ uuid.UUID, here string) (string, string) {
			if err := f.signIn.RequestReset(context.Background(), "ada@example.com", "en"); err != nil {
				t.Fatal(err)
			}
			result, err := f.signIn.SetPassword(browserWith(here), f.link(t, "ada@example.com"), next)
			if err != nil || !result.Reset || result.SessionToken != "" || result.Browser == "" {
				t.Fatalf("SetPassword: %+v, %v", result, err)
			}
			return result.Browser, next
		}},
		{"the end of every session", func(t *testing.T, f *builtInFixture, _ uuid.UUID, _ string) (string, string) {
			if _, _, err := f.signIn.EndSessions(context.Background(), "ada@example.com"); err != nil {
				t.Fatal(err)
			}
			return "", ownPassword
		}},
		{"a password changed by a pod of the previous release, which knows no browsers", func(t *testing.T, f *builtInFixture, accountID uuid.UUID, _ string) (string, string) {
			if _, err := f.db.Pool.Exec(context.Background(), "update account_credentials set changed_at = now() where account_id = $1", accountID); err != nil {
				t.Fatal(err)
			}
			return "", ownPassword
		}},
		{"90 days without a sign-in", func(t *testing.T, f *builtInFixture, accountID uuid.UUID, _ string) (string, string) {
			if _, err := f.db.Pool.Exec(context.Background(), "update account_browsers set expires_at = expires_at - interval '90 days 1 minute' where account_id = $1", accountID); err != nil {
				t.Fatal(err)
			}
			return "", ownPassword
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newBuiltIn(t, installation.Registration{}, nil)
			accountID, _ := f.register(t, "ada@example.com", ownPassword)
			here, there := f.signInFrom(t, "", "ada@example.com"), f.signInFrom(t, "", "ada@example.com")
			renewed, password := tc.void(t, f, accountID, here)
			_, err := f.db.Pool.Exec(context.Background(), `update account_credentials set failed_attempts = 10, last_failed_at = now(),
				locked_until = now() + interval '1 minute' where account_id = $1`, accountID)
			if err != nil {
				t.Fatal(err)
			}
			for name, cookie := range map[string]string{"this": here, "the other": there} {
				if !f.lockedOut(t, cookie, "ada@example.com", password) {
					t.Errorf("the cookie %s browser had before still holds", name)
				}
			}
			if renewed != "" && f.lockedOut(t, renewed, "ada@example.com", password) {
				t.Error("the browser that set the password is locked out")
			}
		})
	}
}

// One-time codes count on the same counter as the password before them. From a known browser both steps pass while the
// account is locked; codes guessed there stop at ten, and the right password does not give them another ten.
func TestTheSecondStepCountsOnTheBrowserToo(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	accountID, _ := f.register(t, "ada@example.com", ownPassword)
	known := f.signInFrom(t, "", "ada@example.com")
	key := []byte("12345678901234567890")
	if _, err := f.db.Pool.Exec(context.Background(), "insert into account_totp (account_id, secret) values ($1, $2)", accountID, f.box.Seal(auth.PurposeTOTPSecret, key)); err != nil {
		t.Fatal(err)
	}
	// Whoever knows the password and guesses codes locks the account.
	guess := func(ctx context.Context, times int) {
		t.Helper()
		result, err := f.signIn.SignIn(ctx, "ada@example.com", ownPassword)
		if err != nil || result.SecondStep == "" || result.Browser != "" {
			t.Fatalf("first step: %+v, %v", result, err)
		}
		for i := range times {
			if _, err := f.signIn.SecondStep(ctx, result.SecondStep, fmt.Sprintf("%06d", 100000+i)); !errors.Is(err, auth.ErrInvalidCredentials) {
				t.Fatalf("a wrong code: %v", err)
			}
		}
	}
	guess(browserWith(""), 10)
	if !f.lockedOut(t, "", "ada@example.com", ownPassword) {
		t.Fatal("ten wrong codes did not lock the account")
	}

	guess(browserWith(known), 9)
	first, err := f.signIn.SignIn(browserWith(known), "ada@example.com", ownPassword)
	if err != nil || first.SecondStep == "" {
		t.Fatalf("the password from the known browser: %+v, %v", first, err)
	}
	if counts := f.browserFailures(t, accountID); counts[len(counts)-1] != 9 {
		t.Errorf("the browsers counted %v after the right password, want the 9 wrong codes for the last one", counts)
	}
	signedIn, err := f.signIn.SecondStep(browserWith(known), first.SecondStep, auth.TOTPNow(key))
	if err != nil || signedIn.SessionToken == "" || signedIn.Browser == "" {
		t.Fatalf("the code from the known browser: %+v, %v", signedIn, err)
	}
	if n := f.failures(t, accountID); n != 10 {
		t.Errorf("%d failures of the account after its owner signed in, want the 10 from elsewhere", n)
	}

	guess(browserWith(signedIn.Browser), 10)
	if !f.lockedOut(t, signedIn.Browser, "ada@example.com", ownPassword) {
		t.Error("ten wrong codes did not lock the browser")
	}
}

// The password that confirms a change in the settings counts on the browser's counter as well: a lockout from elsewhere
// does not keep a signed-in owner from changing the password.
func TestTheSettingsCountOnTheBrowserToo(t *testing.T) {
	t.Parallel()
	f := newBuiltIn(t, installation.Registration{}, nil)
	accountID, session := f.register(t, "ada@example.com", ownPassword)
	sessionID := f.sessionOf(t, session)
	known := f.signInFrom(t, "", "ada@example.com")
	f.lockFromOutside(t, "ada@example.com")
	if err := f.signIn.RequestEmailChange(browserWith(""), accountID, sessionID, "new@example.com", ownPassword, "en"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("from an unknown browser: %v", err)
	}
	if err := f.signIn.RequestEmailChange(browserWith(known), accountID, sessionID, "new@example.com", "wrong password", "en"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("a wrong password: %v", err)
	}
	if counts := f.browserFailures(t, accountID); counts[len(counts)-1] != 1 {
		t.Errorf("the browsers counted %v, want 1 for the last one", counts)
	}
	if err := f.signIn.RequestEmailChange(browserWith(known), accountID, sessionID, "new@example.com", ownPassword, "en"); err != nil {
		t.Errorf("from the known browser: %v", err)
	}
	if counts := f.browserFailures(t, accountID); counts[len(counts)-1] != 0 {
		t.Errorf("the browsers counted %v after the right password, want 0 for the last one", counts)
	}
	if n := f.failures(t, accountID); n != 10 {
		t.Errorf("%d failures of the account, want the 10 from elsewhere", n)
	}
}

// A sign-in through a provider makes no browser known: whoever has only that would get ten guesses at the password with
// each, and a browser that locked itself out would be free again.
func TestAProviderSignInGivesNoAttempts(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	accountID, _ := f.register(t, "ada@example.com", ownPassword)
	if _, err := f.db.Pool.Exec(context.Background(), "insert into account_identities (account_id, provider, subject) values ($1, $2, 'sub-ada')", accountID, f.trusted.ID); err != nil {
		t.Fatal(err)
	}
	known := f.signInFrom(t, "", "ada@example.com")
	for range 10 {
		if !f.lockedOut(t, known, "ada@example.com", "wrong password") {
			t.Fatal("a wrong password signed in")
		}
	}
	before := f.browserFailures(t, accountID)
	result, err := f.signIn.SignInThrough(browserWith(known), f.trusted, providerTokens("sub-ada", "ada@example.com", "sid-ada"), f.browser, "en")
	if err != nil || result.SessionToken == "" {
		t.Fatalf("SignInThrough: %+v, %v", result, err)
	}
	if after := f.browserFailures(t, accountID); !slices.Equal(after, before) {
		t.Errorf("failures per browser %v after a sign-in through the provider, want %v as before", after, before)
	}
	if !f.lockedOut(t, known, "ada@example.com", ownPassword) {
		t.Error("the sign-in through the provider ended the lockout of the browser")
	}
}
