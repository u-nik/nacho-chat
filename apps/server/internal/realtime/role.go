package realtime

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// Path is where browsers and bots open their connection.
const Path = "/ws"

// Dependencies is what the role realtime is put together from: what lies outside the process, and what the
// installation decides. cmd/nacho fills it from the configuration, the integration tests with what they run against;
// everything between them is the same code (New).
type Dependencies struct {
	// Required: without one of these, New fails.

	// Pool is connected with the login of the application; realtime only reads.
	Pool *pgxpool.Pool
	// Bus brings the events of api and worker, and holds who is online.
	Bus *nats.Conn
	// PresenceReplicas is on how many nodes of NATS the store for presence lies: all of a cluster, 1 without one.
	PresenceReplicas int
	// Public is the address under which browsers reach the application: only its pages may connect.
	Public *urls.Public
	// Metrics takes what the parts of the role count.
	Metrics prometheus.Registerer

	// Optional: off at the zero value.

	// MaxConnections is how many connections the pod holds at most (Server.SetConnectionLimit); 0 for no limit.
	MaxConnections int
}

// check names what is required and missing.
func (d Dependencies) check() error {
	var missing []string
	for _, required := range []struct {
		name  string
		given bool
	}{
		{"Pool", d.Pool != nil},
		{"Bus", d.Bus != nil},
		{"PresenceReplicas", d.PresenceReplicas > 0},
		{"Public", d.Public != nil},
		{"Metrics", d.Metrics != nil},
	} {
		if !required.given {
			missing = append(missing, required.name)
		}
	}
	if len(missing) > 0 {
		return fmt.Errorf("realtime: cannot be put together without %s", strings.Join(missing, ", "))
	}
	return nil
}

// Role is realtime put together: what its process serves, starts and stops.
type Role struct {
	// Handler answers the public port.
	Handler http.Handler
	// Connections holds the open connections. A test that waits for single events shortens its times before Start.
	Connections *Server

	listener *events.Listener
}

// New puts the role realtime together. Production and the integration tests both run what it returns. Whoever got a
// role ends it with Close, and before that with Shutdown if it was started.
func New(deps Dependencies) (*Role, error) {
	if err := deps.check(); err != nil {
		return nil, err
	}
	// realtime only reads: it never emits, so its way into tenant data has no publisher.
	tenants := tenant.New(deps.Pool, nil)
	listener := events.NewListener(deps.Bus)
	// Who is online lies in NATS, in memory alone: every pod writes there whom it serves.
	presence := events.NewPresenceStore(deps.Bus, deps.PresenceReplicas)
	connections := NewServer(auth.NewStore(deps.Pool), auth.NewBotTokens(tenants), chat.NewAudience(tenants), listener, presence, deps.Public, deps.Metrics)
	connections.SetConnectionLimit(deps.MaxConnections)
	// After a break in the connection to NATS nobody knows what was missed: the browsers load again.
	listener.OnGap(connections.Resync)

	mux := http.NewServeMux()
	mux.Handle("GET "+Path, connections)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		apierror.Write(w, r, apierror.NotFound())
	})
	return &Role{
		Handler:     httpx.Wrap(mux, httpx.NewMetrics(deps.Metrics, "realtime"), apierror.WriteInternal),
		Connections: connections,
		listener:    listener,
	}, nil
}

// Start listens for what ends sessions and tokens and keeps writing who is connected, until Shutdown and Close.
func (r *Role) Start() error {
	_, err := r.Connections.Start()
	return err
}

// Shutdown closes the open connections, which the shutdown of an HTTP server does not touch (Server.Shutdown).
func (r *Role) Shutdown(ctx context.Context) {
	r.Connections.Shutdown(ctx)
}

// Close ends the delivery of events. The connection to NATS stays as it is; it belongs to whoever opened it.
func (r *Role) Close() {
	r.listener.Close()
}
