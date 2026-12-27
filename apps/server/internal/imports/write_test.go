package imports

import (
	"bytes"
	"fmt"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/slack"
	"github.com/u-nik/nacho-chat/apps/server/internal/slack/slacktest"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

func memory() (stats runtime.MemStats) {
	runtime.GC()
	runtime.ReadMemStats(&stats)
	return stats
}

// An archive of a kilobyte has messages that become hundreds, and the worker that makes them works for every Space at
// once: what they take stays within what a batch counts them as.
func TestWhatAMessageTakesInMemory(t *testing.T) {
	const mib = 1 << 20
	member := uuid.New()
	people := &directory{people: map[string]*person{}, aliases: map[string]string{}, most: maxPeople}
	people.add(&person{id: "U1", name: strings.Repeat("\U0001d518", validate.MaxNameLength), member: &member}, nil)
	var others strings.Builder
	for i := range 60 {
		id := fmt.Sprintf("U2%d", i)
		people.add(&person{id: id, name: "x", member: &member}, nil)
		others.WriteString("<@" + id + ">")
	}
	run := &writer{people: people, channels: map[string]channelRow{}}

	line := strings.Repeat("some words ", 90_000)
	for name, text := range map[string]string{
		// The first fifty get a token, everybody else their name.
		"names in a quote":  "&gt; " + others.String() + strings.Repeat("<@U1>", 99_000),
		"tokens in a quote": "&gt; " + strings.Repeat("<@U1>", 99_000),
		"names":             others.String() + strings.Repeat("<@U1>", 99_000),
		"names in code":     "```" + strings.Repeat("<@U1>", 99_000) + "```",
		"a long quote":      "&gt; " + line,
		"many quotes":       strings.Repeat("&gt; "+line[:20_000]+`\n`, 40),
		"a long text":       line,
		"long code":         "```" + line + "```",
	} {
		content := `[{"type": "message", "user": "U1", "ts": "1700000000.000100", "text": "` + text + `"}]`
		packed := slacktest.Pack(t, map[string]string{"users.json": "[]", "channels.json": "[]", "loud/2023-11-14.json": content})
		archive, err := slack.Open(bytes.NewReader(packed), int64(len(packed)), slack.DefaultLimits)
		if err != nil {
			t.Fatal(err)
		}
		day, err := archive.Messages(archive.Days(slack.Channel{Folder: "loud"})[0], time.Now())
		if err != nil || len(day.Entries) != 1 {
			t.Fatalf("%s: %d entries (%v), want one within the limits", name, len(day.Entries), err)
		}
		message := day.Entries[0].Message()
		before := memory()
		drafts, _ := run.drafts(channelRow{SourceID: "C1"}, message)
		after := memory()
		// All that was needed on the way counts: what is only there for a moment is there all the same.
		if taken := (after.TotalAlloc - before.TotalAlloc) / mib; taken > 150 {
			t.Errorf("%s: a message of %d MiB in %d parts takes %d MiB on its way", name, message.Size()/mib, len(drafts), taken)
		}
		if taken := int64(after.HeapAlloc) - int64(before.HeapAlloc); taken > int64(2*message.Size()+mib) || taken > 3*maxBody {
			t.Errorf("%s: a message of %d MiB in %d parts takes %d MiB", name, message.Size()/mib, len(drafts), taken/mib)
		}
		runtime.KeepAlive(message)
		runtime.KeepAlive(drafts)
	}
}
