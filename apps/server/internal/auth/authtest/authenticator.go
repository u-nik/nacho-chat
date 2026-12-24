package authtest

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"net/url"

	"github.com/go-webauthn/webauthn/protocol/webauthncbor"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
)

// The flags of authenticator data (WebAuthn, 6.1).
const (
	flagUserPresent    = 0x01
	flagUserVerified   = 0x04
	flagBackupEligible = 0x08
	flagKeyIncluded    = 0x40
)

// Authenticator is a software authenticator with one passkey, together with the browser that reports its answers: it
// signs whatever challenge a test hands it, for the page at Origin.
type Authenticator struct {
	// Origin is the page the browser says it asked for, and RPID the host name the passkey belongs to.
	Origin, RPID string
	// Counter is the signature counter of the next answer; 0 for an authenticator that keeps none.
	Counter uint32
	// Synced says that the passkey can be copied to other devices of the person.
	Synced bool
	// PublicKey is the key a new passkey reports, as COSE numbers its fields, in place of the one it signs with; nil for
	// that one.
	PublicKey map[int]any

	id     []byte
	key    *ecdsa.PrivateKey
	handle []byte
}

// NewAuthenticator returns an authenticator with a new key for the installation at origin.
func NewAuthenticator(origin string) *Authenticator {
	page, err := url.Parse(origin)
	if err != nil {
		panic(err)
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		panic(err)
	}
	id := make([]byte, 32)
	if _, err := rand.Read(id); err != nil {
		panic(err)
	}
	return &Authenticator{Origin: origin, RPID: page.Hostname(), id: id, key: key}
}

// Make answers navigator.credentials.create for a challenge and the handle of an account.
func (a *Authenticator) Make(challenge, handle string) auth.PasskeyAttestation {
	a.handle = decode(handle)
	point, err := a.key.PublicKey.Bytes()
	if err != nil {
		panic(err)
	}
	public := a.PublicKey
	if public == nil {
		// A key of the curve P-256 for ES256 as COSE writes it (RFC 9053); the point is 0x04, x and y.
		public = map[int]any{1: 2, 3: -7, -1: 1, -2: point[1:33], -3: point[33:]}
	}
	data := a.authenticatorData(flagKeyIncluded)
	data = append(data, make([]byte, 16)...) // no make of authenticator (AAGUID)
	data = binary.BigEndian.AppendUint16(data, uint16(len(a.id)))
	data = append(data, a.id...)
	data = append(data, encodeCBOR(public)...)
	return auth.PasskeyAttestation{
		ID:                encode(a.id),
		ClientDataJSON:    encode(a.clientData("webauthn.create", challenge)),
		AttestationObject: encode(encodeCBOR(map[string]any{"fmt": "none", "attStmt": map[string]any{}, "authData": data})),
		Transports:        []string{"internal"},
	}
}

// Answer answers navigator.credentials.get for a challenge.
func (a *Authenticator) Answer(challenge string) auth.PasskeyAssertion {
	clientData := a.clientData("webauthn.get", challenge)
	data := a.authenticatorData(0)
	hash := sha256.Sum256(clientData)
	digest := sha256.Sum256(append(append([]byte{}, data...), hash[:]...))
	signature, err := ecdsa.SignASN1(rand.Reader, a.key, digest[:])
	if err != nil {
		panic(err)
	}
	return auth.PasskeyAssertion{
		ID: encode(a.id), ClientDataJSON: encode(clientData), AuthenticatorData: encode(data), Signature: encode(signature),
		UserHandle: encode(a.handle),
	}
}

func (a *Authenticator) authenticatorData(flags byte) []byte {
	flags |= flagUserPresent | flagUserVerified
	if a.Synced {
		flags |= flagBackupEligible
	}
	hash := sha256.Sum256([]byte(a.RPID))
	return binary.BigEndian.AppendUint32(append(hash[:], flags), a.Counter)
}

func (a *Authenticator) clientData(ceremony, challenge string) []byte {
	data, err := json.Marshal(map[string]any{"type": ceremony, "challenge": challenge, "origin": a.Origin, "crossOrigin": false})
	if err != nil {
		panic(err)
	}
	return data
}

func encodeCBOR(value any) []byte {
	encoded, err := webauthncbor.Marshal(value)
	if err != nil {
		panic(err)
	}
	return encoded
}

func encode(value []byte) string { return base64.RawURLEncoding.EncodeToString(value) }

func decode(value string) []byte {
	decoded, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil {
		panic(err)
	}
	return decoded
}
