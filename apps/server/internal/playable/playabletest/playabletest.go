// Package playabletest builds MP4 and WebM files for tests, header by header. They say what they hold and hold nothing
// a player could show.
package playabletest

import (
	"bytes"
	"encoding/binary"
)

// Box is a box of an MP4 file: its name and what it contains.
func Box(name string, content ...[]byte) []byte {
	body := bytes.Join(content, nil)
	return append(append(binary.BigEndian.AppendUint32(nil, uint32(8+len(body))), name...), body...)
}

// Brands is the first box of an MP4 file: its major brand and those it is compatible with.
func Brands(major string, compatible ...string) []byte {
	content := []byte(major + "\x00\x00\x02\x00")
	for _, brand := range compatible {
		content = append(content, brand...)
	}
	return Box("ftyp", content)
}

// Movie is the index of an MP4 file with a track for each handler: "soun" for sound, "vide" for a picture.
func Movie(handlers ...string) []byte {
	tracks := [][]byte{Box("mvhd", make([]byte, 100))}
	for _, handler := range handlers {
		tracks = append(tracks, Box("trak", Box("tkhd", make([]byte, 84)), Box("mdia", Box("mdhd", make([]byte, 24)),
			Box("hdlr", make([]byte, 8), []byte(handler), make([]byte, 13)), Box("minf", make([]byte, 9000)))))
	}
	return Box("moov", tracks...)
}

// MP4 is a whole MP4 file whose index comes after its content, as a camera writes it.
func MP4(handlers ...string) []byte {
	return bytes.Join([][]byte{Brands("isom", "mp42"), Box("mdat", make([]byte, 100_000)), Movie(handlers...)}, nil)
}

// The elements of a WebM file.
const (
	EBML       = 0x1A45DFA3
	DocType    = 0x4282
	Segment    = 0x18538067
	Info       = 0x1549A966
	Tracks     = 0x1654AE6B
	TrackEntry = 0xAE
	TrackType  = 0x83
	Cluster    = 0x1F43B675
)

// The types of a track of a WebM file.
const (
	Video = 1
	Audio = 2
)

func id(element uint32) []byte {
	return bytes.TrimLeft(binary.BigEndian.AppendUint32(nil, element), "\x00")
}

// Element is an element of a WebM file.
func Element(element uint32, content ...[]byte) []byte {
	body := bytes.Join(content, nil)
	return append(append(id(element), binary.BigEndian.AppendUint64(nil, uint64(len(body))|1<<56)...), body...)
}

// OpenElement is an element as a running recording writes it: without its size.
func OpenElement(element uint32, content ...[]byte) []byte {
	return append(append(id(element), 0xFF), bytes.Join(content, nil)...)
}

// Header is the first element of a WebM file, or with another name of another format built the same way.
func Header(docType string) []byte {
	return Element(EBML, Element(0x4286, []byte{1}), Element(DocType, []byte(docType)))
}

// Entries are the tracks of a WebM file.
func Entries(types ...byte) []byte {
	var entries [][]byte
	for number, kind := range types {
		entries = append(entries, Element(TrackEntry, Element(0xD7, []byte{byte(number + 1)}), Element(TrackType, []byte{kind})))
	}
	return Element(Tracks, entries...)
}

// WebM is a whole WebM file as a browser records it, or with another name one of another format built the same way.
func WebM(docType string, types ...byte) []byte {
	return append(Header(docType), OpenElement(Segment, Element(Info, Element(0x2AD7B1, []byte{1})), Entries(types...),
		OpenElement(Cluster, Element(0xE7, []byte{0}), Element(0xA3, make([]byte, 5000))))...)
}
