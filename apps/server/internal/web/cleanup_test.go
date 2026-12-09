package web

import (
	"context"
	"errors"
	"io"
	"testing"
	"time"

	"github.com/riverqueue/river"
)

func runCleanup(t *testing.T, bucket Bucket, now time.Time) error {
	t.Helper()
	worker := NewAssetCleanupWorker(bucket)
	worker.now = func() time.Time { return now }
	return worker.Work(context.Background(), &river.Job[AssetCleanupArgs]{})
}

// The files of a build stay while a pod of some build has published them within AssetKeep; then they go,
// and so do the marks older than that.
func TestTheCleanupRemovesWhatNoBuildHasPublishedFor90Days(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	start := at.Now()
	siteA, _ := buildSite(t, buildA, bucket, at)
	siteB, _ := buildSite(t, buildB, bucket, at)
	publishOnce(t, siteA)
	oldMark := buildMark(siteA.own, start)
	at.Advance(60 * 24 * time.Hour)
	publishOnce(t, siteB)
	// A file without a mark, from a pod that failed after its upload, and a key the cleanup does not know.
	bucket.put(assetPrefix+"stray-ZZZZZZZZ.js", []byte("x"))
	bucket.put(buildPrefix+"notes.txt", []byte("x"))

	// Within 90 days of the first build, everything stays except the file no build lists.
	if err := runCleanup(t, bucket, start.Add(AssetKeep)); err != nil {
		t.Fatal(err)
	}
	for name := range buildA {
		if !bucket.has(webPrefix + name) {
			t.Errorf("%s went within 90 days", name)
		}
	}
	if bucket.has(assetPrefix + "stray-ZZZZZZZZ.js") {
		t.Error("a file no build lists stayed")
	}

	if err := runCleanup(t, bucket, start.Add(AssetKeep+48*time.Hour)); err != nil {
		t.Fatal(err)
	}
	for name := range buildA {
		_, shared := buildB[name]
		if bucket.has(webPrefix+name) != shared {
			t.Errorf("%s: in the object store %v, want %v", name, !shared, shared)
		}
	}
	for name := range buildB {
		if !bucket.has(webPrefix + name) {
			t.Errorf("%s of the newer build went", name)
		}
	}
	if bucket.has(oldMark) || !bucket.has(buildMark(siteB.own, at.Now())) {
		t.Error("the old mark stayed or the new one went")
	}
	if !bucket.has(buildPrefix + "notes.txt") {
		t.Error("a key under web/builds/ that is no mark went")
	}
}

// A pod that publishes while the cleanup runs keeps its files: it marks its build before it puts them, and
// the cleanup reads the marks only after the files.
func TestTheCleanupKeepsWhatIsPublishedWhileItRuns(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	siteB, _ := buildSite(t, buildB, bucket, at)
	bucket.afterList = func(string) {
		bucket.afterList = nil
		publishOnce(t, siteB)
	}
	if err := runCleanup(t, bucket, at.Now()); err != nil {
		t.Fatal(err)
	}
	for name := range buildB {
		if !bucket.has(webPrefix + name) {
			t.Errorf("%s, published while the cleanup ran, went", name)
		}
	}
}

// A mark that cannot be read stops the run before anything goes.
func TestTheCleanupRemovesNothingWithoutReadingEveryMark(t *testing.T) {
	bucket := &failingOpens{memoryBucket: newMemoryBucket()}
	at := newClock()
	site, _ := buildSite(t, buildA, bucket, at)
	publishOnce(t, site)
	bucket.put(assetPrefix+"stray-ZZZZZZZZ.js", []byte("x"))
	if err := runCleanup(t, bucket, at.Now()); err == nil {
		t.Error("the run succeeded without reading the marks")
	}
	if !bucket.has(assetPrefix+"stray-ZZZZZZZZ.js") || bucket.count("delete") != 0 {
		t.Error("the run removed files without reading the marks")
	}
}

// A build that the cleanup does not know yet may need a file it is removing: a new build with a file only an old
// build listed marks itself and finds the file still there. The cleanup puts it back.
func TestTheCleanupPutsBackAFileABuildMarkedWhileItWasRemoved(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	siteOld, _ := buildSite(t, buildA, bucket, at)
	publishOnce(t, siteOld)
	now := at.Now().Add(AssetKeep + 48*time.Hour)
	siteNew, _ := buildSite(t, buildB, bucket, &clock{now: now})
	shared := assetPrefix + "shared-SSSSSSSS.js"
	bucket.beforeDelete = func(key string) {
		if key != shared {
			return
		}
		bucket.beforeDelete = nil
		publishOnce(t, siteNew)
		if !bucket.has(buildMark(siteNew.own, now)) {
			t.Fatal("the new build is not marked")
		}
	}
	if err := runCleanup(t, bucket, now); err != nil {
		t.Fatal(err)
	}
	for name, content := range buildB {
		body, err := bucket.Open(context.Background(), webPrefix+name)
		if err != nil {
			t.Errorf("%s of the new build: %v", name, err)
			continue
		}
		data, _ := io.ReadAll(body)
		if string(data) != content {
			t.Errorf("%s: %q, want %q", name, data, content)
		}
	}
	if bucket.has(assetPrefix + "index-AAAAAAAA.js") {
		t.Error("a file only the old build lists stayed")
	}
}

// The other way round: the cleanup removes a file after a new build found it there, but before it marked itself.
// The build decides what is missing only after its mark, and puts the file there itself.
func TestPublishingPutsBackWhatTheCleanupRemovedBeforeTheMark(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	siteOld, _ := buildSite(t, buildA, bucket, at)
	publishOnce(t, siteOld)
	now := at.Now().Add(AssetKeep + 48*time.Hour)
	siteNew, _ := buildSite(t, buildB, bucket, &clock{now: now})
	bucket.afterList = func(prefix string) {
		if prefix != webPrefix {
			return
		}
		bucket.afterList = nil
		if err := runCleanup(t, bucket, now); err != nil {
			t.Fatal(err)
		}
	}
	publishOnce(t, siteNew)
	for name := range buildB {
		if !bucket.has(webPrefix + name) {
			t.Errorf("%s of the new build is not in the object store", name)
		}
	}
}

// A job that ends right after it removed a file a new build needs still puts it back: the file is only in its
// memory then.
func TestTheCleanupPutsBackAFileWhenTheJobEndsAfterTheRemoval(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	siteOld, _ := buildSite(t, buildA, bucket, at)
	publishOnce(t, siteOld)
	now := at.Now().Add(AssetKeep + 48*time.Hour)
	siteNew, _ := buildSite(t, buildB, bucket, &clock{now: now})
	shared := assetPrefix + "shared-SSSSSSSS.js"
	ctx, end := context.WithCancel(context.Background())
	defer end()
	bucket.beforeDelete = func(key string) {
		if key == shared {
			bucket.beforeDelete = nil
			publishOnce(t, siteNew)
			end()
		}
	}
	worker := NewAssetCleanupWorker(bucket)
	worker.now = func() time.Time { return now }
	if err := worker.Work(ctx, &river.Job[AssetCleanupArgs]{}); err == nil {
		t.Error("the run succeeded although its context ended")
	}
	if !bucket.has(shared) {
		t.Error("the file the new build needs went with the end of the job")
	}
}

// A mark that appears while a file is removed and cannot be read may name the file: it goes back.
func TestTheCleanupPutsBackAFileWhenANewMarkCannotBeRead(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	bucket.put(assetPrefix+"stray-ZZZZZZZZ.js", []byte("x"))
	bucket.beforeDelete = func(string) {
		bucket.beforeDelete = nil
		bucket.put(buildMark([]string{"stray-ZZZZZZZZ.js"}, at.Now()), make([]byte, maxMarkSize+1))
	}
	if err := runCleanup(t, bucket, at.Now()); err == nil {
		t.Error("the run succeeded without reading the new mark")
	}
	if !bucket.has(assetPrefix + "stray-ZZZZZZZZ.js") {
		t.Error("the file went although a mark that could not be read may name it")
	}
}

type failingOpens struct {
	*memoryBucket
}

func (b *failingOpens) Open(context.Context, string) (io.ReadCloser, error) {
	return nil, errors.New("connection reset")
}
