package imaging

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/jpeg"
	"image/png"

	"golang.org/x/image/webp"
)

// MakeWebPPreview makes the preview of a WebP of any kind: lossy or lossless, with an alpha channel however
// it is stored, or animated, of which it shows the first frame, as of a GIF. It fits into maxWidth by
// maxHeight like one of MakePreview. Unlike that, it knows no bound for what decoding takes (ErrUnbounded):
// only a process with a memory limit of its own calls it, the child of package sandbox.
func MakeWebPPreview(data []byte, maxWidth, maxHeight int) (Preview, error) {
	config, err := webp.DecodeConfig(bytes.NewReader(data))
	if err != nil || config.Width <= 0 || config.Height <= 0 {
		return Preview{}, ErrNotAnImage
	}
	frame, place, err := firstFrame(data)
	if err != nil {
		return Preview{}, err
	}
	if frame == nil {
		frame, place = data, image.Rect(0, 0, config.Width, config.Height)
	}
	if !place.In(image.Rect(0, 0, config.Width, config.Height)) {
		return Preview{}, ErrNotAnImage
	}
	source, err := webp.Decode(bytes.NewReader(frame))
	if err != nil || source.Bounds().Size() != place.Size() {
		return Preview{}, ErrNotAnImage
	}
	width, height := fit(config.Width, config.Height, maxWidth, maxHeight)
	// The first frame is drawn on a transparent canvas, at its place: scaled into the part of the preview
	// that this place takes.
	canvas := image.NewNRGBA(image.Rect(0, 0, width, height))
	target := image.Rect(
		place.Min.X*width/config.Width, place.Min.Y*height/config.Height,
		ceilDiv(place.Max.X*width, config.Width), ceilDiv(place.Max.Y*height, config.Height),
	)
	if dst, ok := canvas.SubImage(target).(*image.NRGBA); ok && !dst.Bounds().Empty() {
		scaleInto(dst, source, source.Bounds())
	}
	preview := Preview{Width: config.Width, Height: config.Height, PreviewWidth: width, PreviewHeight: height}
	preview.ContentType, preview.Data, err = encode(canvas)
	if err != nil {
		return Preview{}, err
	}
	return preview, nil
}

func ceilDiv(a, b int) int {
	return (a + b - 1) / b
}

// The chunks of a frame of an animated WebP and of the extended format that a still image needs for an
// alpha channel stored apart.
const (
	frameHeaderSize = 16
	vp8xAlpha       = 0x10
)

// firstFrame takes the first frame out of an animated WebP: as a WebP of its own, which the decoder reads
// like any still image, and the place on the canvas where it is drawn. Of a WebP that is no animation it
// returns nil.
func firstFrame(data []byte) ([]byte, image.Rectangle, error) {
	var frame []byte
	err := chunks(data, 12, func(kind string, content []byte) bool {
		if kind == "ANMF" {
			frame = content
			return true
		}
		return false
	})
	if err != nil || frame == nil {
		return nil, image.Rectangle{}, err
	}
	if len(frame) < frameHeaderSize {
		return nil, image.Rectangle{}, ErrNotAnImage
	}
	// The place: offsets in units of two pixels, then width and height less one, three bytes each.
	x, y := 2*uint24(frame[0:]), 2*uint24(frame[3:])
	place := image.Rect(x, y, x+uint24(frame[6:])+1, y+uint24(frame[9:])+1)
	// An alpha channel of its own, then the image, then whatever the format may add later.
	var alpha, bitstream []byte
	var kind string
	err = chunks(frame, frameHeaderSize, func(name string, content []byte) bool {
		switch name {
		case "ALPH":
			if alpha == nil {
				alpha = content
			}
		case "VP8 ", "VP8L":
			kind, bitstream = name, content
			return true
		}
		return false
	})
	if err != nil {
		return nil, image.Rectangle{}, err
	}
	var still []byte
	switch {
	case kind == "VP8 " && alpha != nil:
		// The decoder reads an alpha channel apart only behind the header of the extended format.
		w, h := place.Dx()-1, place.Dy()-1
		header := []byte{vp8xAlpha, 0, 0, 0, byte(w), byte(w >> 8), byte(w >> 16), byte(h), byte(h >> 8), byte(h >> 16)}
		still = append(append(chunk("VP8X", header), chunk("ALPH", alpha)...), chunk(kind, bitstream)...)
	case kind == "VP8 " || (kind == "VP8L" && alpha == nil):
		still = chunk(kind, bitstream)
	default:
		return nil, image.Rectangle{}, ErrNotAnImage
	}
	body := append([]byte("WEBP"), still...)
	return append(binary.LittleEndian.AppendUint32([]byte("RIFF"), uint32(len(body))), body...), place, nil
}

// chunks hands the chunks of a RIFF container from offset on to visit, type and content, until visit
// returns true. A chunk that claims more bytes than there are makes the file no image.
func chunks(data []byte, offset int, visit func(kind string, content []byte) bool) error {
	for at := offset; at+8 <= len(data); {
		claimed := binary.LittleEndian.Uint32(data[at+4:])
		content := at + 8
		if uint64(claimed) > uint64(len(data)-content) {
			return ErrNotAnImage
		}
		size := int(claimed)
		if visit(string(data[at:at+4]), data[content:content+size]) {
			return nil
		}
		at = content + size + size&1
	}
	return nil
}

// chunk writes a chunk of a RIFF container, padded to an even length.
func chunk(kind string, content []byte) []byte {
	out := binary.LittleEndian.AppendUint32([]byte(kind), uint32(len(content)))
	out = append(out, content...)
	if len(content)%2 == 1 {
		out = append(out, 0)
	}
	return out
}

func uint24(b []byte) int {
	return int(b[0]) | int(b[1])<<8 | int(b[2])<<16
}

// ReadPreview takes the preview that a process of its own made of a WebP with MakeWebPPreview. It reads
// only headers: of the preview whether it is a JPEG or a PNG that fits into maxWidth by maxHeight, and of
// the WebP the size of the image. Anything else is ErrNotAnImage.
func ReadPreview(original, preview []byte, maxWidth, maxHeight int) (Preview, error) {
	config, err := webp.DecodeConfig(bytes.NewReader(original))
	if err != nil || config.Width <= 0 || config.Height <= 0 {
		return Preview{}, ErrNotAnImage
	}
	var contentType string
	var size image.Config
	switch {
	case bytes.HasPrefix(preview, []byte("\x89PNG\r\n\x1a\n")):
		contentType = TypePNG
		size, err = png.DecodeConfig(bytes.NewReader(preview))
	case bytes.HasPrefix(preview, []byte{0xff, markerSOI}):
		contentType = TypeJPEG
		size, err = jpeg.DecodeConfig(bytes.NewReader(preview))
	default:
		return Preview{}, ErrNotAnImage
	}
	if err != nil || size.Width <= 0 || size.Height <= 0 || size.Width > maxWidth || size.Height > maxHeight {
		return Preview{}, ErrNotAnImage
	}
	return Preview{
		Width: config.Width, Height: config.Height, Data: preview, ContentType: contentType,
		PreviewWidth: size.Width, PreviewHeight: size.Height,
	}, nil
}
