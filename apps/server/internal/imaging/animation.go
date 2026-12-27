package imaging

import (
	"bytes"
	"image"
	"image/color"
	"image/gif"
	"image/png"
	"slices"

	"golang.org/x/image/draw"
)

// Animation is an animated GIF the server wrote anew: the picture of an emoji of a space that moves
// (docs/specification.md 3.28, 5.10).
type Animation struct {
	// GIF repeats without end, whatever the file said. It has the frames of the file with their delays, disposal and
	// transparency, and nothing else of it.
	GIF []byte
	// Still is its first picture as a PNG on the whole canvas, so that both lie in the same place.
	Still []byte
}

// Animated reports whether a GIF has more than one frame. It reads the blocks of the file and decodes nothing.
func Animated(data []byte) bool {
	return len(gifFrames(data, 2)) > 1
}

// MakeAnimation reads a GIF of more than one frame and writes it anew. It scales nothing: that would mean to compose
// and colour every frame again. A canvas longer than maxSide or more than maxFrames frames is ErrTooLarge, and the
// blocks of the file tell both before anything is decoded, so what is decoded stays within maxFrames times maxSide
// squared, whatever the file says of itself; a frame that reaches beyond the canvas is refused there as well. A file
// that takes more than maxBytes once written anew is ErrTooLarge, too.
//
// Within 100 frames, 128 pixels a side and 256 KiB, reading and writing one took up to 10 ms and 13 MB, whether every
// pixel has a code of its own or the frames are as many and as large as they may be (BenchmarkMakeAnimation; Go 1.27,
// one core of an Apple M5).
func MakeAnimation(data []byte, maxSide, maxFrames, maxBytes int) (Animation, error) {
	config, err := gif.DecodeConfig(bytes.NewReader(data))
	if err != nil || config.Width <= 0 || config.Height <= 0 {
		return Animation{}, ErrNotAnImage
	}
	if config.Width > maxSide || config.Height > maxSide {
		return Animation{}, ErrTooLarge
	}
	frames := gifFrames(data, maxFrames+1)
	if len(frames) > maxFrames {
		return Animation{}, ErrTooLarge
	}
	canvas := image.Rect(0, 0, config.Width, config.Height)
	for _, frame := range frames {
		if frame.right > canvas.Max.X || frame.bottom > canvas.Max.Y {
			return Animation{}, ErrNotAnImage
		}
	}
	decoded, err := gif.DecodeAll(bytes.NewReader(data))
	if err != nil || len(decoded.Image) != len(frames) || len(frames) < 2 {
		return Animation{}, ErrNotAnImage
	}

	first := decoded.Image[0]
	still := image.NewNRGBA(canvas)
	draw.Draw(still, first.Bounds(), first, first.Bounds().Min, draw.Src)
	var encodedStill bytes.Buffer
	if err := png.Encode(&encodedStill, still); err != nil {
		return Animation{}, err
	}

	for i, frame := range decoded.Image {
		// The decoder gives a frame that names no disposal the one of the frame before it.
		decoded.Disposal[i] = frames[i].disposal
		nameOneTransparent(frame)
	}
	// 0 is without end.
	decoded.LoopCount = 0
	var encoded bytes.Buffer
	if err := gif.EncodeAll(&encoded, decoded); err != nil {
		return Animation{}, err
	}
	if encoded.Len() > maxBytes {
		return Animation{}, ErrTooLarge
	}
	return Animation{GIF: encoded.Bytes(), Still: encodedStill.Bytes()}, nil
}

func transparent(entry color.Color) bool {
	_, _, _, alpha := entry.RGBA()
	return alpha == 0
}

// nameOneTransparent makes the transparent pixels of a frame name one entry of its palette. A GIF may name an entry
// beyond its colours as the transparent one: the decoder then fills the palette up to it with transparent entries. The
// encoder notes only the first of them, and the pixels of the others would turn black.
func nameOneTransparent(frame *image.Paletted) {
	first, last := slices.IndexFunc(frame.Palette, transparent), len(frame.Palette)-1
	if first < 0 || first == last || !transparent(frame.Palette[last]) {
		return
	}
	for i, index := range frame.Pix {
		frame.Pix[i] = min(index, uint8(first))
	}
	frame.Palette = frame.Palette[:first+1]
}

// gifFrame is what the blocks of a GIF say about one of its frames.
type gifFrame struct {
	// right and bottom are how far the frame reaches on the canvas.
	right, bottom int
	// disposal says what becomes of the frame before the next one is drawn (0 to 7).
	disposal byte
}

const (
	gifExtension       = 0x21
	gifImageDescriptor = 0x2c
	// The extensions that begin with fields of their own; every other is a chain of blocks from the start.
	gifText           = 0x01
	gifGraphicControl = 0xf9
	gifApplication    = 0xff
)

// gifColours is how many bytes the table of colours takes that the fields of a screen or of a frame announce.
func gifColours(fields byte) int {
	if fields&0x80 == 0 {
		return 0
	}
	return 3 << (1 + fields&0x07)
}

// gifFrames reads the frames of a GIF from the blocks of the file, at most most of them. It steps through the file as
// the decoder of the standard library does and stops where that one stops or refuses to go on, so that it sees every
// frame the decoder would decode. Only an extension the decoder does not know is passed over, as a browser does: the
// file moves there, so it must not count as one of a single frame, and MakeAnimation refuses it. A frame counts from its
// descriptor on, whether or not its pixels are all there.
func gifFrames(data []byte, most int) []gifFrame {
	const screen = 13
	if len(data) < screen {
		return nil
	}
	at := screen + gifColours(data[10])
	// skip passes over blocks of up to 255 bytes each, up to the empty one that ends them.
	skip := func() bool {
		for at < len(data) {
			size := int(data[at])
			at += 1 + size
			if size == 0 {
				return true
			}
		}
		return false
	}
	var frames []gifFrame
	disposal := byte(0)
	for at+1 < len(data) && len(frames) < most {
		switch data[at] {
		case gifExtension:
			label := data[at+1]
			at += 2
			switch label {
			case gifGraphicControl:
				// The size (4), the fields, the delay in two bytes, the transparent colour and the end (0).
				if at+6 > len(data) {
					return frames
				}
				disposal = data[at+1] >> 2 & 0x07
				at += 6
				continue
			case gifText:
				at += 13
			case gifApplication:
				if at >= len(data) {
					return frames
				}
				at += 1 + int(data[at])
			}
			if !skip() {
				return frames
			}
		case gifImageDescriptor:
			// Left, top, width and height in two bytes each, then the fields.
			if at+10 > len(data) {
				return frames
			}
			place := data[at+1 : at+10]
			value := func(i int) int { return int(place[i]) | int(place[i+1])<<8 }
			frames = append(frames, gifFrame{right: value(0) + value(4), bottom: value(2) + value(6), disposal: disposal})
			// What stands before a frame about its disposal is about this frame alone.
			disposal = 0
			// Behind its colours comes the size of the codes, then the pixels.
			at += 10 + gifColours(place[8]) + 1
			if !skip() {
				return frames
			}
		default:
			// The end of the file, or a block the decoder refuses.
			return frames
		}
	}
	return frames
}
