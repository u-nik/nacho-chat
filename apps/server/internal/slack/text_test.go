package slack

import (
	"encoding/json"
	"fmt"
	"math"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/u-nik/nacho-chat/apps/server/internal/linkpreview"
	"github.com/u-nik/nacho-chat/apps/server/internal/racetest"
)

// resolved shows what a mention would become: a token for U1 and C1, and the name for everybody else.
func resolved(mention Mention) (token, name string) {
	switch mention.ID {
	case "U1":
		return "<@anna>", "Anna"
	case "C1":
		return "<#general>", "general"
	case "U2":
		return "", "Ben *Star*"
	}
	return "", mention.Name
}

func rendered(blocks []block) string {
	return write(blocks).Render(math.MaxInt, resolved)
}

func TestTheMarkupOfSlackBecomesMarkdown(t *testing.T) {
	for _, test := range []struct{ name, slack, want string }{
		{"plain", "Good morning", "Good morning"},
		{"lines", "one\ntwo\n\nthree", "one\ntwo\n\nthree"},
		{"bold", "a *bold* word", "a **bold** word"},
		{"italic", "an _italic_ word", "an *italic* word"},
		{"struck", "a ~struck~ word", "a ~~struck~~ word"},
		{"bold and italic", "*both _of them_*", "**both** ***of them***"},
		{"marks inside a word", "snake_case_name and 2*3*4", `snake_case_name and 2\*3\*4`},
		{"one mark alone", "5 * 3 = 15 and ~5 min", "5 * 3 = 15 and ~5 min"},
		{"marks across lines", "*not\nbold*", `\*not` + "\n" + `bold\*`},
		{"space in a mark", "* not bold *", `\* not bold \*`},
		{"code", "run `make *all*` now", "run `make *all*` now"},
		{"entities", "a &lt; b &amp;&amp; c &gt; d", "a < b && c > d"},
		{"an entity somebody typed", "&amp;copy; is a sign", `\&copy; is a sign`},
		{"block of code", "see:\n```func main() {\n\treturn &lt;-c\n}```\ndone", "see:\n```\nfunc main() {\n\treturn <-c\n}\n```\ndone"},
		{"backticks in code", "```a ` b```", "```\na ` b\n```"},
		{"quote", "&gt; said\n&gt; twice\nanswer", "> said\n> twice\n\nanswer"},
		{"quote to the end", "look\n&gt;&gt;&gt; one\ntwo", "look\n> one\n> two"},
		{"bullets", "todo:\n• one\n• two\ndone", "todo:\n- one\n- two\n\ndone"},
		{"no list", "- one\n1. two\n+ three", `\- one` + "\n" + `1\. two` + "\n" + `\+ three`},
		{"no heading", "# one\n### two\n#general", `\# one` + "\n" + `\### two` + "\n#general"},
		{"no table", "a | b\n--|--\n| 1 | 2 |\n|:-:|", "a | b\n" + `\--|--` + "\n| 1 | 2 |\n" + `\|:-:|`},
		{"no table below a space in code", "a | b\n` `--|--", "a | b\n " + `\--|--`},
		{"a link of dashes", "a | b\n<https://example.com|-->|--", "a | b\n[--](https://example.com)|--"},
		{"dashes", "one\n---\ntwo", "one\n---\ntwo"},
		{"no formula", "$$x$$ and *$*$y$$ for $5", `\$\$x\$\$ and **\$**\$y\$\$ for $5`},
		{"prices", "$5 or US$ 6 for *$7*", "$5 or US$ 6 for **$7**"},
		{"link", "see <https://example.com/a|the page>", "see [the page](https://example.com/a)"},
		{"link with its address", "see <https://example.com/a_b>", "see https://example.com/a_b"},
		{"link in front of a word", "<https://example.com>x", "[https://example.com](https://example.com)x"},
		{"link with brackets", "<https://example.com/a_(b)|x [y]>", `[x \[y\]](https://example.com/a_%28b%29)`},
		{"address", "<mailto:anna@example.com|anna@example.com>", "[anna@example.com](mailto:anna@example.com)"},
		{"no address of the web", "<javascript:alert(1)|click>", `\<javascript:alert(1)|click>`},
		{"person", "<@U1> and <@U2>", `<@anna> and @Ben \*Star\*`},
		{"person with a name", "<@U9|carla>", "@carla"},
		{"channel", "in <#C1|general> and <#C9|secret>", "in <#general> and #secret"},
		{"everybody", "<!channel> <!here> <!everyone>", "@channel @here @channel"},
		{"group", "<!subteam^S1|@devs> and <!subteam^S2>", "@devs and @S2"},
		{"date", "due <!date^1700000000^{date}|Nov 14>", "due Nov 14"},
		{"mention in code", "```<@U1> and <@U2>```", "```\n@Anna and @Ben *Star*\n```"},
		{"emoji", "nice :+1: :thumbsup::skin-tone-4: :party_parrot:", "nice 👍 👍🏽 :party_parrot:"},
		{"no emoji", "at 12:30:45", "at 12:30:45"},
		{"emoji in code", "`:+1:`", "`:+1:`"},
		{"a token of ours", "&lt;@018f0000-0000-7000-8000-000000000000&gt; &lt;:x&gt;", `<\@018f0000-0000-7000-8000-000000000000> <\:x>`},
		{"a link of ours", "[click](https://example.com)", `[click]\(https://example.com)`},
		{"HTML", "&lt;b&gt;no&lt;/b&gt;", `\<b>no</b>`},
		{"backslashes", `C:\temp\*x*`, `C:\temp\\**x**`},
		{"control characters", "a\x00b\u2028c", "ab\nc"},
		{"nothing", " \n ", ""},
		{"brackets of nothing", "<> <|x> <@> <", `<> <|x> <\@> <`},
	} {
		t.Run(test.name, func(t *testing.T) {
			got := rendered(mrkdwn(test.slack))
			if got != test.want {
				t.Fatalf("%q\n got %q\nwant %q", test.slack, got, test.want)
			}
			// Slack has neither headings nor tables: whoever reads messages must find none in what the import writes.
			for _, formulas := range []bool{true, false} {
				if read := linkpreview.Unstructured(got, formulas); read != got {
					t.Fatalf("%q reads as %q, formulas %t", got, read, formulas)
				}
			}
		})
	}
}

// textOf returns what the entry of an export says.
func textOf(t *testing.T, entry string) string {
	t.Helper()
	var raw rawMessage
	if err := json.Unmarshal([]byte(entry), &raw); err != nil {
		t.Fatal(err)
	}
	return rendered(raw.blocks())
}

func rich(elements string) string {
	return `{"text": "ignored", "blocks": [{"type": "rich_text", "elements": [` + elements + `]}]}`
}

func TestWhatTheEditorOfSlackMadeBecomesMarkdown(t *testing.T) {
	list := func(style string, indent, offset int, items ...string) string {
		var sections []string
		for _, item := range items {
			sections = append(sections, fmt.Sprintf(`{"type": "rich_text_section", "elements": [{"type": "text", "text": %q}]}`, item))
		}
		return fmt.Sprintf(`{"type": "rich_text_list", "style": %q, "indent": %d, "offset": %d, "elements": [%s]}`, style, indent, offset, strings.Join(sections, ","))
	}
	section := func(elements string) string { return `{"type": "rich_text_section", "elements": [` + elements + `]}` }
	for _, test := range []struct{ name, entry, want string }{
		{"styles", rich(section(`{"type": "text", "text": "a "}, {"type": "text", "text": "bold ", "style": {"bold": true}}, {"type": "text", "text": "and"}, {"type": "text", "text": " both", "style": {"bold": true, "italic": true}}`)), "a **bold** and ***both***"},
		{"a style that ends in a word", rich(section(`{"type": "text", "text": "(!)", "style": {"bold": true}}, {"type": "text", "text": "word"}`)), "(!)word"},
		{"code", rich(section(`{"type": "text", "text": "x := ` + "`a`" + `", "style": {"code": true}}`)), "`` x := `a` ``"},
		{"link", rich(section(`{"type": "link", "url": "https://example.com", "text": "here"}, {"type": "text", "text": " "}, {"type": "link", "url": "https://example.com/b"}`)), "[here](https://example.com) https://example.com/b"},
		{"link of several lines", rich(section(`{"type": "link", "url": "https://example.com/a", "text": "one\ntwo"}`)), "[one two](https://example.com/a)"},
		{"link with lines around it", rich(section(`{"type": "text", "text": "see"}, {"type": "link", "url": "https://example.com/a", "text": "\nhere\n"}, {"type": "text", "text": "next line"}`)), "see\n[here](https://example.com/a)\nnext line"},
		{"mentions", rich(section(`{"type": "user", "user_id": "U1"}, {"type": "text", "text": " "}, {"type": "channel", "channel_id": "C1"}, {"type": "text", "text": " "}, {"type": "broadcast", "range": "here"}`)), "<@anna> <#general> @here"},
		{"emoji", rich(section(`{"type": "emoji", "name": "wave", "skin_tone": 2}, {"type": "emoji", "name": "new_one", "unicode": "1f600"}, {"type": "emoji", "name": "party_parrot"}`)), "👋🏻😀:party_parrot:"},
		{"nested lists", rich(section(`{"type": "text", "text": "plan"}`) + "," + list("ordered", 0, 0, "one", "two") + "," + list("bullet", 1, 0, "a", "b") + "," + list("ordered", 0, 2, "three")), "plan\n1. one\n2. two\n   - a\n   - b\n3. three"},
		{"list with lines", rich(list("bullet", 0, 0, "one\nmore")), "- one\n  more"},
		{"quote and code", rich(`{"type": "rich_text_quote", "elements": [{"type": "text", "text": "a\nb"}]}, {"type": "rich_text_preformatted", "elements": [{"type": "text", "text": "  x\n    y\n"}]}`), "> a\n> b\n```\n  x\n    y\n```"},
		{"names only the plain text knows", `{"text": "<@U9|carla> <!subteam^S1|@devs>", "blocks": [{"type": "rich_text", "elements": [` + section(`{"type": "user", "user_id": "U9"}, {"type": "text", "text": " "}, {"type": "usergroup", "usergroup_id": "S1"}`) + `]}]}`, "@carla @devs"},
		{"an unknown part", rich(section(`{"type": "date", "timestamp": 1700000000, "fallback": "Nov 14"}`)), "Nov 14"},
		{"blocks of an application", `{"text": "fallback", "blocks": [{"type": "header", "text": {"type": "plain_text", "text": "Build :tada:"}}, {"type": "section", "text": {"type": "mrkdwn", "text": "*ok* <https://example.com|log>"}, "fields": [{"type": "mrkdwn", "text": "_fast_"}]}, {"type": "divider"}, {"type": "context", "elements": [{"type": "image", "image_url": "https://example.com/i.png", "alt_text": "i"}, {"type": "plain_text", "text": "main"}]}]}`, "**Build 🎉**\n**ok** [log](https://example.com)\n*fast*\nmain"},
		{"blocks without text", `{"text": "fallback", "blocks": [{"type": "actions", "elements": [{"type": "button", "text": {"type": "plain_text", "text": "Go"}}]}]}`, "fallback"},
		{"blocks that are broken", `{"text": "still here", "blocks": {"type": "rich_text"}}`, "still here"},
		{"attachment", `{"text": "", "attachments": [{"pretext": "Alert", "title": "Disk full", "title_link": "https://example.com/1", "text": "on *db-1*", "fields": [{"title": "Level", "value": "high"}], "fallback": "no"}]}`, "Alert\n> **[Disk full](https://example.com/1)**\n> on **db-1**\n> **Level**\n> high"},
		{"attachment with code", `{"text": "", "attachments": [{"is_share": true, "blocks": [{"type": "rich_text", "elements": [{"type": "rich_text_preformatted", "elements": [
			{"type": "link", "url": "https://example.com/a", "text": "example.com/a"}, {"type": "text", "text": "\nrm -rf build"}]}]}]}]}`, "> `example.com/a`\n> `rm -rf build`"},
		{"attachment with a fallback only", `{"text": "", "attachments": [{"fallback": "Build failed"}]}`, "> Build failed"},
		{"preview of a link", `{"text": "see <https://example.com>", "attachments": [{"from_url": "https://example.com", "title": "Example"}]}`, "see https://example.com"},
		{"shared message", `{"text": "look", "attachments": [{"from_url": "https://x.slack.com/archives/C1/p1", "is_share": true, "author_name": "Carla", "text": "hello"}]}`, "look\n> **Carla**\n> hello"},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got := textOf(t, test.entry); got != test.want {
				t.Fatalf("got %q\nwant %q", got, test.want)
			}
		})
	}
}

// What a stranger writes must not take longer the longer a line gets: a text of sixteen times the length takes about
// sixteen times as long, where a reader that starts over at every sign takes 256 times. How long that is depends on the
// machine and on what else runs there, so each is measured until it is fast enough, at most a few times.
func TestHostileTextIsReadInTime(t *testing.T) {
	racetest.SkipCostly(t)
	const short, long, times = 16 << 10, 256 << 10, 64
	fastest := func(read func(string), text string) time.Duration {
		best := time.Duration(math.MaxInt64)
		for range 5 {
			started := time.Now()
			read(text)
			best = min(best, time.Since(started))
		}
		return best
	}
	readers := map[string]func(string){
		"markup":              func(text string) { _ = rendered(mrkdwn(text)) },
		"message":             func(text string) { _ = (&rawMessage{Text: text}).blocks() },
		"message, one closes": func(text string) { _ = (&rawMessage{Text: text + ">"}).blocks() },
		"message, written":    func(text string) { _ = write((&rawMessage{Text: text}).blocks()) },
		"split":               func(text string) { _ = Split(text, 200, math.MaxInt) },
	}
	for _, unit := range []string{"*a ", "*a* ", "_*~a", "<", "<a", "`", "`a", "``` ", "<@U1>", ":a", "&gt;", "\n", "*`<", "[](", "<|>", "• \n", "&"} {
		for name, read := range readers {
			limit := times * max(fastest(read, strings.Repeat(unit, short/len(unit))), time.Millisecond)
			text := strings.Repeat(unit, long/len(unit))
			var taken time.Duration
			for range 5 {
				started := time.Now()
				read(text)
				if taken = time.Since(started); taken <= limit {
					break
				}
			}
			if taken > limit {
				t.Errorf("%s: %d bytes of %q take %s, more than %s", name, len(text), unit, taken, limit)
			}
		}
	}
}

// The marks around code are longer than any row of backticks in it, and stand in every part of a long message. So no row
// may be long, whatever stood between its pieces: the parts would never come to an end.
func TestCodeOfBackticks(t *testing.T) {
	row := strings.Repeat("`", maxBackticks)
	rich := func(kind, parts string) string {
		return `"blocks": [{"type": "rich_text", "elements": [{"type": "` + kind + `", "elements": [` + parts + `]}]}]`
	}
	hidden := `{"type": "text", "text": "` + strings.Repeat(row+`\u0001`, 700) + `"`
	for name, fields := range map[string]string{
		"block":          rich("rich_text_preformatted", hidden+`}`),
		"line":           rich("rich_text_section", hidden+`, "style": {"code": true}}`),
		"block of links": rich("rich_text_preformatted", strings.Repeat(`{"type": "text", "text": "`+row+`"}, {"type": "link", "url": "https://example.com", "text": "`+row+`"}, `, 300)+`{"type": "text", "text": "x"}`),
	} {
		message, _ := messageOf([]byte(`{"type": "message", "user": "U1", "ts": "1700000000.000100", `+fields+`}`), time.Now())
		text := message.Text.Render(math.MaxInt, resolved)
		mark, _, _ := strings.Cut(strings.TrimRight(text, "\n "), strings.TrimLeft(text, "`"))
		if len(mark) != maxBackticks+1 || strings.Contains(text, mark+"`") {
			t.Errorf("%s: %d backticks begin %.100q", name, len(mark), text)
			continue
		}
		if parts := Split(text, 200, math.MaxInt); len(parts) != 1 {
			t.Errorf("%s: %d parts", name, len(parts))
		}
	}
}

// Pieces of code that touch each other become one. Joined one by one, each would copy all that stand in front of it.
func TestCodeInManyPiecesIsJoinedOnce(t *testing.T) {
	text := strings.Repeat("`"+strings.Repeat("a", 24)+"`*`"+strings.Repeat("a", 24)+"`*", 5_000)
	blocks := (&rawMessage{Text: text}).blocks()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	written := write(blocks).Render(math.MaxInt, resolved)
	runtime.ReadMemStats(&after)
	if want := "`" + strings.Repeat("a", 2*24*5_000) + "`"; written != want {
		t.Errorf("%d bytes begin %.60q, want one piece of code with %d", len(written), written, len(want))
	}
	// It takes 7 MiB, with the race detector up to a hundred, and joined one by one 1,185.
	if taken := (after.TotalAlloc - before.TotalAlloc) >> 20; taken > 400 {
		t.Errorf("a message of %d KiB takes %d MiB on its way", len(text)>>10, taken)
	}
}

// What is written around each line can make a text many times as long. It ends once it is longer than any message.
func TestATextEndsWhereNobodyCanStoreIt(t *testing.T) {
	racetest.SkipCostly(t)
	for name, one := range map[string]block{
		"quote": {kind: quote, spans: []span{{text: strings.Repeat("a\n", 4<<20)}}},
		"items": {kind: item, number: 1_000_000_000, spans: []span{{text: strings.Repeat("a\n", 1<<20)}}},
	} {
		text := write([]block{one, one, one})
		if size := len(text.Render(math.MaxInt, resolved)); !text.tooLong() || size > maxText+1<<10 {
			t.Errorf("%s: the text has %d bytes", name, size)
		}
	}
	if text := write([]block{{spans: []span{{text: strings.Repeat("a\n", 1<<20)}}}}); text.tooLong() {
		t.Error("a text of two megabytes counts as too long for any message")
	}
}

func TestALongTextIsSplit(t *testing.T) {
	limit := 200
	code := strings.Repeat("some line of code\n", 40)
	for name, text := range map[string]string{
		"lines":           strings.Repeat("a line of text\n", 50),
		"words":           strings.Repeat("word ", 200),
		"no space at all": strings.Repeat("x", 700),
		"characters":      strings.Repeat("ä", 700),
		"code":            "before\n```\n" + code + "```\nafter",
		"quote":           "> " + strings.Repeat("quoted ", 100),
		"mentions":        strings.Repeat("<@018f0000-0000-7000-8000-000000000000>", 30),
		"backticks":       strings.Repeat("`", 700),
	} {
		t.Run(name, func(t *testing.T) {
			parts := Split(strings.TrimSpace(text), limit, math.MaxInt)
			if len(parts) < 2 {
				t.Fatalf("%d parts", len(parts))
			}
			for _, part := range parts {
				if length := utf8.RuneCountInString(part); length > limit || length == 0 {
					t.Errorf("a part has %d characters", length)
				}
				if openFence(part) != "" {
					t.Errorf("a part ends inside of code: %q", part)
				}
				if name == "quote" && !strings.HasPrefix(part, "> ") {
					t.Errorf("a part is no quote: %q", part)
				}
				if name == "mentions" && strings.Count(part, "<@") != strings.Count(part, ">") {
					t.Errorf("a mention is torn: %q", part)
				}
			}
			kept := strings.NewReplacer("```", "", "\n", "", " ", "", ">", "")
			if got, want := kept.Replace(strings.Join(parts, "")), kept.Replace(text); got != want {
				t.Errorf("text is lost: %d of %d bytes", len(got), len(want))
			}
		})
	}
	// What needs more parts than there may be is not divided to its end.
	if parts := Split(strings.Repeat("word ", 1000), limit, 3); len(parts) != 4 {
		t.Errorf("%d parts, want one more than allowed", len(parts))
	}
	if parts := Split("short", limit, math.MaxInt); !slices.Equal(parts, []string{"short"}) {
		t.Errorf("a short text becomes %q", parts)
	}
}
