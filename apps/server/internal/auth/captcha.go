package auth

import (
	"bytes"
	"crypto/hmac"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"strings"
	"time"
)

// The captcha of the registration is ALTCHA (docs/specification.md 5.3): api issues a challenge, the widget in the web
// client solves it, and api checks the solution, with code of its own and no call to anybody. A challenge names a key
// derivation (PBKDF2 with SHA-256) and the start of the key that one counter gives; the browser tries counters until
// it finds it. api picks the counter, so it knows the key and signs it (keySignature): checking a solution is then
// one HMAC, not the work itself. The parameters are signed as well, so that nobody makes an easier challenge, and they
// expire. A solution counts once: the caller remembers its signature until it expires (CaptchaSolutions).

const (
	captchaAlgorithm = "PBKDF2/SHA-256"
	captchaKeyLength = 32
	// captchaPrefixLength is how much of the key the challenge shows: half of it, so that only the counter api
	// picked gives it.
	captchaPrefixLength = captchaKeyLength / 2
	// captchaCost is the number of PBKDF2 rounds of one attempt.
	captchaCost = 1000
	// maxCaptchaPayload bounds what a form may bring as a solution; a real one is about 700 bytes.
	maxCaptchaPayload = 4 << 10
)

// ErrCaptcha means a solution does not count: malformed, not signed by this installation, expired or wrong.
var ErrCaptcha = errors.New("auth: captcha not solved")

// CaptchaParameters are what a challenge says, in the order of their names: their JSON is what the signature covers,
// as the widget writes it (keys sorted, nothing escaped).
type CaptchaParameters struct {
	Algorithm    string `json:"algorithm"`
	Cost         int    `json:"cost"`
	ExpiresAt    int64  `json:"expiresAt"`
	KeyLength    int    `json:"keyLength"`
	KeyPrefix    string `json:"keyPrefix"`
	KeySignature string `json:"keySignature"`
	Nonce        string `json:"nonce"`
	Salt         string `json:"salt"`
}

// CaptchaChallenge is what GET /auth/captcha answers.
type CaptchaChallenge struct {
	Parameters CaptchaParameters `json:"parameters"`
	Signature  string            `json:"signature"`
}

// captchaSolution is what the widget found.
type captchaSolution struct {
	Counter    uint32  `json:"counter"`
	DerivedKey string  `json:"derivedKey"`
	Time       float64 `json:"time"`
}

// captchaPayload is what the widget puts into the form, as base64 of its JSON.
type captchaPayload struct {
	Challenge CaptchaChallenge `json:"challenge"`
	Solution  captchaSolution  `json:"solution"`
}

// Captcha issues and checks challenges with the key of the installation.
type Captcha struct {
	signatureKey []byte
	keyKey       []byte
	// maxCounter is the highest counter a challenge may need; the browser tries from 0. A third of it is the least.
	maxCounter int64
	lifetime   time.Duration
	now        func() time.Time
}

// NewCaptcha returns the captcha for the key in secrets.captcha. maxCounter sets the work: about that many attempts of
// captchaCost rounds at the most, two thirds of it on average.
func NewCaptcha(key []byte, maxCounter int64, lifetime time.Duration) (*Captcha, error) {
	if len(key) < 16 {
		return nil, errors.New("auth: captcha key shorter than 16 bytes")
	}
	if maxCounter < 3 || maxCounter > 1<<31 {
		return nil, errors.New("auth: captcha complexity out of range")
	}
	derive := func(label string) []byte {
		mac := hmac.New(sha256.New, key)
		mac.Write([]byte(label))
		return mac.Sum(nil)
	}
	return &Captcha{
		signatureKey: derive("nacho captcha signature"),
		keyKey:       derive("nacho captcha key signature"),
		maxCounter:   maxCounter,
		lifetime:     lifetime,
		now:          time.Now,
	}, nil
}

// Lifetime is how long a challenge holds.
func (c *Captcha) Lifetime() time.Duration { return c.lifetime }

func captchaKey(nonce, salt []byte, counter uint32) ([]byte, error) {
	password := binary.BigEndian.AppendUint32(append([]byte(nil), nonce...), counter)
	return pbkdf2.Key(sha256.New, string(password), salt, captchaCost, captchaKeyLength)
}

func (c *Captcha) sign(parameters CaptchaParameters) (string, error) {
	var canonical bytes.Buffer
	encoder := json.NewEncoder(&canonical)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(parameters); err != nil {
		return "", err
	}
	mac := hmac.New(sha256.New, c.signatureKey)
	mac.Write(bytes.TrimSuffix(canonical.Bytes(), []byte("\n")))
	return hex.EncodeToString(mac.Sum(nil)), nil
}

func (c *Captcha) keySignature(key []byte) []byte {
	mac := hmac.New(sha256.New, c.keyKey)
	mac.Write(key)
	return mac.Sum(nil)
}

// Challenge returns a new challenge.
func (c *Captcha) Challenge() (CaptchaChallenge, error) {
	nonce, salt := make([]byte, 16), make([]byte, 16)
	if _, err := rand.Read(nonce); err != nil {
		return CaptchaChallenge{}, err
	}
	if _, err := rand.Read(salt); err != nil {
		return CaptchaChallenge{}, err
	}
	least := c.maxCounter / 3
	spread, err := rand.Int(rand.Reader, big.NewInt(c.maxCounter-least+1))
	if err != nil {
		return CaptchaChallenge{}, err
	}
	key, err := captchaKey(nonce, salt, uint32(least+spread.Int64()))
	if err != nil {
		return CaptchaChallenge{}, err
	}
	parameters := CaptchaParameters{
		Algorithm:    captchaAlgorithm,
		Cost:         captchaCost,
		ExpiresAt:    c.now().Add(c.lifetime).Unix(),
		KeyLength:    captchaKeyLength,
		KeyPrefix:    hex.EncodeToString(key[:captchaPrefixLength]),
		KeySignature: hex.EncodeToString(c.keySignature(key)),
		Nonce:        hex.EncodeToString(nonce),
		Salt:         hex.EncodeToString(salt),
	}
	signature, err := c.sign(parameters)
	if err != nil {
		return CaptchaChallenge{}, err
	}
	return CaptchaChallenge{Parameters: parameters, Signature: signature}, nil
}

// Verify checks what the widget put into the form. It returns the signature of the challenge, by which the caller
// remembers the solution so that it counts once, and when the challenge expires.
func (c *Captcha) Verify(payload string) (signature []byte, expires time.Time, err error) {
	if payload == "" || len(payload) > maxCaptchaPayload {
		return nil, time.Time{}, ErrCaptcha
	}
	raw, err := base64.StdEncoding.DecodeString(payload)
	if err != nil {
		return nil, time.Time{}, ErrCaptcha
	}
	var solved captchaPayload
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&solved); err != nil || decoder.More() {
		return nil, time.Time{}, ErrCaptcha
	}
	parameters := solved.Challenge.Parameters
	expires = time.Unix(parameters.ExpiresAt, 0)
	if parameters.Algorithm != captchaAlgorithm || parameters.KeyLength != captchaKeyLength || !c.now().Before(expires) {
		return nil, time.Time{}, ErrCaptcha
	}
	signature, err = hex.DecodeString(solved.Challenge.Signature)
	if err != nil {
		return nil, time.Time{}, ErrCaptcha
	}
	want, err := c.sign(parameters)
	if err != nil {
		return nil, time.Time{}, fmt.Errorf("sign captcha parameters: %w", err)
	}
	wantBytes, err := hex.DecodeString(want)
	if err != nil {
		return nil, time.Time{}, fmt.Errorf("decode captcha signature: %w", err)
	}
	if !hmac.Equal(signature, wantBytes) {
		return nil, time.Time{}, ErrCaptcha
	}
	key, err := hex.DecodeString(solved.Solution.DerivedKey)
	keySignature, keyErr := hex.DecodeString(parameters.KeySignature)
	if err != nil || keyErr != nil || len(key) != captchaKeyLength ||
		!strings.HasPrefix(solved.Solution.DerivedKey, parameters.KeyPrefix) ||
		!hmac.Equal(c.keySignature(key), keySignature) {
		return nil, time.Time{}, ErrCaptcha
	}
	return signature, expires, nil
}
