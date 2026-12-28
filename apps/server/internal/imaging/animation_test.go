package imaging

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/gif"
	"image/png"
	"math/rand/v2"
	"slices"
	"testing"

	"golang.org/x/image/draw"

	"github.com/u-nik/nacho-chat/apps/server/internal/imaging/imagingtest"
)

// An extension the decoder knows, a chain of blocks from the start.
const gifComment = 0xfe

const (
	animationSide   = 128
	animationFrames = 100
	animationBytes  = 512 << 10
)

func makeAnimation(data []byte) (Animation, error) {
	return MakeAnimation(data, animationSide, animationFrames, animationBytes)
}

func encodeAnimation(t *testing.T, animation *gif.GIF) []byte {
	t.Helper()
	var out bytes.Buffer
	if err := gif.EncodeAll(&out, animation); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func decodeAnimation(t *testing.T, data []byte) *gif.GIF {
	t.Helper()
	animation, err := gif.DecodeAll(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	return animation
}

// pictures are what somebody sees of an animation, one after the other: each frame drawn over what the frames before it
// have left (GIF89a, 23).
func pictures(animation *gif.GIF) []*image.NRGBA {
	canvas := image.NewNRGBA(image.Rect(0, 0, animation.Config.Width, animation.Config.Height))
	var seen []*image.NRGBA
	for i, frame := range animation.Image {
		before := slices.Clone(canvas.Pix)
		draw.Draw(canvas, frame.Bounds(), frame, frame.Bounds().Min, draw.Over)
		seen = append(seen, &image.NRGBA{Pix: slices.Clone(canvas.Pix), Stride: canvas.Stride, Rect: canvas.Rect})
		switch animation.Disposal[i] {
		case gif.DisposalBackground:
			draw.Draw(canvas, frame.Bounds(), image.Transparent, image.Point{}, draw.Src)
		case gif.DisposalPrevious:
			copy(canvas.Pix, before)
		}
	}
	return seen
}

// moving is an animation with frames smaller than the canvas, transparent pixels, palettes of their own and every kind
// of disposal.
func moving() *gif.GIF {
	random := rand.New(rand.NewPCG(1, 2))
	shared := color.Palette{color.RGBA{}, color.RGBA{R: 200, A: 255}, color.RGBA{G: 200, A: 255}, color.RGBA{B: 200, A: 255}}
	animation := &gif.GIF{Config: image.Config{ColorModel: shared, Width: 40, Height: 30}, LoopCount: 3}
	places := []image.Rectangle{
		image.Rect(5, 5, 30, 25), image.Rect(0, 0, 10, 10), image.Rect(20, 10, 40, 30), image.Rect(3, 7, 4, 8),
		image.Rect(0, 0, 40, 30), image.Rect(12, 0, 25, 30), image.Rect(1, 1, 39, 29), image.Rect(8, 8, 32, 22),
	}
	for i, place := range places {
		palette := shared
		if i%3 == 2 {
			palette = color.Palette{color.RGBA{R: 90, G: 90, A: 255}, color.RGBA{}, color.RGBA{G: 90, B: 90, A: 255}}
		}
		frame := image.NewPaletted(place, palette)
		for at := range frame.Pix {
			frame.Pix[at] = uint8(random.IntN(len(palette)))
		}
		animation.Image = append(animation.Image, frame)
		animation.Delay = append(animation.Delay, 7*i)
		animation.Disposal = append(animation.Disposal, byte(i%4))
	}
	return animation
}

// What the server writes shows the same pictures for the same time as the file did, and its still picture is the first
// of them on the whole canvas.
func TestAnAnimationLooksTheSameWrittenAnew(t *testing.T) {
	given := moving()
	made, err := makeAnimation(encodeAnimation(t, given))
	if err != nil {
		t.Fatal(err)
	}
	written := decodeAnimation(t, made.GIF)
	if !slices.Equal(written.Delay, given.Delay) || !slices.Equal(written.Disposal, given.Disposal) {
		t.Errorf("delays %v and disposal %v, want %v and %v", written.Delay, written.Disposal, given.Delay, given.Disposal)
	}
	want, got := pictures(given), pictures(written)
	if len(got) != len(want) {
		t.Fatalf("%d pictures, want %d", len(got), len(want))
	}
	for i := range want {
		if got[i].Rect != want[i].Rect || !bytes.Equal(got[i].Pix, want[i].Pix) {
			t.Errorf("picture %d looks different", i)
		}
	}
	still, err := png.Decode(bytes.NewReader(made.Still))
	if err != nil {
		t.Fatal(err)
	}
	if still.Bounds() != want[0].Rect {
		t.Fatalf("the still picture is %v, the canvas %v", still.Bounds(), want[0].Rect)
	}
	for y := range want[0].Rect.Dy() {
		for x := range want[0].Rect.Dx() {
			if color.NRGBAModel.Convert(still.At(x, y)) != want[0].At(x, y) {
				t.Fatalf("the still picture differs from the first one at %d,%d", x, y)
			}
		}
	}
}

// Of the file only the frames stay: no comment, no block of another program and nothing behind its end. It repeats
// without end, whatever the file says.
func TestOnlyTheFramesOfAnAnimationStay(t *testing.T) {
	data := encodeAnimation(t, moving())
	const screen = 13 + 3*4
	block := func(label byte, content ...string) []byte {
		out := []byte{gifExtension, label}
		for _, part := range content {
			out = append(append(out, byte(len(part))), part...)
		}
		return append(out, 0)
	}
	full := slices.Concat(data[:screen],
		block(gifComment, "a secret comment", "in two parts"), block(gifApplication, "XMP DataXMP", "a secret packet"),
		block(gifText, "a secret txt", "a secret line"),
		data[screen:], []byte("a secret behind the end"))
	if got := decodeAnimation(t, full).LoopCount; got != 3 {
		t.Fatalf("the file repeats %d times, want 3: it tells nothing", got)
	}
	made, err := makeAnimation(full)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(made.GIF, []byte("secret")) || bytes.Contains(made.GIF, []byte("XMP")) || bytes.Contains(made.Still, []byte("secret")) {
		t.Error("something of the file besides its frames stayed")
	}
	if got := decodeAnimation(t, made.GIF).LoopCount; got != 0 {
		t.Errorf("it repeats %d times, want without end (0)", got)
	}
	if clean, err := makeAnimation(data); err != nil || !bytes.Equal(clean.GIF, made.GIF) {
		t.Errorf("the same frames without the rest are written differently (%v)", err)
	}
}

// A frame that says nothing about its disposal stays in place, whatever the one before it said.
func TestAFrameWithoutADisposalDoesNotTakeThatOfTheOneBefore(t *testing.T) {
	data := imagingtest.Animation(10, 10,
		imagingtest.Frame{Width: 10, Height: 10, Colour: 1, Delay: 5, Disposal: gif.DisposalBackground},
		imagingtest.Frame{Width: 5, Height: 5, Colour: 2, Bare: true},
		imagingtest.Frame{Left: 5, Top: 5, Width: 5, Height: 5, Colour: 3, Delay: 5},
	)
	made, err := makeAnimation(data)
	if err != nil {
		t.Fatal(err)
	}
	// Its graphic control (0x21, 0xf9) is left out, as in the file: what would be there says nothing.
	if n := bytes.Count(made.GIF, []byte{gifExtension, gifGraphicControl, 4}); n != 2 {
		t.Errorf("%d frames say something about their disposal, want 2", n)
	}
	if n := bytes.Count(made.GIF, []byte{gifExtension, gifGraphicControl, 4, gif.DisposalBackground << 2}); n != 1 {
		t.Errorf("%d frames go before the next one is drawn, want 1", n)
	}
}

// A file may name a colour it does not have as the transparent one, as browsers take it.
func TestPixelsOfATransparentColourBeyondThePaletteStayTransparent(t *testing.T) {
	frame := imagingtest.Frame{Width: 4, Height: 4, Colour: 7, Transparent: 7, Delay: 5}
	base := imagingtest.Frame{Width: 4, Height: 4, Colour: 1, Delay: 5}
	made, err := makeAnimation(imagingtest.Animation(4, 4, frame, base, frame))
	if err != nil {
		t.Fatal(err)
	}
	seen := pictures(decodeAnimation(t, made.GIF))
	for i, want := range []color.NRGBA{{}, {R: 255, A: 255}, {R: 255, A: 255}} {
		if got := seen[i].NRGBAAt(2, 2); got != want {
			t.Errorf("picture %d shows %v, want %v", i, got, want)
		}
	}
}

func frames(count, width, height int) []imagingtest.Frame {
	return slices.Repeat([]imagingtest.Frame{{Width: width, Height: height, Colour: 1, Delay: 4}}, count)
}

// Exactly at each limit an animation is taken, just above it is not. All but the last are told without decoding: of
// what is above a limit, the end is cut off, and whoever decodes it finds it damaged (ErrNotAnImage).
func TestAnAnimationBeyondALimitIsRefusedWithoutBeingDecoded(t *testing.T) {
	for _, c := range []struct {
		name  string
		data  []byte
		limit bool
	}{
		{"128 by 128 pixels", imagingtest.Animation(128, 128, frames(2, 128, 128)...), false},
		{"129 pixels wide", imagingtest.Animation(129, 128, frames(2, 8, 8)...), true},
		{"129 pixels high", imagingtest.Animation(128, 129, frames(2, 8, 8)...), true},
		{"100 frames", imagingtest.Animation(16, 16, frames(100, 16, 16)...), false},
		{"101 frames", imagingtest.Animation(16, 16, frames(101, 16, 16)...), true},
	} {
		if !Animated(c.data) {
			t.Errorf("%s: does not count as animated", c.name)
		}
		if !c.limit {
			if _, err := makeAnimation(c.data); err != nil {
				t.Errorf("%s: %v", c.name, err)
			}
			if _, err := makeAnimation(c.data[:len(c.data)-4]); !errors.Is(err, ErrNotAnImage) {
				t.Errorf("%s, cut off: %v, want ErrNotAnImage", c.name, err)
			}
			continue
		}
		if _, err := makeAnimation(c.data[:len(c.data)-4]); !errors.Is(err, ErrTooLarge) {
			t.Errorf("%s: %v, want ErrTooLarge", c.name, err)
		}
	}

	data := encodeAnimation(t, moving())
	made, err := makeAnimation(data)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := MakeAnimation(data, animationSide, animationFrames, len(made.GIF)); err != nil {
		t.Errorf("exactly as many bytes as it may take: %v", err)
	}
	if _, err := MakeAnimation(data, animationSide, animationFrames, len(made.GIF)-1); !errors.Is(err, ErrTooLarge) {
		t.Errorf("one byte more than it may take: %v, want ErrTooLarge", err)
	}
}

// A header that promises less than the blocks contain gets nobody to decode more: the frame that reaches beyond the
// canvas is refused, also behind frames that do not.
func TestAFrameBeyondTheCanvasIsRefused(t *testing.T) {
	small := imagingtest.Frame{Width: 16, Height: 16, Colour: 1, Delay: 4}
	for name, frame := range map[string]imagingtest.Frame{
		"larger than the canvas": {Width: 2000, Height: 2000},
		"wider by a pixel":       {Width: 17, Height: 16},
		"lower by a pixel":       {Top: 1, Width: 16, Height: 16},
		"far to the right":       {Left: 0xffff, Width: 0xffff, Height: 1},
	} {
		if _, err := makeAnimation(imagingtest.Animation(16, 16, small, frame, small)); !errors.Is(err, ErrNotAnImage) {
			t.Errorf("%s: %v, want ErrNotAnImage", name, err)
		}
	}
	if _, err := makeAnimation(imagingtest.Animation(0, 0, small, small)); !errors.Is(err, ErrNotAnImage) {
		t.Errorf("a canvas without a pixel: %v, want ErrNotAnImage", err)
	}
}

// A file that ends too early is refused, wherever it ends, and a still one is no animation.
func TestAnAnimationThatIsCutOffIsRefused(t *testing.T) {
	animation := moving()
	animation.Image, animation.Delay, animation.Disposal = animation.Image[:3], animation.Delay[:3], animation.Disposal[:3]
	data := slices.Concat(encodeAnimation(t, animation))
	for end := range data {
		if _, err := makeAnimation(data[:end]); !errors.Is(err, ErrNotAnImage) {
			t.Fatalf("the first %d of %d bytes: %v, want ErrNotAnImage", end, len(data), err)
		}
	}
	if _, err := makeAnimation(data); err != nil {
		t.Fatalf("the whole file: %v", err)
	}
	for name, still := range map[string][]byte{
		"one frame":         imagingtest.Animation(16, 16, frames(1, 16, 16)...),
		"no frame":          imagingtest.Animation(16, 16),
		"a frame and a cut": imagingtest.Animation(16, 16, frames(2, 16, 16)...)[:60],
		"no GIF":            []byte("GIF89a"),
	} {
		if Animated(still) {
			t.Errorf("%s counts as animated", name)
		}
		if _, err := makeAnimation(still); !errors.Is(err, ErrNotAnImage) {
			t.Errorf("%s: %v, want ErrNotAnImage", name, err)
		}
	}
}

// The blocks between the frames are read as the decoder reads them: whatever it accepts has as many frames here as
// there, also where a block holds what looks like a frame.
func TestTheFramesOfAGIFAreCountedWhereTheDecoderFindsThem(t *testing.T) {
	data := imagingtest.Animation(8, 8, frames(3, 8, 8)...)
	const screen = 13 + 3*4
	descriptor := []byte{gifImageDescriptor, 0, 0, 0, 0, 8, 0, 8, 0, 0, 2}
	hidden := append(append([]byte{byte(len(descriptor))}, descriptor...), 0)
	for name, block := range map[string][]byte{
		"a comment":                        append([]byte{gifExtension, gifComment}, hidden...),
		"a block of another program":       append(append([]byte{gifExtension, gifApplication, 11}, "XMP DataXMP"...), hidden...),
		"a block of a program with 10":     append(append([]byte{gifExtension, gifApplication, 10}, "ADOBE:IR1."...), hidden...),
		"a block of a program without one": append([]byte{gifExtension, gifApplication, 0}, hidden...),
		"text":                             append(append([]byte{gifExtension, gifText, 12}, make([]byte, 12)...), hidden...),
	} {
		full := slices.Concat(data[:screen], block, data[screen:], bytes.Repeat(descriptor, 3))
		if got, want := len(gifFrames(full, 10)), len(decodeAnimation(t, full).Image); got != want || want != 3 {
			t.Errorf("%s: %d frames, the decoder finds %d", name, got, want)
		}
	}
}

// A browser passes over an extension it does not know and shows every frame, the decoder refuses the file: it is refused
// as an animation and does not become a picture of its first frame.
func TestAGIFWithABlockTheDecoderDoesNotKnowIsRefusedAsAnAnimation(t *testing.T) {
	data := imagingtest.Animation(8, 8, frames(3, 8, 8)...)
	const screen = 13 + 3*4
	one := imagingtest.Animation(8, 8, frames(1, 8, 8)...)
	unknown := []byte{gifExtension, 0x42, 2, 1, 2, 0}
	for name, file := range map[string][]byte{
		"before the first frame": slices.Concat(data[:screen], unknown, data[screen:]),
		"between two frames":     slices.Concat(one[:len(one)-1], unknown, data[screen:]),
	} {
		if !Animated(file) {
			t.Errorf("%s: it counts as a still picture", name)
		}
		if _, err := makeAnimation(file); !errors.Is(err, ErrNotAnImage) {
			t.Errorf("%s: %v, want ErrNotAnImage", name, err)
		}
	}
}

// Files that give the decoder the most to do for their size are taken and cost little: every pixel has a code of its
// own, in as many frames as fit into 256 KiB, and in as many as are allowed.
func TestAnAnimationInWhichEveryPixelHasACodeOfItsOwnIsTaken(t *testing.T) {
	for _, c := range []struct{ count, side int }{{20, 128}, {100, 58}} {
		data := imagingtest.Animation(c.side, c.side, frames(c.count, c.side, c.side)...)
		if len(data) > 256<<10 || len(data) < 240<<10 {
			t.Fatalf("%d frames of %d pixels have %d bytes, want about 256 KiB", c.count, c.side, len(data))
		}
		made, err := makeAnimation(data)
		if err != nil {
			t.Fatalf("%d frames of %d pixels: %v", c.count, c.side, err)
		}
		if got := len(decodeAnimation(t, made.GIF).Image); got != c.count {
			t.Errorf("%d frames, want %d", got, c.count)
		}
	}
}

func BenchmarkMakeAnimation(b *testing.B) {
	random := rand.New(rand.NewPCG(1, 2))
	noise := &gif.GIF{}
	for range 15 {
		palette := make(color.Palette, 256)
		for i := range palette {
			palette[i] = color.RGBA{R: uint8(random.IntN(256)), G: uint8(i), B: 7, A: 255}
		}
		frame := image.NewPaletted(image.Rect(0, 0, 128, 128), palette)
		for i := range frame.Pix {
			frame.Pix[i] = uint8(random.IntN(200))
		}
		noise.Image, noise.Delay = append(noise.Image, frame), append(noise.Delay, 4)
	}
	var encoded bytes.Buffer
	if err := gif.EncodeAll(&encoded, noise); err != nil {
		b.Fatal(err)
	}
	// The one colour of these takes few bytes; it is the pixels that count.
	flat := &gif.GIF{}
	for range 100 {
		flat.Image = append(flat.Image, image.NewPaletted(image.Rect(0, 0, 128, 128), color.Palette{color.Black, color.White}))
		flat.Delay = append(flat.Delay, 4)
	}
	var plain bytes.Buffer
	if err := gif.EncodeAll(&plain, flat); err != nil {
		b.Fatal(err)
	}
	for name, data := range map[string][]byte{
		"single pixels, 20 frames":  imagingtest.Animation(128, 128, frames(20, 128, 128)...),
		"single pixels, 100 frames": imagingtest.Animation(58, 58, frames(100, 58, 58)...),
		"noise":                     encoded.Bytes(),
		"plain, 100 frames":         plain.Bytes(),
	} {
		b.Run(name, func(b *testing.B) {
			b.ReportMetric(float64(len(data)), "file-bytes")
			for b.Loop() {
				if _, err := MakeAnimation(data, 128, 100, 1<<30); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
