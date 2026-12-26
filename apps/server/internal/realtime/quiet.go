package realtime

import (
	"context"
	"encoding/json"
	"log/slog"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/quiet"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// Next to its status, a member shows whether their notifications are paused (docs/specification.md 3.13, 3.14), also
// while they are offline. The rules lie in the database, and what follows from them changes by itself, at the end of a
// pause or of the working hours: the pod reads the rules of whom its connections watch, works out when the next change
// comes, and tells it then. When a person changes theirs, the pod they are connected to hears it with their connection
// (attach) and passes the rules on to the others. A browser learns whether notifications are paused, and nothing else.

const (
	// marksFresh is how long the pod believes the rules it has read or heard: the word of another pod can get lost, and
	// somebody who changes theirs without a connection tells nobody.
	marksFresh = 5 * time.Minute
	// marksTimeout bounds the question to the database, for which the answer to a watch waits.
	marksTimeout = 2 * time.Second
)

// quietReader reads by which rules the notifications of members of a space are paused, as somebody of the space.
type quietReader func(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, memberIDs []uuid.UUID) (map[uuid.UUID]events.Quiet, error)

// mark is what the pod knows about the quiet times of a member.
type mark struct {
	quiet events.Quiet
	// at is when the pod last read or heard the rules.
	at time.Time
	// paused is what follows from them, and until when: zero if it stays like that.
	paused bool
	until  time.Time
}

func markOf(said events.Quiet, at, now time.Time) mark {
	state := said.Rules.At(now, said.TimeZone)
	made := mark{quiet: said, at: at, paused: state.Quiet()}
	switch {
	case state.Until != nil:
		made.until = *state.Until
	case state.Begins != nil:
		made.until = *state.Begins
	}
	return made
}

// view is what a browser hears about a member with a status. The caller holds the lock.
func (p *presence) view(key memberKey, status openapi.PresenceStatus) openapi.MemberPresence {
	view := openapi.MemberPresence{MemberId: key.member, Status: status}
	if known, ok := p.marks[key]; ok {
		view.NotificationsPaused = &known.paused
	}
	return view
}

// readMarks reads the rules of the members of a space the pod knows nothing recent of, as the member of a connection.
// Without an answer it keeps what it had, and the browser asks again within a minute.
func (p *presence) readMarks(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, members map[uuid.UUID]struct{}) {
	if p.quietOf == nil {
		return
	}
	p.mu.Lock()
	now := p.now()
	var unknown []uuid.UUID
	for id := range members {
		if known, ok := p.marks[memberKey{spaceID, id}]; !ok || now.Sub(known.at) >= marksFresh {
			unknown = append(unknown, id)
		}
	}
	p.mu.Unlock()
	if len(unknown) == 0 {
		return
	}
	readCtx, cancel := context.WithTimeout(ctx, marksTimeout)
	defer cancel()
	found, err := p.quietOf(readCtx, who, spaceID, unknown)
	if err != nil {
		slog.DebugContext(ctx, "quiet times of members not read", "error", err)
		return
	}
	for _, id := range unknown {
		// Who has no account, such as a bot, is never paused.
		p.noteQuiet(memberKey{spaceID, id}, found[id])
	}
}

// noteQuiet takes the rules of a member and tells the connections that watch it if something else follows from them,
// unless the pod knows later ones already.
func (p *presence) noteQuiet(key memberKey, said events.Quiet) {
	now := p.now()
	made := markOf(said, now, now)
	p.mu.Lock()
	defer p.mu.Unlock()
	before, had := p.marks[key]
	if had && said.Version < before.quiet.Version {
		return
	}
	p.marks[key] = made
	if made.paused != before.paused {
		p.tell(key.space, key.member)
	}
}

// turnMarks works out anew what applies to the members whose quiet time begins or ends now, and tells it. It also
// forgets the rules of members nobody watches any more.
func (p *presence) turnMarks() {
	p.mu.Lock()
	now := p.now()
	due := map[memberKey]mark{}
	for key, known := range p.marks {
		if now.Sub(known.at) > 2*marksFresh {
			delete(p.marks, key)
		} else if !known.until.IsZero() && !now.Before(known.until) {
			due[key] = known
		}
	}
	p.mu.Unlock()
	if len(due) == 0 {
		return
	}
	// Without the lock: when the day ends, it ends for many at once.
	for key, known := range due {
		due[key] = markOf(known.quiet, known.at, now)
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	turned := map[uuid.UUID][]uuid.UUID{}
	for key, made := range due {
		before, ok := p.marks[key]
		if !ok || before.quiet.Version != made.quiet.Version {
			// Gone, or somebody said something new in the meantime.
			continue
		}
		made.at = before.at
		p.marks[key] = made
		if made.paused != before.paused {
			turned[key.space] = append(turned[key.space], key.member)
		}
	}
	for space, members := range turned {
		p.tell(space, members...)
	}
}

// saysQuiet notes what the database said about the rules of a member the pod serves; changed ones go to the other pods
// with the next step. The caller holds the lock.
func (p *presence) saysQuiet(key memberKey, entry *served, said events.Quiet, joined bool) {
	if said.Version <= entry.quiet.Version {
		return
	}
	entry.quiet = said
	if joined && said.Rules.Equal(quiet.Rules{}) {
		// Whoever connects and has never set anything has nothing to say.
		return
	}
	p.changed[key] = said
	select {
	case p.wake <- struct{}{}:
	default:
	}
}

// passQuiet tells the other pods, and the connections of this one, whose rules have changed.
func (p *presence) passQuiet() {
	p.mu.Lock()
	changed := p.changed
	p.changed = map[memberKey]events.Quiet{}
	p.mu.Unlock()
	for key, said := range changed {
		payload, err := json.Marshal(change{MemberID: key.member, Quiet: &said})
		if err == nil {
			err = p.bus.Publish(events.ToPresence(key.space), payload)
		}
		if err != nil {
			// The others read the rules again within a few minutes.
			slog.Debug("change of quiet times not published", "error", err)
		}
		p.noteQuiet(key, said)
	}
}
