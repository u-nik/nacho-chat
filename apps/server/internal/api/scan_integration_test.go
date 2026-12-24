//go:build integration

package api_test

import (
	"archive/zip"
	"bytes"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"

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
// other (docs/specification.md 5.10).
func TestMalwareIsBlockedAndOnlyItsUploaderToldWhy(t *testing.T) {
	t.Parallel()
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
	if told := heard[0]; told.SpaceID != acme.Id || told.ConversationID != channel.Id || told.FileID != virus.Id || told.Name != "" {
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
	// The owner reads it as done by nobody: the system blocked the file. It names the file and where it is.
	blocked := into[openapi.AuditEventList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/audit-events?action=file.blocked"), nil), http.StatusOK).Items
	if len(blocked) != 1 || blocked[0].Actor != nil || blocked[0].Target == nil || blocked[0].Target.Id != virus.Id ||
		blocked[0].Target.Name == nil || *blocked[0].Target.Name != "eicar.com" ||
		blocked[0].Target.ConversationId == nil || *blocked[0].Target.ConversationId != channel.Id || blocked[0].Target.MessageId == nil {
		t.Errorf("the log shows the blocked file as %+v", blocked)
	}
}

// A file clamd cannot look into is released with the note that nobody checked it, and so is every file
// where there is no scanner at all. Such an image gets no preview: its decoder would read what nobody
// checked.
func TestWhatNobodyCouldCheckIsReleasedAsNotChecked(t *testing.T) {
	t.Parallel()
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
	t.Parallel()
	a := newApp(t)
	a.Scanner = nil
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
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	file := a.upload(t, ada, acme, channel.Id, "notes.txt", []byte("Hallo"))
	// Nothing listens on port 1.
	a.Scanner = clamav.New("127.0.0.1:1")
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

// A verdict counts only for the whole file: when the object store gives fewer bytes than the upload
// confirmed, the scan is no verdict, and the file stays locked until a later attempt reads it whole.
func TestAScanOfLessThanTheWholeFileIsNoVerdict(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	file := a.upload(t, ada, acme, channel.Id, "notes.txt", []byte("Hallo"))
	// As if the object had broken off after five of six bytes.
	a.sql(t, "update files set size = size + 1 where id = $1", file.Id)
	a.startWorker(t)
	eventually(t, "a failed attempt", func() bool {
		return a.count(t, `select count(*) from river.river_job
			where kind = 'file_scan' and state = 'retryable' and errors[1]->>'error' like '%read 5 of 6 bytes%'`) == 1
	})
	if got := a.file(t, ada, acme, file.Id); got.Status != openapi.Scanning {
		t.Errorf("after a scan of part of the file it is %+v, want it still locked", got)
	}
}

// A run that finds the file judged already says so once more: The earlier run may have failed after its
// transaction, before the conversation heard of it.
func TestARepeatedScanAnnouncesWhatAnEarlierRunDecided(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	file := a.upload(t, ada, acme, channel.Id, "notes.txt", []byte("Hallo"))
	a.sayWith(t, ada, acme, channel.Id, "look at this", file.Id)
	// The release of the earlier run, without its announcement.
	a.sql(t, "update files set status = 'released' where id = $1", file.Id)

	live := a.startRealtime(t)
	adasTab := live.open(t, ada)
	a.startWorker(t)
	if shown := adasTab.hears(t, "message.updated")[0].Message.Attachments[0]; shown.Status != openapi.Released || shown.Url == nil {
		t.Errorf("after the repeated run the message shows %+v, want the file released", shown)
	}
	live.quiet(t, adasTab)
}

// A blocked file goes out with no message, even from a tab that missed the event about it.
func TestABlockedFileCannotBeSent(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	virus := a.upload(t, ada, acme, channel.Id, "eicar.com", []byte(eicar))
	a.startWorker(t)
	eventually(t, "the block", func() bool { return a.file(t, ada, acme, virus.Id).Status == openapi.Blocked })
	got := a.call(t, ada, http.MethodPost, conversationPath(acme, channel.Id, "/messages"),
		object{"clientId": uuid.NewString(), "body": "look at this", "attachments": []uuid.UUID{virus.Id}})
	if !got.failed(t, http.StatusBadRequest, "invalid_request") || strings.Join(got.fields(t), ",") != "attachments: invalid" {
		t.Errorf("sending a blocked file: status %d, body %q", got.status, got.body)
	}
}

// A file whose scan the queue gave up, because clamd stayed away for hours, gets a new one with the next
// cleanup. One whose scan has not ended gets no second.
func TestAScanTheQueueGaveUpIsQueuedAgain(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	givenUp := a.upload(t, ada, acme, channel.Id, "given-up.txt", []byte("Hallo"))
	waiting := a.upload(t, ada, acme, channel.Id, "waiting.txt", []byte("Hallo"))
	a.sql(t, "update files set created_at = now() - interval '5 hours' where id = any($1)", []uuid.UUID{givenUp.Id, waiting.Id})
	a.sql(t, `update river.river_job set state = 'discarded', finalized_at = now()
		where kind = 'file_scan' and args->>'fileId' = $1`, givenUp.Id.String())
	a.sql(t, `update river.river_job set state = 'scheduled', scheduled_at = now() + interval '1 hour'
		where kind = 'file_scan' and args->>'fileId' = $1`, waiting.Id.String())
	// The cleanup runs when the worker starts.
	a.startWorker(t)
	eventually(t, "the release of the file whose scan was given up", func() bool {
		return a.file(t, ada, acme, givenUp.Id).Status == openapi.Released
	})
	if n := a.count(t, "select count(*) from river.river_job where kind = 'file_scan' and args->>'fileId' = $1", waiting.Id.String()); n != 1 {
		t.Errorf("%d scans for the file whose scan has not ended, want 1", n)
	}
}
