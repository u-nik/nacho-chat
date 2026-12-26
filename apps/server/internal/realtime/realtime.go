// Package realtime holds the WebSocket connections of the browsers. A connection greets with hello, then
// carries the events of the account it belongs to: of its spaces, of its conversations and of itself. It
// ends when its session ends. A bot connects with one of its tokens instead and hears what its member may
// hear in its one space, until the token ends (docs/specification.md 3.22, 5.8). What a browser has to say goes through the API; over the connection it only
// sends what is fleeting (signals.go): that somebody is there, where, and that they are typing.
package realtime

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/buildinfo"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

const (
	// CloseSessionEnded tells the client that its session is over and reconnecting is pointless.
	CloseSessionEnded websocket.StatusCode = 4401

	pingInterval = 25 * time.Second
	pingTimeout  = 10 * time.Second
	writeTimeout = 10 * time.Second
	// syncTimeout is how long a connection waits for NATS to confirm what it listens to.
	syncTimeout = 2 * time.Second
	// Events on NATS can get lost. Every connection therefore asks the database now and then whether its
	// session still exists and what it should be listening to.
	sessionCheckInterval = 5 * time.Minute
	// A connection that could not learn what it should listen to asks again after regroupRetry, then ever
	// more rarely up to regroupRetryMax: a database that is down is not asked by everybody at once.
	regroupRetry    = 2 * time.Second
	regroupRetryMax = time.Minute
	// regroupReads bounds how often one regroup asks the database (regroup).
	regroupReads = 3
	// spaceSpread is over how long the connections of a space learn that all of them listen anew,
	// resyncSpread over how long all connections of a pod do after a gap. Each asks the database then.
	spaceSpread  = 2 * time.Second
	resyncSpread = 10 * time.Second
	// shutdownSpread is the part of the time a stopping pod has that it spreads its clients over; the rest
	// is for the last of them to say goodbye.
	shutdownSpread = 0.6
)

// CloseTooSlow tells the client that it fell too far behind the events and should connect again.
const CloseTooSlow = websocket.StatusTryAgainLater

// MaxConnectionsPerToken is how many connections one token of a bot holds open at a pod at the same time.
// Like the rate limits, it is counted per pod (docs/specification.md 5.7).
const MaxConnectionsPerToken = 5

// ConnectionScope is what a bot's token needs to connect: the connection carries every message of the bot's
// conversations, which the API shows only with this scope (docs/specification.md 5.8).
const ConnectionScope = "messages:read"

// Sessions is what realtime needs to know about sessions.
type Sessions interface {
	Lookup(ctx context.Context, r *http.Request) (auth.Identity, error)
	Active(ctx context.Context, sessionID uuid.UUID) (bool, error)
}

// Tokens is what realtime needs to know about the tokens of bots (auth.BotTokens).
type Tokens interface {
	Lookup(ctx context.Context, value string) (auth.Token, error)
	Active(ctx context.Context, token auth.Token) (bool, error)
}

// Audience says which events an account or a bot is meant to hear, as subjects on the bus, and who the
// account is in each of its spaces (chat.Audience).
type Audience interface {
	Of(ctx context.Context, accountID uuid.UUID) (events.Audience, error)
	OfBot(ctx context.Context, spaceID, memberID uuid.UUID) (events.Audience, error)
	// QuietOf says by which rules the notifications of members of a space are paused, as somebody of the space asks it.
	QuietOf(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, memberIDs []uuid.UUID) (map[uuid.UUID]events.Quiet, error)
}

// Bus is the part of NATS realtime uses: listening to a subject until told to stop, waiting until the bus
// knows what is listened to, and saying something fleeting to the other pods (events.Listener).
type Bus interface {
	Listen(subject string, handle func(subject string, payload []byte)) (stop func(), err error)
	Sync(ctx context.Context) error
	Publish(subject string, payload []byte) error
}

type Server struct {
	sessions Sessions
	// tokens finds the bots behind tokens; nil refuses every token.
	tokens   Tokens
	audience Audience
	bus      Bus
	hub      *hub
	presence *presence
	public   *urls.Public
	gauge    prometheus.Gauge
	slow     prometheus.Counter
	refused  prometheus.Counter
	// limit is how many connections the pod holds at most, 0 for no limit; open counts them from the
	// handshake on, before they are added.
	limit int64
	open  atomic.Int64
	// checkInterval is sessionCheckInterval and retryInterval is regroupRetry; tests shorten them.
	checkInterval time.Duration
	retryInterval time.Duration

	// base outlives single requests: a connection lives until it closes or the server stops.
	base context.Context
	stop context.CancelFunc
	wg   sync.WaitGroup

	mu sync.Mutex
	// connections are the open connections by their session, or by their token for a bot's.
	connections map[uuid.UUID]map[*websocket.Conn]struct{}
	// perToken counts the connections of each token from the handshake on (claim).
	perToken map[uuid.UUID]int
	// stopping is set once Shutdown has listed the connections it closes; none may be added after that.
	stopping bool
}

func NewServer(sessions Sessions, tokens Tokens, audience Audience, bus Bus, store Store, public *urls.Public, reg prometheus.Registerer) *Server {
	gauge := prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "nacho_realtime_connections",
		Help: "Open WebSocket connections of this pod.",
	})
	slow := prometheus.NewCounter(prometheus.CounterOpts{
		Name: "nacho_realtime_slow_clients_total",
		Help: "Connections closed because the browser fell too far behind the events.",
	})
	refused := prometheus.NewCounter(prometheus.CounterOpts{
		Name: "nacho_realtime_refused_total",
		Help: "Handshakes refused because the pod held as many connections as it may.",
	})
	hub := newHub(bus)
	hub.spaceSpread, hub.resyncSpread = spaceSpread, resyncSpread
	subjects := prometheus.NewGaugeFunc(prometheus.GaugeOpts{
		Name: "nacho_realtime_subjects",
		Help: "Subjects on NATS this pod listens to for its connections.",
	}, func() float64 { return float64(hub.size()) })
	presenceFailures := prometheus.NewCounter(prometheus.CounterOpts{
		Name: "nacho_presence_store_failures_total",
		Help: "Times this pod left the store of presence alone after it failed.",
	})
	reg.MustRegister(gauge, slow, refused, subjects, presenceFailures)
	presence := newPresence(store, bus, presenceFailures)
	presence.quietOf = audience.QuietOf
	base, stop := context.WithCancel(context.Background())
	return &Server{
		sessions:      sessions,
		tokens:        tokens,
		audience:      audience,
		bus:           bus,
		hub:           hub,
		presence:      presence,
		public:        public,
		gauge:         gauge,
		slow:          slow,
		refused:       refused,
		checkInterval: sessionCheckInterval,
		retryInterval: regroupRetry,
		base:          base,
		stop:          stop,
		connections:   map[uuid.UUID]map[*websocket.Conn]struct{}{},
		perToken:      map[uuid.UUID]int{},
	}
}

// SetSpread sets over how long the pod hands on what makes many connections ask the database at once.
// Zero hands everything on at once; tests that wait for single events do that.
func (s *Server) SetSpread(space, resync time.Duration) {
	s.hub.spaceSpread, s.hub.resyncSpread = space, resync
}

// SetConnectionLimit sets how many connections the pod holds at most; 0 is no limit. A connection costs the
// pod about 120 KB (measured with nacho-load), most of it while nothing happens on it: Without a limit, a pod
// that gets more than its memory holds is killed, and all its browsers connect again at once. With one, the
// handshakes above the limit are refused, and their browsers try again a little later, mostly at another pod.
func (s *Server) SetConnectionLimit(limit int) {
	s.limit = int64(limit)
}

// SetPresenceTiming sets how long the pod waits before it writes about somebody who has just connected,
// how long somebody whose last connection ended still counts as connected, and how often it looks what is
// to be written. Tests that wait for single changes shorten all three.
func (s *Server) SetPresenceTiming(join, leave, pace time.Duration) {
	s.presence.delay, s.presence.grace, s.presence.pace = join, leave, pace
}

// Start listens for ended sessions and tokens, one subscription each serving all connections of the pod,
// and keeps writing who is connected to it until the server stops.
func (s *Server) Start() (stop func(), err error) {
	go s.presence.run(s.base)
	stopSessions, err := s.bus.Listen(events.SessionEndedAll, func(subject string, _ []byte) {
		if sessionID, ok := events.SessionOfEnded(subject); ok {
			s.closeSession(sessionID)
		}
	})
	if err != nil {
		return nil, err
	}
	stopTokens, err := s.bus.Listen(events.TokenEndedAll, func(subject string, _ []byte) {
		if tokenID, ok := events.TokenOfEnded(subject); ok {
			s.closeSession(tokenID)
		}
	})
	if err != nil {
		stopSessions()
		return nil, err
	}
	return func() {
		stopSessions()
		stopTokens()
	}, nil
}

// resyncEvent is what tells a browser to load what it shows anew, as it does after connecting.
func resyncEvent() []byte {
	payload, err := json.Marshal(openapi.ResyncEvent{Type: openapi.Resync})
	if err != nil {
		// The event has one fixed field.
		panic(err)
	}
	return payload
}

// Resync is for when events may have been lost on the way to the pod (events.Listener.OnGap). Every
// connection asks again whether its session exists and what it listens to, and its browser is told to
// load anew.
func (s *Server) Resync() {
	s.hub.resync(resyncEvent())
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
// The clients are not told all at once: spread over most of the time ctx leaves, they arrive at the
// remaining pods as a trickle (docs/specification.md 5.8).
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
	var step time.Duration
	if deadline, ok := ctx.Deadline(); ok && len(conns) > 1 {
		step = time.Duration(float64(time.Until(deadline)) * shutdownSpread / float64(len(conns)-1))
	}
	go func() {
		for i, conn := range conns {
			if i > 0 && step > 0 {
				select {
				case <-time.After(step):
				case <-ctx.Done():
					return
				}
			}
			go func() { _ = conn.Close(websocket.StatusGoingAway, "server is restarting") }()
		}
	}()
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
// application itself may open it: a WebSocket handshake is not covered by the same-origin policy. A bot's
// token in the header Authorization authenticates it instead (serveBot); a handshake with both is refused.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if value, presented := auth.PresentedToken(r); presented {
		if auth.HasSessionCookie(r) {
			apierror.Write(w, r, apierror.InvalidRequest("a request carries the session cookie or a token, not both"))
			return
		}
		s.serveBot(w, r, value)
		return
	}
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
	s.upgrade(w, r, identity)
}

// serveBot upgrades a handshake that carries a bot's token. Without an ambient credential, the origin does
// not matter; a page cannot set the header anyway. A token holds at most MaxConnectionsPerToken
// connections at the pod.
func (s *Server) serveBot(w http.ResponseWriter, r *http.Request, value string) {
	if s.tokens == nil {
		apierror.Write(w, r, apierror.Unauthenticated())
		return
	}
	token, err := s.tokens.Lookup(r.Context(), value)
	if errors.Is(err, auth.ErrNoToken) {
		w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
		apierror.Write(w, r, apierror.Unauthenticated())
		return
	}
	if err != nil {
		apierror.Write(w, r, err)
		return
	}
	if !token.Allows(ConnectionScope) {
		w.Header().Set("WWW-Authenticate", `Bearer error="insufficient_scope", scope="`+ConnectionScope+`"`)
		apierror.Write(w, r, apierror.InsufficientScope(ConnectionScope))
		return
	}
	if s.isStopping() {
		http.Error(w, "stopping", http.StatusServiceUnavailable)
		return
	}
	if !s.claim(token.ID) {
		apierror.Write(w, r, apierror.LimitReached("a token has at most 5 connections open"))
		return
	}
	defer s.release(token.ID)
	s.upgrade(w, r, auth.Identity{Token: &token})
}

// upgrade takes the handshake of an authenticated identity, unless the pod holds as many connections as
// it may, and serves the connection until it ends.
func (s *Server) upgrade(w http.ResponseWriter, r *http.Request, identity auth.Identity) {
	open := s.open.Add(1)
	defer s.open.Add(-1)
	if s.limit > 0 && open > s.limit {
		s.refused.Inc()
		w.Header().Set("Retry-After", "5")
		http.Error(w, "full", http.StatusServiceUnavailable)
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

// claim takes one of the connections a token may hold at the pod, release gives it back.
func (s *Server) claim(tokenID uuid.UUID) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.perToken[tokenID] >= MaxConnectionsPerToken {
		return false
	}
	s.perToken[tokenID]++
	return true
}

func (s *Server) release(tokenID uuid.UUID) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.perToken[tokenID]--
	if s.perToken[tokenID] <= 0 {
		delete(s.perToken, tokenID)
	}
}

// key is what the connections of an identity are kept under: its session, or its token.
func key(identity auth.Identity) uuid.UUID {
	if identity.Token != nil {
		return identity.Token.ID
	}
	return identity.SessionID
}

// active reports whether the session or the token of a connection still counts.
func (s *Server) active(ctx context.Context, identity auth.Identity) (bool, error) {
	if identity.Token != nil {
		return s.tokens.Active(ctx, *identity.Token)
	}
	return s.sessions.Active(ctx, identity.SessionID)
}

// nextCheck spreads the checks of connections that were opened together: between half and one and a half
// of the interval.
func (s *Server) nextCheck() time.Duration {
	return s.checkInterval/2 + rand.N(s.checkInterval)
}

func (s *Server) serve(conn *websocket.Conn, identity auth.Identity) {
	defer func() { _ = conn.CloseNow() }()
	if !s.add(key(identity), conn) {
		_ = conn.Close(websocket.StatusGoingAway, "server is restarting")
		return
	}
	defer s.drop(key(identity), conn)

	// Reading takes the signals of the browser, answers pings and close frames, and ends ctx when the
	// connection is gone.
	ctx, gone := context.WithCancel(s.base)
	defer gone()
	signals := make(chan signal, signalBacklog)
	go read(ctx, gone, conn, signals)

	// A session or token that ended between the lookup of the handshake and add found no connection to
	// close.
	checkCtx, cancel := context.WithTimeout(ctx, writeTimeout)
	active, err := s.active(checkCtx, identity)
	cancel()
	if err == nil && !active {
		_ = conn.Close(CloseSessionEnded, "session ended")
		return
	}
	// A database that did not answer here is asked again soon, like one that does not answer later.
	unasked := err != nil

	// Listening comes before the greeting: a browser loads its state when it is greeted, and whatever
	// changes after that must reach it. If the database does not answer, the connection is refused rather
	// than kept deaf; the browser tries again. A read that only checks the first answer is no such case: the
	// connection keeps what the first one said and asks again soon (behind).
	listener := newClient(identity.AccountID)
	listener.bot = identity.Token
	defer s.hub.forget(listener)
	defer s.presence.detach(listener)
	limits := signalLimits{typing: newBucket(typingBurst, typingRate), watch: newBucket(watchBurst, watchRate)}
	start, err := s.regroup(ctx, listener)
	if !start.heard {
		slog.WarnContext(ctx, "connection cannot listen", "error", err)
		_ = conn.Close(websocket.StatusTryAgainLater, "try again")
		return
	}
	if err != nil {
		keptWhatItKnew(ctx, err)
	}
	behindAtStart := err != nil

	hello, err := json.Marshal(openapi.HelloEvent{Type: openapi.Hello, Build: buildinfo.Build})
	if err != nil {
		slog.Error("encode hello event", "error", err)
		return
	}
	write := func(payload []byte) error {
		writeCtx, cancel := context.WithTimeout(ctx, writeTimeout)
		defer cancel()
		return conn.Write(writeCtx, websocket.MessageText, payload)
	}
	if err := write(hello); err != nil {
		return
	}

	ping := time.NewTicker(pingInterval)
	defer ping.Stop()
	check := time.NewTimer(s.nextCheck())
	defer check.Stop()
	// retry runs while the database owes the connection an answer.
	retry := time.NewTimer(time.Hour)
	retry.Stop()
	defer retry.Stop()
	wait := s.retryInterval

	tooSlow := func() {
		s.slow.Inc()
		_ = conn.Close(CloseTooSlow, "too far behind")
	}
	// What the connection still owes because the database did not answer: asking whether its session
	// exists (sessionUnknown), learning what it should listen to (behind), and telling the browser to load
	// again (owesResync): the browser loaded when it read an event, and the connection did not yet listen
	// where that event sent it.
	sessionUnknown, behind, owesResync := unasked, behindAtStart, false
	// If the database does not answer, the connection stays: an outage must not disconnect everybody.
	sessionOver := func() bool {
		checkCtx, cancel := context.WithTimeout(ctx, writeTimeout)
		defer cancel()
		active, err := s.active(checkCtx, identity)
		sessionUnknown = err != nil
		return err == nil && !active
	}
	// A change is committed before its event goes out, so the database already knows it. If it does not
	// answer, the connection keeps what it has. joined says that it listens to something it did not before,
	// late that a read after the first found some of it (regrouped).
	regroup := func() (joined, late bool) {
		done, err := s.regroup(ctx, listener)
		if err != nil {
			keptWhatItKnew(ctx, err)
		}
		behind = err != nil
		return done.joined, done.late
	}
	// settle follows every time the database was asked. retry runs while something is open, at a pace of
	// its own: fired says that it is the one that asked. An event that asks in between neither postpones
	// it nor makes it rarer.
	retrying := false
	settle := func(fired bool) {
		if !sessionUnknown && !behind {
			retry.Stop()
			retrying, wait = false, s.retryInterval
			return
		}
		if fired || !retrying {
			retry.Reset(wait/2 + rand.N(wait))
			retrying, wait = true, min(2*wait, regroupRetryMax)
		}
	}
	settle(false)
	// catchUp is the regroup no event stands for: the event got lost, or the database did not answer when
	// it came. Where the connection listens to something new, its browser has not loaded since and is told
	// to, once the connection listens to all it should. Where it only stopped listening, the browser is
	// told nothing: mostly the channel or the space is gone, and of that it has heard
	// (docs/specification.md 5.8).
	catchUp := func(fired bool) error {
		if joined, _ := regroup(); joined {
			owesResync = true
		}
		settle(fired)
		if owesResync && !behind {
			owesResync = false
			return write(resyncEvent())
		}
		return nil
	}
	for {
		// A browser that fell behind has events waiting as well; it is told to come back before any more
		// of them are written to it.
		select {
		case <-listener.slow:
			tooSlow()
			return
		default:
		}
		select {
		case <-ctx.Done():
			return
		case event := <-listener.out:
			resync := false
			if event.regroup {
				// What the pod itself says follows a gap, and the end of the session may be what it missed.
				// A question the database left open is asked again with whatever asks it anyway.
				if (event.subject == "" || sessionUnknown) && sessionOver() {
					_ = conn.Close(CloseSessionEnded, "session ended")
					return
				}
				// An event that moves the account elsewhere is written once the connection listens there:
				// the browser loads again when it reads it, and what happens after that must reach it.
				_, late := regroup()
				settle(false)
				// What a read after the first found, an event announced before the connection could hear
				// it: the browser loads again once the connection follows it all.
				if late {
					owesResync = true
				}
				if behind {
					owesResync = true
				} else if owesResync {
					// An earlier event went out before the connection could follow it. What the pod itself
					// says is that word already.
					owesResync = false
					resync = event.subject != ""
				}
			}
			// What arrived where the connection has stopped listening in the meantime is dropped: the event
			// that took it away went ahead of what its leaving caused (docs/specification.md 5.8).
			if s.hub.follows(listener, event) {
				if err := write(event.payload); err != nil {
					return
				}
			}
			if resync {
				if err := write(resyncEvent()); err != nil {
					return
				}
			}
		case <-listener.slow:
			tooSlow()
			return
		case said := <-signals:
			s.heed(ctx, listener, limits, said)
		case <-retry.C:
			// The session may be what the database did not answer about.
			if sessionOver() {
				_ = conn.Close(CloseSessionEnded, "session ended")
				return
			}
			if err := catchUp(true); err != nil {
				return
			}
		case <-ping.C:
			pingCtx, cancel := context.WithTimeout(ctx, pingTimeout)
			err := conn.Ping(pingCtx)
			cancel()
			if err != nil {
				return
			}
		case <-check.C:
			if sessionOver() {
				_ = conn.Close(CloseSessionEnded, "session ended")
				return
			}
			// An event that tells the connection to listen elsewhere can get lost as well.
			if err := catchUp(false); err != nil {
				return
			}
			check.Reset(s.nextCheck())
		}
	}
}

// regrouped is what one regroup did. joined: the connection listens to something it did not before. late:
// a read after the first found some of that, so the event that announced it may have gone out before the
// connection heard it. heard: at least one answer of the database was followed completely.
type regrouped struct {
	joined, late, heard bool
}

// regroup makes a connection listen to what its account is meant to hear as of now, and stand for the
// members the account is as of now.
//
// A change committed between the answer of the database and the moment NATS knows the new subjects has
// published its event before the connection could hear it. Where an answer names a new subject on which
// such an event arrives (the account, a space, a member), regroup therefore asks again, until an answer
// names no new one: that answer came when the connection already listened to all of them, so whatever
// changes after it reaches the connection as an event (docs/specification.md 5.8). A new conversation
// alone asks for nothing: no event there makes a connection listen anew, and what is said there the
// browser loads after the event that brought the conversation. Where answers still name new subjects
// after regroupReads, regroup stops with errStillJoining: the connection then asks again soon, like one
// the database did not answer.
func (s *Server) regroup(ctx context.Context, listener *client) (done regrouped, err error) {
	for read := range regroupReads {
		var added, again bool
		added, again, err = s.regroupOnce(ctx, listener)
		done.joined = done.joined || added
		done.late = done.late || (added && read > 0)
		if err != nil {
			return done, err
		}
		done.heard = true
		if !again {
			return done, nil
		}
	}
	return done, errStillJoining
}

// errStillJoining is what regroup reports when its last answer still named new subjects.
var errStillJoining = errors.New("the account still joined new subjects after the last read")

// keptWhatItKnew logs that a connection keeps what it listens to and asks again soon. An account that
// still joins new subjects is no outage of the database and no reason for a warning.
func keptWhatItKnew(ctx context.Context, err error) {
	if errors.Is(err, errStillJoining) {
		slog.InfoContext(ctx, "connection asks again, its account still joins")
		return
	}
	slog.WarnContext(ctx, "connection keeps listening to what it knew", "error", err)
}

// regroupOnce asks the database once and makes the connection listen to what it says. joined reports
// that the connection listens to something it did not before, again that this includes a subject on
// which an event arrives that makes connections listen anew.
func (s *Server) regroupOnce(ctx context.Context, listener *client) (joined, again bool, err error) {
	loadCtx, cancel := context.WithTimeout(ctx, writeTimeout)
	defer cancel()
	var audience events.Audience
	if listener.bot != nil {
		audience, err = s.audience.OfBot(loadCtx, listener.bot.SpaceID, listener.bot.MemberID)
	} else {
		audience, err = s.audience.Of(loadCtx, listener.accountID)
	}
	if err != nil {
		return false, false, err
	}
	listener.members = make(map[uuid.UUID]events.Member, len(audience.Members))
	for _, member := range audience.Members {
		listener.members[member.SpaceID] = member
	}
	s.presence.attach(listener, audience.Members)
	again = s.hub.joinsWhereRegroupsArrive(listener, audience.Subjects)
	joined, err = s.hub.listen(listener, audience.Subjects)
	if joined {
		// Listening takes effect once NATS has heard of it, whichever connection of the pod asked for the
		// subject first. Whoever is greeted after this misses nothing that is published from now on.
		// Without NATS there is nothing to wait for: the connection is worth having for the greeting alone,
		// and it listens once NATS is back.
		syncCtx, cancel := context.WithTimeout(ctx, syncTimeout)
		defer cancel()
		if syncErr := s.bus.Sync(syncCtx); syncErr != nil {
			slog.DebugContext(ctx, "nats did not confirm the subjects in time", "error", syncErr)
		}
	}
	return joined, again, err
}
