package slack

import (
	"cmp"
	"fmt"
	"math"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/racetest"
	"github.com/u-nik/nacho-chat/apps/server/internal/slack/slacktest"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// hostile returns entries of up to a megabyte, each of as many parts as an entry may have: what is small in a file and
// large in memory.
func hostile() map[string]string {
	fill := func(unit string, parts int) string {
		return strings.TrimSuffix(strings.Repeat(unit, min(DefaultLimits.Parts/parts, DefaultLimits.Message/len(unit))-50), ",")
	}
	rich := func(parts string) string {
		return `"text": "x", "blocks": [{"type": "rich_text", "elements": [` + parts + `]}]`
	}
	line := func(parts string) string {
		return rich(`{"type": "rich_text_section", "elements": [` + parts + `]}`)
	}
	return map[string]string{
		"mentions":          `"text": "` + fill("<@U1>", 1) + `"`,
		"lines":             `"text": "` + fill(`a\n`, 1) + `"`,
		"code":              `"text": "` + fill("`a`b", 2) + `"`,
		"blocks of code":    `"text": "` + fill("```a```", 6) + `"`,
		"empty blocks":      rich(fill(`{},`, 2)),
		"mentions in lines": line(fill(`{"type":"user","user_id":"U1"},`, 4)),
		"words in lines":    line(fill(`{"type":"text","text":"a"},`, 3)),
		"empty reactions":   `"text": "x", "reactions": [` + fill(`{},`, 2) + `]`,
		"reactions":         `"text": "x", "reactions": [{"name": "tada", "users": [` + fill(`"U1",`, 1) + `]}]`,
		"files":             `"text": "x", "files": [` + fill(`{},`, 2) + `]`,
		"items":             rich(`{"type": "rich_text_list", "style": "ordered", "indent": 8, "elements": [{"type": "rich_text_section", "elements": [{"type": "text", "text": "` + fill(`a\r`, 1) + `"}]}]}`),
		"lines in a link":   `"text": "<https://example.com/` + strings.Repeat("x", 500_000) + `|` + strings.Repeat(`a\r`, 90_000) + `>"`,
		"title with a link": `"text": "x", "attachments": [{"title": "` + strings.Repeat(`a\n`, 90_000) + `", "title_link": "https://example.com/` + strings.Repeat("x", 500_000) + `"}]`,
		"attachments":       `"text": "x", "attachments": [` + fill(`{"text":"a"},`, 3) + `]`,
	}
}

// dayOf packs a file with that many entries, each with what fields says.
func dayOf(t *testing.T, entries int, fields string) (*Archive, File, int) {
	t.Helper()
	all := make([]string, entries)
	for i := range all {
		all[i] = fmt.Sprintf(`{"type": "message", "user": "U1", "ts": "17000%05d.000100", %s}`, i, fields)
	}
	content := "[" + strings.Join(all, ",\n") + "]"
	archive := open(t, slacktest.Pack(t, map[string]string{"users.json": "[]", "channels.json": "[]", "general/2023-11-14.json": content}), DefaultLimits)
	return archive, archive.days["general"][0], len(content)
}

func memory() (stats runtime.MemStats) {
	runtime.GC()
	runtime.ReadMemStats(&stats)
	return stats
}

// An archive of a few kilobytes unpacks to entries that would take a hundred times their size in memory, and the worker
// that reads them works for every Space at once. So a file holds no more than its text, and what an entry becomes is
// there for one at a time.
func TestWhatAnArchiveTakesInMemory(t *testing.T) {
	racetest.SkipCostly(t)
	const mib, entries = 1 << 20, 2
	for name, fields := range hostile() {
		archive, file, size := dayOf(t, entries, fields)
		before := memory()
		day, err := archive.Messages(file, time.Now())
		read := memory()
		if err != nil || day.Unreadable != 0 || len(day.Entries)+day.LeftOut != entries {
			t.Fatalf("%s: %d messages, %d left out, %d unreadable (%v), want entries within the limits", name, len(day.Entries), day.LeftOut, day.Unreadable, err)
		}
		if held := int64(read.HeapAlloc) - int64(before.HeapAlloc); held > int64(size)*5/4+mib {
			t.Errorf("%s: a file of %d KiB holds %d KiB", name, size>>10, held>>10)
		}
		if len(day.Entries) == 0 {
			continue
		}
		message := day.Entries[0].Message()
		if held := int64(memory().HeapAlloc) - int64(read.HeapAlloc); held > 32*mib {
			t.Errorf("%s: a message of %d KiB holds %d MiB", name, size/entries>>10, held/mib)
		}
		runtime.KeepAlive(message)
		runtime.KeepAlive(day)
	}
}

// What is larger than it may be, in bytes or in parts, is passed over before it takes any room.
func TestAnEntryAboveTheLimitsTakesNoMemory(t *testing.T) {
	racetest.SkipCostly(t)
	const mib = 1 << 20
	full := func(unit string) string { return strings.TrimSuffix(strings.Repeat(unit, (mib-1<<10)/len(unit)), ",") }
	for name, c := range map[string]struct {
		entries int
		fields  string
	}{
		"mentions":       {16, `"text": "` + full("<@U1>") + `"`},
		"empty elements": {16, `"text": "x", "blocks": [{"type": "rich_text", "elements": [` + full("{},") + `]}]`},
		"a single entry": {1, `"text": "` + strings.Repeat("word ", 16*mib/5) + `"`},
	} {
		archive, file, size := dayOf(t, c.entries, c.fields)
		before := memory()
		day, err := archive.Messages(file, time.Now())
		if err != nil || day.Unreadable != c.entries || len(day.Entries) != 0 {
			t.Errorf("%s: %d messages, %d unreadable (%v)", name, len(day.Entries), day.Unreadable, err)
		}
		if taken := memory().TotalAlloc - before.TotalAlloc; taken > 8*mib {
			t.Errorf("%s: reading a file of %d MiB takes %d MiB", name, size/mib, taken/mib)
		}
	}
}

// Whoever collects messages to write them goes by their size: it has room for all a message can become.
func TestTheSizeOfAMessageCoversWhatItBecomes(t *testing.T) {
	racetest.SkipCostly(t)
	longest := strings.Repeat("\U0001d518", validate.MaxNameLength)
	fields := hostile()
	fields["people it names itself"] = `"text": "` + strings.Repeat("<@U1|"+strings.Repeat("*", 100)+"> ", 1000) + `"`
	fields["marks that need an escape"] = `"text": "` + strings.Repeat("a* [b] _c ", 1000) + `"`
	for name, fields := range fields {
		archive, file, _ := dayOf(t, 1, fields)
		day, err := archive.Messages(file, time.Now())
		if err != nil {
			t.Fatal(err)
		}
		for _, message := range messagesOf(day) {
			for _, shown := range []string{longest, ""} {
				text := message.Text.Render(math.MaxInt, func(m Mention) (string, string) { return "", cmp.Or(shown, m.Name, m.ID) })
				if message.Size() < len(text) {
					t.Errorf("%s: a message of %d bytes says it has %d", name, len(text), message.Size())
				}
			}
			reactions := 0
			for _, reaction := range message.Reactions {
				reactions += len(reaction.By)
			}
			if message.Size() < 16*reactions {
				t.Errorf("%s: a message with %d reactions says it has %d bytes", name, reactions, message.Size())
			}
		}
	}
}
