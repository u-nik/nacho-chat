package imports

import (
	"bytes"
	"context"
	"errors"
	"io"
	"math/rand/v2"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/slack"
)

func TestTheReportSaysWhenChannelsKeepTheirMessages(t *testing.T) {
	for language, words := range map[string]string{locale.English: "keeps its messages forever", locale.German: "bewahrt seine Nachrichten unbegrenzt auf"} {
		for _, kept := range []bool{false, true} {
			letter := reportMail(language, "anna@example.com", "Bakery", "https://chat.example/s/bakery/imports", openapi.SpaceImport{Status: openapi.SpaceImportDone}, kept)
			if strings.Contains(letter.Body, words) != kept {
				t.Errorf("%s, kept %t: %s", language, kept, letter.Body)
			}
		}
	}
}

func TestTheIDOfAMessageCarriesItsTime(t *testing.T) {
	one, other := uuid.MustParse("01900000-0000-7000-8000-000000000001"), uuid.MustParse("01900000-0000-7000-8000-000000000002")
	at := slack.Timestamp(1614850200_000300)
	id := messageID(one, "C1", at, 0)
	if id.Version() != 7 || id.Variant() != uuid.RFC4122 {
		t.Errorf("%s is no UUIDv7", id)
	}
	if seconds, nanos := id.Time().UnixTime(); !time.Unix(seconds, nanos).Equal(time.UnixMilli(1614850200_000)) {
		t.Errorf("%s carries %s", id, time.Unix(seconds, nanos))
	}
	if messageID(one, "C1", at, 0) != id {
		t.Error("the same message gets another ID the second time")
	}
	// Two channels of a workspace may have a message of the same time, and a second import has all of them again.
	if messageID(one, "C2", at, 0) == id || messageID(other, "C1", at, 0) == id {
		t.Error("two messages share an ID")
	}
	// A microsecond later is behind it, and so is every part of a long message, in the order of the text.
	last := id
	for part := 1; part < maxParts; part++ {
		next := messageID(one, "C1", at, part)
		if bytes.Compare(last[:], next[:]) >= 0 || next.Version() != 7 || next.Variant() != uuid.RFC4122 {
			t.Fatalf("part %d is %s, behind %s", part, next, last)
		}
		last = next
	}
	for _, later := range []slack.Timestamp{at + 1, at + 699, at + 700, at + 1000} {
		if next := messageID(one, "C1", later, 0); bytes.Compare(last[:], next[:]) >= 0 {
			t.Errorf("%d microseconds later is %s, before %s", later-at, next, last)
		}
	}
}

// pieces is an object store with one object, which counts what is asked of it.
type pieces struct {
	Store
	content []byte
	asked   int
	fail    error
}

func (p *pieces) Range(_ context.Context, _ string, offset int64, n int) ([]byte, error) {
	p.asked++
	return p.content[offset:min(offset+int64(n), int64(len(p.content)))], p.fail
}

func TestAnArchiveIsReadWhereItLies(t *testing.T) {
	random := rand.New(rand.NewPCG(1, 2))
	content := make([]byte, 7*remoteBlock+123)
	for i := range content {
		content[i] = byte(random.Uint32())
	}
	store := &pieces{content: content}
	archive := &remote{ctx: t.Context(), store: store, size: int64(len(content))}

	// From front to back in small pieces, as a file of the archive is read: every block is fetched once.
	whole, err := io.ReadAll(io.NewSectionReader(archive, 0, archive.size))
	if err != nil || !bytes.Equal(whole, content) {
		t.Fatalf("read %d bytes of %d, %v", len(whole), len(content), err)
	}
	if store.asked != 8 || len(archive.blocks) > keptBlocks {
		t.Errorf("%d requests for 8 blocks, %d of them kept", store.asked, len(archive.blocks))
	}
	for range 200 {
		from := random.IntN(len(content))
		length := random.IntN(min(2*remoteBlock, len(content)-from)) + 1
		got := make([]byte, length)
		if n, err := archive.ReadAt(got, int64(from)); n != length || err != nil || !bytes.Equal(got, content[from:from+length]) {
			t.Fatalf("ReadAt(%d, %d) = %d, %v", from, length, n, err)
		}
	}
	// Behind the end there is nothing, and that is no failure of the store.
	if n, err := archive.ReadAt(make([]byte, 10), archive.size-4); n != 4 || !errors.Is(err, io.EOF) {
		t.Errorf("at the end: %d, %v", n, err)
	}
	if _, err := archive.ReadAt(make([]byte, 1), -1); err == nil {
		t.Error("a negative offset is read")
	}
	// An object that is shorter than announced, and a store that does not answer.
	short := &remote{ctx: t.Context(), store: &pieces{content: content[:100]}, size: 200}
	if _, err := short.ReadAt(make([]byte, 150), 0); err == nil || errors.Is(err, io.EOF) {
		t.Errorf("an object that is too short: %v", err)
	}
	down := errors.New("down")
	broken := &remote{ctx: t.Context(), store: &pieces{content: content, fail: down}, size: 200}
	if _, err := broken.ReadAt(make([]byte, 1), 0); !errors.Is(err, down) {
		t.Errorf("a store that is down: %v", err)
	}
}
