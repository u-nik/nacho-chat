package api

import (
	"context"
	"errors"
	"net/http/httptest"
	"testing"
	"testing/synctest"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
)

// attempt sends one attempt from an address through the brake, which ends with result, and returns what it answers and
// whether the operation ran.
func attempt(t *testing.T, g *guard, forwarded string, result error) (ran bool, err error) {
	t.Helper()
	r := httptest.NewRequest("POST", "/auth/sign-ins", nil)
	r.RemoteAddr = "10.0.0.5:4711"
	if forwarded != "" {
		r.Header.Set("X-Forwarded-For", forwarded)
	}
	_, err = g.braked(t.Context(), r, "CreateSignIn", func() (any, error) {
		ran = true
		return nil, result
	})
	return ran, err
}

func brakeOf(proxies, burst int) *guard {
	return &guard{trustedProxies: proxies, brakedSignIn: func() {}, limits: ratelimit.NewSet(ratelimit.Rules{
		ratelimit.SignInFailures: {Burst: burst, Every: 10 * time.Second},
	}, nil)}
}

func isRateLimited(err error) bool {
	var answer *apierror.Error
	return errors.As(err, &answer) && answer.Code == apierror.CodeRateLimited && answer.RetryAfter > 0
}

// Only what was given wrongly counts, per address, and an address that failed too often is refused before anything is
// checked, until time has passed (docs/specification.md 5.7).
func TestFailuresOfAnAddressAreBraked(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := brakeOf(1, 3)
		for range 10 {
			for _, result := range []error{nil, apierror.InvalidRequest("a new password against the rules"), apierror.SignInExpired(), errors.New("database gone")} {
				if ran, err := attempt(t, g, "203.0.113.7", result); !ran || !errors.Is(err, result) {
					t.Fatalf("an attempt that ends with %v: ran %v, %v", result, ran, err)
				}
			}
		}
		for _, result := range []error{apierror.InvalidCredentials(), apierror.LinkInvalid(), apierror.CaptchaFailed()} {
			if ran, err := attempt(t, g, "203.0.113.7", result); !ran || !errors.Is(err, result) {
				t.Fatalf("a failure within the burst: ran %v, %v", ran, err)
			}
		}
		if ran, err := attempt(t, g, "203.0.113.7", nil); ran || !isRateLimited(err) {
			t.Fatalf("after three failures: ran %v, %v; want rate_limited", ran, err)
		}
		if ran, err := attempt(t, g, "203.0.113.8", nil); !ran || err != nil {
			t.Errorf("another address: ran %v, %v", ran, err)
		}
		time.Sleep(10 * time.Second)
		if ran, err := attempt(t, g, "203.0.113.7", nil); !ran || err != nil {
			t.Errorf("ten seconds later: ran %v, %v", ran, err)
		}
	})
}

// Attempts at once take their place before they are checked, so no more get through than failures are allowed.
func TestManyAttemptsAtOnceDoNotOutrunTheBrake(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := brakeOf(1, 3)
		ran := make(chan bool, 20)
		for range cap(ran) {
			go func() {
				r := httptest.NewRequest("POST", "/auth/sign-ins", nil)
				r.Header.Set("X-Forwarded-For", "203.0.113.7")
				checked := false
				_, _ = g.braked(t.Context(), r, "CreateSignIn", func() (any, error) {
					checked = true
					time.Sleep(time.Second)
					return nil, apierror.InvalidCredentials()
				})
				ran <- checked
			}()
		}
		got := 0
		for range cap(ran) {
			if <-ran {
				got++
			}
		}
		if got != 3 {
			t.Errorf("%d of %d attempts at once were checked, want 3", got, cap(ran))
		}
	})
}

// Whoever has one IPv6 address has all of its network.
func TestAnIPv6NetworkIsOneAddress(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := brakeOf(1, 1)
		if _, err := attempt(t, g, "2001:db8:1:2::1", apierror.InvalidCredentials()); isRateLimited(err) {
			t.Fatal("the first attempt was refused")
		}
		if ran, err := attempt(t, g, "2001:db8:1:2:ffff::9", nil); ran || !isRateLimited(err) {
			t.Errorf("another address of the network: ran %v, %v; want rate_limited", ran, err)
		}
		if ran, err := attempt(t, g, "2001:db8:1:3::1", nil); !ran || err != nil {
			t.Errorf("another network: ran %v, %v", ran, err)
		}
	})
}

// Where IPv4 addresses arrive as IPv6 ones, all of them share the first 64 bits, and still each counts for itself.
func TestAnIPv4AddressBehindNAT64CountsForItself(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := brakeOf(1, 1)
		_, _ = attempt(t, g, "64:ff9b::203.0.113.7", apierror.InvalidCredentials())
		if ran, err := attempt(t, g, "64:ff9b::203.0.113.8", nil); !ran || err != nil {
			t.Errorf("another IPv4 address: ran %v, %v", ran, err)
		}
		if ran, err := attempt(t, g, "203.0.113.7", nil); ran || !isRateLimited(err) {
			t.Errorf("the same address as IPv4: ran %v, %v; want rate_limited", ran, err)
		}
	})
}

// A sign-in the brake refuses counts with those the sign-in refuses itself, so that whoever goes on guessing sets off
// the alert; the other operations are no sign-ins.
func TestABrakedSignInCountsAsRefused(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := brakeOf(1, 1)
		counted := 0
		g.brakedSignIn = func() { counted++ }
		_, _ = attempt(t, g, "203.0.113.7", apierror.InvalidCredentials())
		for operation := range guessedOperations {
			r := httptest.NewRequest("POST", "/auth/sign-ins", nil)
			r.Header.Set("X-Forwarded-For", "203.0.113.7")
			if _, err := g.braked(t.Context(), r, operation, nil); !isRateLimited(err) {
				t.Errorf("%s: %v, want rate_limited", operation, err)
			}
		}
		if counted != 3 {
			t.Errorf("%d counted, want the sign-in and its second step with a code or a passkey", counted)
		}
	})
}

// Where the installation names no proxies, or a request did not come through them, the address may be a proxy's and so
// everybody's: attempts wait, and nobody is locked out, however many others fail.
func TestAnAddressThatMayBeEverybodysIsOnlyHeldUp(t *testing.T) {
	for name, tc := range map[string]struct {
		proxies   int
		forwarded string
	}{
		"no proxies named":         {0, "203.0.113.7"},
		"fewer proxies than named": {2, "203.0.113.7"},
		"past the proxies":         {1, ""},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				g := brakeOf(tc.proxies, 3)
				start := time.Now()
				for range 3 {
					_, _ = attempt(t, g, tc.forwarded, apierror.InvalidCredentials())
				}
				if waited := time.Since(start); waited != 0 {
					t.Errorf("held up for %v within the burst", waited)
				}
				for range 3 {
					start = time.Now()
					if ran, err := attempt(t, g, tc.forwarded, nil); !ran || err != nil {
						t.Fatalf("somebody else behind the address: ran %v, %v", ran, err)
					}
					if waited := time.Since(start); waited != heldUp {
						t.Errorf("held up for %v, want %v", waited, heldUp)
					}
				}
			})
		})
	}
}

// Whoever gives up while their attempt is held up costs nothing more.
func TestAnAttemptThatIsHeldUpEndsWithItsRequest(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := brakeOf(0, 1)
		_, _ = attempt(t, g, "", apierror.InvalidCredentials())
		ctx, cancel := context.WithTimeout(t.Context(), time.Second)
		defer cancel()
		r := httptest.NewRequest("POST", "/auth/sign-ins", nil)
		r.RemoteAddr = "10.0.0.5:4711"
		_, err := g.braked(ctx, r, "CreateSignIn", func() (any, error) {
			t.Error("the operation ran for a request that is gone")
			return nil, nil
		})
		// Not the error of the context, which would be logged and counted as one of the server.
		if !isRateLimited(err) {
			t.Errorf("err = %v, want rate_limited", err)
		}
	})
}
