// Package playable tells from the content of a file whether it is audio or video that every supported browser plays in
// place: MP4 or WebM, and whether it holds only sound (docs/specification.md 5.10). It reads the headers of the
// container and nothing else, wherever in the file they are, and never decodes sound or picture.
package playable

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
)

// The formats. The file host answers with exactly these types.
const (
	TypeAudioMP4  = "audio/mp4"
	TypeVideoMP4  = "video/mp4"
	TypeAudioWebM = "audio/webm"
	TypeVideoWebM = "video/webm"
)

// Inline reports whether a file of this type is audio or video a browser may play in place.
func Inline(mediaType string) bool {
	return IsAudio(mediaType) || mediaType == TypeVideoMP4 || mediaType == TypeVideoWebM
}

// IsAudio reports whether a file of this type is one of the formats and holds only sound.
func IsAudio(mediaType string) bool {
	return mediaType == TypeAudioMP4 || mediaType == TypeAudioWebM
}

const (
	// window is how much one read takes: the headers of a track fit into it, so that a track costs one or two reads.
	window = 4 << 10
	// maxReads bounds the reads of one file. A recording takes one or two, a film with its index at the end a handful;
	// a file that takes more is built to keep the server busy.
	maxReads = 24
	// maxHeader bounds the first box of an MP4 file and the first element of a WebM file.
	maxHeader = window
)

// errOther means the file is none of the formats, or damaged.
var errOther = errors.New("playable: another format")

// Recognize returns which of the formats a file is, "" if it is none of them. head is the start of the file, source reads
// the rest, and size is how large the file is. An error means that source failed, not that the file is damaged.
func Recognize(head []byte, source io.ReaderAt, size int64) (string, error) {
	r := &reader{source: source, size: size, buffer: head}
	var hasVideo, hasAudio bool
	var err error
	audio, video := TypeAudioMP4, TypeVideoMP4
	switch {
	case len(head) >= 8 && string(head[4:8]) == "ftyp":
		hasVideo, hasAudio, err = r.mp4()
	case len(head) >= 4 && binary.BigEndian.Uint32(head) == idEBML:
		audio, video = TypeAudioWebM, TypeVideoWebM
		hasVideo, hasAudio, err = r.webm()
	default:
		return "", nil
	}
	switch {
	case errors.Is(err, errOther):
		return "", nil
	case err != nil:
		return "", err
	case hasVideo:
		return video, nil
	case hasAudio:
		return audio, nil
	}
	return "", nil
}

// reader reads small pieces of a file through a window over it.
type reader struct {
	source io.ReaderAt
	size   int64
	// buffer is what was read last, from start on.
	buffer []byte
	start  int64
	reads  int
}

// at returns n bytes from offset on, n at most window.
func (r *reader) at(offset int64, n int) ([]byte, error) {
	if offset < 0 || offset > r.size-int64(n) {
		return nil, errOther
	}
	if from := offset - r.start; from >= 0 && from <= int64(len(r.buffer)-n) {
		return r.buffer[from : from+int64(n)], nil
	}
	if r.reads == maxReads {
		return nil, errOther
	}
	r.reads++
	buffer := make([]byte, min(window, r.size-offset))
	read, err := r.source.ReadAt(buffer, offset)
	if err != nil && !errors.Is(err, io.EOF) {
		return nil, fmt.Errorf("read container: %w", err)
	}
	if read < n {
		return nil, errOther
	}
	r.buffer, r.start = buffer[:read], offset
	return r.buffer[:n], nil
}

// part is a box of an MP4 file or an element of a WebM file: its content lies from body to end.
type part struct {
	name      string
	id        uint32
	body, end int64
}

// box reads the header of the MP4 box at offset, which ends at limit at the latest.
func (r *reader) box(offset, limit int64) (part, error) {
	header, err := r.at(offset, 8)
	if err != nil {
		return part{}, err
	}
	found := part{name: string(header[4:8]), body: offset + 8}
	size := int64(binary.BigEndian.Uint32(header))
	switch size {
	case 0:
		// To the end of what it lies in.
		found.end = limit
		return found, nil
	case 1:
		long, err := r.at(offset+8, 8)
		if err != nil {
			return part{}, err
		}
		found.body = offset + 16
		length := binary.BigEndian.Uint64(long)
		if length > uint64(limit-offset) { //nolint:gosec // offset lies before limit: at has read there.
			return part{}, errOther
		}
		size = int64(length) //nolint:gosec // At most limit-offset.
	}
	found.end = offset + size
	if found.end < found.body || found.end > limit {
		return part{}, errOther
	}
	return found, nil
}

// boxes calls visit for the boxes between from and to, until it returns false.
func (r *reader) boxes(from, to int64, visit func(part) (more bool, err error)) error {
	for from < to {
		found, err := r.box(from, to)
		if err != nil {
			return err
		}
		if more, err := visit(found); err != nil || !more {
			return err
		}
		from = found.end
	}
	return nil
}

// mp4Brands are the names under which a file says it is MP4. QuickTime (qt) is not among them, nor are the image
// formats built the same way (HEIC, AVIF).
var mp4Brands = []string{
	"isom", "iso2", "iso3", "iso4", "iso5", "iso6", "iso7", "iso8", "iso9", "mp41", "mp42", "avc1", "M4A ", "M4V ", "dash",
}

// mp4 reads which tracks an MP4 file has: its first box names the format, and moov, before or after the content, the tracks.
func (r *reader) mp4() (hasVideo, hasAudio bool, err error) {
	first, err := r.box(0, r.size)
	if err != nil {
		return false, false, err
	}
	if first.end > maxHeader || (first.end-first.body)%4 != 0 {
		return false, false, errOther
	}
	brands, err := r.at(first.body, int(first.end-first.body))
	if err != nil {
		return false, false, err
	}
	if !isMP4(brands) {
		return false, false, errOther
	}
	err = r.boxes(first.end, r.size, func(top part) (bool, error) {
		if top.name != "moov" {
			return true, nil
		}
		return false, r.boxes(top.body, top.end, func(track part) (bool, error) {
			if track.name != "trak" {
				return true, nil
			}
			kind, err := r.handler(track)
			hasVideo, hasAudio = hasVideo || kind == "vide", hasAudio || kind == "soun"
			// One picture settles it.
			return !hasVideo, err
		})
	})
	return hasVideo, hasAudio, err
}

// isMP4 reads the content of the first box: the major brand, its version, and the brands the file is compatible with.
func isMP4(brands []byte) bool {
	if len(brands) < 8 || string(brands[:4]) == "qt  " {
		return false
	}
	for at := 0; at < len(brands); at += 4 {
		if at != 4 && slices.Contains(mp4Brands, string(brands[at:at+4])) {
			return true
		}
	}
	return false
}

// handler returns what a track of an MP4 file holds: trak, mdia, hdlr.
func (r *reader) handler(track part) (kind string, err error) {
	err = r.boxes(track.body, track.end, func(media part) (bool, error) {
		if media.name != "mdia" {
			return true, nil
		}
		return false, r.boxes(media.body, media.end, func(handler part) (bool, error) {
			if handler.name != "hdlr" {
				return true, nil
			}
			if handler.end-handler.body < 12 {
				return false, errOther
			}
			content, err := r.at(handler.body, 12)
			if err != nil {
				return false, err
			}
			kind = string(content[8:12])
			return false, nil
		})
	})
	return kind, err
}

// The elements of a WebM file that say what it is.
const (
	idEBML       = 0x1A45DFA3
	idDocType    = 0x4282
	idSegment    = 0x18538067
	idTracks     = 0x1654AE6B
	idTrackEntry = 0xAE
	idTrackType  = 0x83
	idCluster    = 0x1F43B675
	idVoid       = 0xEC // padding, which may stand anywhere

	trackVideo = 1
	trackAudio = 2
)

// element reads the header of the WebM element at offset, which ends at limit at the latest.
func (r *reader) element(offset, limit int64) (part, error) {
	first, err := r.at(offset, 1)
	if err != nil {
		return part{}, err
	}
	idLength := vintLength(first[0])
	if idLength > 4 {
		return part{}, errOther
	}
	raw, err := r.at(offset, idLength)
	if err != nil {
		return part{}, err
	}
	var found part
	for _, b := range raw {
		found.id = found.id<<8 | uint32(b)
	}
	offset += int64(idLength)
	if first, err = r.at(offset, 1); err != nil {
		return part{}, err
	}
	sizeLength := vintLength(first[0])
	if sizeLength > 8 {
		return part{}, errOther
	}
	if raw, err = r.at(offset, sizeLength); err != nil {
		return part{}, err
	}
	size := int64(raw[0]) & (1<<(8-sizeLength) - 1)
	for _, b := range raw[1:] {
		size = size<<8 | int64(b)
	}
	found.body = offset + int64(sizeLength)
	if size == 1<<(7*sizeLength)-1 {
		// A recording that was still running when this was written: to the end of what it lies in. Only the segment, whose
		// content is all the rest, may leave its size open here.
		if found.id != idSegment {
			return part{}, errOther
		}
		found.end = limit
		return found, nil
	}
	if size > limit-found.body {
		return part{}, errOther
	}
	found.end = found.body + size
	return found, nil
}

// vintLength is how many bytes a number of variable length takes, from its first byte; 9 for a first byte of 0, which
// starts none.
func vintLength(first byte) int {
	length := 1
	for mask := byte(0x80); mask != 0 && first&mask == 0; mask >>= 1 {
		length++
	}
	return length
}

// elements calls visit for the elements between from and to, until it returns false.
func (r *reader) elements(from, to int64, visit func(part) (more bool, err error)) error {
	for from < to {
		found, err := r.element(from, to)
		if err != nil {
			return err
		}
		if more, err := visit(found); err != nil || !more {
			return err
		}
		from = found.end
	}
	return nil
}

// webm reads which tracks a WebM file has: its header names the format, Matroska or its subset WebM, and the tracks come
// before the content.
func (r *reader) webm() (hasVideo, hasAudio bool, err error) {
	header, err := r.element(0, r.size)
	if err != nil {
		return false, false, err
	}
	if header.end > maxHeader {
		return false, false, errOther
	}
	isWebM := false
	err = r.elements(header.body, header.end, func(field part) (bool, error) {
		if field.id != idDocType {
			return true, nil
		}
		name, err := r.at(field.body, int(field.end-field.body))
		isWebM = err == nil && strings.TrimRight(string(name), "\x00") == "webm"
		return false, err
	})
	if err != nil {
		return false, false, err
	}
	if !isWebM {
		return false, false, errOther
	}
	var segment part
	err = r.elements(header.end, r.size, func(top part) (bool, error) {
		segment = top
		return top.id == idVoid, nil
	})
	if err != nil {
		return false, false, err
	}
	if segment.id != idSegment {
		return false, false, errOther
	}
	err = r.elements(segment.body, segment.end, func(top part) (bool, error) {
		if top.id == idCluster {
			return false, errOther
		}
		if top.id != idTracks {
			return true, nil
		}
		return false, r.elements(top.body, top.end, func(track part) (bool, error) {
			if track.id != idTrackEntry {
				return true, nil
			}
			kind, err := r.trackType(track)
			hasVideo, hasAudio = hasVideo || kind == trackVideo, hasAudio || kind == trackAudio
			return !hasVideo, err
		})
	})
	return hasVideo, hasAudio, err
}

// trackType returns what a track of a WebM file holds.
func (r *reader) trackType(track part) (kind uint64, err error) {
	err = r.elements(track.body, track.end, func(field part) (bool, error) {
		if field.id != idTrackType {
			return true, nil
		}
		// A number of up to eight bytes, which may begin with zeros.
		length := field.end - field.body
		if length > 8 {
			return false, errOther
		}
		value, err := r.at(field.body, int(length))
		for _, next := range value {
			kind = kind<<8 | uint64(next)
		}
		return false, err
	})
	return kind, err
}
