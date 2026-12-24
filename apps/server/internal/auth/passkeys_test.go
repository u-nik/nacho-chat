package auth_test

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/asn1"
	"encoding/base64"
	"math/big"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/go-webauthn/webauthn/protocol/webauthncbor"
	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// A passkey belongs to a host name: an installation reached under an IP address has none, one with a port has.
func TestPasskeysNeedAHostName(t *testing.T) {
	for host, works := range map[string]bool{
		"chat.example":             true,
		"Chat.Example":             true,
		"app.nacho.localhost:8443": true,
		"localhost":                true,
		"192.0.2.10":               false,
		"[2001:db8::1]:8443":       false,
	} {
		_, err := auth.NewPasskeys(urls.New(&url.URL{Scheme: "https", Host: host}))
		if (err == nil) != works {
			t.Errorf("%s: %v, want passkeys to work: %t", host, err, works)
		}
	}
}

// The log says which check refused a new passkey, for whoever set a wrong address, but nothing the browser sent.
func TestTheReasonForARefusedPasskeyQuotesNothing(t *testing.T) {
	passkeys, err := auth.NewPasskeys(urls.New(&url.URL{Scheme: "https", Host: "chat.example"}))
	if err != nil {
		t.Fatal(err)
	}
	accountID := uuid.New()
	challenge := base64.RawURLEncoding.EncodeToString([]byte("a challenge of thirty-two bytes!"))
	handle := base64.RawURLEncoding.EncodeToString(accountID[:])
	here, elsewhere := authtest.NewAuthenticator("https://chat.example"), authtest.NewAuthenticator("https://chat.example")
	if err := passkeys.CheckNew(accountID, challenge, here.Make(challenge, handle)); err != nil {
		t.Fatalf("a passkey that holds: %v", err)
	}
	elsewhere.Origin = "https://quoted.example"
	if err := passkeys.CheckNew(accountID, challenge, elsewhere.Make(challenge, handle)); err == nil || !strings.HasSuffix(err.Error(), ": Error validating origin") {
		t.Errorf("a passkey made elsewhere: %v", err)
	}
	// A certificate whose address cannot be read: the library's error quotes it.
	quoting := here.Make(challenge, handle)
	quoting.AttestationObject = withCertificate(t, quoting.AttestationObject, "https://quoted.example/%zz")
	if err := passkeys.CheckNew(accountID, challenge, quoting); err == nil || strings.Contains(err.Error(), "quoted") || !strings.HasSuffix(err.Error(), ": invalid_attestation") {
		t.Errorf("a passkey with a certificate that cannot be read: %v", err)
	}
}

// withCertificate returns the attestation of a new passkey with a certificate of its authenticator that names address.
func withCertificate(t *testing.T, attestation, address string) string {
	t.Helper()
	encoded, err := base64.RawURLEncoding.DecodeString(attestation)
	if err != nil {
		t.Fatal(err)
	}
	var object map[string]any
	if err := webauthncbor.Unmarshal(encoded, &object); err != nil {
		t.Fatal(err)
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	// The other names of the certificate (RFC 5280, 4.2.1.6), an address among them as [6].
	names, err := asn1.Marshal([]asn1.RawValue{{Class: asn1.ClassContextSpecific, Tag: 6, Bytes: []byte(address)}})
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{SerialNumber: big.NewInt(1), NotAfter: time.Now().Add(time.Hour), ExtraExtensions: []pkix.Extension{{Id: asn1.ObjectIdentifier{2, 5, 29, 17}, Value: names}}}
	certificate, err := x509.CreateCertificate(rand.Reader, template, template, key.Public(), key)
	if err != nil {
		t.Fatal(err)
	}
	object["fmt"], object["attStmt"] = "packed", map[string]any{"alg": -7, "sig": []byte{1}, "x5c": []any{certificate}}
	if encoded, err = webauthncbor.Marshal(object); err != nil {
		t.Fatal(err)
	}
	return base64.RawURLEncoding.EncodeToString(encoded)
}
