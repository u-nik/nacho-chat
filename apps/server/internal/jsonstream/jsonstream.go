// Package jsonstream writes one JSON document piece by piece, for answers too large to hold in memory
// (the exports, docs/spezifikation.md 4.3). Objects and arrays are opened and closed in order; values in
// between are encoded with encoding/json. The first error sticks: later calls do nothing, and Err and
// Flush report it.
package jsonstream

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
)

// Flusher is a destination that can push what it holds to its reader, such as an HTTP response.
type Flusher interface {
	Flush() error
}

type frame struct {
	object bool
	items  int
}

type Writer struct {
	dest io.Writer
	out  *bufio.Writer
	open []frame
	// started says that the value at the top has begun; a document has one.
	started bool
	err     error
}

// New returns a writer for one document on dest.
func New(dest io.Writer) *Writer {
	return &Writer{dest: dest, out: bufio.NewWriterSize(dest, 32<<10)}
}

// Object opens an object. key names it inside an object and is empty everywhere else.
func (w *Writer) Object(key string) {
	w.begin(key)
	w.write("{")
	w.open = append(w.open, frame{object: true})
}

// Array opens an array. key as for Object.
func (w *Writer) Array(key string) {
	w.begin(key)
	w.write("[")
	w.open = append(w.open, frame{})
}

// Value writes value, encoded with encoding/json. key as for Object.
func (w *Writer) Value(key string, value any) {
	encoded, err := json.Marshal(value)
	if err != nil {
		w.fail(fmt.Errorf("jsonstream: encode %q: %w", key, err))
		return
	}
	w.begin(key)
	w.write(string(encoded))
}

// End closes the object or array opened last.
func (w *Writer) End() {
	if w.err != nil {
		return
	}
	if len(w.open) == 0 {
		w.fail(errors.New("jsonstream: nothing to end"))
		return
	}
	top := w.open[len(w.open)-1]
	w.open = w.open[:len(w.open)-1]
	if top.object {
		w.write("}")
	} else {
		w.write("]")
	}
}

// Flush hands what is buffered to the destination and, if it is a Flusher, has it pass that on.
func (w *Writer) Flush() error {
	if w.err != nil {
		return w.err
	}
	if err := w.out.Flush(); err != nil {
		w.fail(err)
		return err
	}
	if flusher, ok := w.dest.(Flusher); ok {
		if err := flusher.Flush(); err != nil {
			w.fail(err)
			return err
		}
	}
	return nil
}

// Close flushes the document and reports an error if it is not complete.
func (w *Writer) Close() error {
	if w.err == nil && (!w.started || len(w.open) > 0) {
		w.fail(errors.New("jsonstream: document is not complete"))
	}
	return w.Flush()
}

// Err returns the first error.
func (w *Writer) Err() error {
	return w.err
}

// begin separates the next item from the one before and writes its key.
func (w *Writer) begin(key string) {
	if w.err != nil {
		return
	}
	if len(w.open) == 0 {
		if w.started || key != "" {
			w.fail(errors.New("jsonstream: one document has one value at the top"))
		}
		w.started = true
		return
	}
	top := &w.open[len(w.open)-1]
	if top.object != (key != "") {
		w.fail(fmt.Errorf("jsonstream: key %q does not fit what is open (object: %t)", key, top.object))
		return
	}
	if top.items > 0 {
		w.write(",")
	}
	top.items++
	if key != "" {
		encoded, err := json.Marshal(key)
		if err != nil {
			w.fail(err)
			return
		}
		w.write(string(encoded) + ":")
	}
}

func (w *Writer) write(text string) {
	if w.err != nil {
		return
	}
	if _, err := w.out.WriteString(text); err != nil {
		w.fail(err)
	}
}

func (w *Writer) fail(err error) {
	if w.err == nil {
		w.err = err
	}
}
