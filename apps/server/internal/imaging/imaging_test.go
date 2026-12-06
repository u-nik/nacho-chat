package imaging

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"testing"
)

const pixelBound = 4_000_000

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

func TestALargeImageIsScaledDownToFitAndKeepsItsProportions(t *testing.T) {
	preview, err := MakePreview(TypeJPEG, encodeJPEG(t, filled(1600, 400, color.NRGBA{R: 200, A: 255})), 720, 540, pixelBound)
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

	tall, err := MakePreview(TypePNG, encodePNG(t, filled(300, 1500, color.NRGBA{G: 200, A: 255})), 720, 540, pixelBound)
	if err != nil || tall.PreviewWidth != 108 || tall.PreviewHeight != 540 {
		t.Errorf("tall preview = %dx%d, %v; want 108x540", tall.PreviewWidth, tall.PreviewHeight, err)
	}
}

func TestASmallImageKeepsItsSizeAndATransparentOneStaysTransparent(t *testing.T) {
	preview, err := MakePreview(TypePNG, encodePNG(t, filled(40, 30, color.NRGBA{B: 255, A: 100})), 720, 540, pixelBound)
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
	preview, err := MakePreview(TypeGIF, out.Bytes(), 720, 540, pixelBound)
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
	preview, err := MakePreview(TypeJPEG, withOrientation(encodeJPEG(t, stored), 6), 720, 540, pixelBound)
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
	wide, err := MakePreview(TypeJPEG, withOrientation(encodeJPEG(t, filled(1440, 400, color.NRGBA{A: 255})), 6), 720, 540, pixelBound)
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
	if _, err := MakePreview(TypePNG, []byte("<svg onload=alert(1)>"), 720, 540, pixelBound); !errors.Is(err, ErrNotAnImage) {
		t.Errorf("text as PNG: %v, want ErrNotAnImage", err)
	}
	if _, err := MakePreview("image/svg+xml", []byte("<svg/>"), 720, 540, pixelBound); !errors.Is(err, ErrNotAnImage) {
		t.Errorf("an unknown type: %v, want ErrNotAnImage", err)
	}
	damaged := encodePNG(t, filled(50, 50, color.NRGBA{A: 255}))
	if _, err := MakePreview(TypePNG, damaged[:len(damaged)/2], 720, 540, pixelBound); !errors.Is(err, ErrNotAnImage) {
		t.Errorf("half a PNG: %v, want ErrNotAnImage", err)
	}
	if _, err := MakePreview(TypePNG, encodePNG(t, filled(300, 300, color.NRGBA{A: 255})), 720, 540, 300*300-1); !errors.Is(err, ErrTooLarge) {
		t.Errorf("more pixels than allowed: %v, want ErrTooLarge", err)
	}
	// A header that claims a huge image, with no pixels behind it.
	huge := encodePNG(t, filled(1, 1, color.NRGBA{A: 255}))
	copy(huge[16:24], []byte{0, 0, 0xff, 0xff, 0, 0, 0xff, 0xff})
	if _, err := MakePreview(TypePNG, huge, 720, 540, pixelBound); !errors.Is(err, ErrTooLarge) && !errors.Is(err, ErrNotAnImage) {
		t.Errorf("a header that claims 65535x65535: %v, want a refusal", err)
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
}
