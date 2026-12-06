package pictures

import (
	"bytes"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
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
	if _, err := New([]byte("<svg xmlns='http://www.w3.org/2000/svg'/>")); refusal(t, err) != "image: invalid" {
		t.Errorf("an SVG: %v", err)
	}
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, image.NewNRGBA(image.Rect(0, 0, 8, 8))); err != nil {
		t.Fatal(err)
	}
	first, err := New(encoded.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	second, err := New(encoded.Bytes())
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
	_, err := New(forged)
	runtime.ReadMemStats(&after)
	if got := refusal(t, err); got != "image: invalid" {
		t.Errorf("refusal = %q, want image: invalid", got)
	}
	// Decoded, the claimed image takes 4096 x 4096 x 4 bytes, 64 MiB.
	if allocated := after.TotalAlloc - before.TotalAlloc; allocated > 1<<20 {
		t.Errorf("refusing took %d KiB: the picture was decoded", allocated>>10)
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
