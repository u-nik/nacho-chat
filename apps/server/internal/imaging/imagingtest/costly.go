package imagingtest

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"hash/crc32"
)

// Images that cost their decoders far more than an ordinary file of their size does, written byte by byte: no
// encoder writes them. All of them decode.

const (
	jpegSequential  = 0xc0
	jpegProgressive = 0xc2
)

func jpegSegment(marker byte, content ...byte) []byte {
	return append(binary.BigEndian.AppendUint16([]byte{0xff, marker}, uint16(len(content)+2)), content...)
}

// jpegHead is everything of a JPEG before its first scan. Each of its two codes has a single symbol, a zero bit:
// for the first coefficient of a block it says that nothing changes, for the others it is ac.
func jpegHead(frame byte, width, height, components int, ac byte) []byte {
	out := []byte{0xff, 0xd8}
	out = append(out, jpegSegment(0xdb, append([]byte{0}, bytes.Repeat([]byte{1}, 64)...)...)...)
	header := []byte{8, byte(height >> 8), byte(height), byte(width >> 8), byte(width), byte(components)}
	for component := range components {
		header = append(header, byte(component+1), 0x11, 0)
	}
	out = append(out, jpegSegment(frame, header...)...)
	// The number of codes of each length, from 1 to 16, then their symbols.
	one := append([]byte{1}, make([]byte, 15)...)
	out = append(out, jpegSegment(0xc4, append(append([]byte{0x00}, one...), 0)...)...)
	return append(out, jpegSegment(0xc4, append(append([]byte{0x10}, one...), ac)...)...)
}

func jpegBlocks(width, height int) int {
	return (width + 7) / 8 * ((height + 7) / 8)
}

// Progressive writes a grey JPEG in several passes, every scan of which refines all coefficients but the first
// and changes none: the decoder goes over the whole image for a scan of about a dozen bytes.
func Progressive(width, height, scans int) []byte {
	// The symbol 0xe0 with 14 zero bits behind it: nothing in this block and the 16383 that follow.
	const run = 1 << 14
	out := jpegHead(jpegProgressive, width, height, 1, 0xe0)
	runs := (jpegBlocks(width, height) + run - 1) / run
	scan := append(jpegSegment(0xda, 1, 1, 0x00, 1, 63, 0x10), make([]byte, (15*runs+7)/8)...)
	out = append(out, bytes.Repeat(scan, scans)...)
	return append(out, 0xff, 0xd9)
}

// Sequential writes a JPEG in one pass, grey all over, with one component or three. Each has a scan of its own, and
// all of them come rounds times. An encoder writes them once; the decoder transforms the image back every time.
func Sequential(width, height, components, rounds int) []byte {
	// The symbol 0 ends a block. With the one before, a block takes two bits.
	out := jpegHead(jpegSequential, width, height, components, 0)
	var round []byte
	for component := range components {
		round = append(round, jpegSegment(0xda, 1, byte(component+1), 0x00, 0, 63, 0)...)
		round = append(round, make([]byte, (2*jpegBlocks(width, height)+7)/8)...)
	}
	out = append(out, bytes.Repeat(round, rounds)...)
	return append(out, 0xff, 0xd9)
}

func pngChunk(kind string, content []byte) []byte {
	out := binary.BigEndian.AppendUint32(nil, uint32(len(content)))
	out = append(append(out, kind...), content...)
	return binary.BigEndian.AppendUint32(out, crc32.ChecksumIEEE(out[4:]))
}

// EmptyBlocks writes a black PNG with one grey channel of 8 bits. In front of its pixels stand compressed blocks
// without content, as many as fit into size bytes with the rest: the decompressor builds the codes of each. With
// a size of 0 there are none.
func EmptyBlocks(width, height, size int) []byte {
	var pixels bytes.Buffer
	compressor := zlib.NewWriter(&pixels)
	row := make([]byte, 1+width)
	for range height {
		// Neither fails: the buffer takes everything.
		_, _ = compressor.Write(row)
	}
	_ = compressor.Close()

	w := &bitWriter{out: bytes.Clone(pixels.Bytes()[:2])}
	for len(w.out)+pixels.Len()+100 < size {
		w.emptyBlock()
	}
	// A block stored as it is, of no bytes: what follows begins with a whole byte.
	w.bits(0, 3)
	if w.count > 0 {
		w.bits(0, 8-w.count)
	}
	data := append(w.bytes(), 0, 0, 0xff, 0xff)
	data = append(data, pixels.Bytes()[2:]...)

	header := binary.BigEndian.AppendUint32(nil, uint32(width))
	header = binary.BigEndian.AppendUint32(header, uint32(height))
	header = append(header, 8, 0, 0, 0, 0)
	out := append([]byte("\x89PNG\r\n\x1a\n"), pngChunk("IHDR", header)...)
	out = append(out, pngChunk("IDAT", data)...)
	return append(out, pngChunk("IEND", nil)...)
}

// emptyBlock writes a compressed block with codes of its own (RFC 1951, 3.2.7) that ends at once, in 92 bits.
func (w *bitWriter) emptyBlock() {
	// Not the last block, with codes of its own; 257 literals, 1 distance, the lengths of 18 of the codes for lengths.
	w.bits(0, 1)
	w.bits(2, 2)
	w.bits(0, 5)
	w.bits(0, 5)
	w.bits(18-4, 4)
	// In the order of the format; 18 (repeat a zero 11 to 138 times) takes one bit, the lengths 0 and 1 take two.
	for _, symbol := range [18]int{16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1} {
		switch symbol {
		case 18:
			w.bits(1, 3)
		case 0, 1:
			w.bits(2, 3)
		default:
			w.bits(0, 3)
		}
	}
	// No code for the 256 bytes, one of one bit for the end of the block, none for the distance.
	w.code(0b0, 1)
	w.bits(138-11, 7)
	w.code(0b0, 1)
	w.bits(118-11, 7)
	w.code(0b11, 2)
	w.code(0b10, 2)
	// The end of the block.
	w.code(0, 1)
}

// SinglePixels writes a black GIF in which every pixel has a code of its own, followed by one that starts the
// table of codes anew.
func SinglePixels(width, height int) []byte {
	const colours, start, end = 4, 4, 5
	out := []byte("GIF89a")
	size := binary.LittleEndian.AppendUint16(binary.LittleEndian.AppendUint16(nil, uint16(width)), uint16(height))
	// A palette of four colours, all black, then the image over the whole canvas; codes begin with three bits.
	out = append(append(out, size...), 0x81, 0, 0)
	out = append(out, make([]byte, 3*colours)...)
	out = append(append(out, 0x2c, 0, 0, 0, 0), size...)
	out = append(out, 0, 2)
	w := &bitWriter{}
	for range width * height {
		w.bits(0, 3)
		w.bits(start, 3)
	}
	w.bits(end, 3)
	for data := w.bytes(); len(data) > 0; {
		n := min(len(data), 0xff)
		out = append(append(out, byte(n)), data[:n]...)
		data = data[n:]
	}
	return append(out, 0, 0x3b)
}
