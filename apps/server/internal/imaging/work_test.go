package imaging

import (
	"bytes"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"image"
	"image/color"
	"image/gif"
	"math"
	"math/rand/v2"
	"runtime"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/imaging/imagingtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/racetest"
)

// previewBound is the bound for what the largest preview may decode into (internal/chat).
const previewBound = 100_000_000

// makers are the functions that read an image somebody uploaded, with the bounds of their callers.
var makers = map[string]func(mediaType string, data []byte) error{
	"MakeSquare": func(mediaType string, data []byte) error {
		_, _, err := MakeSquare(mediaType, data, 256, 1024)
		return err
	},
	"MakeFittedPNG": func(mediaType string, data []byte) error {
		_, err := MakeFittedPNG(mediaType, data, 128, 1024)
		return err
	},
	"MakePreview": func(mediaType string, data []byte) error {
		_, err := MakePreview(mediaType, data, 720, 540, previewBound)
		return err
	},
}

// cutOff takes the end off a JPEG: whoever decodes it finds it damaged (ErrNotAnImage), so any other answer was
// given without decoding it.
func cutOff(data []byte) []byte {
	return data[:len(data)-2]
}

// The decoder goes over the whole image for each scan of a JPEG, and a scan takes a dozen bytes: one with more
// than the bound is refused before it is decoded, whoever asks.
func TestAJPEGWithTooManyScansIsRefusedWithoutBeingDecoded(t *testing.T) {
	most, more := imagingtest.Progressive(512, 512, maxScans), cutOff(imagingtest.Progressive(512, 512, maxScans+1))
	for name, read := range makers {
		if err := read(TypeJPEG, most); err != nil {
			t.Errorf("%s: a JPEG of %d scans: %v", name, maxScans, err)
		}
		if err := read(TypeJPEG, cutOff(most)); !errors.Is(err, ErrNotAnImage) {
			t.Errorf("%s: a JPEG of %d scans that is cut off: %v, want ErrNotAnImage", name, maxScans, err)
		}
		if err := read(TypeJPEG, more); !errors.Is(err, ErrTooLarge) {
			t.Errorf("%s: a JPEG of %d scans: %v, want ErrTooLarge", name, maxScans+1, err)
		}
	}
}

// Of a large JPEG in several passes, fewer scans are too many: what counts is how many samples they go over.
func TestTheScansOfAJPEGMayGoOverOnlySoManySamples(t *testing.T) {
	racetest.SkipCostly(t)
	const side = 4000
	most := maxScannedSamples / (side * side)
	if most >= maxScans {
		t.Fatalf("%d scans of this image are within the bound: it tells nothing", most)
	}
	if _, err := MakePreview(TypeJPEG, imagingtest.Progressive(side, side, most), 720, 540, previewBound); err != nil {
		t.Errorf("%d scans of %d pixels: %v", most, side*side, err)
	}
	if _, err := MakePreview(TypeJPEG, cutOff(imagingtest.Progressive(side, side, most+1)), 720, 540, previewBound); !errors.Is(err, ErrTooLarge) {
		t.Errorf("%d scans of %d pixels: %v, want ErrTooLarge", most+1, side*side, err)
	}
}

// A JPEG that is not stored in several passes carries each component once, together or one by one. The decoder
// would take every component again and again.
func TestAJPEGInOnePassCarriesEveryComponentOnce(t *testing.T) {
	for name, read := range makers {
		for _, components := range []int{1, 3} {
			if err := read(TypeJPEG, imagingtest.Sequential(100, 80, components, 1)); err != nil {
				t.Errorf("%s: %d components, each in a scan of its own: %v", name, components, err)
			}
			if err := read(TypeJPEG, cutOff(imagingtest.Sequential(100, 80, components, 2))); !errors.Is(err, ErrTooLarge) {
				t.Errorf("%s: %d components, twice: %v, want ErrTooLarge", name, components, err)
			}
		}
		if err := read(TypeJPEG, encodeJPEG(t, filled(100, 80, color.NRGBA{R: 200, A: 255}))); err != nil {
			t.Errorf("%s: three components in one scan: %v", name, err)
		}
	}
}

// scansOf counts the scans of a JPEG as boundWork does.
func scansOf(data []byte) (scans int) {
	jpegSegments(data, func(marker byte, _ []byte) bool {
		if marker == markerSOS {
			scans++
		}
		return false
	})
	return scans
}

// The scans are counted where the decoder finds them: not in what a segment holds, such as the small image a
// camera puts into the Exif block, not behind the end of the image, and not less for what the decoder reads over.
func TestTheScansOfAJPEGAreCountedWhereTheDecoderFindsThem(t *testing.T) {
	const scans = 5
	data := imagingtest.Progressive(64, 64, scans)
	header := []byte{0xff, markerSOS, 0, 8, 1, 1, 0, 1, 63, 0x10}
	first := bytes.Index(data, header[:2])
	insert := func(at int, more ...byte) []byte {
		return append(append(bytes.Clone(data[:at]), more...), data[at:]...)
	}
	comment := append([]byte{0xff, 0xfe, 0, byte(2 + 3*len(header))}, bytes.Repeat(header, 3)...)
	for _, c := range []struct {
		name    string
		data    []byte
		decodes bool
	}{
		{"as written", data, true},
		{"with a comment full of scans before the first", insert(2, comment...), true},
		{"with a comment full of scans between two", insert(first+len(header)+2, comment...), true},
		{"with scans behind its end", append(bytes.Clone(data), bytes.Repeat(header, 3)...), true},
		{"with bytes nobody needs behind a scan", insert(first+len(header)+2, 1, 2, 3, 0xff, 0, 0xff, 0xd3), true},
		{"with fill bytes in front of a scan", insert(first, 0xff, 0xff), true},
		// Where the decoder looks for a restart marker, it reads over this; it is no segment whose length would hide
		// the scans behind it. Elsewhere it gives up.
		{"with fill bytes and a zero behind a scan", insert(first+len(header)+2, 0xff, 0xff, 0, 0xf0, 0xf0), false},
	} {
		if got := scansOf(c.data); got != scans {
			t.Errorf("%s: %d scans, want %d", c.name, got, scans)
		}
		if _, err := decode(TypeJPEG, c.data); (err == nil) != c.decodes {
			t.Errorf("%s: decoding it: %v", c.name, err)
		}
	}
}

// What stands behind the first scan says nothing about how the image is held or stored: a decoder has begun by then.
func TestOnlyWhatStandsBeforeTheFirstScanSaysHowAJPEGIsHeld(t *testing.T) {
	data := encodeJPEG(t, filled(40, 20, color.NRGBA{A: 255}))
	turned := withOrientation(data, 6)
	if orientation(turned) != 6 {
		t.Fatal("the note of the camera is not read")
	}
	note := turned[2 : len(turned)-len(data)+2]
	late := append(append(bytes.Clone(data[:len(data)-2]), note...), data[len(data)-2:]...)
	if got := orientation(late); got != 1 {
		t.Errorf("a note behind the scan counts: orientation %d", got)
	}
}

// A row of a PNG goes through the decompressor by itself: an image a pixel wide with a hundred million rows took
// twenty times as long as a square one of as many pixels. Its rows count as wider than they are.
func TestAPNGOfVeryManyNarrowRowsIsRefused(t *testing.T) {
	bound := 4 * narrowRow * 1000
	if _, err := MakePreview(TypePNG, encodePNG(t, filled(1, 1000, color.NRGBA{A: 100})), 720, 540, bound); err != nil {
		t.Errorf("1000 rows within the bound: %v", err)
	}
	if _, err := MakePreview(TypePNG, claimingPNG(t, 1, 1001), 720, 540, bound); !errors.Is(err, ErrTooLarge) {
		t.Errorf("a row more: %v, want ErrTooLarge", err)
	}
	if _, err := MakePreview(TypePNG, claimingPNG(t, 1, previewBound/4), 720, 540, previewBound); !errors.Is(err, ErrTooLarge) {
		t.Errorf("as many rows as the bound has pixels: %v, want ErrTooLarge", err)
	}
	if _, err := MakePreview(TypeJPEG, encodeJPEG(t, filled(1, 1001, color.NRGBA{A: 255})), 720, 540, bound); err != nil {
		t.Errorf("a JPEG as narrow: %v", err)
	}
}

// namingTransparent puts a chunk that names a transparent colour behind the header of a grey PNG.
func namingTransparent(data []byte) []byte {
	chunk := []byte{0, 0, 0, 2, 't', 'R', 'N', 'S', 0, 7}
	chunk = binary.BigEndian.AppendUint32(chunk, crc32.ChecksumIEEE(chunk[4:]))
	// Signature (8), then length, type, 13 bytes of content and checksum of the header.
	return append(append(bytes.Clone(data[:33]), chunk...), data[33:]...)
}

// Blocks of a JPEG that say how its colours are stored: Adobe's without a transformation names red, green and blue,
// the one of JFIF names luma and chroma whatever Adobe's says, and another in its place takes that back.
var (
	adobeRGB = []byte{0xff, 0xee, 0, 14, 'A', 'd', 'o', 'b', 'e', 0, 100, 0, 0, 0, 0, 0}
	adobeYCC = []byte{0xff, 0xee, 0, 14, 'A', 'd', 'o', 'b', 'e', 0, 100, 0, 0, 0, 0, 1}
	jfif     = []byte{0xff, 0xe0, 0, 7, 'J', 'F', 'I', 'F', 0}
	jfxx     = []byte{0xff, 0xe0, 0, 7, 'J', 'F', 'X', 'X', 0}
)

// withBlocks puts blocks in front of the first segment of a JPEG with the given marker.
func withBlocks(t *testing.T, data []byte, marker byte, blocks ...[]byte) []byte {
	t.Helper()
	at := bytes.Index(data, []byte{0xff, marker})
	if at < 0 {
		t.Fatalf("the JPEG has no marker %x", marker)
	}
	return append(append(bytes.Clone(data[:at]), bytes.Join(blocks, nil)...), data[at:]...)
}

// What the header calls grey is decoded with four channels where the PNG names a transparent colour, and a JPEG
// of red, green and blue is held twice, as it is stored and converted: the bound counts what decoding takes. Which of
// the two a JPEG is, the decoder decides at its end, after the header has named a colour model.
func TestTheBoundCountsWhatAnImageDecodesIntoBesidesItsColourModel(t *testing.T) {
	const side = 512
	grey, deep := image.NewGray(image.Rect(0, 0, side, side)), image.NewGray16(image.Rect(0, 0, side, side))
	for i := range grey.Pix {
		grey.Pix[i] = byte(i * i >> 7)
	}
	for i := range deep.Pix {
		deep.Pix[i] = byte(i * i >> 7)
	}
	const quantization, frame, scan, end = 0xdb, markerSOF0, markerSOS, markerEOI
	colours := encodeJPEG(t, filled(side, side, color.NRGBA{R: 200, A: 255}))
	named := bytes.Clone(colours)
	for i, name := range []byte("RGB") {
		// The components of the frame, three bytes each, and of the scan, two each.
		named[bytes.Index(colours, []byte{0xff, frame})+10+3*i] = name
		named[bytes.Index(colours, []byte{0xff, scan})+5+2*i] = name
	}
	interlacedGIF := encodeGIF(t, grey)
	descriptor := bytes.Index(interlacedGIF, []byte{0x2c, 0, 0, 0, 0, side & 0xff, side >> 8, side & 0xff, side >> 8})
	if descriptor < 0 {
		t.Fatal("the GIF has no frame")
	}
	interlacedGIF[descriptor+9] |= 0x40
	for _, c := range []struct {
		name      string
		mediaType string
		data      []byte
		perPixel  int
	}{
		{"a grey PNG", TypePNG, encodePNG(t, grey), 1},
		{"a grey PNG that names a transparent colour", TypePNG, namingTransparent(encodePNG(t, grey)), 4},
		{"a grey PNG of 16 bits", TypePNG, encodePNG(t, deep), 2},
		{"a grey PNG of 16 bits that names a transparent colour", TypePNG, namingTransparent(encodePNG(t, deep)), 8},
		{"a JPEG", TypeJPEG, colours, 3},
		{"a JPEG with components named R, G and B", TypeJPEG, named, 7},
		{"the same with a block of JFIF", TypeJPEG, withBlocks(t, named, quantization, jfif), 3},
		{"a JPEG that says it is red, green and blue", TypeJPEG, withBlocks(t, colours, quantization, adobeRGB), 7},
		{"a JPEG that says so only at its end", TypeJPEG, withBlocks(t, colours, end, adobeRGB), 7},
		{"a JPEG that says so once the header has been read", TypeJPEG, withBlocks(t, withBlocks(t, colours, quantization, jfif), scan, jfxx, adobeRGB), 7},
		{"a JPEG that takes it back at its end", TypeJPEG, withBlocks(t, withBlocks(t, colours, quantization, adobeRGB), end, jfif), 3},
		{"the same with a block of Adobe", TypeJPEG, withBlocks(t, withBlocks(t, colours, quantization, adobeRGB), end, adobeYCC), 3},
		{"an interlaced GIF", TypeGIF, interlacedGIF, 2},
	} {
		config, err := decodeConfig(c.mediaType, c.data)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		perPixel, err := decodedBytesPerPixel(c.mediaType, c.data, config.ColorModel)
		if err != nil || perPixel != c.perPixel {
			t.Errorf("%s: %d bytes for each pixel, %v; want %d", c.name, perPixel, err, c.perPixel)
		}
		runtime.GC()
		var before, after runtime.MemStats
		runtime.ReadMemStats(&before)
		_, err = decode(c.mediaType, c.data)
		runtime.ReadMemStats(&after)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		// Besides the pixels, a decoder takes a window for the decompressor and its codes, whatever the size.
		const besides = 128 << 10
		if allocated := after.TotalAlloc - before.TotalAlloc; allocated > uint64(c.perPixel*side*side+besides) {
			t.Errorf("%s: decoding took %d bytes for each pixel, the bound counts %d", c.name, allocated/(side*side), c.perPixel)
		}
	}
	bound := 300 * 300 * 4
	transparent := namingTransparent(encodePNG(t, image.NewGray(image.Rect(0, 0, 300, 300))))
	if _, err := MakePreview(TypePNG, transparent, 720, 540, bound); err != nil {
		t.Errorf("a grey PNG with a transparent colour at the bound: %v", err)
	}
	if _, err := MakePreview(TypePNG, transparent, 720, 540, bound-1); !errors.Is(err, ErrTooLarge) {
		t.Errorf("the same PNG beyond the bound: %v, want ErrTooLarge", err)
	}
}

// Besides the image, the decoder of a PNG keeps two of its rows. Of an image with a single row that is twice the image
// once more.
func TestTheBoundCountsTheRowsThatTheDecoderOfAPNGKeeps(t *testing.T) {
	const width = 1 << 18
	flat := encodePNG(t, filled(width, 1, color.NRGBA{R: 200, A: 100}))
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	_, err := decode(TypePNG, flat)
	runtime.ReadMemStats(&after)
	if err != nil {
		t.Fatal(err)
	}
	const counted = 3 * 4 * width
	if allocated := after.TotalAlloc - before.TotalAlloc; allocated > counted+128<<10 {
		t.Errorf("decoding took %d bytes, the bound counts %d", allocated, counted)
	}
	if _, err := MakePreview(TypePNG, flat, 720, 540, counted); err != nil {
		t.Errorf("one row at the bound: %v", err)
	}
	if _, err := MakePreview(TypePNG, flat, 720, 540, counted-1); !errors.Is(err, ErrTooLarge) {
		t.Errorf("one row beyond the bound: %v, want ErrTooLarge", err)
	}
	// Of four rows, two more are half of the image once more.
	few := encodePNG(t, filled(1000, 4, color.NRGBA{R: 200, A: 100}))
	if _, err := MakePreview(TypePNG, few, 720, 540, 6*4*1000); err != nil {
		t.Errorf("four rows at the bound: %v", err)
	}
	if _, err := MakePreview(TypePNG, few, 720, 540, 6*4*1000-1); !errors.Is(err, ErrTooLarge) {
		t.Errorf("four rows beyond the bound: %v, want ErrTooLarge", err)
	}
	// Of an ordinary image the two rows are next to nothing: one of 25 megapixels stays within the bound. What the
	// test hands over has only its header, which the decoder finds out: it was let through.
	if _, err := MakePreview(TypePNG, claimingPNG(t, 5000, 5000), 720, 540, previewBound); !errors.Is(err, ErrNotAnImage) {
		t.Errorf("25 megapixels: %v, want ErrNotAnImage", err)
	}
}

// photo is what an ordinary image is to an encoder: shades that change slowly, and a little noise.
func photo(width, height int) *image.Gray {
	img := image.NewGray(image.Rect(0, 0, width, height))
	random := rand.New(rand.NewPCG(1, 2))
	for y := range height {
		for x := range width {
			img.Pix[y*img.Stride+x] = byte(x/8+y/5) + byte(random.UintN(4))
		}
	}
	return img
}

func encodeGIF(t *testing.T, img image.Image) []byte {
	t.Helper()
	var out bytes.Buffer
	if err := gif.Encode(&out, img, nil); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

// No image that is taken costs far more than an ordinary one of its format and size: the most expensive ones there
// are within the bounds, each against its like. Compared, not timed, so that it holds on a busy machine; before the
// scans were counted, the factor for a JPEG of 256 KiB was about 1000.
func TestNoAcceptedImageCostsFarMoreThanAnOrdinaryOneOfItsSize(t *testing.T) {
	racetest.SkipCostly(t)
	const (
		mostExpensive = 15
		side          = 1024
		large         = 4000
		rows          = 1 << 18
	)
	scans := maxScannedSamples / (large * large)
	for _, c := range []struct {
		name               string
		mediaType          string
		costly, ordinary   []byte
		width, height      int
		mostBytes, mostRAM int
	}{
		{"a JPEG with as many scans as it may have", TypeJPEG, imagingtest.Progressive(side, side, maxScans), encodeJPEG(t, photo(side, side)), side, side, 512 << 10, previewBound},
		{"a large JPEG whose scans go over as much as they may", TypeJPEG, imagingtest.Progressive(large, large, scans), encodeJPEG(t, photo(large, large)), large, large, 25 << 20, previewBound},
		{"a JPEG with each component in a scan of its own", TypeJPEG, imagingtest.Sequential(side, side, 3, 1), encodeJPEG(t, photo(side, side)), side, side, 512 << 10, previewBound},
		{"a PNG full of blocks without content", TypePNG, imagingtest.EmptyBlocks(side, side, 512<<10), encodePNG(t, photo(side, side)), side, side, 512 << 10, previewBound},
		{"a PNG of narrow rows", TypePNG, imagingtest.EmptyBlocks(1, rows, 0), encodePNG(t, photo(2048, rows*narrowRow/2048)), 1, rows, 25 << 20, rows * narrowRow},
		{"a GIF with a code for each pixel", TypeGIF, imagingtest.SinglePixels(side, side), encodeGIF(t, photo(side, side)), side, side, 25 << 20, previewBound},
		// Random pixels, and a gradient, 160 by 120 each, made with cwebp (libwebp 1.6) at quality 100 and 80.
		{"a WebP that says all it can about every pixel", TypeWebP, readTestdata(t, "noise.webp"), readTestdata(t, "smooth.webp"), 160, 120, 25 << 20, previewBound},
	} {
		if config, err := decodeConfig(c.mediaType, c.costly); err != nil || config.Width != c.width || config.Height != c.height || len(c.costly) > c.mostBytes {
			t.Fatalf("%s: %dx%d in %d bytes, %v", c.name, config.Width, config.Height, len(c.costly), err)
		}
		// The fastest of a few runs, taken in turn: whatever else the machine does hits both.
		costly, ordinary := time.Duration(math.MaxInt64), time.Duration(math.MaxInt64)
		for range 3 {
			for _, run := range []struct {
				data []byte
				best *time.Duration
			}{{c.costly, &costly}, {c.ordinary, &ordinary}} {
				started := time.Now()
				if _, err := MakePreview(c.mediaType, run.data, 720, 540, c.mostRAM); err != nil {
					t.Fatalf("%s: %v", c.name, err)
				}
				*run.best = min(*run.best, time.Since(started))
			}
		}
		factor := float64(costly) / float64(ordinary)
		t.Logf("%s: %.1f times an ordinary one (%v, %v)", c.name, factor, costly, ordinary)
		if factor > mostExpensive {
			t.Errorf("%s costs %.0f times as much as an ordinary one of its size (%v, %v), want at most %d times", c.name, factor, costly, ordinary, mostExpensive)
		}
	}
}
