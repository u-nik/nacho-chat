package realtime

import (
	"encoding/json"
	"math/rand/v2"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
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
	// bot is the token of a bot's connection, nil for a person's; then accountID is empty.
	bot *auth.Token
	// out takes the events for the browser; the loop of the connection writes them.
	out chan outgoing
	// slow is closed once the browser has fallen too far behind.
	slow     chan struct{}
	slowOnce sync.Once
	// subjects is what the connection listens to; only the hub touches it, under its lock.
	subjects map[string]struct{}
	// typing is the subject with the signs of typing the connection listens to, for the conversation its
	// browser has in front, and typingOf the subject of that conversation; both empty for none. They are
	// among subjects, and like them only the hub touches them.
	typing, typingOf string
	// members is who the account is in each of its spaces, as the database last said. Only the loop of
	// the connection touches it.
	members map[uuid.UUID]events.Member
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
// (docs/specification.md 5.8).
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

// carriesRegroups reports whether an event that changes what its receivers listen to can arrive on
// subject: on anything but a conversation and its signs of typing.
func carriesRegroups(subject string) bool {
	return !events.IsConversation(subject) && !events.IsTyping(subject)
}

// regroups reports whether an event changes what its receivers listen to. Conversations never carry one,
// so what is said in them is handed on unread. members.changed regroups only on the subject of a member:
// there it goes to a guest and says that whom they see, and so whose status they may hear, has changed. On
// the subject of the space it concerns everybody and regroups nobody, or every connection of the space
// would ask the database at once (docs/specification.md 5.8). account.updated changes no subject; the connection
// learns by which rules the account is quiet from the same answer (quiet.go).
func regroups(subject string, payload []byte) bool {
	if !carriesRegroups(subject) {
		return false
	}
	var head struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(payload, &head); err != nil {
		return false
	}
	switch head.Type {
	case string(openapi.ConversationsChanged), string(openapi.MembershipsChanged), string(openapi.AccountUpdated):
		return true
	case string(openapi.MembersChanged):
		return events.IsMember(subject)
	}
	return false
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

// joinsWhereRegroupsArrive reports whether subjects name one that c does not listen to yet and on which
// an event can arrive that makes connections listen anew (carriesRegroups).
func (h *hub) joinsWhereRegroupsArrive(c *client, subjects []string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, subject := range subjects {
		if !carriesRegroups(subject) {
			continue
		}
		if _, listening := c.subjects[subject]; !listening {
			return true
		}
	}
	return false
}

// follows reports whether c still listens to the subject an event arrived on. An event waits for its
// browser for a moment, and in that moment the connection may have been taken off the subject: what is
// said where somebody has just left is not for them any more.
func (h *hub) follows(c *client, event outgoing) bool {
	return event.subject == "" || h.listens(c, event.subject)
}

// listens reports whether c listens to subject.
func (h *hub) listens(c *client, subject string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	_, listening := c.subjects[subject]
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
// listens to something it did not before. The signs of typing c listens to stay for as long as their
// conversation is among subjects.
func (h *hub) listen(c *client, subjects []string) (joined bool, err error) {
	wanted := make(map[string]struct{}, len(subjects))
	for _, subject := range subjects {
		wanted[subject] = struct{}{}
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	h.clients[c] = struct{}{}
	if _, keep := wanted[c.typingOf]; !keep {
		c.typing, c.typingOf = "", ""
	}
	for subject := range c.subjects {
		if _, keep := wanted[subject]; !keep && subject != c.typing {
			h.leave(c, subject)
		}
	}
	for subject := range wanted {
		if _, joined := c.subjects[subject]; joined {
			continue
		}
		if listenErr := h.join(c, subject); listenErr != nil {
			err = listenErr
			continue
		}
		joined = true
	}
	return joined, err
}

// join puts c on one subject; the pod starts listening to it for the first. The caller holds the lock.
func (h *hub) join(c *client, subject string) error {
	listening := h.topics[subject]
	if listening == nil {
		stop, err := h.bus.Listen(subject, h.deliver)
		if err != nil {
			return err
		}
		listening = &topic{stop: stop, clients: map[*client]struct{}{}}
		h.topics[subject] = listening
	}
	listening.clients[c] = struct{}{}
	c.subjects[subject] = struct{}{}
	return nil
}

// focus makes c listen to the signs of typing on the subject typing and on no other. They belong to the
// conversation with the subject of: a connection that does not listen to that one hears no typing either.
// Both empty end it. Nothing waits for NATS here: a sign of typing that is missed is not missed for long.
func (h *hub) focus(c *client, typing, of string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, member := c.subjects[of]; !member {
		typing, of = "", ""
	}
	if c.typing == typing {
		return nil
	}
	if c.typing != "" {
		h.leave(c, c.typing)
	}
	c.typing, c.typingOf = "", ""
	if typing == "" {
		return nil
	}
	if err := h.join(c, typing); err != nil {
		return err
	}
	c.typing, c.typingOf = typing, of
	return nil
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
