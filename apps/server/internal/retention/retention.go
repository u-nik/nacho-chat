// Package retention knows after how many days messages are deleted, and from when on a change of that applies
// (docs/specification.md 3.35). It decides nothing about a message: which ones are due, the database says
// (conversation_periods), so that there is one clock for it.
package retention

import (
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
)

const (
	// MinDays and MaxDays bound a period.
	MinDays = 1
	MaxDays = 3650
	// Notice is how long a period that deletes sooner than the one in effect waits: until then an owner takes it back.
	Notice = 7 * 24 * time.Hour
)

// Valid reports whether days is a period: a number of days within the bounds, or nil for forever.
func Valid(days *int32) bool {
	return days == nil || (*days >= MinDays && *days <= MaxDays)
}

// Shorter reports whether one period deletes sooner than the other.
func Shorter(one, other *int32) bool {
	return one != nil && (other == nil || *one < *other)
}

func same(one, other *int32) bool {
	return !Shorter(one, other) && !Shorter(other, one)
}

// start is when a change made now applies, as precisely as the database keeps it.
func start(now time.Time) time.Time {
	return now.Add(Notice).Truncate(time.Microsecond)
}

// Period is what a space has set for its channels or for its direct messages.
type Period struct {
	// Days is what was set last, nil for forever. Until From, Before applies.
	Days   *int32
	Before *int32
	From   *time.Time
}

// ChannelsOf and DirectMessagesOf are the two periods of a space.
func ChannelsOf(space dbgen.Space) Period {
	return Period{Days: space.ChannelRetentionDays, Before: space.ChannelRetentionBeforeDays, From: space.ChannelRetentionFrom}
}

func DirectMessagesOf(space dbgen.Space) Period {
	return Period{Days: space.DirectRetentionDays, Before: space.DirectRetentionBeforeDays, From: space.DirectRetentionFrom}
}

// Pending reports whether what was set last does not apply yet.
func (p Period) Pending(now time.Time) bool {
	return p.From != nil && p.From.After(now)
}

// InEffect is the period that applies now.
func (p Period) InEffect(now time.Time) *int32 {
	if p.Pending(now) {
		return p.Before
	}
	return p.Days
}

// Set returns the period after somebody has set it to days, and whether that changes anything. One that deletes sooner
// waits (Notice). Any other applies at once; setting what is in effect takes a change back that still waits.
func (p Period) Set(days *int32, now time.Time) (Period, bool) {
	if same(days, p.Days) {
		return p, false
	}
	current := p.InEffect(now)
	if Shorter(days, current) {
		from := start(now)
		return Period{Days: days, Before: current, From: &from}, true
	}
	return Period{Days: days}, true
}

// Exception is what a channel has set for itself, next to the period of its space.
type Exception struct {
	// Own: the channel has a period of its own, Days, instead of the one of the space.
	Own  bool
	Days *int32
	// Until From, Before applies, whatever the space does meanwhile. BeforeOwn: that was a period of its own, and not
	// the one the space had when the change was made.
	BeforeOwn bool
	Before    *int32
	From      *time.Time
}

// ExceptionOf is what a conversation has set.
func ExceptionOf(conversation dbgen.Conversation) Exception {
	return Exception{
		Own: conversation.RetentionOwn, Days: conversation.RetentionDays,
		BeforeOwn: conversation.RetentionBeforeOwn, Before: conversation.RetentionBeforeDays, From: conversation.RetentionFrom,
	}
}

// Pending reports whether what was set last does not apply yet.
func (e Exception) Pending(now time.Time) bool {
	return e.From != nil && e.From.After(now)
}

// InEffect is the period that applies to the channel now, given the one of its space.
func (e Exception) InEffect(space Period, now time.Time) *int32 {
	switch {
	case e.Pending(now):
		return e.Before
	case e.Own:
		return e.Days
	default:
		return space.InEffect(now)
	}
}

// Set returns the exception after somebody has given the channel a period of its own, or has it follow the space again,
// and whether that changes anything. It waits as in Period.Set, and what was set before takes a change back that still
// waits. A channel that returns to its space also waits if the space has a shorter period ahead: whoever watches the
// channel heard of that one as somebody else's. Taking back an exception that never applied is no return.
func (e Exception) Set(own bool, days *int32, space Period, now time.Time) (Exception, bool) {
	if !own {
		days = nil
	}
	if own == e.Own && same(days, e.Days) {
		return e, false
	}
	beforeOwn := e.Own
	if e.Pending(now) {
		beforeOwn = e.BeforeOwn
	}
	soonest := days
	if !own {
		soonest = space.InEffect(now)
		if beforeOwn && space.Pending(now) && Shorter(space.Days, soonest) {
			soonest = space.Days
		}
	}
	current := e.InEffect(space, now)
	if Shorter(soonest, current) {
		from := start(now)
		return Exception{Own: own, Days: days, BeforeOwn: beforeOwn, Before: current, From: &from}, true
	}
	return Exception{Own: own, Days: days}, true
}
