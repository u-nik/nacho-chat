package chat

import (
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail"
)

// What a notification and the e-mail about unread messages say. Like the answers of commands, these are
// among the few texts the server writes itself (internal/locale): a service worker and a mail program show
// them where no client of ours runs.

// maxNotificationBody is how much of a message a notification shows, in characters.
const maxNotificationBody = 200

// unknownName stands where a text refers to somebody or something the reader cannot be told the name of.
const unknownName = "…"

// notificationTitle says who wrote where: author, the channel if there is one (place, with its #), and
// the space, since an account hears from several.
func notificationTitle(language string, reply bool, author, place, space string) string {
	texts := locale.In(language)
	switch {
	case reply && place != "":
		return texts.Say("notifications.title.channelThread", "author", author, "place", place, "space", space)
	case reply:
		return texts.Say("notifications.title.thread", "author", author, "space", space)
	case place != "":
		return texts.Say("notifications.title.channel", "author", author, "place", place, "space", space)
	}
	return texts.Say("notifications.title.message", "author", author, "space", space)
}

// reminderTitle marks the title of a notification as a reminder of a message the reader saved.
func reminderTitle(language, title string) string {
	return locale.In(language).Say("notifications.title.reminder", "title", title)
}

// keywordTitle adds the keyword that a message was notified for to the title of its notification.
func keywordTitle(language, title, keyword string) string {
	return locale.In(language).Say("notifications.title.keyword", "title", title, "keyword", keyword)
}

// priorityTitle puts the priority of a message (docs/specification.md 3.7) at the beginning of the title of its
// notification, ahead of everything else it says. A message without one, or with one this release does not know, keeps
// its title.
func priorityTitle(language, title string, priority *openapi.MessagePriority) string {
	if priority == nil {
		return title
	}
	switch *priority {
	case openapi.Important:
		return locale.In(language).Say("notifications.title.important", "title", title)
	case openapi.Urgent:
		return locale.In(language).Say("notifications.title.urgent", "title", title)
	}
	return title
}

// notificationBody turns a message into the text of its notification: names in place of the ids of
// mentions, :name: in place of an emoji of the space, on one line, cut to a length. Markup stays as it was typed. channels are the names of the
// channels the reader may know. A message without text shows the names of its files. One that forwards another says so
// where it has no comment, and one that deletes itself says that and nothing else.
func notificationBody(language string, message openapi.Message, channels map[uuid.UUID]string) string {
	if message.Forwarded != nil && message.Body == "" {
		author := message.Forwarded.AuthorName
		message = said(message)
		message.Forwarded, message.Author.Name = nil, author
		return forwardedLine(language, author, notificationBody(language, message, channels))
	}
	if message.SelfDeleting != nil {
		return locale.In(language).Say("notifications.selfDeleting")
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
		text = locale.In(language).Say("notifications.files", "count", len(files), "names", strings.Join(files, ", "))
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
	texts := locale.In(language)
	line := texts.Say("notifications.forwarded.plain")
	switch {
	case author != "" && text != "":
		line = texts.Say("notifications.forwarded.authorText", "author", author, "text", text)
	case author != "":
		line = texts.Say("notifications.forwarded.author", "author", author)
	case text != "":
		line = texts.Say("notifications.forwarded.text", "text", text)
	}
	return cut(line)
}

// callText is what the notification about a call says: that it rings while it runs, or that somebody shares their
// screen if it began with one, and that it has ended once it has.
func callText(language string, call *openapi.Call) string {
	texts := locale.In(language)
	ended := call != nil && call.EndedAt != nil
	if call != nil && call.StartedWith != nil && *call.StartedWith == openapi.Screen {
		if ended {
			return texts.Say("notifications.call.screenEnded")
		}
		return texts.Say("notifications.call.screen")
	}
	if ended {
		return texts.Say("notifications.call.ended")
	}
	return texts.Say("notifications.call.rings")
}

// digestLine is one line of the e-mail about unread messages: a conversation, why its messages concern
// the reader, and how many there are. place is the name of a channel with its #, or the others of a direct
// message.
type digestLine struct {
	place string
	kind  string
	count int64
}

func (l digestLine) text(language string) string {
	texts := locale.In(language)
	switch l.kind {
	case noteMention:
		return texts.Say("digest.lines.mention", "place", l.place, "count", l.count)
	case noteThread:
		return texts.Say("digest.lines.thread", "place", l.place, "count", l.count)
	case noteKeyword:
		return texts.Say("digest.lines.keyword", "place", l.place, "count", l.count)
	case noteReminder:
		return texts.Say("digest.lines.reminder", "place", l.place, "count", l.count)
	}
	return texts.Say("digest.lines.message", "place", l.place, "count", l.count)
}

// digestLetter is the e-mail about what a member has not read in a space. It counts and says where; what
// was written stays in the application, behind the sign-in. more says that there are conversations the
// lines leave out.
func digestLetter(language, space, link string, lines []digestLine, more bool) mail.Letter {
	texts := locale.In(language)
	list := make([]string, 0, len(lines)+1)
	reminders, keywords := 0, false
	for _, line := range lines {
		list = append(list, line.text(language))
		if line.kind == noteReminder {
			reminders++
		}
		keywords = keywords || line.kind == noteKeyword
	}
	if more {
		list = append(list, texts.Say("digest.lines.more"))
	}
	subject := texts.Say("digest.subject", "space", space)
	var why string
	// A reminder comes whether or not the member has read the message or muted its conversation: an e-mail that has
	// nothing else gives another reason, and one that has both gives both.
	switch {
	case reminders == len(lines) && reminders > 0 && !more:
		subject = texts.Say("digest.reminderSubject", "space", space)
		why = texts.Say("digest.why.reminders")
	case reminders > 0 && keywords:
		why = texts.Say("digest.why.unreadRemindersAndKeywords")
	case reminders > 0:
		why = texts.Say("digest.why.unreadAndReminders")
	case keywords:
		why = texts.Say("digest.why.unreadAndKeywords")
	default:
		why = texts.Say("digest.why.unread")
	}
	return mail.Letter{
		Language:   texts.Language(),
		Subject:    subject,
		Greeting:   texts.Say("letters.greeting"),
		Paragraphs: []string{texts.Say("digest.text", "space", space)},
		List:       list,
		Action:     &mail.Action{Label: texts.Say("letters.toSpace"), URL: link},
		Notes:      []string{texts.Say("digest.notHere"), why},
	}
}

// ownPlace names the conversation a person has with nobody but themselves (openOwnChat) as the web client does.
func ownPlace(language, name string) string {
	return locale.In(language).Say("digest.place.own", "name", name)
}

// directPlace names a direct message by the others in it.
func directPlace(language string, others []string) string {
	const shown = 3
	if len(others) == 0 {
		return locale.In(language).Say("digest.place.nobody")
	}
	if len(others) > shown {
		return locale.In(language).Say("digest.place.more", "names", strings.Join(others[:shown], ", "), "count", len(others)-shown)
	}
	return strings.Join(others, ", ")
}
