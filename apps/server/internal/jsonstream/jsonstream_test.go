package jsonstream_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/jsonstream"
)

func TestADocumentWrittenInPiecesIsValidJSON(t *testing.T) {
	var out bytes.Buffer
	w := jsonstream.New(&out)
	w.Object("")
	w.Value("format", "test")
	w.Array("empty")
	w.End()
	w.Array("items")
	w.Value("", map[string]int{"n": 1})
	w.Value("", "text")
	w.Object("")
	w.Value("quote\"key", []int{1, 2})
	w.End()
	w.End()
	w.End()
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	var got map[string]any
	if err := json.Unmarshal(out.Bytes(), &got); err != nil {
		t.Fatalf("%s: %v", out.String(), err)
	}
	want := `{"format":"test","empty":[],"items":[{"n":1},"text",{"quote\"key":[1,2]}]}`
	if out.String() != want {
		t.Errorf("got  %s\nwant %s", out.String(), want)
	}
}

func TestAnIncompleteDocumentIsAnError(t *testing.T) {
	var out bytes.Buffer
	w := jsonstream.New(&out)
	w.Object("")
	w.Array("items")
	if err := w.Close(); err == nil {
		t.Error("closed an unfinished document without an error")
	}
}

func TestAKeyMustFitWhatIsOpen(t *testing.T) {
	cases := map[string]func(w *jsonstream.Writer){
		"value without key in an object": func(w *jsonstream.Writer) { w.Object(""); w.Value("", 1) },
		"value with key in an array":     func(w *jsonstream.Writer) { w.Array(""); w.Value("n", 1) },
		"key at the top":                 func(w *jsonstream.Writer) { w.Value("n", 1) },
		"second value at the top":        func(w *jsonstream.Writer) { w.Value("", 1); w.Value("", 2) },
		"end without anything open":      func(w *jsonstream.Writer) { w.End() },
		"value that cannot be encoded":   func(w *jsonstream.Writer) { w.Array(""); w.Value("", func() {}) },
	}
	for name, write := range cases {
		t.Run(name, func(t *testing.T) {
			w := jsonstream.New(&bytes.Buffer{})
			write(w)
			if w.Err() == nil {
				t.Error("no error")
			}
		})
	}
}

type failing struct{ flushed int }

func (f *failing) Write(p []byte) (int, error) { return 0, errors.New("gone") }

func (f *failing) Flush() error { f.flushed++; return nil }

func TestTheFirstErrorSticks(t *testing.T) {
	dest := &failing{}
	w := jsonstream.New(dest)
	w.Array("")
	w.Value("", "x")
	if err := w.Flush(); err == nil {
		t.Fatal("flush into a broken destination without an error")
	}
	w.Value("", "y")
	w.End()
	if err := w.Close(); err == nil || err.Error() != "gone" {
		t.Errorf("Close returned %v, want the first error", err)
	}
	if dest.flushed != 0 {
		t.Errorf("flushed %d times after the buffer could not be written", dest.flushed)
	}
}

func TestFlushPassesOnToTheDestination(t *testing.T) {
	dest := &flushing{}
	w := jsonstream.New(dest)
	w.Array("")
	if err := w.Flush(); err != nil {
		t.Fatal(err)
	}
	if dest.flushed != 1 || dest.String() != "[" {
		t.Errorf("flushed %d times with %q, want once with %q", dest.flushed, dest.String(), "[")
	}
}

type flushing struct {
	bytes.Buffer
	flushed int
}

func (f *flushing) Flush() error { f.flushed++; return nil }
