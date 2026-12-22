package auth

import (
	"crypto/hmac"
	"crypto/sha1" //nolint:gosec // RFC 6238 and every authenticator app use HMAC-SHA1; its weaknesses do not touch HMAC.
	"crypto/sha256"
	"crypto/subtle"
	"encoding/binary"
	"strings"
	"time"

	"github.com/google/uuid"
)

// One-time codes after RFC 6238, as authenticator apps expect them and Keycloak made them: HMAC-SHA1, six digits, a
// new code every 30 seconds (docs/specification.md 5.3). A code of the step before or after the current one counts
// too, for clocks that are a little off, and each step's code counts once: the account remembers the last step it
// took. Recovery codes stand in for the app when it is lost: each counts once, and only its hash is stored.

const (
	totpPeriod = 30 * time.Second
	totpDigits = 6
	// totpSkew is how many steps before and after the current one count.
	totpSkew = 1
	// TOTPSecretBytes is the length of a new secret: 160 bits, as RFC 4226 recommends.
	TOTPSecretBytes = 20
)

// totpStep returns the number of the 30 seconds that t falls in.
func totpStep(t time.Time) int64 {
	return t.Unix() / int64(totpPeriod/time.Second)
}

// totpCode returns the code of secret for a step: RFC 4226's dynamic truncation of the HMAC of the step's number.
func totpCode(secret []byte, step int64) string {
	mac := hmac.New(sha1.New, secret)
	var counter [8]byte
	binary.BigEndian.PutUint64(counter[:], uint64(step))
	mac.Write(counter[:])
	sum := mac.Sum(nil)
	offset := sum[len(sum)-1] & 0x0f
	value := binary.BigEndian.Uint32(sum[offset:offset+4]) & 0x7fffffff
	code := make([]byte, totpDigits)
	for i := totpDigits - 1; i >= 0; i-- {
		code[i] = byte('0' + value%10)
		value /= 10
	}
	return string(code)
}

// MatchTOTP returns the step whose code code is, among those around now that come after lastStep; ok is false if none
// is. Every candidate is compared, in constant time, so that the time taken says nothing about which one matched.
func MatchTOTP(secret []byte, code string, now time.Time, lastStep int64) (step int64, ok bool) {
	code = strings.TrimSpace(code)
	if len(code) != totpDigits {
		return 0, false
	}
	current := totpStep(now)
	for candidate := current - totpSkew; candidate <= current+totpSkew; candidate++ {
		equal := subtle.ConstantTimeCompare([]byte(totpCode(secret, candidate)), []byte(code)) == 1
		if equal && candidate > lastStep && !ok {
			step, ok = candidate, true
		}
	}
	return step, ok
}

// recoveryAlphabet leaves out what reads like something else (0, 1, l, o).
const recoveryAlphabet = "23456789abcdefghijkmnpqrstuvwxyz"

// NormalizeRecoveryCode returns a recovery code as it is hashed: lower case, without spaces and hyphens, which the
// person may type or leave out as they like.
func NormalizeRecoveryCode(code string) string {
	return strings.Map(func(r rune) rune {
		switch {
		case r == ' ' || r == '-':
			return -1
		case r >= 'A' && r <= 'Z':
			return r + ('a' - 'A')
		}
		return r
	}, strings.TrimSpace(code))
}

// LooksLikeRecoveryCode reports whether a normalized code can be a recovery code at all: then the second step looks it
// up instead of reading it as a one-time code.
func LooksLikeRecoveryCode(normalized string) bool {
	if len(normalized) != recoveryCodeLength {
		return false
	}
	for _, r := range normalized {
		if !strings.ContainsRune(recoveryAlphabet, r) {
			return false
		}
	}
	return true
}

// recoveryCodeLength is ten characters of 32: 50 bits, more than any guessing within the lockout reaches.
const recoveryCodeLength = 10

// HashRecoveryCode returns what is stored of a normalized recovery code of an account. The account is part of the
// input, so that whoever holds a copy of the database tries every code once per account, not once for all of them.
func HashRecoveryCode(accountID uuid.UUID, normalized string) []byte {
	sum := sha256.Sum256([]byte("nacho recovery code\x00" + accountID.String() + "\x00" + normalized))
	return sum[:]
}
