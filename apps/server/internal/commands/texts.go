package commands

import (
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
)

// What a command answers to the person who ran it. Like the e-mails, these are the few texts the server
// writes itself (internal/locale): a command of a space will answer from outside the client one day, so its
// built-in ones answer the same way.

// whoText lists the members of a conversation; more says how many are left out.
func whoText(language, names string, more int) string {
	if more > 0 {
		return locale.In(language).Say("commands.answers.whoAndMore", "names", names, "count", more)
	}
	return locale.In(language).Say("commands.answers.who", "names", names)
}

// pausedText says until when notifications are paused, on the clocks of the account, which it names: the server does
// not know those of the browser.
func pausedText(language string, until time.Time, zone *time.Location) string {
	texts := locale.In(language)
	return texts.Say("commands.answers.paused", "until", texts.Moment(until.In(zone)), "zone", zone.String())
}

// resumedText says that the person is notified again; anyway: although it is outside their working hours.
func resumedText(language string, anyway bool) string {
	if anyway {
		return locale.In(language).Say("commands.answers.resumedAnyway")
	}
	return locale.In(language).Say("commands.answers.resumed")
}
