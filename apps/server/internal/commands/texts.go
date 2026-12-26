package commands

import (
	"strconv"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
)

// What a command answers to the person who ran it. Like the e-mails, these are the few texts the server
// writes itself: a command of a space will answer from outside the client one day, so its built-in ones
// answer the same way.

// whoText lists the members of a conversation; more says how many are left out.
func whoText(language, names string, more int) string {
	if language == locale.German {
		text := "In dieser Konversation: " + names
		if more > 0 {
			text += " und " + strconv.Itoa(more) + " weitere"
		}
		return text
	}
	text := "In this conversation: " + names
	if more > 0 {
		text += " and " + strconv.Itoa(more) + " more"
	}
	return text
}

func helpHint(language string) string {
	if language == locale.German {
		return "Ein Text, der mit einem Schrägstrich beginnen soll, beginnt mit zweien: `//so`."
	}
	return "A text that is meant to start with a slash starts with two: `//like this`."
}

// germanDays are the weekdays as an answer writes them, Sunday first; the standard library knows the English ones.
var germanDays = [...]string{"So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"}

const (
	germanClock  = "02.01., 15:04"
	englishClock = "Mon, 2 Jan, 15:04"
)

// pausedText says until when notifications are paused, on the clocks of the account, which it names: the server does
// not know those of the browser.
func pausedText(language string, until time.Time, zone *time.Location) string {
	local := until.In(zone)
	if language == locale.German {
		return "Benachrichtigungen sind pausiert bis " + germanDays[local.Weekday()] + ", " + local.Format(germanClock) + " (" + zone.String() + ")."
	}
	return "Notifications are paused until " + local.Format(englishClock) + " (" + zone.String() + ")."
}

// resumedText says that the person is notified again; anyway: although it is outside their working hours.
func resumedText(language string, anyway bool) string {
	if language == locale.German {
		if anyway {
			return "Du wirst wieder benachrichtigt, auch außerhalb deiner Arbeitszeiten, bis sie das nächste Mal beginnen."
		}
		return "Du wirst wieder benachrichtigt."
	}
	if anyway {
		return "You are notified again, also outside your working hours, until they begin the next time."
	}
	return "You are notified again."
}
