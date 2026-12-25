package commands

import (
	"context"
	"strings"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/quiet"
)

// pauses are the pauses /pause offers, those of the account menu (docs/specification.md 3.14): what somebody types
// for each, by language, and what it means.
var pauses = []struct {
	choice openapi.PauseChoice
	value  map[string]string
	label  map[string]string
}{
	{openapi.PauseHalfHour, both("30m"), texts("30 Minuten", "30 minutes")},
	{openapi.PauseHour, both("1h"), texts("1 Stunde", "1 hour")},
	{openapi.PauseTwoHours, both("2h"), texts("2 Stunden", "2 hours")},
	{openapi.PauseTomorrow, texts("morgen", "tomorrow"), texts("Bis morgen, 9:00 Uhr", "Until tomorrow, 9:00")},
	{openapi.PauseMonday, texts("montag", "monday"), texts("Bis Montag, 9:00 Uhr", "Until Monday, 9:00")},
}

// readPause reads what follows /pause: one of the pauses, in any language, or a time of day, which counts for the next
// time the clocks of the account show it.
func readPause(args string, now time.Time, timeZone string) (openapi.AccountUpdate, error) {
	if args == "" {
		return openapi.AccountUpdate{}, invalidText(apierror.FieldRequired)
	}
	typed := strings.ToLower(args)
	for _, pause := range pauses {
		for _, value := range pause.value {
			if typed == value {
				return openapi.AccountUpdate{PauseFor: &pause.choice}, nil
			}
		}
	}
	if len(typed) == len("9:00") {
		// An hour of one digit.
		typed = "0" + typed
	}
	until, ok := quiet.NextClock(typed, now, timeZone)
	if !ok {
		return openapi.AccountUpdate{}, invalidText(apierror.FieldInvalid)
	}
	return openapi.AccountUpdate{PausedUntil: openapi.SetMoment(until)}, nil
}

func (c call) timeZone() string {
	if c.account.TimeZone == nil {
		return ""
	}
	return *c.account.TimeZone
}

// quietly changes the quiet times of the account the command runs for: like the other commands, it says what shall
// hold, on the version it has just read.
func (c call) quietly(ctx context.Context, s *Service, update openapi.AccountUpdate) (openapi.QuietTime, error) {
	etag := c.account.Etag
	account, err := s.accounts.Update(ctx, caller(c.actor), &etag, update)
	if err != nil {
		return openapi.QuietTime{}, asText(err)
	}
	return *account.QuietTime, nil
}

func reply(body string) openapi.CommandResult {
	return openapi.CommandResult{Reply: &openapi.CommandReply{Body: body, Mentions: []openapi.MemberRef{}}}
}

func runPause(ctx context.Context, s *Service, c call) (openapi.CommandResult, error) {
	update, err := readPause(c.args, s.now(), c.timeZone())
	if err != nil {
		return openapi.CommandResult{}, err
	}
	state, err := c.quietly(ctx, s, update)
	if err != nil {
		return openapi.CommandResult{}, err
	}
	if state.Until == nil {
		// A pause of no length: its end passed on the way.
		return reply(resumedText(c.language, false)), nil
	}
	return reply(pausedText(c.language, *state.Until, quiet.ZoneOf(c.timeZone()))), nil
}

// runResume ends the pause and, outside the working hours, asks to be notified anyway: whoever types it wants to be
// notified from now on.
func runResume(ctx context.Context, s *Service, c call) (openapi.CommandResult, error) {
	anyway := true
	state, err := c.quietly(ctx, s, openapi.AccountUpdate{PausedUntil: openapi.ClearMoment(), NotifyAnyway: &anyway})
	if err != nil {
		return openapi.CommandResult{}, err
	}
	return reply(resumedText(c.language, state.NotifyAnyway)), nil
}
