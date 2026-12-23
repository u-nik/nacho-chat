// Package imagingtest writes images for tests that a file in testdata would serve badly: WebPs stored
// losslessly (VP8L), written bit by bit, and images of every format made to cost their decoders far more than
// their size suggests.
package imagingtest

import (
	"encoding/binary"
	"image"
	"image/color"
)

// Lossless writes an image as a lossless WebP without any compression: every channel of every pixel takes
// eight bits.
func Lossless(img image.Image) []byte {
	bounds := img.Bounds()
	w := header(bounds.Dx(), bounds.Dy())
	// No transform, no colour cache, one group of codes for the whole image.
	w.bits(0, 1)
	w.bits(0, 1)
	w.bits(0, 1)
	w.literalTrees()
	for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			r, g, b, a := img.At(x, y).RGBA()
			// Stored without premultiplied alpha, as image.NRGBA keeps it.
			if a != 0 && a != 0xffff {
				r, g, b = r*0xffff/a, g*0xffff/a, b*0xffff/a
			}
			for _, channel := range []uint32{g, r, b, a} {
				w.code(channel>>8, 8)
			}
		}
	}
	return riff(w.bytes())
}

// Solid writes a lossless WebP of one colour: a few bytes, however many pixels it has, which the decoder
// holds all the same.
func Solid(width, height int, c color.NRGBA) []byte {
	w := header(width, height)
	w.bits(0, 1)
	w.bits(0, 1)
	w.bits(0, 1)
	// Each channel a simple code of its one value, which takes no bits; distances likewise.
	for _, value := range []uint8{c.G, c.R, c.B, c.A, 0} {
		w.bits(1, 1)
		w.bits(0, 1)
		w.bits(1, 1)
		w.bits(uint32(value), 8)
	}
	return riff(w.bytes())
}

// ManyTables writes a lossless WebP of 204 × 204 pixels whose decoder holds about 140 MB: the image uses as
// many groups of codes as golang.org/x/image decodes (2600), one per tile of 4 × 4 pixels, each with codes
// for every symbol and the largest colour cache. Its header tells nothing of that. With complete, every
// pixel follows and the image decodes, all black; without, the file ends after the codes, and decoding
// fails only once it has built them.
func ManyTables(complete bool) []byte {
	const (
		side     = 204
		tileBits = 2
		tiles    = (side + 1<<tileBits - 1) >> tileBits
		groups   = 2600
		// The colour cache of the most entries: 2^11 more symbols in the first code of each group.
		cacheBits = 11
	)
	w := header(side, side)
	// No transform; the colour cache; groups of codes chosen per tile.
	w.bits(0, 1)
	w.bits(1, 1)
	w.bits(cacheBits, 4)
	w.bits(1, 1)
	w.bits(tileBits-2, 3)
	// The image of the tiles, without a colour cache: its red and green say the group of each tile.
	w.bits(0, 1)
	w.literalTrees()
	for tile := range tiles * tiles {
		group := uint32(tile % groups)
		w.code(group&0xff, 8)
		w.code(group>>8, 8)
		w.code(0, 8)
		w.code(0, 8)
	}
	// Every group with codes for all of its symbols: complete codes of lengths 11 and 12 for the 2328 of
	// green, 8 for the 256 of red, blue and alpha, 5 and 6 for the 40 of distances.
	green := 256 + 24 + 1<<cacheBits
	for range groups {
		w.tree(lengths(green, 11, 2*(1<<11)-green))
		for range 3 {
			w.tree(lengths(256, 8, 256))
		}
		w.tree(lengths(40, 5, 2*(1<<5)-40))
	}
	if complete {
		// Black: green 0 is the first code of length 11, the others the first of length 8; alpha 255 the last.
		for range side * side {
			w.code(0, 11)
			w.code(0, 8)
			w.code(0, 8)
			w.code(0xff, 8)
		}
	}
	return riff(w.bytes())
}

// lengths is a complete code for n symbols: the first short of them length bits long, the rest one bit
// longer.
func lengths(n int, length uint32, short int) []uint32 {
	out := make([]uint32, n)
	for i := range out {
		out[i] = length
		if i >= short {
			out[i] = length + 1
		}
	}
	return out
}

func header(width, height int) *bitWriter {
	w := &bitWriter{}
	w.bits(0x2f, 8)
	w.bits(uint32(width-1), 14)
	w.bits(uint32(height-1), 14)
	w.bits(1, 1)
	w.bits(0, 3)
	return w
}

func riff(vp8l []byte) []byte {
	chunk := binary.LittleEndian.AppendUint32([]byte("VP8L"), uint32(len(vp8l)))
	chunk = append(chunk, vp8l...)
	if len(vp8l)%2 == 1 {
		chunk = append(chunk, 0)
	}
	body := append([]byte("WEBP"), chunk...)
	return append(binary.LittleEndian.AppendUint32([]byte("RIFF"), uint32(len(body))), body...)
}

// bitWriter writes the bit stream of VP8L, and of the compressed data in PNG and GIF: values with their lowest bit
// first, codes with their highest.
type bitWriter struct {
	out     []byte
	pending uint64
	count   uint
}

func (w *bitWriter) bits(value uint32, n uint) {
	w.pending |= uint64(value&(1<<n-1)) << w.count
	w.count += n
	for w.count >= 8 {
		w.out = append(w.out, byte(w.pending))
		w.pending >>= 8
		w.count -= 8
	}
}

func (w *bitWriter) code(code uint32, length uint) {
	for i := int(length) - 1; i >= 0; i-- {
		w.bits(code>>uint(i), 1)
	}
}

func (w *bitWriter) bytes() []byte {
	if w.count > 0 {
		return append(w.out, byte(w.pending))
	}
	return w.out
}

// literalTrees writes the five codes of a group without a colour cache in which every channel of a pixel
// takes eight bits: green, red, blue and alpha with all 256 values, and distances with a single one, which
// takes none. Green has 24 more symbols for repetitions, which it does not use.
func (w *bitWriter) literalTrees() {
	green := make([]uint32, 256+24)
	copy(green, lengths(256, 8, 256))
	w.tree(green)
	for range 3 {
		w.tree(lengths(256, 8, 256))
	}
	// A simple code of one symbol (0), written in one bit.
	w.bits(1, 1)
	w.bits(0, 1)
	w.bits(0, 1)
	w.bits(0, 1)
}

// The order in which the lengths of the code for code lengths are written, and their code: 16 (repeat
// the length before) takes one bit, as it stands for most of the lengths here.
var (
	codeLengthOrder   = [19]int{17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15}
	codeLengthLengths = [19]uint32{5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 6, 6, 1, 6, 6}
	codeLengthCodes   = canonical(codeLengthLengths[:])
)

// tree writes a code by its lengths, with repetitions where a length repeats.
func (w *bitWriter) tree(lengths []uint32) {
	w.bits(0, 1)
	w.bits(uint32(len(codeLengthOrder)-4), 4)
	for _, symbol := range codeLengthOrder {
		w.bits(codeLengthLengths[symbol], 3)
	}
	// As many lengths as the alphabet has.
	w.bits(0, 1)
	emit := func(symbol int) { w.code(codeLengthCodes[symbol], uint(codeLengthLengths[symbol])) }
	for i := 0; i < len(lengths); {
		length := lengths[i]
		run := 1
		for i+run < len(lengths) && lengths[i+run] == length {
			run++
		}
		if length == 0 && run >= 3 {
			// 17 repeats a zero 3 to 10 times, 18 11 to 138 times.
			r := min(run, 138)
			if r >= 11 {
				emit(18)
				w.bits(uint32(r-11), 7)
			} else {
				emit(17)
				w.bits(uint32(r-3), 3)
			}
			i += r
			continue
		}
		emit(int(length))
		i++
		// 16 repeats the length before 3 to 6 times.
		for rest := run - 1; length != 0 && rest >= 3; {
			r := min(rest, 6)
			emit(16)
			w.bits(uint32(r-3), 2)
			i += r
			rest -= r
		}
	}
}

// canonical is the canonical code of each symbol for the given code lengths, as the decoder builds it.
func canonical(lengths []uint32) []uint32 {
	var histogram [16]uint32
	for _, length := range lengths {
		histogram[length]++
	}
	histogram[0] = 0
	var next [16]uint32
	code := uint32(0)
	for length := 1; length < len(next); length++ {
		code = (code + histogram[length-1]) << 1
		next[length] = code
	}
	codes := make([]uint32, len(lengths))
	for symbol, length := range lengths {
		if length > 0 {
			codes[symbol] = next[length]
			next[length]++
		}
	}
	return codes
}
