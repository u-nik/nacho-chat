package outbound

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"testing"
)

// The signature of a call to a system of a space covers the time and the body, keyed with the secret
// (docs/specification.md 3.10, 3.25).
func TestTheSignatureCoversTimeAndBody(t *testing.T) {
	secret := []byte("s3cret")
	body := []byte(`{"command":"deploy"}`)
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte("v1:1700000000:" + string(body)))
	want := "v1=" + hex.EncodeToString(mac.Sum(nil))
	if got := Sign(secret, 1700000000, body); got != want {
		t.Fatalf("Sign = %q, want %q", got, want)
	}
	if Sign(secret, 1700000001, body) == want {
		t.Error("another time signs alike")
	}
	if Sign(secret, 1700000000, []byte(`{"command":"deplo"}`)) == want {
		t.Error("another body signs alike")
	}
	if Sign([]byte("other"), 1700000000, body) == want {
		t.Error("another secret signs alike")
	}
}

// SignedHeader sets the signature and the time it covers.
func TestTheSignedHeaderCarriesSignatureAndTime(t *testing.T) {
	header := http.Header{}
	SignedHeader(header, []byte("s3cret"), 1700000000, []byte("{}"))
	if header.Get(HeaderTimestamp) != "1700000000" || header.Get(HeaderSignature) != Sign([]byte("s3cret"), 1700000000, []byte("{}")) {
		t.Errorf("header = %v", header)
	}
}
