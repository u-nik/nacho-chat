package web

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"path"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"golang.org/x/sync/errgroup"
	"golang.org/x/sync/singleflight"

	"github.com/u-nik/nacho-chat/apps/server/internal/ops"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
)

// The files of the client across a rolling update (docs/specification.md 5.12). While pods of two builds run
// side by side, a browser asks either of them for files of the other: it gets the document from a new pod and
// the scripts it names from an old one, or a tab of the old build loads a chunk later on from a new pod. So
// every pod puts the files of its build under assets/ into the object store before it reports ready, and
// answers a request for a file it lacks from there.
//
// The prefix web/ in the bucket belongs to no Space:
//
//	web/assets/<file>         a file under assets/ of some build; the hash in its name makes its content unique
//	web/builds/<day>/<build>  the names of the files of one build, on every day a pod of it publishes them
//
// web_assets_cleanup removes the files that no mark of the last AssetKeep names (cleanup.go).

const (
	webPrefix   = "web/"
	assetPrefix = webPrefix + "assets/"
	buildPrefix = webPrefix + "builds/"

	// maxAssetSize bounds a file under assets/: what a pod reads of another build's file from the object store
	// and keeps in memory to answer it. The build's largest is below one MiB; NewSite refuses a larger one.
	maxAssetSize = 8 << 20
	// cacheSize bounds what a pod keeps of other builds' files: several builds' worth of what a page loads.
	cacheSize = 32 << 20
	// missesSize bounds what a pod keeps of names the object store lacks, apart from the files: the route needs
	// no session, and a flood of made-up names must not push out the files (some thousand names).
	missesSize = 1 << 20
	// listInterval is how often a pod lists the files in the object store at most, to learn of a file it does not
	// know yet: made-up names cost this one list, however many come, and no request for each.
	listInterval = time.Second
	// maxNameLength bounds the name of a file under assets/: the build's longest has 35 characters, and a key in
	// the object store at most 1024 bytes.
	maxNameLength = 128
	// missTTL is how long a pod remembers that the object store lacks a file: a pod of its build may still be
	// about to publish it.
	missTTL = 30 * time.Second
	// fetchTimeout bounds reading a file of another build from the object store.
	fetchTimeout = 10 * time.Second
	// uploadsAtOnce is how many files a pod puts into the object store at the same time.
	uploadsAtOnce = 4

	// publishWait is how long a new pod waits for the files of its build to be in the object store before it
	// reports ready regardless: without the object store, api still starts (5.10). The chart gives a pod a
	// minute to become ready before it restarts it (startupProbe).
	publishWait = 30 * time.Second
	// publishRetry is how soon a failed publication is tried again at most: after one second at first, then
	// twice as long each time. On a new installation the bucket appears a moment after the pod starts.
	publishRetry = 15 * time.Second
	// publishInterval is how often a running pod publishes again: its build's mark stays fresh for as long as
	// it runs, and a file that went missing returns.
	publishInterval = time.Hour

	resultServed  = "served"
	resultMissing = "missing"
	resultError   = "error"
)

// assetName is the form of a file the build puts under assets/: <name>-<hash>.<extension>, with the hash as
// Vite writes it, eight characters of base64url.
var assetName = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]*-[A-Za-z0-9_-]{8}(\.[a-z0-9]+)+$`)

// isAssetName says whether the build could have written a file of this name under assets/. The object store is
// asked only for such a name.
func isAssetName(name string) bool {
	return len(name) <= maxNameLength && assetName.MatchString(name)
}

// Bucket is what the files of the client need of the object store (storage.Store).
type Bucket interface {
	Create(ctx context.Context, key, contentType string, data []byte) error
	ListAfter(ctx context.Context, prefix, after string) (keys []string, more bool, err error)
	Open(ctx context.Context, key string) (io.ReadCloser, error)
	Delete(ctx context.Context, key string) error
}

// Assets are the files of all builds of the client in the object store, as one pod sees them: it publishes
// those of its own build there and answers from there for files it lacks. It counts these answers
// (prometheus.Collector).
type Assets struct {
	bucket Bucket
	// files keeps the files the object store has, misses the names it lacks.
	files  *cache
	misses *cache
	flight singleflight.Group
	// listing is what the object store had under web/assets/ at the last list; lists makes one list at a time
	// for all requests, and listStarted is when the last one began, at most one every listEvery.
	listing     atomic.Pointer[listing]
	lists       singleflight.Group
	listMu      sync.Mutex
	listStarted time.Time
	listEvery   time.Duration
	answers     *prometheus.CounterVec
	failures    ops.Seldom
	now         func() time.Time
}

// listing is a list of the files in the object store, and when it began.
type listing struct {
	started time.Time
	names   map[string]bool
}

func NewAssets(bucket Bucket) *Assets {
	answers := prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "nacho_web_assets_fallback_total",
		Help: "Requests for files of another build of the web client, by answer: served from the object store, missing there, or error when it could not be read.",
	}, []string{"result"})
	// Every result from the start: a rate over a counter that appears late misses its first increase.
	for _, result := range []string{resultServed, resultMissing, resultError} {
		answers.WithLabelValues(result)
	}
	return &Assets{
		bucket:    bucket,
		files:     newCache(cacheSize, missTTL),
		misses:    newCache(missesSize, missTTL),
		listEvery: listInterval,
		answers:   answers,
		now:       time.Now,
	}
}

func (a *Assets) Describe(ch chan<- *prometheus.Desc) { a.answers.Describe(ch) }

func (a *Assets) Collect(ch chan<- prometheus.Metric) { a.answers.Collect(ch) }

// assetHeaders are the headers of every file under assets/, whichever build it comes from.
func assetHeaders(header http.Header, name string) {
	// File names under assets/ carry a hash of their content.
	header.Set("Cache-Control", "public, max-age=31536000, immutable")
	if path.Ext(name) == ".js" {
		header.Set("Content-Security-Policy", scriptPolicy)
	} else {
		header.Set("Content-Security-Policy", filePolicy)
	}
}

// contentType is what a file under assets/ is served as: by its extension, as the file server does for the
// files of the pod's own build.
func contentType(name string) string {
	if kind := mime.TypeByExtension(path.Ext(name)); kind != "" {
		return kind
	}
	return "application/octet-stream"
}

// serve answers a request for assets/<name>, a file of another build, from the object store. isAssetName holds
// for name. Whatever the store does not give is 404, as a file of no build is.
func (a *Assets) serve(w http.ResponseWriter, r *http.Request, name string) {
	data, err := a.load(r.Context(), name)
	switch {
	case err == nil:
	case r.Context().Err() != nil:
		// The browser is gone; there is nobody left to answer.
		return
	case errors.Is(err, storage.ErrNotFound):
		a.answers.WithLabelValues(resultMissing).Inc()
		http.NotFound(w, r)
		return
	default:
		a.answers.WithLabelValues(resultError).Inc()
		if a.failures.Due(a.now(), time.Minute) {
			slog.WarnContext(r.Context(), "file of another build of the web client not read from the object store", "error", err)
		}
		http.NotFound(w, r)
		return
	}
	a.answers.WithLabelValues(resultServed).Inc()
	header := w.Header()
	assetHeaders(header, name)
	header.Set("Content-Type", contentType(name))
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(data))
}

// load returns the content of a file of another build: from the cache, or from the object store.
// storage.ErrNotFound means the store lacks it.
func (a *Assets) load(ctx context.Context, name string) ([]byte, error) {
	now := a.now()
	if data, found := a.files.get(name, now); found {
		return data, nil
	}
	if _, found := a.misses.get(name, now); found {
		return nil, storage.ErrNotFound
	}
	// The read below goes on without the browser; one that has left already starts none.
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	// Only a file the object store has is asked for: a made-up name costs no request of its own.
	known, err := a.knows(ctx, name)
	if err != nil {
		return nil, err
	}
	if !known {
		a.misses.put(name, nil, a.now())
		return nil, storage.ErrNotFound
	}
	// After a rollout, many browsers ask for the same file at once: one request to the object store answers
	// all of them. It runs on its own, so that a browser that leaves does not end it for the others.
	result := a.flight.DoChan(name, func() (any, error) {
		fetchCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), fetchTimeout)
		defer cancel()
		data, err := a.fetch(fetchCtx, name)
		switch {
		case err == nil:
			a.files.put(name, data, a.now())
		case errors.Is(err, storage.ErrNotFound):
			a.misses.put(name, nil, a.now())
		}
		return data, err
	})
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case outcome := <-result:
		data, _ := outcome.Val.([]byte)
		return data, outcome.Err
	}
}

// knows says whether the object store has a file of this name. The last list may be older than the file, which
// a pod of its build may have published a moment ago: for a name it does not name, knows waits for a list that
// began after the request came.
func (a *Assets) knows(ctx context.Context, name string) (bool, error) {
	came := time.Now()
	if last := a.listing.Load(); last != nil && last.names[name] {
		return true, nil
	}
	for {
		current, err := a.list(ctx)
		if err != nil {
			return false, err
		}
		if current.names[name] || !current.started.Before(came) {
			return current.names[name], nil
		}
	}
}

// list lists the files in the object store: one list at a time for all requests, at most one every listEvery,
// on its own like a read, so that a browser that leaves does not end it for the others.
func (a *Assets) list(ctx context.Context) (*listing, error) {
	result := a.lists.DoChan("", func() (any, error) {
		a.listMu.Lock()
		wait := a.listEvery - time.Since(a.listStarted)
		a.listMu.Unlock()
		if wait > 0 {
			time.Sleep(wait)
		}
		started := time.Now()
		a.listMu.Lock()
		a.listStarted = started
		a.listMu.Unlock()
		listCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), fetchTimeout)
		defer cancel()
		keys, err := listAll(listCtx, a.bucket, assetPrefix)
		if err != nil {
			return nil, fmt.Errorf("list files of the web client: %w", err)
		}
		current := &listing{started: started, names: make(map[string]bool, len(keys))}
		for _, key := range keys {
			current.names[strings.TrimPrefix(key, assetPrefix)] = true
		}
		a.listing.Store(current)
		return current, nil
	})
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case outcome := <-result:
		if outcome.Err != nil {
			return nil, outcome.Err
		}
		return outcome.Val.(*listing), nil
	}
}

func (a *Assets) fetch(ctx context.Context, name string) ([]byte, error) {
	body, err := a.bucket.Open(ctx, assetPrefix+name)
	if err != nil {
		return nil, err
	}
	defer func() { _ = body.Close() }()
	data, err := io.ReadAll(io.LimitReader(body, maxAssetSize+1))
	if err != nil {
		return nil, fmt.Errorf("read file of the web client: %w", err)
	}
	if len(data) > maxAssetSize {
		return nil, fmt.Errorf("file of the web client larger than %d bytes", maxAssetSize)
	}
	// A file the object store has is never nil, even when empty: nil in the cache means a miss.
	if data == nil {
		data = []byte{}
	}
	return data, nil
}

// buildMark is the key of the mark of a build with these files on the given day. The build is named by its
// files, not by its build identifier: two builds with the same files are the same build here.
func buildMark(names []string, day time.Time) string {
	sum := sha256.Sum256([]byte(strings.Join(names, "\n")))
	return buildPrefix + day.UTC().Format(time.DateOnly) + "/" + hex.EncodeToString(sum[:8])
}

// parseBuildMark reads the day from the key of a mark; ok is false for any other key.
func parseBuildMark(key string) (day time.Time, ok bool) {
	rest, found := strings.CutPrefix(key, buildPrefix)
	if !found {
		return time.Time{}, false
	}
	date, build, found := strings.Cut(rest, "/")
	if !found || build == "" || strings.Contains(build, "/") {
		return time.Time{}, false
	}
	day, err := time.Parse(time.DateOnly, date)
	return day, err == nil
}

// present returns the keys under web/.
func (a *Assets) present(ctx context.Context) (map[string]bool, error) {
	keys, err := listAll(ctx, a.bucket, webPrefix)
	if err != nil {
		return nil, fmt.Errorf("list files of the web client: %w", err)
	}
	present := make(map[string]bool, len(keys))
	for _, key := range keys {
		present[key] = true
	}
	return present, nil
}

// listAll returns every key under prefix, a page at a time.
func listAll(ctx context.Context, bucket Bucket, prefix string) ([]string, error) {
	var all []string
	after := ""
	for {
		keys, more, err := bucket.ListAfter(ctx, prefix, after)
		if err != nil {
			return nil, err
		}
		all = append(all, keys...)
		if !more || len(keys) == 0 {
			return all, nil
		}
		after = keys[len(keys)-1]
	}
}

// publish makes sure the files of a build lie in the object store: names, under assets/ of root. A list of web/
// says what is there, one request per thousand keys; usually that is everything, and publishing costs no more.
// Otherwise the build is marked for today first, web/ is listed again, and every file that is missing is put
// there, each only if its key is still free: the cleanup lists the files before the marks, so it never sees a
// file this build put there without its mark. publish says how many files it put there.
func (a *Assets) publish(ctx context.Context, root fs.FS, names []string) (int, error) {
	present, err := a.present(ctx)
	if err != nil {
		return 0, err
	}
	mark := buildMark(names, a.now())
	if !present[mark] {
		var manifest strings.Builder
		for _, name := range names {
			manifest.WriteString(name + "\n")
		}
		err := a.bucket.Create(ctx, mark, "text/plain; charset=utf-8", []byte(manifest.String()))
		if err != nil && !errors.Is(err, storage.ErrExists) {
			return 0, fmt.Errorf("mark build of the web client: %w", err)
		}
		// What is missing is decided on a list made after the mark: the cleanup may be removing a file of
		// this build that only older marks named. It looks at the marks again after it removed a file, and puts
		// the file back if a new one names it; a file found there before the mark could be gone unnoticed.
		if present, err = a.present(ctx); err != nil {
			return 0, err
		}
	}
	var uploaded atomic.Int64
	group, groupCtx := errgroup.WithContext(ctx)
	group.SetLimit(uploadsAtOnce)
	for _, name := range names {
		if present[assetPrefix+name] {
			continue
		}
		group.Go(func() error {
			data, err := fs.ReadFile(root, "assets/"+name)
			if err != nil {
				return fmt.Errorf("read file of the web client: %w", err)
			}
			err = a.bucket.Create(groupCtx, assetPrefix+name, contentType(name), data)
			// Another pod was faster; the name says it put the same bytes there.
			if errors.Is(err, storage.ErrExists) {
				return nil
			}
			if err != nil {
				return fmt.Errorf("put file of the web client: %w", err)
			}
			uploaded.Add(1)
			return nil
		})
	}
	err = group.Wait()
	return int(uploaded.Load()), err
}
