// Package wallclock turns what a person writes, a day and a time on the clocks of a time zone, into a moment. The
// schedules of workflows (docs/specification.md 3.25) and the quiet times of an account (3.14) go by it.
package wallclock

import (
	"regexp"
	"strconv"
	"sync"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// maxZoneLength bounds the name of a time zone; the longest of the zone database has 32 characters.
const maxZoneLength = 64

var (
	// timeOfDay is how a time is spelled: HH:MM, 24 hours.
	timeOfDay = regexp.MustCompile(`^([01][0-9]|2[0-3]):[0-5][0-9]$`)
	// zoneName is how the name of a time zone is spelled: UTC, or Area/Location with parts that start with a capital
	// letter or a digit, such as Europe/Berlin, America/Argentina/Buenos_Aires or Etc/GMT+5.
	zoneName = regexp.MustCompile(`^(UTC|[A-Z][A-Za-z_+-]*(/[A-Z0-9][A-Za-z0-9_+-]*)+)$`)
	// zones keeps the zones asked for: loading one reads the database anew each time. Only names the database knows
	// get in, so it stays as small as that.
	zones sync.Map
)

// Weekdays are the days of a week in the order the application lists them, Monday first.
var Weekdays = []openapi.Weekday{
	openapi.Monday, openapi.Tuesday, openapi.Wednesday, openapi.Thursday, openapi.Friday, openapi.Saturday, openapi.Sunday,
}

// weekdayOf is what the standard library calls each day.
var weekdayOf = map[openapi.Weekday]time.Weekday{
	openapi.Monday: time.Monday, openapi.Tuesday: time.Tuesday, openapi.Wednesday: time.Wednesday,
	openapi.Thursday: time.Thursday, openapi.Friday: time.Friday, openapi.Saturday: time.Saturday, openapi.Sunday: time.Sunday,
}

// Weekday returns what the standard library calls a day of the API. The day must be a valid one.
func Weekday(day openapi.Weekday) time.Weekday {
	return weekdayOf[day]
}

// Zone returns the time zone of an IANA name as browsers take it, Area/Location or UTC, and false for one the zone
// database does not know. Not "Local", the zone of the server, nor what only a file of the database is called
// ("posixrules", "Factory").
func Zone(name string) (*time.Location, bool) {
	if len(name) > maxZoneLength || !zoneName.MatchString(name) {
		return nil, false
	}
	if known, ok := zones.Load(name); ok {
		return known.(*time.Location), true
	}
	zone, err := time.LoadLocation(name)
	if err != nil {
		return nil, false
	}
	zones.Store(name, zone)
	return zone, true
}

// Reads reports whether a text is a time as HH:MM, 24 hours.
func Reads(clock string) bool {
	return timeOfDay.MatchString(clock)
}

// Clock reads HH:MM.
func Clock(clock string) (hour, minute int, ok bool) {
	if !Reads(clock) {
		return 0, 0, false
	}
	hour, _ = strconv.Atoi(clock[:2])
	minute, _ = strconv.Atoi(clock[3:])
	return hour, minute, true
}

// At returns the first moment at which the clocks of a zone show a day and a time. If they skip it, because
// they go forward, it returns the first moment after the gap; if they show it twice, because they go back, the first
// of the two. time.Date promises neither: it picks one of the two offsets around a change of the clocks.
func At(year int, month time.Month, day, hour, minute int, zone *time.Location) time.Time {
	// The day and the time as if the zone were UTC: subtracting an offset of the zone makes a moment of it.
	naive := time.Date(year, month, day, hour, minute, 0, 0, time.UTC)
	shows := func(at time.Time) bool {
		local := at.In(zone)
		return local.Year() == naive.Year() && local.Month() == naive.Month() && local.Day() == naive.Day() &&
			local.Hour() == hour && local.Minute() == minute
	}
	// The offsets in force two days before and two days after: one change of the clocks at most lies between.
	var offsets []int
	for _, probe := range []time.Time{naive.Add(-48 * time.Hour), naive.Add(48 * time.Hour)} {
		_, offset := probe.In(zone).Zone()
		offsets = append(offsets, offset)
	}
	var found time.Time
	for _, offset := range offsets {
		at := naive.Add(-time.Duration(offset) * time.Second)
		if shows(at) && (found.IsZero() || at.Before(found)) {
			found = at
		}
	}
	if !found.IsZero() {
		return found
	}
	// In the gap: with the offset before it, the moment lies after the change, whose start is the first moment the
	// clocks show again, the end of the gap.
	after := naive.Add(-time.Duration(offsets[0]) * time.Second).In(zone)
	start, _ := after.ZoneBounds()
	if start.IsZero() {
		return after
	}
	return start
}
