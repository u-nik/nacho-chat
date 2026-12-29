package imaging

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"
	"image/color"
	"image/gif"
	"image/png"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/racetest"
)

// animation makes an animated WebP with a canvas of width by height pixels and still as its only frame,
// drawn at x, y. still is a WebP of one image; its chunks become those of the frame, all but the header of
// the extended format.
func animation(t *testing.T, width, height, x, y int, still []byte) []byte {
	t.Helper()
	config, err := decodeConfig(TypeWebP, still)
	if err != nil {
		t.Fatalf("not a WebP: %v", err)
	}
	var frameData []byte
	if err := chunks(still, 12, func(kind string, content []byte) bool {
		if kind != "VP8X" {
			frameData = append(frameData, chunk(kind, content)...)
		}
		return false
	}); err != nil {
		t.Fatal(err)
	}
	u24 := func(v int) []byte { return []byte{byte(v), byte(v >> 8), byte(v >> 16)} }
	header := append(append([]byte{0x02 | vp8xAlpha, 0, 0, 0}, u24(width-1)...), u24(height-1)...)
	// Background colour and number of loops; then the place of the frame, 100 ms, and how it is blended.
	anim := chunk("ANIM", make([]byte, 6))
	place := append(append(append(append(u24(x/2), u24(y/2)...), u24(config.Width-1)...), u24(config.Height-1)...), 100, 0, 0, 0)
	frame := chunk("ANMF", append(place, frameData...))
	body := append(append(append([]byte("WEBP"), chunk("VP8X", header)...), anim...), frame...)
	return append(binary.LittleEndian.AppendUint32([]byte("RIFF"), uint32(len(body))), body...)
}

func decodePreview(t *testing.T, preview Preview) image.Image {
	t.Helper()
	decoded, format, err := image.Decode(bytes.NewReader(preview.Data))
	if err != nil {
		t.Fatalf("the preview does not decode: %v", err)
	}
	if "image/"+format != preview.ContentType {
		t.Fatalf("the preview is a %s, its content type says %s", format, preview.ContentType)
	}
	if decoded.Bounds().Dx() != preview.PreviewWidth || decoded.Bounds().Dy() != preview.PreviewHeight {
		t.Fatalf("the preview is %v, it says %dx%d", decoded.Bounds(), preview.PreviewWidth, preview.PreviewHeight)
	}
	return decoded
}

// Every kind of WebP gets a preview from MakeWebPPreview, which only a process with a memory limit of its
// own calls: those the worker decodes itself, and the unbounded ones it leaves to that process.
func TestEveryKindOfWebPGetsAPreviewInAProcessOfItsOwn(t *testing.T) {
	racetest.SkipCostly(t)
	lossy, lossless := readTestdata(t, "lossy.webp"), readTestdata(t, "lossless.webp")
	for _, c := range []struct {
		name          string
		data          []byte
		width, height int
	}{
		{"lossy", lossy, 640, 480},
		{"lossy with an uncompressed alpha channel", withRawAlpha(t, lossy), 640, 480},
		{"lossy with a compressed alpha channel", readTestdata(t, "lossy-with-alpha.webp"), 640, 480},
		{"lossless", lossless, 640, 480},
		{"lossless behind a header that names no alpha", behindVP8X(t, lossless), 640, 480},
		{"an animation of one lossy frame", animation(t, 640, 480, 0, 0, lossy), 640, 480},
		{"an animation of one lossless frame", animation(t, 640, 480, 0, 0, lossless), 640, 480},
		{"an animation whose frame has an alpha channel", animation(t, 640, 480, 0, 0, withRawAlpha(t, lossy)), 640, 480},
		{"an animation made with img2webp, lossy", readTestdata(t, "animated.webp"), 320, 240},
		{"an animation made with img2webp, lossless", readTestdata(t, "animated-lossless.webp"), 320, 240},
	} {
		preview, err := MakeWebPPreview(c.data, 720, 540)
		if err != nil {
			t.Errorf("%s: %v", c.name, err)
			continue
		}
		if preview.Width != c.width || preview.Height != c.height || preview.PreviewWidth != c.width || preview.PreviewHeight != c.height {
			t.Errorf("%s: image %dx%d, preview %dx%d; want both %dx%d", c.name, preview.Width, preview.Height,
				preview.PreviewWidth, preview.PreviewHeight, c.width, c.height)
		}
		decodePreview(t, preview)
	}

	// What the worker decodes itself comes out the same either way.
	inWorker, err := MakePreview(TypeWebP, lossy, 360, 270, decodedBound)
	if err != nil {
		t.Fatal(err)
	}
	apart, err := MakeWebPPreview(lossy, 360, 270)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(inWorker.Data, apart.Data) || inWorker.PreviewWidth != 360 || apart.PreviewWidth != 360 {
		t.Error("the preview of a lossy WebP differs between the worker and the process of its own")
	}
}

// Of an animation, the preview shows the first frame at its place on a transparent canvas, as a browser
// shows it before the second: img2webp cropped the transparent band on the left from the first frame,
// which therefore starts 80 pixels to the right, and left a transparent hole in its middle.
func TestOfAnAnimatedWebPThePreviewShowsTheFirstFrameAtItsPlace(t *testing.T) {
	for _, name := range []string{"animated.webp", "animated-lossless.webp"} {
		preview, err := MakeWebPPreview(readTestdata(t, name), 720, 540)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if preview.ContentType != TypePNG {
			t.Errorf("%s: the preview is a %s, want a PNG for the transparent parts", name, preview.ContentType)
		}
		decoded := decodePreview(t, preview)
		for _, spot := range []struct {
			name      string
			x, y      int
			wantColor bool
		}{
			{"the band left of the frame", 40, 120, false},
			{"the frame", 120, 40, true},
			{"the frame, bottom right", 300, 220, true},
			{"the hole in the frame", 200, 120, false},
		} {
			r, _, b, a := decoded.At(spot.x, spot.y).RGBA()
			switch {
			case spot.wantColor && (a != 0xffff || r < 0xc000 || b > 0x4000):
				t.Errorf("%s: %s is r=%x b=%x a=%x, want the red of the first frame", name, spot.name, r, b, a)
			case !spot.wantColor && a > 0x1000:
				t.Errorf("%s: %s has alpha %x, want transparent", name, spot.name, a)
			}
		}
	}

	// Scaled down, the frame keeps its place: on a canvas of twice the size of the box, a frame in the
	// bottom right quarter fills the bottom right quarter of the preview.
	moving := animation(t, 1440, 1080, 720, 540, readTestdata(t, "lossy.webp"))
	preview, err := MakeWebPPreview(moving, 720, 540)
	if err != nil {
		t.Fatal(err)
	}
	if preview.Width != 1440 || preview.Height != 1080 || preview.PreviewWidth != 720 || preview.PreviewHeight != 540 {
		t.Fatalf("image %dx%d, preview %dx%d; want 1440x1080 and 720x540", preview.Width, preview.Height, preview.PreviewWidth, preview.PreviewHeight)
	}
	decoded := decodePreview(t, preview)
	if _, _, _, a := decoded.At(300, 200).RGBA(); a != 0 {
		t.Errorf("above and left of the frame, alpha %x; want transparent", a)
	}
	if _, _, _, a := decoded.At(540, 400).RGBA(); a != 0xffff {
		t.Errorf("in the frame, alpha %x; want opaque", a)
	}
}

// A frame that does not fit its canvas, does not match its own size, or has no image is no image. The
// header of the animation reads all the same, so that only decoding finds out.
func TestABrokenAnimationIsNoImage(t *testing.T) {
	lossy, lossless := readTestdata(t, "lossy.webp"), readTestdata(t, "lossless.webp")
	// The frame claims to be one pixel narrower than its image.
	narrower := animation(t, 640, 480, 0, 0, lossy)
	at := bytes.Index(narrower, []byte("ANMF")) + 8 + 6
	binary.LittleEndian.PutUint16(narrower[at:], binary.LittleEndian.Uint16(narrower[at:])-1)
	// The frame has no image: its only chunk is renamed to one the format does not know.
	empty := animation(t, 640, 480, 0, 0, lossy)
	copy(empty[bytes.Index(empty, []byte("VP8 ")):], "XYZW")
	// An alpha channel apart belongs only to a lossy image: one goes in front of the lossless frame.
	alphaChunk := chunk("ALPH", []byte{0, 1, 2, 3})
	withAlpha := animation(t, 640, 480, 0, 0, lossless)
	imageAt := bytes.Index(withAlpha, []byte("VP8L"))
	withAlpha = append(withAlpha[:imageAt:imageAt], append(alphaChunk, withAlpha[imageAt:]...)...)
	frameAt := bytes.Index(withAlpha, []byte("ANMF"))
	binary.LittleEndian.PutUint32(withAlpha[frameAt+4:], binary.LittleEndian.Uint32(withAlpha[frameAt+4:])+uint32(len(alphaChunk)))
	binary.LittleEndian.PutUint32(withAlpha[4:], uint32(len(withAlpha)-8))
	// A frame chunk too short for the place of the frame.
	short := animation(t, 640, 480, 0, 0, lossy)
	short = append(short[:bytes.Index(short, []byte("ANMF"))], chunk("ANMF", make([]byte, frameHeaderSize-1))...)
	binary.LittleEndian.PutUint32(short[4:], uint32(len(short)-8))
	for _, c := range []struct {
		name string
		data []byte
	}{
		{"a frame that reaches beyond the canvas", animation(t, 640, 480, 2, 0, lossy)},
		{"a frame larger than the canvas", animation(t, 320, 240, 0, 0, lossy)},
		{"a frame whose place does not match its image", narrower},
		{"a frame without an image", empty},
		{"a lossless frame with an alpha channel apart", withAlpha},
		{"a frame too short for its place", short},
		{"no WebP", []byte("RIFF\x04\x00\x00\x00WEBP")},
	} {
		if _, err := decodeConfig(TypeWebP, c.data); err != nil && c.name != "no WebP" {
			t.Fatalf("%s: the header does not read: %v", c.name, err)
		}
		if _, err := MakeWebPPreview(c.data, 720, 540); !errors.Is(err, ErrNotAnImage) {
			t.Errorf("%s: %v, want ErrNotAnImage", c.name, err)
		}
	}
}

// What the process of its own wrote is taken only if it is a JPEG or a PNG that fits into the box. The
// size of the image comes from the header of the WebP, not from the process.
func TestOnlyAPreviewThatFitsTheBoxIsTakenFromTheProcessOfItsOwn(t *testing.T) {
	original := readTestdata(t, "animated.webp")
	jpegPreview := encodeJPEG(t, filled(320, 240, color.NRGBA{R: 200, A: 255}))
	preview, err := ReadPreview(original, jpegPreview, 720, 540)
	if err != nil {
		t.Fatal(err)
	}
	if preview.Width != 320 || preview.Height != 240 || preview.PreviewWidth != 320 || preview.PreviewHeight != 240 ||
		preview.ContentType != TypeJPEG || !bytes.Equal(preview.Data, jpegPreview) {
		t.Errorf("the JPEG is taken as %+v", preview)
	}
	pngPreview := encodePNG(t, filled(720, 540, color.NRGBA{B: 200, A: 100}))
	if preview, err := ReadPreview(original, pngPreview, 720, 540); err != nil || preview.ContentType != TypePNG || preview.PreviewWidth != 720 {
		t.Errorf("a PNG as large as the box: %+v, %v", preview.ContentType, err)
	}

	var gifPreview bytes.Buffer
	if err := gif.Encode(&gifPreview, filled(10, 10, color.NRGBA{A: 255}), nil); err != nil {
		t.Fatal(err)
	}
	brokenPNG := bytes.Clone(pngPreview[:20])
	for _, c := range []struct {
		name     string
		original []byte
		preview  []byte
	}{
		{"wider than the box", original, encodePNG(t, filled(721, 10, color.NRGBA{A: 255}))},
		{"taller than the box", original, encodeJPEG(t, filled(10, 541, color.NRGBA{A: 255}))},
		{"a GIF", original, gifPreview.Bytes()},
		{"a PNG cut off in its header", original, brokenPNG},
		{"nothing", original, nil},
		{"of something that is no WebP", encodePNG(t, filled(10, 10, color.NRGBA{A: 255})), jpegPreview},
	} {
		if _, err := ReadPreview(c.original, c.preview, 720, 540); !errors.Is(err, ErrNotAnImage) {
			t.Errorf("%s: %v, want ErrNotAnImage", c.name, err)
		}
	}
	if _, err := png.DecodeConfig(bytes.NewReader(brokenPNG)); err == nil {
		t.Error("the cut-off PNG reads")
	}
}
