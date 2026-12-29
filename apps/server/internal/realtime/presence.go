package realtime

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// Presence: who is online, away or offline (docs/specification.md 3.13, 5.8). A member is connected through
// any number of tabs on any number of pods. Each pod writes into one store what it knows of the members it
// serves, and reads there what it is asked about the others. The entry of a member holds one part per pod,
// so that a pod only ever changes its own and the status of the member is what all parts say together.
// What is not written again within a minute counts for nothing: a pod that died takes nobody's status
// with it for longer than that.

const (
	// MaxWatchedMembers is of how many members one connection is told the status. Clients read the number
	// from x-limits of openapi/openapi.yaml; a test keeps both in step.
	MaxWatchedMembers = 200

	// awayAfter is how long a connection counts as active after its browser last said that somebody is at it.
	awayAfter = 10 * time.Minute
	// presenceRefresh is how often a pod writes again who is connected to it; a part that was not written
	// for events.PresenceTTL counts for nothing.
	presenceRefresh = 20 * time.Second
	// leaveGrace is how long a member whose last connection to the pod ended still counts as connected:
	// whoever reloads the page or moves to another pod is back before it ends.
	leaveGrace = 5 * time.Second
	// joinDelay is how long the pod waits before it writes about somebody new: their browser says in its
	// first moment whether somebody is at it, and nobody is shown as away for that moment.
	joinDelay = time.Second
	// statusFresh is how long the pod believes what it has read or heard about a member.
	statusFresh = 30 * time.Second
	// storeTimeout bounds one step in the store, storePause how long the pod leaves it alone after an error.
	storeTimeout = 2 * time.Second
	storePause   = 5 * time.Second
	// writeAttempts is how often a write is tried when another pod changes the same entry at the same time.
	writeAttempts = 3
	// conflictPause is how long the pod waits with the part of one member that other pods kept changing.
	conflictPause = time.Second
)

// Store is where the pods keep who is connected (events.PresenceStore). Put writes only where the entry
// still is at the revision it was read at, 0 standing for no entry.
type Store interface {
	Get(ctx context.Context, key string) (value []byte, revision uint64, err error)
	Put(ctx context.Context, key string, value []byte, revision uint64) (uint64, error)
}

// part is what one pod says about a member: its status there, and when the pod last wrote it.
type part struct {
	Status openapi.PresenceStatus `json:"s"`
	At     int64                  `json:"t"`
}

// parts is the entry of a member in the store, by pod.
type parts map[string]part

// status is what the parts say together: online where any pod has somebody at a browser, away where the
// member is only connected. Parts whose pod has not written for too long count for nothing.
func (p parts) status(now time.Time) openapi.PresenceStatus {
	status := openapi.Offline
	for _, said := range p {
		if now.Sub(time.Unix(said.At, 0)) > events.PresenceTTL {
			continue
		}
		if said.Status == openapi.Online {
			return openapi.Online
		}
		status = openapi.Away
	}
	return status
}

func decodeParts(value []byte) parts {
	entry := parts{}
	// An entry nobody can read is one nobody has written.
	if err := json.Unmarshal(value, &entry); err != nil {
		return parts{}
	}
	return entry
}

// with returns the entry with the part of pod set to status, or taken out for an empty status, and
// without the parts that count for nothing any more.
func (p parts) with(pod string, status openapi.PresenceStatus, now time.Time) parts {
	next := parts{}
	for name, said := range p {
		if name != pod && now.Sub(time.Unix(said.At, 0)) <= events.PresenceTTL {
			next[name] = said
		}
	}
	if status != "" {
		next[pod] = part{Status: status, At: now.Unix()}
	}
	return next
}

type memberKey struct {
	space  uuid.UUID
	member uuid.UUID
}

func (k memberKey) store() string {
	return k.space.String() + "." + k.member.String()
}

// served is a member with connections to this pod.
type served struct {
	clients map[*client]struct{}
	// away says that the member has set themselves away by hand.
	away bool
	// quiet is by which rules their notifications are paused.
	quiet events.Quiet
	// gone is when the last connection ended; zero while there is one.
	gone time.Time
	// written is the part of this pod as it last wrote it, empty for none; writtenAt is when.
	written   openapi.PresenceStatus
	writtenAt time.Time
	// entry and revision are the whole entry as of that write. Without a revision the pod reads first.
	entry    parts
	revision uint64
}

// attached is a connection as presence sees it.
type attached struct {
	// activeUntil is until when somebody counts as being at the browser of the connection.
	activeUntil time.Time
	// signed is whether the browser has said before that somebody is at it.
	signed bool
	// members is who the account of the connection is, by space.
	members map[uuid.UUID]uuid.UUID
	// seen is, for a space in which the account is a guest, whose status the connection may hear: whoever
	// shares a conversation with the guest, and the guest. A space without an entry hides nobody.
	seen map[uuid.UUID]map[uuid.UUID]struct{}
	// watching is the space whose members the connection is told about, uuid.Nil for none.
	watching uuid.UUID
	// lists counts the lists of members the connection has sent, and applied is the last of them that counts: one that is
	// answered later than its successor does not apply any more, nor one from before the connection stopped watching.
	lists, applied int
}

// known is what the pod last learned about the status of a member.
type known struct {
	status   openapi.PresenceStatus
	revision uint64
	at       time.Time
}

// watched is a space some connection of the pod is told about. watchers holds the list each connection was last answered
// for, empty while its first one is not answered yet.
type watched struct {
	stop     func()
	watchers map[*client]map[uuid.UUID]struct{}
}

type presence struct {
	store Store
	bus   Bus
	// pod names this process among the parts of an entry.
	pod string
	now func() time.Time
	// grace, delay and pace are leaveGrace, joinDelay and how often run looks what is due; tests shorten them. timeout is
	// storeTimeout; tests that hold a step in the store lengthen it.
	grace   time.Duration
	delay   time.Duration
	pace    time.Duration
	timeout time.Duration

	mu     sync.Mutex
	conns  map[*client]*attached
	served map[memberKey]*served
	// due is from when on the part of a member is to be written.
	due    map[memberKey]time.Time
	known  map[memberKey]known
	spaces map[uuid.UUID]*watched
	// marks is what the pod knows about the quiet times of members, changed the rules it is to tell the other pods, and
	// quietOf reads those of members it does not know; nil reads none (quiet.go).
	marks   map[memberKey]mark
	changed map[memberKey]events.Quiet
	quietOf quietReader
	// pausedUntil is until when the store is left alone after it failed.
	pausedUntil time.Time
	wake        chan struct{}
	// failures counts how often the pod left the store alone after it failed.
	failures prometheus.Counter
	// asking counts the questions to the store that run next to their connection.
	asking sync.WaitGroup
}

func newPresence(store Store, bus Bus, failures prometheus.Counter) *presence {
	return &presence{
		store:    store,
		bus:      bus,
		failures: failures,
		pod:      uuid.NewString(),
		now:      time.Now,
		grace:    leaveGrace,
		delay:    joinDelay,
		pace:     time.Second,
		timeout:  storeTimeout,
		conns:    map[*client]*attached{},
		served:   map[memberKey]*served{},
		due:      map[memberKey]time.Time{},
		known:    map[memberKey]known{},
		spaces:   map[uuid.UUID]*watched{},
		marks:    map[memberKey]mark{},
		changed:  map[memberKey]events.Quiet{},
		wake:     make(chan struct{}, 1),
	}
}

// soon notes that the part of a member is to be written at when at the latest. The caller holds the lock.
func (p *presence) soon(key memberKey, when time.Time) {
	if at, waiting := p.due[key]; !waiting || when.Before(at) {
		p.due[key] = when
	}
	select {
	case p.wake <- struct{}{}:
	default:
	}
}

// attach tells the pod who the account of a connection is in its spaces as of now: where it is a member
// it counts as connected, where it has stopped being one it does not any more.
func (p *presence) attach(c *client, members []events.Member) {
	p.mu.Lock()
	defer p.mu.Unlock()
	now := p.now()
	conn := p.conns[c]
	if conn == nil {
		conn = &attached{members: map[uuid.UUID]uuid.UUID{}}
		p.conns[c] = conn
	}
	current := map[uuid.UUID]uuid.UUID{}
	seen := map[uuid.UUID]map[uuid.UUID]struct{}{}
	for _, member := range members {
		current[member.SpaceID] = member.ID
		if member.Guest {
			contacts := make(map[uuid.UUID]struct{}, len(member.Contacts)+1)
			contacts[member.ID] = struct{}{}
			for _, id := range member.Contacts {
				contacts[id] = struct{}{}
			}
			seen[member.SpaceID] = contacts
		}
	}
	for space, member := range conn.members {
		if current[space] != member {
			p.leave(c, memberKey{space, member}, now)
		}
	}
	for _, member := range members {
		key := memberKey{member.SpaceID, member.ID}
		entry := p.served[key]
		joined := entry == nil
		if joined {
			entry = &served{clients: map[*client]struct{}{}}
			p.served[key] = entry
		}
		if _, there := entry.clients[c]; !there {
			entry.clients[c] = struct{}{}
			entry.gone = time.Time{}
			if entry.written == "" || entry.status(p, now) != entry.written {
				// A connection begins without anybody at it, and its browser says in its first moment
				// whether somebody is. Whatever was due for the member waits for that: who reloads the
				// page while they are online is not away in between.
				delete(p.due, key)
				p.soon(key, now.Add(p.delay))
			}
		}
		if entry.away != member.Away {
			entry.away = member.Away
			p.soon(key, now)
		}
		p.saysQuiet(key, entry, member.Quiet, joined)
	}
	conn.members = current
	conn.seen = seen
	if _, member := current[conn.watching]; !member && conn.watching != uuid.Nil {
		p.unwatch(c, conn)
	} else if contacts, restricted := seen[conn.watching]; restricted {
		// Whom a guest sees may have shrunk, or a member has become a guest: a watch that is running forgets
		// whoever the connection may no longer hear, without waiting for the browser to ask anew.
		if space := p.spaces[conn.watching]; space != nil {
			for id := range space.watchers[c] {
				if _, ok := contacts[id]; !ok {
					delete(space.watchers[c], id)
				}
			}
		}
	}
}

// status is what this pod says about a member it serves. The caller holds the lock.
func (s *served) status(p *presence, now time.Time) openapi.PresenceStatus {
	if len(s.clients) == 0 {
		return ""
	}
	if !s.away {
		for c := range s.clients {
			if conn := p.conns[c]; conn != nil && conn.activeUntil.After(now) {
				return openapi.Online
			}
		}
	}
	return openapi.Away
}

// leave takes a connection off a member. The caller holds the lock.
func (p *presence) leave(c *client, key memberKey, now time.Time) {
	entry := p.served[key]
	if entry == nil {
		return
	}
	delete(entry.clients, c)
	if len(entry.clients) == 0 {
		entry.gone = now
		p.soon(key, now.Add(p.grace))
		return
	}
	if entry.status(p, now) != entry.written {
		p.soon(key, now)
	}
}

// active notes that somebody was at the browser of a connection idle ago: just now, or, where a browser
// connects anew, when it was last used. Only the first sign of a connection tells of the past. One that
// kept saying "used a while ago" would turn its member online and away with every sign, each time a write
// to the store and a word to everybody who watches.
func (p *presence) active(c *client, idle time.Duration) {
	p.mu.Lock()
	defer p.mu.Unlock()
	conn := p.conns[c]
	if conn == nil {
		return
	}
	if conn.signed {
		idle = 0
	}
	conn.signed = true
	now := p.now()
	until := now.Add(awayAfter - min(max(idle, 0), awayAfter))
	if !until.After(conn.activeUntil) {
		return
	}
	conn.activeUntil = until
	for space, member := range conn.members {
		key := memberKey{space, member}
		if entry := p.served[key]; entry != nil && entry.status(p, now) != entry.written {
			p.soon(key, now)
		}
	}
}

// detach takes a connection that has ended off everything.
func (p *presence) detach(c *client) {
	p.mu.Lock()
	defer p.mu.Unlock()
	conn := p.conns[c]
	if conn == nil {
		return
	}
	now := p.now()
	// The connection goes first: what is left of its members must not count it as active.
	delete(p.conns, c)
	for space, member := range conn.members {
		p.leave(c, memberKey{space, member}, now)
	}
	p.unwatch(c, conn)
}

// unwatch ends what a connection is told about the members of a space. The caller holds the lock.
func (p *presence) unwatch(c *client, conn *attached) {
	id := conn.watching
	space := p.spaces[id]
	conn.watching, conn.applied = uuid.Nil, conn.lists
	if space == nil {
		return
	}
	delete(space.watchers, c)
	if len(space.watchers) == 0 {
		space.stop()
		delete(p.spaces, id)
	}
}

// run writes what is due and writes everything again every presenceRefresh, until ctx ends.
func (p *presence) run(ctx context.Context) {
	tick := time.NewTicker(p.pace)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-p.wake:
		case <-tick.C:
		}
		p.step(ctx)
	}
}

// step writes what is due now, and tells whose quiet time has begun or ended.
func (p *presence) step(ctx context.Context) {
	p.passQuiet()
	p.turnMarks()
	for _, key := range p.pending() {
		if ctx.Err() != nil {
			return
		}
		p.write(ctx, key)
	}
}

// pending returns the members whose part is to be written now: the ones something has changed for, and
// the ones whose part grows old. It also forgets what the pod knew for too long to believe it.
func (p *presence) pending() []memberKey {
	p.mu.Lock()
	defer p.mu.Unlock()
	now := p.now()
	if now.Before(p.pausedUntil) {
		return nil
	}
	var keys []memberKey
	taken := make(map[memberKey]bool)
	for key, at := range p.due {
		if !at.After(now) {
			keys = append(keys, key)
			taken[key] = true
			delete(p.due, key)
		}
	}
	for key, entry := range p.served {
		// What is written now anyway is not written a second time for saying something else than it should.
		if _, waiting := p.due[key]; waiting || taken[key] || entry.written == "" {
			continue
		}
		// A part is written again when it grows old, and at once when it says something else than it
		// should: somebody who was active has not been for awayAfter.
		if now.Sub(entry.writtenAt) >= presenceRefresh || entry.status(p, now) != entry.written {
			keys = append(keys, key)
		}
	}
	for key, heard := range p.known {
		if now.Sub(heard.at) > 2*statusFresh {
			delete(p.known, key)
		}
	}
	return keys
}

// write brings the part of this pod in the entry of a member up to date and tells the other pods if the
// part says something else than before.
func (p *presence) write(ctx context.Context, key memberKey) {
	p.mu.Lock()
	entry := p.served[key]
	if entry == nil {
		p.mu.Unlock()
		return
	}
	now := p.now()
	if len(entry.clients) == 0 && now.Sub(entry.gone) < p.grace {
		// Somebody who has just gone may be back in a moment.
		p.soon(key, entry.gone.Add(p.grace))
		p.mu.Unlock()
		return
	}
	want := entry.status(p, now)
	if want == "" && entry.written == "" {
		// Came and went before anything was written.
		delete(p.served, key)
		p.mu.Unlock()
		return
	}
	current, revision := maps.Clone(entry.entry), entry.revision
	p.mu.Unlock()

	next, revision, err := p.put(ctx, key, current, revision, want, now)

	p.mu.Lock()
	if err != nil {
		// Other pods that keep changing the entry of one member say nothing about the store: only this
		// member waits, and not for long.
		retry := p.now().Add(conflictPause)
		if storeFailed(err) {
			retry = p.pause(ctx, err)
		}
		p.soon(key, retry)
		p.mu.Unlock()
		return
	}
	changed := want != entry.written
	entry.written, entry.writtenAt, entry.entry, entry.revision = want, now, next, revision
	if want == "" && len(entry.clients) == 0 {
		delete(p.served, key)
	} else if entry.status(p, p.now()) != want {
		// Something happened while the store was written.
		p.soon(key, p.now())
	}
	status := next.status(now)
	p.mu.Unlock()
	if changed {
		p.announce(key, status, revision)
	}
}

// storeFailed says whether an error tells something about the store. That another pod was faster does not,
// and neither does a caller that gave up: a connection that ends while the store is asked for it.
func storeFailed(err error) bool {
	return err != nil && !errors.Is(err, events.ErrConflict) && !errors.Is(err, context.Canceled)
}

// pause leaves the store alone for storePause after it failed and returns until when. The caller holds
// the lock.
func (p *presence) pause(ctx context.Context, err error) time.Time {
	now := p.now()
	if !now.Before(p.pausedUntil) {
		// Said once per pause: while it lasts nobody asks the store, and whoever watches members hears
		// nothing new about them.
		p.failures.Inc()
		slog.WarnContext(ctx, "presence store failed, left alone for a moment", "error", err)
	}
	p.pausedUntil = now.Add(storePause)
	return p.pausedUntil
}

// put writes the part of this pod into the entry of a member: on the entry as the pod last wrote it, or,
// where another pod has changed it since, on what is there now.
func (p *presence) put(ctx context.Context, key memberKey, current parts, revision uint64, want openapi.PresenceStatus, now time.Time) (parts, uint64, error) {
	var err error
	for range writeAttempts {
		stepCtx, cancel := context.WithTimeout(ctx, p.timeout)
		if revision == 0 {
			var value []byte
			value, revision, err = p.store.Get(stepCtx, key.store())
			switch {
			case errors.Is(err, events.ErrNoEntry):
				current, revision, err = parts{}, 0, nil
			case err == nil:
				current = decodeParts(value)
			}
		}
		var next parts
		if err == nil {
			next = current.with(p.pod, want, now)
			var value []byte
			if value, err = json.Marshal(next); err == nil {
				revision, err = p.store.Put(stepCtx, key.store(), value, revision)
			}
		}
		cancel()
		if err == nil {
			return next, revision, nil
		}
		if !errors.Is(err, events.ErrConflict) {
			return nil, 0, err
		}
		// Another pod was faster, or the entry has expired: read it and try on what is there.
		revision = 0
	}
	return nil, 0, err
}

// change is what the pods tell each other on events.ToPresence when the status of a member may have
// changed. The revision of the entry says which of two is the later one. With Quiet it says instead by which rules the
// notifications of the member are paused; a pod of the previous release finds no status in it and passes it over.
type change struct {
	MemberID uuid.UUID              `json:"memberId"`
	Status   openapi.PresenceStatus `json:"status,omitempty"`
	Revision uint64                 `json:"revision,omitempty"`
	Quiet    *events.Quiet          `json:"quiet,omitempty"`
}

func (p *presence) announce(key memberKey, status openapi.PresenceStatus, revision uint64) {
	payload, err := json.Marshal(change{MemberID: key.member, Status: status, Revision: revision})
	if err == nil {
		err = p.bus.Publish(events.ToPresence(key.space), payload)
	}
	if err != nil {
		// Whoever watches the member asks again within a minute.
		slog.Debug("change of presence not published", "error", err)
	}
	// A pod hears what it publishes itself only where one of its connections watches the space.
	p.learn(key, status, revision)
}

// heard takes what a pod, this one included, says about a member on events.ToPresence.
func (p *presence) heard(subject string, payload []byte) {
	spaceID, ok := events.SpaceOfPresence(subject)
	var said change
	if !ok || json.Unmarshal(payload, &said) != nil {
		return
	}
	if said.Quiet != nil {
		p.noteQuiet(memberKey{spaceID, said.MemberID}, *said.Quiet)
		return
	}
	if !said.Status.Valid() {
		return
	}
	p.learn(memberKey{spaceID, said.MemberID}, said.Status, said.Revision)
}

// learn notes the status of a member and tells the connections that watch it, unless the pod knows of a
// later one already or of the same.
func (p *presence) learn(key memberKey, status openapi.PresenceStatus, revision uint64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	before, had := p.known[key]
	if had && revision < before.revision {
		return
	}
	p.known[key] = known{status: status, revision: revision, at: p.now()}
	if had && before.status == status {
		return
	}
	p.tell(key.space, key.member)
}

// tell hands what the pod knows about members of a space to the connections that watch them, to each about all of its
// own in one event. Whose status the pod does not know is left out: their browser asks again within a minute. The caller
// holds the lock.
func (p *presence) tell(spaceID uuid.UUID, memberIDs ...uuid.UUID) {
	space := p.spaces[spaceID]
	if space == nil {
		return
	}
	views := make([]openapi.MemberPresence, 0, len(memberIDs))
	for _, id := range memberIDs {
		key := memberKey{spaceID, id}
		if heard, ok := p.known[key]; ok {
			views = append(views, p.view(key, heard.status))
		}
	}
	// Most of the time it is about one member: then every connection gets the same bytes.
	var all []byte
	for c, watched := range space.watchers {
		mine := make([]openapi.MemberPresence, 0, len(views))
		for _, view := range views {
			if _, watches := watched[view.MemberId]; watches {
				mine = append(mine, view)
			}
		}
		switch {
		case len(mine) == 0:
		case len(mine) < len(views):
			c.hand(outgoing{payload: presenceEvent(spaceID, mine)})
		default:
			if all == nil {
				all = presenceEvent(spaceID, mine)
			}
			c.hand(outgoing{payload: all})
		}
	}
}

func presenceEvent(spaceID uuid.UUID, members []openapi.MemberPresence) []byte {
	payload, err := json.Marshal(openapi.PresenceEvent{Type: openapi.Presence, SpaceId: spaceID, Members: members})
	if err != nil {
		// The event is made of ids and words from a fixed list.
		panic(err)
	}
	return payload
}

// watch makes a connection hear the status of members of a space: of all of them now, and of each when it
// changes. What the connection watched before in the same space, it hears until the answer: a store that is
// slow to answer holds up nothing about them. Of whom it did not watch yet, the answer is the first it hears,
// with whatever has changed in the meantime. Only who belongs to the space watches it, and a guest only whom
// they see, as of the last time the connection learned who that is: anybody else is left out as if the pod
// knew nothing about them.
func (p *presence) watch(ctx context.Context, c *client, spaceID uuid.UUID, memberIDs []uuid.UUID) {
	if len(memberIDs) > MaxWatchedMembers {
		memberIDs = memberIDs[:MaxWatchedMembers]
	}

	p.mu.Lock()
	conn := p.conns[c]
	if conn == nil {
		p.mu.Unlock()
		return
	}
	self, member := conn.members[spaceID]
	if !member {
		p.mu.Unlock()
		return
	}
	who := tenant.Person(c.accountID)
	if c.bot != nil {
		who = tenant.Bot(self)
	}
	seen, restricted := conn.seen[spaceID]
	members := make(map[uuid.UUID]struct{}, len(memberIDs))
	for _, id := range memberIDs {
		if _, ok := seen[id]; ok || !restricted {
			members[id] = struct{}{}
		}
	}
	if conn.watching != spaceID {
		p.unwatch(c, conn)
	}
	space := p.spaces[spaceID]
	if space == nil {
		stop, err := p.bus.Listen(events.ToPresence(spaceID), p.heard)
		if err != nil {
			// Without the changes the connection still gets the status as of now, and again in a minute.
			slog.DebugContext(ctx, "pod cannot listen for changes of presence", "error", err)
			stop = func() {}
		}
		space = &watched{stop: stop, watchers: map[*client]map[uuid.UUID]struct{}{}}
		p.spaces[spaceID] = space
	}
	if space.watchers[c] == nil {
		space.watchers[c] = map[uuid.UUID]struct{}{}
	}
	conn.watching = spaceID
	conn.lists++
	list := conn.lists
	now := p.now()
	var unknown []memberKey
	for id := range members {
		key := memberKey{spaceID, id}
		if heard, ok := p.known[key]; !ok || now.Sub(heard.at) >= statusFresh {
			unknown = append(unknown, key)
		}
	}
	p.mu.Unlock()

	// The store and the database are asked next to the connection, which goes on with its events in the meantime.
	p.asking.Add(1)
	go func() {
		defer p.asking.Done()
		p.readMarks(ctx, who, spaceID, members)
		for _, key := range unknown {
			p.read(ctx, key)
		}
		// The answer is what the pod knows in this moment, handed over before anything can change it: a
		// change that came while the store was asked is in it, and one that comes later follows it. Whom
		// the store did not answer for is left out: the browser shows no status rather than a wrong one,
		// and asks again within a minute. Every list is answered, be it with nobody.
		p.mu.Lock()
		defer p.mu.Unlock()
		conn := p.conns[c]
		if conn == nil {
			// The connection has ended.
			return
		}
		if _, member := conn.members[spaceID]; !member {
			// The account has left the space while the store was asked.
			return
		}
		// Whom a guest sees may have shrunk while the store was asked (attach): the answer leaves out whoever
		// the connection may no longer hear, as the watch itself does from then on.
		if seen, restricted := conn.seen[spaceID]; restricted {
			maps.DeleteFunc(members, func(id uuid.UUID, _ struct{}) bool {
				_, visible := seen[id]
				return !visible
			})
		}
		if list > conn.applied {
			conn.applied = list
			p.spaces[spaceID].watchers[c] = members
		}
		views := make([]openapi.MemberPresence, 0, len(members))
		for id := range members {
			key := memberKey{spaceID, id}
			if heard, ok := p.known[key]; ok {
				views = append(views, p.view(key, heard.status))
			}
		}
		if ctx.Err() == nil {
			c.hand(outgoing{payload: presenceEvent(spaceID, views)})
		}
	}()
}

// forget drops what the pod knew about a member for too long: that is not better than nothing. What another pod has said
// since the store was to be asked stays. The caller holds the lock.
func (p *presence) forget(key memberKey) {
	if heard, ok := p.known[key]; ok && p.now().Sub(heard.at) >= statusFresh {
		delete(p.known, key)
	}
}

// read asks the store about a member, notes the answer and tells it to whoever watches the member and
// knew something else. Whoever the store does not answer for is not known.
func (p *presence) read(ctx context.Context, key memberKey) {
	p.mu.Lock()
	asked := p.now()
	paused := asked.Before(p.pausedUntil)
	if paused || ctx.Err() != nil {
		p.forget(key)
		p.mu.Unlock()
		return
	}
	p.mu.Unlock()
	stepCtx, cancel := context.WithTimeout(ctx, p.timeout)
	value, revision, err := p.store.Get(stepCtx, key.store())
	cancel()

	p.mu.Lock()
	defer p.mu.Unlock()
	now := p.now()
	status := openapi.Offline
	switch {
	case errors.Is(err, events.ErrNoEntry):
	case err != nil:
		// The connection that asked may have ended in the meantime: that is no word about the store.
		if ctx.Err() == nil && storeFailed(err) {
			p.pause(ctx, err)
		}
		p.forget(key)
		return
	default:
		status = decodeParts(value).status(now)
	}
	before, had := p.known[key]
	if had && before.at.After(asked) && before.revision >= revision {
		// A change arrived while the store was asked, and it is the later word.
		return
	}
	p.known[key] = known{status: status, revision: revision, at: now}
	if had && before.status != status {
		// The others who watch the member hear it now: the change that follows from another pod carries
		// this very revision and would count as known.
		p.tell(key.space, key.member)
	}
}
