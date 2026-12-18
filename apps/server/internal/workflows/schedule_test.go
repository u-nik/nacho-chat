package workflows

import (
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func zone(t *testing.T, name string) *time.Location {
	t.Helper()
	loaded, err := time.LoadLocation(name)
	if err != nil {
		t.Fatal(err)
	}
	return loaded
}

// at is a moment as the clocks of a zone show it, written the way a test reads it: "2027-03-28 02:30 +0100".
func at(t *testing.T, moment string) time.Time {
	t.Helper()
	parsed, err := time.Parse("2006-01-02 15:04 -0700", moment)
	if err != nil {
		t.Fatal(err)
	}
	return parsed
}

func day(n int) *int { return &n }

// The next time of each kind of repetition, from a moment in Europe/Berlin outside a change of the clocks.
func TestTheNextTimeOfEachKindOfSchedule(t *testing.T) {
	berlin := zone(t, "Europe/Berlin")
	// Wednesday, 2027-01-13, 10:00 in Berlin.
	now := at(t, "2027-01-13 10:00 +0100")
	cases := []struct {
		name  string
		plan  schedule
		after time.Time
		want  string
	}{
		{"once, ahead", schedule{repeat: repeatOnce, clock: "09:30", date: "2027-02-01"}, now, "2027-02-01 09:30 +0100"},
		{"daily, later today", schedule{repeat: repeatDaily, clock: "18:00"}, now, "2027-01-13 18:00 +0100"},
		{"daily, passed today", schedule{repeat: repeatDaily, clock: "09:00"}, now, "2027-01-14 09:00 +0100"},
		{"weekly, later this week", schedule{repeat: repeatWeekly, clock: "09:00", days: []openapi.Weekday{openapi.Monday, openapi.Friday}}, now, "2027-01-15 09:00 +0100"},
		{"weekly, today but passed", schedule{repeat: repeatWeekly, clock: "09:00", days: []openapi.Weekday{openapi.Wednesday}}, now, "2027-01-20 09:00 +0100"},
		{"monthly, later this month", schedule{repeat: repeatMonthly, clock: "08:15", dayOfMonth: day(20)}, now, "2027-01-20 08:15 +0100"},
		{"monthly, passed this month", schedule{repeat: repeatMonthly, clock: "08:15", dayOfMonth: day(1)}, now, "2027-02-01 08:15 +0100"},
		// A week's end: from Saturday to the Monday after, and from Sunday night to Monday morning.
		{"weekly, over the weekend", schedule{repeat: repeatWeekly, clock: "09:00", days: []openapi.Weekday{openapi.Monday}}, at(t, "2027-01-16 12:00 +0100"), "2027-01-18 09:00 +0100"},
		{"weekly, Sunday night", schedule{repeat: repeatWeekly, clock: "00:00", days: []openapi.Weekday{openapi.Monday}}, at(t, "2027-01-17 23:59 +0100"), "2027-01-18 00:00 +0100"},
		{"weekly, Sunday from Saturday", schedule{repeat: repeatWeekly, clock: "23:30", days: []openapi.Weekday{openapi.Sunday}}, at(t, "2027-01-16 23:30 +0100"), "2027-01-17 23:30 +0100"},
		// At the year's end the next run lies in the next year.
		{"monthly, over the new year", schedule{repeat: repeatMonthly, clock: "09:00", dayOfMonth: day(5)}, at(t, "2027-12-20 09:00 +0100"), "2028-01-05 09:00 +0100"},
	}
	for _, c := range cases {
		got, ok := c.plan.next(berlin, c.after)
		if want := at(t, c.want); !ok || !got.Equal(want) {
			t.Errorf("%s: next = %v (%v), want %v", c.name, got.In(berlin), ok, want)
		}
	}
}

// A time that has just passed comes again the next time, also by a microsecond; one a minute ahead comes today.
func TestATimeThatHasJustPassedComesNextTime(t *testing.T) {
	berlin := zone(t, "Europe/Berlin")
	plan := schedule{repeat: repeatDaily, clock: "09:00"}
	nine := at(t, "2027-01-13 09:00 +0100")
	for _, c := range []struct {
		after time.Time
		want  string
	}{
		{nine.Add(-time.Minute), "2027-01-13 09:00 +0100"},
		{nine, "2027-01-14 09:00 +0100"},
		{nine.Add(time.Microsecond), "2027-01-14 09:00 +0100"},
	} {
		if got, ok := plan.next(berlin, c.after); !ok || !got.Equal(at(t, c.want)) {
			t.Errorf("after %v: next = %v (%v), want %s", c.after.In(berlin), got.In(berlin), ok, c.want)
		}
	}
	// Once has nothing after its time, also a minute after.
	once := schedule{repeat: repeatOnce, clock: "09:00", date: "2027-01-13"}
	if got, ok := once.next(berlin, nine.Add(-time.Minute)); !ok || !got.Equal(nine) {
		t.Errorf("once, a minute before: next = %v (%v), want %v", got, ok, nine)
	}
	for _, after := range []time.Time{nine, nine.Add(time.Minute), nine.AddDate(1, 0, 0)} {
		if got, ok := once.next(berlin, after); ok {
			t.Errorf("once, after its time (%v): next = %v, want none", after.In(berlin), got.In(berlin))
		}
	}
}

// Day 29, 30 or 31 runs on the last day of a month without it; the last day is the last of every month, the 29th of
// February in a leap year.
func TestShortMonthsRunOnTheirLastDay(t *testing.T) {
	berlin := zone(t, "Europe/Berlin")
	cases := []struct {
		name  string
		day   int
		after string
		want  string
	}{
		{"the 31st in February", 31, "2027-02-01 00:00 +0100", "2027-02-28 09:00 +0100"},
		{"the 31st in February of a leap year", 31, "2028-02-01 00:00 +0100", "2028-02-29 09:00 +0100"},
		{"the 29th in February", 29, "2027-02-01 00:00 +0100", "2027-02-28 09:00 +0100"},
		{"the 29th in February of a leap year", 29, "2028-02-01 00:00 +0100", "2028-02-29 09:00 +0100"},
		{"the 31st in April", 31, "2027-04-01 00:00 +0200", "2027-04-30 09:00 +0200"},
		{"the 31st after April", 31, "2027-04-30 09:00 +0200", "2027-05-31 09:00 +0200"},
		{"the 30th in a long month", 30, "2027-01-01 00:00 +0100", "2027-01-30 09:00 +0100"},
		{"the last day in February", lastDayOfMonth, "2027-02-01 00:00 +0100", "2027-02-28 09:00 +0100"},
		{"the last day in February of a leap year", lastDayOfMonth, "2028-02-01 00:00 +0100", "2028-02-29 09:00 +0100"},
		{"the last day in January", lastDayOfMonth, "2027-01-01 00:00 +0100", "2027-01-31 09:00 +0100"},
		{"the last day after it passed", lastDayOfMonth, "2027-01-31 09:00 +0100", "2027-02-28 09:00 +0100"},
	}
	for _, c := range cases {
		plan := schedule{repeat: repeatMonthly, clock: "09:00", dayOfMonth: day(c.day)}
		if got, ok := plan.next(berlin, at(t, c.after)); !ok || !got.Equal(at(t, c.want)) {
			t.Errorf("%s: next = %v (%v), want %s", c.name, got.In(berlin), ok, c.want)
		}
	}
}

// Both changes of the clocks in Europe/Berlin and in Australia/Sydney: a time the clocks skip runs at the first
// minute after the gap, one they pass twice runs once, the first time; the day after, it runs as usual.
func TestTheClocksGoForwardAndBack(t *testing.T) {
	cases := []struct {
		name  string
		zone  string
		clock string
		after string
		want  []string
	}{
		// 2027-03-28: 02:00 CET becomes 03:00 CEST.
		{"Berlin, forward, in the gap", "Europe/Berlin", "02:30", "2027-03-27 12:00 +0100",
			[]string{"2027-03-28 03:00 +0200", "2027-03-29 02:30 +0200"}},
		{"Berlin, forward, at the start of the gap", "Europe/Berlin", "02:00", "2027-03-27 12:00 +0100",
			[]string{"2027-03-28 03:00 +0200", "2027-03-29 02:00 +0200"}},
		{"Berlin, forward, after the gap", "Europe/Berlin", "03:00", "2027-03-27 12:00 +0100",
			[]string{"2027-03-28 03:00 +0200", "2027-03-29 03:00 +0200"}},
		// 2027-10-31: 03:00 CEST becomes 02:00 CET; 02:30 comes twice.
		{"Berlin, back, twice", "Europe/Berlin", "02:30", "2027-10-30 12:00 +0200",
			[]string{"2027-10-31 02:30 +0200", "2027-11-01 02:30 +0100"}},
		{"Berlin, back, before", "Europe/Berlin", "01:30", "2027-10-30 12:00 +0200",
			[]string{"2027-10-31 01:30 +0200", "2027-11-01 01:30 +0100"}},
		// 2027-10-03: 02:00 AEST becomes 03:00 AEDT.
		{"Sydney, forward, in the gap", "Australia/Sydney", "02:30", "2027-10-02 12:00 +1000",
			[]string{"2027-10-03 03:00 +1100", "2027-10-04 02:30 +1100"}},
		// 2027-04-04: 03:00 AEDT becomes 02:00 AEST; 02:30 comes twice.
		{"Sydney, back, twice", "Australia/Sydney", "02:30", "2027-04-03 12:00 +1100",
			[]string{"2027-04-04 02:30 +1100", "2027-04-05 02:30 +1000"}},
		// A zone without changes of the clocks.
		{"Tokyo", "Asia/Tokyo", "02:30", "2027-03-27 12:00 +0900",
			[]string{"2027-03-28 02:30 +0900", "2027-03-29 02:30 +0900"}},
	}
	for _, c := range cases {
		where := zone(t, c.zone)
		plan := schedule{repeat: repeatDaily, clock: c.clock}
		after := at(t, c.after)
		for i, wanted := range c.want {
			got, ok := plan.next(where, after)
			if !ok || !got.Equal(at(t, wanted)) {
				t.Errorf("%s, time %d: next = %v (%v), want %s", c.name, i+1, got.In(where), ok, wanted)
				break
			}
			// The job plans from the time it was due.
			after = got
		}
	}
	// Planned from the first 02:30 of the night the clocks go back, the second one is not another time.
	berlin := zone(t, "Europe/Berlin")
	first := at(t, "2027-10-31 02:30 +0200")
	if got, _ := (schedule{repeat: repeatDaily, clock: "02:30"}).next(berlin, first.Add(time.Minute)); !got.Equal(at(t, "2027-11-01 02:30 +0100")) {
		t.Errorf("a minute after the first 02:30: next = %v, want the day after", got.In(berlin))
	}
	// Once on the night the clocks go forward runs at the first minute after the gap.
	once := schedule{repeat: repeatOnce, clock: "02:15", date: "2027-03-28"}
	if got, ok := once.next(berlin, at(t, "2027-03-27 12:00 +0100")); !ok || !got.Equal(at(t, "2027-03-28 03:00 +0200")) {
		t.Errorf("once in the gap: next = %v (%v)", got.In(berlin), ok)
	}
}

// A job that runs late plans from the moment it runs: the times that passed meanwhile are not made up for.
func TestALateJobPlansFromNow(t *testing.T) {
	berlin := zone(t, "Europe/Berlin")
	plan := schedule{repeat: repeatWeekly, clock: "09:00", days: []openapi.Weekday{openapi.Monday, openapi.Thursday}}
	due := at(t, "2027-01-11 09:00 +0100")
	// Three days late, on Thursday at noon: Thursday's 09:00 has passed as well, the next is Monday's.
	late := at(t, "2027-01-14 12:00 +0100")
	if got, ok := plan.next(berlin, late); !ok || !got.Equal(at(t, "2027-01-18 09:00 +0100")) {
		t.Errorf("planned from the late run: %v (%v)", got.In(berlin), ok)
	}
	if got, _ := plan.next(berlin, due); !got.Equal(at(t, "2027-01-14 09:00 +0100")) {
		t.Errorf("planned from the time it was due: %v", got.In(berlin))
	}
}

// What a draft lacks has no time; a schedule with what it takes always has one.
func TestAnIncompleteScheduleHasNoTime(t *testing.T) {
	berlin := zone(t, "Europe/Berlin")
	now := at(t, "2027-01-13 10:00 +0100")
	for name, plan := range map[string]schedule{
		"no time":           {repeat: repeatDaily},
		"no date":           {repeat: repeatOnce, clock: "09:00"},
		"no weekday":        {repeat: repeatWeekly, clock: "09:00"},
		"no day of month":   {repeat: repeatMonthly, clock: "09:00"},
		"unknown repeat":    {repeat: "yearly", clock: "09:00"},
		"broken time":       {repeat: repeatDaily, clock: "9:00"},
		"impossible date":   {repeat: repeatOnce, clock: "09:00", date: "2027-02-30"},
		"once, in the past": {repeat: repeatOnce, clock: "09:00", date: "2027-01-13"},
	} {
		if got, ok := plan.next(berlin, now); ok {
			t.Errorf("%s: next = %v, want none", name, got)
		}
	}
}

// The queue keeps the time of a job as JSON, which knows no year after 9999: a "once" in the last hours of that year
// in New York lies beyond it in UTC and has no time, one a day before has.
func TestATimeAfterTheYear9999HasNoJob(t *testing.T) {
	york := zone(t, "America/New_York")
	now := at(t, "2027-01-13 10:00 +0100")
	if got, ok := (schedule{repeat: repeatOnce, clock: "23:59", date: "9999-12-31"}).next(york, now); ok {
		t.Errorf("once at 9999-12-31 23:59 in New York: next = %v, want none", got)
	}
	got, ok := (schedule{repeat: repeatOnce, clock: "23:59", date: "9999-12-30"}).next(york, now)
	if want := time.Date(9999, 12, 31, 4, 59, 0, 0, time.UTC); !ok || !got.Equal(want) {
		t.Errorf("once at 9999-12-30 23:59 in New York: next = %v (%v), want %v", got, ok, want)
	}
}

// The trigger schedule as a request brings it: each repetition takes its own field, a draft may leave it out, and
// publishing wants it.
func TestTheTriggerScheduleIsChecked(t *testing.T) {
	step := `{"id":"00000000-0000-0000-0000-000000000001","type":"send_message","to":{"kind":"run_channel"},"text":"Plans for the week, {{trigger.channel}}? ({{trigger.time}})"}`
	cases := []struct {
		name     string
		trigger  string
		complete bool
		want     []string
	}{
		{"weekly", `{"kind":"schedule","repeat":"weekly","time":"09:00","weekdays":["monday"]}`, true, nil},
		{"once", `{"kind":"schedule","repeat":"once","time":"23:59","date":"2027-12-24"}`, true, nil},
		{"daily", `{"kind":"schedule","repeat":"daily","time":"00:00"}`, true, nil},
		{"monthly, last day", `{"kind":"schedule","repeat":"monthly","time":"09:00","dayOfMonth":-1}`, true, nil},
		{"monthly, 31st", `{"kind":"schedule","repeat":"monthly","time":"09:00","dayOfMonth":31}`, true, nil},
		{"a draft without what it takes", `{"kind":"schedule","repeat":"weekly","time":""}`, false, nil},
		{"a draft with an empty date", `{"kind":"schedule","repeat":"once","time":"","date":""}`, false, nil},
		{"published without what it takes", `{"kind":"schedule","repeat":"weekly","time":""}`, true,
			[]string{"trigger.time: required", "trigger.weekdays: required"}},
		{"published without a date", `{"kind":"schedule","repeat":"once","time":"09:00"}`, true, []string{"trigger.date: required"}},
		{"published without a day", `{"kind":"schedule","repeat":"monthly","time":"09:00"}`, true, []string{"trigger.dayOfMonth: required"}},
		{"no repeat", `{"kind":"schedule","time":"09:00"}`, false, []string{"trigger.repeat: required"}},
		{"another repeat", `{"kind":"schedule","repeat":"yearly","time":"09:00"}`, false, []string{"trigger.repeat: invalid"}},
		{"times that are none", `{"kind":"schedule","repeat":"daily","time":"24:00"}`, false, []string{"trigger.time: invalid"}},
		{"seconds", `{"kind":"schedule","repeat":"daily","time":"09:00:00"}`, false, []string{"trigger.time: invalid"}},
		{"one digit", `{"kind":"schedule","repeat":"daily","time":"9:00"}`, false, []string{"trigger.time: invalid"}},
		{"a date that is none", `{"kind":"schedule","repeat":"once","time":"09:00","date":"2027-02-30"}`, false, []string{"trigger.date: invalid"}},
		{"a date written otherwise", `{"kind":"schedule","repeat":"once","time":"09:00","date":"24.12.2027"}`, false, []string{"trigger.date: invalid"}},
		{"a weekday that is none", `{"kind":"schedule","repeat":"weekly","time":"09:00","weekdays":["monday","someday"]}`, false, []string{"trigger.weekdays[1]: invalid"}},
		{"too many weekdays", `{"kind":"schedule","repeat":"weekly","time":"09:00","weekdays":["monday","monday","monday","monday","monday","monday","monday","monday"]}`, false, []string{"trigger.weekdays: too_long"}},
		{"day 0", `{"kind":"schedule","repeat":"monthly","time":"09:00","dayOfMonth":0}`, false, []string{"trigger.dayOfMonth: invalid"}},
		{"day 32", `{"kind":"schedule","repeat":"monthly","time":"09:00","dayOfMonth":32}`, false, []string{"trigger.dayOfMonth: invalid"}},
		{"day -2", `{"kind":"schedule","repeat":"monthly","time":"09:00","dayOfMonth":-2}`, false, []string{"trigger.dayOfMonth: invalid"}},
		{"fields of another repeat", `{"kind":"schedule","repeat":"daily","time":"09:00","date":"2027-12-24","weekdays":["monday"],"dayOfMonth":1}`, false,
			[]string{"trigger.date: not_allowed", "trigger.weekdays: not_allowed", "trigger.dayOfMonth: not_allowed"}},
		{"empty fields of another repeat", `{"kind":"schedule","repeat":"daily","time":"09:00","date":"","weekdays":[]}`, false,
			[]string{"trigger.date: not_allowed", "trigger.weekdays: not_allowed"}},
		{"a draft with no weekday yet", `{"kind":"schedule","repeat":"weekly","time":"09:00","weekdays":[]}`, false, nil},
	}
	for _, c := range cases {
		_, got := read(t, c.complete, c.trigger, step)
		if !slices.Equal(got, c.want) {
			t.Errorf("%s: problems %q, want %q", c.name, got, c.want)
		}
	}
}

// A schedule provides the channel, the time it was planned for and the name of the workflow, and nobody who started
// the run: a step that names trigger.member is refused when publishing, as text and as the recipient.
func TestAScheduleHasNoMember(t *testing.T) {
	trigger := `{"kind":"schedule","repeat":"daily","time":"09:00"}`
	_, got := read(t, true, trigger,
		`{"id":"00000000-0000-0000-0000-000000000001","type":"send_message","to":{"kind":"run_channel"},"text":"Hello {{trigger.member}}"}`,
		`{"id":"00000000-0000-0000-0000-000000000002","type":"send_message","to":{"kind":"variable","variable":"trigger.member"},"text":"Hello"}`,
		`{"id":"00000000-0000-0000-0000-000000000003","type":"send_message","to":{"kind":"thread"},"text":"Hello"}`,
		`{"id":"00000000-0000-0000-0000-000000000004","type":"send_message","to":{"kind":"run_channel"},"text":"{{trigger.channel}} {{trigger.time}} {{workflow.name}}"}`,
	)
	want := []string{"steps[0].text: invalid", "steps[1].to.variable: invalid", "steps[2].to.kind: invalid"}
	if !slices.Equal(got, want) {
		t.Errorf("problems %q, want %q", got, want)
	}

	// The steps that came after the schedule refuse what needs somebody or a message the same way: whoever started the
	// run choosing a button, adding them to a channel, comparing them, and reacting to the message of the trigger.
	member, channel := id(7).String(), id(8).String()
	_, got = read(t, true, trigger,
		ask(1, `,"key":"k","to":{"kind":"run_channel"},"text":"Approve?","buttons":[{"label":"Yes"}],"choosers":{"kind":"starter"}`),
		adding(2, `,"member":{"kind":"variable","variable":"trigger.member"},"channel":{"kind":"channel","conversationId":"`+channel+`"}`),
		condition(3, `{"variable":"trigger.member","operator":"is","memberId":"`+member+`"}`),
		reaction(4, `,"emoji":"👀"`),
		// What a step before provides does: who chose a button.
		adding(5, `,"member":{"kind":"variable","variable":"steps.k.member"},"channel":{"kind":"run_channel"}`),
	)
	want = []string{
		"steps[0].choosers.kind: invalid",
		"steps[1].member.variable: invalid",
		"steps[2].conditions[0].variable: invalid",
		"steps[3].type: invalid",
	}
	if !slices.Equal(got, want) {
		t.Errorf("the later steps: problems %q, want %q", got, want)
	}
}

// What is stored is what was checked: the weekdays each once and Monday first, and each repetition with its field.
func TestAScheduleIsStoredAsChecked(t *testing.T) {
	made, problems := read(t, false, `{"kind":"schedule","repeat":"weekly","time":" 09:00 ","weekdays":["friday","monday","friday"]}`)
	if problems != nil {
		t.Fatalf("problems %q", problems)
	}
	trigger, steps, err := made.stored()
	if err != nil {
		t.Fatal(err)
	}
	var stored map[string]any
	if err := json.Unmarshal(trigger, &stored); err != nil {
		t.Fatal(err)
	}
	if stored["time"] != "09:00" || stored["repeat"] != "weekly" || len(stored["weekdays"].([]any)) != 2 ||
		stored["weekdays"].([]any)[0] != "monday" || stored["weekdays"].([]any)[1] != "friday" {
		t.Errorf("stored trigger = %s", trigger)
	}
	again, err := readStored(trigger, steps)
	if err != nil || again.trigger.kind != triggerSchedule || !slices.Equal(again.trigger.schedule.days, []openapi.Weekday{openapi.Monday, openapi.Friday}) {
		t.Errorf("read back = %+v, %v", again.trigger, err)
	}
	// A draft keeps the field of its repetition, empty.
	for raw, field := range map[string]string{
		`{"kind":"schedule","repeat":"once","time":""}`:   "date",
		`{"kind":"schedule","repeat":"weekly","time":""}`: "weekdays",
	} {
		made, _ := read(t, false, raw)
		trigger, _, err := made.stored()
		if err != nil {
			t.Fatal(err)
		}
		var stored map[string]any
		if err := json.Unmarshal(trigger, &stored); err != nil {
			t.Fatal(err)
		}
		if _, ok := stored[field]; !ok {
			t.Errorf("%s stores %s without %s", raw, trigger, field)
		}
	}
}
