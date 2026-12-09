package web

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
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
	// fail makes every call fail with it.
	fail error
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
	return b.fail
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
	all := map[string]string{"index.html": document}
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
		installation.Registration{Mode: installation.RegistrationOpen}, assets)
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
	bucket.put(assetPrefix+"index.html", []byte("<p>not this</p>"))
	bucket.put(assetPrefix+"logo.png", []byte("png"))
	site, _ := buildSite(t, buildA, bucket, newClock())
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
	if lists := bucket.count("list"); lists != 0 {
		t.Errorf("%d lists of the object store for names no build writes", lists)
	}
	// The longest name allowed is asked for.
	longest := strings.Repeat("a", maxNameLength-12) + "-abcdefgh.js"
	bucket.put(assetPrefix+longest, []byte("export {}"))
	if response := serve(site, http.MethodGet, "/assets/"+longest); response.Code != http.StatusOK {
		t.Errorf("a name of %d characters: status %d", maxNameLength, response.Code)
	}
	document := serve(site, http.MethodGet, "/index.html")
	if strings.Contains(document.Body.String(), "not this") || document.Code != http.StatusOK {
		t.Errorf("the document did not come from the pod's own build: %d %s", document.Code, document.Body.String())
	}
}

// What the object store answered stays in the pod for a while: a file it has, and that it lacks one, until a
// pod of that build may have published it.
func TestAPodKeepsWhatTheObjectStoreAnsweredForAWhile(t *testing.T) {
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
		if response := serve(siteA, http.MethodGet, "/assets/later-CCCCCCCC.js"); response.Code != http.StatusNotFound {
			t.Fatalf("status %d", response.Code)
		}
	}
	if opens, listed := bucket.count("open"), bucket.count("list")-lists; opens != 1 || listed != 1 {
		t.Errorf("three requests for a missing file: %d reads and %d lists of the object store, want no read and one list", opens-1, listed)
	}
	if missing := testutil.ToFloat64(assets.answers.WithLabelValues(resultMissing)); missing != 3 {
		t.Errorf("missing = %v, want 3", missing)
	}
	// The pod of the new build publishes after all; after missTTL the pod asks again.
	bucket.put(assetPrefix+"later-CCCCCCCC.js", []byte("export {}"))
	at.Advance(missTTL)
	if response := serve(siteA, http.MethodGet, "/assets/later-CCCCCCCC.js"); response.Code != http.StatusOK {
		t.Errorf("after missTTL: status %d, want the file", response.Code)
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
	readStarted, readRelease, readHook := held(func(key string) bool { return key == assetPrefix+"lazy_b-Bb2_-yY8.js" })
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

// The route needs no session: a flood of made-up names is kept apart from the files and never pushes them out.
func TestMadeUpNamesDoNotPushOutTheFilesOfAnotherBuild(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	siteA, assets := buildSite(t, buildA, bucket, at)
	siteB, _ := buildSite(t, buildB, bucket, at)
	publishOnce(t, siteB)
	// Room for this one file only.
	assets.files = newCache(len("index-BBBBBBBB.js")+len(buildB["assets/index-BBBBBBBB.js"])+missCost, missTTL)

	serve(siteA, http.MethodGet, "/assets/index-BBBBBBBB.js")
	for i := range 100 {
		serve(siteA, http.MethodGet, fmt.Sprintf("/assets/made_up-%08d.js", i))
	}
	opens := bucket.count("open")
	if response := serve(siteA, http.MethodGet, "/assets/index-BBBBBBBB.js"); response.Code != http.StatusOK {
		t.Fatalf("status %d", response.Code)
	}
	if bucket.count("open") != opens {
		t.Error("made-up names pushed the file out of the cache")
	}
}

// A browser that has left before its file was looked up starts no read from the object store.
func TestABrowserThatHasLeftStartsNoRead(t *testing.T) {
	bucket := newMemoryBucket()
	site, assets := buildSite(t, buildA, bucket, newClock())
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	request := httptest.NewRequestWithContext(ctx, http.MethodGet, "/assets/other-00000000.js", nil)
	site.ServeHTTP(httptest.NewRecorder(), request)
	// A read the request started would still be running on its own: joining it waits until it is done.
	_, _, _ = assets.flight.Do("other-00000000.js", func() (any, error) { return nil, nil })
	if opens := bucket.count("open"); opens != 0 {
		t.Errorf("%d reads from the object store for a browser that has left", opens)
	}
}

// Whatever lies in the object store under a name of the right form is served on the application's origin: a
// file that is no script runs nothing when opened as a page.
func TestAFileFromTheObjectStoreRunsNothingAsAPage(t *testing.T) {
	bucket := newMemoryBucket()
	bucket.put(assetPrefix+"page-abcdefgh.html", []byte("<script>fetch('/api/v1/me')</script>"))
	bucket.put(assetPrefix+"image-abcdefgh.svg", []byte("<svg><script>alert(1)</script></svg>"))
	site, _ := buildSite(t, buildA, bucket, newClock())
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
		if response := serve(site, http.MethodGet, "/assets/index-BBBBBBBB.js"); response.Code != http.StatusNotFound {
			t.Errorf("status %d, want 404", response.Code)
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

// A pod puts only what is missing and marks its build once a day; when everything is there, publishing costs
// one request.
func TestPublishingPutsWhatIsMissingAndMarksTheBuildOnceADay(t *testing.T) {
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
	for name := range buildB {
		if !bucket.has(webPrefix + name) {
			t.Errorf("%s is not in the object store", name)
		}
	}
	mark := buildMark(siteB.own, at.Now())
	if !strings.HasPrefix(mark, "web/builds/2026-12-09/") {
		t.Errorf("mark %s", mark)
	}
	body, err := bucket.Open(context.Background(), mark)
	if err != nil {
		t.Fatalf("mark of the build: %v", err)
	}
	listed, err := io.ReadAll(body)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Fields(string(listed)); !slices.Equal(got, siteB.own) {
		t.Errorf("the mark lists %v, want %v", got, siteB.own)
	}

	lists, creates := bucket.count("list"), bucket.count("create")
	publishOnce(t, siteB)
	if bucket.count("list") != lists+1 || bucket.count("create") != creates {
		t.Errorf("publishing again cost %d lists and %d puts, want one list", bucket.count("list")-lists, bucket.count("create")-creates)
	}
	at.Advance(24 * time.Hour)
	publishOnce(t, siteB)
	if bucket.count("create") != creates+1 || !bucket.has(buildMark(siteB.own, at.Now())) {
		t.Error("the next day, the build is not marked again")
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

// A file whose key another pod took in the meantime is the same file: publishing goes on.
func TestPublishingAcceptsAFileAnotherPodPutThereFirst(t *testing.T) {
	bucket := newMemoryBucket()
	at := newClock()
	site, _ := buildSite(t, buildB, bucket, at)
	bucket.afterList = func(string) {
		bucket.afterList = nil
		bucket.put(assetPrefix+"index-BBBBBBBB.js", []byte(buildB["assets/index-BBBBBBBB.js"]))
	}
	if uploaded := publishOnce(t, site); uploaded != len(buildB)-1 {
		t.Errorf("%d files put, want %d", uploaded, len(buildB)-1)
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
		for file, content := range map[string]string{"index.html": document} {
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
		if _, err := NewSite(dir, urls.New(&url.URL{Scheme: "https", Host: "app.nacho.example"}), "", "", installation.Registration{}, nil); err == nil {
			t.Errorf("%s: NewSite accepted the build", name)
		}
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte(document), 0o644); err != nil {
		t.Fatal(err)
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
	if _, err := NewSite(dir, urls.New(&url.URL{Scheme: "https", Host: "app.nacho.example"}), "", "", installation.Registration{}, nil); err == nil {
		t.Error("too large: NewSite accepted the build")
	}
}
