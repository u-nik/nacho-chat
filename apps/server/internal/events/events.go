// Package events connects a role to NATS and is the one place that knows the subjects. Everything on NATS
// is an accelerator: nothing here is stored, and every receiver has another way to learn the same thing
// (docs/specification.md 5.8).
package events

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/nats-io/nats.go"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/config"
	"github.com/u-nik/nacho-chat/apps/server/internal/quiet"
)

const (
	// A connection that died without a word is noticed after two unanswered pings. Until then a pod
	// publishes into the void and hears nothing, and nobody is told to load again.
	pingInterval = 10 * time.Second
	// writeTimeout is how long a request may wait for NATS to take its events when the connection is stuck.
	writeTimeout = 2 * time.Second
	// reconnectBuffer holds what is published during a break: the events of a blip arrive late instead of
	// never. What does not fit is dropped and counted (Publisher), so an outage ends without a flood.
	reconnectBuffer = 1 << 20
	// failureLogInterval is how often a pod that cannot publish or connect says so.
	failureLogInterval = 10 * time.Second
)

// Connect returns a connection that keeps reconnecting for as long as the process runs. A role starts and
// stays ready without NATS; only live delivery pauses. That includes a NATS that refuses the credentials: it may be
// the one that has yet to learn them, when they change.
func Connect(cfg config.NATS, name string, reg prometheus.Registerer) (*nats.Conn, error) {
	connected := prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "nacho_nats_connected",
		Help: "1 while the connection to NATS is up.",
	})
	reg.MustRegister(connected)

	var unreachable, failed failureLog
	options := []nats.Option{
		nats.Name(name),
		nats.RetryOnFailedConnect(true),
		nats.MaxReconnects(-1),
		nats.ReconnectWait(2 * time.Second),
		nats.ReconnectBufSize(reconnectBuffer),
		nats.PingInterval(pingInterval),
		nats.MaxPingsOutstanding(2),
		nats.FlusherTimeout(writeTimeout),
		nats.ConnectHandler(func(*nats.Conn) {
			connected.Set(1)
			slog.Info("nats connected")
		}),
		nats.ReconnectHandler(func(*nats.Conn) {
			connected.Set(1)
			slog.Info("nats reconnected")
		}),
		nats.DisconnectErrHandler(func(_ *nats.Conn, err error) {
			connected.Set(0)
			slog.Warn("nats disconnected", "error", err)
		}),
		// Otherwise nats.go gives a server up for good that has refused the credentials twice.
		nats.IgnoreAuthErrorAbort(),
		nats.ReconnectErrHandler(func(_ *nats.Conn, err error) {
			if count, due := unreachable.add(); due {
				slog.Warn("nats not connected", "attempts", count, "error", err)
			}
		}),
		// Above all what the user may not do: such an error names the subject, which holds IDs alone.
		nats.ErrorHandler(func(_ *nats.Conn, _ *nats.Subscription, err error) {
			if count, due := failed.add(); due {
				slog.Warn("nats reports an error", "count", count, "error", err)
			}
		}),
	}
	// As options and never in the address, which nats.go repeats in its errors.
	switch {
	case cfg.Credentials != "":
		options = append(options, nats.UserCredentialBytes([]byte(cfg.Credentials)))
	case cfg.User != "":
		options = append(options, nats.UserInfo(cfg.User, cfg.Password))
	}
	conn, err := nats.Connect(cfg.URL, options...)
	if err != nil {
		return nil, err
	}
	return conn, nil
}

// failureLog keeps a failure that repeats from filling the log: one line per failureLogInterval, with how many there
// were since the last.
type failureLog struct {
	mu sync.Mutex
	// unreported counts the failures since the log last spoke of them, lastReport is when it did.
	unreported int
	lastReport time.Time
}

// add counts a failure. due says that it is time for a line, and count what the line speaks for.
func (l *failureLog) add() (count int, due bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.unreported++
	if time.Since(l.lastReport) < failureLogInterval {
		return 0, false
	}
	count, l.unreported, l.lastReport = l.unreported, 0, time.Now()
	return count, true
}

const (
	sessionPrefix      = "sess."
	sessionEndedSuffix = ".ended"

	// SessionEndedAll matches SessionEnded of every session.
	SessionEndedAll = sessionPrefix + "*" + sessionEndedSuffix
)

// SessionEnded is the subject on which api announces that a session is over. realtime closes the
// connections of that session.
func SessionEnded(sessionID uuid.UUID) string {
	return sessionPrefix + sessionID.String() + sessionEndedSuffix
}

// SessionOfEnded returns the session a subject of the form SessionEnded speaks about.
func SessionOfEnded(subject string) (uuid.UUID, bool) {
	if !strings.HasPrefix(subject, sessionPrefix) || !strings.HasSuffix(subject, sessionEndedSuffix) {
		return uuid.Nil, false
	}
	id, err := uuid.Parse(subject[len(sessionPrefix) : len(subject)-len(sessionEndedSuffix)])
	return id, err == nil
}

const (
	tokenPrefix      = "tok."
	tokenEndedSuffix = ".ended"

	// TokenEndedAll matches TokenEnded of every token.
	TokenEndedAll = tokenPrefix + "*" + tokenEndedSuffix
)

// TokenEnded is the subject on which api announces that a bot's token no longer counts: it was revoked, or its
// bot removed. realtime closes the connections opened with it (docs/specification.md 5.8).
func TokenEnded(tokenID uuid.UUID) string {
	return tokenPrefix + tokenID.String() + tokenEndedSuffix
}

// TokenOfEnded returns the token a subject of the form TokenEnded speaks about.
func TokenOfEnded(subject string) (uuid.UUID, bool) {
	if !strings.HasPrefix(subject, tokenPrefix) || !strings.HasSuffix(subject, tokenEndedSuffix) {
		return uuid.Nil, false
	}
	id, err := uuid.Parse(subject[len(tokenPrefix) : len(subject)-len(tokenEndedSuffix)])
	return id, err == nil
}

// Event is something the browsers of some people should hear about: Subject says whose, Payload is one of
// the event schemas of the API description. realtime hands the JSON on as it is.
type Event struct {
	Subject string
	Payload any
}

const (
	eventPrefix       = "evt."
	accountPrefix     = "acct."
	typingPrefix      = "typ."
	presencePrefix    = "pres."
	conversationInfix = ".conv."
	memberInfix       = ".member."
	spaceSuffix       = ".space"
	guestsSuffix      = ".guests"
)

// Audience is what the connections of an account listen to, and who the account is in each of its spaces.
// realtime asks for it when a browser connects and whenever the account is told that its spaces or
// conversations have changed.
type Audience struct {
	Subjects []string
	Members  []Member
}

// Member is an account in one of its spaces, as far as realtime tells others about it: the name next to
// "is typing", and whether the member has set themselves away. For a guest it also says whose status the
// connection may hear: Contacts, whoever shares a conversation with them (docs/specification.md 3.3).
type Member struct {
	SpaceID uuid.UUID
	ID      uuid.UUID
	Name    string
	Away    bool
	// Guest says that the member sees only Contacts of the space, and themselves.
	Guest    bool
	Contacts []uuid.UUID
	// Quiet says when the notifications of the member are paused.
	Quiet Quiet
}

// Quiet is by which rules the notifications of a member are paused (docs/specification.md 3.14), as of a version of
// their account; the zero value never pauses any. The pods of realtime tell each other and work out for themselves what
// applies; a browser hears only whether they are paused.
type Quiet struct {
	Rules    quiet.Rules `json:"rules"`
	TimeZone string      `json:"timeZone"`
	Version  int32       `json:"version"`
}

// ToConversation reaches the members of a conversation: messages and what changes about it.
func ToConversation(spaceID, conversationID uuid.UUID) string {
	return eventPrefix + spaceID.String() + conversationInfix + conversationID.String()
}

// ToMember reaches one member on all devices: what concerns only them, such as their read state and the
// conversations they belong to.
func ToMember(spaceID, memberID uuid.UUID) string {
	return eventPrefix + spaceID.String() + memberInfix + memberID.String()
}

// ToSpace reaches every member of a space except its guests: its settings, its members, its public
// channels.
func ToSpace(spaceID uuid.UUID) string {
	return eventPrefix + spaceID.String() + spaceSuffix
}

// ToGuests reaches every guest of a space: what concerns the space as a whole and is theirs to know as
// well, its name, icon, settings and deletion, and its emoji, which guests use too. Everything else a guest hears goes to their conversations
// and to themselves (ToMember).
func ToGuests(spaceID uuid.UUID) string {
	return eventPrefix + spaceID.String() + guestsSuffix
}

// ToAccount reaches an account whatever space its tabs show: the spaces it belongs to have changed.
func ToAccount(accountID uuid.UUID) string {
	return accountPrefix + accountID.String()
}

// ToTyping carries the signs that somebody is typing in a conversation. Only pods with a browser that has
// the conversation in front listen to it; nothing here is ever stored (docs/specification.md 5.8).
func ToTyping(spaceID, conversationID uuid.UUID) string {
	return typingPrefix + spaceID.String() + conversationInfix + conversationID.String()
}

// ToPresence carries the changes of status of the members of a space, between the pods of realtime.
func ToPresence(spaceID uuid.UUID) string {
	return presencePrefix + spaceID.String()
}

// SpaceOfPresence returns the space a subject of the form ToPresence speaks about.
func SpaceOfPresence(subject string) (uuid.UUID, bool) {
	if !strings.HasPrefix(subject, presencePrefix) {
		return uuid.Nil, false
	}
	id, err := uuid.Parse(subject[len(presencePrefix):])
	return id, err == nil
}

// Publisher hands events to NATS. Only internal/tenant holds one: it publishes what a transaction has
// collected once that transaction is committed, so nobody hears of a change that did not happen.
type Publisher struct {
	conn     *nats.Conn
	failed   prometheus.Counter
	failures failureLog
}

func NewPublisher(conn *nats.Conn, reg prometheus.Registerer) *Publisher {
	failed := prometheus.NewCounter(prometheus.CounterOpts{
		Name: "nacho_events_failed_total",
		Help: "Events that could not be handed to NATS.",
	})
	reg.MustRegister(failed)
	return &Publisher{conn: conn, failed: failed}
}

// Publish sends the events of a committed change. Nothing waits for them and nothing repeats them: an
// event that gets lost is one a client makes up for when it loads again (docs/specification.md 5.8).
// During a break in the connection the events of the first moments are kept and sent when it is back;
// the rest is dropped.
func (p *Publisher) Publish(ctx context.Context, batch []Event) {
	for _, event := range batch {
		payload, err := json.Marshal(event.Payload)
		if err == nil {
			err = p.conn.Publish(event.Subject, payload)
		}
		if err != nil {
			p.failed.Inc()
			p.report(ctx, event.Subject, err)
		}
	}
}

// report logs that events are being lost, without a line for each: an outage loses every event of the pod.
func (p *Publisher) report(ctx context.Context, subject string, err error) {
	if count, due := p.failures.add(); due {
		// The subject names a space and a conversation or member by id; the payload stays out of the log.
		slog.WarnContext(ctx, "events not published", "count", count, "lastSubject", subject, "error", err)
	}
}

// IsSpace reports whether subject is the one of a whole space (ToSpace).
func IsSpace(subject string) bool {
	return strings.HasPrefix(subject, eventPrefix) && strings.HasSuffix(subject, spaceSuffix)
}

// IsMember reports whether subject is the one of a single member of a space (ToMember).
func IsMember(subject string) bool {
	return strings.HasPrefix(subject, eventPrefix) && strings.Contains(subject, memberInfix)
}

// IsConversation reports whether subject is the one of a conversation (ToConversation): the busy ones,
// which only ever carry what is said there.
func IsConversation(subject string) bool {
	return strings.HasPrefix(subject, eventPrefix) && strings.Contains(subject, conversationInfix)
}

// IsTyping reports whether subject carries the signs of typing in a conversation (ToTyping).
func IsTyping(subject string) bool {
	return strings.HasPrefix(subject, typingPrefix)
}

const (
	// listenerBacklog is how many events may wait in a process for their turn. NATS drops what does not
	// fit, and the process learns of it (OnGap).
	listenerBacklog = 65536
	// gapDelay collects the reports of one incident: a break or a backlog shows on many subjects at once.
	gapDelay = time.Second
	// firstConnectionPoll is how often a Listener that started without NATS looks whether it is there.
	firstConnectionPoll = time.Second
)

// Listener receives from NATS. realtime listens through it to exactly the subjects somebody connected to
// the pod is meant to hear. Everything arrives through one queue, in the order NATS sent it, whatever the
// subject.
type Listener struct {
	conn     *nats.Conn
	incoming chan *nats.Msg
	gaps     chan struct{}
	done     chan struct{}
	closing  sync.Once
	gapDelay time.Duration

	mu       sync.RWMutex
	handlers map[*nats.Subscription]func(subject string, payload []byte)
	onGap    func()
}

// NewListener starts listening on conn; Close ends it. There is one Listener per connection: it takes
// over the handlers of the connection for reconnects and errors and calls the former ones first.
func NewListener(conn *nats.Conn) *Listener {
	return newListener(conn, listenerBacklog, gapDelay)
}

func newListener(conn *nats.Conn, backlog int, delay time.Duration) *Listener {
	l := &Listener{
		conn:     conn,
		incoming: make(chan *nats.Msg, backlog),
		gaps:     make(chan struct{}, 1),
		done:     make(chan struct{}),
		gapDelay: delay,
		handlers: map[*nats.Subscription]func(string, []byte){},
	}
	reconnected := conn.ReconnectHandler()
	conn.SetReconnectHandler(func(conn *nats.Conn) {
		if reconnected != nil {
			reconnected(conn)
		}
		// Nothing was received while the connection was down.
		l.gap()
	})
	failed := conn.ErrorHandler()
	conn.SetErrorHandler(func(conn *nats.Conn, subscription *nats.Subscription, err error) {
		if !errors.Is(err, nats.ErrSlowConsumer) {
			if failed != nil {
				failed(conn, subscription, err)
			}
			return
		}
		// The queue was full and NATS dropped what did not fit.
		l.gap()
	})
	go l.run()
	if !conn.IsConnected() {
		go l.awaitFirstConnection()
	}
	return l
}

// awaitFirstConnection reports a gap once a process that started without NATS is connected: whoever was
// served in the meantime heard nothing. nats.go announces a first connection that comes late to the
// handler given to Connect alone, and that one cannot be replaced afterwards.
func (l *Listener) awaitFirstConnection() {
	tick := time.NewTicker(firstConnectionPoll)
	defer tick.Stop()
	for {
		select {
		case <-l.done:
			return
		case <-tick.C:
			if l.conn.IsConnected() {
				l.gap()
				return
			}
		}
	}
}

func (l *Listener) gap() {
	select {
	case l.gaps <- struct{}{}:
	default:
	}
}

func (l *Listener) run() {
	var due <-chan time.Time
	for {
		select {
		case <-l.done:
			return
		case msg := <-l.incoming:
			l.mu.RLock()
			handle := l.handlers[msg.Sub]
			l.mu.RUnlock()
			if handle != nil {
				handle(msg.Subject, msg.Data)
			}
		case <-l.gaps:
			if due == nil {
				due = time.After(l.gapDelay)
			}
		case <-due:
			due = nil
			l.mu.RLock()
			notify := l.onGap
			l.mu.RUnlock()
			slog.Warn("events from nats may have been lost")
			if notify != nil {
				notify()
			}
		}
	}
}

// Close ends the delivery. The connection to NATS stays as it is; it belongs to whoever opened it.
func (l *Listener) Close() {
	l.closing.Do(func() { close(l.done) })
}

// OnGap sets what is called when events may have been lost on the way to this process: the connection to
// NATS is back after a break, or more arrived than the process could take. The incidents of a second are
// one call.
func (l *Listener) OnGap(notify func()) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.onGap = notify
}

// Listen calls handle for everything that arrives on subject, one message after the other, until stop is
// called. While the connection to NATS is down nothing arrives; it listens again once it is back.
func (l *Listener) Listen(subject string, handle func(subject string, payload []byte)) (stop func(), err error) {
	// The handler is known before the first message of the subscription is looked up.
	l.mu.Lock()
	defer l.mu.Unlock()
	subscription, err := l.conn.ChanSubscribe(subject, l.incoming)
	if err != nil {
		return nil, err
	}
	l.handlers[subscription] = handle
	return func() {
		l.mu.Lock()
		delete(l.handlers, subscription)
		l.mu.Unlock()
		if err := subscription.Unsubscribe(); err != nil {
			slog.Debug("unsubscribe from nats", "subject", subject, "error", err)
		}
	}, nil
}

// Publish hands NATS something fleeting that belongs to no change in the database: a sign of typing, a
// change of status. What a transaction changes goes through the Publisher of internal/tenant instead,
// after the commit. Nothing waits for the message and nothing repeats it.
func (l *Listener) Publish(subject string, payload []byte) error {
	return l.conn.Publish(subject, payload)
}

// Sync returns once NATS knows of everything Listen was called for, so that whatever is published from
// then on arrives. ctx needs a deadline: while the connection is down the answer does not come.
func (l *Listener) Sync(ctx context.Context) error {
	return l.conn.FlushWithContext(ctx)
}
