// Package push sends Web Push (RFC 8030) to the browsers that asked for it. The server never sends a
// payload: a push only wakes the service worker of the web client, which then asks the API what is new.
// So nothing about a message passes a push service, and the server keeps no keys of browsers
// (docs/spezifikation.md 3.14). What tells the push service who sends is VAPID (RFC 8292), signed with the
// standard library.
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
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	// MaxEndpointLength is how long the address of a browser at its push service may be; the API
	// description says the same at PushSubscriptionUpdate.
	MaxEndpointLength = 1000
	// MaxSubscriptionsPerAccount is to how many browsers of an account a push goes.
	MaxSubscriptionsPerAccount = 20

	sendTimeout = 10 * time.Second
	// tokenLifetime is how long a signed token is good for; push services take at most a day.
	tokenLifetime = 12 * time.Hour
	// timeToLive is how long the push service keeps a push for a browser that is not reachable. After a
	// day there is the e-mail.
	timeToLive = "86400"
	// topic lets a push take the place of one the push service still holds for the same browser: a
	// device that was off for a day is woken once, not once per message. Every push says the same anyway.
	topic = "new"
)

// services are the push services of the browsers the client supports: Chrome and its relatives, Firefox,
// Safari, Edge. An address is taken if its host is one of these or lies below one, at the port of HTTPS.
// The list keeps a member from making the server call a host or a port of their choosing.
var services = []string{
	"fcm.googleapis.com",
	"push.services.mozilla.com",
	"push.apple.com",
	"notify.windows.com",
}

// ErrGone says that the push service no longer knows the address: the browser has withdrawn it.
var ErrGone = errors.New("push: the push service no longer knows the address")

// Rejected is the answer of a push service that did not take a push. It carries the status only: the
// address of a browser has no place in a log or in the job queue.
type Rejected struct {
	Status int
}

func (e *Rejected) Error() string {
	return fmt.Sprintf("push: push service answered with status %d", e.Status)
}

type Config struct {
	// PrivateKey is the VAPID key of the server: the 32 bytes of a private key on P-256. Without one
	// nothing is sent and no browser can sign up.
	PrivateKey []byte
	// Subject tells the push service whom to turn to: an https or mailto address of the operator.
	Subject string
	// Hosts are push services taken in addition to the built-in ones.
	Hosts []string
	// Transport carries the calls; nil for the one of the standard library. Tests reach their stand-in for
	// a push service through it.
	Transport http.RoundTripper
}

type Sender struct {
	key       *ecdsa.PrivateKey
	publicKey string
	subject   string
	hosts     []string
	client    *http.Client
	now       func() time.Time
}

// NewSender builds the sender of a role. Without a key it is switched off: it takes no address and sends
// nothing.
func NewSender(config Config) (*Sender, error) {
	sender := &Sender{
		subject: config.Subject,
		hosts:   append(append([]string{}, services...), config.Hosts...),
		client: &http.Client{
			Transport: config.Transport,
			Timeout:   sendTimeout,
			// A push service has no reason to send the server elsewhere.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		now: time.Now,
	}
	if len(config.PrivateKey) == 0 {
		return sender, nil
	}
	key, err := ecdsa.ParseRawPrivateKey(elliptic.P256(), config.PrivateKey)
	if err != nil {
		return nil, errors.New("push: the key is not a private key on P-256")
	}
	public, err := key.PublicKey.Bytes()
	if err != nil {
		return nil, errors.New("push: the key has no public part")
	}
	sender.key = key
	sender.publicKey = base64.RawURLEncoding.EncodeToString(public)
	return sender, nil
}

// Enabled reports whether the environment offers Web Push.
func (s *Sender) Enabled() bool {
	return s.key != nil
}

// ApplicationServerKey is the public key a browser signs up with at its push service, empty where Web Push
// is switched off.
func (s *Sender) ApplicationServerKey() string {
	return s.publicKey
}

// Allowed reports whether endpoint is an address the server would call: over HTTPS, at a push service it
// knows.
func (s *Sender) Allowed(endpoint string) bool {
	_, ok := s.target(endpoint)
	return ok
}

func (s *Sender) target(endpoint string) (*url.URL, bool) {
	if len(endpoint) > MaxEndpointLength {
		return nil, false
	}
	target, err := url.Parse(endpoint)
	if err != nil || target.Scheme != "https" || target.User != nil || target.Hostname() == "" {
		return nil, false
	}
	// A push service listens where HTTPS does; another port of its host is somebody else's.
	if port := target.Port(); port != "" && port != "443" {
		return nil, false
	}
	host := strings.ToLower(target.Hostname())
	for _, allowed := range s.hosts {
		if host == allowed || strings.HasSuffix(host, "."+allowed) {
			return target, true
		}
	}
	return nil, false
}

func segment(value any) (string, error) {
	raw, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(raw), nil
}

// token signs who sends, for one push service (RFC 8292): a JWT with ES256, whose signature is r and s
// side by side.
func (s *Sender) token(audience string) (string, error) {
	header, err := segment(map[string]string{"typ": "JWT", "alg": "ES256"})
	if err != nil {
		return "", err
	}
	claims, err := segment(map[string]any{
		"aud": audience,
		"exp": s.now().Add(tokenLifetime).Unix(),
		"sub": s.subject,
	})
	if err != nil {
		return "", err
	}
	signed := header + "." + claims
	digest := sha256.Sum256([]byte(signed))
	r, sig, err := ecdsa.Sign(rand.Reader, s.key, digest[:])
	if err != nil {
		return "", fmt.Errorf("push: sign token: %w", err)
	}
	raw := make([]byte, 64)
	r.FillBytes(raw[:32])
	sig.FillBytes(raw[32:])
	return signed + "." + base64.RawURLEncoding.EncodeToString(raw), nil
}

// Send wakes the browser behind endpoint. ErrGone says that the address is of no use any more; every
// other error may pass. No error names the address.
func (s *Sender) Send(ctx context.Context, endpoint string) error {
	if !s.Enabled() {
		return errors.New("push: web push is switched off")
	}
	target, ok := s.target(endpoint)
	if !ok {
		// Stored before the list of push services changed: as good as gone.
		return ErrGone
	}
	token, err := s.token(target.Scheme + "://" + target.Host)
	if err != nil {
		return err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, target.String(), http.NoBody)
	if err != nil {
		return errors.New("push: the address cannot be called")
	}
	request.Header.Set("Authorization", "vapid t="+token+", k="+s.publicKey)
	request.Header.Set("TTL", timeToLive)
	request.Header.Set("Urgency", "high")
	request.Header.Set("Topic", topic)
	response, err := s.client.Do(request)
	if err != nil {
		// The error of the client repeats the address; only what went wrong beneath is kept.
		var failed *url.Error
		if errors.As(err, &failed) {
			err = failed.Err
		}
		return fmt.Errorf("push: call push service: %w", err)
	}
	defer func() { _ = response.Body.Close() }()
	switch {
	case response.StatusCode >= 200 && response.StatusCode < 300:
		return nil
	case response.StatusCode == http.StatusNotFound || response.StatusCode == http.StatusGone:
		return ErrGone
	default:
		return &Rejected{Status: response.StatusCode}
	}
}
