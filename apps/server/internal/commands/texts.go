package commands

import (
	"strconv"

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
