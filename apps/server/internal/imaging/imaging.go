// Package imaging reads uploaded images and makes smaller ones of them. Image decoders are an attack
// surface (docs/spezifikation.md 5.10): previews of files are made in worker only, after a file is
// released. The pictures of accounts and spaces are made in api, of what a browser has scaled down before;
// their bounds are tight enough that one of them costs little. Everything here works in memory and within
// fixed bounds for bytes and pixels.
package imaging

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"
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
	// ErrTooLarge means the image has more pixels than the bound allows.
	ErrTooLarge = errors.New("imaging: image has too many pixels")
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

// decode reads an image of one of the formats a browser may show. Of an animation it reads the first frame.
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
// image that already fits keeps its size. maxPixels bounds what is decoded at all: the check reads only
// the header, so an image that claims more costs nothing.
func MakePreview(mediaType string, data []byte, maxWidth, maxHeight, maxPixels int) (Preview, error) {
	config, err := decodeConfig(mediaType, data)
	if err != nil {
		return Preview{}, ErrNotAnImage
	}
	if config.Width <= 0 || config.Height <= 0 {
		return Preview{}, ErrNotAnImage
	}
	if config.Width > maxPixels/config.Height {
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
	scaledWidth, scaledHeight := width, height
	if width > boxWidth || height > boxHeight {
		if width*boxHeight > height*boxWidth {
			scaledWidth, scaledHeight = boxWidth, max(height*boxWidth/width, 1)
		} else {
			scaledWidth, scaledHeight = max(width*boxHeight/height, 1), boxHeight
		}
	}
	scaled := image.NewNRGBA(image.Rect(0, 0, scaledWidth, scaledHeight))
	draw.CatmullRom.Scale(scaled, scaled.Bounds(), source, bounds, draw.Src, nil)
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
	draw.CatmullRom.Scale(scaled, scaled.Bounds(), source, image.Rect(left, top, left+edge, top+edge), draw.Src, nil)
	// The middle of an image stays its middle however it is turned.
	return encode(turned(scaled, turn))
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
	markerAPP1 = 0xe1
	markerSOS  = 0xda
	// tagOrientation is the Exif field that says how a camera was held.
	tagOrientation = 0x0112
)

// orientation reads from a JPEG how the camera was held: 1 (upright) to 8, and 1 if nothing says so.
func orientation(data []byte) int {
	if len(data) < 4 || data[0] != 0xff || data[1] != markerSOI {
		return 1
	}
	for at := 2; at+4 <= len(data); {
		if data[at] != 0xff {
			return 1
		}
		marker := data[at+1]
		if marker == markerSOS {
			return 1
		}
		length := int(binary.BigEndian.Uint16(data[at+2:]))
		if length < 2 || at+2+length > len(data) {
			return 1
		}
		segment := data[at+4 : at+2+length]
		if marker == markerAPP1 && bytes.HasPrefix(segment, []byte("Exif\x00\x00")) {
			return exifOrientation(segment[6:])
		}
		at += 2 + length
	}
	return 1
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
