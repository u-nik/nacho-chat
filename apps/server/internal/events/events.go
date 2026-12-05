// Package events connects a role to NATS and is the one place that knows the subjects. Everything on NATS
// is an accelerator: nothing here is stored, and every receiver has another way to learn the same thing
// (docs/spezifikation.md 5.8).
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
)

// Connect returns a connection that keeps reconnecting for as long as the process runs. A role starts and
// stays ready without NATS; only live delivery pauses.
func Connect(url, name string, reg prometheus.Registerer) (*nats.Conn, error) {
	connected := prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "nacho_nats_connected",
		Help: "1 while the connection to NATS is up.",
	})
	reg.MustRegister(connected)

	conn, err := nats.Connect(url,
		nats.Name(name),
		nats.RetryOnFailedConnect(true),
		nats.MaxReconnects(-1),
		nats.ReconnectWait(2*time.Second),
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
	)
	if err != nil {
		return nil, err
	}
	return conn, nil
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

// Event is something the browsers of some people should hear about: Subject says whose, Payload is one of
// the event schemas of the API description. realtime hands the JSON on as it is.
type Event struct {
	Subject string
	Payload any
}

const (
	eventPrefix       = "evt."
	accountPrefix     = "acct."
	conversationInfix = ".conv."
	memberInfix       = ".member."
	spaceSuffix       = ".space"
)

// ToConversation reaches the members of a conversation: messages and what changes about it.
func ToConversation(spaceID, conversationID uuid.UUID) string {
	return eventPrefix + spaceID.String() + conversationInfix + conversationID.String()
}

// ToMember reaches one member on all devices: what concerns only them, such as their read state and the
// conversations they belong to.
func ToMember(spaceID, memberID uuid.UUID) string {
	return eventPrefix + spaceID.String() + memberInfix + memberID.String()
}

// ToSpace reaches every member of a space: its settings, its members, its public channels.
func ToSpace(spaceID uuid.UUID) string {
	return eventPrefix + spaceID.String() + spaceSuffix
}

// ToAccount reaches an account whatever space its tabs show: the spaces it belongs to have changed.
func ToAccount(accountID uuid.UUID) string {
	return accountPrefix + accountID.String()
}

// Publisher hands events to NATS. Only internal/tenant holds one: it publishes what a transaction has
// collected once that transaction is committed, so nobody hears of a change that did not happen.
type Publisher struct {
	conn   *nats.Conn
	failed prometheus.Counter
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
// event that gets lost is one a client makes up for when it loads again (docs/spezifikation.md 5.8).
func (p *Publisher) Publish(ctx context.Context, batch []Event) {
	for _, event := range batch {
		payload, err := json.Marshal(event.Payload)
		if err == nil {
			err = p.conn.Publish(event.Subject, payload)
		}
		if err != nil {
			p.failed.Inc()
			// The subject names a space and a conversation or member by id; the payload stays out of the log.
			slog.WarnContext(ctx, "event not published", "subject", event.Subject, "error", err)
		}
	}
}

// IsConversation reports whether subject is the one of a conversation (ToConversation): the busy ones,
// which only ever carry what is said there.
func IsConversation(subject string) bool {
	return strings.HasPrefix(subject, eventPrefix) && strings.Contains(subject, conversationInfix)
}

const (
	// listenerBacklog is how many events may wait in a process for their turn. NATS drops what does not
	// fit, and the process learns of it (OnGap).
	listenerBacklog = 65536
	// gapDelay collects the reports of one incident: a break or a backlog shows on many subjects at once.
	gapDelay = time.Second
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
	return l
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

// Sync returns once NATS knows of everything Listen was called for, so that whatever is published from
// then on arrives. ctx needs a deadline: while the connection is down the answer does not come.
func (l *Listener) Sync(ctx context.Context) error {
	return l.conn.FlushWithContext(ctx)
}
