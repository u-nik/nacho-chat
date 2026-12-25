//go:build integration

package web

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

// The bucket is shared by every test of a run: the files get names of their own.
func randomHash(t *testing.T) string {
	t.Helper()
	raw := make([]byte, 6)
	if _, err := rand.Read(raw); err != nil {
		t.Fatal(err)
	}
	return base64.RawURLEncoding.EncodeToString(raw)
}

type countingBucket struct {
	Bucket
	opens atomic.Int32
}

func (b *countingBucket) Open(ctx context.Context, key string) (io.ReadCloser, error) {
	b.opens.Add(1)
	return b.Bucket.Open(ctx, key)
}

// publishInBackground runs the publication of each site as api does, until the test ends, and waits until
// every site is ready.
func publishInBackground(t *testing.T, sites ...*Site) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{}, len(sites))
	for _, site := range sites {
		go func() {
			site.Publish(ctx)
			done <- struct{}{}
		}()
	}
	t.Cleanup(func() {
		cancel()
		for range sites {
			<-done
		}
	})
	deadline := time.Now().Add(30 * time.Second)
	for _, site := range sites {
		for site.Ready() != nil {
			if time.Now().After(deadline) {
				t.Fatal("the files are not in the object store after 30 s")
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
}

// Two pods of different builds over one bucket: each answers for the files of the other, and a name no build
// could have written never reaches the bucket.
func TestTwoBuildsAnswerForEachOthersFilesThroughOneBucket(t *testing.T) {
	t.Parallel()
	bucket := &countingBucket{Bucket: testenv.ObjectStore(t, "https://app.nacho.example")}
	shared := "assets/shared-" + randomHash(t) + ".js"
	filesA := map[string]string{
		"assets/index-" + randomHash(t) + ".js":  "console.log('a')",
		"assets/index-" + randomHash(t) + ".css": "body{color:red}",
		"assets/lazy-" + randomHash(t) + ".js":   "export const lazy = 'a'",
		shared:                                   "export const shared = 1",
	}
	filesB := map[string]string{
		"assets/index-" + randomHash(t) + ".js": "console.log('b')",
		"assets/lazy-" + randomHash(t) + ".js":  "export const lazy = 'b'",
		shared:                                  "export const shared = 1",
	}
	// The clock stands still: ready means published, not that publishWait has passed.
	at := &clock{now: time.Now()}
	siteA, _ := buildSite(t, filesA, bucket, at)
	siteB, _ := buildSite(t, filesB, bucket, at)
	publishInBackground(t, siteA, siteB)

	for _, c := range []struct {
		name  string
		site  *Site
		files map[string]string
	}{{"old pod, new files", siteA, filesB}, {"new pod, old files", siteB, filesA}} {
		for name, content := range c.files {
			response := serve(c.site, http.MethodGet, "/"+name)
			if response.Code != http.StatusOK || response.Body.String() != content {
				t.Errorf("%s: %s: status %d, body %q", c.name, name, response.Code, response.Body.String())
				continue
			}
			if got := response.Header().Get("Cache-Control"); got != "public, max-age=31536000, immutable" {
				t.Errorf("%s: %s: cache %q", c.name, name, got)
			}
		}
	}

	opens := bucket.opens.Load()
	for _, target := range []string{"/assets/gone.js", "/assets/index.html", "/assets/x-123.js", "/assets/.x-abcdefgh.js"} {
		if response := serve(siteA, http.MethodGet, target); response.Code != http.StatusNotFound {
			t.Errorf("%s: status %d, want 404", target, response.Code)
		}
	}
	if bucket.opens.Load() != opens {
		t.Error("a name no build could have written reached the bucket")
	}
	// A name of the pattern that no build published: 404, from the bucket.
	if response := serve(siteA, http.MethodGet, "/assets/never-"+randomHash(t)+".js"); response.Code != http.StatusNotFound {
		t.Errorf("unpublished file: status %d, want 404", response.Code)
	}
}

// Against the object store: the period of an old build goes with all its files, what a newer build published
// stays, the file both have included.
func TestTheCleanupRemovesOnlyThePeriodsOfOldBuildsFromTheBucket(t *testing.T) {
	t.Parallel()
	store := testenv.ObjectStore(t, "https://app.nacho.example")
	now := time.Now()
	shared := "assets/shared-" + randomHash(t) + ".js"
	onlyOld := "assets/old-" + randomHash(t) + ".js"
	onlyNew := "assets/new-" + randomHash(t) + ".js"
	// The bucket is that of every test, and the worker's tests run the cleanup now as well: it removes the same
	// period, and nothing of the current one.
	old := &clock{now: now.Add(-AssetKeep - 2*assetPeriod)}
	siteOld, _ := buildSite(t, map[string]string{shared: "s", onlyOld: "o"}, store, old)
	publishOnce(t, siteOld)
	recent := &clock{now: now}
	siteNew, _ := buildSite(t, map[string]string{shared: "s", onlyNew: "n"}, store, recent)
	publishOnce(t, siteNew)

	worker := NewAssetCleanupWorker(store)
	worker.now = func() time.Time { return now }
	if err := worker.Work(context.Background(), &river.Job[AssetCleanupArgs]{}); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	for key, want := range map[string]bool{
		keyAt(now, shared):        true,
		keyAt(now, onlyNew):       true,
		keyAt(old.Now(), shared):  false,
		keyAt(old.Now(), onlyOld): false,
	} {
		_, err := store.Size(ctx, key)
		if got := err == nil; got != want || (err != nil && !errors.Is(err, storage.ErrNotFound)) {
			t.Errorf("%s: there %v, want %v (%v)", key, got, want, err)
		}
	}
	// A pod of a third build still answers for the file both builds have, from the copy that stayed.
	other, _ := buildSite(t, map[string]string{"assets/index-" + randomHash(t) + ".js": "c"}, store, recent)
	if response := serve(other, http.MethodGet, "/"+shared); response.Code != http.StatusOK || response.Body.String() != "s" {
		t.Errorf("the shared file after the cleanup: status %d, body %q", response.Code, response.Body.String())
	}
}
