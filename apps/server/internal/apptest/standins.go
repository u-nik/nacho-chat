//go:build integration

package apptest

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/imaging"
	"github.com/u-nik/nacho-chat/apps/server/internal/imaging/sandbox"
	"github.com/u-nik/nacho-chat/apps/server/internal/outbound"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
)

// CountingSandbox is worker's sandbox as cmd/nacho wires it, and counts the images it gets.
type CountingSandbox struct {
	*sandbox.Sandbox
	Images atomic.Int32
}

func (s *CountingSandbox) MakePreview(ctx context.Context, data []byte, maxWidth, maxHeight int) (imaging.Preview, error) {
	s.Images.Add(1)
	return s.Sandbox.MakePreview(ctx, data, maxWidth, maxHeight)
}

// CommandCalls is the outbound client of custom commands in a test: it reaches localhost at the ports of the
// receivers a test started, and nothing else.
type CommandCalls struct {
	mu     sync.Mutex
	ports  []string
	client *outbound.Client
}

func newCommandCalls() *CommandCalls {
	return &CommandCalls{client: outbound.New(outbound.Config{InternalHosts: []string{"localhost"}})}
}

func (c *CommandCalls) current() *outbound.Client {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.client
}

// Open lets the calls reach localhost at port as well.
func (c *CommandCalls) Open(port string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.ports = append(c.ports, port)
	c.client = outbound.New(outbound.Config{InternalHosts: []string{"localhost"}, ExtraPorts: c.ports})
}

func (c *CommandCalls) Post(ctx context.Context, request outbound.PostRequest) (outbound.Answer, error) {
	return c.current().Post(ctx, request)
}

func (c *CommandCalls) Allowed(address *url.URL) error {
	return c.current().Allowed(address)
}

func (c *CommandCalls) Describe(ch chan<- *prometheus.Desc) { c.current().Describe(ch) }

func (c *CommandCalls) Collect(ch chan<- prometheus.Metric) { c.current().Collect(ch) }

// ApplicationDocuments are the documents applications publish about themselves. The guard of outbound calls has tests
// of its own (internal/outbound); an address missing here answers as one that leads nowhere.
type ApplicationDocuments struct {
	mu    sync.Mutex
	at    map[string]string
	asked int
}

// Put publishes a document at an address.
func (d *ApplicationDocuments) Put(address, document string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.at == nil {
		d.at = map[string]string{}
	}
	d.at[address] = document
}

// Calls is how often a document was asked for.
func (d *ApplicationDocuments) Calls() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.asked
}

func (d *ApplicationDocuments) Get(_ context.Context, request outbound.Request) (outbound.Answer, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.asked++
	document, ok := d.at[request.URL.String()]
	if !ok {
		return outbound.Answer{}, &outbound.StatusError{Status: http.StatusNotFound}
	}
	return outbound.Answer{Body: []byte(document), MediaType: "application/json"}, nil
}

// calls is the outbound client of api in a test: its calls reach the receivers of the test, and the documents of
// applications are those the test published.
type calls struct {
	*CommandCalls
	*ApplicationDocuments
}

// Limits are the rate limits of the API in a test: none, or a set the test puts in place.
type Limits struct {
	Set atomic.Pointer[ratelimit.Set]
}

func newLimits() *Limits {
	limits := &Limits{}
	limits.Set.Store(ratelimit.NewSet(ratelimit.Rules{}, nil))
	return limits
}

func (l *Limits) Allow(class ratelimit.Class, key string) (bool, time.Duration) {
	return l.Set.Load().Allow(class, key)
}

func (l *Limits) Return(class ratelimit.Class, key string) {
	l.Set.Load().Return(class, key)
}

func (l *Limits) AllowToken(class ratelimit.Class, key string) (bool, time.Duration) {
	return l.Set.Load().AllowToken(class, key)
}

func (l *Limits) Describe(ch chan<- *prometheus.Desc) { l.Set.Load().Describe(ch) }

func (l *Limits) Collect(ch chan<- prometheus.Metric) { l.Set.Load().Collect(ch) }

// PushService is a push service of a test: it notes which addresses were woken and answers what the test
// tells it to.
type PushService struct {
	server *httptest.Server
	mu     sync.Mutex
	woken  []string
	// gone are the addresses the service says it no longer knows.
	gone map[string]bool
}

// PushHost is the name the stand-in for a push service goes by: the one the certificate of httptest is
// made out to. The server only calls push services at the port of HTTPS, so the transport leads there.
const PushHost = "example.com"

func newPushService(t *testing.T) *PushService {
	t.Helper()
	p := &PushService{gone: map[string]bool{}}
	p.server = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p.mu.Lock()
		defer p.mu.Unlock()
		if p.gone[r.URL.Path] {
			w.WriteHeader(http.StatusGone)
			return
		}
		p.woken = append(p.woken, r.URL.Path)
		w.WriteHeader(http.StatusCreated)
	}))
	t.Cleanup(p.server.Close)
	return p
}

// Endpoint is the address of a browser at the service.
func (p *PushService) Endpoint(name string) string {
	return "https://" + PushHost + "/" + name
}

// transport reaches the service under its name.
func (p *PushService) transport() http.RoundTripper {
	transport := p.server.Client().Transport.(*http.Transport).Clone()
	transport.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, p.server.Listener.Addr().String())
	}
	return transport
}

// Pushed returns how often the browser behind an address was woken.
func (p *PushService) Pushed(name string) (n int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, path := range p.woken {
		if path == "/"+name {
			n++
		}
	}
	return n
}

// Forget makes the service answer that it no longer knows the address.
func (p *PushService) Forget(name string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.gone["/"+name] = true
}

// Presence says where members are, for the jobs that ask before they send a push or an e-mail. Nobody is
// anywhere until a test says so.
type Presence struct {
	mu     sync.Mutex
	status map[uuid.UUID]openapi.PresenceStatus
	// down makes the store fail, as it does without NATS.
	down bool
}

func (p *Presence) Status(_ context.Context, _, memberID uuid.UUID) (openapi.PresenceStatus, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.down {
		return openapi.Offline, events.ErrStoreUnavailable
	}
	if status, ok := p.status[memberID]; ok {
		return status, nil
	}
	return openapi.Offline, nil
}

// Set says where a member is.
func (p *Presence) Set(member uuid.UUID, status openapi.PresenceStatus) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.status[member] = status
}

// Fail makes the store fail, or answer again.
func (p *Presence) Fail(down bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.down = down
}
