// Package slack reads the export of a Slack workspace: the ZIP with its people, its public channels and what was said
// in them, day by day (docs/specification.md 3.34). It only reads. What of it becomes a channel or a message, and where
// that is written, is for internal/imports.
//
// The archive comes from a stranger. Nothing of it is written to a disk, and no name in it is used as a path: names are
// only compared. How much is read has limits, whatever the archive says about itself, and an entry that cannot be read
// is counted and passed over instead of ending the import.
package slack

import (
	"archive/zip"
	"bufio"
	"bytes"
	"cmp"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strings"
)

// Limits bound what is read of an archive.
type Limits struct {
	// Entries is how many entries the archive may have.
	Entries int
	// Directory is how many bytes may be read to find them.
	Directory int64
	// Unpacked is how large everything that would be read may be together.
	Unpacked int64
	// File is how large one file of a day may be, People the list of the people and the one of the channels.
	File, People int64
	// Message is how large one entry of a file may be, and Parts how many it may consist of: the values of its JSON, and
	// what divides a text, such as a mention, a mark or the end of a line. In memory each part becomes an object of its
	// own, however small it is in the file.
	Message, Parts int
	// Messages is how many entries one file of a day may have.
	Messages int
	// Members and Channels are how many people and channels the archive may name, and Pins how many pinned messages of a
	// channel are kept.
	Members, Channels, Pins int
}

// DefaultLimits are far above what a workspace of years has. Each file stays below what the virus scanner takes at a
// time (100 MB).
var DefaultLimits = Limits{
	Entries:   250_000,
	Directory: 32 << 20,
	Unpacked:  20 << 30,
	File:      64 << 20,
	People:    96 << 20,
	Message:   1 << 20,
	Parts:     100_000,
	Messages:  50_000,
	Members:   100_000,
	Channels:  10_000,
	Pins:      100,
}

var (
	// ErrNoExport says that the file is no export of a workspace: no ZIP, or one without channels.json and users.json.
	ErrNoExport = errors.New("slack: not an export of a workspace")
	// ErrTooLarge says that the archive is larger inside than its limits allow.
	ErrTooLarge = errors.New("slack: the archive is too large inside")
	// ErrUnreadable says that a file of the archive cannot be read: it is broken, encrypted or too large.
	ErrUnreadable = errors.New("slack: unreadable file")
)

// Archive is an export that has been opened.
type Archive struct {
	limits Limits
	source *source
	users  *zip.File
	// channels are the public ones. What the export of a paid plan has besides them is only counted.
	channels *zip.File
	others   []*zip.File
	days     map[string][]File
}

// File is one file of the archive that an import reads.
type File struct {
	// Day is the date the file is named after, empty for the lists.
	Day  string
	file *zip.File
}

// source is where the archive lies. It remembers when that failed, so that a storage nobody reaches is not taken for a
// broken archive.
type source struct {
	from io.ReaderAt
	err  error
	// budget is how many bytes may still be read, negative for as many as needed.
	budget int64
}

var errBudget = errors.New("slack: read too much")

func (s *source) ReadAt(p []byte, off int64) (int, error) {
	if s.budget >= 0 {
		if int64(len(p)) > s.budget {
			return 0, errBudget
		}
		s.budget -= int64(len(p))
	}
	n, err := s.from.ReadAt(p, off)
	// Only io.EOF itself is the end of the archive: a connection that broke off wraps it.
	if err == nil || err == io.EOF { //nolint:errorlint // see above
		return n, err
	}
	s.err = &storageError{err}
	return n, s.err
}

const (
	directoryEnd      = "PK\x05\x06"
	directory64End    = "PK\x06\x06"
	directory64Finder = "PK\x06\x07"
	// directoryEndLength is the end of the directory without the comment, which has up to 64 KiB.
	directoryEndLength = 22
	finderLength       = 20
)

// declaredEntries returns how many entries the archive says it has. The standard library makes room for as many before
// it has seen a single one, and an archive of a gigabyte may claim millions.
func declaredEntries(from io.ReaderAt, size int64) (uint64, error) {
	tail := make([]byte, min(size, directoryEndLength+finderLength+1<<16))
	start := size - int64(len(tail))
	if _, err := from.ReadAt(tail, start); err != nil && !errors.Is(err, io.EOF) {
		return 0, err
	}
	end := bytes.LastIndex(tail, []byte(directoryEnd))
	if end < 0 || len(tail)-end < directoryEndLength {
		return 0, ErrNoExport
	}
	entries := uint64(binary.LittleEndian.Uint16(tail[end+10:]))
	if end < finderLength || !bytes.HasPrefix(tail[end-finderLength:], []byte(directory64Finder)) {
		return entries, nil
	}
	record := make([]byte, 40)
	at := binary.LittleEndian.Uint64(tail[end-finderLength+8:])
	if at >= uint64(size) {
		return 0, ErrNoExport
	}
	if n, err := from.ReadAt(record, int64(at)); n < len(record) {
		if err != nil && !errors.Is(err, io.EOF) {
			return 0, err
		}
		return 0, ErrNoExport
	}
	if !bytes.HasPrefix(record, []byte(directory64End)) {
		return 0, ErrNoExport
	}
	return max(entries, binary.LittleEndian.Uint64(record[32:])), nil
}

var dayFile = regexp.MustCompile(`^([0-9]{4}-[0-9]{2}-[0-9]{2})\.json$`)

// Open reads the directory of an archive of size bytes. An error that is none of this package's comes from the storage.
func Open(from io.ReaderAt, size int64, limits Limits) (*Archive, error) {
	a := &Archive{limits: limits, source: &source{from: from, budget: limits.Directory}, days: map[string][]File{}}
	entries, err := declaredEntries(a.source, size)
	switch {
	case errors.Is(err, errBudget):
		return nil, ErrTooLarge
	case err != nil:
		return nil, a.failed(err, ErrNoExport)
	case entries > uint64(limits.Entries):
		return nil, ErrTooLarge
	}
	reader, err := zip.NewReader(a.source, size)
	switch {
	case errors.Is(err, errBudget):
		return nil, ErrTooLarge
	case err != nil && !errors.Is(err, zip.ErrInsecurePath):
		return nil, a.failed(err, ErrNoExport)
	case len(reader.File) > limits.Entries:
		return nil, ErrTooLarge
	}
	a.source.budget = -1

	root, found := rootOf(reader.File)
	if !found {
		return nil, ErrNoExport
	}
	var unpacked uint64
	seen := map[string]bool{}
	for _, file := range reader.File {
		name, inside := strings.CutPrefix(file.Name, root)
		// Two entries of one name are the work of a stranger: the first one counts.
		if !inside || seen[name] || strings.HasSuffix(name, "/") {
			continue
		}
		folder, base, nested := strings.Cut(name, "/")
		switch {
		case !nested && name == "users.json":
			a.users = file
		case !nested && name == "channels.json":
			a.channels = file
		case !nested && (name == "groups.json" || name == "dms.json" || name == "mpims.json"):
			a.others = append(a.others, file)
		case nested && dayFile.MatchString(base):
			key := folderKey(folder)
			a.days[key] = append(a.days[key], File{Day: strings.TrimSuffix(base, ".json"), file: file})
		default:
			continue
		}
		seen[name] = true
		// What is too large to be read at all does not count: it is passed over.
		if file.UncompressedSize64 <= uint64(max(limits.File, limits.People)) {
			unpacked += file.UncompressedSize64
		}
	}
	if a.users == nil || a.channels == nil {
		return nil, ErrNoExport
	}
	if unpacked > uint64(limits.Unpacked) {
		return nil, ErrTooLarge
	}
	for _, days := range a.days {
		slices.SortFunc(days, func(a, b File) int { return cmp.Compare(a.Day, b.Day) })
	}
	return a, nil
}

// rootOf returns the folder the export lies in, with its slash: usually none, and one where somebody unpacked the
// export and packed it again.
func rootOf(files []*zip.File) (string, bool) {
	root, found := "", false
	for _, file := range files {
		folder, is := strings.CutSuffix(file.Name, "channels.json")
		if !is || (folder != "" && !strings.HasSuffix(folder, "/")) || strings.HasPrefix(folder, "__MACOSX/") || strings.Count(folder, "/") > 1 {
			continue
		}
		if !found || len(folder) < len(root) {
			root, found = folder, true
		}
	}
	return root, found
}

// storageError is why the archive could not be read where it lies.
type storageError struct{ err error }

func (e *storageError) Error() string { return "read the archive: " + e.err.Error() }

// Is and As look into the error, as they would with Unwrap. But the end of a connection is not the end of a file, for
// which everything that reads one would take it.
func (e *storageError) Is(target error) bool {
	return target != io.EOF && target != io.ErrUnexpectedEOF && errors.Is(e.err, target)
}

func (e *storageError) As(target any) bool { return errors.As(e.err, target) }

// failed returns what became of a read: the error of the storage if it was that, or else what the archive is.
func (a *Archive) failed(err, meaning error) error {
	if failure := a.source.err; failure != nil {
		a.source.err = nil
		return failure
	}
	// A reader that has failed says so again.
	if storage := (*storageError)(nil); errors.As(err, &storage) {
		return storage
	}
	if errors.Is(err, meaning) {
		return err
	}
	return fmt.Errorf("%w: %w", meaning, err)
}

// Lists are the files that say who and which channels and other conversations there are.
func (a *Archive) Lists() []File {
	lists := []File{{file: a.users}, {file: a.channels}}
	for _, file := range a.others {
		lists = append(lists, File{file: file})
	}
	return lists
}

// Days are the files with what was said in the channel, the oldest first.
func (a *Archive) Days(channel Channel) []File {
	return a.days[folderKey(channel.Folder)]
}

func (a *Archive) limitOf(file File) int64 {
	if file.Day == "" {
		return a.limits.People
	}
	return a.limits.File
}

// Open returns what a file holds, at most as much as its limit. An error of the reader is ErrUnreadable or comes from
// the storage.
func (a *Archive) Open(file File) (io.ReadCloser, error) {
	limit := a.limitOf(file)
	if file.file.UncompressedSize64 > uint64(limit) {
		return nil, fmt.Errorf("%w: %d bytes", ErrUnreadable, file.file.UncompressedSize64)
	}
	if file.file.Flags&0x1 != 0 {
		return nil, fmt.Errorf("%w: encrypted", ErrUnreadable)
	}
	from, err := file.file.Open()
	if err != nil {
		return nil, a.failed(err, ErrUnreadable)
	}
	return &content{archive: a, from: from, left: int64(file.file.UncompressedSize64)}, nil
}

// content is an open file. What it unpacks to ends where the archive says it does.
type content struct {
	archive *Archive
	from    io.ReadCloser
	left    int64
}

func (c *content) Read(p []byte) (int, error) {
	n, err := c.from.Read(p)
	if c.left -= int64(n); c.left < 0 {
		return 0, fmt.Errorf("%w: larger than it says", ErrUnreadable)
	}
	if err != nil && !errors.Is(err, io.EOF) {
		return n, c.archive.failed(err, ErrUnreadable)
	}
	return n, err
}

func (c *content) Close() error {
	return c.from.Close()
}

// each hands every entry of a file that is a JSON array to take, as the text it is, which is good until take returns. It
// returns how many entries it could not hand over: those that are too large, and one for a file that breaks off. An
// error comes from the storage or from take.
func (a *Archive) each(file File, most int, take func(raw []byte) error) (unreadable int, err error) {
	from, err := a.Open(file)
	if errors.Is(err, ErrUnreadable) {
		return 1, nil
	}
	if err != nil {
		return 0, err
	}
	defer func() { _ = from.Close() }()
	entries := &splitter{from: bufio.NewReaderSize(from, 64<<10), size: a.limits.Message, parts: a.limits.Parts}
	for count := 0; ; count++ {
		raw, err := entries.next()
		storage := (*storageError)(nil)
		switch {
		case errors.Is(err, io.EOF):
			return unreadable, nil
		case errors.As(err, &storage):
			return unreadable, err
		case err != nil && !errors.Is(err, errEntry), count >= most:
			// The rest of the file is lost: it breaks off, or has more than it may.
			return unreadable + 1, nil
		case err != nil:
			unreadable++
			continue
		}
		if err := take(raw); err != nil {
			return unreadable, err
		}
	}
}
