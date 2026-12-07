package push

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func newKey(t *testing.T) []byte {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := key.Bytes()
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

// service is a push service of a test: a server the sender is allowed to call. It stands at the name the
// certificate of httptest is made out to, at the port of HTTPS; the transport leads there.
func service(t *testing.T, handler http.HandlerFunc) (*Sender, string) {
	t.Helper()
	server := httptest.NewTLSServer(handler)
	t.Cleanup(server.Close)
	transport := server.Client().Transport.(*http.Transport).Clone()
	transport.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
	}
	sender, err := NewSender(Config{
		PrivateKey: newKey(t), Subject: "https://nacho.example",
		Hosts: []string{"example.com"}, Transport: transport,
	})
	if err != nil {
		t.Fatal(err)
	}
	return sender, "https://example.com/send/abc"
}

func TestWithoutAKeyPushIsSwitchedOff(t *testing.T) {
	sender, err := NewSender(Config{Subject: "https://nacho.example"})
	if err != nil {
		t.Fatal(err)
	}
	if sender.Enabled() || sender.ApplicationServerKey() != "" {
		t.Error("a sender without a key offers web push")
	}
	if err := sender.Send(context.Background(), "https://fcm.googleapis.com/fcm/send/abc"); err == nil {
		t.Error("a sender without a key sent")
	}
}

func TestAKeyThatIsNoneIsRefused(t *testing.T) {
	for _, raw := range [][]byte{[]byte("short"), make([]byte, 32)} {
		if _, err := NewSender(Config{PrivateKey: raw}); err == nil {
			t.Errorf("a key of %d bytes was taken", len(raw))
		}
	}
}

func TestOnlyAddressesOfPushServicesAreTaken(t *testing.T) {
	sender, err := NewSender(Config{PrivateKey: newKey(t), Hosts: []string{"push.example"}})
	if err != nil {
		t.Fatal(err)
	}
	allowed := []string{
		"https://fcm.googleapis.com/fcm/send/abc",
		"https://updates.push.services.mozilla.com/wpush/v2/abc",
		"https://web.push.apple.com/abc",
		"https://wns2-by3p.notify.windows.com/w/?token=abc",
		"https://FCM.googleapis.com/fcm/send/abc",
		"https://push.example/abc",
		"https://push.example:443/abc",
	}
	for _, endpoint := range allowed {
		if !sender.Allowed(endpoint) {
			t.Errorf("%s is refused", endpoint)
		}
	}
	refused := []string{
		"",
		"fcm.googleapis.com/fcm/send/abc",
		"http://fcm.googleapis.com/fcm/send/abc",
		"https://user@fcm.googleapis.com/fcm/send/abc",
		"https://fcm.googleapis.com.evil.example/abc",
		"https://evilfcm.googleapis.com.example/abc",
		"https://notfcm.googleapis.com/abc",
		"https://169.254.169.254/latest/meta-data",
		"https://localhost/abc",
		"https://fcm.googleapis.com:8443/abc",
		"https://push.example:5432/abc",
		"https://nacho-postgres.nacho.svc/abc",
		"https://fcm.googleapis.com/" + strings.Repeat("a", MaxEndpointLength),
	}
	for _, endpoint := range refused {
		if sender.Allowed(endpoint) {
			t.Errorf("%.60s is taken", endpoint)
		}
	}
}

func TestAPushCarriesNoPayloadAndSaysWhoSends(t *testing.T) {
	var got *http.Request
	var body []byte
	sender, endpoint := service(t, func(w http.ResponseWriter, r *http.Request) {
		got = r.Clone(context.Background())
		body, _ = io.ReadAll(r.Body)
		w.WriteHeader(http.StatusCreated)
	})
	now := time.Date(2026, 12, 6, 10, 0, 0, 0, time.UTC)
	sender.now = func() time.Time { return now }
	if err := sender.Send(context.Background(), endpoint); err != nil {
		t.Fatal(err)
	}
	if got.Method != http.MethodPost || got.URL.Path != "/send/abc" || len(body) != 0 {
		t.Errorf("request = %s %s with %d bytes, want an empty POST to the address", got.Method, got.URL.Path, len(body))
	}
	if got.Header.Get("TTL") != "86400" || got.Header.Get("Urgency") != "high" {
		t.Errorf("TTL = %q, Urgency = %q", got.Header.Get("TTL"), got.Header.Get("Urgency"))
	}
	// One topic for every push: a later one replaces what the push service still holds for the browser.
	if got.Header.Get("Topic") != "new" {
		t.Errorf("Topic = %q", got.Header.Get("Topic"))
	}
	scheme, params, _ := strings.Cut(got.Header.Get("Authorization"), " ")
	token, key, _ := strings.Cut(params, ", ")
	if scheme != "vapid" || !strings.HasPrefix(token, "t=") || key != "k="+sender.ApplicationServerKey() {
		t.Fatalf("Authorization = %q", got.Header.Get("Authorization"))
	}

	parts := strings.Split(strings.TrimPrefix(token, "t="), ".")
	if len(parts) != 3 {
		t.Fatalf("token has %d parts", len(parts))
	}
	var header map[string]string
	var claims struct {
		Audience string `json:"aud"`
		Expires  int64  `json:"exp"`
		Subject  string `json:"sub"`
	}
	for i, into := range []any{&header, &claims} {
		raw, err := base64.RawURLEncoding.DecodeString(parts[i])
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(raw, into); err != nil {
			t.Fatal(err)
		}
	}
	address, _ := url.Parse(endpoint)
	if header["alg"] != "ES256" || header["typ"] != "JWT" {
		t.Errorf("header = %v", header)
	}
	if claims.Audience != "https://"+address.Host || claims.Subject != "https://nacho.example" || claims.Expires != now.Add(tokenLifetime).Unix() {
		t.Errorf("claims = %+v", claims)
	}
	signature, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || len(signature) != 64 {
		t.Fatalf("signature of %d bytes, %v", len(signature), err)
	}
	digest := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	r, s := new(big.Int).SetBytes(signature[:32]), new(big.Int).SetBytes(signature[32:])
	if !ecdsa.Verify(&sender.key.PublicKey, digest[:], r, s) {
		t.Error("the signature does not fit the public key the browser signed up with")
	}
	public, err := base64.RawURLEncoding.DecodeString(sender.ApplicationServerKey())
	if err != nil || len(public) != 65 || public[0] != 4 {
		t.Errorf("public key of %d bytes, want an uncompressed point", len(public))
	}
}

func TestAnAddressThePushServiceForgotIsGone(t *testing.T) {
	for _, status := range []int{http.StatusNotFound, http.StatusGone} {
		sender, endpoint := service(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(status) })
		if err := sender.Send(context.Background(), endpoint); !errors.Is(err, ErrGone) {
			t.Errorf("status %d: error = %v, want ErrGone", status, err)
		}
	}
}

func TestARefusalNamesTheStatusAndNotTheAddress(t *testing.T) {
	for _, status := range []int{http.StatusForbidden, http.StatusTooManyRequests, http.StatusBadGateway, http.StatusFound} {
		sender, endpoint := service(t, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Location", "https://elsewhere.example/")
			w.WriteHeader(status)
		})
		err := sender.Send(context.Background(), endpoint)
		var rejected *Rejected
		if !errors.As(err, &rejected) || rejected.Status != status {
			t.Errorf("status %d: error = %v", status, err)
		}
		if err != nil && strings.Contains(err.Error(), "abc") {
			t.Errorf("status %d: the error names the address: %v", status, err)
		}
	}
}

func TestAnErrorOfTheConnectionDoesNotNameTheAddress(t *testing.T) {
	sender, endpoint := service(t, func(http.ResponseWriter, *http.Request) {})
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	err := sender.Send(ctx, endpoint)
	if err == nil || strings.Contains(err.Error(), "abc") || strings.Contains(err.Error(), "127.0.0.1") {
		t.Errorf("error = %v, want one without the address", err)
	}
	if !errors.Is(err, context.Canceled) {
		t.Errorf("error = %v, want the cause kept", err)
	}
}

func TestAnAddressOutsideTheListIsNeverCalled(t *testing.T) {
	called := false
	sender, endpoint := service(t, func(http.ResponseWriter, *http.Request) { called = true })
	sender.hosts = services
	if err := sender.Send(context.Background(), endpoint); !errors.Is(err, ErrGone) {
		t.Errorf("error = %v, want ErrGone", err)
	}
	if called {
		t.Error("the server was called")
	}
}
