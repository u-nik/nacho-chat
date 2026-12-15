package realtime

import (
	"context"
	"encoding/json"
	"log/slog"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
)

// What a browser says over its connection is fleeting: that somebody is at it, which conversation it has
// in front, that somebody is typing, and whose status it shows (the schemas with the suffix Signal in
// openapi/openapi.yaml). None of it changes anything in the database, and none of it is answered with an
// error: what the pod does not understand or does not allow, it passes over, so that an old pod survives
// a newer browser.

const (
	// maxSignalSize bounds one message of a browser; the largest is a list of MaxWatchedMembers ids.
	maxSignalSize = 16 << 10
	// signalBacklog is how many signals may wait for the loop of their connection. What does not fit is
	// dropped: the reader never waits, or the connection could not answer pings.
	signalBacklog = 16
	// A browser may send signalBurst signals at once and signalRate a second in the long run. One that
	// sends more is not one of ours and is disconnected.
	signalBurst = 30
	signalRate  = 10
	// Of the signs of typing of one connection, typingBurst are handed on at once and typingRate a second
	// in the long run; the rest is dropped. A browser sends one every few seconds.
	typingBurst = 5
	typingRate  = 1
	// A list of members to watch costs the store one question per member the pod knows nothing recent of.
	// watchBurst lists are taken at once and watchRate a second in the long run; the rest is dropped. A
	// browser sends one a minute and one when other members come into view, at most one a second.
	watchBurst = 5
	watchRate  = 1
)

// CloseTooManySignals tells a client that it sent more than a browser of ours ever does.
const CloseTooManySignals = websocket.StatusPolicyViolation

const (
	signalActivity      = string(openapi.Activity)
	signalFocus         = string(openapi.Focus)
	signalTyping        = string(openapi.TypingSignalTypeTyping)
	signalPresenceWatch = string(openapi.PresenceWatch)
)

// signal is any of the messages of a browser; each type reads the fields it knows.
type signal struct {
	Type           string      `json:"type"`
	SpaceID        uuid.UUID   `json:"spaceId"`
	ConversationID uuid.UUID   `json:"conversationId"`
	ThreadRootID   *uuid.UUID  `json:"threadRootId"`
	Stopped        bool        `json:"stopped"`
	MemberIDs      []uuid.UUID `json:"memberIds"`
	IdleSeconds    int64       `json:"idleSeconds"`
}

// bucket allows something burst times at once and rate times a second in the long run.
type bucket struct {
	burst, rate float64
	tokens      float64
	last        time.Time
}

func newBucket(burst, rate float64) *bucket {
	return &bucket{burst: burst, rate: rate, tokens: burst}
}

func (b *bucket) take(now time.Time) bool {
	if !b.last.IsZero() {
		b.tokens = min(b.burst, b.tokens+now.Sub(b.last).Seconds()*b.rate)
	}
	b.last = now
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

// read takes what the browser sends until the connection ends, and ends ctx with it. Reading is also what
// answers pings and close frames. The signals go to the loop of the connection.
func read(ctx context.Context, cancel context.CancelFunc, conn *websocket.Conn, signals chan<- signal) {
	defer cancel()
	conn.SetReadLimit(maxSignalSize)
	allowed := newBucket(signalBurst, signalRate)
	for {
		kind, payload, err := conn.Read(ctx)
		if err != nil {
			return
		}
		if !allowed.take(time.Now()) {
			_ = conn.Close(CloseTooManySignals, "too many signals")
			return
		}
		var said signal
		if kind != websocket.MessageText || json.Unmarshal(payload, &said) != nil {
			continue
		}
		select {
		case signals <- said:
		default:
		}
	}
}

// signalLimits bounds, per connection, the signals that cost more than a note in memory.
type signalLimits struct {
	typing *bucket
	watch  *bucket
}

// heed does what a signal asks for.
func (s *Server) heed(ctx context.Context, c *client, limits signalLimits, said signal) {
	switch said.Type {
	case signalActivity:
		s.presence.active(c, idleFor(said.IdleSeconds))
	case signalFocus:
		s.focus(ctx, c, said)
	case signalTyping:
		// A bot says it is typing only where its token lets it write.
		if c.may("messages:write") && limits.typing.take(time.Now()) {
			s.typing(ctx, c, said)
		}
	case signalPresenceWatch:
		// The status of members is part of the member list, which a token reads only with members:read.
		if c.may("members:read") && limits.watch.take(time.Now()) {
			s.presence.watch(ctx, c, said.SpaceID, said.MemberIDs)
		}
	}
}

// may reports whether the connection may say something that needs the scope: a person always, a bot as far as
// its token allows (docs/specification.md 5.8).
func (c *client) may(scope string) bool {
	return c.bot == nil || c.bot.Allows(scope)
}

// idleFor reads how long ago a browser says it was last used. Nonsense counts as just now or as longer ago
// than matters, before the seconds can overflow a duration.
func idleFor(seconds int64) time.Duration {
	return time.Duration(min(max(seconds, 0), int64(awayAfter/time.Second))) * time.Second
}

// focus notes which conversation the browser has in front: of that one alone the connection hears who is
// typing. A conversation the account does not belong to is none.
func (s *Server) focus(ctx context.Context, c *client, said signal) {
	typing, of := "", ""
	if said.SpaceID != uuid.Nil && said.ConversationID != uuid.Nil {
		typing = events.ToTyping(said.SpaceID, said.ConversationID)
		of = events.ToConversation(said.SpaceID, said.ConversationID)
	}
	if err := s.hub.focus(c, typing, of); err != nil {
		// The browser says where it is again when it changes the conversation or connects anew.
		slog.DebugContext(ctx, "connection cannot listen for typing", "error", err)
	}
}

// typing tells whoever has the conversation in front that the member of this connection is typing there.
// Only somebody who hears the conversation may say so. The sign goes to the pods through NATS and is
// stored nowhere.
func (s *Server) typing(ctx context.Context, c *client, said signal) {
	member, ok := c.members[said.SpaceID]
	if !ok || !s.hub.listens(c, events.ToConversation(said.SpaceID, said.ConversationID)) {
		return
	}
	payload, err := json.Marshal(openapi.TypingEvent{
		Type:           openapi.TypingEventTypeTyping,
		SpaceId:        said.SpaceID,
		ConversationId: said.ConversationID,
		ThreadRootId:   said.ThreadRootID,
		Member:         openapi.TypingMember{Id: member.ID, Name: member.Name},
		Stopped:        said.Stopped,
	})
	if err == nil {
		err = s.bus.Publish(events.ToTyping(said.SpaceID, said.ConversationID), payload)
	}
	if err != nil {
		slog.DebugContext(ctx, "sign of typing not published", "error", err)
	}
}
