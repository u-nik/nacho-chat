// Package realtime holds the WebSocket connections of the browsers. In this milestone a connection
// carries one message, hello, and ends when its session ends; events of conversations follow with M2.
package realtime

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
	"github.com/nats-io/nats.go"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/buildinfo"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

const (
	// CloseSessionEnded tells the client that its session is over and reconnecting is pointless.
	CloseSessionEnded websocket.StatusCode = 4401

	pingInterval = 25 * time.Second
	pingTimeout  = 10 * time.Second
	writeTimeout = 10 * time.Second
	// Events on NATS can get lost. Every connection therefore asks the database now and then whether its
	// session still exists.
	sessionCheckInterval = 5 * time.Minute
)

// Sessions is what realtime needs to know about sessions.
type Sessions interface {
	Lookup(ctx context.Context, r *http.Request) (auth.Identity, error)
	Active(ctx context.Context, sessionID uuid.UUID) (bool, error)
}

type Server struct {
	sessions Sessions
	public   *urls.Public
	gauge    prometheus.Gauge
	// checkInterval is sessionCheckInterval; tests shorten it.
	checkInterval time.Duration

	// base outlives single requests: a connection lives until it closes or the server stops.
	base context.Context
	stop context.CancelFunc
	wg   sync.WaitGroup

	mu          sync.Mutex
	connections map[uuid.UUID]map[*websocket.Conn]struct{}
	// stopping is set once Shutdown has listed the connections it closes; none may be added after that.
	stopping bool
}

func NewServer(sessions Sessions, public *urls.Public, reg prometheus.Registerer) *Server {
	gauge := prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "nacho_realtime_connections",
		Help: "Open WebSocket connections of this pod.",
	})
	reg.MustRegister(gauge)
	base, stop := context.WithCancel(context.Background())
	return &Server{
		sessions:      sessions,
		public:        public,
		gauge:         gauge,
		checkInterval: sessionCheckInterval,
		base:          base,
		stop:          stop,
		connections:   map[uuid.UUID]map[*websocket.Conn]struct{}{},
	}
}

// Subscribe listens for ended sessions. One subscription serves all connections of the pod.
func (s *Server) Subscribe(conn *nats.Conn) (*nats.Subscription, error) {
	return conn.Subscribe(events.SessionEndedAll, func(msg *nats.Msg) {
		if sessionID, ok := events.SessionOfEnded(msg.Subject); ok {
			s.closeSession(sessionID)
		}
	})
}

// add registers the connection; it reports false when the server is stopping.
func (s *Server) add(sessionID uuid.UUID, conn *websocket.Conn) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopping {
		return false
	}
	if s.connections[sessionID] == nil {
		s.connections[sessionID] = map[*websocket.Conn]struct{}{}
	}
	s.connections[sessionID][conn] = struct{}{}
	s.gauge.Inc()
	return true
}

func (s *Server) isStopping() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.stopping
}

func (s *Server) drop(sessionID uuid.UUID, conn *websocket.Conn) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.connections[sessionID], conn)
	if len(s.connections[sessionID]) == 0 {
		delete(s.connections, sessionID)
	}
	s.gauge.Dec()
}

func (s *Server) closeSession(sessionID uuid.UUID) {
	s.mu.Lock()
	conns := make([]*websocket.Conn, 0, len(s.connections[sessionID]))
	for conn := range s.connections[sessionID] {
		conns = append(conns, conn)
	}
	s.mu.Unlock()
	for _, conn := range conns {
		// Close waits for the answer of the browser; several tabs must not wait for each other.
		go func() { _ = conn.Close(CloseSessionEnded, "session ended") }()
	}
}

// Shutdown asks every client to reconnect elsewhere and waits until the connections are gone or ctx ends.
func (s *Server) Shutdown(ctx context.Context) {
	s.mu.Lock()
	s.stopping = true
	var conns []*websocket.Conn
	for _, set := range s.connections {
		for conn := range set {
			conns = append(conns, conn)
		}
	}
	s.mu.Unlock()
	for _, conn := range conns {
		go func() { _ = conn.Close(websocket.StatusGoingAway, "server is restarting") }()
	}
	done := make(chan struct{})
	go func() {
		s.wg.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-ctx.Done():
	}
	s.stop()
}

// ServeHTTP upgrades GET /ws. The session cookie authenticates the connection, and only pages of the
// application itself may open it: a WebSocket handshake is not covered by the same-origin policy.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !s.public.OriginAllowed(r.Header.Get("Origin")) {
		apierror.Write(w, r, apierror.OriginRejected())
		return
	}
	identity, err := s.sessions.Lookup(r.Context(), r)
	if errors.Is(err, auth.ErrNoSession) {
		apierror.Write(w, r, apierror.Unauthenticated())
		return
	}
	if err != nil {
		apierror.Write(w, r, err)
		return
	}
	if s.isStopping() {
		http.Error(w, "stopping", http.StatusServiceUnavailable)
		return
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{OriginPatterns: s.public.AllowedOrigins()})
	if err != nil {
		// Accept has already answered the request.
		slog.DebugContext(r.Context(), "websocket upgrade failed", "requestId", httpx.RequestID(r.Context()), "error", err)
		return
	}
	s.wg.Add(1)
	defer s.wg.Done()
	s.serve(conn, identity)
}

// nextCheck spreads the checks of connections that were opened together: between half and one and a half
// of the interval.
func (s *Server) nextCheck() time.Duration {
	return s.checkInterval/2 + rand.N(s.checkInterval)
}

func (s *Server) serve(conn *websocket.Conn, identity auth.Identity) {
	defer func() { _ = conn.CloseNow() }()
	if !s.add(identity.SessionID, conn) {
		_ = conn.Close(websocket.StatusGoingAway, "server is restarting")
		return
	}
	defer s.drop(identity.SessionID, conn)

	// The client sends nothing yet. CloseRead answers pings and close frames and ends ctx when the
	// connection is gone.
	ctx := conn.CloseRead(s.base)

	// A session that ended between the lookup of the handshake and add found no connection to close.
	checkCtx, cancel := context.WithTimeout(ctx, writeTimeout)
	active, err := s.sessions.Active(checkCtx, identity.SessionID)
	cancel()
	if err == nil && !active {
		_ = conn.Close(CloseSessionEnded, "session ended")
		return
	}

	hello, err := json.Marshal(openapi.HelloEvent{Type: openapi.Hello, Build: buildinfo.Build})
	if err != nil {
		slog.Error("encode hello event", "error", err)
		return
	}
	writeCtx, cancel := context.WithTimeout(ctx, writeTimeout)
	err = conn.Write(writeCtx, websocket.MessageText, hello)
	cancel()
	if err != nil {
		return
	}

	ping := time.NewTicker(pingInterval)
	defer ping.Stop()
	check := time.NewTimer(s.nextCheck())
	defer check.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ping.C:
			pingCtx, cancel := context.WithTimeout(ctx, pingTimeout)
			err := conn.Ping(pingCtx)
			cancel()
			if err != nil {
				return
			}
		case <-check.C:
			checkCtx, cancel := context.WithTimeout(ctx, writeTimeout)
			active, err := s.sessions.Active(checkCtx, identity.SessionID)
			cancel()
			// If the database does not answer, the connection stays: an outage must not disconnect everybody.
			if err == nil && !active {
				_ = conn.Close(CloseSessionEnded, "session ended")
				return
			}
			check.Reset(s.nextCheck())
		}
	}
}
