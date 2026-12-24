package auth

import (
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
)

// SetIdentityProviderTimeout shortens how long a renewal waits for the provider.
func (m *Manager) SetIdentityProviderTimeout(timeout time.Duration) { m.idpTimeout = timeout }

// SetNow replaces the clock of the handlers.
func (h *Handlers) SetNow(now func() time.Time) { h.now = now }

// SetNow replaces the clock of the manager.
func (m *Manager) SetNow(now func() time.Time) { m.now = now }

// SetNow replaces the clock of the built-in sign-in.
func (b *BuiltIn) SetNow(now func() time.Time) { b.now = now }

// CheckNew checks a new passkey as AddPasskey does; its error is what the log says of a refused one.
func (p *Passkeys) CheckNew(accountID uuid.UUID, challenge string, answer PasskeyAttestation) error {
	_, err := p.made(accountID, challenge, answer)
	return err
}

// SolveCaptcha solves a new challenge of c as the widget does and returns what the widget would put into the form.
func SolveCaptcha(c *Captcha) (string, error) {
	challenge, err := c.Challenge()
	if err != nil {
		return "", err
	}
	nonce, _ := hex.DecodeString(challenge.Parameters.Nonce)
	salt, _ := hex.DecodeString(challenge.Parameters.Salt)
	for counter := uint32(0); counter < 1<<24; counter++ {
		key, err := captchaKey(nonce, salt, counter)
		if err != nil {
			return "", err
		}
		if strings.HasPrefix(hex.EncodeToString(key), challenge.Parameters.KeyPrefix) {
			payload, err := json.Marshal(captchaPayload{Challenge: challenge, Solution: captchaSolution{Counter: counter, DerivedKey: hex.EncodeToString(key)}})
			return base64.StdEncoding.EncodeToString(payload), err
		}
	}
	return "", errors.New("no counter gives the prefix")
}

// TOTPNow returns the one-time code of secret now.
func TOTPNow(secret []byte) string {
	return totpCode(secret, totpStep(time.Now()))
}
