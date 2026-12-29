//go:build integration

package api_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
)

// storageOf returns what the files of a space take up, as its owner or an admin reads it.
func (a *app) storageOf(t *testing.T, who *person, space openapi.Space) openapi.SpaceStorage {
	t.Helper()
	read := into[openapi.Space](t, a.call(t, who, http.MethodGet, spacePath(space), nil), http.StatusOK)
	if read.Usage == nil || read.Usage.Storage == nil {
		t.Fatalf("%s reads the usage %+v, want it with the storage", who.name, read.Usage)
	}
	return *read.Usage.Storage
}

// occupied returns what really lies in the object store for a space, in bytes.
func (a *app) occupied(t *testing.T, space openapi.Space) (total int64) {
	t.Helper()
	keys, more, err := a.store.List(t.Context(), "spaces/"+space.Id.String()+"/")
	if err != nil || more {
		t.Fatalf("list the objects of %s: more %t, %v", space.Slug, more, err)
	}
	for _, key := range keys {
		size, err := a.store.Size(t.Context(), key)
		if err != nil {
			t.Fatalf("size of %s: %v", key, err)
		}
		total += size
	}
	return total
}

func (a *app) quota(t *testing.T, space openapi.Space, bytes int64) {
	t.Helper()
	a.sql(t, "update spaces set file_quota = $2 where id = $1", space.Id, bytes)
}

// cleanFiles has the running worker clean up once more: its periodic job runs at the start and then every hour.
func (a *app) cleanFiles(t *testing.T) {
	t.Helper()
	id := a.count(t, `insert into river.river_job (kind, args, queue, max_attempts, priority, state)
		values ('file_cleanup', '{}', 'default', 25, 1, 'available') returning id`)
	// It removes object by object, and one test has more than a thousand of them.
	apptest.EventuallyWithin(t, time.Minute, "a run of the cleanup", func() bool {
		return a.count(t, "select count(*) from river.river_job where id = $1 and state = 'completed'", id) == 1
	})
}

// holdFileQuota holds the lock under which files are counted until release is called; waiting says how many wait for it.
func (a *app) holdFileQuota(t *testing.T, space openapi.Space) (release func(), waiting func() int) {
	t.Helper()
	ctx := context.Background()
	hold, err := a.database.Owner(t).Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := dbgen.New(hold).LockFileQuota(ctx, space.Id.String()); err != nil {
		t.Fatal(err)
	}
	pid := hold.Conn().PgConn().PID()
	release = sync.OnceFunc(func() {
		if err := hold.Rollback(ctx); err != nil {
			t.Error(err)
		}
	})
	t.Cleanup(release)
	return release, func() int {
		return a.count(t, "select count(distinct pid) from pg_locks where not granted and $1 = any (pg_blocking_pids(pid))", pid)
	}
}

func (a *app) tryAnnounce(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, size int64) answer {
	t.Helper()
	return a.call(t, who, http.MethodPost, conversationPath(space, conversation, "/files"), object{"name": "more.bin", "size": size})
}

// The quota lets go of a deleted file at once, its object stays for 30 days: without a bound for both together,
// uploading and deleting in turn would fill the object store (docs/specification.md 3.11).
func TestUploadingAndDeletingInTurnEndsAtWhatASpaceMayOccupy(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme, other := a.space(t, ada, "acme"), a.space(t, ada, "other")
	channel, elsewhere := a.mainChannel(t, ada, acme), a.mainChannel(t, ada, other)
	if got := a.storageOf(t, ada, acme); got != (openapi.SpaceStorage{Quota: 5 << 30, Limit: 10 << 30}) {
		t.Errorf("a new space takes up %+v", got)
	}
	a.quota(t, acme, 1000)
	a.quota(t, other, 1000)
	a.upload(t, ada, other, elsewhere.Id, "theirs.bin", bytes.Repeat([]byte("o"), 700))

	// Each way a file leaves the quota: with its message, off its message, before it was sent, before it was confirmed.
	content := bytes.Repeat([]byte("c"), 400)
	remove := func(path string) {
		t.Helper()
		if got := a.call(t, ada, http.MethodDelete, path, nil); got.status != http.StatusNoContent {
			t.Fatalf("delete %s: status %d, body %q", path, got.status, got.body)
		}
	}
	ways := []func() uuid.UUID{
		func() uuid.UUID {
			file := a.upload(t, ada, acme, channel.Id, "a.bin", content)
			remove(messagePath(acme, channel.Id, a.sayWith(t, ada, acme, channel.Id, "with its message", file.Id).Id))
			return file.Id
		},
		func() uuid.UUID {
			file := a.upload(t, ada, acme, channel.Id, "b.bin", content)
			a.sayWith(t, ada, acme, channel.Id, "off its message", file.Id)
			remove(filePath(acme, file.Id))
			return file.Id
		},
		func() uuid.UUID {
			file := a.upload(t, ada, acme, channel.Id, "c.bin", content)
			remove(filePath(acme, file.Id))
			return file.Id
		},
		func() uuid.UUID {
			announced := a.announce(t, ada, acme, channel.Id, "d.bin", len(content))
			if status := a.put(t, announced.Upload, content); status != http.StatusOK {
				t.Fatalf("upload: status %d", status)
			}
			remove(filePath(acme, announced.File.Id))
			return announced.File.Id
		},
	}
	var deleted []uuid.UUID
	for i := range 5 {
		deleted = append(deleted, ways[i%len(ways)]())
	}
	refused := a.tryAnnounce(t, ada, acme, channel.Id, 1)
	if !refused.failed(t, http.StatusTooManyRequests, "storage_occupied") || refused.header.Get("Retry-After") != "" {
		t.Fatalf("uploading beyond what the space may occupy: status %d, body %q, Retry-After %q", refused.status, refused.body, refused.header.Get("Retry-After"))
	}
	// Whoever is beyond the quota as well hears of that: deleting helps there.
	if got := a.tryAnnounce(t, ada, acme, channel.Id, 1001); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("an upload beyond the quota: status %d, body %q", got.status, got.body)
	}
	full := a.storageOf(t, ada, acme)
	if full.Used != 0 || full.Kept != 2000 || full.Quota != 1000 || full.Limit != 2000 {
		t.Errorf("the full space takes up %+v", full)
	}
	if got := a.occupied(t, acme); got != full.Limit {
		t.Errorf("%d bytes lie in the object store, want the %d the space may occupy", got, full.Limit)
	}
	// The other space is none the worse for it.
	if got := a.storageOf(t, ada, other); got.Used != 700 || got.Kept != 0 || got.FirstRemovalAt != nil || got.LastRemovalAt != nil {
		t.Errorf("the other space takes up %+v", got)
	}
	into[openapi.FileUpload](t, a.tryAnnounce(t, ada, other, elsewhere.Id, 300), http.StatusCreated)

	// Room comes back only as the cleanup removes what was deleted 30 days ago, not because the space is full.
	a.sql(t, "update files set deleted_at = now() - interval '29 days' where id = any($1)", deleted[2:])
	a.sql(t, "update files set deleted_at = now() - interval '31 days' where id = any($1)", deleted[:2])
	if got := a.tryAnnounce(t, ada, acme, channel.Id, 1); !got.failed(t, http.StatusTooManyRequests, "storage_occupied") {
		t.Errorf("before the cleanup has run: status %d, body %q", got.status, got.body)
	}
	a.startWorker(t)
	eventually(t, "the removal of what was deleted long ago", func() bool {
		return a.count(t, "select count(*) from files where id = any($1)", deleted) == 3
	})
	after := a.storageOf(t, ada, acme)
	if after.Used != 0 || after.Kept != 1200 || a.occupied(t, acme) != 1200 {
		t.Errorf("after the cleanup the space takes up %+v, and %d bytes lie in the object store", after, a.occupied(t, acme))
	}
	due := time.Now().Add(24 * time.Hour)
	if after.FirstRemovalAt == nil || after.LastRemovalAt == nil || after.FirstRemovalAt.Sub(due).Abs() > 5*time.Minute || after.LastRemovalAt.Sub(due).Abs() > 5*time.Minute {
		t.Errorf("the rest goes from %v to %v, want in a day", after.FirstRemovalAt, after.LastRemovalAt)
	}
	a.upload(t, ada, acme, channel.Id, "again.bin", bytes.Repeat([]byte("n"), 800))
	if got := a.tryAnnounce(t, ada, acme, channel.Id, 1); !got.failed(t, http.StatusTooManyRequests, "storage_occupied") {
		t.Errorf("once the room is used up again: status %d, body %q", got.status, got.body)
	}
}

func TestParallelUploadsDoNotGetPastWhatASpaceMayOccupy(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	a.quota(t, acme, 1000)
	for range 2 {
		file := a.upload(t, ada, acme, channel.Id, "gone.bin", bytes.Repeat([]byte("g"), 750))
		if got := a.call(t, ada, http.MethodDelete, filePath(acme, file.Id), nil); got.status != http.StatusNoContent {
			t.Fatalf("take back: status %d", got.status)
		}
	}
	// The uploads line up behind this lock, so that several are under way at once whatever the machine is busy with.
	release, waiting := a.holdFileQuota(t, acme)
	// 500 bytes are left, while the quota alone would take three of these.
	answers := make([]answer, 12)
	var wg sync.WaitGroup
	for i := range answers {
		wg.Go(func() { answers[i] = a.tryAnnounce(t, ada, acme, channel.Id, 300) })
	}
	eventually(t, "uploads waiting for each other", func() bool { return waiting() > 1 })
	release()
	wg.Wait()
	taken := 0
	for _, got := range answers {
		if got.status == http.StatusCreated {
			taken++
		} else if !got.failed(t, http.StatusTooManyRequests, "storage_occupied") {
			t.Errorf("a refused upload: status %d, body %q", got.status, got.body)
		}
	}
	if got := a.storageOf(t, ada, acme); taken != 1 || got.Used != 300 || got.Kept != 1500 {
		t.Errorf("%d of %d uploads were taken, and the space takes up %+v, want one", taken, len(answers), got)
	}
}

// What nobody confirmed counts as long as its content may lie in the object store. The cleanup finds out, and makes
// sure that what has not arrived by then never does.
func TestAnUploadNobodyConfirmedCountsAsLongAsItMayBeThere(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	a.quota(t, acme, 1000)
	content := bytes.Repeat([]byte("c"), 300)
	announce := func(name string) openapi.FileUpload { return a.announce(t, ada, acme, channel.Id, name, len(content)) }
	arrived, missing, withdrawn := announce("arrived.bin"), announce("missing.bin"), announce("withdrawn.bin")
	if status := a.put(t, arrived.Upload, content); status != http.StatusOK {
		t.Fatalf("upload: status %d", status)
	}
	if got := a.call(t, ada, http.MethodDelete, filePath(acme, withdrawn.File.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("take back: status %d", got.status)
	}
	expect := func(when string, used, kept int64) {
		t.Helper()
		if got := a.storageOf(t, ada, acme); got.Used != used || got.Kept != kept {
			t.Errorf("%s the space takes up %+v, want %d in use and %d kept", when, got, used, kept)
		}
	}
	expect("while the uploads may run,", 600, 300)
	a.startWorker(t)
	a.cleanFiles(t)
	expect("after a cleanup within the hour,", 600, 300)

	a.sql(t, "update files set created_at = created_at - interval '61 minutes' where space_id = $1", acme.Id)
	expect("after an hour,", 0, 900)
	lapsed := a.storageOf(t, ada, acme)
	// Nobody has taken back the two; the cleanup will, 24 hours after they were announced.
	if want := time.Now().Add(31*24*time.Hour - 61*time.Minute); lapsed.LastRemovalAt == nil || lapsed.LastRemovalAt.Sub(want).Abs() > 5*time.Minute {
		t.Errorf("the last of them goes at %v, want about %v", lapsed.LastRemovalAt, want)
	}
	a.cleanFiles(t)
	expect("once the cleanup has looked,", 0, 300)
	if got := a.occupied(t, acme); got != 300 {
		t.Errorf("%d bytes lie in the object store, want those of the one upload", got)
	}
	for _, late := range []openapi.FileUpload{missing, withdrawn} {
		if status := a.put(t, late.Upload, content); status != http.StatusPreconditionFailed {
			t.Errorf("the upload of %s after the cleanup: status %d", late.File.Name, status)
		}
	}
	if got := a.call(t, ada, http.MethodPut, filePath(acme, missing.File.Id, "/completion"), nil); !got.failed(t, http.StatusConflict, "upload_incomplete") {
		t.Errorf("confirming what never arrived: status %d, body %q", got.status, got.body)
	}

	// A run that ended before it noted what it found leaves empty objects behind. The next one knows them.
	a.sql(t, "update files set arrived = null where space_id = $1", acme.Id)
	expect("as long as nothing is noted,", 0, 900)
	a.cleanFiles(t)
	expect("after the run that followed,", 0, 300)

	// All three go for good like every deleted file, the empty objects with them.
	a.sql(t, "update files set deleted_at = now() - interval '31 days' where space_id = $1", acme.Id)
	a.cleanFiles(t)
	expect("in the end,", 0, 0)
	if keys, _, err := a.store.List(t.Context(), "spaces/"+acme.Id.String()+"/"); err != nil || len(keys) != 0 {
		t.Errorf("objects left behind: %v, %v", keys, err)
	}
}

// refusingStore does not let some keys be closed, the way a store does while an upload to them is under way.
type refusingStore struct {
	chat.Store
	keys []string
	with error
}

func (s *refusingStore) Create(ctx context.Context, key, contentType string, data []byte) error {
	if slices.Contains(s.keys, key) {
		return s.with
	}
	return s.Store.Create(ctx, key, contentType, data)
}

func TestUploadsTheStoreWillNotLetCloseCountAndHoldUpNoOther(t *testing.T) {
	t.Parallel()
	for name, with := range map[string]error{
		"refused": &storage.Error{Operation: "create object", Status: http.StatusConflict, Code: "ConditionalRequestConflict"},
		"held up": fmt.Errorf("create object: %w", context.DeadlineExceeded),
	} {
		t.Run(name, func(t *testing.T) {
			a := newApp(t)
			ada := a.person(t, "ada")
			acme, other := a.space(t, ada, "acme"), a.space(t, ada, "other")
			// As many as a message carries, all of them older than the others.
			var stuck []string
			for range 10 {
				stuck = append(stuck, a.objectKey(t, a.announce(t, ada, acme, a.mainChannel(t, ada, acme).Id, "stuck.bin", 30).File.Id))
			}
			a.announce(t, ada, acme, a.mainChannel(t, ada, acme).Id, "missing.bin", 200)
			a.announce(t, ada, other, a.mainChannel(t, ada, other).Id, "missing.bin", 100)
			a.sql(t, "update files set created_at = created_at - interval '61 minutes' where space_id = any($1)", []uuid.UUID{acme.Id, other.Id})
			a.startWorkerOn(t, &refusingStore{Store: a.store, keys: stuck, with: with})
			eventually(t, "the look at the other two", func() bool {
				return a.count(t, "select count(*) from files where arrived = false") == 2
			})
			if got := a.storageOf(t, ada, acme); got.Kept != 300 {
				t.Errorf("acme takes up %+v, want the uploads that may still arrive", got)
			}
			if got := a.storageOf(t, ada, other); got.Kept != 0 {
				t.Errorf("the other space takes up %+v", got)
			}
			// The run says that it left something undone, and is tried again.
			eventually(t, "the failed run", func() bool {
				return a.count(t, "select count(*) from river.river_job where kind = 'file_cleanup' and jsonb_array_length(to_jsonb(errors)) > 0") > 0
			})
		})
	}
}

// Nobody uploads into a full space until its deleted files are gone: a run takes all that are due, not only one batch.
func TestARunRemovesMoreDeletedFilesThanABatch(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme, other := a.space(t, ada, "acme"), a.space(t, ada, "other")
	// More than two batches: the worker's own first run takes one as well.
	for i, space := range []openapi.Space{acme, other} {
		due := []int{1100, 1}[i]
		channel := a.mainChannel(t, ada, space)
		one := a.upload(t, ada, space, channel.Id, "one.bin", []byte("x"))
		// Their objects are gone already, as after a run that stopped before it removed the rows.
		a.sql(t, `insert into files (space_id, id, conversation_id, uploader_id, name, size, media_type, object_key, status, deleted_at)
			select space_id, gen_random_uuid(), conversation_id, uploader_id, name, size, media_type, object_key || '-' || n, 'released', now() - interval '31 days'
			from files, generate_series(1, $2::int) n where id = $1`, one.Id, due)
	}
	a.startWorker(t)
	a.cleanFiles(t)
	for _, space := range []openapi.Space{acme, other} {
		if got := a.storageOf(t, ada, space); got.Used != 1 || got.Kept != 0 {
			t.Errorf("after one run %s takes up %+v", space.Slug, got)
		}
	}
}

// A blocked file is nobody's to download, but its object stays all the same.
func TestABlockedFileCountsLikeEveryOther(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	virus := a.upload(t, ada, acme, channel.Id, "eicar.com", []byte(eicar))
	a.startWorker(t)
	eventually(t, "the block", func() bool { return a.file(t, ada, acme, virus.Id).Status == openapi.Blocked })
	size := int64(len(eicar))
	if got := a.storageOf(t, ada, acme); got.Used != size || got.Kept != 0 {
		t.Errorf("with the blocked file the space takes up %+v", got)
	}
	if got := a.call(t, ada, http.MethodDelete, filePath(acme, virus.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("take back: status %d, body %q", got.status, got.body)
	}
	if got := a.storageOf(t, ada, acme); got.Used != 0 || got.Kept != size {
		t.Errorf("with the blocked file deleted the space takes up %+v", got)
	}
}

// thumbnailed uploads an image and returns it with what it occupies once its thumbnail is there.
func (a *app) thumbnailed(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, picture []byte) (openapi.File, int64) {
	t.Helper()
	before := a.storageOf(t, who, space).Occupied
	file := a.upload(t, who, space, conversation, "picture.png", picture)
	eventually(t, "the thumbnail", func() bool { return a.file(t, who, space, file.Id).Thumbnail != nil })
	return file, a.storageOf(t, who, space).Occupied - before
}

// A thumbnail lies in the object store as well, and can be larger than the image: it counts toward what the space
// occupies, though not toward its quota, and an image whose thumbnail would not fit any more stays without one.
func TestThumbnailsCountTowardWhatASpaceMayOccupy(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	picture := pngOf(t, 300, 200)
	size := int64(len(picture))
	a.startWorker(t)
	shown, with := a.thumbnailed(t, ada, acme, channel.Id, picture)
	if got := a.storageOf(t, ada, acme); with <= size || got.Used != size || got.Kept != 0 || a.occupied(t, acme) != with {
		t.Errorf("the image of %d bytes takes up %+v, and %d bytes lie in the object store", size, got, a.occupied(t, acme))
	}
	if got := a.call(t, ada, http.MethodDelete, filePath(acme, shown.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("take back: status %d", got.status)
	}
	if got := a.storageOf(t, ada, acme); got.Used != 0 || got.Kept != with || got.Occupied != with {
		t.Errorf("deleted, it takes up %+v, want the %d as before", got, with)
	}

	// Room for the image to the byte, and none for its thumbnail.
	fill := (with+size)%2 + 2
	a.quota(t, acme, (with+size+fill)/2)
	a.upload(t, ada, acme, channel.Id, "fill.bin", bytes.Repeat([]byte("f"), int(fill)))
	last := a.upload(t, ada, acme, channel.Id, "last.png", picture)
	eventually(t, "the job of the thumbnail", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'file_thumbnail' and state = 'completed'") == 2
	})
	if got := a.file(t, ada, acme, last.Id); got.Status != openapi.Released || got.Thumbnail != nil {
		t.Errorf("the image without room for a thumbnail is %+v, want it released without one", got)
	}
	if got := a.storageOf(t, ada, acme); got.Occupied != got.Limit || a.occupied(t, acme) != got.Limit {
		t.Errorf("the full space takes up %+v, and %d bytes lie in the object store", got, a.occupied(t, acme))
	}
}

// Two thumbnails made at the same time do not each see the room that is left for one.
func TestParallelThumbnailsDoNotGetPastWhatASpaceMayOccupy(t *testing.T) {
	t.Parallel()
	picture := pngOf(t, 300, 200)
	size := int64(len(picture))
	probe := newApp(t)
	eve := probe.person(t, "eve")
	globex := probe.space(t, eve, "globex")
	probe.startWorker(t)
	_, with := probe.thumbnailed(t, eve, globex, probe.mainChannel(t, eve, globex).Id, picture)

	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	channel := a.mainChannel(t, ada, acme)
	images := []uuid.UUID{a.upload(t, ada, acme, channel.Id, "a.png", picture).Id, a.upload(t, ada, acme, channel.Id, "b.png", picture).Id}
	// Room for one thumbnail; an odd number leaves a byte.
	a.quota(t, acme, (size+with+1)/2)
	release, waiting := a.holdFileQuota(t, acme)
	a.startWorker(t)
	eventually(t, "both thumbnails waiting for each other", func() bool { return waiting() == 2 })
	release()
	eventually(t, "the jobs of the thumbnails", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'file_thumbnail' and state = 'completed'") == 2
	})
	if n := a.count(t, "select count(*) from files where id = any($1) and thumbnail_key is not null", images); n != 1 {
		t.Errorf("%d of the two images have a thumbnail, want the one that fits", n)
	}
	if got := a.storageOf(t, ada, acme); got.Occupied > got.Limit || a.occupied(t, acme) != got.Occupied {
		t.Errorf("the space takes up %+v, and %d bytes lie in the object store", got, a.occupied(t, acme))
	}
}

// A run that fails after it stored the thumbnail has noted its size already: the next one does not count it twice.
func TestAThumbnailTriedAgainCountsOnce(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	picture := pngOf(t, 300, 200)
	file := a.upload(t, ada, acme, a.mainChannel(t, ada, acme).Id, "chart.png", picture)
	store := &failingStore{Store: a.store, stored: make(chan struct{}), resume: make(chan struct{})}
	a.startWorkerOn(t, store)
	select {
	case <-store.stored:
	case <-time.After(20 * time.Second):
		t.Fatal("the thumbnail job stored nothing")
	}
	// Exactly what the image occupies with its thumbnail; an odd number leaves a byte.
	a.quota(t, acme, (a.occupied(t, acme)+1)/2)
	close(store.resume)
	eventually(t, "the thumbnail of the second run", func() bool { return a.file(t, ada, acme, file.Id).Thumbnail != nil })
	if got := a.storageOf(t, ada, acme); got.Occupied != a.occupied(t, acme) {
		t.Errorf("the space takes up %+v, and %d bytes lie in the object store", got, a.occupied(t, acme))
	}
}

// The copies of the files of a shared channel are the space's as well, but another space sends them: they count, and
// nothing holds them up (3.27). What the space uploads itself is refused then.
func TestTheCopiesOfASharedChannelCountWithoutBeingRefused(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	a.quota(t, s.globex, 10)
	content := bytes.Repeat([]byte("p"), 25)
	file := a.upload(t, s.ada, s.acme, s.launch.Id, "plan.txt", content)
	said := a.sayWith(t, s.ada, s.acme, s.launch.Id, "the plan", file.Id)
	a.copied(t, s.tim, s.globex, s.copy.Id, "the file in globex", func(message openapi.Message) bool {
		return message.Body == "the plan" && len(message.Attachments) == 1 && message.Attachments[0].Status == openapi.Released
	})
	if got := a.storageOf(t, s.bob, s.globex); got.Used != 25 || got.Kept != 0 || got.Limit != 20 {
		t.Errorf("with the copy globex takes up %+v", got)
	}
	if got := a.call(t, s.ada, http.MethodDelete, messagePath(s.acme, s.launch.Id, said.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	eventually(t, "the deletion of the copy", func() bool { return a.storageOf(t, s.bob, s.globex).Kept == 25 })
	if got := a.tryAnnounce(t, s.tim, s.globex, s.copy.Id, 1); !got.failed(t, http.StatusTooManyRequests, "storage_occupied") {
		t.Errorf("an upload beyond what the copies left: status %d, body %q", got.status, got.body)
	}
}

// brokenCopyStore fails the first copy of an object, once the test has let it go.
type brokenCopyStore struct {
	chat.Store
	once    sync.Once
	started chan struct{}
	resume  chan struct{}
}

func (s *brokenCopyStore) Copy(ctx context.Context, from, to string) error {
	broken := false
	s.once.Do(func() {
		close(s.started)
		select {
		case <-s.resume:
		case <-ctx.Done():
		}
		broken = true
	})
	if broken {
		return errors.New("the connection broke before the object was copied")
	}
	return s.Store.Copy(ctx, from, to)
}

// The copy of a file of a shared channel is no upload whose address runs out: however long its job takes, the cleanup
// puts nothing under its key, which the next run of the job would take for the copied object.
func TestTheCleanupLeavesACopyThatIsStillUnderWay(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.acceptedSharing(t)
	store := &brokenCopyStore{Store: a.store, started: make(chan struct{}), resume: make(chan struct{})}
	a.startWorkerOn(t, store)
	a.linked(t, s)
	content := []byte("the plan for the launch")
	file := a.upload(t, s.ada, s.acme, s.launch.Id, "plan.txt", content)
	a.sayWith(t, s.ada, s.acme, s.launch.Id, "the plan", file.Id)
	select {
	case <-store.started:
	case <-time.After(20 * time.Second):
		t.Fatal("no job copies the file")
	}
	a.sql(t, "update files set created_at = created_at - interval '61 minutes' where original_id = $1", file.Id)
	a.cleanFiles(t)
	if n := a.count(t, "select count(*) from files where original_id = $1 and arrived is null", file.Id); n != 1 {
		t.Error("the cleanup looked at the copy that is still under way")
	}
	close(store.resume)
	copied := a.copied(t, s.tim, s.globex, s.copy.Id, "the file in globex", func(message openapi.Message) bool {
		return message.Body == "the plan" && len(message.Attachments) == 1 && message.Attachments[0].Status == openapi.Released
	})
	if _, got := a.download(t, s.tim, filePath(s.globex, copied.Attachments[0].Id, "/content")); !bytes.Equal(got, content) {
		t.Errorf("tim downloads %q from globex", got)
	}
}

func TestOnlyOwnersAndAdminsReadWhatASpaceTakesUp(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, kim, mia := a.person(t, "ada"), a.person(t, "kim"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, kim, "admin")
	a.join(t, ada, acme, mia, "member")
	// A quota as high as it goes is none, and twice as much does not turn into a negative bound.
	a.quota(t, acme, math.MaxInt64)
	a.upload(t, mia, acme, a.mainChannel(t, mia, acme).Id, "a.bin", []byte("content"))
	for _, who := range []*person{ada, kim} {
		if got := a.storageOf(t, who, acme); got.Used != 7 || got.Quota != math.MaxInt64 || got.Limit != math.MaxInt64-1 {
			t.Errorf("%s reads %+v", who.name, got)
		}
	}
	if read := into[openapi.Space](t, a.call(t, mia, http.MethodGet, spacePath(acme), nil), http.StatusOK); read.Usage != nil {
		t.Errorf("a member reads %+v", read.Usage)
	}
}
