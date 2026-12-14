package web

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// memoryBucket is an object store in memory with the rules of the real one: a key that is taken stays as it
// is, a list comes in pages in the order of the keys.
type memoryBucket struct {
	mu      sync.Mutex
	objects map[string][]byte
	calls   map[string]int
	// page is how many keys a list returns at most.
	page int
	// fail makes every call fail with it, failOn the calls of one kind: create, list, open or delete.
	fail   error
	failOn map[string]error
	// afterList runs after every list, with its prefix; beforeOpen and beforeDelete before every read and
	// removal, with its key. Like a real store, a list or read whose context has ended by then fails.
	afterList    func(prefix string)
	beforeOpen   func(key string)
	beforeDelete func(key string)
}

func newMemoryBucket() *memoryBucket {
	return &memoryBucket{objects: map[string][]byte{}, calls: map[string]int{}, page: 1000}
}

func (b *memoryBucket) count(operation string) int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.calls[operation]
}

func (b *memoryBucket) begin(operation string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.calls[operation]++
	if b.fail != nil {
		return b.fail
	}
	return b.failOn[operation]
}

// failing makes the calls of one kind fail with err from now on; nil ends that.
func (b *memoryBucket) failing(operation string, err error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.failOn == nil {
		b.failOn = map[string]error{}
	}
	b.failOn[operation] = err
}

func (b *memoryBucket) has(key string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	_, ok := b.objects[key]
	return ok
}

func (b *memoryBucket) put(key string, data []byte) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.objects[key] = data
}

func (b *memoryBucket) Create(ctx context.Context, key, _ string, data []byte) error {
	if err := b.begin("create"); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if _, ok := b.objects[key]; ok {
		return storage.ErrExists
	}
	b.objects[key] = bytes.Clone(data)
	return nil
}

func (b *memoryBucket) ListAfter(ctx context.Context, prefix, after string) ([]string, bool, error) {
	if err := b.begin("list"); err != nil {
		return nil, false, err
	}
	b.mu.Lock()
	var keys []string
	for key := range b.objects {
		if strings.HasPrefix(key, prefix) && key > after {
			keys = append(keys, key)
		}
	}
	b.mu.Unlock()
	slices.Sort(keys)
	more := len(keys) > b.page
	if more {
		keys = keys[:b.page]
	}
	if b.afterList != nil {
		b.afterList(prefix)
	}
	if err := ctx.Err(); err != nil {
		return nil, false, err
	}
	return keys, more, nil
}

func (b *memoryBucket) Open(ctx context.Context, key string) (io.ReadCloser, error) {
	if err := b.begin("open"); err != nil {
		return nil, err
	}
	if b.beforeOpen != nil {
		b.beforeOpen(key)
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	data, ok := b.objects[key]
	if !ok {
		return nil, storage.ErrNotFound
	}
	return io.NopCloser(bytes.NewReader(data)), nil
}

func (b *memoryBucket) Delete(_ context.Context, key string) error {
	if err := b.begin("delete"); err != nil {
		return err
	}
	if b.beforeDelete != nil {
		b.beforeDelete(key)
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	delete(b.objects, key)
	return nil
}

// buildA and buildB are two builds of the client: they share a chunk and differ in the rest.
var (
	buildA = map[string]string{
		"assets/index-AAAAAAAA.js":   "console.log('a')",
		"assets/index-AAAAAAAA.css":  "body{color:red}",
		"assets/shared-SSSSSSSS.js":  "export const shared = 1",
		"assets/lazy_a-Aa1_-zZ9.js":  "export const lazy = 'a'",
		"assets/data.de-AAAA1111.js": "export default {}",
	}
	buildB = map[string]string{
		"assets/index-BBBBBBBB.js":  "console.log('b')",
		"assets/shared-SSSSSSSS.js": "export const shared = 1",
		"assets/lazy_b-Bb2_-yY8.js": "export const lazy = 'b'",
	}
)

type clock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *clock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *clock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

// buildSite serves a build with these files under assets/ beside the document, with the files of every build
// in bucket.
func buildSite(t *testing.T, files map[string]string, bucket Bucket, at *clock) (*Site, *Assets) {
	t.Helper()
	dir := t.TempDir()
	all := map[string]string{"index.html": document, "manifest.webmanifest": manifest}
	for name, content := range files {
		all[name] = content
	}
	for name, content := range all {
		path := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	origin, err := url.Parse("https://app.nacho.example")
	if err != nil {
		t.Fatal(err)
	}
	var assets *Assets
	if bucket != nil {
		assets = NewAssets(bucket)
		assets.now = at.Now
		assets.listEvery = 5 * time.Millisecond
	}
	site, err := NewSite(dir, urls.New(origin), "https://auth.nacho.example/realms/nacho/account", "https://files.nacho.example",
		installation.Registration{Mode: installation.RegistrationOpen}, "", Features{LinkPreviews: true}, assets)
	if err != nil {
		t.Fatal(err)
	}
	site.now = at.Now
	site.started = at.Now()
	return site, assets
}

func publishOnce(t *testing.T, site *Site) int {
	t.Helper()
	uploaded, err := site.assets.publish(context.Background(), site.root, site.own)
	if err != nil {
		t.Fatalf("publish: %v", err)
	}
	return uploaded
}

func newClock() *clock {
	return &clock{now: time.Date(2026, 12, 9, 10, 0, 0, 0, time.UTC)}
}

// keyAt is where a pod that publishes at this time puts a file: file is its name under assets/, or its path
// from the root of the build ("assets/…"), as buildA and buildB name it.
func keyAt(at time.Time, file string) string {
	return assetKey(periodName(periodStart(at)), strings.TrimPrefix(file, "assets/"))
}

// While old and new pods run side by side, each answers for the files of the other: the document of the new
// build names scripts an old pod lacks, and a tab of the old build loads a chunk from a new pod.
func TestAPodAnswersForTheFilesOfAnotherBuildFromTheObjectStore(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	siteA, assetsA := buildSite(t, buildA, bucket, at)
	siteB, assetsB := buildSite(t, buildB, bucket, at)
	publishOnce(t, siteA)
	publishOnce(t, siteB)

	for _, c := range []struct {
		site  *Site
		files map[string]string
	}{{siteA, buildB}, {siteB, buildA}} {
		for name, content := range c.files {
			response := serve(c.site, http.MethodGet, "/"+name)
			if response.Code != http.StatusOK || response.Body.String() != content {
				t.Errorf("%s: status %d, body %q", name, response.Code, response.Body.String())
				continue
			}
			// The headers of a file of the pod's own build.
			own := serve(c.site, http.MethodGet, "/"+firstKey(c.site.own))
			header := response.Header()
			for _, field := range []string{"Cache-Control", "X-Content-Type-Options"} {
				if header.Get(field) != own.Header().Get(field) || header.Get(field) == "" {
					t.Errorf("%s: %s = %q, own file has %q", name, field, header.Get(field), own.Header().Get(field))
				}
			}
			wantType := "text/javascript; charset=utf-8"
			wantPolicy := "default-src 'none'"
			if strings.HasSuffix(name, ".css") {
				wantType, wantPolicy = "text/css; charset=utf-8", "default-src 'none'; sandbox"
			}
			if got := header.Get("Content-Type"); got != wantType {
				t.Errorf("%s: content type %q, want %q", name, got, wantType)
			}
			if got := header.Get("Content-Security-Policy"); got != wantPolicy {
				t.Errorf("%s: policy %q, want %q", name, got, wantPolicy)
			}
		}
	}
	// A file of the pod's own build does not go through the object store.
	opens := bucket.count("open")
	serve(siteA, http.MethodGet, "/assets/index-AAAAAAAA.js")
	if bucket.count("open") != opens {
		t.Error("a pod asked the object store for a file of its own build")
	}
	if served := testutil.ToFloat64(assetsA.answers.WithLabelValues(resultServed)) + testutil.ToFloat64(assetsB.answers.WithLabelValues(resultServed)); served == 0 {
		t.Error("answers from the object store are not counted")
	}
	// HEAD gets the headers without the body, as for a file of the pod's own build.
	head := serve(siteA, http.MethodHead, "/assets/index-BBBBBBBB.js")
	if head.Code != http.StatusOK || head.Body.Len() != 0 || head.Header().Get("Content-Length") != "16" {
		t.Errorf("HEAD: status %d, body %d bytes, length %q", head.Code, head.Body.Len(), head.Header().Get("Content-Length"))
	}
}

func firstKey(names []string) string {
	return "assets/" + names[0]
}

// Only a name the build could have written goes to the object store; everything else is 404 at once, and the
// document always comes from the pod's own build.
func TestOnlyANameABuildCouldHaveWrittenIsAskedOfTheObjectStore(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	bucket.put(keyAt(at.Now(), "index.html"), []byte("<p>not this</p>"))
	bucket.put(keyAt(at.Now(), "logo.png"), []byte("png"))
	site, _ := buildSite(t, buildA, bucket, at)
	for _, target := range []string{
		"/assets/index.html", "/assets/logo.png", "/assets/gone-000.js", "/assets/x-1234567.js",
		"/assets/.hidden-abcdefgh.js", "/assets/sub/x-abcdefgh.js", "/assets/x-abcdefgh.JS", "/assets/x-abcdefgh",
		"/assets/..%2Fbuilds%2Fx-abcdefgh.js", "/assets/x%00-abcdefgh.js",
		"/assets/" + strings.Repeat("a", maxNameLength-11) + "-abcdefgh.js",
	} {
		if response := serve(site, http.MethodGet, target); response.Code != http.StatusNotFound {
			t.Errorf("%s: status %d, want 404", target, response.Code)
		}
	}
	if opens := bucket.count("open"); opens != 0 {
		t.Errorf("%d requests reached the object store", opens)
	}
	// No cache on the way keeps a 404 for a file: after a rollout it may be there, also one under a fixed name
	// that only the new build has.
	for _, target := range []string{"/assets/logo.png", "/later.webmanifest"} {
		if response := serve(site, http.MethodGet, target); response.Code != http.StatusNotFound || response.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s: status %d, Cache-Control %q, want 404 and no-store", target, response.Code, response.Header().Get("Cache-Control"))
		}
	}
	if lists := bucket.count("list"); lists != 0 {
		t.Errorf("%d lists of the object store for names no build writes", lists)
	}
	// The longest name allowed is asked for.
	longest := strings.Repeat("a", maxNameLength-12) + "-abcdefgh.js"
	bucket.put(keyAt(at.Now(), longest), []byte("export {}"))
	if response := serve(site, http.MethodGet, "/assets/"+longest); response.Code != http.StatusOK {
		t.Errorf("a name of %d characters: status %d", maxNameLength, response.Code)
	}
	document := serve(site, http.MethodGet, "/index.html")
	if strings.Contains(document.Body.String(), "not this") || document.Code != http.StatusOK {
		t.Errorf("the document did not come from the pod's own build: %d %s", document.Code, document.Body.String())
	}
}

// A file the object store answered with stays in the pod. That the store lacks a file does not: the next list
// says so again, and a file a pod has published in the meantime is found at once, not after a while.
func TestAPodKeepsTheFilesTheObjectStoreAnsweredWith(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	siteA, assets := buildSite(t, buildA, bucket, at)
	siteB, _ := buildSite(t, buildB, bucket, at)
	publishOnce(t, siteB)

	for range 3 {
		if response := serve(siteA, http.MethodGet, "/assets/index-BBBBBBBB.js"); response.Code != http.StatusOK {
			t.Fatalf("status %d", response.Code)
		}
	}
	if opens := bucket.count("open"); opens != 1 {
		t.Errorf("three requests for the same file read it %d times from the object store, want once", opens)
	}

	lists := bucket.count("list")
	for range 3 {
		response := serve(siteA, http.MethodGet, "/assets/later-CCCCCCCC.js")
		if response.Code != http.StatusNotFound {
			t.Fatalf("status %d", response.Code)
		}
		// No cache on the way may keep the answer: the file may be there a moment later.
		if got := response.Header().Get("Cache-Control"); got != "no-store" {
			t.Errorf("a missing file is answered with Cache-Control %q, want no-store", got)
		}
	}
	if opens, listed := bucket.count("open"), bucket.count("list")-lists; opens != 1 || listed != 3 {
		t.Errorf("three requests for a missing file: %d reads and %d lists of the object store, want no read and a list each", opens-1, listed)
	}
	if missing := testutil.ToFloat64(assets.answers.WithLabelValues(resultMissing)); missing != 3 {
		t.Errorf("missing = %v, want 3", missing)
	}
	// Someone asked for the file before its build published it: the next request finds it all the same.
	bucket.put(keyAt(at.Now(), "later-CCCCCCCC.js"), []byte("export {}"))
	if response := serve(siteA, http.MethodGet, "/assets/later-CCCCCCCC.js"); response.Code != http.StatusOK {
		t.Errorf("a file published after it was asked for: status %d, want the file", response.Code)
	}
}

// The route needs no session: made-up names cost no read of their own, only a list of the object store, at most
// one every listEvery however many come. A file published after the last list is still found.
func TestMadeUpNamesCostOneListOfTheObjectStore(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	siteA, assets := buildSite(t, buildA, bucket, at)
	assets.listEvery = 200 * time.Millisecond
	var wg sync.WaitGroup
	for i := range 50 {
		wg.Go(func() {
			if response := serve(siteA, http.MethodGet, fmt.Sprintf("/assets/made_up-%08d.js", i)); response.Code != http.StatusNotFound {
				t.Errorf("status %d, want 404", response.Code)
			}
		})
	}
	wg.Wait()
	if opens, lists := bucket.count("open"), bucket.count("list"); opens != 0 || lists > 3 {
		t.Errorf("50 made-up names: %d reads and %d lists of the object store, want none and at most 3", opens, lists)
	}
	if missing := testutil.ToFloat64(assets.answers.WithLabelValues(resultMissing)); missing != 50 {
		t.Errorf("missing = %v, want 50", missing)
	}

	// A pod of build B publishes after that list: the next request for one of its files lists again.
	siteB, _ := buildSite(t, buildB, bucket, at)
	publishOnce(t, siteB)
	if response := serve(siteA, http.MethodGet, "/assets/index-BBBBBBBB.js"); response.Code != http.StatusOK {
		t.Errorf("a file published after the last list: status %d", response.Code)
	}
}

// A request that comes while an older list is still running waits for one begun after it: a file a pod of
// another build published a moment ago is found, not answered 404.
func TestARequestWaitsForAListBegunAfterItCame(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	siteA, _ := buildSite(t, buildA, bucket, at)
	siteB, _ := buildSite(t, buildB, bucket, at)
	listing, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	bucket.afterList = func(prefix string) {
		if prefix == assetPrefix {
			once.Do(func() {
				close(listing)
				<-release
			})
		}
	}
	first, second := make(chan int), make(chan int)
	go func() { first <- serve(siteA, http.MethodGet, "/assets/made_up-00000000.js").Code }()
	<-listing
	// While that list runs, build B publishes, and a browser asks for one of its files.
	publishOnce(t, siteB)
	go func() { second <- serve(siteA, http.MethodGet, "/assets/index-BBBBBBBB.js").Code }()
	time.Sleep(50 * time.Millisecond)
	close(release)
	if code := <-first; code != http.StatusNotFound {
		t.Errorf("made-up name: status %d", code)
	}
	if code := <-second; code != http.StatusOK {
		t.Errorf("a file published while an older list ran: status %d", code)
	}
}

// A browser that leaves while the list or the read it started is running ends neither for the others waiting on
// them.
func TestABrowserThatLeavesEndsNoListOrReadForTheOthers(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	siteA, _ := buildSite(t, buildA, bucket, at)
	siteB, _ := buildSite(t, buildB, bucket, at)
	publishOnce(t, siteB)
	// held blocks the first list of web/assets/ and the first read until release is closed.
	held := func(match func(string) bool) (started, release chan struct{}, hook func(string)) {
		started, release = make(chan struct{}), make(chan struct{})
		var once sync.Once
		return started, release, func(value string) {
			if match(value) {
				once.Do(func() {
					close(started)
					<-release
				})
			}
		}
	}
	listStarted, listRelease, listHook := held(func(prefix string) bool { return prefix == assetPrefix })
	readStarted, readRelease, readHook := held(func(key string) bool { return key == keyAt(at.Now(), "lazy_b-Bb2_-yY8.js") })
	bucket.afterList, bucket.beforeOpen = listHook, readHook

	for _, c := range []struct {
		name             string
		started, release chan struct{}
	}{{"index-BBBBBBBB.js", listStarted, listRelease}, {"lazy_b-Bb2_-yY8.js", readStarted, readRelease}} {
		ctx, leave := context.WithCancel(context.Background())
		request := httptest.NewRequestWithContext(ctx, http.MethodGet, "/assets/"+c.name, nil)
		go siteA.ServeHTTP(httptest.NewRecorder(), request)
		<-c.started
		other := make(chan int)
		go func() { other <- serve(siteA, http.MethodGet, "/assets/"+c.name).Code }()
		time.Sleep(50 * time.Millisecond)
		leave()
		close(c.release)
		if code := <-other; code != http.StatusOK {
			t.Errorf("%s: the other browser got status %d after the first one left", c.name, code)
		}
	}
}

// A browser that has left before its file was looked up starts no list and no read: both would run on without it.
// And one that leaves while its file is read is neither answered nor counted.
func TestABrowserThatHasLeftStartsNoListAndNoRead(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	siteA, assets := buildSite(t, buildA, bucket, at)
	siteB, _ := buildSite(t, buildB, bucket, at)
	publishOnce(t, siteB)
	// The pod's list names the files of build B.
	if response := serve(siteA, http.MethodGet, "/assets/index-BBBBBBBB.js"); response.Code != http.StatusOK {
		t.Fatalf("status %d", response.Code)
	}
	lists, opens := bucket.count("list"), bucket.count("open")

	ctx, leave := context.WithCancel(context.Background())
	leave()
	for _, name := range []string{"lazy_b-Bb2_-yY8.js", "unknown-00000000.js"} {
		siteA.ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(ctx, http.MethodGet, "/assets/"+name, nil))
		// A read the request started would still be running on its own: joining it waits until it is done.
		_, _, _ = assets.flight.Do(name, func() (any, error) { return nil, nil })
	}
	_, _, _ = assets.lists.Do("", func() (any, error) { return nil, nil })
	if listed, read := bucket.count("list")-lists, bucket.count("open")-opens; listed != 0 || read != 0 {
		t.Errorf("%d lists and %d reads of the object store for a browser that has left", listed, read)
	}

	// The browser leaves while its file is read; the read ends only after the request has.
	ctx, leave = context.WithCancel(context.Background())
	release := make(chan struct{})
	bucket.beforeOpen = func(string) {
		leave()
		<-release
	}
	recorder := httptest.NewRecorder()
	siteA.ServeHTTP(recorder, httptest.NewRequestWithContext(ctx, http.MethodGet, "/assets/lazy_b-Bb2_-yY8.js", nil))
	close(release)
	_, _, _ = assets.flight.Do("lazy_b-Bb2_-yY8.js", func() (any, error) { return nil, nil })
	answered := 0.0
	for _, result := range []string{resultServed, resultMissing, resultError} {
		answered += testutil.ToFloat64(assets.answers.WithLabelValues(result))
	}
	if answered != 1 || recorder.Body.Len() != 0 || recorder.Code == http.StatusNotFound {
		t.Errorf("a browser that left during the read: %v answers counted (one before it), status %d, %d bytes", answered, recorder.Code, recorder.Body.Len())
	}
}

// Whatever lies in the object store under a name of the right form is served on the application's origin: a
// file that is no script runs nothing when opened as a page.
func TestAFileFromTheObjectStoreRunsNothingAsAPage(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	bucket.put(keyAt(at.Now(), "page-abcdefgh.html"), []byte("<script>fetch('/api/v1/me')</script>"))
	bucket.put(keyAt(at.Now(), "image-abcdefgh.svg"), []byte("<svg><script>alert(1)</script></svg>"))
	site, _ := buildSite(t, buildA, bucket, at)
	for _, name := range []string{"page-abcdefgh.html", "image-abcdefgh.svg"} {
		response := serve(site, http.MethodGet, "/assets/"+name)
		if policy := response.Header().Get("Content-Security-Policy"); response.Code != http.StatusOK || policy != "default-src 'none'; sandbox" {
			t.Errorf("%s: status %d, policy %q", name, response.Code, policy)
		}
	}
}

// Without the object store, api still serves: a file of another build is 404 as before, counted as an error,
// and the pod asks again next time.
func TestWithoutTheObjectStoreAFileOfAnotherBuildIs404(t *testing.T) {
	bucket := newMemoryBucket()
	bucket.fail = errors.New("connection refused")
	site, assets := buildSite(t, buildA, bucket, newClock())
	for range 2 {
		response := serve(site, http.MethodGet, "/assets/index-BBBBBBBB.js")
		if response.Code != http.StatusNotFound || response.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("status %d, Cache-Control %q, want 404 and no-store", response.Code, response.Header().Get("Cache-Control"))
		}
	}
	if failed := testutil.ToFloat64(assets.answers.WithLabelValues(resultError)); failed != 2 {
		t.Errorf("error = %v, want 2", failed)
	}
	if lists := bucket.count("list"); lists != 2 {
		t.Errorf("a failure was kept: %d requests to the object store, want 2", lists)
	}
	if own := serve(site, http.MethodGet, "/assets/index-AAAAAAAA.js"); own.Code != http.StatusOK {
		t.Errorf("own file: status %d", own.Code)
	}
}

// A bucket that is not there answers a list like a read of a file that is not there. It is an error all the
// same: nothing can be answered, and missing means the store has the bucket and lacks the file.
func TestABucketThatIsNotThereCountsAsAnErrorNotAsAMissingFile(t *testing.T) {
	bucket := newMemoryBucket()
	bucket.failing("list", storage.ErrNotFound)
	site, assets := buildSite(t, buildA, bucket, newClock())
	if response := serve(site, http.MethodGet, "/assets/index-BBBBBBBB.js"); response.Code != http.StatusNotFound {
		t.Errorf("status %d, want 404", response.Code)
	}
	failed, missing := testutil.ToFloat64(assets.answers.WithLabelValues(resultError)), testutil.ToFloat64(assets.answers.WithLabelValues(resultMissing))
	if failed != 1 || missing != 0 {
		t.Errorf("error = %v, missing = %v, want 1 and 0", failed, missing)
	}
	if err := runCleanup(t, bucket, newClock().Now()); err == nil {
		t.Error("the cleanup succeeded without a list of the files")
	}
}

// A file the object store names but cannot hand out is an error, not a missing file, and is asked for again
// next time. One larger than a build may contain is not read into memory at all.
func TestAFileTheObjectStoreCannotHandOutIsAnErrorAndAskedAgain(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	siteA, assets := buildSite(t, buildA, bucket, at)
	siteB, _ := buildSite(t, buildB, bucket, at)
	publishOnce(t, siteB)
	bucket.put(keyAt(at.Now(), "huge-abcdefgh.js"), make([]byte, maxAssetSize+1))

	bucket.failing("open", errors.New("timeout"))
	if response := serve(siteA, http.MethodGet, "/assets/index-BBBBBBBB.js"); response.Code != http.StatusNotFound {
		t.Errorf("status %d, want 404", response.Code)
	}
	bucket.failing("open", nil)
	if response := serve(siteA, http.MethodGet, "/assets/index-BBBBBBBB.js"); response.Code != http.StatusOK {
		t.Errorf("after the object store answers again: status %d, want the file", response.Code)
	}
	if response := serve(siteA, http.MethodGet, "/assets/huge-abcdefgh.js"); response.Code != http.StatusNotFound {
		t.Errorf("a file larger than a build may contain: status %d, want 404", response.Code)
	}
	failed, missing := testutil.ToFloat64(assets.answers.WithLabelValues(resultError)), testutil.ToFloat64(assets.answers.WithLabelValues(resultMissing))
	if failed != 2 || missing != 0 {
		t.Errorf("error = %v, missing = %v, want 2 and 0", failed, missing)
	}
	if _, kept := assets.files.get("huge-abcdefgh.js"); kept || assets.files.size > 1<<20 {
		t.Errorf("the pod keeps %d bytes, the file that is too large among them: %v", assets.files.size, kept)
	}
}

// A pod puts only what is missing in the current period; when everything is there, publishing costs one
// request.
func TestPublishingPutsWhatIsMissingIntoTheCurrentPeriod(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	siteA, _ := buildSite(t, buildA, bucket, at)
	siteB, _ := buildSite(t, buildB, bucket, at)

	if uploaded := publishOnce(t, siteA); uploaded != len(buildA) {
		t.Errorf("first build: %d files put, want %d", uploaded, len(buildA))
	}
	// shared-SSSSSSSS.js is there already.
	if uploaded := publishOnce(t, siteB); uploaded != len(buildB)-1 {
		t.Errorf("second build: %d files put, want %d", uploaded, len(buildB)-1)
	}
	if key := keyAt(at.Now(), "index-BBBBBBBB.js"); key != "web/assets/2026-12-01/index-BBBBBBBB.js" {
		t.Errorf("a file published on December 9 lies under %s", key)
	}
	for name, content := range buildB {
		body, err := bucket.Open(context.Background(), keyAt(at.Now(), name))
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		if data, _ := io.ReadAll(body); string(data) != content {
			t.Errorf("%s: %q in the object store, want %q", name, data, content)
		}
	}

	lists, creates := bucket.count("list"), bucket.count("create")
	publishOnce(t, siteB)
	if bucket.count("list") != lists+1 || bucket.count("create") != creates {
		t.Errorf("publishing again cost %d lists and %d puts, want one list", bucket.count("list")-lists, bucket.count("create")-creates)
	}
	// Many builds: the list comes in pages.
	bucket.page = 2
	lists = bucket.count("list")
	if uploaded := publishOnce(t, siteA); uploaded != 0 {
		t.Errorf("%d files put again", uploaded)
	}
	if bucket.count("list") < lists+3 {
		t.Error("publishing did not read every page of the list")
	}
}

// A pod that still runs when the next period begins puts every file of its build there as well, also one a
// build of the period before left: that period ends before this one, and the cleanup asks nobody.
func TestPublishingPutsEveryFileIntoTheNextPeriodToo(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	siteA, _ := buildSite(t, buildA, bucket, at)
	publishOnce(t, siteA)
	first := at.Now()

	at.Advance(assetPeriod)
	siteB, _ := buildSite(t, buildB, bucket, at)
	if uploaded := publishOnce(t, siteB); uploaded != len(buildB) {
		t.Errorf("a build in the next period: %d files put, want all %d", uploaded, len(buildB))
	}
	if uploaded := publishOnce(t, siteA); uploaded != len(buildA)-1 {
		t.Errorf("the running build in the next period: %d files put, want %d", uploaded, len(buildA)-1)
	}
	for name := range buildA {
		if !bucket.has(keyAt(first, name)) || !bucket.has(keyAt(at.Now(), name)) {
			t.Errorf("%s is not in both periods the build ran in", name)
		}
	}
	if keyAt(first, "x") == keyAt(at.Now(), "x") {
		t.Fatal("the clock did not reach the next period")
	}
}

// A file whose key another pod took in the meantime is the same file: publishing goes on.
func TestPublishingAcceptsAFileAnotherPodPutThereFirst(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	site, _ := buildSite(t, buildB, bucket, at)
	bucket.afterList = func(string) {
		bucket.afterList = nil
		bucket.put(keyAt(at.Now(), "index-BBBBBBBB.js"), []byte(buildB["assets/index-BBBBBBBB.js"]))
	}
	if uploaded := publishOnce(t, site); uploaded != len(buildB)-1 {
		t.Errorf("%d files put, want %d", uploaded, len(buildB)-1)
	}
}

// A file lies in every period a pod of its build ran in. A pod answers with the newest copy, the one that stays
// longest, and looks at nothing under web/assets/ that no pod put there.
func TestAPodReadsTheNewestCopyOfAFile(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	name := "lazy_b-Bb2_-yY8.js"
	older, newer := keyAt(at.Now().Add(-2*assetPeriod), name), keyAt(at.Now().Add(-assetPeriod), name)
	bucket.put(older, []byte("older"))
	bucket.put(newer, []byte("newer"))
	// In no period: a file directly under web/assets/, and a directory that names no day.
	bucket.put(assetPrefix+"plain-abcdefgh.js", []byte("x"))
	bucket.put(assetPrefix+"latest/"+name, []byte("no period"))
	bucket.put(assetPrefix+"latest/other-abcdefgh.js", []byte("x"))
	site, _ := buildSite(t, buildA, bucket, at)

	var read []string
	bucket.beforeOpen = func(key string) { read = append(read, key) }
	if response := serve(site, http.MethodGet, "/assets/"+name); response.Code != http.StatusOK || response.Body.String() != "newer" {
		t.Errorf("status %d, body %q, want the copy of the newest period", response.Code, response.Body.String())
	}
	for _, other := range []string{"plain-abcdefgh.js", "other-abcdefgh.js"} {
		if response := serve(site, http.MethodGet, "/assets/"+other); response.Code != http.StatusNotFound {
			t.Errorf("%s, which lies in no period: status %d", other, response.Code)
		}
	}
	if !slices.Equal(read, []string{newer}) {
		t.Errorf("read from the object store: %v, want only %s", read, newer)
	}
}

// The list a pod looks a file up in may be old: it still names the copy of a period the cleanup has removed
// since, while a build that has the file again put it into the current period before it reported ready. The pod
// lists again and answers with that copy: the file never fails for a browser of the new build.
func TestAFileANewBuildHasAgainIsFoundWhenItsOldCopyIsGone(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	shared := "shared-SSSSSSSS.js"
	siteA, _ := buildSite(t, buildA, bucket, at)
	publishOnce(t, siteA)
	old := keyAt(at.Now(), shared)
	// A pod of a third build has listed the object store: it knows the copy of the old period.
	other, assets := buildSite(t, map[string]string{"assets/index-CCCCCCCC.js": "c"}, bucket, at)
	if response := serve(other, http.MethodGet, "/assets/index-AAAAAAAA.js"); response.Code != http.StatusOK {
		t.Fatalf("status %d", response.Code)
	}

	// Long after, build B has the shared file again and reports ready; the cleanup removes the old period.
	at.Advance(AssetKeep + 2*assetPeriod)
	siteB, _ := buildSite(t, buildB, bucket, at)
	publishOnce(t, siteB)
	if err := runCleanup(t, bucket, at.Now()); err != nil {
		t.Fatal(err)
	}
	if bucket.has(old) || !bucket.has(keyAt(at.Now(), shared)) {
		t.Fatal("the cleanup did not remove the old copy, or removed the new one")
	}
	if key := assets.listing.Load().key(shared); key != old {
		t.Fatalf("the pod's list names %q, want the old copy", key)
	}

	response := serve(other, http.MethodGet, "/assets/"+shared)
	if response.Code != http.StatusOK || response.Body.String() != buildB["assets/"+shared] {
		t.Errorf("status %d, body %q, want the file from the current period", response.Code, response.Body.String())
	}
	if missing := testutil.ToFloat64(assets.answers.WithLabelValues(resultMissing)); missing != 0 {
		t.Errorf("missing = %v, want 0", missing)
	}
	// A file that is gone for good is 404 like any file the store lacks: one read that finds nothing, then the
	// list no longer names it.
	gone := "index-AAAAAAAA.css"
	assets.listing.Store(&listing{started: time.Now(), periods: map[string]string{gone: periodName(periodStart(newClock().Now()))}})
	lists, opens := bucket.count("list"), bucket.count("open")
	for range 2 {
		if response := serve(other, http.MethodGet, "/assets/"+gone); response.Code != http.StatusNotFound {
			t.Errorf("a file whose only copy is gone: status %d", response.Code)
		}
	}
	if listed, read := bucket.count("list")-lists, bucket.count("open")-opens; listed != 2 || read != 1 {
		t.Errorf("two requests for a file whose only copy is gone: %d lists and %d reads, want 2 and 1", listed, read)
	}
	if missing := testutil.ToFloat64(assets.answers.WithLabelValues(resultMissing)); missing != 2 {
		t.Errorf("missing = %v, want 2", missing)
	}
}

// A list that was already running when the copy turned out to be gone began before the cleanup: it names another
// copy that is gone as well. It does not count, the pod waits for one made after.
func TestACopyThatIsGoneIsLookedUpInAListMadeAfterwards(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	shared := "shared-SSSSSSSS.js"
	siteA, _ := buildSite(t, buildA, bucket, at)
	publishOnce(t, siteA)
	first := keyAt(at.Now(), shared)
	// The pod's list names the copy of the first period.
	other, assets := buildSite(t, map[string]string{"assets/index-CCCCCCCC.js": "c"}, bucket, at)
	if response := serve(other, http.MethodGet, "/assets/index-AAAAAAAA.js"); response.Code != http.StatusOK {
		t.Fatalf("status %d", response.Code)
	}
	// Build A runs on into the next period, then both periods end, long ago.
	at.Advance(assetPeriod)
	publishOnce(t, siteA)
	second := keyAt(at.Now(), shared)
	at.Advance(AssetKeep + 2*assetPeriod)
	siteB, _ := buildSite(t, buildB, bucket, at)

	// A list of the pod is under way, with the copy of the second period in it, while build B publishes and
	// the cleanup removes both.
	listing, release := make(chan struct{}), make(chan struct{})
	var held atomic.Bool
	bucket.afterList = func(prefix string) {
		// Only the pod's list waits; the cleanup lists the same prefix meanwhile.
		if prefix == assetPrefix && held.CompareAndSwap(false, true) {
			close(listing)
			<-release
		}
	}
	madeUp := make(chan int)
	go func() { madeUp <- serve(other, http.MethodGet, "/assets/made_up-00000000.js").Code }()
	<-listing
	publishOnce(t, siteB)
	if err := runCleanup(t, bucket, at.Now()); err != nil {
		t.Fatal(err)
	}
	if bucket.has(first) || bucket.has(second) || first == second {
		t.Fatal("the cleanup did not remove the copies of both old periods")
	}
	if key := assets.listing.Load().key(shared); key != first {
		t.Fatalf("the pod's list names %q, want the copy of the first period", key)
	}
	found := make(chan *httptest.ResponseRecorder)
	go func() { found <- serve(other, http.MethodGet, "/assets/"+shared) }()
	// The request has found its copy gone and waits for the list under way.
	waitUntil(t, func() bool { return bucket.count("open") == 2 })
	time.Sleep(50 * time.Millisecond)
	close(release)
	if code := <-madeUp; code != http.StatusNotFound {
		t.Errorf("made-up name: status %d", code)
	}
	if response := <-found; response.Code != http.StatusOK || response.Body.String() != buildB["assets/"+shared] {
		t.Errorf("status %d, body %q, want the file from the current period", response.Code, response.Body.String())
	}
}

// Two requests find nothing in the cache; the read of the first has ended by the time the second gets to it. The
// second takes what the first kept and reads nothing again.
func TestARequestAfterTheSharedReadTakesWhatItKept(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	_, assets := buildSite(t, buildA, bucket, at)
	siteB, _ := buildSite(t, buildB, bucket, at)
	publishOnce(t, siteB)
	key := keyAt(at.Now(), "index-BBBBBBBB.js")
	for range 2 {
		data, err := assets.shared(context.Background(), "index-BBBBBBBB.js", key)
		if err != nil || string(data) != buildB["assets/index-BBBBBBBB.js"] {
			t.Fatalf("%q, %v", data, err)
		}
	}
	if opens := bucket.count("open"); opens != 1 {
		t.Errorf("%d reads from the object store, want 1", opens)
	}
}

// A file is served under the same type whichever pod answers: by its extension, and for one nobody knows by its
// content, as the file server does for the files of the pod's own build.
func TestAFileHasTheSameTypeFromItsOwnPodAndFromAnother(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	files := map[string]string{
		"assets/index-AAAAAAAA.js":          "console.log('a')",
		"assets/icon-abcdefgh.nachounknown": "\x89PNG\r\n\x1a\n" + strings.Repeat("\x00", 32),
	}
	own, _ := buildSite(t, files, bucket, at)
	publishOnce(t, own)
	other, _ := buildSite(t, buildB, bucket, at)
	for name := range files {
		fromOwn, fromOther := serve(own, http.MethodGet, "/"+name), serve(other, http.MethodGet, "/"+name)
		if fromOther.Code != http.StatusOK || fromOther.Body.String() != fromOwn.Body.String() {
			t.Errorf("%s: status %d from the other pod", name, fromOther.Code)
		}
		if got, want := fromOther.Header().Get("Content-Type"), fromOwn.Header().Get("Content-Type"); got != want || want == "" {
			t.Errorf("%s: type %q from the other pod, %q from its own", name, got, want)
		}
	}
	if got := serve(other, http.MethodGet, "/assets/icon-abcdefgh.nachounknown").Header().Get("Content-Type"); got != "image/png" {
		t.Errorf("a file of an unknown extension: type %q, want it by its content", got)
	}
}

// The route needs no session, and the object store also holds the files of the Spaces: however many files of
// other builds are asked for at once, a pod reads readsAtOnce of them at a time.
func TestAPodReadsOnlySoManyFilesAtOnce(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	const files = 3 * readsAtOnce
	for i := range files {
		bucket.put(keyAt(at.Now(), fmt.Sprintf("chunk-%08d.js", i)), []byte("export {}"))
	}
	site, _ := buildSite(t, buildA, bucket, at)
	var mu sync.Mutex
	reading, most := 0, 0
	release := make(chan struct{})
	bucket.beforeOpen = func(string) {
		mu.Lock()
		reading++
		most = max(most, reading)
		mu.Unlock()
		<-release
		mu.Lock()
		reading--
		mu.Unlock()
	}
	var wg sync.WaitGroup
	for i := range files {
		wg.Go(func() {
			if response := serve(site, http.MethodGet, fmt.Sprintf("/assets/chunk-%08d.js", i)); response.Code != http.StatusOK {
				t.Errorf("status %d", response.Code)
			}
		})
	}
	waitUntil(t, func() bool {
		mu.Lock()
		defer mu.Unlock()
		return reading == readsAtOnce
	})
	// The others wait for a place; none reads beside them.
	time.Sleep(50 * time.Millisecond)
	close(release)
	wg.Wait()
	if most != readsAtOnce {
		t.Errorf("%d reads from the object store at once, want %d", most, readsAtOnce)
	}
}

// A new pod reports ready only once the files of its build are where pods of the other build find them, or
// after publishWait without the object store.
func TestAPodIsReadyOnceItsFilesArePublishedOrAfterAWhileWithout(t *testing.T) {
	at := newClock()
	site, _ := buildSite(t, buildA, newMemoryBucket(), at)
	if site.Ready() == nil {
		t.Fatal("ready before the files are published")
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		site.Publish(ctx)
		close(done)
	}()
	waitUntil(t, func() bool { return site.Ready() == nil })
	cancel()
	<-done

	down := newMemoryBucket()
	down.fail = errors.New("connection refused")
	unpublished, _ := buildSite(t, buildA, down, at)
	ctx, cancel = context.WithCancel(context.Background())
	done = make(chan struct{})
	go func() {
		unpublished.Publish(ctx)
		close(done)
	}()
	waitUntil(t, func() bool { return down.count("list") > 0 })
	if unpublished.Ready() == nil {
		t.Error("ready although publishing failed")
	}
	at.Advance(publishWait)
	if err := unpublished.Ready(); err != nil {
		t.Errorf("not ready after publishWait without the object store: %v", err)
	}
	cancel()
	<-done

	// On a new installation, the bucket appears a moment after the pod starts: the pod is ready soon after, not
	// only after publishRetry.
	late := newMemoryBucket()
	late.fail = storage.ErrNotFound
	soon, _ := buildSite(t, buildA, late, at)
	ctx, cancel = context.WithCancel(context.Background())
	done = make(chan struct{})
	go func() {
		soon.Publish(ctx)
		close(done)
	}()
	waitUntil(t, func() bool { return late.count("list") > 0 })
	late.mu.Lock()
	late.fail = nil
	late.mu.Unlock()
	started := time.Now()
	waitUntil(t, func() bool { return soon.Ready() == nil })
	if waited := time.Since(started); waited >= publishRetry/2 {
		t.Errorf("ready %s after the bucket appeared", waited)
	}
	cancel()
	<-done

	// Without the object store at all, as in the tests of the document, the pod is ready at once.
	alone, _ := buildSite(t, buildA, nil, newClock())
	if err := alone.Ready(); err != nil {
		t.Errorf("a site without object store: %v", err)
	}
}

// A store that lists but refuses the files, because it only reads or the key may not write, keeps the pod from
// reporting ready like one that is down; once it takes them, the pod is ready.
func TestAPodIsNotReadyWhileTheObjectStoreRefusesItsFiles(t *testing.T) {
	bucket := newMemoryBucket()
	bucket.failing("create", errors.New("access denied"))
	site, _ := buildSite(t, buildA, bucket, newClock())
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		site.Publish(ctx)
		close(done)
	}()
	defer func() {
		cancel()
		<-done
	}()
	waitUntil(t, func() bool { return bucket.count("create") > 0 })
	time.Sleep(50 * time.Millisecond)
	if site.Ready() == nil {
		t.Error("ready although the object store refused the files")
	}
	bucket.failing("create", nil)
	waitUntil(t, func() bool { return site.Ready() == nil })
	for name := range buildA {
		if !bucket.has(keyAt(newClock().Now(), name)) {
			t.Errorf("ready without %s in the object store", name)
		}
	}
}

// While the object store is down, publishing fails every few seconds for as long as the pod runs; the log says
// so once a minute, not every time.
func TestPublishingWarnsSeldomWithoutTheObjectStore(t *testing.T) {
	var logged bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logged, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })
	bucket := newMemoryBucket()
	bucket.fail = errors.New("connection refused")
	site, _ := buildSite(t, buildA, bucket, newClock())
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		site.Publish(ctx)
		close(done)
	}()
	// The second attempt comes a second after the first.
	waitUntil(t, func() bool { return bucket.count("list") >= 2 })
	time.Sleep(50 * time.Millisecond)
	cancel()
	<-done
	if n := strings.Count(logged.String(), "not in the object store yet"); n != 1 {
		t.Errorf("two failed attempts logged %d warnings, want 1:\n%s", n, logged.String())
	}
}

// A pod that runs on publishes again and again: when the next period begins, its files go there as well, long
// before the cleanup removes the period it started in.
func TestARunningPodPutsItsFilesIntoThePeriodThatBegins(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	site, _ := buildSite(t, buildA, bucket, at)
	site.again = 5 * time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		site.Publish(ctx)
		close(done)
	}()
	defer func() {
		cancel()
		<-done
	}()
	waitUntil(t, func() bool { return site.Ready() == nil })
	first := at.Now()
	at.Advance(assetPeriod)
	waitUntil(t, func() bool {
		for name := range buildA {
			if !bucket.has(keyAt(at.Now(), name)) {
				return false
			}
		}
		return true
	})
	if keyAt(first, "x") == keyAt(at.Now(), "x") || !bucket.has(keyAt(first, "index-AAAAAAAA.js")) {
		t.Error("the files are not in both periods the pod ran in")
	}
}

func waitUntil(t *testing.T, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !condition() {
		if time.Now().After(deadline) {
			t.Fatal("condition not met within 5 s")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// A file under assets/ that pods of other builds could not serve stops the start: it would break the next
// rollout, not this one.
func TestNewSiteRefusesAFileOtherBuildsCouldNotServe(t *testing.T) {
	for name, files := range map[string]map[string]string{
		"without hash": {"assets/logo.png": "png"},
		"short hash":   {"assets/index-abc123.js": "x"},
		"directory":    {"assets/sub/x-abcdefgh.js": "x"},
		"long name":    {"assets/" + strings.Repeat("a", maxNameLength) + "-abcdefgh.js": "x"},
	} {
		dir := t.TempDir()
		for file, content := range map[string]string{"index.html": document, "manifest.webmanifest": manifest} {
			if err := os.WriteFile(filepath.Join(dir, file), []byte(content), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		for file, content := range files {
			path := filepath.Join(dir, file)
			if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := NewSite(dir, urls.New(&url.URL{Scheme: "https", Host: "app.nacho.example"}), "", "", installation.Registration{}, "", Features{}, nil); err == nil {
			t.Errorf("%s: NewSite accepted the build", name)
		}
	}
	dir := t.TempDir()
	for file, content := range map[string]string{"index.html": document, "manifest.webmanifest": manifest} {
		if err := os.WriteFile(filepath.Join(dir, file), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(filepath.Join(dir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	large, err := os.Create(filepath.Join(dir, "assets", "large-abcdefgh.js"))
	if err != nil {
		t.Fatal(err)
	}
	if err := large.Truncate(maxAssetSize + 1); err != nil {
		t.Fatal(err)
	}
	if err := large.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := NewSite(dir, urls.New(&url.URL{Scheme: "https", Host: "app.nacho.example"}), "", "", installation.Registration{}, "", Features{}, nil); err == nil {
		t.Error("too large: NewSite accepted the build")
	}
}
