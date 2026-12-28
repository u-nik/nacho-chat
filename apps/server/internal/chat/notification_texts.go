package chat

import (
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail"
)

// What a notification and the e-mail about unread messages say. Like the answers of commands, these are
// among the few texts the server writes itself: a service worker and a mail program show them where no
// client of ours runs. German in the informal form the product uses throughout.

// maxNotificationBody is how much of a message a notification shows, in characters.
const maxNotificationBody = 200

// unknownName stands where a text refers to somebody or something the reader cannot be told the name of.
const unknownName = "…"

// notificationTitle says who wrote where: author, the channel if there is one (place, with its #), and
// the space, since an account hears from several.
func notificationTitle(language string, reply bool, author, place, space string) string {
	german := language == locale.German
	switch {
	case reply && place != "" && german:
		return fmt.Sprintf("%s im Thread in %s (%s)", author, place, space)
	case reply && place != "":
		return fmt.Sprintf("%s in a thread in %s (%s)", author, place, space)
	case reply && german:
		return fmt.Sprintf("%s im Thread (%s)", author, space)
	case reply:
		return fmt.Sprintf("%s in a thread (%s)", author, space)
	case place != "":
		return fmt.Sprintf("%s in %s (%s)", author, place, space)
	}
	return fmt.Sprintf("%s (%s)", author, space)
}

// reminderTitle marks the title of a notification as a reminder of a message the reader saved.
func reminderTitle(language, title string) string {
	if language == locale.German {
		return "Erinnerung: " + title
	}
	return "Reminder: " + title
}

// notificationBody turns a message into the text of its notification: names in place of the ids of
// mentions, :name: in place of an emoji of the space, on one line, cut to a length. Markup stays as it was typed. channels are the names of the
// channels the reader may know. A message without text shows the names of its files. One that forwards another says so
// where it has no comment.
func notificationBody(language string, message openapi.Message, channels map[uuid.UUID]string) string {
	if message.Forwarded != nil && message.Body == "" {
		author := message.Forwarded.AuthorName
		message = said(message)
		message.Forwarded, message.Author.Name = nil, author
		return forwardedLine(language, author, notificationBody(language, message, channels))
	}
	names := make(map[string]string, len(message.Mentions))
	for _, member := range message.Mentions {
		names[member.Id.String()] = member.Name
	}
	text := memberToken.ReplaceAllStringFunc(message.Body, func(token string) string {
		if name := names[token[2:len(token)-1]]; name != "" {
			return "@" + name
		}
		return "@" + unknownName
	})
	handles := make(map[string]string, len(message.GroupMentions))
	for _, group := range message.GroupMentions {
		handles[group.Id.String()] = group.Handle
	}
	text = groupToken.ReplaceAllStringFunc(text, func(token string) string {
		if handle := handles[token[3:len(token)-1]]; handle != "" {
			return "@" + handle
		}
		return "@" + unknownName
	})
	text = channelToken.ReplaceAllStringFunc(text, func(token string) string {
		if id, err := uuid.Parse(token[2 : len(token)-1]); err == nil && channels[id] != "" {
			return "#" + channels[id]
		}
		return "#" + unknownName
	})
	text = everyoneToken.ReplaceAllStringFunc(text, func(token string) string {
		return "@" + token[2:len(token)-1]
	})
	if message.CustomEmoji != nil {
		text = withEmojiNames(text, *message.CustomEmoji)
	}
	text = strings.Join(strings.Fields(text), " ")
	if message.Kind == openapi.Action && text != "" {
		// "/me waves" reads as a sentence about its author.
		text = message.Author.Name + " " + text
	}
	if message.Kind == openapi.CallEntry {
		// The entry of a call has no text: it says what it is.
		text = callText(language, message.Call)
	}
	if text == "" && len(message.Attachments) > 0 {
		files := make([]string, 0, len(message.Attachments))
		for _, file := range message.Attachments {
			files = append(files, file.Name)
		}
		switch {
		case language == locale.German && len(files) == 1:
			text = "Datei: " + files[0]
		case language == locale.German:
			text = "Dateien: " + strings.Join(files, ", ")
		case len(files) == 1:
			text = "File: " + files[0]
		default:
			text = "Files: " + strings.Join(files, ", ")
		}
	}
	return cut(text)
}

func cut(text string) string {
	if utf8.RuneCountInString(text) > maxNotificationBody {
		return string([]rune(text)[:maxNotificationBody-1]) + "…"
	}
	return text
}

// forwardedLine is what the notification about a message says that forwards another one without a comment: who wrote that
// one, and what. An account that is deleted has no name, and an original that is deleted no text.
func forwardedLine(language, author, text string) string {
	line := "Forwarded"
	if language == locale.German {
		line = "Weitergeleitet"
	}
	if author != "" {
		if language == locale.German {
			line += " von " + author
		} else {
			line += " from " + author
		}
	}
	if text != "" {
		line += ": " + text
	}
	return cut(line)
}

// callText is what the notification about a call says: that it rings while it runs, and that it has ended once it
// has.
func callText(language string, call *openapi.Call) string {
	german := language == locale.German
	switch {
	case call != nil && call.EndedAt != nil && german:
		return "Anruf beendet"
	case call != nil && call.EndedAt != nil:
		return "Call ended"
	case german:
		return "Ruft an …"
	}
	return "Calling …"
}

// digestLine is one line of the e-mail about unread messages: a conversation, why its messages concern
// the reader, and how many there are. place is the name of a channel with its #, or the others of a direct
// message.
type digestLine struct {
	place string
	kind  string
	count int64
}

func counted(count int64, one, many string) string {
	if count == 1 {
		return one
	}
	return strconv.FormatInt(count, 10) + " " + many
}

func (l digestLine) text(language string) string {
	german := language == locale.German
	var what string
	switch {
	case l.kind == noteMention && german:
		what = counted(l.count, "1 Erwähnung", "Erwähnungen")
	case l.kind == noteMention:
		what = counted(l.count, "1 mention", "mentions")
	case l.kind == noteThread && german:
		what = counted(l.count, "1 Antwort in einem Thread", "Antworten in Threads")
	case l.kind == noteThread:
		what = counted(l.count, "1 reply in a thread", "replies in threads")
	case l.kind == noteKeyword && german:
		what = counted(l.count, "1 Nachricht mit einem Schlüsselwort", "Nachrichten mit Schlüsselwörtern")
	case l.kind == noteKeyword:
		what = counted(l.count, "1 message with a keyword", "messages with keywords")
	case l.kind == noteReminder && german:
		what = counted(l.count, "1 Erinnerung", "Erinnerungen")
	case l.kind == noteReminder:
		what = counted(l.count, "1 reminder", "reminders")
	case german:
		what = counted(l.count, "1 Nachricht", "Nachrichten")
	default:
		what = counted(l.count, "1 message", "messages")
	}
	return l.place + ": " + what
}

// digestLetter is the e-mail about what a member has not read in a space. It counts and says where; what
// was written stays in the application, behind the sign-in. more says that there are conversations the
// lines leave out.
func digestLetter(language, space, link string, lines []digestLine, more bool) mail.Letter {
	list := make([]string, 0, len(lines)+1)
	reminders, keywords := 0, false
	for _, line := range lines {
		list = append(list, line.text(language))
		if line.kind == noteReminder {
			reminders++
		}
		keywords = keywords || line.kind == noteKeyword
	}
	// A reminder comes whether or not the member has read the message or muted its conversation: an e-mail that has
	// nothing else gives another reason, and one that has both gives both.
	onlyReminders := reminders == len(lines) && reminders > 0 && !more
	if language == locale.German {
		if more {
			list = append(list, "und weitere")
		}
		subject := "Ungelesenes im Space „%s“"
		reason := "Du bekommst diese E-Mail, weil du etwas 15 Minuten lang nicht gelesen hast und in der Zeit nicht bei Nacho warst. In deinem Profil stellst du ein, ob du solche E-Mails bekommst. Worüber dich eine einzelne Konversation benachrichtigt, legst du an der Glocke in ihrer Kopfzeile fest oder mit /mute und /unmute."
		if onlyReminders {
			subject = "Erinnerung im Space „%s“"
			reason = "Du bekommst diese E-Mail, weil du an eine gespeicherte Nachricht erinnert werden wolltest und nach der Zeit 15 Minuten lang nicht bei Nacho warst. In deinem Profil stellst du ein, ob du solche E-Mails bekommst. Deine Erinnerungen änderst du unter „Gespeichert“."
		} else if reminders > 0 {
			reason += " Erinnerungen hast du dir selbst gestellt: Du änderst sie unter „Gespeichert“."
		}
		if keywords {
			reason += " Deine Schlüsselwörter änderst du unter „Benachrichtigungen“ im Menü des Space."
		}
		return mail.Letter{
			Language:   locale.German,
			Subject:    fmt.Sprintf(subject, space),
			Greeting:   "Hallo,",
			Paragraphs: []string{fmt.Sprintf("im Space „%s“ wartet seit einer Weile etwas auf dich:", space)},
			List:       list,
			Action:     &mail.Action{Label: "Zum Space", URL: link},
			Notes: []string{
				"Was geschrieben wurde, steht nicht in dieser E-Mail: Du liest es nach der Anmeldung.",
				reason,
			},
		}
	}
	if more {
		list = append(list, "and more")
	}
	subject := "Unread in the space “%s”"
	reason := "You get this e-mail because you have not read something for 15 minutes and were not on Nacho in that time. In your profile you choose whether you get such e-mails. What a single conversation notifies you about you choose at the bell in its header, or with /mute and /unmute."
	if onlyReminders {
		subject = "Reminder in the space “%s”"
		reason = "You get this e-mail because you wanted to be reminded of a saved message and were not on Nacho for 15 minutes after that time. In your profile you choose whether you get such e-mails. You change your reminders under “Saved”."
	} else if reminders > 0 {
		reason += " You set the reminders yourself: you change them under “Saved”."
	}
	if keywords {
		reason += " You change your keywords under “Notifications” in the menu of the space."
	}
	return mail.Letter{
		Language:   locale.English,
		Subject:    fmt.Sprintf(subject, space),
		Greeting:   "Hello,",
		Paragraphs: []string{fmt.Sprintf("something has been waiting for you in the space “%s” for a while:", space)},
		List:       list,
		Action:     &mail.Action{Label: "To the space", URL: link},
		Notes: []string{
			"What was written is not in this e-mail: you read it after signing in.",
			reason,
		},
	}
}

// ownPlace names the conversation a person has with nobody but themselves (openOwnChat) as the web client does.
func ownPlace(language, name string) string {
	if language == locale.German {
		return name + " (du)"
	}
	return name + " (you)"
}

// directPlace names a direct message by the others in it.
func directPlace(language string, others []string) string {
	const shown = 3
	if len(others) == 0 {
		if language == locale.German {
			return "Direktnachricht"
		}
		return "Direct message"
	}
	if len(others) > shown {
		rest := len(others) - shown
		if language == locale.German {
			return strings.Join(others[:shown], ", ") + " und " + strconv.Itoa(rest) + " weitere"
		}
		return strings.Join(others[:shown], ", ") + " and " + strconv.Itoa(rest) + " more"
	}
	return strings.Join(others, ", ")
}
