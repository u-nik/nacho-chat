package quiet

import (
	"encoding/json"
	"slices"
	"testing"
	"time"

	// The zones of the tests are known also on a machine without a zone database of its own, as in the binary.
	_ "time/tzdata"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/wallclock"
)

const berlin = "Europe/Berlin"

// at reads a moment as the tests write it: what the clocks of a zone show, "2027-06-07 08:59", or a time with its
// offset where the clocks show it twice.
func at(t *testing.T, zone, text string) time.Time {
	t.Helper()
	if moment, err := time.Parse(time.RFC3339, text); err == nil {
		return moment
	}
	loaded, ok := wallclock.Zone(zone)
	if !ok {
		loaded = time.UTC
	}
	moment, err := time.ParseInLocation("2006-01-02 15:04", text, loaded)
	if err != nil {
		t.Fatal(err)
	}
	return moment
}

func hours(from, to string, days ...openapi.Weekday) Hours {
	if len(days) == 0 {
		days = wallclock.Weekdays[:5]
	}
	return Hours{Enabled: true, Weekdays: days, From: from, To: to}
}

// The one table of the question every delivery channel asks. 2027-06-07 is a Monday; the clocks of Berlin go forward on
// Sunday, 2027-03-28 at 02:00, and back on Sunday, 2027-10-31 at 03:00.
func TestQuiet(t *testing.T) {
	office := hours("09:00", "17:00")
	night := hours("22:00", "06:00")
	for name, test := range map[string]struct {
		rules  Rules
		paused string
		anyway string
		zone   string
		now    string
		// until is when the quiet time ends, empty if there is none; reason why there is one.
		until  string
		reason Reason
		// begins is when the next one begins by itself, ended when the last one ended.
		begins string
		ended  string
	}{
		"nothing is set": {now: "2027-06-07 03:00"},

		"a pause that runs":              {paused: "2027-06-07 12:00", now: "2027-06-07 11:59", until: "2027-06-07 12:00", reason: openapi.QuietReasonPaused},
		"a pause at its end":             {paused: "2027-06-07 12:00", now: "2027-06-07 12:00", ended: "2027-06-07 12:00"},
		"a pause without a time zone":    {paused: "2027-06-07 12:00", zone: "none", now: "2027-06-07 11:59", until: "2027-06-07 12:00", reason: openapi.QuietReasonPaused},
		"a pause within working hours":   {rules: Rules{Hours: office}, paused: "2027-06-07 12:00", now: "2027-06-07 11:00", until: "2027-06-07 12:00", reason: openapi.QuietReasonPaused},
		"a pause that outlasts the day":  {rules: Rules{Hours: office}, paused: "2027-06-07 17:30", now: "2027-06-07 16:30", until: "2027-06-08 09:00", reason: openapi.QuietReasonPaused},
		"a pause into the working hours": {rules: Rules{Hours: office}, paused: "2027-06-08 10:00", now: "2027-06-07 20:00", until: "2027-06-08 10:00", reason: openapi.QuietReasonPaused},
		"a pause from evening to evening": {rules: Rules{Hours: office}, paused: "2027-06-08 18:00", now: "2027-06-07 20:00",
			until: "2027-06-09 09:00", reason: openapi.QuietReasonPaused},

		"hours that are off":        {rules: Rules{Hours: Hours{Weekdays: wallclock.Weekdays[:5], From: "09:00", To: "17:00"}}, now: "2027-06-07 03:00"},
		"before the hours":          {rules: Rules{Hours: office}, now: "2027-06-07 08:59", until: "2027-06-07 09:00", reason: openapi.QuietReasonWorkingHours},
		"as the hours begin":        {rules: Rules{Hours: office}, now: "2027-06-07 09:00", begins: "2027-06-07 17:00", ended: "2027-06-07 09:00"},
		"in the last minute":        {rules: Rules{Hours: office}, now: "2027-06-07 16:59", begins: "2027-06-07 17:00", ended: "2027-06-07 09:00"},
		"as the hours end":          {rules: Rules{Hours: office}, now: "2027-06-07 17:00", until: "2027-06-08 09:00", reason: openapi.QuietReasonWorkingHours},
		"over the weekend":          {rules: Rules{Hours: office}, now: "2027-06-11 17:00", until: "2027-06-14 09:00", reason: openapi.QuietReasonWorkingHours},
		"a day that is none":        {rules: Rules{Hours: office}, now: "2027-06-12 12:00", until: "2027-06-14 09:00", reason: openapi.QuietReasonWorkingHours},
		"one day a week":            {rules: Rules{Hours: hours("09:00", "17:00", openapi.Monday)}, now: "2027-06-07 17:00", until: "2027-06-14 09:00", reason: openapi.QuietReasonWorkingHours},
		"the clocks of the zone":    {rules: Rules{Hours: office}, zone: "America/New_York", now: "2027-06-07T12:59:00Z", until: "2027-06-07T13:00:00Z", reason: openapi.QuietReasonWorkingHours},
		"an unknown zone":           {rules: Rules{Hours: office}, zone: "Mars/Olympus", now: "2027-06-07 03:00"},
		"no zone":                   {rules: Rules{Hours: office}, zone: "none", now: "2027-06-07 03:00"},
		"a time nobody can read":    {rules: Rules{Hours: hours("morning", "17:00")}, now: "2027-06-07 03:00"},
		"a weekday nobody can read": {rules: Rules{Hours: hours("09:00", "17:00", "someday")}, now: "2027-06-07 03:00"},

		"over midnight, the evening":        {rules: Rules{Hours: night}, now: "2027-06-07 22:00", begins: "2027-06-08 06:00", ended: "2027-06-07 22:00"},
		"over midnight, the morning after":  {rules: Rules{Hours: night}, now: "2027-06-08 05:59", begins: "2027-06-08 06:00", ended: "2027-06-07 22:00"},
		"over midnight, the day":            {rules: Rules{Hours: night}, now: "2027-06-08 06:00", until: "2027-06-08 22:00", reason: openapi.QuietReasonWorkingHours},
		"over midnight, of its first day":   {rules: Rules{Hours: night}, now: "2027-06-12 05:59", begins: "2027-06-12 06:00", ended: "2027-06-11 22:00"},
		"over midnight, not of its second":  {rules: Rules{Hours: night}, now: "2027-06-07 05:59", until: "2027-06-07 22:00", reason: openapi.QuietReasonWorkingHours},
		"a whole day":                       {rules: Rules{Hours: hours("00:00", "00:00", openapi.Monday)}, now: "2027-06-07 23:59", begins: "2027-06-08 00:00", ended: "2027-06-07 00:00"},
		"whole days in a row":               {rules: Rules{Hours: hours("00:00", "00:00")}, now: "2027-06-09 12:00", begins: "2027-06-12 00:00", ended: "2027-06-07 00:00"},
		"every whole day":                   {rules: Rules{Hours: hours("08:00", "08:00", wallclock.Weekdays...)}, now: "2027-06-09 12:00"},
		"the clocks go forward in the span": {rules: Rules{Hours: hours("22:00", "06:00", openapi.Saturday)}, now: "2027-03-28T03:59:00Z", begins: "2027-03-28T04:00:00Z", ended: "2027-03-27T21:00:00Z"},
		"the clocks go back in the span":    {rules: Rules{Hours: hours("22:00", "06:00", openapi.Saturday)}, now: "2027-10-31T04:59:00Z", begins: "2027-10-31T05:00:00Z", ended: "2027-10-30T20:00:00Z"},
		"the span begins in the gap":        {rules: Rules{Hours: hours("02:30", "09:00", openapi.Sunday)}, now: "2027-03-28T00:59:00Z", until: "2027-03-28T01:00:00Z", reason: openapi.QuietReasonWorkingHours},
		"the span vanishes in the gap":      {rules: Rules{Hours: hours("02:00", "02:30", openapi.Sunday)}, now: "2027-03-28T00:59:00Z", until: "2027-04-04 02:00", reason: openapi.QuietReasonWorkingHours},
		"it begins in the hour shown twice": {rules: Rules{Hours: hours("02:30", "09:00", openapi.Sunday)}, now: "2027-10-31T00:30:00Z", begins: "2027-10-31T08:00:00Z", ended: "2027-10-31T00:30:00Z"},
		"the morning after a change":        {rules: Rules{Hours: office}, now: "2027-03-29T06:59:00Z", until: "2027-03-29T07:00:00Z", reason: openapi.QuietReasonWorkingHours},

		"notified anyway":              {rules: Rules{Hours: office}, anyway: "2027-06-08 09:00", now: "2027-06-07 20:00", begins: "2027-06-08 17:00"},
		"anyway until the hours begin": {rules: Rules{Hours: office}, anyway: "2027-06-08 09:00", now: "2027-06-08 17:00", until: "2027-06-09 09:00", reason: openapi.QuietReasonWorkingHours},
		"a pause comes before anyway": {rules: Rules{Hours: office}, anyway: "2027-06-08 09:00", paused: "2027-06-07 21:00", now: "2027-06-07 20:00",
			until: "2027-06-07 21:00", reason: openapi.QuietReasonPaused},
		"anyway goes on after a pause": {rules: Rules{Hours: office}, anyway: "2027-06-08 09:00", paused: "2027-06-07 21:00", now: "2027-06-07 21:00",
			begins: "2027-06-08 17:00", ended: "2027-06-07 21:00"},
		"anyway without hours": {anyway: "2027-06-08 09:00", now: "2027-06-07 20:00"},
	} {
		t.Run(name, func(t *testing.T) {
			zone := test.zone
			switch zone {
			case "":
				zone = berlin
			case "none":
				zone = ""
			}
			rules := test.rules
			if test.paused != "" {
				rules = rules.PauseUntil(at(t, zone, test.paused))
			}
			if test.anyway != "" {
				until := at(t, zone, test.anyway)
				rules.AnywayUntil = &until
			}
			// As the database gives them back.
			stored, err := json.Marshal(rules)
			if err != nil {
				t.Fatal(err)
			}
			var read Rules
			if err := json.Unmarshal(stored, &read); err != nil {
				t.Fatal(err)
			}
			if !read.Equal(rules) {
				t.Errorf("stored as %s, the rules are others", stored)
			}
			now := at(t, zone, test.now)
			state := read.At(now, zone)
			same := func(what string, got *time.Time, want string) {
				t.Helper()
				switch {
				case want == "" && got != nil:
					t.Errorf("%s %s, want none", what, got)
				case want != "" && got == nil:
					t.Errorf("%s none, want %s", what, want)
				case want != "" && !got.Equal(at(t, zone, want)):
					t.Errorf("%s %s, want %s", what, got, want)
				}
			}
			same("until", state.Until, test.until)
			same("begins", state.Begins, test.begins)
			same("ended", state.Ended, test.ended)
			if state.Reason != test.reason || state.Quiet() != (test.until != "") {
				t.Errorf("quiet %v because of %q, want %q", state.Quiet(), state.Reason, test.reason)
			}
			// At its end, an account is quiet no longer: the end counts the working hours and the pause together.
			if state.Until != nil && read.At(*state.Until, zone).Quiet() {
				t.Error("still quiet at the end of the quiet time")
			}
			if state.Begins != nil && !read.At(*state.Begins, zone).Quiet() {
				t.Error("not quiet when the quiet time begins")
			}
		})
	}
}

func TestAnyway(t *testing.T) {
	rules := Rules{Hours: hours("09:00", "17:00")}
	evening := at(t, berlin, "2027-06-07 20:00")
	anyway := rules.NotifyAnyway(evening, berlin).Change(evening, berlin, rules, berlin)
	state := anyway.At(evening.Add(time.Minute), berlin)
	if state.Quiet() || !state.Anyway || !state.Ended.Equal(evening) {
		t.Errorf("notified anyway: %+v", state)
	}
	if state := anyway.At(at(t, berlin, "2027-06-08 10:00"), berlin); state.Anyway {
		t.Error("anyway counts within the working hours")
	}

	// Other hours: what the person asked for holds until those begin.
	other := anyway
	other.Hours = hours("07:00", "15:00")
	other = other.Change(evening, berlin, anyway, berlin)
	if want := at(t, berlin, "2027-06-08 07:00"); other.AnywayUntil == nil || !other.AnywayUntil.Equal(want) {
		t.Errorf("with other hours until %v, want %v", other.AnywayUntil, want)
	}
	// Hours that go on right now leave nothing to ask for.
	late := anyway
	late.Hours = hours("12:00", "22:00")
	if late = late.Change(evening, berlin, anyway, berlin); late.AnywayUntil != nil {
		t.Errorf("within the new hours until %v", late.AnywayUntil)
	}
	// Another time zone moves the hours as well.
	moved := anyway.Change(evening, "Asia/Tokyo", anyway, berlin)
	if want := at(t, "Asia/Tokyo", "2027-06-08 09:00"); moved.AnywayUntil == nil || !moved.AnywayUntil.Equal(want) {
		t.Errorf("in another zone until %v, want %v", moved.AnywayUntil, want)
	}
	for name, nothing := range map[string]Rules{
		"within the hours": rules.NotifyAnyway(at(t, berlin, "2027-06-07 10:00"), berlin),
		"without hours":    Rules{}.NotifyAnyway(evening, berlin),
	} {
		if nothing.AnywayUntil != nil {
			t.Errorf("%s until %v", name, nothing.AnywayUntil)
		}
	}
}

// The pause of a status runs beside the others: each ends by itself, and clearing the status ends no other one.
func TestTheStatusOfAMemberPausesBesideOtherPauses(t *testing.T) {
	now := at(t, berlin, "2027-06-07 12:00")
	in := func(hours int) *time.Time {
		until := now.Add(time.Duration(hours) * time.Hour)
		return &until
	}
	acme, globex := uuid.New(), uuid.New()
	byHand := Rules{}.PauseUntil(*in(2))
	for name, test := range map[string]struct {
		rules Rules
		at    time.Time
		// until is when the pause ends in hours from now, 0 without one; by whom it is held.
		until int
		by    []uuid.UUID
	}{
		"a status":                                 {rules: Rules{}.PauseWith(acme, in(3), now), until: 3, by: []uuid.UUID{acme}},
		"cleared":                                  {rules: Rules{}.PauseWith(acme, in(3), now).PauseWith(acme, nil, now)},
		"with another end":                         {rules: Rules{}.PauseWith(acme, in(3), now).PauseWith(acme, in(1), now), until: 1, by: []uuid.UUID{acme}},
		"beside a shorter pause by hand":           {rules: byHand.PauseWith(acme, in(3), now), until: 3, by: []uuid.UUID{acme}},
		"beside it, cleared":                       {rules: byHand.PauseWith(acme, in(3), now).PauseWith(acme, nil, now), until: 2},
		"beside a longer pause by hand":            {rules: byHand.PauseWith(acme, in(1), now), until: 2, by: []uuid.UUID{acme}},
		"beside that, once the status has ended":   {rules: byHand.PauseWith(acme, in(1), now), at: *in(1), until: 2},
		"of two spaces":                            {rules: Rules{}.PauseWith(acme, in(3), now).PauseWith(globex, in(2), now), until: 3, by: []uuid.UUID{acme, globex}},
		"of two spaces, the longer one cleared":    {rules: Rules{}.PauseWith(acme, in(3), now).PauseWith(globex, in(2), now).PauseWith(acme, nil, now), until: 2, by: []uuid.UUID{globex}},
		"another member clears a status":           {rules: byHand.PauseWith(acme, nil, now), until: 2},
		"a new pause by hand replaces that of it":  {rules: Rules{}.PauseWith(acme, in(3), now).PauseUntil(*in(1)), until: 1},
		"clearing it then leaves the one by hand":  {rules: Rules{}.PauseWith(acme, in(3), now).PauseUntil(*in(1)).PauseWith(acme, nil, now), until: 1},
		"resuming ends them all":                   {rules: byHand.PauseWith(acme, in(3), now).Resume(now)},
		"a pause that is over is not begun afresh": {rules: byHand.PauseWith(acme, in(4), *in(3)).PauseWith(acme, nil, *in(3)), at: *in(3)},
	} {
		if test.at.IsZero() {
			test.at = now
		}
		state := test.rules.At(test.at, berlin)
		if state.Quiet() != (test.until > 0) || state.Quiet() && !state.Until.Equal(*in(test.until)) {
			t.Errorf("%s: paused until %v, want %d hours from %v", name, state.Until, test.until, now)
		}
		if by := test.rules.PausedBy(test.at); !slices.Equal(by, test.by) {
			t.Errorf("%s: held by %v, want %v", name, by, test.by)
		}
		// As the database keeps it.
		stored, err := json.Marshal(test.rules)
		var read Rules
		if err == nil {
			err = json.Unmarshal(stored, &read)
		}
		if err != nil || !read.Equal(test.rules) {
			t.Errorf("%s: %s is read as %+v (%v)", name, stored, read, err)
		}
	}
	// Clearing a status that paused nothing changes nothing, not even what ended by itself.
	if same := byHand.PauseWith(acme, nil, *in(3)); !same.Equal(byHand) {
		t.Errorf("a status without a pause left %+v", same)
	}
}

func TestAQuietTimeEndedByHandIsNoted(t *testing.T) {
	now := at(t, berlin, "2027-06-07 20:00")
	paused := Rules{}.PauseUntil(now.Add(time.Hour))
	resumed := paused.Resume(now).Change(now, berlin, paused, berlin)
	if state := resumed.At(now, berlin); state.Quiet() || state.Ended == nil || !state.Ended.Equal(now) {
		t.Errorf("after resuming: %+v", state)
	}
	// Outside the working hours, the end of the pause ends no quiet time.
	outside := Rules{Hours: hours("09:00", "17:00")}.PauseUntil(now.Add(time.Hour))
	if still := outside.Resume(now).Change(now, berlin, outside, berlin); still.EndedAt != nil || !still.At(now, berlin).Quiet() {
		t.Errorf("resumed outside the working hours: %+v", still)
	}
	// A pause that is over is no pause to resume: when it ended stays known.
	later := now.Add(2 * time.Hour)
	if state := paused.Resume(later).Change(later, berlin, paused, berlin).At(later, berlin); state.Ended == nil || !state.Ended.Equal(now.Add(time.Hour)) {
		t.Errorf("after the pause: %+v", state)
	}
	// Switching the working hours off in the evening ends the quiet time.
	working := Rules{Hours: hours("09:00", "17:00")}
	off := working
	off.Hours.Enabled = false
	if state := off.Change(now, berlin, working, berlin).At(now, berlin); state.Quiet() || state.Ended == nil || !state.Ended.Equal(now) {
		t.Errorf("without working hours: %+v", state)
	}
}

// Somebody writes at 8:55, the working hours begin at 9:00, and a few minutes later the person changes them: what came at
// 8:55 stays something from a quiet time.
func TestTheEndOfAQuietTimeOutlastsAChangeOfTheHours(t *testing.T) {
	working := Rules{Hours: hours("09:00", "17:00")}
	began := at(t, berlin, "2027-06-07 09:00")
	now := began.Add(5 * time.Minute)
	off := working
	off.Hours.Enabled = false
	earlier := working
	earlier.Hours.From = "08:00"
	weekend := working
	weekend.Hours.Weekdays = []openapi.Weekday{openapi.Sunday}
	for name, change := range map[string]struct {
		rules Rules
		zone  string
		want  *time.Time
	}{
		"nothing":           {working, berlin, &began},
		"switched off":      {off, berlin, &began},
		"from an hour ago":  {earlier, berlin, &began},
		"a zone further on": {working, "Europe/Helsinki", &began},
		"quiet from now on": {weekend, berlin, nil},
	} {
		state := change.rules.Change(now, change.zone, working, berlin).At(now, change.zone)
		if state.Quiet() != (change.want == nil) || (state.Ended == nil) != (change.want == nil) || change.want != nil && !state.Ended.Equal(*change.want) {
			t.Errorf("%s: %+v, want the end at %v", name, state, change.want)
		}
	}
	if same := working.Change(now, berlin, working, berlin); !same.Equal(working) {
		t.Errorf("a change of nothing: %+v", same)
	}
}

func TestPauseEnd(t *testing.T) {
	for name, test := range map[string]struct {
		choice openapi.PauseChoice
		zone   string
		now    string
		want   string
	}{
		"half an hour":               {openapi.PauseHalfHour, berlin, "2027-06-07 23:45", "2027-06-08 00:15"},
		"an hour":                    {openapi.PauseHour, berlin, "2027-06-07 12:00", "2027-06-07 13:00"},
		"two hours":                  {openapi.PauseTwoHours, berlin, "2027-06-07 12:00", "2027-06-07 14:00"},
		"tomorrow":                   {openapi.PauseTomorrow, berlin, "2027-06-07 12:00", "2027-06-08 09:00"},
		"tomorrow, after midnight":   {openapi.PauseTomorrow, berlin, "2027-06-08 01:00", "2027-06-09 09:00"},
		"tomorrow, over the month":   {openapi.PauseTomorrow, berlin, "2027-06-30 12:00", "2027-07-01 09:00"},
		"tomorrow, the clocks go":    {openapi.PauseTomorrow, berlin, "2027-03-27 12:00", "2027-03-28T07:00:00Z"},
		"tomorrow, in another zone":  {openapi.PauseTomorrow, "Asia/Tokyo", "2027-06-07T16:00:00Z", "2027-06-09T00:00:00Z"},
		"tomorrow, without a zone":   {openapi.PauseTomorrow, "", "2027-06-07T16:00:00Z", "2027-06-08T09:00:00Z"},
		"Monday, from a Wednesday":   {openapi.PauseMonday, berlin, "2027-06-09 12:00", "2027-06-14 09:00"},
		"Monday, from a Sunday":      {openapi.PauseMonday, berlin, "2027-06-13 12:00", "2027-06-14 09:00"},
		"Monday, from a Monday":      {openapi.PauseMonday, berlin, "2027-06-07 03:00", "2027-06-14 09:00"},
		"Monday, the clocks go back": {openapi.PauseMonday, berlin, "2027-10-29 12:00", "2027-11-01T08:00:00Z"},
	} {
		got, ok := PauseEnd(test.choice, at(t, test.zone, test.now), test.zone)
		if want := at(t, test.zone, test.want); !ok || !got.Equal(want) {
			t.Errorf("%s: %s, want %s", name, got, want)
		}
	}
	if _, ok := PauseEnd("forever", time.Now(), berlin); ok {
		t.Error("a pause nobody offers has an end")
	}
}

func TestWorkingHoursStartWithThePreset(t *testing.T) {
	got := Rules{}.Working()
	if got.Enabled || len(got.Weekdays) != 5 || got.Weekdays[0] != openapi.Monday || got.From != "09:00" || got.To != "17:00" {
		t.Errorf("the preset is %+v", got)
	}
	stored, err := json.Marshal(Rules{})
	if err != nil || string(stored) != "{}" {
		t.Errorf("an account that has set nothing is stored as %s (%v)", stored, err)
	}
}
