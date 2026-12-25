package workflows

import (
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
)

// The text of a step holds placeholders (docs/specification.md 3.25): {{name}} stands for the variable of that
// name, and \{{ writes two braces as text. A run fills them with what its trigger provided.

// varType is what kind of thing a variable holds; it decides how a text shows it.
type varType string

const (
	// typeMember is inserted as a mention and so notifies the person.
	typeMember varType = "member"
	// typeChannel is inserted as a reference to the channel.
	typeChannel varType = "channel"
	// typeTime is written as date and time in the time zone of the workflow.
	typeTime varType = "time"
	// typeText is inserted as text: whatever it holds, it mentions nobody.
	typeText varType = "text"

	// The message of a trigger, as a run keeps it: by its ID, never its text (docs/specification.md 3.25). Before a
	// step's text is filled, the engine reads the text of the message and its link (resolve), which are texts then;
	// render takes neither as it is stored. typeMessage is the message itself, whose thread a reply goes into.
	typeMessage     varType = "message"
	typeMessageText varType = "message_text"
	typeMessageLink varType = "message_link"
)

// value is what a variable holds in a run, as the run stores it: the ID of a member, a channel or a message, a time
// as RFC 3339, or a text. A member or a channel a call of a webhook left out is empty, and a text shows nothing for
// it.
type value struct {
	Type  varType `json:"type"`
	Value string  `json:"value"`
}

// timeLayout is how a text shows a time: date, time and the name of the zone.
const timeLayout = "2006-01-02 15:04 MST"

// part is a piece of the text of a step: text as it stands, or the placeholder of a variable.
type part struct {
	text        string
	placeholder bool
}

// parts splits the text of a step. A placeholder is whatever stands between {{ and the next }} on one line, without
// the space around it; braces that never close stay text.
func parts(text string) []part {
	var found []part
	var plain strings.Builder
	flush := func() {
		if plain.Len() > 0 {
			found = append(found, part{text: plain.String()})
			plain.Reset()
		}
	}
	for len(text) > 0 {
		if strings.HasPrefix(text, `\{{`) {
			plain.WriteString("{{")
			text = text[3:]
			continue
		}
		if strings.HasPrefix(text, "{{") {
			if end := strings.Index(text[2:], "}}"); end >= 0 && !strings.ContainsAny(text[2:2+end], "{}\n") {
				flush()
				found = append(found, part{text: strings.TrimSpace(text[2 : 2+end]), placeholder: true})
				text = text[2+end+2:]
				continue
			}
		}
		plain.WriteByte(text[0])
		text = text[1:]
	}
	flush()
	return found
}

// placeholders returns the names of the variables a text asks for, each once, in the order they first appear.
func placeholders(text string) []string {
	var names []string
	for _, piece := range parts(text) {
		if piece.placeholder && !slices.Contains(names, piece.text) {
			names = append(names, piece.text)
		}
	}
	return names
}

// render fills the placeholders of a text with the values of a run and returns the text of the message. Mentions
// count only where the step itself wrote them and where a member or a channel is inserted: every token that lies in
// a text value, or reaches into one, gets a backslash behind its first character. The server then reads no mention
// in it, for notifications, counters and an edit alike. The web client unescapes it with the rest of the Markdown
// and may still show it as a mention or a reference, which notifies nobody (docs/specification.md 9). Where there
// is no text to send it says why: invalid for one that asks for a variable the run does not have, or has in a form
// nobody reads, the message of a trigger that was not resolved among them, and limit_exceeded for one that is longer
// than a message may be.
func render(text string, values map[string]value, zone *time.Location) (string, openapi.WorkflowRunFailure) {
	var out strings.Builder
	// foreign are the ranges of the result that came from text values.
	var foreign [][2]int
	for _, piece := range parts(text) {
		// More bytes than four per character a message may hold: too long however it goes on.
		if out.Len() > utf8.UTFMax*chat.MaxMessageLength {
			return "", openapi.WorkflowRunFailureLimitExceeded
		}
		if !piece.placeholder {
			out.WriteString(piece.text)
			continue
		}
		held, ok := values[piece.text]
		if !ok {
			return "", openapi.WorkflowRunFailureInvalid
		}
		switch {
		case (held.Type == typeMember || held.Type == typeChannel) && held.Value == "":
		case held.Type == typeMember:
			out.WriteString("<@" + held.Value + ">")
		case held.Type == typeChannel:
			out.WriteString("<#" + held.Value + ">")
		case held.Type == typeTime:
			at, err := time.Parse(time.RFC3339Nano, held.Value)
			if err != nil {
				return "", openapi.WorkflowRunFailureInvalid
			}
			out.WriteString(at.In(zone).Format(timeLayout))
		case held.Type == typeText:
			start := out.Len()
			out.WriteString(held.Value)
			foreign = append(foreign, [2]int{start, out.Len()})
		default:
			return "", openapi.WorkflowRunFailureInvalid
		}
	}
	filled := out.String()
	// Escaping only lengthens it.
	if utf8.RuneCountInString(filled) > chat.MaxMessageLength {
		return "", openapi.WorkflowRunFailureLimitExceeded
	}
	if len(foreign) == 0 {
		return filled, ""
	}
	var escaped strings.Builder
	copied := 0
	for _, token := range chat.Tokens(filled) {
		from, to := token[0], token[1]
		if slices.ContainsFunc(foreign, func(span [2]int) bool { return from < span[1] && span[0] < to }) {
			escaped.WriteString(filled[copied : from+1])
			escaped.WriteByte('\\')
			copied = from + 1
		}
	}
	escaped.WriteString(filled[copied:])
	return escaped.String(), ""
}

// renderData fills the placeholders of a field of the call of a web request step: a member and a channel as their
// ID, a time in RFC 3339 and a text as it is. Nobody reads mentions in what goes out, so nothing is escaped. What goes
// beyond MaxWebRequestTextLength characters is cut while it is written, so that a field that repeats a long text builds
// no more than it keeps; the placeholders after the cut are still checked. It reports false where render says invalid.
func renderData(text string, values map[string]value) (string, bool) {
	var out strings.Builder
	room := MaxWebRequestTextLength
	write := func(part string) {
		if room == 0 {
			return
		}
		if n := utf8.RuneCountInString(part); n <= room {
			out.WriteString(part)
			room -= n
			return
		}
		out.WriteString(cut(part, room))
		room = 0
	}
	for _, piece := range parts(text) {
		if !piece.placeholder {
			write(piece.text)
			continue
		}
		held, ok := values[piece.text]
		if !ok {
			return "", false
		}
		switch held.Type {
		case typeTime:
			at, err := time.Parse(time.RFC3339Nano, held.Value)
			if err != nil {
				return "", false
			}
			write(at.UTC().Format(time.RFC3339))
		case typeMember, typeChannel, typeText:
			write(held.Value)
		default:
			// The message of a trigger that was not resolved: its ID is nothing to send.
			return "", false
		}
	}
	return out.String(), true
}

// cut returns at most limit characters of a text.
func cut(text string, limit int) string {
	if utf8.RuneCountInString(text) <= limit {
		return text
	}
	return string([]rune(text)[:limit])
}
