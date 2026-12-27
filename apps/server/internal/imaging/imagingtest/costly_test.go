package imagingtest

import (
	"bytes"
	"image"
	"image/gif"
	"image/jpeg"
	"image/png"
	"testing"
)

// A costly image that its decoder gives up on would cost nothing, and a test with it would prove nothing.
func TestTheCostlyImagesDecode(t *testing.T) {
	for _, c := range []struct {
		name          string
		data          []byte
		decode        func(data []byte) (image.Image, error)
		width, height int
	}{
		{"progressive", Progressive(300, 200, 100), decodeJPEG, 300, 200},
		{"progressive, larger than one run of blocks", Progressive(1500, 1500, 3), decodeJPEG, 1500, 1500},
		{"sequential, once", Sequential(300, 200, 1, 1), decodeJPEG, 300, 200},
		{"sequential, three components again and again", Sequential(300, 200, 3, 20), decodeJPEG, 300, 200},
		{"empty blocks", EmptyBlocks(300, 200, 10_000), decodePNG, 300, 200},
		{"no empty blocks", EmptyBlocks(300, 200, 0), decodePNG, 300, 200},
		{"single pixels", SinglePixels(300, 200), decodeGIF, 300, 200},
	} {
		decoded, err := c.decode(c.data)
		if err != nil {
			t.Errorf("%s: %v", c.name, err)
			continue
		}
		if size := decoded.Bounds().Size(); size != image.Pt(c.width, c.height) {
			t.Errorf("%s: %v, want %dx%d", c.name, size, c.width, c.height)
		}
	}
	animation, err := gif.DecodeAll(bytes.NewReader(Animation(30, 20,
		Frame{Width: 30, Height: 20, Colour: 1, Delay: 5}, Frame{Left: 3, Top: 4, Width: 7, Height: 8, Colour: 7, Transparent: 7, Disposal: 2})))
	if err != nil {
		t.Fatalf("an animation: %v", err)
	}
	if len(animation.Image) != 2 || animation.Image[1].Bounds() != image.Rect(3, 4, 10, 12) || animation.Delay[0] != 5 || animation.Disposal[1] != 2 {
		t.Errorf("an animation of two frames comes back with %d, the last at %v", len(animation.Image), animation.Image[len(animation.Image)-1].Bounds())
	}
	if size := len(EmptyBlocks(300, 200, 10_000)); size < 9_800 || size > 10_100 {
		t.Errorf("the PNG with empty blocks has %d bytes, want about 10000", size)
	}
}

func decodeJPEG(data []byte) (image.Image, error) { return jpeg.Decode(bytes.NewReader(data)) }
func decodePNG(data []byte) (image.Image, error)  { return png.Decode(bytes.NewReader(data)) }
func decodeGIF(data []byte) (image.Image, error)  { return gif.Decode(bytes.NewReader(data)) }
