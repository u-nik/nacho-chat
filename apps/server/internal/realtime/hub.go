package realtime

import (
	"encoding/json"
	"math/rand/v2"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
)

// outboxSize is how many events may wait for one browser. One that falls further behind is disconnected:
// it connects again and loads what it missed, which is cheaper than keeping its backlog.
const outboxSize = 256

// outgoing is one event on its way to a browser. subject is where it arrived; it is empty for what the
// pod itself tells every connection. With regroup the account belongs to other spaces or conversations
// than before, or may: the connection asks again what it listens to before the browser reads the event.
type outgoing struct {
	subject string
	payload []byte
	regroup bool
}

// client is one connection as the hub sees it.
type client struct {
	accountID uuid.UUID
	// out takes the events for the browser; the loop of the connection writes them.
	out chan outgoing
	// slow is closed once the browser has fallen too far behind.
	slow     chan struct{}
	slowOnce sync.Once
	// subjects is what the connection listens to; only the hub touches it, under its lock.
	subjects map[string]struct{}
}

func newClient(accountID uuid.UUID) *client {
	return &client{
		accountID: accountID,
		out:       make(chan outgoing, outboxSize),
		slow:      make(chan struct{}),
		subjects:  map[string]struct{}{},
	}
}

// topic is one subject on NATS and the connections of this pod that listen to it.
type topic struct {
	stop    func()
	clients map[*client]struct{}
}

// hub hands the events from NATS to the connections they are meant for. The pod listens to exactly the
// subjects somebody connected to it should hear, each once, however many connections share it
// (docs/spezifikation.md 5.8).
type hub struct {
	bus Bus
	// spaceSpread and resyncSpread are over how long the pod hands on what makes many connections ask the
	// database at once: a whole space that listens anew, or everybody after a gap. Zero hands it on at once.
	spaceSpread  time.Duration
	resyncSpread time.Duration

	mu     sync.Mutex
	topics map[string]*topic
	// clients are the connections of the pod, whatever they listen to.
	clients map[*client]struct{}
}

func newHub(bus Bus) *hub {
	return &hub{bus: bus, topics: map[string]*topic{}, clients: map[*client]struct{}{}}
}

// hand gives one event to the connection without waiting for its browser.
func (c *client) hand(event outgoing) {
	select {
	case c.out <- event:
	default:
		c.slowOnce.Do(func() { close(c.slow) })
	}
}

// regroups reports whether an event changes what its receivers listen to. Conversations never carry one,
// so what is said in them is handed on unread.
func regroups(subject string, payload []byte) bool {
	if events.IsConversation(subject) {
		return false
	}
	var head struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(payload, &head); err != nil {
		return false
	}
	return head.Type == string(openapi.ConversationsChanged) || head.Type == string(openapi.MembershipsChanged)
}

// later runs do within spread, at a moment of its own, or at once without one.
func later(spread time.Duration, do func()) {
	if spread <= 0 {
		do()
		return
	}
	time.AfterFunc(rand.N(spread), do)
}

// deliver hands one event to everybody who listens to its subject. It never waits for a browser.
func (h *hub) deliver(subject string, payload []byte) {
	event := outgoing{subject: subject, payload: payload, regroup: regroups(subject, payload)}
	// A whole space that listens anew would ask the database in the same moment.
	spread := time.Duration(0)
	if event.regroup && events.IsSpace(subject) {
		spread = h.spaceSpread
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	listening := h.topics[subject]
	if listening == nil {
		return
	}
	for c := range listening.clients {
		later(spread, func() { c.hand(event) })
	}
}

// follows reports whether c still listens to the subject an event arrived on. An event waits for its
// browser for a moment, and in that moment the connection may have been taken off the subject: what is
// said where somebody has just left is not for them any more.
func (h *hub) follows(c *client, event outgoing) bool {
	if event.subject == "" {
		return true
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	_, listening := c.subjects[event.subject]
	return listening
}

// resync hands an event to every connection of the pod and makes each ask again what it listens to, not
// all in the same moment.
func (h *hub) resync(payload []byte) {
	event := outgoing{payload: payload, regroup: true}
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.clients {
		later(h.resyncSpread, func() { c.hand(event) })
	}
}

// listen makes c listen to exactly subjects: it joins the ones that are new and leaves the ones that are
// gone. A subject the pod cannot listen to is left out; the next call tries again. joined reports that c
// listens to something it did not before, changed that what it listens to is not what it was.
func (h *hub) listen(c *client, subjects []string) (joined, changed bool, err error) {
	wanted := make(map[string]struct{}, len(subjects))
	for _, subject := range subjects {
		wanted[subject] = struct{}{}
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	h.clients[c] = struct{}{}
	for subject := range c.subjects {
		if _, keep := wanted[subject]; !keep {
			h.leave(c, subject)
			changed = true
		}
	}
	for subject := range wanted {
		if _, joined := c.subjects[subject]; joined {
			continue
		}
		listening := h.topics[subject]
		if listening == nil {
			stop, listenErr := h.bus.Listen(subject, h.deliver)
			if listenErr != nil {
				err = listenErr
				continue
			}
			listening = &topic{stop: stop, clients: map[*client]struct{}{}}
			h.topics[subject] = listening
		}
		listening.clients[c] = struct{}{}
		c.subjects[subject] = struct{}{}
		joined = true
	}
	return joined, changed || joined, err
}

// leave takes c off one subject; the pod stops listening when nobody is left. The caller holds the lock.
func (h *hub) leave(c *client, subject string) {
	delete(c.subjects, subject)
	listening := h.topics[subject]
	if listening == nil {
		return
	}
	delete(listening.clients, c)
	if len(listening.clients) == 0 {
		listening.stop()
		delete(h.topics, subject)
	}
}

// forget takes a connection that has ended off everything.
func (h *hub) forget(c *client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.clients, c)
	for subject := range c.subjects {
		h.leave(c, subject)
	}
}

// size returns how many subjects the pod listens to.
func (h *hub) size() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.topics)
}
