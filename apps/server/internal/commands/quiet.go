package commands

import (
	"context"
	"strings"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/quiet"
)

// pauses are the pauses /pause offers, those of the account menu (docs/specification.md 3.14): the texts that say what
// somebody types for each and what it means.
var pauses = []struct {
	choice openapi.PauseChoice
	value  string
	label  string
}{
	{openapi.PauseHalfHour, "commands.choices.halfHour.value", "commands.choices.halfHour.label"},
	{openapi.PauseHour, "commands.choices.hour.value", "commands.choices.hour.label"},
	{openapi.PauseTwoHours, "commands.choices.twoHours.value", "commands.choices.twoHours.label"},
	{openapi.PauseTomorrow, "commands.choices.tomorrow.value", "commands.choices.tomorrow.label"},
	{openapi.PauseMonday, "commands.choices.monday.value", "commands.choices.monday.label"},
}

// readPause reads what follows /pause: one of the pauses, in any language, or a time of day, which counts for the next
// time the clocks of the account show it.
func readPause(args string, now time.Time, timeZone string) (openapi.AccountUpdate, error) {
	if args == "" {
		return openapi.AccountUpdate{}, invalidText(apierror.FieldRequired)
	}
	typed := strings.ToLower(args)
	for _, pause := range pauses {
		for _, language := range locale.Languages {
			if typed == locale.In(language).Say(pause.value) {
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
