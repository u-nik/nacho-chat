// Package pictures makes the picture of an account (its avatar) or of a space (its icon) out of what a
// person uploads: the middle of the image, small, written anew by the server. Only that is kept and shown;
// nothing of the uploaded file reaches another browser (docs/specification.md 5.10).
package pictures

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"runtime"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/imaging"
)

// Limits of pictures. Clients read them from x-limits of openapi/openapi.yaml; a test keeps both in step.
const (
	// MaxBytes is how large an uploaded picture may be.
	MaxBytes = 512 << 10
	// MaxSourceSide is how many pixels a side of an uploaded picture may have: what is decoded stays around
	// 20 megabytes at most, for 16 bits per channel or a progressive JPEG. Clients scale down before they send.
	MaxSourceSide = 1024
	// Side is how many pixels a side of the picture the server keeps has at most.
	Side = 256

	// EmojiBytes is how large the uploaded picture of an emoji of a space may be (docs/specification.md 3.28).
	EmojiBytes = 256 << 10
	// EmojiSourceSide bounds a side of it, as MaxSourceSide does for the picture of an account.
	EmojiSourceSide = 1024
	// EmojiSide is the box the server fits the picture of an emoji into. An animation is not scaled down: it has to fit.
	EmojiSide = 128
	// EmojiAnimationFrames is how many frames the uploaded picture of an emoji may have.
	EmojiAnimationFrames = 100
	// EmojiAnimationBytes is how large an animation may be once the server has written it anew: it packs some files less
	// tightly than the program that made them.
	EmojiAnimationBytes = 512 << 10
)

// field is the name under which the errors of an upload stand: the body is the picture and has no fields.
const field = "image"

// keepForever is how long a browser may keep a picture it asked for by its version: under that address
// nothing else ever comes. Only this browser keeps it, no cache on the way.
const keepForever = "private, max-age=31536000, immutable"

// Picture is a picture as the server keeps it.
type Picture struct {
	// ID changes with every new picture of the same account or space.
	ID          uuid.UUID
	ContentType string
	Data        []byte
}

// turns holds a place for each upload this process decodes at the same time: half of its processors, so that
// pictures leave the other half to the other requests however many arrive at once (docs/specification.md 5.10).
var turns = make(chan struct{}, places(runtime.GOMAXPROCS(0)))

func places(processors int) int {
	return max(processors/2, 1)
}

// inTurn decodes an upload once a place is free. Whoever waits for one gives up when ctx ends.
func inTurn(ctx context.Context, decode func() error) error {
	select {
	case turns <- struct{}{}:
	case <-ctx.Done():
		return fmt.Errorf("wait to decode a picture: %w", ctx.Err())
	}
	defer func() { <-turns }()
	return decode()
}

func refused(code string) error {
	return apierror.InvalidFields([]apierror.FieldError{{Field: field, Code: code}})
}

// Read reads the body of an upload, as far as a picture may be large.
func Read(body io.Reader) ([]byte, error) {
	return ReadAtMost(body, MaxBytes)
}

// ReadAtMost reads the body of an upload of at most limit bytes.
func ReadAtMost(body io.Reader, limit int) ([]byte, error) {
	if body == nil {
		return nil, refused(apierror.FieldRequired)
	}
	data, err := io.ReadAll(io.LimitReader(body, int64(limit)+1))
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) || len(data) > limit {
		return nil, refused(apierror.FieldTooLong)
	}
	if err != nil {
		return nil, apierror.InvalidRequest("request cannot be read")
	}
	if len(data) == 0 {
		return nil, refused(apierror.FieldRequired)
	}
	return data, nil
}

// New makes the picture the server keeps out of an upload. What the upload is, its content says, not its
// name and not the browser. The caller has checked before that whoever sends it may store a picture there:
// decoding is work, and only so many uploads are decoded at the same time (inTurn).
func New(ctx context.Context, upload []byte) (Picture, error) {
	var contentType string
	var data []byte
	err := inTurn(ctx, func() (err error) {
		contentType, data, err = imaging.MakeSquare(http.DetectContentType(upload), upload, Side, MaxSourceSide)
		return err
	})
	if errors.Is(err, imaging.ErrNotAnImage) || errors.Is(err, imaging.ErrTooLarge) {
		return Picture{}, refused(apierror.FieldInvalid)
	}
	if err != nil {
		return Picture{}, err
	}
	return Picture{ID: uuid.New(), ContentType: contentType, Data: data}, nil
}

// Emoji is the picture of an emoji of a space as the server keeps it.
type Emoji struct {
	// Picture is still, a PNG.
	Picture
	// Animation is the GIF that moves, of which Picture is the first frame; nil for an emoji that stands still. The ID of
	// the picture is its version as well.
	Animation []byte
}

// NewEmoji makes the picture of an emoji of a space out of an upload: a PNG that fits into EmojiSide by EmojiSide
// pixels, written anew. A PNG, JPEG, GIF or WebP is taken; a WebP only if its header bounds its decoding
// (docs/specification.md 5.10). A GIF of more than one frame keeps moving and is written anew as such, if it is within
// the limits of an animation, and refused otherwise. Of rights and turns the same holds as for New.
func NewEmoji(ctx context.Context, upload []byte) (Emoji, error) {
	emoji := Emoji{Picture: Picture{ID: uuid.New(), ContentType: imaging.TypePNG}}
	err := inTurn(ctx, func() (err error) {
		contentType := http.DetectContentType(upload)
		if contentType == imaging.TypeGIF && imaging.Animated(upload) {
			var made imaging.Animation
			made, err = imaging.MakeAnimation(upload, EmojiSide, EmojiAnimationFrames, EmojiAnimationBytes)
			emoji.Data, emoji.Animation = made.Still, made.GIF
			return err
		}
		emoji.Data, err = imaging.MakeFittedPNG(contentType, upload, EmojiSide, EmojiSourceSide)
		return err
	})
	if errors.Is(err, imaging.ErrNotAnImage) || errors.Is(err, imaging.ErrTooLarge) {
		return Emoji{}, refused(apierror.FieldInvalid)
	}
	if err != nil {
		return Emoji{}, err
	}
	return emoji, nil
}

// CacheControl says what a browser may do with the picture it asked for as version: keep it if that is
// the picture, ask again every time otherwise.
func (p Picture) CacheControl(version *uuid.UUID) string {
	if version != nil && *version == p.ID {
		return keepForever
	}
	return "private, no-cache"
}
