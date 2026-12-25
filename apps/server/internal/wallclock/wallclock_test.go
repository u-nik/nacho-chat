package wallclock

import (
	"testing"
	"time"

	// The zones of the tests are known also on a machine without a zone database of its own, as in the binary.
	_ "time/tzdata"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func TestZoneTakesIANANamesOnly(t *testing.T) {
	for _, name := range []string{"UTC", "Europe/Berlin", "America/Argentina/Buenos_Aires", "Etc/GMT+5"} {
		zone, ok := Zone(name)
		if !ok || zone.String() != name {
			t.Errorf("%s: %v %v", name, zone, ok)
		}
		if again, _ := Zone(name); again != zone {
			t.Errorf("%s was loaded twice", name)
		}
	}
	for _, name := range []string{"", "Local", "CET", "posixrules", "Mars/Olympus", "europe/berlin", "../etc/passwd", "Europe/../Berlin", " UTC"} {
		if zone, ok := Zone(name); ok {
			t.Errorf("%q counts as the zone %v", name, zone)
		}
	}
}

func TestClockReadsHoursAndMinutes(t *testing.T) {
	if hour, minute, ok := Clock("23:59"); hour != 23 || minute != 59 || !ok {
		t.Errorf("23:59 is %d:%d %v", hour, minute, ok)
	}
	for _, text := range []string{"", "9:00", "24:00", "12:60", "12:00 ", "noon"} {
		if _, _, ok := Clock(text); ok || Reads(text) {
			t.Errorf("%q counts as a time", text)
		}
	}
}

func TestAtFollowsTheClocksOfTheZone(t *testing.T) {
	berlin, _ := Zone("Europe/Berlin")
	for name, test := range map[string]struct {
		month             time.Month
		day, hour, minute int
		want              string
	}{
		"an ordinary day":              {time.June, 1, 9, 0, "2027-06-01T07:00:00Z"},
		"in the hour the clocks skip":  {time.March, 28, 2, 30, "2027-03-28T01:00:00Z"},
		"in the hour they show twice":  {time.October, 31, 2, 30, "2027-10-31T00:30:00Z"},
		"after the last of the month":  {time.June, 31, 9, 0, "2027-07-01T07:00:00Z"},
		"in the winter after a change": {time.November, 1, 9, 0, "2027-11-01T08:00:00Z"},
	} {
		if got := At(2027, test.month, test.day, test.hour, test.minute, berlin).UTC().Format(time.RFC3339); got != test.want {
			t.Errorf("%s: %s, want %s", name, got, test.want)
		}
	}
}

func TestEveryWeekdayOfTheAPIHasItsDay(t *testing.T) {
	for i, day := range Weekdays {
		if got := Weekday(day); got != time.Weekday((i+1)%7) || !day.Valid() {
			t.Errorf("%s is %s", day, got)
		}
	}
	if Weekday(openapi.Sunday) != time.Sunday {
		t.Error("Sunday is none")
	}
}
