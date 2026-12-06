//go:build integration

package api_test

import (
	"archive/zip"
	"bytes"
	"net/http"
	"strings"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/clamav"
)

// eicar is the test file of the antivirus makers: harmless, and every scanner reports it. The clamd of the
// tests knows only its signature.
const eicar = `X5O!P%@AP[4\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*`

// encryptedZip is an archive whose entry is marked as encrypted, as a password would: no scanner looks
// into it.
func encryptedZip(t *testing.T) []byte {
	t.Helper()
	var out bytes.Buffer
	archive := zip.NewWriter(&out)
	w, err := archive.CreateHeader(&zip.FileHeader{Name: "notes.txt", Method: zip.Deflate, Flags: 0x1})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write([]byte(strings.Repeat("geheim ", 100))); err != nil {
		t.Fatal(err)
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

// What the scan finds is locked for good and noted in the audit log; only the person who uploaded it is
// told why. Its object stays out of reach until the file is deleted and goes 30 days later, like any
// other (docs/spezifikation.md 5.10).
func TestMalwareIsBlockedAndOnlyItsUploaderToldWhy(t *testing.T) {
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	channel := a.mainChannel(t, ada, acme)
	virus := a.upload(t, ada, acme, channel.Id, "eicar.com", []byte(eicar))
	key := a.objectKey(t, virus.Id)
	a.sayWith(t, ada, acme, channel.Id, "look at this", virus.Id)

	live := a.startRealtime(t)
	adasTab, miasTab := live.open(t, ada), live.open(t, mia)
	a.startWorker(t)
	heard := adasTab.hears(t, "file.blocked", "message.updated")
	if told := heard[0]; told.SpaceID != acme.Id || told.ConversationID != channel.Id || told.FileID != virus.Id || told.Name != "eicar.com" {
		t.Errorf("the uploader is told %+v", told)
	}
	for _, updated := range []event{heard[1], miasTab.hears(t, "message.updated")[0]} {
		if file := updated.Message.Attachments[0]; file.Status != openapi.Blocked || file.Url != nil || file.Thumbnail != nil {
			t.Errorf("after the scan the message shows %+v, want the file blocked", file)
		}
	}
	live.quiet(t, adasTab, miasTab)

	for _, who := range []*person{ada, mia} {
		if got := a.call(t, who, http.MethodGet, filePath(acme, virus.Id, "/content"), nil); !got.failed(t, http.StatusConflict, "file_not_released") {
			t.Errorf("content of a blocked file for %s: status %d, body %q", who.name, got.status, got.body)
		}
	}
	if !a.stored(t, key) {
		t.Error("the object of the blocked file is gone at once; it stays until 30 days after the file is deleted")
	}
	if n := a.count(t, `select count(*) from audit_events
		where space_id = $1 and action = 'file.blocked' and target_type = 'file' and target_id = $2
		  and actor_id is null and data->>'signature' like 'Eicar-Test-Signature%'`, acme.Id, virus.Id); n != 1 {
		t.Errorf("%d audit entries for the blocked file, want 1 naming the signature", n)
	}
}

// A file clamd cannot look into is released with the note that nobody checked it, and so is every file
// where there is no scanner at all. Such an image gets no preview: its decoder would read what nobody
// checked.
func TestWhatNobodyCouldCheckIsReleasedAsNotChecked(t *testing.T) {
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	clean := a.upload(t, ada, acme, channel.Id, "notes.txt", []byte("Hallo"))
	locked := a.upload(t, ada, acme, channel.Id, "secret.zip", encryptedZip(t))
	a.startWorker(t)
	eventually(t, "the release of both files", func() bool {
		return a.file(t, ada, acme, clean.Id).Status == openapi.Released && a.file(t, ada, acme, locked.Id).Status == openapi.Released
	})
	if a.file(t, ada, acme, clean.Id).Unscanned {
		t.Error("a file clamd judged clean is marked as not checked")
	}
	if !a.file(t, ada, acme, locked.Id).Unscanned {
		t.Error("an encrypted archive is not marked as not checked")
	}
}

func TestWithoutAScannerEveryFileIsReleasedAsNotCheckedAndWithoutAPreview(t *testing.T) {
	a := newApp(t)
	a.scanner = nil
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	image := a.upload(t, ada, acme, channel.Id, "chart.png", pngOf(t, 64, 48))
	a.startWorker(t)
	eventually(t, "the release without a scanner", func() bool {
		return a.file(t, ada, acme, image.Id).Status == openapi.Released
	})
	if released := a.file(t, ada, acme, image.Id); !released.Unscanned || released.Thumbnail != nil {
		t.Errorf("without a scanner the image is %+v, want it marked as not checked and without a preview", released)
	}
	if n := a.count(t, "select count(*) from river.river_job where kind = 'file_thumbnail' and args->>'fileId' = $1", image.Id.String()); n != 0 {
		t.Errorf("%d preview jobs for an image nobody checked", n)
	}
}

// While clamd cannot be reached the file stays locked, and the job tries again later.
func TestAFileStaysLockedWhileTheScannerCannotBeReached(t *testing.T) {
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	file := a.upload(t, ada, acme, channel.Id, "notes.txt", []byte("Hallo"))
	// Nothing listens on port 1.
	a.scanner = clamav.New("127.0.0.1:1")
	a.startWorker(t)
	eventually(t, "a failed attempt", func() bool {
		return a.count(t, `select count(*) from river.river_job
			where kind = 'file_scan' and state = 'retryable' and queue = 'scans' and max_attempts = 10
			  and coalesce(array_length(errors, 1), 0) >= 1`) == 1
	})
	if got := a.file(t, ada, acme, file.Id); got.Status != openapi.Scanning || got.Url != nil {
		t.Errorf("after a failed scan the file is %+v, want it still locked", got)
	}
}
