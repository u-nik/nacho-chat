package slack

import (
	"bufio"
	"errors"
	"io"
)

// The files of an export are JSON arrays. encoding/json hands out an entry only once it holds all of it, and makes an
// object of a hundred times its size out of each {} in it. So this file finds where an entry ends, and counts what it
// consists of, before anything is made of it.

// splitter takes a JSON array apart. It looks at brackets and quotes alone: whoever decodes an entry finds out whether
// it is valid.
type splitter struct {
	from *bufio.Reader
	// size and parts bound an entry (Limits.Message, Limits.Parts).
	size, parts int
	raw         []byte
	// begun says that the bracket at the beginning is read, behind that an entry was, and ended that the one at the end is.
	begun, behind, ended bool
}

var (
	// errNoList says that a file is something else than a JSON array.
	errNoList = errors.New("slack: not a list")
	// errEntry says that an entry is larger than it may be. The ones behind it can still be read.
	errEntry = errors.New("slack: an entry is too large")
)

func space(c byte) bool {
	return c == ' ' || c == '\n' || c == '\r' || c == '\t'
}

// read returns the next character. A file does not end inside of its array.
func (s *splitter) read() (byte, error) {
	c, err := s.from.ReadByte()
	if errors.Is(err, io.EOF) {
		err = io.ErrUnexpectedEOF
	}
	return c, err
}

func (s *splitter) begin() error {
	for {
		c, err := s.read()
		switch {
		case err != nil:
			return err
		case c == '[':
			s.begun = true
			return nil
		case !space(c):
			return errNoList
		}
	}
}

// next returns the next entry as the text it is, which is good until the following call, and io.EOF behind the last one.
func (s *splitter) next() ([]byte, error) {
	if !s.begun {
		if err := s.begin(); err != nil {
			return nil, err
		}
	}
	if s.ended {
		return nil, io.EOF
	}
	s.raw = s.raw[:0]
	depth, parts, fits := 0, 0, true
	keep := func(c byte) {
		if fits = fits && len(s.raw) < s.size && parts <= s.parts; fits {
			s.raw = append(s.raw, c)
		}
	}
	entry := func() ([]byte, error) {
		s.behind = true
		if !fits {
			return nil, errEntry
		}
		return s.raw, nil
	}
	for quoted := false; ; {
		c, err := s.read()
		if err != nil {
			return nil, err
		}
		switch {
		case quoted && c == '\\':
			keep(c)
			if c, err = s.read(); err != nil {
				return nil, err
			}
			if c == 'n' || c == 'u' && s.divides() {
				parts++
			}
		case quoted:
			quoted = c != '"'
			if c == '<' || c == '*' || c == '_' || c == '~' || c == '`' {
				parts++
			}
		case c == '"':
			quoted = true
		case c == '{', c == '[':
			depth++
			parts++
		case depth == 0 && c == ',':
			return entry()
		case depth == 0 && c == ']':
			s.ended = true
			if fits && len(s.raw) == 0 && !s.behind {
				return nil, io.EOF
			}
			return entry()
		case depth == 0 && space(c):
			continue
		case c == '}', c == ']':
			depth = max(depth-1, 0)
		case c == ',':
			parts++
		}
		keep(c)
	}
}

// divides reports whether the \u just read stands for a character of the first 256, which may be a mark or the end of a
// line. The others of a text, whole alphabets among them, divide nothing.
func (s *splitter) divides() bool {
	code, err := s.from.Peek(2)
	return err == nil && string(code) == "00"
}
