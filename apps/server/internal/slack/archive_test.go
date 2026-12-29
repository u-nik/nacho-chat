package slack

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"math"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/racetest"
	"github.com/u-nik/nacho-chat/apps/server/internal/slack/slacktest"
)

func open(t *testing.T, archive []byte, limits Limits) *Archive {
	t.Helper()
	opened, err := Open(bytes.NewReader(archive), int64(len(archive)), limits)
	if err != nil {
		t.Fatal(err)
	}
	return opened
}

func channelsOf(t *testing.T, archive *Archive) ([]Channel, int) {
	t.Helper()
	var channels []Channel
	unreadable, err := archive.Channels(func(channel Channel) error {
		channels = append(channels, channel)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return channels, unreadable
}

func messagesOf(day Day) []Message {
	messages := make([]Message, len(day.Entries))
	for i := range day.Entries {
		messages[i] = day.Entries[i].Message()
	}
	return messages
}

func TestAnExportIsRead(t *testing.T) {
	archive := open(t, slacktest.Pack(t, slacktest.Files(t)), DefaultLimits)

	var people []Person
	unreadable, err := archive.People(func(person Person) error {
		people = append(people, person)
		return nil
	})
	if err != nil || unreadable != 2 {
		t.Fatalf("%d people cannot be read (%v), want 2", unreadable, err)
	}
	if len(people) != 6 || people[0].Name != "anna" || people[0].Email != "anna@example.com" || people[1].Name != "Ben Bold" {
		t.Errorf("people are %+v", people)
	}
	if bot := people[5]; !bot.Bot || bot.Email != "" || !slices.Equal(bot.Aliases, []string{"A0DEPLOY", "B0DEPLOY"}) {
		t.Errorf("the bot is %+v", bot)
	}

	channels, unreadable := channelsOf(t, archive)
	if unreadable != 1 || len(channels) != 3 {
		t.Fatalf("%d channels, %d unreadable", len(channels), unreadable)
	}
	general := channels[0]
	if general.Topic != "All of us 👋" || general.Purpose != "Talk about the work (https://example.com)" || len(general.Pins) != 2 || !channels[1].Archived {
		t.Errorf("channels are %+v", channels)
	}
	if others, err := archive.Others(); err != nil || others != 1 {
		t.Errorf("%d private channels (%v), want 1", others, err)
	}
	// Whoever reads a file has it scanned first, those that are only counted as well.
	var lists []string
	for _, file := range archive.Lists() {
		lists = append(lists, file.file.Name)
	}
	if want := []string{"users.json", "channels.json", "groups.json"}; !slices.Equal(lists, want) {
		t.Errorf("lists are %v, want %v", lists, want)
	}

	days := archive.Days(general)
	if len(days) != 3 || days[0].Day != "2021-03-04" || len(archive.Days(channels[2])) != 0 {
		t.Fatalf("days are %+v", days)
	}
	first, err := archive.Messages(days[0], time.Now())
	if err != nil || len(first.Entries) != 10 || first.LeftOut != 1 || first.Unreadable != 3 {
		t.Fatalf("the first day has %d messages, %d left out, %d unreadable (%v)", len(first.Entries), first.LeftOut, first.Unreadable, err)
	}
	messages := messagesOf(first)
	thread, broadcast, edited, action, files := messages[1], messages[3], messages[4], messages[5], messages[6]
	if thread.Thread != 0 || !slices.Equal(thread.Reactions[0].By, []string{"U0ANNA", "U0DORA"}) || thread.Reactions[0].Emoji != "👍" || thread.WorkspaceEmoji != 1 {
		t.Errorf("the beginning of the thread is %+v", thread)
	}
	if broadcast.Thread != thread.At || !broadcast.Broadcast || broadcast.ThreadAuthor != "U0CARLA" {
		t.Errorf("the reply to the channel is %+v", broadcast)
	}
	if !edited.Edited || edited.EditedAt.Unix() != 1614850400 || !action.Action {
		t.Errorf("the edited message is %+v, the action %+v", edited, action)
	}
	if text := files.Text.Render(math.MaxInt, resolved); text != "📎 recipe.pdf (1 MB)" || files.Files != 1 {
		t.Errorf("the message with a file says %q", text)
	}
	for i, id := range map[int]string{7: "B0DEPLOY", 8: "U0DEPLOY", 9: "U0GUEST"} {
		if author := messages[i].Author; author.ID != id || author.Bot != (i < 9) || author.Name == "" {
			t.Errorf("message %d is by %+v, want %s", i, author, id)
		}
	}
	// What a file is counted by is that of its messages.
	for i, entry := range first.Entries {
		if m := messages[i]; entry.At != m.At || entry.Author != m.Author || entry.Files != m.Files || entry.WorkspaceEmoji != m.WorkspaceEmoji || entry.Gone != m.Gone {
			t.Errorf("entry %d is %+v, its message %+v", i, entry, m)
		}
	}
	// An edit from the future cannot be true, and the message stays as it is.
	early, err := archive.Messages(days[0], edited.EditedAt.Add(-time.Second))
	if err != nil {
		t.Fatal(err)
	}
	if message := messagesOf(early)[4]; message.At != edited.At || message.Edited {
		t.Errorf("before it was edited, the message is %+v", message)
	}

	second, err := archive.Messages(days[1], time.Now())
	if err != nil || len(second.Entries) != 2 || second.Entries[0].At > second.Entries[1].At {
		t.Errorf("the second day is %+v (%v)", second, err)
	}
	broken, err := archive.Messages(days[2], time.Now())
	if err != nil || len(broken.Entries) != 1 || broken.Unreadable != 1 {
		t.Errorf("the file that breaks off is %+v (%v)", broken, err)
	}
	early, err = archive.Messages(days[1], time.Unix(1614936550, 0))
	if err != nil || len(early.Entries) != 1 || early.Unreadable != 1 {
		t.Errorf("a message from the future counts as %+v (%v)", early, err)
	}
}

// The name of a channel is that of its folder. One that no database takes is left out like any broken entry, and a
// program that packed the export again may have written an umlaut in two parts.
func TestNamesOfChannels(t *testing.T) {
	archive := open(t, slacktest.Pack(t, map[string]string{
		"users.json": `[]`,
		"channels.json": `[{"id": "C1", "name": "b\u00fcro"}, {"id": "C2", "name": "gen\u0000eral"}, {"id": "C3", "name": "bu\u0308ro"},
			{"id": "C4", "name": "` + strings.Repeat("x", maxFolder+1) + `"}]`,
		"bu\u0308ro/2024-01-01.json": `[{"type": "message", "user": "U1", "ts": "1704100000.000100", "text": "hello"}]`,
	}), DefaultLimits)
	channels, unreadable := channelsOf(t, archive)
	if len(channels) != 1 || unreadable != 3 {
		t.Fatalf("%d channels, %d unreadable, want 1 and 3", len(channels), unreadable)
	}
	if days := archive.Days(channels[0]); len(days) != 1 {
		t.Errorf("%d days of the channel with an umlaut, want 1", len(days))
	}
}

func TestAnExportInAFolder(t *testing.T) {
	files := map[string]string{"__MACOSX/export/channels.json": "x", "../../general/2021-03-04.json": "[]", "/etc/2021-03-04.json": "[]"}
	for name, content := range slacktest.Files(t) {
		files["My export Mar 4 2021/"+name] = content
	}
	archive := open(t, slacktest.Pack(t, files), DefaultLimits)
	if channels, _ := channelsOf(t, archive); len(channels) != 3 || len(archive.Days(channels[0])) != 3 {
		t.Errorf("%d channels", len(channels))
	}
}

func TestWhatIsNoExport(t *testing.T) {
	complete := slacktest.Pack(t, slacktest.Files(t))
	for name, archive := range map[string][]byte{
		"empty":       {},
		"text":        []byte(strings.Repeat("not a ZIP ", 100)),
		"cut off":     complete[:len(complete)/2],
		"other ZIP":   slacktest.Pack(t, map[string]string{"notes.txt": "hello"}),
		"no people":   slacktest.Pack(t, map[string]string{"channels.json": "[]"}),
		"end missing": complete[:len(complete)-30],
	} {
		if _, err := Open(bytes.NewReader(archive), int64(len(archive)), DefaultLimits); !errors.Is(err, ErrNoExport) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestLimitsOfAnArchive(t *testing.T) {
	files := slacktest.Files(t)
	files["general/2021-03-07.json"] = "[" + strings.Repeat(" ", 10<<20) + "]"
	archive := slacktest.Pack(t, files)
	if len(archive) > 1<<20 {
		t.Fatalf("the archive has %d bytes", len(archive))
	}
	with := func(change func(*Limits)) Limits {
		limits := DefaultLimits
		change(&limits)
		return limits
	}
	for name, limits := range map[string]Limits{
		"unpacked":  with(func(l *Limits) { l.Unpacked = 5 << 20 }),
		"entries":   with(func(l *Limits) { l.Entries = 4 }),
		"directory": with(func(l *Limits) { l.Directory = 64 }),
	} {
		_, err := Open(bytes.NewReader(archive), int64(len(archive)), limits)
		if !errors.Is(err, ErrTooLarge) {
			t.Errorf("%s: %v", name, err)
		}
	}

	// One file above the limit is passed over, and so is one with more or larger entries than it may have.
	opened := open(t, archive, with(func(l *Limits) { l.File, l.People = 5<<20, 5<<20 }))
	days := opened.days["general"]
	if day, err := opened.Messages(days[3], time.Now()); err != nil || day.Unreadable != 1 || len(day.Entries) != 0 {
		t.Errorf("a file that is too large counts as %+v (%v)", day, err)
	}
	opened = open(t, archive, with(func(l *Limits) { l.Messages = 3 }))
	if day, err := opened.Messages(days[0], time.Now()); err != nil || day.Unreadable != 1 || len(day.Entries) != 2 {
		t.Errorf("a file with too many entries counts as %+v (%v)", day, err)
	}
	opened = open(t, archive, with(func(l *Limits) { l.Message = 200 }))
	if day, err := opened.Messages(days[1], time.Now()); err != nil || day.Unreadable != 1 || len(day.Entries) != 1 {
		t.Errorf("an entry that is too large counts as %+v (%v)", day, err)
	}
	opened = open(t, archive, with(func(l *Limits) { l.Parts = 12 }))
	if day, err := opened.Messages(days[1], time.Now()); err != nil || day.Unreadable != 1 || len(day.Entries) != 1 {
		t.Errorf("an entry of too many parts counts as %+v (%v)", day, err)
	}
	opened = open(t, archive, with(func(l *Limits) { l.Pins = 1 }))
	if channels, _ := channelsOf(t, opened); len(channels[0].Pins) != 1 {
		t.Errorf("the channel keeps %d pins, want the newest", len(channels[0].Pins))
	}
}

func TestAFileThatIsLargerThanItSays(t *testing.T) {
	files := slacktest.Files(t)
	archive := open(t, slacktest.Pack(t, files), DefaultLimits)
	file := archive.days["general"][0]
	file.file.UncompressedSize64 = 100
	day, err := archive.Messages(file, time.Now())
	if err != nil || day.Unreadable == 0 {
		t.Errorf("the file counts as %+v (%v)", day, err)
	}
}

type failing struct {
	io.ReaderAt
	fails bool
}

var errStorage = errors.New("connection refused")

func (f *failing) ReadAt(p []byte, off int64) (int, error) {
	if f.fails {
		return 0, errStorage
	}
	return f.ReaderAt.ReadAt(p, off)
}

func TestAStorageThatFailsIsNoBrokenArchive(t *testing.T) {
	packed := slacktest.Pack(t, slacktest.Files(t))
	from := &failing{ReaderAt: bytes.NewReader(packed)}
	archive, err := Open(from, int64(len(packed)), DefaultLimits)
	if err != nil {
		t.Fatal(err)
	}
	from.fails = true
	if _, err := archive.Messages(archive.days["general"][0], time.Now()); !errors.Is(err, errStorage) {
		t.Errorf("a day: %v", err)
	}
	if _, err := Open(from, int64(len(packed)), DefaultLimits); !errors.Is(err, errStorage) || errors.Is(err, ErrNoExport) {
		t.Errorf("the archive: %v", err)
	}
}

// breaking is a storage whose connection breaks off behind so many bytes of an answer.
type breaking struct {
	io.ReaderAt
	at  int64
	err error
}

func (c *breaking) ReadAt(p []byte, off int64) (int, error) {
	if off+int64(len(p)) <= c.at {
		return c.ReaderAt.ReadAt(p, off)
	}
	n, _ := c.ReaderAt.ReadAt(p[:max(c.at-off, 0)], off)
	return n, c.err
}

// A connection that breaks off says so with an error that wraps io.EOF. That is not the end of the file, wherever it
// happens: messages would be missing, and nobody would try again.
func TestAConnectionThatBreaksOffIsNotTheEndOfAFile(t *testing.T) {
	racetest.SkipCostly(t)
	entries := make([]string, 40)
	for i := range entries {
		entries[i] = fmt.Sprintf(`{"type": "message", "user": "U1", "ts": "17000000%02d.000100", "text": "%x"}`, i, sha256.Sum256([]byte{byte(i)}))
	}
	for _, method := range []uint16{zip.Store, zip.Deflate} {
		var packed bytes.Buffer
		writer := zip.NewWriter(&packed)
		for _, one := range [][2]string{{"general/2023-11-14.json", "[" + strings.Join(entries, ",") + "]"}, {"users.json", "[]"}, {"channels.json", "[]"}} {
			file, err := writer.CreateHeader(&zip.FileHeader{Name: one[0], Method: method})
			if err == nil {
				_, err = io.WriteString(file, one[1])
			}
			if err != nil {
				t.Fatal(err)
			}
		}
		if err := writer.Close(); err != nil {
			t.Fatal(err)
		}
		for name, broken := range map[string]error{
			"before the answer": fmt.Errorf("read part of object: %w", io.EOF),
			"in the answer":     fmt.Errorf("read part of object: %w", io.ErrUnexpectedEOF),
			"refused":           errStorage,
		} {
			from := &breaking{ReaderAt: bytes.NewReader(packed.Bytes()), at: math.MaxInt64, err: broken}
			archive, err := Open(from, int64(packed.Len()), DefaultLimits)
			if err != nil {
				t.Fatal(err)
			}
			failed := 0
			for from.at = range int64(packed.Len()) {
				day, err := archive.Messages(archive.days["general"][0], time.Now())
				storage := (*storageError)(nil)
				switch {
				case errors.As(err, &storage):
					failed++
				case err != nil || len(day.Entries) != len(entries) || day.Unreadable != 0:
					t.Fatalf("%s, method %d, behind %d bytes: %d messages, %d unreadable (%v)", name, method, from.at, len(day.Entries), day.Unreadable, err)
				}
			}
			if failed == 0 {
				t.Errorf("%s, method %d: the storage never failed", name, method)
			}
		}
	}
}

func TestTheBeginningOfAThreadThatIsGone(t *testing.T) {
	archive := open(t, slacktest.Pack(t, slacktest.Files(t)), DefaultLimits)
	day, err := archive.Messages(archive.days["ideas"][0], time.Now())
	if err != nil || len(day.Entries) != 4 || day.LeftOut != 1 {
		t.Fatalf("the day is %+v (%v)", day, err)
	}
	messages := messagesOf(day)
	if first, reply := messages[0], messages[1]; !first.Gone || len(first.Text) != 0 || reply.Thread != first.At || reply.Gone {
		t.Errorf("the deleted message is %+v, its reply %+v", first, reply)
	}
}
