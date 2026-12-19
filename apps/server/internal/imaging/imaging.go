// Package imaging reads uploaded images and makes smaller ones of them. Image decoders are an attack
// surface (docs/specification.md 5.10): previews of files are made in worker only, after a file is
// released. The pictures of accounts and spaces are made in api, of what a browser has scaled down before;
// their bounds are tight enough that one of them costs little. Everything here works in memory and within
// fixed bounds for bytes and pixels, except MakeWebPPreview: only a process with a memory limit of its own
// calls that (package sandbox).
package imaging

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"

	"golang.org/x/image/draw"
	"golang.org/x/image/webp"
)

// The formats a browser may show in place. Everything else is handed out as a download.
const (
	TypePNG  = "image/png"
	TypeJPEG = "image/jpeg"
	TypeGIF  = "image/gif"
	TypeWebP = "image/webp"
)

// Inline reports whether a file of this type is an image a browser may show in place.
func Inline(mediaType string) bool {
	switch mediaType {
	case TypePNG, TypeJPEG, TypeGIF, TypeWebP:
		return true
	}
	return false
}

var (
	// ErrNotAnImage means the data is none of the formats above or is damaged.
	ErrNotAnImage = errors.New("imaging: not a readable image")
	// ErrTooLarge means the image is larger than the bound allows, or that what decoding it takes cannot be
	// told beforehand.
	ErrTooLarge = errors.New("imaging: image is too large")
	// ErrUnbounded is ErrTooLarge for an image whose header does not bound what decoding it takes: a WebP
	// stored losslessly or with a compressed alpha channel, or an animated one. Only a process with a memory
	// limit of its own decodes such an image (MakeWebPPreview); elsewhere it counts as too large.
	ErrUnbounded = fmt.Errorf("%w: decoding is not bounded by the header", ErrTooLarge)
)

// Preview is a smaller copy of an image, and what was read about the image itself.
type Preview struct {
	// Width and Height of the image as a viewer sees it, after the rotation a camera noted.
	Width, Height int
	// Data is the preview: a JPEG, or a PNG if the image has transparent parts.
	Data        []byte
	ContentType string
	// PreviewWidth and PreviewHeight are the size of Data in pixels.
	PreviewWidth, PreviewHeight int
}

const jpegQuality = 82

// decode reads an image of one of the formats a browser may show. Of an animated GIF it reads the first
// frame; an animated WebP is unbounded and never comes here (webpBytesPerPixel, MakeWebPPreview).
func decode(mediaType string, data []byte) (image.Image, error) {
	reader := bytes.NewReader(data)
	switch mediaType {
	case TypePNG:
		return png.Decode(reader)
	case TypeJPEG:
		return jpeg.Decode(reader)
	case TypeGIF:
		return gif.Decode(reader)
	case TypeWebP:
		return webp.Decode(reader)
	}
	return nil, ErrNotAnImage
}

func decodeConfig(mediaType string, data []byte) (image.Config, error) {
	reader := bytes.NewReader(data)
	switch mediaType {
	case TypePNG:
		return png.DecodeConfig(reader)
	case TypeJPEG:
		return jpeg.DecodeConfig(reader)
	case TypeGIF:
		return gif.DecodeConfig(reader)
	case TypeWebP:
		return webp.DecodeConfig(reader)
	}
	return image.Config{}, ErrNotAnImage
}

// decodedBytesPerPixel is how many bytes the decoder of the format takes for one pixel of an image with
// this header, at most: the decoded image in the form its colour model names, plus what the decoder keeps
// besides. Measured with the decoders of the standard library and golang.org/x/image. ErrTooLarge stands
// for an image whose decoding the header does not bound.
func decodedBytesPerPixel(mediaType string, data []byte, model color.Model) (int, error) {
	if mediaType == TypeWebP {
		return webpBytesPerPixel(data)
	}
	// Of an unknown model, assume the largest: four channels of 16 bits.
	perPixel, channels := 8, 4
	if _, ok := model.(color.Palette); ok {
		perPixel, channels = 1, 1
	} else {
		switch model {
		case color.GrayModel:
			perPixel, channels = 1, 1
		case color.Gray16Model:
			perPixel, channels = 2, 1
		case color.YCbCrModel:
			// With full chroma; a subsampled image takes less.
			perPixel, channels = 3, 3
		case color.NYCbCrAModel:
			perPixel, channels = 4, 4
		case color.RGBAModel, color.NRGBAModel:
			perPixel, channels = 4, 4
		case color.CMYKModel:
			// Decoded as YCbCr and black first, then converted.
			perPixel, channels = 8, 4
		case color.RGBA64Model, color.NRGBA64Model:
			perPixel, channels = 8, 4
		}
	}
	switch {
	case mediaType == TypeJPEG && progressive(data):
		// A JPEG in several passes keeps every coefficient until the last one: four bytes for each sample.
		perPixel += 4 * channels
	case mediaType == TypePNG && interlaced(data):
		// An interlaced PNG is decoded pass by pass; the largest pass holds half of the pixels once more.
		perPixel += (perPixel + 1) / 2
	}
	return perPixel, nil
}

// webpBytesPerPixel is what the decoder of a WebP takes for one pixel. That follows from the chunks it
// decodes, not from the colour model the header names. Only a lossy image (VP8) is bounded so, and with an
// alpha channel (ALPH) only if that is stored uncompressed: The lossless decoder, which also unpacks a
// compressed alpha channel, keeps tables whose number no header tells, up to about 140 MB for an image of
// any size. Such a WebP is unbounded, and so is an animation: its frames lie in chunks of their own, which
// the decoder does not read. A file with a chunk that claims more bytes than it has is no image: The
// decoder would allocate for the claim before it notices, up to 8 × 16 MB (eight partitions). Besides the
// pixels, the decoder keeps a copy of the compressed image (MakePreview).
func webpBytesPerPixel(data []byte) (int, error) {
	const (
		// With full chroma, as a JPEG; a WebP keeps a quarter of it.
		lossy = 3
		// The alpha channel, uncompressed.
		alpha = 1
	)
	perPixel, verdict, withAlpha := 0, ErrNotAnImage, false
	// The file header (RIFF, its size, WEBP) takes 12 bytes; then come the chunks.
	err := chunks(data, 12, func(kind string, content []byte) bool {
		switch kind {
		case "ALPH":
			if len(content) == 0 {
				return true
			}
			// The lowest two bits of its first byte say how the channel is compressed; 0 is not at all.
			if content[0]&0x03 != 0 {
				verdict = ErrUnbounded
				return true
			}
			withAlpha = true
		case "VP8 ":
			perPixel, verdict = lossy, nil
			if withAlpha {
				perPixel += alpha
			}
			return true
		case "VP8L", "ANMF":
			verdict = ErrUnbounded
			return true
		}
		return false
	})
	if err != nil {
		return 0, err
	}
	return perPixel, verdict
}

// interlaced reports whether a PNG says it is stored in passes (Adam7). The header chunk comes first and
// has a fixed layout; its last byte says so.
func interlaced(data []byte) bool {
	return len(data) > 28 && data[28] != 0
}

// scaleInto scales the part sr of src down into all of dst. The scaler that looks good keeps a buffer of
// 32 bytes for each pixel of the width of dst times the height of sr; a large image is first scaled to
// twice the size of dst by one that keeps none. The image halfway is premultiplied: Only into that kind
// does the first scaler write without allocating for every pixel, whatever kind of image it reads.
func scaleInto(dst *image.NRGBA, src image.Image, sr image.Rectangle) {
	width, height := dst.Bounds().Dx(), dst.Bounds().Dy()
	if sr.Dx() > 2*width || sr.Dy() > 2*height {
		halfway := image.NewRGBA(image.Rect(0, 0, min(sr.Dx(), 2*width), min(sr.Dy(), 2*height)))
		draw.ApproxBiLinear.Scale(halfway, halfway.Bounds(), src, sr, draw.Src, nil)
		src, sr = halfway, halfway.Bounds()
	}
	draw.CatmullRom.Scale(dst, dst.Bounds(), src, sr, draw.Src, nil)
}

// fit is the size of an image of width by height pixels scaled down to fit into boxWidth by boxHeight,
// with its proportions; an image that already fits keeps its size.
func fit(width, height, boxWidth, boxHeight int) (int, int) {
	if width <= boxWidth && height <= boxHeight {
		return width, height
	}
	if width*boxHeight > height*boxWidth {
		return boxWidth, max(height*boxWidth/width, 1)
	}
	return max(width*boxHeight/height, 1), boxHeight
}

// opaque reports whether every pixel of the image covers what lies behind it.
func opaque(img image.Image) bool {
	if known, ok := img.(interface{ Opaque() bool }); ok {
		return known.Opaque()
	}
	bounds := img.Bounds()
	for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			if _, _, _, alpha := img.At(x, y).RGBA(); alpha != 0xffff {
				return false
			}
		}
	}
	return true
}

// MakePreview reads an image of the given type and scales it down to fit into maxWidth by maxHeight; an
// image that already fits keeps its size. maxDecoded bounds the bytes decoding takes, by pixels and their
// depth (decodedBytesPerPixel): the check reads only the header, so an image that claims more costs nothing.
// Of a WebP, the file counts as well: Besides the pixels, its decoder keeps a copy of the compressed data.
func MakePreview(mediaType string, data []byte, maxWidth, maxHeight, maxDecoded int) (Preview, error) {
	config, err := decodeConfig(mediaType, data)
	if err != nil {
		return Preview{}, ErrNotAnImage
	}
	if config.Width <= 0 || config.Height <= 0 {
		return Preview{}, ErrNotAnImage
	}
	perPixel, err := decodedBytesPerPixel(mediaType, data, config.ColorModel)
	if err != nil {
		return Preview{}, err
	}
	budget := maxDecoded
	if mediaType == TypeWebP {
		// Besides the pixels, the decoder of a lossy WebP keeps a copy of its compressed data: at most the whole file.
		budget -= len(data)
	}
	if budget <= 0 || config.Width > budget/perPixel/config.Height {
		return Preview{}, ErrTooLarge
	}
	source, err := decode(mediaType, data)
	if err != nil {
		return Preview{}, ErrNotAnImage
	}
	turn := 1
	if mediaType == TypeJPEG {
		turn = orientation(data)
	}

	bounds := source.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	// The bounds apply to what a viewer sees: a photo taken upright is stored lying on its side.
	boxWidth, boxHeight := maxWidth, maxHeight
	if turn >= 5 {
		boxWidth, boxHeight = maxHeight, maxWidth
	}
	scaledWidth, scaledHeight := fit(width, height, boxWidth, boxHeight)
	scaled := image.NewNRGBA(image.Rect(0, 0, scaledWidth, scaledHeight))
	scaleInto(scaled, source, bounds)
	upright := turned(scaled, turn)

	preview := Preview{Width: width, Height: height, PreviewWidth: upright.Bounds().Dx(), PreviewHeight: upright.Bounds().Dy()}
	if turn >= 5 {
		preview.Width, preview.Height = height, width
	}
	preview.ContentType, preview.Data, err = encode(upright)
	if err != nil {
		return Preview{}, err
	}
	return preview, nil
}

// encode writes an image the way the application keeps what it made itself: as a JPEG, or as a PNG if
// the image has transparent parts.
func encode(img *image.NRGBA) (contentType string, data []byte, err error) {
	var encoded bytes.Buffer
	if opaque(img) {
		contentType = TypeJPEG
		err = jpeg.Encode(&encoded, img, &jpeg.Options{Quality: jpegQuality})
	} else {
		contentType = TypePNG
		err = png.Encode(&encoded, img)
	}
	if err != nil {
		return "", nil, err
	}
	return contentType, encoded.Bytes(), nil
}

// MakeSquare reads a PNG or JPEG and returns its middle as a square of at most side pixels, upright as a
// camera noted it: the picture of an account or a space. A smaller image keeps its size. An image with a
// side longer than maxSourceSide is refused before it is decoded: the check reads only the header.
func MakeSquare(mediaType string, data []byte, side, maxSourceSide int) (contentType string, square []byte, err error) {
	if mediaType != TypePNG && mediaType != TypeJPEG {
		return "", nil, ErrNotAnImage
	}
	config, err := decodeConfig(mediaType, data)
	if err != nil || config.Width <= 0 || config.Height <= 0 {
		return "", nil, ErrNotAnImage
	}
	if config.Width > maxSourceSide || config.Height > maxSourceSide {
		return "", nil, ErrTooLarge
	}
	source, err := decode(mediaType, data)
	if err != nil {
		return "", nil, ErrNotAnImage
	}
	turn := 1
	if mediaType == TypeJPEG {
		turn = orientation(data)
	}
	bounds := source.Bounds()
	edge := min(bounds.Dx(), bounds.Dy())
	left, top := bounds.Min.X+(bounds.Dx()-edge)/2, bounds.Min.Y+(bounds.Dy()-edge)/2
	size := min(edge, side)
	scaled := image.NewNRGBA(image.Rect(0, 0, size, size))
	scaleInto(scaled, source, image.Rect(left, top, left+edge, top+edge))
	// The middle of an image stays its middle however it is turned.
	return encode(turned(scaled, turn))
}

// MakeFittedPNG reads a still image of one of the formats a browser shows in place, of a GIF its first frame, and
// returns it as a PNG that fits into box by box pixels, with its proportions and upright as a camera noted it: the
// picture of an emoji of a space (docs/specification.md 5.10). A smaller image keeps its size, and a PNG keeps its
// transparency whatever the image shows. Before anything is decoded, the header bounds what decoding takes: a side
// longer than maxSourceSide is ErrTooLarge, and so is a WebP whose header does not bound its decoding (ErrUnbounded):
// an animation, one stored losslessly or with a compressed alpha channel.
func MakeFittedPNG(mediaType string, data []byte, box, maxSourceSide int) ([]byte, error) {
	if !Inline(mediaType) {
		return nil, ErrNotAnImage
	}
	config, err := decodeConfig(mediaType, data)
	if err != nil || config.Width <= 0 || config.Height <= 0 {
		return nil, ErrNotAnImage
	}
	if config.Width > maxSourceSide || config.Height > maxSourceSide {
		return nil, ErrTooLarge
	}
	if mediaType == TypeWebP {
		if _, err := webpBytesPerPixel(data); err != nil {
			return nil, err
		}
	}
	source, err := decode(mediaType, data)
	if err != nil {
		return nil, ErrNotAnImage
	}
	turn := 1
	if mediaType == TypeJPEG {
		turn = orientation(data)
	}
	bounds := source.Bounds()
	// The box is square: however the camera was held, what fits lying fits upright.
	width, height := fit(bounds.Dx(), bounds.Dy(), box, box)
	scaled := image.NewNRGBA(image.Rect(0, 0, width, height))
	scaleInto(scaled, source, bounds)
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, turned(scaled, turn)); err != nil {
		return nil, err
	}
	return encoded.Bytes(), nil
}

// turned returns the image the way a viewer is meant to see it, given the orientation a camera noted
// (1 to 8, as in Exif).
func turned(img *image.NRGBA, turn int) *image.NRGBA {
	if turn <= 1 || turn > 8 {
		return img
	}
	bounds := img.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	outWidth, outHeight := width, height
	if turn >= 5 {
		outWidth, outHeight = height, width
	}
	out := image.NewNRGBA(image.Rect(0, 0, outWidth, outHeight))
	for y := range height {
		for x := range width {
			var toX, toY int
			switch turn {
			case 2:
				toX, toY = width-1-x, y
			case 3:
				toX, toY = width-1-x, height-1-y
			case 4:
				toX, toY = x, height-1-y
			case 5:
				toX, toY = y, x
			case 6:
				toX, toY = height-1-y, x
			case 7:
				toX, toY = height-1-y, width-1-x
			case 8:
				toX, toY = y, width-1-x
			}
			out.SetNRGBA(toX, toY, img.NRGBAAt(x, y))
		}
	}
	return out
}

const (
	markerSOI  = 0xd8
	markerEOI  = 0xd9
	markerAPP1 = 0xe1
	markerSOS  = 0xda
	// Restart markers stand between parts of the image data and carry no length.
	markerRST0 = 0xd0
	markerRST7 = 0xd7
	// The frames a JPEG decoder of the standard library reads: baseline, extended, progressive.
	markerSOF0 = 0xc0
	markerSOF1 = 0xc1
	markerSOF2 = 0xc2
	// tagOrientation is the Exif field that says how a camera was held.
	tagOrientation = 0x0112
)

// jpegSegments hands the segments of a JPEG before its image data to visit, marker and content, until
// visit returns true or the image data begins. It reads the way the decoder of the standard library does,
// so that both see the same segments: bytes before a marker, an escaped 0xff (followed by 0), fill bytes
// and restart markers are skipped. It stops where a segment does not fit into the file.
func jpegSegments(data []byte, visit func(marker byte, segment []byte) bool) {
	if len(data) < 2 || data[0] != 0xff || data[1] != markerSOI {
		return
	}
	for at := 2; at+1 < len(data); {
		if data[at] != 0xff {
			at++
			continue
		}
		marker := data[at+1]
		at += 2
		if marker == 0 {
			continue
		}
		for marker == 0xff {
			if at >= len(data) {
				return
			}
			marker = data[at]
			at++
		}
		if marker == markerSOS || marker == markerEOI {
			return
		}
		if markerRST0 <= marker && marker <= markerRST7 {
			continue
		}
		if at+2 > len(data) {
			return
		}
		length := int(binary.BigEndian.Uint16(data[at:]))
		if length < 2 || at+length > len(data) {
			return
		}
		if visit(marker, data[at+2:at+length]) {
			return
		}
		at += length
	}
}

// orientation reads from a JPEG how the camera was held: 1 (upright) to 8, and 1 if nothing says so.
func orientation(data []byte) int {
	turn := 1
	jpegSegments(data, func(marker byte, segment []byte) bool {
		if marker == markerAPP1 && bytes.HasPrefix(segment, []byte("Exif\x00\x00")) {
			turn = exifOrientation(segment[6:])
			return true
		}
		return false
	})
	return turn
}

// progressive reports whether a JPEG is stored in several passes. The decoder takes the first frame it
// meets and refuses a second one. One whose frame cannot be found counts as progressive: that is the more
// expensive kind to decode.
func progressive(data []byte) bool {
	frame := byte(0)
	jpegSegments(data, func(marker byte, _ []byte) bool {
		if marker == markerSOF0 || marker == markerSOF1 || marker == markerSOF2 {
			frame = marker
			return true
		}
		return false
	})
	return frame != markerSOF0 && frame != markerSOF1
}

// exifOrientation reads the orientation from the first directory of an Exif block (a TIFF header and its
// entries of twelve bytes each).
func exifOrientation(tiff []byte) int {
	if len(tiff) < 8 {
		return 1
	}
	var order binary.ByteOrder
	switch string(tiff[:2]) {
	case "II":
		order = binary.LittleEndian
	case "MM":
		order = binary.BigEndian
	default:
		return 1
	}
	offset := int(order.Uint32(tiff[4:]))
	if offset < 8 || offset+2 > len(tiff) {
		return 1
	}
	count := int(order.Uint16(tiff[offset:]))
	for i := range count {
		entry := offset + 2 + i*12
		if entry+12 > len(tiff) {
			return 1
		}
		if order.Uint16(tiff[entry:]) != tagOrientation {
			continue
		}
		if value := int(order.Uint16(tiff[entry+8:])); value >= 1 && value <= 8 {
			return value
		}
		return 1
	}
	return 1
}
