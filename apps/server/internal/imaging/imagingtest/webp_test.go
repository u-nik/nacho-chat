package imagingtest

import (
	"bytes"
	"image"
	"image/color"
	"runtime"
	"testing"

	"golang.org/x/image/webp"

	"github.com/u-nik/nacho-chat/apps/server/internal/racetest"
)

func TestALosslessWebPDecodesToTheImageItWasWrittenFrom(t *testing.T) {
	img := image.NewNRGBA(image.Rect(0, 0, 37, 21))
	for y := range 21 {
		for x := range 37 {
			img.SetNRGBA(x, y, color.NRGBA{R: uint8(7 * x), G: uint8(11 * y), B: uint8(x * y), A: uint8(255 - x)})
		}
	}
	decoded, err := webp.Decode(bytes.NewReader(Lossless(img)))
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	got, ok := decoded.(*image.NRGBA)
	if !ok || got.Bounds() != img.Bounds() || !bytes.Equal(got.Pix, img.Pix) {
		t.Errorf("decoded %T %v, not the image it was written from", decoded, decoded.Bounds())
	}
}

func TestASolidWebPIsSmallAndDecodesToItsColour(t *testing.T) {
	racetest.SkipCostly(t)
	data := Solid(3000, 2000, color.NRGBA{R: 10, G: 20, B: 30, A: 255})
	if len(data) > 100 {
		t.Errorf("%d bytes", len(data))
	}
	decoded, err := webp.Decode(bytes.NewReader(data))
	if err != nil || decoded.Bounds() != image.Rect(0, 0, 3000, 2000) {
		t.Fatalf("%v, %v", decoded, err)
	}
	if got := decoded.(*image.NRGBA).NRGBAAt(2999, 1999); got != (color.NRGBA{R: 10, G: 20, B: 30, A: 255}) {
		t.Errorf("the last pixel is %v", got)
	}
}

// The decoder of the crafted WebP builds about 140 MB of codes for an image of 204 × 204 pixels, whose
// pixels take 166 kB; complete, it decodes, without its pixels it fails after the codes.
func TestTheWebPWithManyTablesCostsItsDecoderFarMoreThanItsPixels(t *testing.T) {
	racetest.SkipCostly(t)
	for _, complete := range []bool{true, false} {
		data := ManyTables(complete)
		config, err := webp.DecodeConfig(bytes.NewReader(data))
		if err != nil || config.Width != 204 || config.Height != 204 {
			t.Fatalf("complete %v: header %dx%d, %v; want 204x204", complete, config.Width, config.Height, err)
		}
		runtime.GC()
		var before, after runtime.MemStats
		runtime.ReadMemStats(&before)
		decoded, err := webp.Decode(bytes.NewReader(data))
		runtime.ReadMemStats(&after)
		if complete && (err != nil || decoded.Bounds().Dx() != 204) {
			t.Errorf("complete: %v", err)
		}
		if !complete && err == nil {
			t.Error("without its pixels the image decodes")
		}
		if allocated := after.TotalAlloc - before.TotalAlloc; allocated < 130_000_000 {
			t.Errorf("complete %v: decoding took %d MB, want about 140 MB of codes", complete, allocated/1_000_000)
		}
		if complete {
			if r, g, b, a := decoded.At(100, 100).RGBA(); r != 0 || g != 0 || b != 0 || a != 0xffff {
				t.Errorf("a pixel is %x %x %x %x, want black", r, g, b, a)
			}
		}
		t.Logf("complete %v: %d bytes, decoding took %d MB", complete, len(data), (after.TotalAlloc-before.TotalAlloc)/1_000_000)
	}
}
