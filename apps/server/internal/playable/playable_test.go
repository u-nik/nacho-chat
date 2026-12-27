package playable

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"strings"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/playable/playabletest"
)

type counted struct {
	*bytes.Reader
	reads int
}

func (c *counted) ReadAt(into []byte, from int64) (int, error) {
	c.reads++
	return c.Reader.ReadAt(into, from)
}

func recognize(t *testing.T, file []byte) (string, int) {
	t.Helper()
	source := &counted{Reader: bytes.NewReader(file)}
	got, err := Recognize(file[:min(len(file), window)], source, int64(len(file)))
	if err != nil {
		t.Fatalf("recognize: %v", err)
	}
	return got, source.reads
}

func TestRecognize(t *testing.T) {
	content := playabletest.Box("mdat", make([]byte, 100_000))
	long := binary.BigEndian.AppendUint64(append(binary.BigEndian.AppendUint32(nil, 1), "mdat"...), 16+50_000)
	long = append(long, make([]byte, 50_000)...)
	info := playabletest.Element(playabletest.Info, playabletest.Element(0x2AD7B1, []byte{1}))
	cluster := playabletest.OpenElement(playabletest.Cluster, playabletest.Element(0xE7, []byte{0}), make([]byte, 5000))
	for name, test := range map[string]struct {
		file []byte
		want string
	}{
		"mp4 with sound":                     {join(playabletest.Brands("isom", "mp42"), playabletest.Movie("soun"), content), TypeAudioMP4},
		"mp4 with sound and picture":         {join(playabletest.Brands("isom", "mp42"), playabletest.Movie("soun", "vide"), content), TypeVideoMP4},
		"mp4 with the index at the end":      {join(playabletest.Brands("mp42", "isom"), playabletest.Box("free"), content, playabletest.Movie("vide", "soun")), TypeVideoMP4},
		"mp4 behind content of 64-bit size":  {join(playabletest.Brands("mp42"), long, playabletest.Movie("soun")), TypeAudioMP4},
		"mp4 whose brand is only compatible": {join(playabletest.Brands("MSNV", "isom"), playabletest.Movie("vide")), TypeVideoMP4},
		"mp4 with other tracks first":        {join(playabletest.Brands("M4A "), playabletest.Movie("text", "soun")), TypeAudioMP4},
		"mp4 without sound or picture":       {join(playabletest.Brands("isom"), playabletest.Movie("text")), ""},
		"mp4 without an index":               {join(playabletest.Brands("isom"), content), ""},
		"mp4 that ends early":                {join(playabletest.Brands("isom"), playabletest.Movie("soun"), content)[:600], ""},
		"quicktime":                          {join(playabletest.Brands("qt  ", "qt  "), playabletest.Movie("vide")), ""},
		"quicktime that claims to be mp4":    {join(playabletest.Brands("qt  ", "isom"), playabletest.Movie("vide")), ""},
		"a picture (avif)":                   {join(playabletest.Brands("avif", "mif1", "miaf"), playabletest.Box("meta", make([]byte, 100))), ""},
		"webm with sound":                    {join(playabletest.Header("webm"), playabletest.OpenElement(playabletest.Segment, info, playabletest.Entries(playabletest.Audio), cluster)), TypeAudioWebM},
		"webm with sound and picture":        {join(playabletest.Header("webm"), playabletest.OpenElement(playabletest.Segment, info, playabletest.Entries(playabletest.Audio, playabletest.Video), cluster)), TypeVideoWebM},
		"webm of known size":                 {join(playabletest.Header("webm"), playabletest.Element(playabletest.Segment, playabletest.Element(0xEC, make([]byte, 9000)), playabletest.Entries(playabletest.Video))), TypeVideoWebM},
		"webm with padding after its header": {join(playabletest.Header("webm"), playabletest.Element(0xEC, make([]byte, 90)), playabletest.Element(0xEC, nil), playabletest.OpenElement(playabletest.Segment, playabletest.Entries(playabletest.Audio))), TypeAudioWebM},
		"webm with nothing but padding":      {join(playabletest.Header("webm"), playabletest.Element(0xEC, make([]byte, 90))), ""},
		"webm with something else first":     {join(playabletest.Header("webm"), playabletest.Entries(playabletest.Audio), playabletest.OpenElement(playabletest.Segment, playabletest.Entries(playabletest.Audio))), ""},
		"webm with a padded name":            {join(playabletest.Header("webm\x00\x00"), playabletest.OpenElement(playabletest.Segment, playabletest.Entries(playabletest.Audio))), TypeAudioWebM},
		"webm with a padded track type":      {join(playabletest.Header("webm"), playabletest.OpenElement(playabletest.Segment, playabletest.Element(playabletest.Tracks, playabletest.Element(playabletest.TrackEntry, playabletest.Element(playabletest.TrackType, []byte{0, playabletest.Audio}))))), TypeAudioWebM},
		"webm with subtitles only":           {join(playabletest.Header("webm"), playabletest.OpenElement(playabletest.Segment, playabletest.Entries(17))), ""},
		"webm without tracks":                {join(playabletest.Header("webm"), playabletest.OpenElement(playabletest.Segment, info, cluster)), ""},
		"matroska":                           {join(playabletest.Header("matroska"), playabletest.OpenElement(playabletest.Segment, playabletest.Entries(playabletest.Video))), ""},
		"a page":                             {[]byte("<!doctype html><script>alert(1)</script>"), ""},
		"a page behind the name of a format": {[]byte("\x00\x00\x00\x18ftypmp42<!doctype html><script>alert(1)</script>"), ""},
		"a page behind the start of webm":    {[]byte("\x1a\x45\xdf\xa3<!doctype html><script>alert(1)</script>"), ""},
		"three bytes":                        {[]byte("abc"), ""},
		"nothing":                            {nil, ""},
	} {
		t.Run(name, func(t *testing.T) {
			got, reads := recognize(t, test.file)
			if got != test.want {
				t.Errorf("recognized as %q, want %q", got, test.want)
			}
			if reads > 6 {
				t.Errorf("took %d reads", reads)
			}
		})
	}
}

// Whatever a file says about itself, looking at it ends, within the bound and without a panic.
func TestRecognizeEndsOnAnyFile(t *testing.T) {
	// Every box lies a window behind the last one, and there are far more than the server reads.
	var many []byte
	for range 100 {
		many = append(many, playabletest.Box("free", make([]byte, 2*window))...)
	}
	if got, reads := recognize(t, join(playabletest.Brands("isom"), many, playabletest.Movie("soun"))); got != "" || reads > maxReads {
		t.Errorf("a file of a hundred boxes: %q after %d reads", got, reads)
	}
	for _, whole := range [][]byte{
		join(playabletest.Brands("isom", "mp42"), playabletest.Movie("soun", "vide")),
		join(playabletest.Header("webm"), playabletest.OpenElement(playabletest.Segment, playabletest.Entries(playabletest.Audio, playabletest.Video))),
	} {
		for end := range whole {
			recognize(t, whole[:end])
		}
		// One byte after the other becomes the largest and the smallest it can be.
		for at := range min(len(whole), 600) {
			for _, value := range []byte{0x00, 0x01, 0x7F, 0xFF} {
				damaged := bytes.Clone(whole)
				damaged[at] = value
				recognize(t, damaged)
			}
		}
	}
}

type failing struct{}

func (failing) ReadAt([]byte, int64) (int, error) { return 0, io.ErrUnexpectedEOF }

// A store that fails says nothing about the file: it must not be taken for one of another format.
func TestRecognizePassesOnAFailedRead(t *testing.T) {
	file := join(playabletest.Brands("isom"), playabletest.Box("mdat", make([]byte, 3*window)), playabletest.Movie("soun"))
	if got, err := Recognize(file[:window], failing{}, int64(len(file))); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Errorf("recognized as %q, error %v", got, err)
	}
}

func TestInline(t *testing.T) {
	for _, kind := range []string{TypeAudioMP4, TypeVideoMP4, TypeAudioWebM, TypeVideoWebM} {
		if !Inline(kind) || IsAudio(kind) != strings.HasPrefix(kind, "audio/") {
			t.Errorf("%s: inline %t, sound %t", kind, Inline(kind), IsAudio(kind))
		}
	}
	for _, kind := range []string{"", "text/html", "image/svg+xml", "video/x-matroska", "audio/mpeg", "application/octet-stream"} {
		if Inline(kind) || IsAudio(kind) {
			t.Errorf("%s may be played in place", kind)
		}
	}
}

func join(parts ...[]byte) []byte { return bytes.Join(parts, nil) }
