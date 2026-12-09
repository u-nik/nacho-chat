package web

import (
	"context"
	"errors"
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

// The files of a build stay for AssetKeep after a pod of it last published them, then they go with their
// period. What a newer build published stays, the file both have included, and so does every key the cleanup
// does not know.
func TestTheCleanupRemovesThePeriodsThatEnded90DaysAgo(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	siteA, _ := buildSite(t, buildA, bucket, at)
	publishOnce(t, siteA)
	first := at.Now()
	at.Advance(2 * assetPeriod)
	siteB, _ := buildSite(t, buildB, bucket, at)
	publishOnce(t, siteB)
	second := at.Now()
	unknown := []string{assetPrefix + "plain-abcdefgh.js", assetPrefix + "latest/plain-abcdefgh.js"}
	for _, key := range unknown {
		bucket.put(key, []byte("x"))
	}
	// Whatever else lies in a period goes with it.
	below := keyAt(first, "sub/deep-abcdefgh.js")
	bucket.put(below, []byte("x"))

	// The period of the first build ended less than AssetKeep ago.
	ended := periodStart(first).Add(assetPeriod)
	if err := runCleanup(t, bucket, ended.Add(AssetKeep-time.Second)); err != nil {
		t.Fatal(err)
	}
	if removed := bucket.count("delete"); removed != 0 {
		t.Errorf("%d files went within 90 days of their period", removed)
	}

	if err := runCleanup(t, bucket, ended.Add(AssetKeep)); err != nil {
		t.Fatal(err)
	}
	for name := range buildA {
		if bucket.has(keyAt(first, name)) {
			t.Errorf("%s of the first build stayed", name)
		}
	}
	if bucket.has(below) {
		t.Errorf("%s stayed after its period went", below)
	}
	for name := range buildB {
		if !bucket.has(keyAt(second, name)) {
			t.Errorf("%s of the newer build went", name)
		}
	}
	for _, key := range unknown {
		if !bucket.has(key) {
			t.Errorf("%s, which no pod put there, went", key)
		}
	}
}

// A file a pod published in the last second of a period still stays for AssetKeep, not a second less.
func TestAFilePublishedAtTheEndOfAPeriodStaysFor90Days(t *testing.T) {
	bucket := newMemoryBucket()
	published := periodStart(newClock().Now()).Add(assetPeriod - time.Second)
	site, _ := buildSite(t, buildB, bucket, &clock{now: published})
	publishOnce(t, site)
	key := keyAt(published, "index-BBBBBBBB.js")

	if err := runCleanup(t, bucket, published.Add(AssetKeep)); err != nil {
		t.Fatal(err)
	}
	if !bucket.has(key) {
		t.Error("the file went within 90 days of its publication")
	}
	if err := runCleanup(t, bucket, published.Add(AssetKeep+time.Second)); err != nil {
		t.Fatal(err)
	}
	if bucket.has(key) {
		t.Error("the file stayed although its period ended 90 days ago")
	}
}

// A build that has a file of an old period again and publishes while the cleanup runs keeps it: it put its own
// copy into the current period, which the run does not touch, whatever it lists and whenever.
func TestTheCleanupLeavesWhatIsPublishedWhileItRuns(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	siteA, _ := buildSite(t, buildA, bucket, at)
	publishOnce(t, siteA)
	first := at.Now()
	at.Advance(AssetKeep + 2*assetPeriod)
	siteB, _ := buildSite(t, buildB, bucket, at)

	for name, publish := range map[string]func(){
		"after the run listed":           func() { bucket.afterList = func(string) { bucket.afterList = nil; publishOnce(t, siteB) } },
		"before the run's first removal": func() { bucket.beforeDelete = func(string) { bucket.beforeDelete = nil; publishOnce(t, siteB) } },
	} {
		bucket.put(keyAt(first, "shared-SSSSSSSS.js"), []byte(buildA["assets/shared-SSSSSSSS.js"]))
		for file := range buildB {
			bucket.mu.Lock()
			delete(bucket.objects, keyAt(at.Now(), file))
			bucket.mu.Unlock()
		}
		publish()
		if err := runCleanup(t, bucket, at.Now()); err != nil {
			t.Fatal(err)
		}
		for file := range buildB {
			if !bucket.has(keyAt(at.Now(), file)) {
				t.Errorf("%s: %s of the build that published went", name, file)
			}
		}
		if bucket.has(keyAt(first, "shared-SSSSSSSS.js")) {
			t.Errorf("%s: the copy of the old period stayed", name)
		}
	}
}

// A removal that fails ends the run with its error; the next run removes the rest.
func TestTheCleanupGoesOnWhereAFailedRunStopped(t *testing.T) {
	bucket := &failingDeletes{memoryBucket: newMemoryBucket(), after: 2}
	at := newClock()
	site, _ := buildSite(t, buildA, bucket, at)
	publishOnce(t, site)
	first := at.Now()
	later := first.Add(AssetKeep + 2*assetPeriod)

	if err := runCleanup(t, bucket, later); err == nil {
		t.Error("the run succeeded although a removal failed")
	}
	left := 0
	for name := range buildA {
		if bucket.has(keyAt(first, name)) {
			left++
		}
	}
	if left != len(buildA)-2 {
		t.Errorf("%d files left after the failed run, want %d", left, len(buildA)-2)
	}
	bucket.after = -1
	if err := runCleanup(t, bucket, later); err != nil {
		t.Fatal(err)
	}
	for name := range buildA {
		if bucket.has(keyAt(first, name)) {
			t.Errorf("%s stayed after the next run", name)
		}
	}
}

// failingDeletes fails every removal after the first so many; a negative number: none.
type failingDeletes struct {
	*memoryBucket
	after int
}

func (b *failingDeletes) Delete(ctx context.Context, key string) error {
	if b.after == 0 {
		return errors.New("connection reset")
	}
	if b.after > 0 {
		b.after--
	}
	return b.memoryBucket.Delete(ctx, key)
}
