package auth

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/crypto/argon2"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/commonpasswords"
)

// Passwords are hashed with Argon2id (RFC 9106) and stored as a PHC string with their parameters,
// $argon2id$v=19$m=<KiB>,t=<passes>,p=<lanes>$<salt>$<hash>, salt and hash in base64 without padding
// (docs/specification.md 5.3). A hash made with other parameters than these still checks; it is made anew with these at
// the next sign-in.

// PasswordParams are the cost of a hash. The defaults are the minimum OWASP recommends for Argon2id.
type PasswordParams struct {
	// Memory in KiB.
	Memory  uint32
	Passes  uint32
	Lanes   uint8
	SaltLen int
	KeyLen  uint32
}

// DefaultPasswordParams are what new hashes are made with.
var DefaultPasswordParams = PasswordParams{Memory: 19 * 1024, Passes: 2, Lanes: 1, SaltLen: 16, KeyLen: 32}

const (
	// MinPasswordLength counts characters, as the realm did; MaxPasswordBytes bounds what a hash is computed over.
	MinPasswordLength = 10
	MaxPasswordBytes  = 1024
	// maxStoredParams bounds the parameters a stored hash may name: a hash in the database is no reason to take a
	// gigabyte or a minute.
	maxStoredMemory = 256 * 1024
	maxStoredPasses = 16
	maxStoredLanes  = 16
	// concurrentHashes is how many hashes a pod computes at once. Each takes Memory; a burst of sign-ins waits for a
	// slot instead of taking the pod's memory.
	concurrentHashes = 4
)

// ErrPasswordFormat means a stored hash is no PHC string of Argon2id that this code can check.
var ErrPasswordFormat = errors.New("auth: stored password hash cannot be read")

// Passwords hashes and checks passwords, at most concurrentHashes at a time.
type Passwords struct {
	params PasswordParams
	slots  chan struct{}
	// standIn is a hash of nothing anybody can type, made with params: a sign-in for an address without an account
	// is checked against it, so that it takes as long as one for an address with an account.
	standIn string
}

// NewPasswords returns the hasher for params.
func NewPasswords(params PasswordParams) (*Passwords, error) {
	p := &Passwords{params: params, slots: make(chan struct{}, concurrentHashes)}
	standIn, err := p.hash(context.Background(), string(make([]byte, MaxPasswordBytes+1)))
	if err != nil {
		return nil, err
	}
	p.standIn = standIn
	return p, nil
}

// acquire waits for a slot; it gives up when ctx ends.
func (p *Passwords) acquire(ctx context.Context) error {
	select {
	case p.slots <- struct{}{}:
		return nil
	case <-ctx.Done():
		return fmt.Errorf("wait to hash a password: %w", ctx.Err())
	}
}

func (p *Passwords) release() { <-p.slots }

// Hash returns the PHC string of a password that CheckPassword accepted.
func (p *Passwords) Hash(ctx context.Context, password string) (string, error) {
	if len(password) > MaxPasswordBytes {
		return "", errors.New("auth: password too long to hash")
	}
	return p.hash(ctx, password)
}

func (p *Passwords) hash(ctx context.Context, password string) (string, error) {
	salt := make([]byte, p.params.SaltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	if err := p.acquire(ctx); err != nil {
		return "", err
	}
	key := argon2.IDKey([]byte(password), salt, p.params.Passes, p.params.Memory, p.params.Lanes, p.params.KeyLen)
	p.release()
	return encodePHC(p.params, salt, key), nil
}

// Verify reports whether password matches the stored hash, and whether the hash should be made anew because it was
// made with other parameters. An empty stored hash (no account, or one without a password) is checked against the
// stand-in and never matches, in the same time. The comparison takes constant time.
func (p *Passwords) Verify(ctx context.Context, stored, password string) (matches, rehash bool, err error) {
	known := stored != ""
	if !known {
		stored = p.standIn
	}
	params, salt, want, err := decodePHC(stored)
	if err != nil {
		return false, false, err
	}
	if len(password) > MaxPasswordBytes {
		// Nothing that long was ever hashed; the time is spent all the same.
		password = ""
		known = false
	}
	if err := p.acquire(ctx); err != nil {
		return false, false, err
	}
	got := argon2.IDKey([]byte(password), salt, params.Passes, params.Memory, params.Lanes, uint32(len(want)))
	p.release()
	equal := subtle.ConstantTimeCompare(got, want) == 1
	return equal && known, equal && known && params != p.params, nil
}

func encodePHC(params PasswordParams, salt, key []byte) string {
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s", argon2.Version, params.Memory, params.Passes, params.Lanes,
		base64.RawStdEncoding.EncodeToString(salt), base64.RawStdEncoding.EncodeToString(key))
}

func decodePHC(encoded string) (PasswordParams, []byte, []byte, error) {
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[0] != "" || parts[1] != "argon2id" || parts[2] != "v="+strconv.Itoa(argon2.Version) {
		return PasswordParams{}, nil, nil, ErrPasswordFormat
	}
	var params PasswordParams
	var lanes uint32
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &params.Memory, &params.Passes, &lanes); err != nil {
		return PasswordParams{}, nil, nil, ErrPasswordFormat
	}
	if params.Memory < 8 || params.Memory > maxStoredMemory || params.Passes < 1 || params.Passes > maxStoredPasses ||
		lanes < 1 || lanes > maxStoredLanes || params.Memory < 8*lanes {
		return PasswordParams{}, nil, nil, ErrPasswordFormat
	}
	params.Lanes = uint8(lanes)
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil || len(salt) < 8 {
		return PasswordParams{}, nil, nil, ErrPasswordFormat
	}
	key, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil || len(key) < 16 || len(key) > 64 {
		return PasswordParams{}, nil, nil, ErrPasswordFormat
	}
	params.SaltLen = len(salt)
	params.KeyLen = uint32(len(key))
	return params, salt, key, nil
}

// CheckPassword returns the code of a field error for a new password, or "" if it is acceptable: at least
// MinPasswordLength characters, at most MaxPasswordBytes, valid text, not the address, not on the list of common
// passwords and none of the simple patterns (docs/specification.md 5.3). names are those that make no password with
// digits: the application's and the person's; what stands before the @ of the address, or before a + there, counts as one. Only a new password
// is checked: one that was set before a rule came stays valid.
func CheckPassword(password, email string, names ...string) string {
	local, _, _ := strings.Cut(email, "@")
	local, _, _ = strings.Cut(local, "+")
	switch {
	case password == "":
		return apierror.FieldRequired
	case !utf8.ValidString(password) || strings.ContainsRune(password, 0):
		return apierror.FieldInvalid
	case len(password) > MaxPasswordBytes:
		return apierror.FieldTooLong
	case utf8.RuneCountInString(strings.TrimSpace(password)) < MinPasswordLength:
		// Without the spaces around it, which the list does not see either: "password" and two spaces is neither long
		// enough nor on the list of longer ones.
		return apierror.FieldTooShort
	case email != "" && strings.EqualFold(strings.TrimSpace(password), strings.TrimSpace(email)):
		return apierror.FieldNotAllowed
	case commonpasswords.Contains(password):
		return apierror.FieldTooCommon
	case simplePassword(commonpasswords.Fold(password), append(names, local)):
		return apierror.FieldTooSimple
	}
	return ""
}

// simplePassword reports whether a password, in lower case, follows a pattern that is tried early and that no list
// holds in all its forms: one character over and over, digits or letters in a row, or a name with digits.
func simplePassword(password string, names []string) bool {
	runes := []rune(password)
	repeated, up, down := true, true, true
	for i := 1; i < len(runes); i++ {
		repeated = repeated && runes[i] == runes[i-1]
		up = up && follows(runes[i-1], runes[i])
		down = down && follows(runes[i], runes[i-1])
	}
	return repeated || up || down || nameWithDigits(password, names)
}

// follows reports whether b comes right after a, as on a keyboard: 0 after 9, and a after z.
func follows(a, b rune) bool {
	switch {
	case a == '9':
		return b == '0'
	case a == 'z':
		return b == 'a'
	case a >= '0' && a < '9', a >= 'a' && a < 'z':
		return b == a+1
	}
	return false
}

// nameWithDigits reports whether the letters of a password, in lower case, are one of the names or a part of one, such
// as the first name. A single letter is no name: too many passwords have just one.
func nameWithDigits(password string, names []string) bool {
	noLetter := func(r rune) bool { return !unicode.IsLetter(r) }
	letters := strings.Join(strings.FieldsFunc(password, noLetter), "")
	if utf8.RuneCountInString(letters) < 2 {
		return false
	}
	for _, name := range names {
		parts := strings.FieldsFunc(strings.ToLower(name), noLetter)
		if letters == strings.Join(parts, "") || slices.Contains(parts, letters) {
			return true
		}
	}
	return false
}
