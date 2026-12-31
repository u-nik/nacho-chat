// Package outbound is the only way a role calls an address that comes from users: the links of messages, the
// custom commands, the event subscriptions and the web request steps of the workflows of a Space, and the
// documents of the applications people connect (docs/specification.md 3.10, 3.20, 3.25, 3.26, 3.30). Web Push
// keeps its own, stricter list of push services (internal/push).
//
// What it calls: http and https on ports 80 and 443, without credentials in the address, at a host the
// installation allows. Which address a name stands for is checked when the connection is made, by the
// Control function of the dialer: a DNS answer cannot change between the check and the use. Refused are
// loopback, private, link-local, carrier-grade NAT, multicast and the other ranges that do not lead to
// the internet, for IPv4 and IPv6, and the ranges of the cluster the installation names. A redirect of Get is
// checked the same way, at most three of them; Post follows none, nor does Get where the caller wants none. A call
// takes at most five seconds and reads at most as much as the caller allows; it sends no cookies, no credentials
// and a fixed user agent.
//
// Logs and errors name the host and the status, never the path or the query: both can carry what a member
// wrote (docs/specification.md 4.3).
package outbound

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/prometheus/client_golang/prometheus"
	"golang.org/x/net/idna"
)

const (
	// UserAgent is how every call introduces itself: a site that wants nothing to do with Nacho can refuse
	// it by name.
	UserAgent = "Mozilla/5.0 (compatible; Nacho)"
	// Timeout is how long one call may take in all: connecting, redirects and reading the body.
	Timeout = 5 * time.Second
	// MaxRedirects is how often a call follows a redirect.
	MaxRedirects = 3
	// maxHeaderBytes bounds the header of an answer.
	maxHeaderBytes = 64 << 10
)

// Results of a call, as the metric counts them.
const (
	resultOK       = "ok"
	resultRefused  = "refused"
	resultStatus   = "status"
	resultTooLarge = "too_large"
	resultTimeout  = "timeout"
	resultError    = "error"
)

var (
	// ErrRefused means the address may not be called: scheme, port, credentials, a host the installation
	// does not allow, or a name that leads into a refused range.
	ErrRefused = errors.New("outbound: address refused")
	// ErrTooLarge means the answer is larger than the caller allows.
	ErrTooLarge = errors.New("outbound: answer too large")
	// ErrTimeout means the call took longer than Timeout.
	ErrTimeout = errors.New("outbound: call took too long")
	// ErrFailed means the call failed otherwise: no connection, TLS, a broken answer.
	ErrFailed = errors.New("outbound: call failed")
	// errRedirects means more redirects than MaxRedirects.
	errRedirects = errors.New("outbound: too many redirects")
)

// StatusError is an answer other than 200.
type StatusError struct {
	Status int
}

func (e *StatusError) Error() string {
	return "outbound: answered with status " + strconv.Itoa(e.Status)
}

// Config is what an installation sets about calls to the outside (outbound in .infra/values.yaml).
type Config struct {
	// AllowHosts, if not empty, are the only hosts called: each the name itself or one below it.
	AllowHosts []string
	// DenyHosts are never called, nor anything below them. The roles add the names of the installation
	// itself.
	DenyHosts []string
	// InternalHosts may lead into the refused ranges: hosts inside the network that the operating team
	// trusts, such as an intranet. Exactly these names, nothing below them. Locally, the page server of the
	// browser tests.
	InternalHosts []string
	// BlockedRanges are refused besides the built-in ones: the pod and service ranges of the cluster where
	// they are not private addresses.
	BlockedRanges []netip.Prefix
	// Proxy carries every call if set. It resolves names and connects itself, so the check of addresses
	// is its task then; the client still checks the address itself, the host lists and addresses written
	// as numbers.
	Proxy *url.URL
	// ExtraPorts are called besides 80 and 443. Nothing in the configuration of a role sets them: they are
	// for tests, whose servers listen where the system puts them.
	ExtraPorts []string
}

// Client calls addresses from users. It counts its calls by purpose and result (prometheus.Collector).
type Client struct {
	allow    []string
	deny     []string
	internal []string
	ranges   []netip.Prefix
	ports    []string
	proxied  bool
	client   *http.Client
	// direct makes the calls that follow no redirect, over the same connections as client: those of Post, and of Get
	// with NoRedirects.
	direct *http.Client
	calls  *prometheus.CounterVec
	// timeout is Timeout; tests wait less.
	timeout time.Duration
	// lookup resolves a name; tests answer in its place.
	lookup func(ctx context.Context, host string) ([]netip.Addr, error)
}

// Purposes of calls, the label of the metric.
const (
	PurposeLinkPreview       = "link_preview"
	PurposeCustomCommand     = "custom_command"
	PurposeEventSubscription = "event_subscription"
	PurposeWorkflow          = "workflow"
	PurposeApplication       = "application"
)

// Headers of a signed call (SignedHeader).
const (
	HeaderSignature = "X-Nacho-Signature"
	HeaderTimestamp = "X-Nacho-Timestamp"
	signatureScheme = "v1"
)

// Sign returns the signature of a call to a system of a space: HMAC-SHA256 with the secret over "v1:", the time in
// Unix seconds, ":" and the body, in hexadecimal, behind "v1=". The receiver computes it again and rejects a call
// whose time is more than five minutes off. Custom commands, event subscriptions and the web request steps of
// workflows sign alike, so that a receiver checks all of them with one piece of code (docs/specification.md 3.10,
// 3.25, 3.26).
func Sign(secret []byte, timestamp int64, body []byte) string {
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(signatureScheme + ":" + strconv.FormatInt(timestamp, 10) + ":"))
	mac.Write(body)
	return signatureScheme + "=" + hex.EncodeToString(mac.Sum(nil))
}

// SignedHeader sets the signature of a call and the time it covers.
func SignedHeader(header http.Header, secret []byte, timestamp int64, body []byte) {
	header.Set(HeaderSignature, Sign(secret, timestamp, body))
	header.Set(HeaderTimestamp, strconv.FormatInt(timestamp, 10))
}

// New builds the client of a role.
func New(config Config) *Client {
	c := &Client{
		allow:    normalized(config.AllowHosts),
		deny:     normalized(config.DenyHosts),
		internal: normalized(config.InternalHosts),
		ranges:   append(slices.Clone(builtInRanges), config.BlockedRanges...),
		ports:    append([]string{"80", "443"}, config.ExtraPorts...),
		proxied:  config.Proxy != nil,
		timeout:  Timeout,
		calls: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "nacho_outbound_requests_total",
			Help: "Calls to addresses from users, by purpose and result: ok, refused, status, too_large, timeout or error.",
		}, []string{"purpose", "result"}),
		lookup: func(ctx context.Context, host string) ([]netip.Addr, error) {
			return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
		},
	}
	// Every result from the start: a rate over a counter that appears late misses its first increase.
	for _, purpose := range []string{PurposeLinkPreview, PurposeCustomCommand, PurposeEventSubscription, PurposeWorkflow, PurposeApplication} {
		for _, result := range []string{resultOK, resultRefused, resultStatus, resultTooLarge, resultTimeout, resultError} {
			c.calls.WithLabelValues(purpose, result)
		}
	}
	transport := &http.Transport{
		// Only the proxy the installation names, never one from the environment of the process.
		Proxy:                  nil,
		DialContext:            c.dial,
		ForceAttemptHTTP2:      true,
		TLSHandshakeTimeout:    Timeout,
		ResponseHeaderTimeout:  Timeout,
		MaxResponseHeaderBytes: maxHeaderBytes,
		MaxIdleConns:           16,
		IdleConnTimeout:        30 * time.Second,
	}
	if config.Proxy != nil {
		transport.Proxy = http.ProxyURL(config.Proxy)
		// The only connection is the one to the proxy, which the installation chose itself.
		transport.DialContext = (&net.Dialer{Timeout: Timeout}).DialContext
	}
	c.client = &http.Client{
		Transport: transport,
		// No cookies: Jar stays nil.
		CheckRedirect: func(request *http.Request, via []*http.Request) error {
			if len(via) > MaxRedirects {
				return errRedirects
			}
			return c.check(request.URL)
		},
	}
	c.direct = &http.Client{
		Transport: transport,
		// A signed body goes to the address it was signed for, and nowhere else: a redirect is an answer like any
		// other that is not 2xx.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	return c
}

func (c *Client) Describe(ch chan<- *prometheus.Desc) { c.calls.Describe(ch) }

func (c *Client) Collect(ch chan<- prometheus.Metric) { c.calls.Collect(ch) }

func normalized(hosts []string) []string {
	var out []string
	for _, host := range hosts {
		if ascii, ok := ASCIIHost(strings.TrimSpace(host)); ok {
			host = ascii
		}
		if host = strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), "."); host != "" {
			out = append(out, host)
		}
	}
	return out
}

// below reports whether host is one of names or lies below one of them.
func below(host string, names []string) bool {
	for _, name := range names {
		if host == name || strings.HasSuffix(host, "."+name) {
			return true
		}
	}
	return false
}

// hostOf is the host of an address as the lists compare it and as net/http connects to it: lower case,
// without a final dot, and a name outside ASCII in its ASCII form (IDNA), as net/http converts it. A name in
// full-width letters is the same host as in ASCII. Empty if such a name has no ASCII form.
func hostOf(address *url.URL) string {
	host, ok := ASCIIHost(address.Hostname())
	if !ok {
		return ""
	}
	return strings.TrimSuffix(strings.ToLower(host), ".")
}

// ASCIIHost is a host name as net/http connects to it: one outside ASCII in its ASCII form (IDNA), any
// other as it is. False if a name outside ASCII has no such form.
func ASCIIHost(host string) (string, bool) {
	for i := range len(host) {
		if host[i] >= utf8.RuneSelf {
			ascii, err := idna.Lookup.ToASCII(host)
			return ascii, err == nil
		}
	}
	return host, true
}

// check reports whether an address may be called at all, before anything is resolved: ErrRefused if not.
// Where the name leads is checked only when connecting.
func (c *Client) check(address *url.URL) error {
	if address.Scheme != "http" && address.Scheme != "https" {
		return fmt.Errorf("%w: scheme", ErrRefused)
	}
	if address.User != nil || address.Opaque != "" {
		return fmt.Errorf("%w: credentials", ErrRefused)
	}
	host := hostOf(address)
	if host == "" {
		return fmt.Errorf("%w: no host or none in ASCII", ErrRefused)
	}
	if port := address.Port(); port != "" && !slices.Contains(c.ports, port) {
		return fmt.Errorf("%w: port", ErrRefused)
	}
	if below(host, c.deny) {
		return fmt.Errorf("%w: host denied", ErrRefused)
	}
	if len(c.allow) > 0 && !below(host, c.allow) {
		return fmt.Errorf("%w: host not allowed", ErrRefused)
	}
	// Through a proxy no connection of this client sees where a name leads; an address written as a number
	// is checked here at least.
	if c.proxied && !slices.Contains(c.internal, host) {
		if ip, err := netip.ParseAddr(host); err == nil && c.blocked(ip) {
			return fmt.Errorf("%w: address", ErrRefused)
		}
	}
	return nil
}

// Allowed reports whether an address may be called at all, ErrRefused if not: what a call checks before it
// connects, and an address written as a number in a refused range. Where a name leads is only known when a call
// connects, so an address that passes here can still be refused then.
func (c *Client) Allowed(address *url.URL) error {
	if err := c.check(address); err != nil {
		return ErrRefused
	}
	host := hostOf(address)
	if slices.Contains(c.internal, host) {
		return nil
	}
	if ip, err := netip.ParseAddr(host); err == nil && c.blocked(ip) {
		return ErrRefused
	}
	return nil
}

// dial connects to an address of the form host:port. Each address the name stands for is checked by the
// Control function of the dialer, at the moment of connecting.
func (c *Client) dial(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	host = strings.TrimSuffix(strings.ToLower(host), ".")
	internal := slices.Contains(c.internal, host)
	dialer := &net.Dialer{
		Timeout: Timeout,
		Control: func(_, address string, _ syscall.RawConn) error {
			if internal {
				return nil
			}
			target, err := netip.ParseAddrPort(address)
			if err != nil || c.blocked(target.Addr()) {
				return fmt.Errorf("%w: address", ErrRefused)
			}
			return nil
		},
	}
	var ips []netip.Addr
	if ip, err := netip.ParseAddr(host); err == nil {
		ips = []netip.Addr{ip}
	} else if ips, err = c.lookup(ctx, host); err != nil {
		return nil, err
	}
	var errs []error
	for _, ip := range ips {
		conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(ip.Unmap().String(), port))
		if err == nil {
			return conn, nil
		}
		errs = append(errs, err)
		if ctx.Err() != nil {
			break
		}
	}
	if len(errs) == 0 {
		return nil, fmt.Errorf("%w: no address", ErrFailed)
	}
	return nil, errors.Join(errs...)
}

// Answer is what a call brought back.
type Answer struct {
	// URL is where the answer came from, after redirects.
	URL *url.URL
	// Status is the status of the answer.
	Status int
	// MediaType is what the header says the body is, without parameters; Charset is its parameter.
	MediaType string
	Charset   string
	Body      []byte
}

// Request names what to call and how much to read of it.
type Request struct {
	Purpose string
	URL     *url.URL
	// Accept is the header of that name.
	Accept string
	// Limit is how many bytes of the body are read at most.
	Limit int64
	// Cut lets a longer body be cut at Limit instead of being ErrTooLarge: an HTML page is read up to where
	// it stops mattering, an image only whole.
	Cut bool
	// NoRedirects makes a redirect an answer like any other that is not 200: only the address asked for counts.
	NoRedirects bool
}

// Get calls an address and reads its answer. The error is one of ErrRefused, ErrTooLarge, ErrTimeout,
// ErrFailed or a *StatusError; none of them names the address.
func (c *Client) Get(ctx context.Context, request Request) (Answer, error) {
	ctx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()
	host := hostOf(request.URL)
	answer, status, err := c.get(ctx, request)
	result := classify(ctx, err)
	if result != resultOK {
		err = errorOf(result, status, err)
	}
	c.calls.WithLabelValues(request.Purpose, result).Inc()
	// Host and status only: the path and the query may carry what a member wrote.
	slog.InfoContext(ctx, "outbound call", "purpose", request.Purpose, "host", host, "status", status, "result", result)
	return answer, err
}

func (c *Client) get(ctx context.Context, request Request) (Answer, int, error) {
	if err := c.check(request.URL); err != nil {
		return Answer{}, 0, err
	}
	call, err := http.NewRequestWithContext(ctx, http.MethodGet, request.URL.String(), nil)
	if err != nil {
		return Answer{}, 0, fmt.Errorf("%w: request", ErrRefused)
	}
	call.Header.Set("User-Agent", UserAgent)
	if request.Accept != "" {
		call.Header.Set("Accept", request.Accept)
	}
	client := c.client
	if request.NoRedirects {
		client = c.direct
	}
	response, err := client.Do(call)
	if err != nil {
		return Answer{}, 0, err
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode != http.StatusOK {
		return Answer{}, response.StatusCode, &StatusError{Status: response.StatusCode}
	}
	if !request.Cut && response.ContentLength > request.Limit {
		return Answer{}, response.StatusCode, ErrTooLarge
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, request.Limit+1))
	if err != nil {
		return Answer{}, response.StatusCode, err
	}
	answer := Answer{URL: response.Request.URL, Status: response.StatusCode, Body: body}
	if int64(len(body)) > request.Limit {
		if !request.Cut {
			return Answer{}, response.StatusCode, ErrTooLarge
		}
		answer.Body = body[:request.Limit]
	}
	if mediaType, params, err := mime.ParseMediaType(response.Header.Get("Content-Type")); err == nil {
		answer.MediaType, answer.Charset = mediaType, params["charset"]
	}
	return answer, response.StatusCode, nil
}

// PostRequest names an address to send a body to, and how much to read of the answer.
type PostRequest struct {
	Purpose string
	URL     *url.URL
	// Header is sent besides the user agent: the type of the body, a signature.
	Header http.Header
	Body   []byte
	// Limit is how many bytes of the answer's body are read at most; a longer one is ErrTooLarge.
	Limit int64
	// Timeout bounds the whole call if it is shorter than Timeout.
	Timeout time.Duration
}

// Post sends a body to an address and reads the answer. It follows no redirect. Any status from 200 to 299 is an
// answer, every other one a *StatusError; the other errors are those of Get, and none of them names the address. With
// ErrTooLarge, the answer holds the status that came before the body.
func (c *Client) Post(ctx context.Context, request PostRequest) (Answer, error) {
	timeout := c.timeout
	if request.Timeout > 0 && request.Timeout < timeout {
		timeout = request.Timeout
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	host := hostOf(request.URL)
	answer, status, err := c.post(ctx, request)
	result := classify(ctx, err)
	if result != resultOK {
		err = errorOf(result, status, err)
	}
	c.calls.WithLabelValues(request.Purpose, result).Inc()
	// Host and status only: neither the path nor the body goes into the log.
	slog.InfoContext(ctx, "outbound call", "purpose", request.Purpose, "host", host, "status", status, "result", result)
	return answer, err
}

func (c *Client) post(ctx context.Context, request PostRequest) (Answer, int, error) {
	if err := c.check(request.URL); err != nil {
		return Answer{}, 0, err
	}
	call, err := http.NewRequestWithContext(ctx, http.MethodPost, request.URL.String(), bytes.NewReader(request.Body))
	if err != nil {
		return Answer{}, 0, fmt.Errorf("%w: request", ErrRefused)
	}
	for name, values := range request.Header {
		for _, value := range values {
			call.Header.Add(name, value)
		}
	}
	call.Header.Set("User-Agent", UserAgent)
	response, err := c.direct.Do(call)
	if err != nil {
		return Answer{}, 0, err
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode < 200 || response.StatusCode > 299 {
		return Answer{}, response.StatusCode, &StatusError{Status: response.StatusCode}
	}
	if response.ContentLength > request.Limit {
		return Answer{Status: response.StatusCode}, response.StatusCode, ErrTooLarge
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, request.Limit+1))
	if err != nil {
		return Answer{}, response.StatusCode, err
	}
	if int64(len(body)) > request.Limit {
		return Answer{Status: response.StatusCode}, response.StatusCode, ErrTooLarge
	}
	answer := Answer{URL: request.URL, Status: response.StatusCode, Body: body}
	if mediaType, params, err := mime.ParseMediaType(response.Header.Get("Content-Type")); err == nil {
		answer.MediaType, answer.Charset = mediaType, params["charset"]
	}
	return answer, response.StatusCode, nil
}

// classify names the result of a call for the metric.
func classify(ctx context.Context, err error) string {
	var status *StatusError
	switch {
	case err == nil:
		return resultOK
	case errors.Is(err, ErrRefused):
		return resultRefused
	case errors.As(err, &status):
		return resultStatus
	case errors.Is(err, ErrTooLarge):
		return resultTooLarge
	case errors.Is(err, context.DeadlineExceeded), ctx.Err() != nil:
		return resultTimeout
	case errors.Is(err, errRedirects):
		return resultRefused
	}
	var timeout interface{ Timeout() bool }
	if errors.As(err, &timeout) && timeout.Timeout() {
		return resultTimeout
	}
	return resultError
}

// errorOf is the error of a call as the caller gets it: one of the errors of this package, which never
// name the address. What the standard library reports names it (url.Error) and stays here.
func errorOf(result string, status int, err error) error {
	switch result {
	case resultRefused:
		return ErrRefused
	case resultStatus:
		return &StatusError{Status: status}
	case resultTooLarge:
		return ErrTooLarge
	case resultTimeout:
		return ErrTimeout
	}
	return ErrFailed
}

// builtInRanges are the addresses no call may reach: everything that does not lead to the internet.
var builtInRanges = func() []netip.Prefix {
	var prefixes []netip.Prefix
	for _, cidr := range []string{
		"0.0.0.0/8",       // this network
		"10.0.0.0/8",      // private
		"100.64.0.0/10",   // carrier-grade NAT
		"127.0.0.0/8",     // loopback
		"169.254.0.0/16",  // link-local, the metadata services of cloud providers among them
		"172.16.0.0/12",   // private
		"192.0.0.0/24",    // IETF protocol assignments
		"192.0.2.0/24",    // documentation
		"192.88.99.0/24",  // 6to4 relays
		"192.168.0.0/16",  // private
		"198.18.0.0/15",   // benchmarking
		"198.51.100.0/24", // documentation
		"203.0.113.0/24",  // documentation
		"224.0.0.0/4",     // multicast
		"240.0.0.0/4",     // reserved, the broadcast address among them
		"::/128",          // unspecified
		"::1/128",         // loopback
		"::/96",           // IPv4-compatible, outdated
		"64:ff9b::/96",    // NAT64: leads to an IPv4 address of the gateway's choosing
		"64:ff9b:1::/48",  // local NAT64
		"100::/64",        // discard
		"2001::/32",       // Teredo
		"2001:db8::/32",   // documentation
		"2002::/16",       // 6to4
		"fc00::/7",        // unique local
		"fe80::/10",       // link-local
		"fec0::/10",       // site-local, outdated
		"ff00::/8",        // multicast
	} {
		prefixes = append(prefixes, netip.MustParsePrefix(cidr))
	}
	return prefixes
}()

// blocked reports whether ip lies in a refused range. An IPv4 address written as IPv6 counts as the IPv4
// address it is.
func (c *Client) blocked(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsValid() || ip.Zone() != "" {
		return true
	}
	for _, prefix := range c.ranges {
		if prefix.Contains(ip) {
			return true
		}
	}
	return false
}
