//go:build integration

package api_test

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
)

// The brake per IP address before a session (docs/specification.md 5.3) through HTTP. The installation of the tests
// names one proxy, so the last entry of X-Forwarded-For is the browser's address.

// from sends JSON before a session as the proxy passes it on from an address; without one, no proxy has seen it.
func (a *app) from(t *testing.T, address, path string, body any) answer {
	t.Helper()
	header := a.writing()
	header["Content-Type"] = "application/json"
	if address != "" {
		header["X-Forwarded-For"] = address
	}
	return a.request(t, a.browser(t), http.MethodPost, path, header, jsonBody(t, body))
}

func TestFailuresBeforeASessionAreBrakedPerAddress(t *testing.T) {
	a := newBuiltInApp(t, installation.Settings{})
	a.startWorker(t)
	a.registered(t, "ada@example.com", "correct horse battery", 0)
	a.limits.set.Store(ratelimit.NewSet(ratelimit.Rules{ratelimit.SignInFailures: {Burst: 3, Every: time.Hour}}, nil))
	const guesser, colleague = "203.0.113.7", "203.0.113.8"
	signIn := func(address, email, password string) answer {
		return a.from(t, address, "/auth/sign-ins", map[string]string{"email": email, "password": password, "captcha": ""})
	}

	// Successes take nothing, however many, and neither do requests for a link, whether the address has an account or
	// not, nor a request that is malformed.
	for range 5 {
		if answer := signIn(guesser, "ada@example.com", "correct horse battery"); answer.status != http.StatusOK {
			t.Fatalf("the right password: %d %s", answer.status, answer.body)
		}
		if answer := a.from(t, guesser, "/auth/password-resets", map[string]string{"email": "nobody@example.com"}); answer.status != http.StatusAccepted {
			t.Fatalf("a reset without an account: %d %s", answer.status, answer.body)
		}
		if answer := a.from(t, guesser, "/auth/registrations", map[string]string{"email": "no address", "captcha": ""}); answer.status != http.StatusBadRequest {
			t.Fatalf("a malformed address: %d %s", answer.status, answer.body)
		}
	}

	// One password tried on many accounts: no lockout sees it, the address does. Each route counts into the same
	// bucket.
	for _, email := range []string{"grace@example.com", "alan@example.com"} {
		if answer := signIn(guesser, email, "a common guess"); !answer.failed(t, http.StatusUnauthorized, "invalid_credentials") {
			t.Fatalf("a wrong password: %d %s", answer.status, answer.body)
		}
	}
	link := map[string]string{"token": strings.Repeat("A", 43), "password": "correct horse battery"}
	if answer := a.from(t, guesser, "/auth/passwords", link); !answer.failed(t, http.StatusGone, "link_invalid") {
		t.Fatalf("a wrong link: %d %s", answer.status, answer.body)
	}
	braked := signIn(guesser, "ada@example.com", "correct horse battery")
	if !braked.failed(t, http.StatusTooManyRequests, "rate_limited") || braked.header.Get("Retry-After") == "" {
		t.Errorf("after three failures: %d %s, Retry-After %q", braked.status, braked.body, braked.header.Get("Retry-After"))
	}
	if answer := a.from(t, guesser, "/auth/passwords", link); !answer.failed(t, http.StatusTooManyRequests, "rate_limited") {
		t.Errorf("another route after three failures: %d %s", answer.status, answer.body)
	}

	// What the browser itself writes in front of the proxy's entry changes nothing, in either direction.
	if answer := signIn("198.51.100.1, "+guesser, "ada@example.com", "correct horse battery"); !answer.failed(t, http.StatusTooManyRequests, "rate_limited") {
		t.Errorf("with an invented address in front: %d %s", answer.status, answer.body)
	}
	for range 5 {
		if answer := signIn(guesser+", "+colleague, "ada@example.com", "correct horse battery"); answer.status != http.StatusOK {
			t.Errorf("another address: %d %s", answer.status, answer.body)
		}
	}
}

// A request that did not come through the named proxies has an address that may be everybody's: its attempts wait once
// the bucket is empty, and none is refused.
func TestAnAddressThatMayBeEverybodysIsOnlyHeldUp(t *testing.T) {
	a := newBuiltInApp(t, installation.Settings{})
	a.startWorker(t)
	a.registered(t, "ada@example.com", "correct horse battery", 0)
	a.limits.set.Store(ratelimit.NewSet(ratelimit.Rules{ratelimit.SignInFailures: {Burst: 1, Every: time.Hour}}, nil))
	signIn := func(password string) (answer, time.Duration) {
		began := time.Now()
		answer := a.from(t, "", "/auth/sign-ins", map[string]string{"email": "ada@example.com", "password": password, "captcha": ""})
		return answer, time.Since(began)
	}
	if answer, _ := signIn("wrong horse battery"); !answer.failed(t, http.StatusUnauthorized, "invalid_credentials") {
		t.Fatalf("a wrong password: %d %s", answer.status, answer.body)
	}
	if answer, took := signIn("correct horse battery"); answer.status != http.StatusOK || took < 2*time.Second {
		t.Errorf("the right password after too many failures: %d %s after %s", answer.status, answer.body, took)
	}
}
