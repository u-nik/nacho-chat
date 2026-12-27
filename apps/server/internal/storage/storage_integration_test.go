//go:build integration

package storage_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

const origin = "https://app.nacho.example"

func randomKey(t *testing.T, prefix string) string {
	t.Helper()
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		t.Fatal(err)
	}
	return prefix + hex.EncodeToString(raw)
}

func testContext(t *testing.T) context.Context {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	t.Cleanup(cancel)
	return ctx
}

// upload sends what a browser sends to a signed address: the body, the headers it was told to set, and
// the length the HTTP client derives from the body.
func upload(t *testing.T, to storage.Upload, body []byte) *http.Response {
	t.Helper()
	request, err := http.NewRequestWithContext(testContext(t), http.MethodPut, to.URL, bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range to.Headers {
		request.Header.Set(name, value)
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatalf("upload: %v", err)
	}
	t.Cleanup(func() { _ = response.Body.Close() })
	return response
}

func fetch(t *testing.T, address string) (*http.Response, []byte) {
	t.Helper()
	request, err := http.NewRequestWithContext(testContext(t), http.MethodGet, address, nil)
	if err != nil {
		t.Fatal(err)
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatalf("download: %v", err)
	}
	defer func() { _ = response.Body.Close() }()
	body, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	return response, body
}

func TestABrowserUploadsExactlyWhatWasSignedAndDownloadsItAsItIsHandedOut(t *testing.T) {
	t.Parallel()
	store := testenv.ObjectStore(t, origin)
	ctx := testContext(t)
	key := randomKey(t, "spaces/test/")
	content := []byte("<script>alert(1)</script> just bytes")

	if _, err := store.Size(ctx, key); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("Size of nothing: %v, want ErrNotFound", err)
	}

	// Another body than the announced one: the size is part of the signature.
	if response := upload(t, store.UploadURL(key, int64(len(content))), append(content, '!')); response.StatusCode < 400 {
		t.Fatalf("a longer body was taken: status %d", response.StatusCode)
	}
	// Another type than the fixed one.
	typed := store.UploadURL(key, int64(len(content)))
	typed.Headers = map[string]string{"Content-Type": "text/html"}
	if response := upload(t, typed, content); response.StatusCode < 400 {
		t.Fatalf("another content type was taken: status %d", response.StatusCode)
	}
	if _, err := store.Size(ctx, key); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("a refused upload left something behind: %v", err)
	}

	if response := upload(t, store.UploadURL(key, int64(len(content))), content); response.StatusCode != http.StatusOK {
		t.Fatalf("upload: status %d", response.StatusCode)
	}
	size, err := store.Size(ctx, key)
	if err != nil || size != int64(len(content)) {
		t.Fatalf("Size = %d, %v; want %d", size, err, len(content))
	}
	head, err := store.Head(ctx, key, 8)
	if err != nil || string(head) != "<script>" {
		t.Fatalf("Head = %q, %v", head, err)
	}

	response, body := fetch(t, store.DownloadURL(key, storage.Download{Name: "Notiz für später.html", ContentType: storage.UploadContentType}))
	if response.StatusCode != http.StatusOK || !bytes.Equal(body, content) {
		t.Fatalf("download: status %d, %d bytes", response.StatusCode, len(body))
	}
	if got := response.Header.Get("Content-Type"); got != storage.UploadContentType {
		t.Errorf("Content-Type = %q, want the one the address names", got)
	}
	if got := response.Header.Get("Content-Disposition"); !strings.HasPrefix(got, "attachment") || !strings.Contains(got, "Notiz") {
		t.Errorf("Content-Disposition = %q, want a download under the name", got)
	}
	inline, _ := fetch(t, store.DownloadURL(key, storage.Download{Name: "a.png", ContentType: "image/png", Inline: true}))
	if got := inline.Header.Get("Content-Type"); got != "image/png" {
		t.Errorf("Content-Type = %q, want image/png", got)
	}
	if got := inline.Header.Get("Content-Disposition"); !strings.HasPrefix(got, "inline") {
		t.Errorf("Content-Disposition = %q, want inline", got)
	}

	// Without a signature nothing is handed out, and a signature does not carry over to another object.
	address := store.DownloadURL(key, storage.Download{Name: "a", ContentType: storage.UploadContentType})
	if response, _ := fetch(t, strings.SplitN(address, "?", 2)[0]); response.StatusCode != http.StatusForbidden {
		t.Errorf("without signature: status %d, want 403", response.StatusCode)
	}
	if response, _ := fetch(t, strings.Replace(address, key, key+"x", 1)); response.StatusCode != http.StatusForbidden {
		t.Errorf("signature of another object: status %d, want 403", response.StatusCode)
	}
}

func TestAnUploadAddressTakesOnePutAndNeverReplacesTheObject(t *testing.T) {
	t.Parallel()
	store := testenv.ObjectStore(t, origin)
	ctx := testContext(t)
	key := randomKey(t, "spaces/test/")
	content := []byte("the bytes that were confirmed")
	forged := []byte("other bytes of the same size!")
	if len(forged) != len(content) {
		t.Fatal("the forged body must have the announced size")
	}

	address := store.UploadURL(key, int64(len(content)))
	if response := upload(t, address, content); response.StatusCode != http.StatusOK {
		t.Fatalf("first upload: status %d", response.StatusCode)
	}
	// The same address again, within its validity, with other bytes of the announced size.
	if response := upload(t, address, forged); response.StatusCode != http.StatusPreconditionFailed {
		t.Errorf("second PUT to the same address: status %d, want 412", response.StatusCode)
	}
	// Leaving out the condition breaks the signature.
	unconditional := address
	unconditional.Headers = map[string]string{"Content-Type": storage.UploadContentType}
	if response := upload(t, unconditional, forged); response.StatusCode < 400 {
		t.Errorf("a PUT without If-None-Match was taken: status %d", response.StatusCode)
	}
	// Nor does a fresh address for the same key replace what lies there.
	if response := upload(t, store.UploadURL(key, int64(len(content))), forged); response.StatusCode != http.StatusPreconditionFailed {
		t.Errorf("PUT with a fresh address: status %d, want 412", response.StatusCode)
	}

	reader, err := store.Open(ctx, key)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	stored, err := io.ReadAll(reader)
	_ = reader.Close()
	if err != nil || !bytes.Equal(stored, content) {
		t.Fatalf("the object holds %q, %v; want the first upload", stored, err)
	}
}

func TestTheServerStoresReadsListsAndRemovesObjects(t *testing.T) {
	t.Parallel()
	store := testenv.ObjectStore(t, origin)
	ctx := testContext(t)
	prefix := randomKey(t, "spaces/") + "/"
	first, second := prefix+"a", prefix+"b"

	for _, key := range []string{first, second} {
		if err := store.Put(ctx, key, "image/jpeg", []byte("preview of "+key)); err != nil {
			t.Fatalf("Put: %v", err)
		}
	}
	reader, err := store.Open(ctx, first)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	content, err := io.ReadAll(reader)
	_ = reader.Close()
	if err != nil || string(content) != "preview of "+first {
		t.Fatalf("Open read %q, %v", content, err)
	}
	if _, err := store.Open(ctx, prefix+"missing"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("Open of nothing: %v, want ErrNotFound", err)
	}

	keys, more, err := store.List(ctx, prefix)
	if err != nil || more || len(keys) != 2 || keys[0] != first || keys[1] != second {
		t.Fatalf("List = %v, %v, %v", keys, more, err)
	}
	for _, key := range append(keys, prefix+"missing") {
		if err := store.Delete(ctx, key); err != nil {
			t.Fatalf("Delete: %v", err)
		}
	}
	if keys, _, err := store.List(ctx, prefix); err != nil || len(keys) != 0 {
		t.Fatalf("List after removing = %v, %v", keys, err)
	}
}

// Range is for reading an archive in pieces: exactly the bytes it names, as many as one answer takes.
func TestAnObjectIsReadInPieces(t *testing.T) {
	t.Parallel()
	store := testenv.ObjectStore(t, origin)
	ctx := testContext(t)
	key := randomKey(t, "imports/")
	content := make([]byte, storage.MaxRange+10)
	for i := range content {
		content[i] = byte(i % 251)
	}
	if err := store.Put(ctx, key, "application/zip", content); err != nil {
		t.Fatal(err)
	}
	for _, piece := range []struct{ offset, asked, want int }{
		{0, 1, 1}, {5, 700, 700}, {0, storage.MaxRange, storage.MaxRange}, {3, storage.MaxRange + 5, storage.MaxRange}, {storage.MaxRange, 100, 10},
	} {
		got, err := store.Range(ctx, key, int64(piece.offset), piece.asked)
		if err != nil || !bytes.Equal(got, content[piece.offset:piece.offset+piece.want]) {
			t.Errorf("Range(%d, %d) = %d bytes, %v", piece.offset, piece.asked, len(got), err)
		}
	}
	if got, err := store.Range(ctx, key, int64(len(content)), 1); err == nil {
		t.Errorf("Range behind the end = %d bytes without an error", len(got))
	}
	if err := store.Delete(ctx, key); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Range(ctx, key, 0, 1); !errors.Is(err, storage.ErrNotFound) {
		t.Errorf("Range of nothing: %v, want ErrNotFound", err)
	}
}

// Create never replaces an object, and a listing goes on after any key without removing what it has seen.
func TestCreateKeepsWhatIsThereAndAListingGoesOnAfterAKey(t *testing.T) {
	t.Parallel()
	store := testenv.ObjectStore(t, origin)
	ctx := testContext(t)
	prefix := randomKey(t, "marks/") + "/"
	if err := store.Create(ctx, prefix+"a", "text/plain", []byte("first")); err != nil {
		t.Fatalf("Create: %v", err)
	}
	if err := store.Create(ctx, prefix+"a", "text/plain", []byte("second")); !errors.Is(err, storage.ErrExists) {
		t.Fatalf("second Create: %v, want ErrExists", err)
	}
	if content, err := store.Head(ctx, prefix+"a", 100); err != nil || string(content) != "first" {
		t.Fatalf("the object holds %q, %v; want the first", content, err)
	}
	for _, key := range []string{prefix + "b", prefix + "c"} {
		if err := store.Create(ctx, key, "text/plain", nil); err != nil {
			t.Fatalf("Create %s: %v", key, err)
		}
	}
	keys, more, err := store.ListAfter(ctx, prefix, prefix+"a")
	if err != nil || more || !slices.Equal(keys, []string{prefix + "b", prefix + "c"}) {
		t.Fatalf("ListAfter = %v, %v, %v", keys, more, err)
	}
	for _, key := range []string{prefix + "a", prefix + "b", prefix + "c"} {
		if err := store.Delete(ctx, key); err != nil {
			t.Fatalf("Delete: %v", err)
		}
	}
}

// An empty object closes a key: neither an upload that starts later nor one that was under way takes its place. The
// store looks at the condition of an upload once all of it has arrived, not only when it starts. The bound on what a
// space occupies rests on this (docs/specification.md 5.10).
func TestAnEmptyObjectKeepsOutAnUploadThatWasUnderWay(t *testing.T) {
	t.Parallel()
	store := testenv.ObjectStore(t, origin)
	ctx := testContext(t)
	key := randomKey(t, "spaces/test/")
	content := bytes.Repeat([]byte("slow"), 256<<10)
	target := store.UploadURL(key, int64(len(content)))

	reader, writer := io.Pipe()
	request, err := http.NewRequestWithContext(ctx, http.MethodPut, target.URL, reader)
	if err != nil {
		t.Fatal(err)
	}
	request.ContentLength = int64(len(content))
	for name, value := range target.Headers {
		request.Header.Set(name, value)
	}
	type outcome struct {
		status int
		err    error
	}
	done := make(chan outcome, 1)
	go func() {
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			done <- outcome{err: err}
			return
		}
		_ = response.Body.Close()
		done <- outcome{status: response.StatusCode}
	}()
	if _, err := writer.Write(content[:len(content)/2]); err != nil {
		t.Fatalf("first half of the upload: %v", err)
	}

	if err := store.Create(ctx, key, storage.UploadContentType, nil); err != nil {
		t.Fatalf("Create while an upload is under way: %v", err)
	}
	// A store that refuses at once closes the connection: the rest then has nowhere to go.
	if _, err := writer.Write(content[len(content)/2:]); err == nil {
		_ = writer.Close()
	}
	if got := <-done; got.err == nil && got.status < 400 {
		t.Errorf("the upload under way was taken: status %d", got.status)
	}
	if response := upload(t, store.UploadURL(key, int64(len(content))), content); response.StatusCode != http.StatusPreconditionFailed {
		t.Errorf("an upload to the closed key: status %d, want 412", response.StatusCode)
	}
	if size, err := store.Size(ctx, key); err != nil || size != 0 {
		t.Errorf("the closed key holds %d bytes, %v; want none", size, err)
	}
	if err := store.Delete(ctx, key); err != nil {
		t.Fatal(err)
	}
}

func TestOnlyPagesOfTheApplicationMayUpload(t *testing.T) {
	t.Parallel()
	// In a bucket of its own: every test that prepares the shared one puts its own origin in place.
	store := storage.New(testenv.NewBucket(t))
	if err := store.Prepare(testContext(t), []string{origin}); err != nil {
		t.Fatalf("prepare bucket: %v", err)
	}
	target := strings.SplitN(store.UploadURL("spaces/test/cors", 1).URL, "?", 2)[0]
	preflight := func(from string) *http.Response {
		request, err := http.NewRequestWithContext(testContext(t), http.MethodOptions, target, nil)
		if err != nil {
			t.Fatal(err)
		}
		request.Header.Set("Origin", from)
		request.Header.Set("Access-Control-Request-Method", http.MethodPut)
		request.Header.Set("Access-Control-Request-Headers", "content-type,if-none-match")
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		_ = response.Body.Close()
		return response
	}
	if response := preflight(origin); response.Header.Get("Access-Control-Allow-Origin") != origin {
		t.Errorf("the application is not let in: status %d, allow-origin %q", response.StatusCode, response.Header.Get("Access-Control-Allow-Origin"))
	}
	if response := preflight("https://evil.example"); response.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Errorf("another origin is let in: allow-origin %q", response.Header.Get("Access-Control-Allow-Origin"))
	}
}

// Copy puts the same bytes under a new key of another Space's prefix and leaves the original as it is; copying what
// is not there fails.
func TestCopyPutsTheSameBytesUnderANewKey(t *testing.T) {
	t.Parallel()
	store := testenv.ObjectStore(t, origin)
	ctx := testContext(t)
	from, to := randomKey(t, "spaces/")+"/a", randomKey(t, "spaces/")+"/b"
	if err := store.Put(ctx, from, "application/pdf", []byte("a file of a shared channel")); err != nil {
		t.Fatalf("Put: %v", err)
	}
	if err := store.Copy(ctx, from, to); err != nil {
		t.Fatalf("Copy: %v", err)
	}
	for _, key := range []string{from, to} {
		reader, err := store.Open(ctx, key)
		if err != nil {
			t.Fatalf("Open %s: %v", key, err)
		}
		content, err := io.ReadAll(reader)
		_ = reader.Close()
		if err != nil || string(content) != "a file of a shared channel" {
			t.Fatalf("Open %s read %q, %v", key, content, err)
		}
	}
	if err := store.Copy(ctx, from+"-missing", to+"-too"); err == nil {
		t.Fatal("Copy of nothing succeeded")
	}
	for _, key := range []string{from, to} {
		if err := store.Delete(ctx, key); err != nil {
			t.Fatalf("Delete: %v", err)
		}
	}
}
