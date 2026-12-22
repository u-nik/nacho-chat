// Package secret encrypts what the application has to keep but must not be readable in the database or in
// a cookie: refresh tokens and the state of a running login.
package secret

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"strings"
)

// ErrInvalid means the value was not sealed with one of the configured keys or has been altered.
var ErrInvalid = errors.New("secret: value cannot be opened")

// Box seals with its first key and opens with any of them. Replacing a key takes three releases, because
// pods of two releases run side by side during a rollout: first the new key is added at the end, so that
// every pod can open it; then it moves to the front; then the old key is dropped. The last step waits for
// as long as a session lives without activity: a refresh token is sealed anew only when it is renewed, and
// dropping the key earlier signs out everyone whose token still carries the old one.
type Box struct {
	aeads []cipher.AEAD
}

func NewBox(keys [][]byte) (*Box, error) {
	if len(keys) == 0 {
		return nil, errors.New("secret: at least one key is required")
	}
	box := &Box{}
	for _, key := range keys {
		block, err := aes.NewCipher(key)
		if err != nil {
			return nil, err
		}
		aead, err := cipher.NewGCM(block)
		if err != nil {
			return nil, err
		}
		box.aeads = append(box.aeads, aead)
	}
	return box, nil
}

// Seal encrypts plaintext. The purpose is bound into the value: something sealed as a login state cannot
// be opened as a refresh token.
func (b *Box) Seal(purpose string, plaintext []byte) []byte {
	aead := b.aeads[0]
	nonce := make([]byte, aead.NonceSize())
	// crypto/rand.Read never fails on supported platforms; it aborts the program instead.
	_, _ = rand.Read(nonce)
	return aead.Seal(nonce, nonce, plaintext, []byte(purpose))
}

func (b *Box) Open(purpose string, sealed []byte) ([]byte, error) {
	for _, aead := range b.aeads {
		if len(sealed) < aead.NonceSize() {
			continue
		}
		nonce, ciphertext := sealed[:aead.NonceSize()], sealed[aead.NonceSize():]
		if plaintext, err := aead.Open(nil, nonce, ciphertext, []byte(purpose)); err == nil {
			return plaintext, nil
		}
	}
	return nil, ErrInvalid
}

// NewToken returns a random token for a cookie and the hash under which the database stores it. A copy of
// the database therefore holds nothing a browser could present.
func NewToken() (token string, hash []byte) {
	raw := make([]byte, 32)
	_, _ = rand.Read(raw)
	sum := sha256.Sum256(raw)
	return base64.RawURLEncoding.EncodeToString(raw), sum[:]
}

// HashToken returns the stored form of a token from a cookie; ok is false for anything NewToken cannot
// have produced.
func HashToken(token string) (hash []byte, ok bool) {
	raw, err := base64.RawURLEncoding.DecodeString(token)
	if err != nil || len(raw) != 32 {
		return nil, false
	}
	sum := sha256.Sum256(raw)
	return sum[:], true
}

// BotTokenPrefix starts every token of a bot. Secret scanners recognize a token by it when it is published by
// mistake (docs/specification.md 3.22).
const BotTokenPrefix = "nacho_bot_"

// NewBotToken returns a random token of a bot and the hash under which the database stores it: the prefix and
// what NewToken returns.
func NewBotToken() (token string, hash []byte) {
	random, hash := NewToken()
	return BotTokenPrefix + random, hash
}

// HashBotToken returns the stored form of a bot's token; ok is false for anything NewBotToken cannot have
// produced.
func HashBotToken(token string) (hash []byte, ok bool) {
	random, found := strings.CutPrefix(token, BotTokenPrefix)
	if !found {
		return nil, false
	}
	return HashToken(random)
}

// ConnectionTokenPrefix starts every token of a connected application, access and refresh tokens alike: secret scanners
// recognize it as they do a bot's, and what takes only the other kind of token recognizes it too
// (docs/specification.md 3.30).
const ConnectionTokenPrefix = "nacho_mcp_"

// NewConnectionToken returns a random token of a connected application and the hash under which the database stores
// it: the prefix and what NewToken returns.
func NewConnectionToken() (token string, hash []byte) {
	random, hash := NewToken()
	return ConnectionTokenPrefix + random, hash
}

// HashConnectionToken returns the stored form of a token of a connected application; ok is false for anything
// NewConnectionToken cannot have produced.
func HashConnectionToken(token string) (hash []byte, ok bool) {
	random, found := strings.CutPrefix(token, ConnectionTokenPrefix)
	if !found {
		return nil, false
	}
	return HashToken(random)
}

// RandomString returns n random bytes as URL-safe text, for state and nonce values.
func RandomString(n int) string {
	raw := make([]byte, n)
	_, _ = rand.Read(raw)
	return base64.RawURLEncoding.EncodeToString(raw)
}
