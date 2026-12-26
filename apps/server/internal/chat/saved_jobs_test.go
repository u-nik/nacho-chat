package chat

import (
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/quiet"
)

func TestAReminderComesAMomentAfterAQuietTime(t *testing.T) {
	now := time.Date(2027, 6, 7, 9, 0, 0, 0, time.UTC)
	at := func(ahead time.Duration) *time.Time {
		moment := now.Add(ahead)
		return &moment
	}
	for name, test := range map[string]struct {
		rules quiet.Rules
		wait  time.Duration
		ended *time.Time
	}{
		"never quiet":                            {quiet.Rules{}, 0, nil},
		"during a pause":                         {quiet.Rules{PausedUntil: at(time.Hour)}, time.Hour + AfterQuiet, nil},
		"at its very end":                        {quiet.Rules{PausedUntil: at(0)}, AfterQuiet, at(0)},
		"half a second later":                    {quiet.Rules{PausedUntil: at(-500 * time.Millisecond)}, AfterQuiet - 500*time.Millisecond, at(-500 * time.Millisecond)},
		"a moment later":                         {quiet.Rules{PausedUntil: at(-AfterQuiet)}, 0, at(-AfterQuiet)},
		"just ended by hand":                     {quiet.Rules{EndedAt: at(0)}, 0, at(0)},
		"ended by hand, on a clock that is fast": {quiet.Rules{EndedAt: at(time.Second)}, 0, at(time.Second)},
		"ended by itself, long after by hand":    {quiet.Rules{EndedAt: at(-time.Hour), PausedUntil: at(-time.Second)}, AfterQuiet - time.Second, at(-time.Second)},
	} {
		t.Run(name, func(t *testing.T) {
			wait, ended := afterQuiet(test.rules, "UTC", now)
			if wait != test.wait || (ended == nil) != (test.ended == nil) || ended != nil && !ended.Equal(*test.ended) {
				t.Errorf("waits %s, ended at %v; want %s and %v", wait, ended, test.wait, test.ended)
			}
		})
	}
}
