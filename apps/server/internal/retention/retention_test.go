package retention

import (
	"testing"
	"time"
)

var now = time.Date(2027, time.March, 5, 12, 0, 0, 123456789, time.UTC)

func days(n int32) *int32 {
	if n == 0 {
		return nil
	}
	return &n
}

func at(offset time.Duration) *time.Time {
	moment := now.Add(offset)
	return &moment
}

func number(days *int32) int32 {
	if days == nil {
		return 0
	}
	return *days
}

func TestAPeriodIsBetweenOneDayAndTenYears(t *testing.T) {
	for n, want := range map[int32]bool{-1: false, 1: true, 3650: true, 3651: false} {
		if got := Valid(&n); got != want {
			t.Errorf("%d days: valid %t, want %t", n, got, want)
		}
	}
	if zero := int32(0); Valid(&zero) {
		t.Error("0 days are a period")
	}
	if !Valid(nil) {
		t.Error("forever is no period")
	}
}

// What deletes sooner waits for a week, whatever else is on its way; everything else applies at once.
func TestOnlyAPeriodThatDeletesSoonerWaits(t *testing.T) {
	waiting := Period{Days: days(30), Before: days(90), From: at(time.Hour)}
	passed := Period{Days: days(30), Before: days(90), From: at(-time.Hour)}
	for name, test := range map[string]struct {
		before  Period
		set     int32
		changed bool
		// inEffect applies right after the change, waits says whether another period comes a week later.
		inEffect int32
		waits    bool
	}{
		"a first one":                          {Period{}, 90, true, 0, true},
		"forever, as before":                   {Period{}, 0, false, 0, false},
		"a shorter one":                        {Period{Days: days(90)}, 30, true, 90, true},
		"a longer one":                         {Period{Days: days(90)}, 365, true, 365, false},
		"no longer any":                        {Period{Days: days(90)}, 0, true, 0, false},
		"the same":                             {Period{Days: days(90)}, 90, false, 90, false},
		"the one that waits, once more":        {waiting, 30, false, 90, true},
		"the one that waits is taken back":     {waiting, 90, true, 90, false},
		"another one instead":                  {waiting, 60, true, 90, true},
		"a shorter one instead":                {waiting, 7, true, 90, true},
		"a longer one instead":                 {waiting, 365, true, 365, false},
		"a shorter one behind one that passed": {passed, 7, true, 30, true},
		"the one that passed, once more":       {passed, 30, false, 30, false},
		"the one before the one that passed":   {passed, 90, true, 90, false},
	} {
		got, changed := test.before.Set(days(test.set), now)
		if changed != test.changed || number(got.InEffect(now)) != test.inEffect || got.Pending(now) != test.waits || number(got.Days) != test.set {
			t.Errorf("%s: %+v (changed %t) with %d in effect, pending %t", name, got, changed, number(got.InEffect(now)), got.Pending(now))
		}
		if !changed || !test.waits {
			continue
		}
		if from := *got.From; !from.Equal(now.Add(Notice).Truncate(time.Microsecond)) {
			t.Errorf("%s: applies from %s, want seven days from now as the database keeps it", name, from)
		}
		if n := number(got.InEffect(*got.From)); n != test.set {
			t.Errorf("%s: %d days in effect once it applies, want %d", name, n, test.set)
		}
	}
}

// The period of a channel stands for itself, and its return to the space waits like any other change that deletes
// sooner.
func TestAChannelLeavesAndReturnsToThePeriodOfItsSpace(t *testing.T) {
	ninety := Period{Days: days(90)}
	soon := Period{Days: days(30), Before: days(90), From: at(24 * time.Hour)}
	own := func(n int32) Exception { return Exception{Own: true, Days: days(n)} }
	// Set to follow the space again an hour ago, from this own period.
	returning := func(n int32) Exception { return Exception{BeforeOwn: true, Before: days(n), From: at(time.Hour)} }
	for name, test := range map[string]struct {
		before   Exception
		space    Period
		own      bool
		set      int32
		changed  bool
		inEffect int32
		waits    bool
	}{
		"longer than the space":                          {Exception{}, ninety, true, 365, true, 365, false},
		"forever":                                        {Exception{}, ninety, true, 0, true, 0, false},
		"shorter than the space":                         {Exception{}, ninety, true, 30, true, 90, true},
		"as long as the space, but its own":              {Exception{}, ninety, true, 90, true, 90, false},
		"still the one of the space":                     {Exception{}, ninety, false, 0, false, 90, false},
		"back to a shorter one of the space":             {own(365), ninety, false, 0, true, 365, true},
		"back to a longer one of the space":              {own(30), ninety, false, 0, true, 90, false},
		"back to a space that keeps everything":          {own(30), Period{}, false, 0, true, 0, false},
		"back to one that is about to be shorter":        {own(60), soon, false, 0, true, 60, true},
		"back to one that is about to be as long":        {own(30), soon, false, 0, true, 90, false},
		"a shorter one that waits is taken back":         {Exception{Own: true, Days: days(7), Before: days(90), From: at(time.Hour)}, ninety, false, 0, true, 90, false},
		"the return that waits is taken back":            {returning(365), ninety, true, 365, true, 365, false},
		"the return from forever is taken back":          {returning(0), ninety, true, 0, true, 0, false},
		"the return that waits, once more":               {returning(365), ninety, false, 0, false, 365, true},
		"a shorter one is taken back, the space's waits": {Exception{Own: true, Days: days(7), Before: days(90), From: at(time.Hour)}, soon, false, 0, true, 90, false},
		"a shorter one than its own is taken back":       {Exception{Own: true, Days: days(7), BeforeOwn: true, Before: days(60), From: at(time.Hour)}, ninety, true, 60, true, 60, false},
		"taken back into a space that got shorter":       {Exception{Own: true, Days: days(7), Before: days(90), From: at(time.Hour)}, Period{Days: days(30)}, false, 0, true, 90, true},
		"from its own that waits, to the space ahead":    {Exception{Own: true, Days: days(7), BeforeOwn: true, Before: days(60), From: at(time.Hour)}, soon, false, 0, true, 60, true},
		"its own before the one of the space gets less":  {Exception{}, soon, true, 90, true, 90, false},
	} {
		got, changed := test.before.Set(test.own, days(test.set), test.space, now)
		if changed != test.changed || number(got.InEffect(test.space, now)) != test.inEffect || got.Pending(now) != test.waits || got.Own != test.own {
			t.Errorf("%s: %+v (changed %t) with %d in effect, pending %t", name, got, changed, number(got.InEffect(test.space, now)), got.Pending(now))
		}
	}
	// While a change of its own waits, what the space does meanwhile does not reach the channel.
	back, _ := own(365).Set(false, nil, ninety, now)
	if got := back.InEffect(Period{Days: days(7)}, now.Add(time.Hour)); number(got) != 365 {
		t.Errorf("%d days in effect while the return waits, want 365", number(got))
	}
	if got := back.InEffect(Period{Days: days(7)}, now.Add(Notice+time.Hour)); number(got) != 7 {
		t.Errorf("%d days in effect after the return, want those of the space", number(got))
	}
}

// Whose the period in effect is stays known through every change that waits: whoever takes them back finds what was there.
func TestAChannelRemembersWhoseItsPeriodWas(t *testing.T) {
	ninety := Period{Days: days(90)}
	for name, test := range map[string]struct {
		before Exception
		own    bool
	}{
		"the one of the space":     {Exception{}, false},
		"one of its own":           {Exception{Own: true, Days: days(90)}, true},
		"one of its own that came": {Exception{Own: true, Days: days(90), Before: nil, From: at(-time.Hour)}, true},
	} {
		first, _ := test.before.Set(true, days(30), ninety, now)
		second, _ := first.Set(true, days(7), ninety, now.Add(time.Hour))
		for _, waiting := range []Exception{first, second} {
			if waiting.BeforeOwn != test.own || number(waiting.Before) != 90 || waiting.From == nil {
				t.Errorf("%s: %+v waits, want what was before with own %t", name, waiting, test.own)
			}
		}
	}
}
