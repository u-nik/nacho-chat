package slack

import (
	"bytes"
	"cmp"
	"encoding/json"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"golang.org/x/text/unicode/norm"

	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Person is somebody the workspace lists, or a bot.
type Person struct {
	ID string
	// Name is what the workspace showed, empty if there is nothing to show.
	Name string
	// Email is the address, empty for a bot and for whoever has none.
	Email string
	Bot   bool
	// Aliases are the other names messages have for a bot: its application and the bot without its user.
	Aliases []string
}

// Pin is a message pinned in a channel.
type Pin struct {
	Message Timestamp
	At      time.Time
	By      string
}

// Channel is a public channel of the workspace.
type Channel struct {
	ID string
	// Folder is where its files lie: the name as the export has it.
	Folder   string
	Topic    string
	Purpose  string
	Archived bool
	Created  time.Time
	// Pins are the newest ones, at most Limits.Pins.
	Pins []Pin
}

// Timestamp is the time of a message, in microseconds since 1970. It is the ID of the message in its channel.
type Timestamp int64

// earliest is before Slack existed; nothing was said earlier.
var earliest = time.Date(2009, 1, 1, 0, 0, 0, 0, time.UTC)

// parseTimestamp reads "1700000000.000100".
func parseTimestamp(value string) (Timestamp, bool) {
	seconds, fraction, _ := strings.Cut(value, ".")
	if len(seconds) == 0 || len(seconds) > 10 || len(fraction) > 6 {
		return 0, false
	}
	for _, digit := range seconds + fraction {
		if digit < '0' || digit > '9' {
			return 0, false
		}
	}
	at, err := strconv.ParseInt(seconds+fraction+strings.Repeat("0", 6-len(fraction)), 10, 64)
	if err != nil || at < earliest.UnixMicro() {
		return 0, false
	}
	return Timestamp(at), true
}

// Time returns the moment.
func (t Timestamp) Time() time.Time {
	return time.UnixMicro(int64(t)).UTC()
}

func epoch(seconds float64) time.Time {
	if math.IsNaN(seconds) || seconds < float64(earliest.Unix()) || seconds > float64(math.MaxInt32) {
		return time.Time{}
	}
	return time.Unix(int64(seconds), 0).UTC()
}

// MaxID is how many characters an ID of Slack may have.
const MaxID = 64

// validID reports whether value looks like an ID of Slack: it becomes part of keys and is shown where a name is missing.
func validID(value string) bool {
	if value == "" || len(value) > MaxID {
		return false
	}
	for _, r := range value {
		if (r < '0' || r > '9') && (r < 'A' || r > 'Z') && (r < 'a' || r > 'z') && r != '_' && r != '-' {
			return false
		}
	}
	return true
}

// maxFolder is how many bytes the name of a channel may have: far more than the 80 characters Slack allows.
const maxFolder = 1024

// validFolder reports whether a channel can have this name, which is also that of its folder.
func validFolder(name string) bool {
	return name != "" && len(name) <= maxFolder && !strings.ContainsFunc(name, unicode.IsControl)
}

// folderKey is what a folder and the channel it belongs to have in common, whichever way a program that packed the export
// again writes an umlaut.
func folderKey(name string) string {
	return norm.NFC.String(name)
}

// shownName returns the first of names that has something to show, as long as the name of a member may be.
func shownName(names ...string) string {
	for _, name := range names {
		if name = cut(validate.Shown(name), validate.MaxNameLength); name != "" {
			return name
		}
	}
	return ""
}

// cut returns value without what is beyond length characters. The rest does not stay in memory with it.
func cut(value string, length int) string {
	return strings.Clone(first(value, length))
}

func first(value string, length int) string {
	count := 0
	for at := range value {
		if count == length {
			return strings.TrimSpace(value[:at])
		}
		count++
	}
	return value
}

// email returns the address as it is compared, or nothing if it is none.
func email(value string) string {
	var fields validate.Fields
	value = fields.Email("email", value)
	if fields.Err() != nil {
		return ""
	}
	// Whatever stood around it does not stay in memory with it.
	return strings.Clone(strings.ToLower(value))
}

type rawPerson struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	RealName string `json:"real_name"`
	IsBot    bool   `json:"is_bot"`
	Profile  struct {
		DisplayName string `json:"display_name"`
		RealName    string `json:"real_name"`
		Email       string `json:"email"`
		App         string `json:"api_app_id"`
		Bot         string `json:"bot_id"`
	} `json:"profile"`
}

// entryOf reads an entry of a list; ok is false for one that is no such thing.
func entryOf[T any](raw []byte) (entry T, ok bool) {
	err := json.Unmarshal(raw, &entry)
	return entry, err == nil
}

// slackbot is a bot, although the workspace lists it as a person.
const slackbot = "USLACKBOT"

// People hands everybody the workspace lists to take, and returns how many entries could not be read.
func (a *Archive) People(take func(Person) error) (int, error) {
	invalid := 0
	unreadable, err := a.each(File{file: a.users}, a.limits.Members, func(raw []byte) error {
		entry, ok := entryOf[rawPerson](raw)
		if !ok || !validID(entry.ID) {
			invalid++
			return nil
		}
		person := Person{
			ID: entry.ID, Bot: entry.IsBot || entry.ID == slackbot,
			Name: shownName(entry.Profile.DisplayName, entry.Profile.RealName, entry.RealName, entry.Name),
		}
		if !person.Bot {
			person.Email = email(entry.Profile.Email)
			return take(person)
		}
		for _, alias := range []string{entry.Profile.App, entry.Profile.Bot} {
			if validID(alias) {
				person.Aliases = append(person.Aliases, alias)
			}
		}
		return take(person)
	})
	return unreadable + invalid, err
}

type rawChannel struct {
	ID       string  `json:"id"`
	Name     string  `json:"name"`
	Created  float64 `json:"created"`
	Archived bool    `json:"is_archived"`
	Topic    struct {
		Value string `json:"value"`
	} `json:"topic"`
	Purpose struct {
		Value string `json:"value"`
	} `json:"purpose"`
	Pins []struct {
		ID      string  `json:"id"`
		Type    string  `json:"type"`
		Created float64 `json:"created"`
		User    string  `json:"user"`
	} `json:"pins"`
}

// maxAbout is how many characters of a topic or a purpose are kept, more than Slack allows.
const maxAbout = 1000

// Channels hands the public channels to take, in the order of the export, and returns how many entries could not be read.
func (a *Archive) Channels(take func(Channel) error) (int, error) {
	invalid := 0
	seen, folders := map[string]bool{}, map[string]bool{}
	unreadable, err := a.each(File{file: a.channels}, a.limits.Channels, func(raw []byte) error {
		entry, ok := entryOf[rawChannel](raw)
		// Two channels of one name would both have the files of that folder, however large they are together.
		if !ok || !validID(entry.ID) || !validFolder(entry.Name) || seen[entry.ID] || folders[folderKey(entry.Name)] {
			invalid++
			return nil
		}
		seen[entry.ID], folders[folderKey(entry.Name)] = true, true
		return take(Channel{
			ID: entry.ID, Folder: entry.Name, Archived: entry.Archived, Created: epoch(entry.Created),
			Topic: cut(plainText(entry.Topic.Value), maxAbout), Purpose: cut(plainText(entry.Purpose.Value), maxAbout),
			Pins: entry.pins(a.limits.Pins),
		})
	})
	return unreadable + invalid, err
}

// pins returns the newest messages that are pinned in the channel, at most as many as given.
func (c *rawChannel) pins(most int) []Pin {
	var pins []Pin
	for _, pin := range c.Pins {
		at, ok := parseTimestamp(pin.ID)
		// "C" is a message; files were pinned as well.
		if !ok || (pin.Type != "" && pin.Type != "C") {
			continue
		}
		if !validID(pin.User) {
			pin.User = ""
		}
		pins = append(pins, Pin{Message: at, At: epoch(pin.Created), By: pin.User})
	}
	slices.SortStableFunc(pins, func(a, b Pin) int { return b.At.Compare(a.At) })
	return slices.Clone(pins[:min(len(pins), most)])
}

// Others returns how many private channels and direct conversations the export has, which only that of a paid plan does.
func (a *Archive) Others() (int, error) {
	count := 0
	for _, file := range a.others {
		if _, err := a.each(File{file: file}, a.limits.Channels, func(raw []byte) error {
			if json.Valid(raw) {
				count++
			}
			return nil
		}); err != nil {
			return count, err
		}
	}
	return count, nil
}

// Author is who said something.
type Author struct {
	// ID names a person of the workspace, a bot or the application behind it.
	ID string
	// Name is what the message itself says about them, for whoever the workspace does not list.
	Name string
	Bot  bool
}

// Reaction is an emoji on a message.
type Reaction struct {
	Emoji string
	By    []string
}

// Message is what an import keeps of an entry.
type Message struct {
	At Timestamp
	// Thread is the message this one replies to, 0 for none.
	Thread Timestamp
	// Broadcast says that the reply was also sent to the channel.
	Broadcast bool
	// Action marks a message that says what its author does (/me).
	Action bool
	Author Author
	// ThreadAuthor is who began the thread, as far as the reply knows.
	ThreadAuthor string
	Edited       bool
	EditedAt     time.Time
	Text         Text
	Reactions    []Reaction
	// Files is how many files hung on the message, WorkspaceEmoji how many reactions had an emoji of the workspace.
	Files, WorkspaceEmoji int
	// Gone marks the beginning of a thread that is left out itself: only its place is known, for the replies.
	Gone bool
}

// Size returns about how many bytes the message takes on its way into a Space, at most: what it says, with a name for
// everybody it mentions, and its reactions. A few bytes of an export can become many, so whoever holds several messages
// goes by this and not by their number.
func (m *Message) Size() int {
	size := 0
	for _, piece := range m.Text {
		size += pieceSize + len(piece.Markdown)
		if piece.Mention != nil {
			size += maxFolder
		}
	}
	for _, reaction := range m.Reactions {
		size += len(reaction.By) * reactionSize
	}
	return size
}

const (
	// pieceSize and reactionSize are what a part of a text and a reaction take without their words.
	pieceSize, reactionSize = 64, 128
)

// Day is what one file of a channel holds.
type Day struct {
	// Entries are its messages in the order of their times.
	Entries []Entry
	// LeftOut are the entries that no person wrote (somebody joined, a topic changed), and those with nothing to show.
	LeftOut int
	// Unreadable are the entries nobody can read.
	Unreadable int
}

// Entry is a message as it stands in the export, with what a list of messages is counted by. What it says takes many
// times the memory of its text, and a file has thousands of them: so it is read only when somebody asks for it.
type Entry struct {
	At     Timestamp
	Author Author
	// Files, WorkspaceEmoji and Gone are those of the message.
	Files, WorkspaceEmoji int
	Gone                  bool

	raw []byte
	now time.Time
}

// Message reads the entry.
func (e *Entry) Message() Message {
	message, _ := messageOf(e.raw, e.now)
	return message
}

type rawMessage struct {
	Type       string `json:"type"`
	Subtype    string `json:"subtype"`
	Hidden     bool   `json:"hidden"`
	TS         string `json:"ts"`
	ThreadTS   string `json:"thread_ts"`
	User       string `json:"user"`
	ParentUser string `json:"parent_user_id"`
	Username   string `json:"username"`
	BotID      string `json:"bot_id"`
	AppID      string `json:"app_id"`
	BotProfile struct {
		AppID string `json:"app_id"`
		Name  string `json:"name"`
	} `json:"bot_profile"`
	UserProfile struct {
		DisplayName string `json:"display_name"`
		RealName    string `json:"real_name"`
		Name        string `json:"name"`
	} `json:"user_profile"`
	Text   string `json:"text"`
	Edited *struct {
		TS string `json:"ts"`
	} `json:"edited"`
	Reactions []struct {
		Name  string   `json:"name"`
		Users []string `json:"users"`
	} `json:"reactions"`
	Files       []rawFile       `json:"files"`
	File        *rawFile        `json:"file"`
	Blocks      json.RawMessage `json:"blocks"`
	Attachments json.RawMessage `json:"attachments"`
}

type rawFile struct {
	Name  string  `json:"name"`
	Title string  `json:"title"`
	Mode  string  `json:"mode"`
	Size  float64 `json:"size"`
}

// said are the kinds of entries somebody wrote. All others tell what happened in the channel.
var said = []string{
	"", "bot_message", "me_message", "thread_broadcast", "reply_broadcast", "file_share", "file_comment", "file_mention",
	"slackbot_response", "assistant_app_thread", "document_mention",
}

// verdict says what becomes of an entry.
type verdict int

const (
	// kept is a message.
	kept verdict = iota
	// leftOut is an entry that is no message, or shows nothing.
	leftOut
	// beginning is one of those that began a thread: its place is kept for the replies (Message.Gone).
	beginning
	// unreadable is one nobody can read.
	unreadable
)

// messageOf reads an entry of a file. One from after now cannot be true.
func messageOf(raw []byte, now time.Time) (Message, verdict) {
	entry, ok := entryOf[rawMessage](raw)
	if !ok {
		return Message{}, unreadable
	}
	nothing := func() (Message, verdict) {
		if at, ok := parseTimestamp(entry.TS); ok && entry.ThreadTS == entry.TS && !at.Time().After(now) {
			author, _ := entry.author()
			return Message{At: at, Author: author, Gone: true}, beginning
		}
		return Message{}, leftOut
	}
	if (entry.Type != "" && entry.Type != "message") || entry.Hidden || !slices.Contains(said, entry.Subtype) {
		return nothing()
	}
	message, ok := entry.read(now)
	switch {
	case !ok || message.At.Time().After(now):
		return Message{}, unreadable
	case len(message.Text) == 0:
		// Nothing is left to show: a file that is gone, or a message of buttons only.
		return nothing()
	}
	return message, kept
}

// Messages reads a file of a channel. Entries from after now count as unreadable. The file is held as the text it is,
// so it takes no more memory than its limit allows it to be large.
func (a *Archive) Messages(file File, now time.Time) (Day, error) {
	var day Day
	broken, err := a.each(file, a.limits.Messages, func(raw []byte) error {
		message, verdict := messageOf(raw, now)
		switch verdict {
		case unreadable:
			day.Unreadable++
			return nil
		case leftOut:
			day.LeftOut++
			return nil
		case beginning:
			day.LeftOut++
		}
		day.Entries = append(day.Entries, Entry{
			At: message.At, Author: message.Author, Files: message.Files, WorkspaceEmoji: message.WorkspaceEmoji, Gone: message.Gone,
			raw: bytes.Clone(raw), now: now,
		})
		return nil
	})
	day.Unreadable += broken
	if err != nil {
		return day, err
	}
	slices.SortStableFunc(day.Entries, func(a, b Entry) int { return cmp.Compare(a.At, b.At) })
	single := slices.CompactFunc(day.Entries, func(a, b Entry) bool { return a.At == b.At })
	day.Unreadable += len(day.Entries) - len(single)
	day.Entries = single
	return day, nil
}

// read returns the entry as a message; ok is false if nobody can tell when it was written or by whom, or if it is longer
// than any message can be.
func (m *rawMessage) read(now time.Time) (message Message, ok bool) {
	at, ok := parseTimestamp(m.TS)
	if !ok {
		return message, false
	}
	message = Message{
		At: at, Action: m.Subtype == "me_message",
		Broadcast: m.Subtype == "thread_broadcast" || m.Subtype == "reply_broadcast",
	}
	if message.Author, ok = m.author(); !ok {
		return message, false
	}
	if thread, ok := parseTimestamp(m.ThreadTS); ok && thread < at {
		message.Thread = thread
		if validID(m.ParentUser) {
			message.ThreadAuthor = m.ParentUser
		}
	}
	// A reply without its thread is a message of the channel.
	message.Broadcast = message.Broadcast && message.Thread != 0
	if m.Edited != nil {
		if edited, ok := parseTimestamp(m.Edited.TS); ok && edited > at && !edited.Time().After(now) {
			message.Edited, message.EditedAt = true, edited.Time()
		}
	}
	for _, reaction := range m.Reactions {
		emoji, ok := emojiNamed(reaction.Name)
		if !ok {
			message.WorkspaceEmoji++
			continue
		}
		by := slices.DeleteFunc(slices.Clone(reaction.Users), func(id string) bool { return !validID(id) })
		if len(by) > 0 {
			message.Reactions = append(message.Reactions, Reaction{Emoji: emoji, By: by})
		}
	}
	files := m.Files
	if len(files) == 0 && m.File != nil {
		files = []rawFile{*m.File}
	}
	blocks := m.blocks()
	for _, file := range files {
		name := shownName(file.Name, file.Title)
		// What is left of a deleted file, and of one the plan of the workspace hides, says nothing.
		if name == "" || file.Mode == "tombstone" || file.Mode == "hidden_by_limit" {
			continue
		}
		message.Files++
		line := span{text: "📎 " + name}
		if file.Size > 0 {
			line.text += " (" + fileSize(file.Size) + ")"
		}
		blocks = append(blocks, block{spans: []span{line}})
	}
	message.Text = write(blocks)
	return message, !message.Text.tooLong()
}

// author returns who wrote the entry. An application that posts for a person is that person; a bot is its user, its
// application or itself, whichever comes first.
func (m *rawMessage) author() (Author, bool) {
	name := shownName(m.UserProfile.DisplayName, m.UserProfile.RealName, m.UserProfile.Name)
	if validID(m.User) {
		if m.User == slackbot {
			return Author{ID: slackbot, Name: "Slackbot", Bot: true}, true
		}
		bot := m.BotProfile.Name != "" || m.Subtype == "bot_message"
		if name == "" && bot {
			name = shownName(m.BotProfile.Name, m.Username)
		}
		return Author{ID: m.User, Name: name, Bot: bot}, true
	}
	name = shownName(m.BotProfile.Name, m.Username, name)
	for _, id := range []string{m.AppID, m.BotProfile.AppID, m.BotID} {
		if validID(id) {
			return Author{ID: id, Name: name, Bot: true}, true
		}
	}
	return Author{}, false
}

// fileSize writes a size in whole units, which every language writes the same way.
func fileSize(size float64) string {
	for _, unit := range []struct {
		name string
		size float64
	}{{"GB", 1e9}, {"MB", 1e6}, {"KB", 1e3}} {
		if size >= unit.size {
			return strconv.FormatFloat(min(math.Round(size/unit.size), 1e6), 'f', 0, 64) + " " + unit.name
		}
	}
	return strconv.FormatFloat(size, 'f', 0, 64) + " B"
}
