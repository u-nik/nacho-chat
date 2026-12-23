package outbound

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func mustURL(t *testing.T, raw string) *url.URL {
	t.Helper()
	address, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	return address
}

// pages starts a server and returns a client for which the names in names lead to it. Only pages.test
// counts as a host inside the network that may be reached; every other name leads to the same loopback
// address and must be refused.
func pages(t *testing.T, handler http.Handler) (*Client, string) {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	_, port, err := net.SplitHostPort(server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	client := New(Config{InternalHosts: []string{"pages.test"}, ExtraPorts: []string{port}})
	client.lookup = func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
	}
	return client, port
}

func get(client *Client, address *url.URL, limit int64, cut bool) (Answer, error) {
	return client.Get(context.Background(), Request{Purpose: PurposeLinkPreview, URL: address, Accept: "text/html", Limit: limit, Cut: cut})
}

func TestEveryRefusedRange(t *testing.T) {
	client := New(Config{BlockedRanges: []netip.Prefix{netip.MustParsePrefix("34.118.224.0/20")}})
	for _, address := range []string{
		"0.0.0.0", "0.1.2.3", // this network
		"10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255", "192.168.1.1", // private
		"100.64.0.1", "100.127.255.254", // carrier-grade NAT
		"127.0.0.1", "127.1.2.3", // loopback
		"169.254.169.254",                       // link-local, the metadata service of cloud providers
		"192.0.0.1", "192.0.2.1", "192.88.99.1", // assignments, documentation, 6to4 relays
		"198.18.0.1", "198.51.100.1", "203.0.113.1", // benchmarking, documentation
		"224.0.0.1", "239.255.255.250", // multicast
		"240.0.0.1", "255.255.255.255", // reserved and broadcast
		"34.118.230.1", // the configured range of the cluster
		"::", "::1",    // unspecified, loopback
		"::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", // IPv4 written as IPv6
		"::127.0.0.1",                    // IPv4-compatible
		"64:ff9b::a00:1", "64:ff9b:1::1", // NAT64
		"100::1",                 // discard
		"2001::1", "2001:db8::1", // Teredo, documentation
		"2002:a00:1::1",           // 6to4
		"fc00::1", "fd12:3456::1", // unique local
		"fe80::1", "febf::1", // link-local
		"fec0::1",            // site-local
		"ff02::1", "ff0e::1", // multicast
	} {
		if !client.blocked(netip.MustParseAddr(address)) {
			t.Errorf("%s is not refused", address)
		}
	}
	for _, address := range []string{"8.8.8.8", "1.1.1.1", "93.184.215.14", "2606:4700:4700::1111", "2a00:1450:4001::200e", "::ffff:8.8.8.8"} {
		if client.blocked(netip.MustParseAddr(address)) {
			t.Errorf("%s is refused although it is on the internet", address)
		}
	}
}

func TestCheckRefusesWhatIsNotAPage(t *testing.T) {
	client := New(Config{DenyHosts: []string{"Blocked.example."}})
	for raw, refused := range map[string]bool{
		"https://example.com/a?b=c":    false,
		"http://example.com/":          false,
		"https://example.com:443/":     false,
		"http://example.com:80/":       false,
		"https://example.com:8443/":    true,
		"http://example.com:22/":       true,
		"ftp://example.com/":           true,
		"file:///etc/passwd":           true,
		"javascript:alert(1)":          true,
		"https://user:pw@example.com/": true,
		"https://user@example.com/":    true,
		"https:///nohost":              true,
		"https://blocked.example/":     true,
		"https://www.blocked.example/": true,
		"https://notblocked.example/":  false,
	} {
		err := client.check(mustURL(t, raw))
		if refused != errors.Is(err, ErrRefused) {
			t.Errorf("%s: refused %v, got %v", raw, refused, err)
		}
	}
}

func TestAnAllowListLetsOnlyItsHostsThrough(t *testing.T) {
	client := New(Config{AllowHosts: []string{"example.com"}, DenyHosts: []string{"intern.example.com"}})
	for raw, refused := range map[string]bool{
		"https://example.com/":            false,
		"https://www.example.com/":        false,
		"https://intern.example.com/":     true,
		"https://example.org/":            true,
		"https://notexample.com/":         true,
		"https://example.com.example.org": true,
	} {
		err := client.check(mustURL(t, raw))
		if refused != errors.Is(err, ErrRefused) {
			t.Errorf("%s: refused %v, got %v", raw, refused, err)
		}
	}
}

func TestAPageIsFetchedWithAFixedUserAgentAndNoCookies(t *testing.T) {
	var second atomic.Bool
	client, port := pages(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("User-Agent") != UserAgent {
			t.Errorf("user agent %q", r.Header.Get("User-Agent"))
		}
		if r.URL.Path == "/start" {
			http.SetCookie(w, &http.Cookie{Name: "session", Value: "x"})
			http.Redirect(w, r, "/page", http.StatusFound)
			return
		}
		second.Store(true)
		if r.Header.Get("Cookie") != "" {
			t.Errorf("the redirect sent the cookie %q", r.Header.Get("Cookie"))
		}
		w.Header().Set("Content-Type", "text/html; charset=ISO-8859-1")
		_, _ = w.Write([]byte("<title>Hi</title>"))
	}))
	answer, err := get(client, mustURL(t, "http://pages.test:"+port+"/start"), 1<<20, true)
	if err != nil {
		t.Fatal(err)
	}
	if !second.Load() || answer.URL.Path != "/page" {
		t.Fatalf("followed to %v", answer.URL)
	}
	if answer.MediaType != "text/html" || answer.Charset != "ISO-8859-1" || string(answer.Body) != "<title>Hi</title>" {
		t.Fatalf("answer %+v", answer)
	}
}

func TestANameThatLeadsInsideIsRefused(t *testing.T) {
	var called atomic.Bool
	client, port := pages(t, http.HandlerFunc(func(http.ResponseWriter, *http.Request) { called.Store(true) }))
	for _, raw := range []string{
		"http://inside.test:" + port + "/",     // a name that resolves to loopback
		"http://127.0.0.1:" + port + "/",       // the address itself
		"http://[::ffff:7f00:1]:" + port + "/", // the same, written as IPv6
	} {
		// Nothing about the address itself is wrong: it is refused where it leads, when connecting.
		if err := client.check(mustURL(t, raw)); err != nil {
			t.Errorf("%s refused before connecting: %v", raw, err)
		}
		_, err := get(client, mustURL(t, raw), 1024, false)
		if !errors.Is(err, ErrRefused) {
			t.Errorf("%s: %v", raw, err)
		}
	}
	if called.Load() {
		t.Fatal("the server inside was called")
	}
}

func TestARedirectIntoAPrivateAddressIsRefused(t *testing.T) {
	var inside atomic.Bool
	client, port := pages(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.Host, "pages.test:") {
			_, port, _ := net.SplitHostPort(r.Host)
			http.Redirect(w, r, "http://127.0.0.1:"+port+"/admin", http.StatusFound)
			return
		}
		inside.Store(true)
	}))
	_, err := get(client, mustURL(t, "http://pages.test:"+port+"/"), 1024, false)
	if !errors.Is(err, ErrRefused) {
		t.Fatalf("got %v", err)
	}
	if inside.Load() {
		t.Fatal("the redirect reached the address inside")
	}
}

func TestARedirectToAnotherSchemeOrPortIsRefused(t *testing.T) {
	client, port := pages(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/ftp" {
			http.Redirect(w, r, "ftp://pages.test/", http.StatusFound)
			return
		}
		http.Redirect(w, r, "http://pages.test:6379/", http.StatusFound)
	}))
	for _, path := range []string{"/ftp", "/port"} {
		if _, err := get(client, mustURL(t, "http://pages.test:"+port+path), 1024, false); !errors.Is(err, ErrRefused) {
			t.Errorf("%s: %v", path, err)
		}
	}
}

func TestAtMostThreeRedirects(t *testing.T) {
	// /hops/n redirects to /hops/n-1 until it reaches 0.
	client, port := pages(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		left, err := strconv.Atoi(strings.TrimPrefix(r.URL.Path, "/hops/"))
		if err != nil || left == 0 {
			_, _ = w.Write([]byte("ok"))
			return
		}
		http.Redirect(w, r, "/hops/"+strconv.Itoa(left-1), http.StatusFound)
	}))
	if _, err := get(client, mustURL(t, "http://pages.test:"+port+"/hops/3"), 1024, false); err != nil {
		t.Fatalf("three redirects: %v", err)
	}
	if _, err := get(client, mustURL(t, "http://pages.test:"+port+"/hops/4"), 1024, false); !errors.Is(err, ErrRefused) {
		t.Fatalf("four redirects: %v", err)
	}
}

func TestANameIsCheckedWhereItLeadsAtEveryConnection(t *testing.T) {
	// A name that leads outside the first time and inside the second: the check is the connection itself,
	// so the second call is refused. Here ::1 stands for the internet and only 127.0.0.0/8 is refused.
	listener, err := net.Listen("tcp6", "[::1]:0")
	if err != nil {
		t.Skip("no IPv6 loopback:", err)
	}
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("outside"))
	}))
	server.Listener = listener
	server.Start()
	t.Cleanup(server.Close)
	_, port, _ := net.SplitHostPort(listener.Addr().String())
	client := New(Config{ExtraPorts: []string{port}})
	client.ranges = []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8")}
	var answers atomic.Int32
	client.lookup = func(context.Context, string) ([]netip.Addr, error) {
		if answers.Add(1) == 1 {
			return []netip.Addr{netip.MustParseAddr("::1")}, nil
		}
		return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
	}
	// No connection is kept between the calls: each must resolve and connect anew.
	client.client.Transport.(*http.Transport).DisableKeepAlives = true
	address := mustURL(t, "http://rebind.test:"+port+"/")
	if answer, err := get(client, address, 1024, false); err != nil || string(answer.Body) != "outside" {
		t.Fatalf("first call: %q, %v", answer.Body, err)
	}
	if _, err := get(client, address, 1024, false); !errors.Is(err, ErrRefused) {
		t.Fatalf("second call: %v", err)
	}
}

func TestABodyBeyondTheLimit(t *testing.T) {
	client, port := pages(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/streamed" {
			// Without a length in the header: only reading tells.
			w.(http.Flusher).Flush()
		}
		_, _ = w.Write([]byte(strings.Repeat("a", 2048)))
	}))
	for _, path := range []string{"/", "/streamed"} {
		address := mustURL(t, "http://pages.test:"+port+path)
		if _, err := get(client, address, 1024, false); !errors.Is(err, ErrTooLarge) {
			t.Errorf("%s whole: %v", path, err)
		}
		answer, err := get(client, address, 1024, true)
		if err != nil || len(answer.Body) != 1024 {
			t.Errorf("%s cut: %d bytes, %v", path, len(answer.Body), err)
		}
	}
}

func TestASlowServerRunsOutOfTime(t *testing.T) {
	release := make(chan struct{})
	t.Cleanup(func() { close(release) })
	client, port := pages(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/body" {
			// The header comes at once, the body trickles.
			w.(http.Flusher).Flush()
			for range 100 {
				_, _ = w.Write([]byte("a"))
				w.(http.Flusher).Flush()
				select {
				case <-release:
					return
				case <-r.Context().Done():
					return
				case <-time.After(20 * time.Millisecond):
				}
			}
			return
		}
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	client.timeout = 200 * time.Millisecond
	for _, path := range []string{"/header", "/body"} {
		started := time.Now()
		_, err := get(client, mustURL(t, "http://pages.test:"+port+path), 1<<20, true)
		if !errors.Is(err, ErrTimeout) {
			t.Errorf("%s: %v", path, err)
		}
		if took := time.Since(started); took > time.Second {
			t.Errorf("%s took %v", path, took)
		}
	}
}

func TestAnAnswerOtherThan200(t *testing.T) {
	client, port := pages(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNotFound)
	}))
	_, err := get(client, mustURL(t, "http://pages.test:"+port+"/x"), 1024, false)
	var status *StatusError
	if !errors.As(err, &status) || status.Status != http.StatusNotFound {
		t.Fatalf("got %v", err)
	}
}

func TestErrorsDoNotNameTheAddress(t *testing.T) {
	client, port := pages(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	for _, raw := range []string{
		"http://pages.test:" + port + "/secret-path?token=secret-query",
		"http://inside.test:" + port + "/secret-path?token=secret-query",
		"http://unreachable.test:1/secret-path?token=secret-query",
	} {
		_, err := get(client, mustURL(t, raw), 1024, false)
		if err == nil || strings.Contains(err.Error(), "secret") || strings.Contains(err.Error(), "test") {
			t.Errorf("%s: %v", raw, err)
		}
	}
}

func TestThroughAProxyAnAddressWrittenAsANumberIsStillChecked(t *testing.T) {
	client := New(Config{Proxy: mustURL(t, "http://proxy.internal:3128")})
	for raw, refused := range map[string]bool{
		"http://10.0.0.1/":          true,
		"http://[::1]/":             true,
		"http://[2606:4700::1111]/": false,
		"http://169.254.169.254/":   true,
		"http://example.com/":       false,
		"http://8.8.8.8/":           false,
		"https://example.com:8443/": true,
	} {
		if err := client.check(mustURL(t, raw)); refused != errors.Is(err, ErrRefused) {
			t.Errorf("%s: refused %v, got %v", raw, refused, err)
		}
	}
}

func TestAnInternationalNameIsJudgedAsItIsCalled(t *testing.T) {
	client := New(Config{DenyHosts: []string{"app.nacho.example", "bücher.example"}, Proxy: mustURL(t, "http://proxy.internal:3128")})
	for raw, refused := range map[string]bool{
		"https://ａｐｐ.nacho.example/":     true, // full-width letters, the same host
		"https://APP.nacho.example/":     true,
		"https://xn--bcher-kva.example/": true, // the ASCII form of a listed name
		"https://bücher.example/":        true,
		"http://１２７.０.０.１/":              true, // full-width digits, through the proxy
		"https://bucher.example/":        false,
		"https://foo_bar.example.com/":   false, // ASCII names go as they are, as net/http sends them
		"https://ab--cd.example/":        false,
	} {
		if err := client.check(mustURL(t, raw)); refused != errors.Is(err, ErrRefused) {
			t.Errorf("%s: refused %v, got %v", raw, refused, err)
		}
	}
}

func post(client *Client, address *url.URL, body string, timeout time.Duration) (Answer, error) {
	header := http.Header{}
	header.Set("Content-Type", "application/json")
	header.Set("X-Test", "signed")
	return client.Post(context.Background(), PostRequest{
		Purpose: PurposeCustomCommand, URL: address, Header: header, Body: []byte(body), Limit: 1024, Timeout: timeout,
	})
}

func TestPostSendsTheBodyAndTheHeader(t *testing.T) {
	client, port := pages(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.Header.Get("X-Test") != "signed" || r.Header.Get("User-Agent") != UserAgent {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		var body strings.Builder
		if _, err := io.Copy(&body, r.Body); err != nil || body.String() != `{"text":"hi"}` {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_, _ = w.Write([]byte(`{"responseType":"none"}`))
	}))
	answer, err := post(client, mustURL(t, "http://pages.test:"+port+"/command"), `{"text":"hi"}`, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if answer.Status != http.StatusOK || answer.MediaType != "application/json" || string(answer.Body) != `{"responseType":"none"}` {
		t.Fatalf("answer: %+v", answer)
	}
}

// A signed body goes to the address it was signed for: Post takes a redirect for an answer, also one to a host the
// guard would let through.
func TestPostFollowsNoRedirect(t *testing.T) {
	var followed atomic.Bool
	client, port := pages(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/elsewhere" {
			followed.Store(true)
			return
		}
		http.Redirect(w, r, "/elsewhere", http.StatusTemporaryRedirect)
	}))
	_, err := post(client, mustURL(t, "http://pages.test:"+port+"/command"), `{}`, time.Second)
	var status *StatusError
	if !errors.As(err, &status) || status.Status != http.StatusTemporaryRedirect {
		t.Fatalf("redirect: %v", err)
	}
	if followed.Load() {
		t.Fatal("the redirect was followed")
	}
}

// The document of an application is what stands at its own address: Get takes a redirect for an answer where the
// caller wants none.
func TestGetFollowsNoRedirectWhereNoneIsWanted(t *testing.T) {
	var followed atomic.Bool
	client, port := pages(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/elsewhere" {
			followed.Store(true)
			return
		}
		http.Redirect(w, r, "/elsewhere", http.StatusFound)
	}))
	_, err := client.Get(context.Background(), Request{
		Purpose: PurposeApplication, URL: mustURL(t, "http://pages.test:"+port+"/client"), Limit: 1000, NoRedirects: true,
	})
	var status *StatusError
	if !errors.As(err, &status) || status.Status != http.StatusFound {
		t.Fatalf("redirect: %v", err)
	}
	if followed.Load() {
		t.Fatal("the redirect was followed")
	}
}

func TestPostIsGuardedLikeGet(t *testing.T) {
	var reached atomic.Bool
	client, port := pages(t, http.HandlerFunc(func(http.ResponseWriter, *http.Request) { reached.Store(true) }))
	for _, address := range []string{
		"http://inside.test:" + port + "/command", // a name that leads to loopback
		"http://127.0.0.1:" + port + "/command",
		"ftp://pages.test/command",
		"http://user:secret@pages.test:" + port + "/command",
		"http://pages.test:9/command",
	} {
		if _, err := post(client, mustURL(t, address), `{}`, time.Second); !errors.Is(err, ErrRefused) {
			t.Errorf("%s: %v", address, err)
		}
	}
	if reached.Load() {
		t.Fatal("a refused address was called")
	}
}

func TestPostStopsAtItsTimeoutAndItsLimit(t *testing.T) {
	client, port := pages(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/large" {
			_, _ = w.Write([]byte(strings.Repeat("a", 2048)))
			return
		}
		// Only once the body is read does the server notice that the client has gone.
		_, _ = io.Copy(io.Discard, r.Body)
		<-r.Context().Done()
	}))
	started := time.Now()
	if _, err := post(client, mustURL(t, "http://pages.test:"+port+"/slow"), `{}`, 100*time.Millisecond); !errors.Is(err, ErrTimeout) {
		t.Errorf("slow: %v", err)
	}
	if took := time.Since(started); took > time.Second {
		t.Errorf("the call took %v", took)
	}
	// The status of an answer that is too large is known, and kept.
	if answer, err := post(client, mustURL(t, "http://pages.test:"+port+"/large"), `{}`, time.Second); !errors.Is(err, ErrTooLarge) || answer.Status != http.StatusOK {
		t.Errorf("large: %v, status %d", err, answer.Status)
	}
}

func TestAllowed(t *testing.T) {
	client := New(Config{AllowHosts: []string{"example.com"}, InternalHosts: []string{"10.1.2.3"}})
	for address, allowed := range map[string]bool{
		"https://example.com/command":         true,
		"https://hooks.example.com/command":   true,
		"http://10.1.2.3/command":             false, // not below an allowed host
		"https://example.org/command":         false,
		"https://user:pw@example.com/command": false,
		"https://example.com:8443/command":    false,
		"ftp://example.com/command":           false,
	} {
		if err := client.Allowed(mustURL(t, address)); (err == nil) != allowed {
			t.Errorf("%s: %v", address, err)
		}
	}
	open := New(Config{InternalHosts: []string{"10.1.2.3"}})
	for address, allowed := range map[string]bool{
		"http://8.8.8.8/command":      true,
		"http://10.1.2.3/command":     true, // a host inside the network the installation trusts
		"http://10.0.0.1/command":     false,
		"http://[::1]/command":        false,
		"http://169.254.169.254/":     false,
		"http://intranet.test/hidden": true, // where a name leads is only known when connecting
	} {
		if err := open.Allowed(mustURL(t, address)); (err == nil) != allowed {
			t.Errorf("%s: %v", address, err)
		}
	}
}
