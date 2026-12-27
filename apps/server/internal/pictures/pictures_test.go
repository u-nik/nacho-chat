package pictures

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"runtime"
	"slices"
	"strings"
	"testing"
	"testing/synctest"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/imaging/imagingtest"
)

// refusal returns the field errors of err as "field: code".
func refusal(t *testing.T, err error) string {
	t.Helper()
	var refused *apierror.Error
	if !errors.As(err, &refused) || refused.Code != apierror.CodeInvalidRequest {
		t.Fatalf("err = %v, want invalid_request", err)
	}
	var fields []string
	for _, field := range refused.Fields {
		fields = append(fields, field.Field+": "+field.Code)
	}
	return strings.Join(fields, ", ")
}

func TestReadTakesABodyUpToTheLimitAndNoEmptyOne(t *testing.T) {
	data, err := Read(bytes.NewReader(bytes.Repeat([]byte{1}, MaxBytes)))
	if err != nil || len(data) != MaxBytes {
		t.Fatalf("a body of exactly the limit: %d bytes, err %v", len(data), err)
	}
	if _, err := Read(bytes.NewReader(bytes.Repeat([]byte{1}, MaxBytes+1))); refusal(t, err) != "image: too_long" {
		t.Errorf("a body one byte over the limit: %v", err)
	}
	if _, err := Read(strings.NewReader("")); refusal(t, err) != "image: required" {
		t.Errorf("an empty body: %v", err)
	}
	if _, err := Read(nil); refusal(t, err) != "image: required" {
		t.Errorf("no body: %v", err)
	}
}

// The API bounds the body before the operation reads it; what the bound cuts off is too long as well.
func TestReadCallsABodyTheServerCutOffTooLong(t *testing.T) {
	request := httptest.NewRequest(http.MethodPut, "/", bytes.NewReader(bytes.Repeat([]byte{1}, 2000)))
	body := http.MaxBytesReader(httptest.NewRecorder(), request.Body, 1000)
	if _, err := Read(body); refusal(t, err) != "image: too_long" {
		t.Errorf("err = %v", err)
	}
}

func TestNewRefusesWhatIsNoPictureAndNamesEveryPictureAnew(t *testing.T) {
	if _, err := New(t.Context(), []byte("<svg xmlns='http://www.w3.org/2000/svg'/>")); refusal(t, err) != "image: invalid" {
		t.Errorf("an SVG: %v", err)
	}
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, image.NewNRGBA(image.Rect(0, 0, 8, 8))); err != nil {
		t.Fatal(err)
	}
	first, err := New(t.Context(), encoded.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	second, err := New(t.Context(), encoded.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	if first.ID == second.ID {
		t.Error("two pictures share an id: a browser would keep the first for the second")
	}
	if first.ContentType != "image/png" || len(first.Data) == 0 {
		t.Errorf("picture = %s, %d bytes", first.ContentType, len(first.Data))
	}
}

// A picture whose header claims more than the bound allows is refused before it is decoded: decoding it
// would take the memory of the claimed size before finding the pixels missing.
func TestNewRefusesAPictureThatClaimsTooLongASideWithoutDecodingIt(t *testing.T) {
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, image.NewNRGBA(image.Rect(0, 0, 1, 1))); err != nil {
		t.Fatal(err)
	}
	forged := encoded.Bytes()
	// Width and height in the header chunk, then its checksum over type and content.
	binary.BigEndian.PutUint32(forged[16:], 4096)
	binary.BigEndian.PutUint32(forged[20:], 4096)
	binary.BigEndian.PutUint32(forged[29:], crc32.ChecksumIEEE(forged[12:29]))
	if config, err := png.DecodeConfig(bytes.NewReader(forged)); err != nil || config.Width != 4096 {
		t.Fatalf("the forged header reads as %d wide, %v", config.Width, err)
	}

	runtime.GC()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	_, err := New(t.Context(), forged)
	runtime.ReadMemStats(&after)
	if got := refusal(t, err); got != "image: invalid" {
		t.Errorf("refusal = %q, want image: invalid", got)
	}
	// Decoded, the claimed image takes 4096 x 4096 x 4 bytes, 64 MiB.
	if allocated := after.TotalAlloc - before.TotalAlloc; allocated > 1<<20 {
		t.Errorf("refusing took %d KiB: the picture was decoded", allocated>>10)
	}
}

// A JPEG with very many scans takes a dozen bytes for each and has the decoder go over the whole image every time:
// it is refused like anything else that is no picture for the server.
func TestAPictureThatTakesTooMuchWorkIsRefused(t *testing.T) {
	costly := imagingtest.Progressive(MaxSourceSide, MaxSourceSide, 1000)
	if len(costly) > EmojiBytes {
		t.Fatalf("the picture has %d bytes: no upload would take it", len(costly))
	}
	if _, err := New(t.Context(), costly); refusal(t, err) != "image: invalid" {
		t.Errorf("as the picture of an account: %v", err)
	}
	if _, err := NewEmoji(t.Context(), costly); refusal(t, err) != "image: invalid" {
		t.Errorf("as an emoji: %v", err)
	}
}

// A GIF of several frames keeps moving, if it is within the limits of an animation; one of a single frame is scaled down
// like every other picture.
func TestAnEmojiKeepsMovingWithinTheLimitsOfAnAnimation(t *testing.T) {
	frames := func(count, side int) []imagingtest.Frame {
		return slices.Repeat([]imagingtest.Frame{{Width: side, Height: side, Delay: 10, Colour: 1}}, count)
	}
	for name, upload := range map[string][]byte{
		"as many frames as allowed": imagingtest.Animation(8, 8, frames(EmojiAnimationFrames, 8)...),
		"as large as allowed":       imagingtest.Animation(EmojiSide, EmojiSide, frames(2, EmojiSide)...),
	} {
		emoji, err := NewEmoji(t.Context(), upload)
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		if !bytes.HasPrefix(emoji.Animation, []byte("GIF89a")) {
			t.Errorf("%s: the animation begins with %q", name, emoji.Animation[:min(6, len(emoji.Animation))])
		}
		if _, err := png.Decode(bytes.NewReader(emoji.Data)); err != nil || emoji.ContentType != "image/png" {
			t.Errorf("%s: the still picture is %s, %v", name, emoji.ContentType, err)
		}
	}
	for name, upload := range map[string][]byte{
		"a frame too many":   imagingtest.Animation(8, 8, frames(EmojiAnimationFrames+1, 8)...),
		"a pixel too wide":   imagingtest.Animation(EmojiSide+1, 8, frames(2, 8)...),
		"a pixel too high":   imagingtest.Animation(8, EmojiSide+1, frames(2, 8)...),
		"cut off in a frame": imagingtest.Animation(8, 8, frames(2, 8)...)[:150],
	} {
		if _, err := NewEmoji(t.Context(), upload); refusal(t, err) != "image: invalid" {
			t.Errorf("%s: %v", name, err)
		}
	}
	still, err := NewEmoji(t.Context(), imagingtest.Animation(EmojiSide+1, EmojiSide+1, frames(1, EmojiSide+1)...))
	if err != nil || still.Animation != nil {
		t.Errorf("a single frame: %d bytes of an animation, %v", len(still.Animation), err)
	}
	if config, err := png.DecodeConfig(bytes.NewReader(still.Data)); err != nil || config.Width != EmojiSide {
		t.Errorf("a single frame is %d pixels wide, %v", config.Width, err)
	}
}

func TestHalfOfTheProcessorsDecodePicturesAndAtLeastOne(t *testing.T) {
	for processors, want := range map[int]int{1: 1, 2: 1, 3: 1, 4: 2, 5: 2, 16: 8} {
		if got := places(processors); got != want {
			t.Errorf("%d processors: %d places, want %d", processors, got, want)
		}
	}
	if got, want := cap(turns), places(runtime.GOMAXPROCS(0)); got != want {
		t.Errorf("%d places, want %d", got, want)
	}
}

// Only so many uploads are decoded at the same time. The next one waits until one is done, and no longer than its
// request lives.
func TestAPictureWaitsForItsTurnAsLongAsItsRequestLives(t *testing.T) {
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, image.NewNRGBA(image.Rect(0, 0, 8, 8))); err != nil {
		t.Fatal(err)
	}
	makers := map[string]func(context.Context, []byte) error{
		"New":      func(ctx context.Context, upload []byte) error { _, err := New(ctx, upload); return err },
		"NewEmoji": func(ctx context.Context, upload []byte) error { _, err := NewEmoji(ctx, upload); return err },
	}
	for name, read := range makers {
		synctest.Test(t, func(t *testing.T) {
			ordinary := turns
			turns = make(chan struct{}, 2)
			defer func() { turns = ordinary }()
			for range cap(turns) {
				turns <- struct{}{}
			}

			ctx, leave := context.WithCancel(t.Context())
			given, stays := make(chan error, 1), make(chan error, 1)
			// What it sends is no picture: it would hear that, had the server looked at it.
			go func() { given <- read(ctx, []byte("no picture")) }()
			go func() { stays <- read(t.Context(), encoded.Bytes()) }()
			synctest.Wait()
			select {
			case err := <-given:
				t.Fatalf("%s did not wait: %v", name, err)
			case err := <-stays:
				t.Fatalf("%s did not wait: %v", name, err)
			default:
			}

			leave()
			synctest.Wait()
			select {
			case err := <-given:
				if !errors.Is(err, context.Canceled) {
					t.Errorf("%s: whoever left hears %v, want context.Canceled", name, err)
				}
			default:
				t.Errorf("%s waits on after its request has ended", name)
			}

			<-turns
			synctest.Wait()
			select {
			case err := <-stays:
				if err != nil {
					t.Errorf("%s: once a place is free: %v", name, err)
				}
			default:
				t.Errorf("%s waits on although a place is free", name)
			}
			if len(turns) != cap(turns)-1 {
				t.Errorf("%s keeps its place: %d of %d taken, want %d", name, len(turns), cap(turns), cap(turns)-1)
			}
		})
	}
}

// A browser keeps only what it asked for under the name of the picture that counts.
func TestOnlyThePictureAskedForByItsVersionMayBeKept(t *testing.T) {
	picture := Picture{ID: uuid.New()}
	other := uuid.New()
	if got := picture.CacheControl(&picture.ID); !strings.Contains(got, "immutable") || !strings.HasPrefix(got, "private") {
		t.Errorf("asked for by its version: %q", got)
	}
	for name, version := range map[string]*uuid.UUID{"no version": nil, "the version of an earlier picture": &other} {
		if got := picture.CacheControl(version); got != "private, no-cache" {
			t.Errorf("%s: %q, want private, no-cache", name, got)
		}
	}
}
