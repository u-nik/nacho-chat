package slack

import (
	"bufio"
	"errors"
	"io"
	"slices"
	"strings"
	"testing"
	"testing/iotest"
)

// entriesOf returns the entries of a file as they are handed out, "large" for one above the limits, and what the file
// ends with.
func entriesOf(content string, size, parts int) ([]string, error) {
	// A byte at a time: nothing may depend on where a read ends.
	from := &splitter{from: bufio.NewReaderSize(iotest.OneByteReader(strings.NewReader(content)), 16), size: size, parts: parts}
	var entries []string
	for {
		raw, err := from.next()
		switch {
		case errors.Is(err, errEntry):
			entries = append(entries, "large")
		case err != nil:
			return entries, err
		default:
			entries = append(entries, string(raw))
		}
	}
}

func TestTheEntriesOfAList(t *testing.T) {
	for name, c := range map[string]struct {
		content string
		want    []string
		err     error
	}{
		"empty":                     {"[]", nil, io.EOF},
		"empty with space":          {" \n[ \t\r\n] ", nil, io.EOF},
		"one":                       {`[{"a": 1}]`, []string{`{"a": 1}`}, io.EOF},
		"several":                   {`[ {"a": [1, {"b": 2}]} , "x,]" , 3,null ]`, []string{`{"a": [1, {"b": 2}]}`, `"x,]"`, "3", "null"}, io.EOF},
		"quotes in a text":          {`[{"a": "\"]},\\"}, "\\"]`, []string{`{"a": "\"]},\\"}`, `"\\"`}, io.EOF},
		"nothing between commas":    {`[1,,2,]`, []string{"1", "", "2", ""}, io.EOF},
		"what follows the list":     {`[1] [2]`, []string{"1"}, io.EOF},
		"an entry that is no JSON":  {`[{"a": tru}, {]}, {"b": 1}]`, []string{`{"a": tru}`, `{]}`, `{"b": 1}`}, io.EOF},
		"nothing":                   {"", nil, io.ErrUnexpectedEOF},
		"no list":                   {`{"a": []}`, nil, errNoList},
		"breaks off behind one":     {`[1,`, []string{"1"}, io.ErrUnexpectedEOF},
		"breaks off before a comma": {`[1, {"a": {}}`, []string{"1", `{"a": {}}`}, io.ErrUnexpectedEOF},
		"breaks off in one":         {`[1, {"a": 1`, []string{"1"}, io.ErrUnexpectedEOF},
		"breaks off in a text":      {`[1, "a`, []string{"1"}, io.ErrUnexpectedEOF},
		"breaks off in an escape":   {`[1, "a\`, []string{"1"}, io.ErrUnexpectedEOF},
	} {
		entries, err := entriesOf(c.content, 100, 100)
		if !slices.Equal(entries, c.want) || !errors.Is(err, c.err) {
			t.Errorf("%s: %q (%v), want %q (%v)", name, entries, err, c.want, c.err)
		}
	}
}

// An entry above a limit costs only itself, and what does not divide a text costs nothing.
func TestTheLimitsOfAnEntry(t *testing.T) {
	for name, c := range map[string]struct {
		entry string
		parts int
	}{
		"values":               {`{"a": [1, 2, {}]}`, 5},
		"mentions":             {`"<@U1> <@U2>"`, 2},
		"marks":                {"\"`*_~\"", 4},
		"lines":                {`"a\nb\u000ac"`, 2},
		"other ends of a line": {`"a\rb\fc\u2028d\u2029e` + "\u2028\u2029" + `"`, 6},
		"a mark as an escape":  {`"\u003c@U1>"`, 1},
		"brackets in a text":   {`"[{,]}"`, 0},
		"another alphabet":     {`"\u0436\u0436\u2030` + "ж\u2030" + `"`, 0},
		"an escaped backslash": {`"\\n\\u000a"`, 0},
	} {
		content := "[1, " + c.entry + ", 2]"
		if entries, _ := entriesOf(content, len(c.entry), c.parts); !slices.Equal(entries, []string{"1", c.entry, "2"}) {
			t.Errorf("%s: within the limits, the list has %q", name, entries)
		}
		if entries, _ := entriesOf(content, len(c.entry)-1, c.parts); !slices.Equal(entries, []string{"1", "large", "2"}) {
			t.Errorf("%s: a byte above the limit, the list has %q", name, entries)
		}
		if c.parts == 0 {
			continue
		}
		if entries, _ := entriesOf(content, len(c.entry), c.parts-1); !slices.Equal(entries, []string{"1", "large", "2"}) {
			t.Errorf("%s: a part above the limit, the list has %q", name, entries)
		}
	}
}

// once is a reader that fails one time, as an unpacked file does whose storage is gone.
type once struct {
	content io.Reader
	err     error
}

func (o *once) Read(p []byte) (int, error) {
	n, err := o.content.Read(p)
	if errors.Is(err, io.EOF) && o.err != nil {
		err, o.err = o.err, nil
	}
	return n, err
}

// Wherever the storage fails, also where the splitter looks ahead, that is what the caller hears.
func TestAStorageThatFailsInAnEntry(t *testing.T) {
	content := `[{"a": "\u003c \u2028` + "\u2028" + ` b"}, 2]`
	for end := range len(content) {
		from := &splitter{from: bufio.NewReader(&once{content: strings.NewReader(content[:end]), err: errStorage}), size: 100, parts: 100}
		var err error
		for err == nil {
			_, err = from.next()
		}
		if !errors.Is(err, errStorage) {
			t.Errorf("behind %q: %v", content[:end], err)
		}
	}
}
