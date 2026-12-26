// Package quiet answers one question (docs/specification.md 3.14): is an account quiet at a moment, and until when.
// Quiet means that no delivery channel says anything: no notification in the browser or the desktop app, no sound, no
// ringing, no push, no e-mail. An account is quiet while it has paused its notifications, and outside its working hours.
//
// Whatever delivers something asks here and decides nothing of its own; the moment is a parameter, never the clock of
// this package. What is told to nobody meanwhile stays unread, and the counters keep showing it.
package quiet

import (
	"bytes"
	"encoding/json"
	"slices"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/wallclock"
)

const (
	// MaxPauseDays is how many days ahead a pause ends at most. Clients read it from x-limits of openapi/openapi.yaml.
	MaxPauseDays = 30

	// morning is when a pause "until tomorrow" or "until Monday" ends, on the clocks of the account. The account menu
	// (quiet-menu.tsx) and /pause (internal/commands) name the hour.
	morning = 9

	// searchDays bounds the search for the next working hours. One weekday comes around within 7 days; a span that the
	// clocks skip as a whole, on the day they go forward, waits for the week after.
	searchDays = 15
	// openDays is after how many days working hours that follow each other without a gap count as never ending.
	openDays = 8
)

// Rules are what an account has set, as accounts.quiet stores them. The zero value is an account that has set nothing:
// it is never quiet.
type Rules struct {
	// PausedUntil is the end of the pause; one in the past has ended by itself.
	PausedUntil *time.Time `json:"pausedUntil,omitempty"`
	// Pauses are the pauses that run side by side once a status began one of them (docs/specification.md 3.13);
	// PausedUntil is then the end of the last. Empty while there is only one that the person began by hand.
	Pauses []Pause `json:"pauses,omitempty"`
	// Hours are the working hours; zero until the person sets them (Working).
	Hours Hours `json:"hours,omitzero"`
	// AnywayUntil is until when the person wants to be notified although it is outside their working hours: the moment
	// the next ones begin.
	AnywayUntil *time.Time `json:"anywayUntil,omitempty"`
	// EndedAt is when a quiet time last ended without the rest of the rules saying so: the person ended it by hand, or it
	// had ended by itself before they changed the working hours or the time zone.
	EndedAt *time.Time `json:"endedAt,omitempty"`
}

// Pause is one of several pauses that run side by side.
type Pause struct {
	// By is the member whose status began the pause; missing if the person paused by hand.
	By    uuid.UUID `json:"by,omitzero"`
	Until time.Time `json:"until"`
}

// Hours are the working hours of an account: one span on certain weekdays, on the clocks of its time zone.
type Hours struct {
	Enabled bool `json:"enabled"`
	// Weekdays are the days on which the span begins, each once, Monday first.
	Weekdays []openapi.Weekday `json:"weekdays,omitempty"`
	// From and To are HH:MM. A span whose end is not later than its beginning ends on the next day; it belongs to the day
	// on which it begins.
	From string `json:"from,omitempty"`
	To   string `json:"to,omitempty"`
}

// preset is what the form of the working hours starts with.
func preset() Hours {
	return Hours{Weekdays: slices.Clone(wallclock.Weekdays[:5]), From: "09:00", To: "17:00"}
}

// Working returns the working hours, those of the preset while the person has set none.
func (r Rules) Working() Hours {
	if len(r.Hours.Weekdays) == 0 {
		hours := preset()
		hours.Enabled = r.Hours.Enabled
		return hours
	}
	return r.Hours
}

// Reason is why an account is quiet.
type Reason = openapi.QuietReason

// State is what applies to an account at a moment.
type State struct {
	// Until is when the account stops being quiet if nobody changes anything; nil if it is not quiet. A pause that ends
	// outside the working hours lasts until they begin.
	Until *time.Time
	// Reason is why it is quiet: a pause comes first. Empty if it is not.
	Reason Reason
	// Begins is when the account becomes quiet by itself: the end of the working hours. nil if it is quiet, and if none is
	// ahead.
	Begins *time.Time
	// Ended is when the last quiet time ended, nil while the account is quiet and if there was none. What came before is
	// not caught up by any notification.
	Ended *time.Time
	// Anyway: it is outside the working hours, and the person wants to be notified anyway.
	Anyway bool
}

// Quiet reports whether the account is quiet.
func (s State) Quiet() bool {
	return s.Until != nil
}

// At returns what applies at a moment, on the clocks of the time zone of the account. Without a zone, or with one the
// zone database does not know, working hours have no clock to go by and pause nothing: hearing of something at the wrong
// hour is better than never hearing of it.
func (r Rules) At(now time.Time, timeZone string) State {
	at := r.clock(timeZone)
	if !at.quiet(now) {
		return State{Begins: at.begins(now), Ended: at.ended(now), Anyway: at.anyway(now) && !at.working(now)}
	}
	state := State{Reason: openapi.QuietReasonWorkingHours}
	if r.Paused(now) {
		state.Reason = openapi.QuietReasonPaused
	}
	// The end of the pause may lie outside the working hours, and their beginning in the pause: each step ends one of
	// them, and a pause ends once.
	until := now
	for range 3 {
		if !at.quiet(until) {
			break
		}
		if r.Paused(until) {
			until = *r.PausedUntil
		} else {
			until = at.nextStart(until)
		}
	}
	until = until.UTC()
	state.Until = &until
	return state
}

// Change returns the rules after a person changed them, in the time zone that then applies, compared with what applied
// before: whoever wants to be notified outside their working hours keeps that until the new ones begin. A quiet time
// that the change ends is noted as ended (State.Ended), and so is one that had ended by itself where the new rules know
// nothing of it or name an earlier one: what came in during it is not caught up either.
func (r Rules) Change(now time.Time, timeZone string, before Rules, timeZoneBefore string) Rules {
	if r.AnywayUntil != nil && now.Before(*r.AnywayUntil) && (timeZone != timeZoneBefore || !r.Hours.equal(before.Hours)) {
		r = r.NotifyAnyway(now, timeZone)
	}
	was, is := before.At(now, timeZoneBefore), r.At(now, timeZone)
	switch {
	case is.Quiet():
	case was.Quiet():
		r.EndedAt = moment(now)
	case was.Ended != nil && (is.Ended == nil || is.Ended.Before(*was.Ended)):
		r.EndedAt = moment(*was.Ended)
	}
	return r
}

// NotifyAnyway returns the rules of somebody who wants to be notified although it is outside their working hours, until
// the next ones begin. Within them, and without any, there is nothing to ask for.
func (r Rules) NotifyAnyway(now time.Time, timeZone string) Rules {
	r.AnywayUntil = nil
	at := r.clock(timeZone)
	if at.outside(now) {
		r.AnywayUntil = moment(at.nextStart(now))
	}
	return r
}

// PauseUntil returns the rules with a pause until a moment, in place of whatever paused before.
func (r Rules) PauseUntil(until time.Time) Rules {
	r.PausedUntil, r.Pauses = moment(until), nil
	return r
}

// Resume returns the rules without the pause that is running, whoever began it. One that has ended by itself stays: it
// says when the last quiet time ended.
func (r Rules) Resume(now time.Time) Rules {
	if r.Paused(now) {
		r.PausedUntil, r.Pauses = nil, nil
	}
	return r
}

// PauseWith returns the rules with the pause of the status of a member, until a moment or none if until is nil, in place
// of the one that status had. A pause that somebody else began, the person or the status of another member, runs on
// beside it.
func (r Rules) PauseWith(member uuid.UUID, until *time.Time, now time.Time) Rules {
	var running []Pause
	if r.Paused(now) {
		running = r.Pauses
		if len(running) == 0 {
			running = []Pause{{Until: *r.PausedUntil}}
		}
	}
	mine := func(pause Pause) bool { return pause.By == member }
	if until == nil && !slices.ContainsFunc(running, mine) {
		return r
	}
	pauses := slices.DeleteFunc(slices.Clone(running), func(pause Pause) bool { return mine(pause) || !now.Before(pause.Until) })
	if until != nil {
		pauses = append(pauses, Pause{By: member, Until: *moment(*until)})
	}
	r.PausedUntil, r.Pauses = nil, nil
	for _, pause := range pauses {
		if r.PausedUntil == nil || pause.Until.After(*r.PausedUntil) {
			r.PausedUntil = moment(pause.Until)
		}
		if pause.By != uuid.Nil {
			r.Pauses = pauses
		}
	}
	return r
}

// PausedBy returns the members whose status keeps the notifications paused.
func (r Rules) PausedBy(now time.Time) []uuid.UUID {
	members := []uuid.UUID{}
	if !r.Paused(now) {
		return members
	}
	for _, pause := range r.Pauses {
		if pause.By != uuid.Nil && now.Before(pause.Until) {
			members = append(members, pause.By)
		}
	}
	return members
}

// Paused reports whether a pause is running, whatever the working hours say.
func (r Rules) Paused(now time.Time) bool {
	return r.PausedUntil != nil && now.Before(*r.PausedUntil)
}

// Equal reports whether two sets of rules are the same.
func (r Rules) Equal(other Rules) bool {
	mine, errMine := json.Marshal(r)
	theirs, errTheirs := json.Marshal(other)
	return errMine == nil && errTheirs == nil && bytes.Equal(mine, theirs)
}

// API returns the hours as the API names them.
func (h Hours) API() openapi.WorkingHours {
	return openapi.WorkingHours{Enabled: h.Enabled, Weekdays: slices.Clone(h.Weekdays), From: h.From, To: h.To}
}

// API returns the state as the API names it.
func (s State) API() openapi.QuietTime {
	view := openapi.QuietTime{Until: s.Until, BeginsAt: s.Begins, EndedAt: s.Ended, NotifyAnyway: s.Anyway}
	if s.Quiet() {
		view.Reason = &s.Reason
	}
	return view
}

func (h Hours) equal(other Hours) bool {
	return h.Enabled == other.Enabled && slices.Equal(h.Weekdays, other.Weekdays) && h.From == other.From && h.To == other.To
}

// moment is a time as the rules keep it: in UTC and to the millisecond, as the API writes it.
func moment(at time.Time) *time.Time {
	kept := at.UTC().Truncate(time.Millisecond)
	return &kept
}

// PauseEnd returns when a pause that the application offers ends: after a while, or in the morning of tomorrow or of the
// next Monday on the clocks of the account, in UTC without a zone. false for one it does not know.
func PauseEnd(choice openapi.PauseChoice, now time.Time, timeZone string) (time.Time, bool) {
	switch choice {
	case openapi.PauseHalfHour:
		return now.Add(30 * time.Minute), true
	case openapi.PauseHour:
		return now.Add(time.Hour), true
	case openapi.PauseTwoHours:
		return now.Add(2 * time.Hour), true
	case openapi.PauseTomorrow:
		return morningAfter(now, 1, timeZone), true
	case openapi.PauseMonday:
		days := (int(time.Monday-now.In(ZoneOf(timeZone)).Weekday()) + 7) % 7
		if days == 0 {
			days = 7
		}
		return morningAfter(now, days, timeZone), true
	}
	return time.Time{}, false
}

// NextClock returns when the clocks of an account next show a time, HH:MM, in UTC without a zone; false if the text is
// no such time.
func NextClock(clock string, now time.Time, timeZone string) (time.Time, bool) {
	hour, minute, ok := wallclock.Clock(clock)
	if !ok {
		return time.Time{}, false
	}
	zone := ZoneOf(timeZone)
	today := now.In(zone)
	for days := range 3 {
		if at := wallclock.At(today.Year(), today.Month(), today.Day()+days, hour, minute, zone); at.After(now) {
			return at, true
		}
	}
	return time.Time{}, false
}

func morningAfter(now time.Time, days int, timeZone string) time.Time {
	zone := ZoneOf(timeZone)
	today := now.In(zone)
	return wallclock.At(today.Year(), today.Month(), today.Day()+days, morning, 0, zone)
}

// ZoneOf returns the time zone of an account, UTC while it has none.
func ZoneOf(timeZone string) *time.Location {
	if zone, ok := wallclock.Zone(timeZone); ok {
		return zone
	}
	return time.UTC
}

// clock is a set of rules on the clocks of a zone.
type clock struct {
	rules Rules
	// on: the working hours pause what lies outside them. days, from and to are theirs, zone the clocks they go by.
	on                               bool
	days                             [7]bool
	fromHour, fromMin, toHour, toMin int
	zone                             *time.Location
}

func (r Rules) clock(timeZone string) clock {
	made := clock{rules: r}
	hours := r.Working()
	zone, known := wallclock.Zone(timeZone)
	if !hours.Enabled || !known {
		return made
	}
	var from, to bool
	made.fromHour, made.fromMin, from = wallclock.Clock(hours.From)
	made.toHour, made.toMin, to = wallclock.Clock(hours.To)
	for _, day := range hours.Weekdays {
		if day.Valid() {
			made.days[wallclock.Weekday(day)] = true
		}
	}
	made.zone = zone
	made.on = from && to && made.days != [7]bool{}
	return made
}

func (c clock) anyway(at time.Time) bool {
	return c.on && c.rules.AnywayUntil != nil && at.Before(*c.rules.AnywayUntil)
}

// outside reports whether a moment lies outside the working hours; never without any.
func (c clock) outside(at time.Time) bool {
	return c.on && !c.working(at)
}

func (c clock) quiet(at time.Time) bool {
	return c.rules.Paused(at) || (c.outside(at) && !c.anyway(at))
}

// span returns the working hours that begin on the day so many days after the one of a moment; ok is false if none do.
// On the day the clocks go forward, a span can vanish in the gap: it is no span.
func (c clock) span(at time.Time, days int) (from, to time.Time, ok bool) {
	local := at.In(c.zone)
	// Counted at noon in UTC, which no change of the clocks moves.
	day := time.Date(local.Year(), local.Month(), local.Day()+days, 12, 0, 0, 0, time.UTC)
	if !c.days[day.Weekday()] {
		return time.Time{}, time.Time{}, false
	}
	last := day
	if c.toHour*60+c.toMin <= c.fromHour*60+c.fromMin {
		last = day.AddDate(0, 0, 1)
	}
	from = wallclock.At(day.Year(), day.Month(), day.Day(), c.fromHour, c.fromMin, c.zone)
	to = wallclock.At(last.Year(), last.Month(), last.Day(), c.toHour, c.toMin, c.zone)
	return from, to, from.Before(to)
}

// spanAt returns the working hours a moment lies in; ok is false outside of them. The one that began the day before may
// reach into the day of the moment.
func (c clock) spanAt(at time.Time) (from, to time.Time, ok bool) {
	for days := -2; days <= 0; days++ {
		if from, to, ok := c.span(at, days); ok && !at.Before(from) && at.Before(to) {
			return from, to, true
		}
	}
	return time.Time{}, time.Time{}, false
}

func (c clock) working(at time.Time) bool {
	if !c.on {
		return false
	}
	_, _, ok := c.spanAt(at)
	return ok
}

// nextStart returns when the next working hours begin after a moment outside of them.
func (c clock) nextStart(at time.Time) time.Time {
	for days := -1; days <= searchDays; days++ {
		if from, _, ok := c.span(at, days); ok && from.After(at) {
			return from
		}
	}
	// Not reached: at least one weekday is set, and a span vanishes in a change of the clocks once a year at most.
	return at.AddDate(0, 0, searchDays)
}

// begins returns when an account that is not quiet becomes quiet by itself, nil if it does not.
func (c clock) begins(now time.Time) *time.Time {
	if !c.on {
		return nil
	}
	at := now
	if c.anyway(now) && !c.working(now) {
		at = *c.rules.AnywayUntil
	}
	// Hours that follow each other without a gap, such as whole days, are one.
	for at.Before(now.AddDate(0, 0, searchDays)) {
		_, to, ok := c.spanAt(at)
		if !ok {
			at = at.UTC()
			return &at
		}
		at = to
	}
	return nil
}

// ended returns when the last quiet time of an account that is not quiet ended, nil if none did.
func (c clock) ended(now time.Time) *time.Time {
	var last *time.Time
	consider := func(at time.Time) {
		if !at.After(now) && (last == nil || at.After(*last)) {
			at = at.UTC()
			last = &at
		}
	}
	if c.rules.EndedAt != nil {
		consider(*c.rules.EndedAt)
	}
	// What ends by itself counts where the account was quiet right before and is not from then on.
	ends := func(at time.Time) {
		if !at.After(now) && c.quiet(at.Add(-time.Millisecond)) && !c.quiet(at) {
			consider(at)
		}
	}
	if c.rules.PausedUntil != nil {
		ends(*c.rules.PausedUntil)
	}
	if c.on {
		for days := -openDays; days <= 0; days++ {
			if from, _, ok := c.span(now, days); ok {
				ends(from)
			}
		}
	}
	return last
}
