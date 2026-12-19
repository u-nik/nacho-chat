package imaging

import (
	"bytes"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// decodedBound is the bound for the bytes a preview may decode into in the tests that are not about it.
const decodedBound = 16_000_000

func filled(width, height int, fill color.NRGBA) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	for y := range height {
		for x := range width {
			img.SetNRGBA(x, y, fill)
		}
	}
	return img
}

func encodePNG(t *testing.T, img image.Image) []byte {
	t.Helper()
	var out bytes.Buffer
	if err := png.Encode(&out, img); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func encodeJPEG(t *testing.T, img image.Image) []byte {
	t.Helper()
	var out bytes.Buffer
	if err := jpeg.Encode(&out, img, &jpeg.Options{Quality: 95}); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

// withOrientation puts an Exif block in front of a JPEG that says how the camera was held.
func withOrientation(data []byte, turn byte) []byte {
	exif := []byte{
		'E', 'x', 'i', 'f', 0, 0,
		'M', 'M', 0, 42, 0, 0, 0, 8,
		0, 1,
		0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, turn, 0, 0,
		0, 0, 0, 0,
	}
	length := len(exif) + 2
	segment := append([]byte{0xff, 0xe1, byte(length >> 8), byte(length)}, exif...)
	return append(append(append([]byte{}, data[:2]...), segment...), data[2:]...)
}

// claimingPNG is a PNG of a single pixel whose header claims the given size, with a valid checksum: a
// reader of the header believes it, a decoder runs out of pixels.
func claimingPNG(t *testing.T, width, height uint32) []byte {
	t.Helper()
	data := encodePNG(t, filled(1, 1, color.NRGBA{A: 255}))
	// Signature (8), length of the header chunk (4), its type (4), then width and height; the checksum
	// covers type and content and follows the 13 bytes of content.
	binary.BigEndian.PutUint32(data[16:], width)
	binary.BigEndian.PutUint32(data[20:], height)
	binary.BigEndian.PutUint32(data[29:], crc32.ChecksumIEEE(data[12:29]))
	config, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || config.Width != int(width) || config.Height != int(height) {
		t.Fatalf("the forged header reads as %dx%d, %v", config.Width, config.Height, err)
	}
	return data
}

// asProgressive marks a JPEG as stored in several passes, without changing anything else.
func asProgressive(t *testing.T, data []byte) []byte {
	t.Helper()
	marked := bytes.Clone(data)
	at := bytes.Index(marked, []byte{0xff, markerSOF0})
	if at < 0 {
		t.Fatal("the JPEG has no baseline frame")
	}
	marked[at+1] = markerSOF2
	if !progressive(marked) || progressive(data) {
		t.Fatal("the mark is not read")
	}
	return marked
}

// What decoding an image takes depends on its depth, not only on its pixels: 16 bits per channel take
// twice the bytes, and a JPEG in several passes keeps its coefficients besides the image.
func TestThePreviewBoundCountsTheBytesAnImageDecodesInto(t *testing.T) {
	bound := 300 * 300 * 4
	if _, err := MakePreview(TypePNG, encodePNG(t, filled(300, 300, color.NRGBA{A: 255})), 720, 540, bound); err != nil {
		t.Errorf("8 bits per channel at the bound: %v", err)
	}
	deep := func(width, height int) []byte {
		img := image.NewNRGBA64(image.Rect(0, 0, width, height))
		for i := 6; i < len(img.Pix); i += 8 {
			img.Pix[i], img.Pix[i+1] = 0xff, 0xff
		}
		return encodePNG(t, img)
	}
	if _, err := MakePreview(TypePNG, deep(300, 300), 720, 540, bound); !errors.Is(err, ErrTooLarge) {
		t.Errorf("16 bits per channel, as many pixels: %v, want ErrTooLarge", err)
	}
	if _, err := MakePreview(TypePNG, deep(300, 150), 720, 540, bound); err != nil {
		t.Errorf("16 bits per channel, half the pixels: %v", err)
	}

	baseline := encodeJPEG(t, filled(300, 300, color.NRGBA{R: 200, A: 255}))
	if _, err := MakePreview(TypeJPEG, baseline, 720, 540, bound); err != nil {
		t.Errorf("a baseline JPEG below the bound: %v", err)
	}
	if _, err := MakePreview(TypeJPEG, asProgressive(t, baseline), 720, 540, bound); !errors.Is(err, ErrTooLarge) {
		t.Errorf("the same JPEG in several passes: %v, want ErrTooLarge", err)
	}
}

// The frame that says whether a JPEG is stored in several passes is read where the decoder reads it. Fill
// bytes, bytes between segments and restart markers move no frame into view or out of it: a comment
// behind a fill byte, full of baseline frames, does not hide a progressive JPEG.
func TestTheFrameOfAJPEGIsReadWhereTheDecoderReadsIt(t *testing.T) {
	baseline := encodeJPEG(t, filled(300, 300, color.NRGBA{R: 200, A: 255}))
	inFront := func(data []byte, bytes ...byte) []byte {
		return append(append(append([]byte{}, data[:2]...), bytes...), data[2:]...)
	}
	// A comment of the largest length (0xffff), whose content repeats a baseline frame without content.
	comment := append([]byte{0xff, 0xfe, 0xff, 0xff}, bytes.Repeat([]byte{0xff, markerSOF0, 0, 2}, 1<<14)[:0xffff-2]...)
	disguised := inFront(asProgressive(t, baseline), append([]byte{0xff}, comment...)...)
	cases := []struct {
		name        string
		data        []byte
		progressive bool
	}{
		{"baseline", baseline, false},
		{"in several passes", asProgressive(t, baseline), true},
		{"in several passes, behind a fill byte and a comment full of baseline frames", disguised, true},
		{"baseline, behind fill bytes", inFront(baseline, 0xff, 0xff), false},
		{"baseline, behind bytes that are no marker", inFront(baseline, 0x00, 0x12), false},
		{"baseline, behind an escaped 0xff and a restart marker", inFront(baseline, 0xff, 0x00, 0xff, 0xd0), false},
	}
	for _, c := range cases {
		if _, err := jpeg.DecodeConfig(bytes.NewReader(c.data)); err != nil {
			t.Fatalf("%s: the decoder does not read it: %v", c.name, err)
		}
		if got := progressive(c.data); got != c.progressive {
			t.Errorf("%s: progressive = %v, want %v", c.name, got, c.progressive)
		}
	}
	if _, err := MakePreview(TypeJPEG, disguised, 720, 540, 300*300*4); !errors.Is(err, ErrTooLarge) {
		t.Errorf("the disguised JPEG: %v, want ErrTooLarge", err)
	}
}

// behindVP8X puts a lossless WebP behind the header of the extended format, which names no alpha.
func behindVP8X(t *testing.T, data []byte) []byte {
	t.Helper()
	config, err := decodeConfig(TypeWebP, data)
	if err != nil || string(data[12:16]) != "VP8L" {
		t.Fatalf("not a lossless WebP: %v", err)
	}
	w, h := config.Width-1, config.Height-1
	header := []byte{'V', 'P', '8', 'X', 10, 0, 0, 0, 0, 0, 0, 0, byte(w), byte(w >> 8), byte(w >> 16), byte(h), byte(h >> 8), byte(h >> 16)}
	body := append(append([]byte("WEBP"), header...), data[12:]...)
	out := binary.LittleEndian.AppendUint32([]byte("RIFF"), uint32(len(body)))
	return append(out, body...)
}

// withRawAlpha gives a lossy WebP an alpha channel that is stored uncompressed.
func withRawAlpha(t *testing.T, data []byte) []byte {
	t.Helper()
	config, err := decodeConfig(TypeWebP, data)
	if err != nil || string(data[12:16]) != "VP8 " {
		t.Fatalf("not a simple lossy WebP: %v", err)
	}
	w, h := config.Width-1, config.Height-1
	header := []byte{'V', 'P', '8', 'X', 10, 0, 0, 0, 0x10, 0, 0, 0, byte(w), byte(w >> 8), byte(w >> 16), byte(h), byte(h >> 8), byte(h >> 16)}
	// Compression 0, then a byte per pixel, padded to an even length.
	alpha := make([]byte, 1+config.Width*config.Height)
	for i := 1; i < len(alpha); i++ {
		alpha[i] = byte(i)
	}
	chunk := binary.LittleEndian.AppendUint32([]byte("ALPH"), uint32(len(alpha)))
	chunk = append(chunk, alpha...)
	if len(alpha)%2 == 1 {
		chunk = append(chunk, 0)
	}
	body := append(append(append([]byte("WEBP"), header...), chunk...), data[12:]...)
	out := binary.LittleEndian.AppendUint32([]byte("RIFF"), uint32(len(body)))
	return append(out, body...)
}

// readTestdata reads a picture of testdata. The stills were made from one pattern with cwebp, the
// animations from two frames with img2webp (libwebp 1.6).
func readTestdata(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	return data
}

// A WebP gets a preview in the worker only where its header bounds what decoding takes: lossy, with an
// alpha channel only if that is uncompressed. What the lossless decoder needs (also for a compressed alpha
// channel) no header tells, whatever colour model it names, and neither does the header of an animation:
// such a WebP is unbounded, and only a process of its own decodes it.
func TestAWebPGetsAPreviewInTheWorkerOnlyWhereItsHeaderBoundsTheDecoding(t *testing.T) {
	read := func(name string) []byte { return readTestdata(t, name) }
	lossy, lossless := read("lossy.webp"), read("lossless.webp")
	for _, c := range []struct {
		name string
		data []byte
	}{
		{"lossy", lossy},
		{"lossy with an uncompressed alpha channel", withRawAlpha(t, lossy)},
	} {
		config, err := decodeConfig(TypeWebP, c.data)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		perPixel, err := decodedBytesPerPixel(TypeWebP, c.data, config.ColorModel)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		runtime.GC()
		var before, after runtime.MemStats
		runtime.ReadMemStats(&before)
		_, err = decode(TypeWebP, c.data)
		runtime.ReadMemStats(&after)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		// Besides the pixels, the decoder copies the compressed image.
		bound := uint64(perPixel*config.Width*config.Height + len(c.data))
		if allocated := after.TotalAlloc - before.TotalAlloc; allocated > bound {
			t.Errorf("%s: decoding took %d bytes, the bound counts %d", c.name, allocated, bound)
		}
		if _, err := MakePreview(TypeWebP, c.data, 720, 540, decodedBound); err != nil {
			t.Errorf("%s: %v", c.name, err)
		}
		// The bound counts the copy as well: Room for the pixels alone is not enough.
		need := perPixel*config.Width*config.Height + len(c.data)
		if _, err := MakePreview(TypeWebP, c.data, 720, 540, need-1); !errors.Is(err, ErrTooLarge) {
			t.Errorf("%s with room for one byte less than pixels and copy: %v, want ErrTooLarge", c.name, err)
		}
		if _, err := MakePreview(TypeWebP, c.data, 720, 540, need); err != nil {
			t.Errorf("%s with room for pixels and copy: %v", c.name, err)
		}
	}

	// A chunk that claims 8 MB more than the file has, below what the decoder refuses: It would allocate for
	// the claim before it notices. The header itself reads.
	claiming := bytes.Clone(lossy)
	extra := uint32(1 << 23)
	binary.LittleEndian.PutUint32(claiming[4:], binary.LittleEndian.Uint32(lossy[4:])+extra)
	binary.LittleEndian.PutUint32(claiming[16:], binary.LittleEndian.Uint32(lossy[16:])+extra)
	config, err := decodeConfig(TypeWebP, claiming)
	if err != nil {
		t.Fatalf("the header of the claiming WebP does not read: %v", err)
	}
	if _, err := decodedBytesPerPixel(TypeWebP, claiming, config.ColorModel); !errors.Is(err, ErrNotAnImage) {
		t.Errorf("a chunk that claims more than the file has: %v, want ErrNotAnImage", err)
	}
	// An animation has no image chunk at the top, and its header does not bound its frames: it is decoded
	// in a process of its own (MakeWebPPreview). Its header reads all the same.
	moving := animation(t, 640, 480, 0, 0, lossy)
	config, err = decodeConfig(TypeWebP, moving)
	if err != nil {
		t.Fatalf("the header of the animation does not read: %v", err)
	}
	if _, err := decodedBytesPerPixel(TypeWebP, moving, config.ColorModel); !errors.Is(err, ErrUnbounded) {
		t.Errorf("an animation: %v, want ErrUnbounded", err)
	}
	for _, c := range []struct {
		name string
		data []byte
		want error
	}{
		{"lossless", lossless, ErrUnbounded},
		{"lossless behind a header that names no alpha", behindVP8X(t, lossless), ErrUnbounded},
		{"lossy with a compressed alpha channel", read("lossy-with-alpha.webp"), ErrUnbounded},
		{"lossy with a chunk that claims more than the file has", claiming, ErrNotAnImage},
		{"an animation of one lossy frame", moving, ErrUnbounded},
		{"an animation made with img2webp", read("animated.webp"), ErrUnbounded},
	} {
		if _, err := MakePreview(TypeWebP, c.data, 720, 540, decodedBound); !errors.Is(err, c.want) {
			t.Errorf("%s: %v, want %v", c.name, err, c.want)
		}
	}
}

// Scaling a large image down keeps no buffer the size of the image: the scaler that looks good gets an
// image of twice the target size at most. Nor does it allocate for every pixel on the way.
func TestScalingALargeImageDownKeepsItsBuffersSmall(t *testing.T) {
	source := image.NewGray(image.Rect(0, 0, 4000, 4000))
	target := image.NewNRGBA(image.Rect(0, 0, 540, 540))
	runtime.GC()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	scaleInto(target, source, source.Bounds())
	runtime.ReadMemStats(&after)
	// In one step, the scaler alone took 540 x 4000 x 32 bytes, about 69 MB. In two, it takes 540 x 1080
	// x 32 bytes, about 19 MB, besides the 5 MB of the image halfway.
	if allocated := after.TotalAlloc - before.TotalAlloc; allocated > 30_000_000 {
		t.Errorf("scaling took %d MB", allocated/1_000_000)
	}
	if allocations := after.Mallocs - before.Mallocs; allocations > 100 {
		t.Errorf("scaling allocated %d times", allocations)
	}
}

func TestALargeImageIsScaledDownToFitAndKeepsItsProportions(t *testing.T) {
	preview, err := MakePreview(TypeJPEG, encodeJPEG(t, filled(1600, 400, color.NRGBA{R: 200, A: 255})), 720, 540, decodedBound)
	if err != nil {
		t.Fatalf("MakePreview: %v", err)
	}
	if preview.Width != 1600 || preview.Height != 400 {
		t.Errorf("image = %dx%d, want 1600x400", preview.Width, preview.Height)
	}
	if preview.PreviewWidth != 720 || preview.PreviewHeight != 180 {
		t.Errorf("preview = %dx%d, want 720x180", preview.PreviewWidth, preview.PreviewHeight)
	}
	if preview.ContentType != TypeJPEG {
		t.Errorf("an opaque image becomes %s, want a JPEG", preview.ContentType)
	}
	decoded, err := jpeg.Decode(bytes.NewReader(preview.Data))
	if err != nil || decoded.Bounds().Dx() != 720 || decoded.Bounds().Dy() != 180 {
		t.Errorf("the preview does not decode to its size: %v", err)
	}

	tall, err := MakePreview(TypePNG, encodePNG(t, filled(300, 1500, color.NRGBA{G: 200, A: 255})), 720, 540, decodedBound)
	if err != nil || tall.PreviewWidth != 108 || tall.PreviewHeight != 540 {
		t.Errorf("tall preview = %dx%d, %v; want 108x540", tall.PreviewWidth, tall.PreviewHeight, err)
	}
}

func TestASmallImageKeepsItsSizeAndATransparentOneStaysTransparent(t *testing.T) {
	preview, err := MakePreview(TypePNG, encodePNG(t, filled(40, 30, color.NRGBA{B: 255, A: 100})), 720, 540, decodedBound)
	if err != nil {
		t.Fatalf("MakePreview: %v", err)
	}
	if preview.PreviewWidth != 40 || preview.PreviewHeight != 30 {
		t.Errorf("preview = %dx%d, want the size of the image", preview.PreviewWidth, preview.PreviewHeight)
	}
	if preview.ContentType != TypePNG {
		t.Fatalf("a transparent image becomes %s, want a PNG", preview.ContentType)
	}
	decoded, err := png.Decode(bytes.NewReader(preview.Data))
	if err != nil {
		t.Fatal(err)
	}
	if _, _, _, alpha := decoded.At(5, 5).RGBA(); alpha == 0xffff {
		t.Error("the preview lost its transparency")
	}
}

func TestOfAnAnimationThePreviewShowsTheFirstFrame(t *testing.T) {
	palette := color.Palette{color.NRGBA{R: 255, A: 255}, color.NRGBA{B: 255, A: 255}}
	first := image.NewPaletted(image.Rect(0, 0, 20, 10), palette)
	second := image.NewPaletted(image.Rect(0, 0, 20, 10), palette)
	for i := range second.Pix {
		second.Pix[i] = 1
	}
	var out bytes.Buffer
	if err := gif.EncodeAll(&out, &gif.GIF{Image: []*image.Paletted{first, second}, Delay: []int{10, 10}}); err != nil {
		t.Fatal(err)
	}
	preview, err := MakePreview(TypeGIF, out.Bytes(), 720, 540, decodedBound)
	if err != nil {
		t.Fatalf("MakePreview: %v", err)
	}
	decoded, _, err := image.Decode(bytes.NewReader(preview.Data))
	if err != nil {
		t.Fatal(err)
	}
	if r, _, b, _ := decoded.At(3, 3).RGBA(); r < 0xc000 || b > 0x4000 {
		t.Errorf("the preview is not the first frame: r=%x b=%x", r, b)
	}
}

func TestAPhotoTakenUprightStandsUprightInThePreview(t *testing.T) {
	// Stored lying on its side: left half red, right half blue. Held as orientation 6 says, the red half is on top.
	stored := filled(200, 100, color.NRGBA{R: 255, A: 255})
	for y := range 100 {
		for x := 100; x < 200; x++ {
			stored.SetNRGBA(x, y, color.NRGBA{B: 255, A: 255})
		}
	}
	preview, err := MakePreview(TypeJPEG, withOrientation(encodeJPEG(t, stored), 6), 720, 540, decodedBound)
	if err != nil {
		t.Fatalf("MakePreview: %v", err)
	}
	if preview.Width != 100 || preview.Height != 200 || preview.PreviewWidth != 100 || preview.PreviewHeight != 200 {
		t.Fatalf("image %dx%d, preview %dx%d; want both 100x200", preview.Width, preview.Height, preview.PreviewWidth, preview.PreviewHeight)
	}
	decoded, err := jpeg.Decode(bytes.NewReader(preview.Data))
	if err != nil {
		t.Fatal(err)
	}
	if r, _, b, _ := decoded.At(50, 20).RGBA(); r < 0xc000 || b > 0x4000 {
		t.Errorf("top of the preview is not red: r=%x b=%x", r, b)
	}
	if r, _, b, _ := decoded.At(50, 180).RGBA(); b < 0xc000 || r > 0x4000 {
		t.Errorf("bottom of the preview is not blue: r=%x b=%x", r, b)
	}

	// A wide photo held upright fits the box as a viewer sees it, not as it is stored.
	wide, err := MakePreview(TypeJPEG, withOrientation(encodeJPEG(t, filled(1440, 400, color.NRGBA{A: 255})), 6), 720, 540, decodedBound)
	if err != nil || wide.PreviewWidth != 150 || wide.PreviewHeight != 540 {
		t.Errorf("turned preview = %dx%d, %v; want 150x540", wide.PreviewWidth, wide.PreviewHeight, err)
	}
}

func TestEveryOrientationACameraNotesMovesEachCornerToItsPlace(t *testing.T) {
	// A 2x1 image: left pixel red, right pixel blue.
	source := image.NewNRGBA(image.Rect(0, 0, 2, 1))
	red, blue := color.NRGBA{R: 255, A: 255}, color.NRGBA{B: 255, A: 255}
	source.SetNRGBA(0, 0, red)
	source.SetNRGBA(1, 0, blue)
	// Where the red pixel ends up, and the size of the result.
	want := map[int][4]int{
		1: {0, 0, 2, 1}, 2: {1, 0, 2, 1}, 3: {1, 0, 2, 1}, 4: {0, 0, 2, 1},
		5: {0, 0, 1, 2}, 6: {0, 0, 1, 2}, 7: {0, 1, 1, 2}, 8: {0, 1, 1, 2},
	}
	for turn, expected := range want {
		out := turned(source, turn)
		if out.Bounds().Dx() != expected[2] || out.Bounds().Dy() != expected[3] {
			t.Errorf("orientation %d: size %v, want %dx%d", turn, out.Bounds(), expected[2], expected[3])
			continue
		}
		if out.NRGBAAt(expected[0], expected[1]) != red {
			t.Errorf("orientation %d: the red pixel is not at %d,%d", turn, expected[0], expected[1])
		}
	}
}

func TestWhatIsNoImageOrClaimsTooManyPixelsIsRefusedBeforeItIsDecoded(t *testing.T) {
	if _, err := MakePreview(TypePNG, []byte("<svg onload=alert(1)>"), 720, 540, decodedBound); !errors.Is(err, ErrNotAnImage) {
		t.Errorf("text as PNG: %v, want ErrNotAnImage", err)
	}
	if _, err := MakePreview("image/svg+xml", []byte("<svg/>"), 720, 540, decodedBound); !errors.Is(err, ErrNotAnImage) {
		t.Errorf("an unknown type: %v, want ErrNotAnImage", err)
	}
	damaged := encodePNG(t, filled(50, 50, color.NRGBA{A: 255}))
	if _, err := MakePreview(TypePNG, damaged[:len(damaged)/2], 720, 540, decodedBound); !errors.Is(err, ErrNotAnImage) {
		t.Errorf("half a PNG: %v, want ErrNotAnImage", err)
	}
	if _, err := MakePreview(TypePNG, encodePNG(t, filled(300, 300, color.NRGBA{A: 255})), 720, 540, 300*300*4-1); !errors.Is(err, ErrTooLarge) {
		t.Errorf("more pixels than allowed: %v, want ErrTooLarge", err)
	}
	// A header that claims a large image, with no pixels behind it. Decoding it would find the pixels
	// missing (ErrNotAnImage); only the check of the header knows it is too large.
	if _, err := MakePreview(TypePNG, claimingPNG(t, 8000, 8000), 720, 540, decodedBound); !errors.Is(err, ErrTooLarge) {
		t.Errorf("a header that claims 8000x8000: %v, want ErrTooLarge", err)
	}
	if !Inline(TypeWebP) || Inline("image/svg+xml") || Inline("text/html") {
		t.Error("only PNG, JPEG, GIF and WebP are shown in place")
	}
}

// halves is an image whose left half is red and whose right half is blue, with a green stripe of the
// given width through the middle from top to bottom.
func halves(width, height, stripe int) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	for y := range height {
		for x := range width {
			switch {
			case x >= (width-stripe)/2 && x < (width+stripe)/2:
				img.SetNRGBA(x, y, color.NRGBA{G: 255, A: 255})
			case x < width/2:
				img.SetNRGBA(x, y, color.NRGBA{R: 255, A: 255})
			default:
				img.SetNRGBA(x, y, color.NRGBA{B: 255, A: 255})
			}
		}
	}
	return img
}

func decoded(t *testing.T, contentType string, data []byte) image.Image {
	t.Helper()
	img, err := decode(contentType, data)
	if err != nil {
		t.Fatalf("what was made is no %s: %v", contentType, err)
	}
	return img
}

// The picture of an account or a space is the middle of what was uploaded, as a square: of a wide image
// the sides go, and what is left is scaled down.
func TestASquareIsTheMiddleOfTheImageScaledDown(t *testing.T) {
	contentType, data, err := MakeSquare(TypePNG, encodePNG(t, halves(900, 300, 300)), 256, 1024)
	if err != nil {
		t.Fatal(err)
	}
	if contentType != TypeJPEG {
		t.Errorf("an image without transparent parts became %s, want a JPEG", contentType)
	}
	square := decoded(t, contentType, data)
	if size := square.Bounds().Size(); size.X != 256 || size.Y != 256 {
		t.Fatalf("size = %v, want 256 by 256", size)
	}
	// The stripe filled the middle third of the image: it is all that is left.
	for _, point := range []image.Point{{10, 10}, {128, 128}, {245, 245}} {
		r, g, b, _ := square.At(point.X, point.Y).RGBA()
		if g < 0xc000 || r > 0x4000 || b > 0x4000 {
			t.Errorf("pixel %v is (%x, %x, %x), want the green of the middle", point, r, g, b)
		}
	}
}

// A small image keeps its size instead of being blown up, and one with transparent parts keeps them.
func TestASmallSquareKeepsItsSizeAndItsTransparency(t *testing.T) {
	contentType, data, err := MakeSquare(TypePNG, encodePNG(t, filled(60, 40, color.NRGBA{R: 200, A: 100})), 256, 1024)
	if err != nil {
		t.Fatal(err)
	}
	if contentType != TypePNG {
		t.Errorf("an image with transparent parts became %s, want a PNG", contentType)
	}
	square := decoded(t, contentType, data)
	if size := square.Bounds().Size(); size.X != 40 || size.Y != 40 {
		t.Errorf("size = %v, want 40 by 40", size)
	}
	if _, _, _, alpha := square.At(20, 20).RGBA(); alpha == 0xffff {
		t.Error("the picture lost its transparency")
	}
}

// A photo taken upright stands upright in the picture: what the camera noted is applied, and the note is
// gone with everything else the file carried.
func TestASquareOfAPhotoTakenUprightStandsUpright(t *testing.T) {
	// Stored lying on its side: the top of what the viewer sees is the right edge of what is stored.
	stored := image.NewNRGBA(image.Rect(0, 0, 400, 200))
	for y := range 200 {
		for x := range 400 {
			if x >= 300 {
				stored.SetNRGBA(x, y, color.NRGBA{R: 255, A: 255})
			} else {
				stored.SetNRGBA(x, y, color.NRGBA{B: 255, A: 255})
			}
		}
	}
	contentType, data, err := MakeSquare(TypeJPEG, withOrientation(encodeJPEG(t, stored), 6), 100, 1024)
	if err != nil {
		t.Fatal(err)
	}
	if orientation(data) != 1 {
		t.Error("the picture still carries the note of the camera")
	}
	square := decoded(t, contentType, data)
	// The middle 200 by 200 of the stored image holds only blue: the red edge is cut off either way. What
	// tells the turn is a mark of its own.
	if r, _, b, _ := square.At(50, 50).RGBA(); b < 0xc000 || r > 0x4000 {
		t.Errorf("the middle is (%x, _, %x), want blue", r, b)
	}
}

func TestASquareTurnsWithTheNoteOfTheCamera(t *testing.T) {
	// A square image with a red top edge as stored. Orientation 6 means: turn it a quarter clockwise to
	// see it upright, so the red edge ends up on the right.
	stored := image.NewNRGBA(image.Rect(0, 0, 200, 200))
	for y := range 200 {
		for x := range 200 {
			if y < 50 {
				stored.SetNRGBA(x, y, color.NRGBA{R: 255, A: 255})
			} else {
				stored.SetNRGBA(x, y, color.NRGBA{B: 255, A: 255})
			}
		}
	}
	contentType, data, err := MakeSquare(TypeJPEG, withOrientation(encodeJPEG(t, stored), 6), 200, 1024)
	if err != nil {
		t.Fatal(err)
	}
	square := decoded(t, contentType, data)
	if r, _, b, _ := square.At(190, 100).RGBA(); r < 0xc000 || b > 0x4000 {
		t.Errorf("the right edge is (%x, _, %x), want the red that was on top", r, b)
	}
	if r, _, b, _ := square.At(100, 10).RGBA(); b < 0xc000 || r > 0x4000 {
		t.Errorf("the top is (%x, _, %x), want blue", r, b)
	}
}

// Only PNG and JPEG become pictures, and only below the bound for a side: the check reads the header, so
// an image that claims more is never decoded.
func TestWhatIsNoPictureOrHasTooLongASideIsRefused(t *testing.T) {
	var animation bytes.Buffer
	frame := image.NewPaletted(image.Rect(0, 0, 10, 10), color.Palette{color.Black, color.White})
	if err := gif.EncodeAll(&animation, &gif.GIF{Image: []*image.Paletted{frame}, Delay: []int{0}}); err != nil {
		t.Fatal(err)
	}
	valid := encodePNG(t, filled(20, 20, color.NRGBA{A: 255}))
	cases := []struct {
		name      string
		mediaType string
		data      []byte
		want      error
	}{
		{"text", "text/plain; charset=utf-8", []byte("no image"), ErrNotAnImage},
		{"a GIF", TypeGIF, animation.Bytes(), ErrNotAnImage},
		{"a PNG that is cut off", TypePNG, valid[:len(valid)/2], ErrNotAnImage},
		{"a PNG under the name of a JPEG", TypeJPEG, valid, ErrNotAnImage},
		{"a PNG that is too wide", TypePNG, encodePNG(t, filled(1025, 4, color.NRGBA{A: 255})), ErrTooLarge},
		{"a PNG that is too high", TypePNG, encodePNG(t, filled(4, 1025, color.NRGBA{A: 255})), ErrTooLarge},
	}
	for _, c := range cases {
		if _, _, err := MakeSquare(c.mediaType, c.data, 256, 1024); !errors.Is(err, c.want) {
			t.Errorf("%s: err = %v, want %v", c.name, err, c.want)
		}
	}
	if _, _, err := MakeSquare(TypePNG, encodePNG(t, filled(1024, 1024, color.NRGBA{A: 255})), 256, 1024); err != nil {
		t.Errorf("an image of exactly the bound: %v", err)
	}
	// Only the header says the image is too large; decoding it would find the pixels missing.
	if _, _, err := MakeSquare(TypePNG, claimingPNG(t, 4096, 4096), 256, 1024); !errors.Is(err, ErrTooLarge) {
		t.Errorf("a header that claims 4096x4096: err = %v, want ErrTooLarge", err)
	}
}

// The picture of an emoji is always a PNG that fits into the box with the proportions of the image, from every format a
// browser shows in place; of a GIF it is the first frame.
func TestAnEmojiIsAPNGThatFitsTheBoxWithItsProportions(t *testing.T) {
	palette := color.Palette{color.NRGBA{R: 255, A: 255}, color.NRGBA{B: 255, A: 255}}
	first := image.NewPaletted(image.Rect(0, 0, 300, 150), palette)
	second := image.NewPaletted(image.Rect(0, 0, 300, 150), palette)
	for i := range second.Pix {
		second.Pix[i] = 1
	}
	var animation bytes.Buffer
	if err := gif.EncodeAll(&animation, &gif.GIF{Image: []*image.Paletted{first, second}, Delay: []int{10, 10}}); err != nil {
		t.Fatal(err)
	}
	lossy := readTestdata(t, "lossy.webp")
	lossyConfig, err := decodeConfig(TypeWebP, lossy)
	if err != nil {
		t.Fatal(err)
	}
	lossyWidth, lossyHeight := fit(lossyConfig.Width, lossyConfig.Height, 128, 128)
	cases := []struct {
		name          string
		mediaType     string
		data          []byte
		width, height int
	}{
		{"a wide PNG", TypePNG, encodePNG(t, filled(400, 200, color.NRGBA{G: 255, A: 255})), 128, 64},
		{"a high JPEG", TypeJPEG, encodeJPEG(t, filled(100, 500, color.NRGBA{G: 255, A: 255})), 25, 128},
		{"a small PNG", TypePNG, encodePNG(t, filled(32, 24, color.NRGBA{G: 255, A: 128})), 32, 24},
		{"the first frame of a GIF", TypeGIF, animation.Bytes(), 128, 64},
		{"a lossy WebP", TypeWebP, lossy, lossyWidth, lossyHeight},
	}
	for _, c := range cases {
		data, err := MakeFittedPNG(c.mediaType, c.data, 128, 1024)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if !bytes.HasPrefix(data, []byte("\x89PNG")) {
			t.Fatalf("%s: not a PNG", c.name)
		}
		img, err := png.Decode(bytes.NewReader(data))
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if got := img.Bounds(); got.Dx() != c.width || got.Dy() != c.height {
			t.Errorf("%s: %dx%d, want %dx%d", c.name, got.Dx(), got.Dy(), c.width, c.height)
		}
	}
	data, err := MakeFittedPNG(TypeGIF, animation.Bytes(), 128, 1024)
	if err != nil {
		t.Fatal(err)
	}
	img, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	if r, _, b, _ := img.At(10, 10).RGBA(); r < 0xc000 || b > 0x4000 {
		t.Errorf("the emoji is not the first frame: r=%x b=%x", r, b)
	}
	transparent, err := MakeFittedPNG(TypePNG, encodePNG(t, filled(32, 24, color.NRGBA{G: 255, A: 128})), 128, 1024)
	if err != nil {
		t.Fatal(err)
	}
	img, err = png.Decode(bytes.NewReader(transparent))
	if err != nil {
		t.Fatal(err)
	}
	if _, _, _, alpha := img.At(5, 5).RGBA(); alpha == 0xffff {
		t.Error("the emoji lost its transparency")
	}
}

// What an emoji may not be: no image, a side beyond the bound (told by the header alone), or a WebP whose decoding its
// header does not bound.
func TestWhatIsNoStillImageOrHasTooLongASideIsNoEmoji(t *testing.T) {
	valid := encodePNG(t, filled(20, 20, color.NRGBA{A: 255}))
	cases := []struct {
		name      string
		mediaType string
		data      []byte
		want      error
	}{
		{"text", "text/plain; charset=utf-8", []byte("no image"), ErrNotAnImage},
		{"a PNG that is cut off", TypePNG, valid[:len(valid)/2], ErrNotAnImage},
		{"a PNG under the name of a JPEG", TypeJPEG, valid, ErrNotAnImage},
		{"a PNG that is too wide", TypePNG, encodePNG(t, filled(1025, 4, color.NRGBA{A: 255})), ErrTooLarge},
		{"a header that claims 4096x4096", TypePNG, claimingPNG(t, 4096, 4096), ErrTooLarge},
		{"a lossless WebP", TypeWebP, readTestdata(t, "lossless.webp"), ErrUnbounded},
		{"an animated WebP", TypeWebP, readTestdata(t, "animated.webp"), ErrUnbounded},
	}
	for _, c := range cases {
		if _, err := MakeFittedPNG(c.mediaType, c.data, 128, 1024); !errors.Is(err, c.want) {
			t.Errorf("%s: err = %v, want %v", c.name, err, c.want)
		}
	}
	if _, err := MakeFittedPNG(TypePNG, encodePNG(t, filled(1024, 1024, color.NRGBA{A: 255})), 128, 1024); err != nil {
		t.Errorf("an image of exactly the bound: %v", err)
	}
}
