package api

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/netip"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
)

// The brake per IP address before there is a session (docs/specification.md 5.3, 5.7). The lockout counts per account
// and does not see one password tried on many; this counts the failures of an address, whatever the Ingress does. Like
// the other limits of frequent actions it counts in the memory of the pod (package ratelimit): with n pods, up to n
// times as many failures get through.

// heldUp is how long an attempt waits once its address has failed too often and the address may be everybody's.
const heldUp = 2 * time.Second

// guessedOperations take a password, a code, a passkey, a link or an address from somebody without a session. The others
// with a password belong to a session: there it is the password of one account, which the lockout and the class
// credentials guard. The exchanges of the desktop app and of connected applications take codes of 32 random bytes, which
// nobody guesses, and those of one provider's applications come from few addresses.
var guessedOperations = map[string]bool{
	"CreateRegistration":         true,
	"CreateSignIn":               true,
	"CreateSignInCode":           true,
	"CreatePasskeyChallenge":     true,
	"CreateSignInPasskey":        true,
	"CreatePasswordReset":        true,
	"CreatePassword":             true,
	"CreateEmailConfirmation":    true,
	"CreateIdentityLookup":       true,
	"CreateIdentityRejection":    true,
	"CreateIdentityConfirmation": true,
}

// failedGuess reports whether an operation ended because what it was given is wrong. An address that is no address, or
// a new password against the rules, is no guess. Asking for a link for an address without an account succeeds like any
// other, and the brake keeps it that way: if it counted, it would tell who has an account.
func failedGuess(err error) bool {
	var answer *apierror.Error
	if !errors.As(err, &answer) {
		return false
	}
	switch answer.Code {
	case apierror.CodeInvalidCredentials, apierror.CodeLinkInvalid, apierror.CodeCaptchaFailed:
		return true
	}
	return false
}

// nat64 is the prefix under which a network with IPv6 alone sees IPv4 addresses, in the last 32 bits (RFC 6052).
var nat64 = netip.MustParsePrefix("64:ff9b::/96")

// addressKey is what the brake counts an address under: an IPv6 address by its first 64 bits, since whoever has one has
// all the others of its network, but one that stands for an IPv4 address as that. It stays in memory, and no log names
// it.
func addressKey(address netip.Addr) string {
	if nat64.Contains(address) {
		bytes := address.As16()
		return netip.AddrFrom4([4]byte(bytes[12:])).String()
	}
	if address.Is6() {
		if network, err := address.Prefix(64); err == nil {
			return network.String()
		}
	}
	return address.String()
}

// braked runs an operation of guessedOperations. The attempt takes its place in the bucket of the address first and
// gets it back unless it failed, so that many at once cannot outrun the bucket. Once the bucket is empty, an address
// that is certainly the browser's gets rate_limited. One that may be a proxy's, because the installation does not name
// its proxies, belongs to everybody: refusing it would let anybody lock out all others, so its attempts only wait. That
// slows down whoever tries one after the other, not whoever tries many at once.
func (g *guard) braked(ctx context.Context, r *http.Request, operationID string, run func() (any, error)) (any, error) {
	if !guessedOperations[operationID] || g.limits == nil {
		return run()
	}
	address, certain := httpx.ClientAddress(r, g.trustedProxies)
	key := addressKey(address)
	allowed, wait := g.limits.Allow(ratelimit.SignInFailures, key)
	if !allowed {
		slog.InfoContext(ctx, "too many failures before sign-in from one address", "requestId", httpx.RequestID(ctx),
			"operation", operationID, "refused", certain)
		if certain {
			if operationID == "CreateSignIn" || operationID == "CreateSignInCode" || operationID == "CreateSignInPasskey" {
				g.brakedSignIn()
			}
			return nil, apierror.RateLimited(wait)
		}
		select {
		case <-time.After(heldUp):
		case <-ctx.Done():
			// Whoever gave up reads no answer; it must not count as an error of the server.
			return nil, apierror.RateLimited(heldUp)
		}
		return run()
	}
	response, err := run()
	if !failedGuess(err) {
		g.limits.Return(ratelimit.SignInFailures, key)
	}
	return response, err
}
