package web

import (
	"bytes"
	"context"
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
//	web/assets/<period>/<file>  a file under assets/ of some build, once in every period in which a pod of
//	                            that build ran; the hash in its name makes its content unique
//
// A period lasts assetPeriod and is named by the day it began. A pod writes only into the current one, and
// web_assets_cleanup removes only whole periods that ended AssetKeep ago or longer (cleanup.go): the two never
// meet at a key, so neither has to know of the other.

const (
	webPrefix   = "web/"
	assetPrefix = webPrefix + "assets/"

	// assetPeriod is how long the files of the builds go into the same directory of the object store: a build
	// that runs longer puts its files into the next one as well, a few megabytes every time.
	assetPeriod = 30 * 24 * time.Hour

	// maxAssetSize bounds a file under assets/: what a pod reads of another build's file from the object store
	// and keeps in memory to answer it. The build's largest is below one MiB; NewSite refuses a larger one.
	maxAssetSize = 8 << 20
	// cacheSize bounds what a pod keeps of other builds' files: several builds' worth of what a page loads.
	cacheSize = 32 << 20
	// listInterval is how often a pod lists the files in the object store at most, to learn of a file it does not
	// know yet: made-up names cost this one list, however many come, and no request for each. A list is one
	// request per thousand files of all periods.
	listInterval = time.Second
	// readsAtOnce is how many files a pod reads from the object store at the same time: the route needs no
	// session, and the store also holds the files of the Spaces. Whatever comes, a pod asks no more of it than
	// this and a list every listInterval.
	readsAtOnce = 8
	// maxNameLength bounds the name of a file under assets/: the build's longest has 35 characters, and a key in
	// the object store at most 1024 bytes.
	maxNameLength = 128
	// fetchTimeout bounds reading a file of another build from the object store, the wait for one of
	// readsAtOnce included.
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
	// publishInterval is how often a running pod publishes again: its files reach every period it runs in, and
	// a file that went missing returns.
	publishInterval = time.Hour

	resultServed  = "served"
	resultMissing = "missing"
	resultError   = "error"
)

// assetName is the form of a file the build puts under assets/: <name>-<hash>.<extension>, with the hash as
// Vite writes it, eight characters of base64url.
var assetName = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]*-[A-Za-z0-9_-]{8}(\.[a-z0-9]+)+$`)

// errNoBucket is a list of a bucket that is not there. The object store answers it like a read of a file that is
// not there, but it is not a file that is missing: nothing can be answered.
var errNoBucket = errors.New("the bucket does not exist")

// isAssetName says whether the build could have written a file of this name under assets/. The object store is
// asked only for such a name.
func isAssetName(name string) bool {
	return len(name) <= maxNameLength && assetName.MatchString(name)
}

// periodStart returns when the period of the files that t falls into began: periods of assetPeriod, side by
// side since the zero time, each from midnight UTC on.
func periodStart(t time.Time) time.Time {
	return t.UTC().Truncate(assetPeriod)
}

// periodName names a period in a key: the day it began.
func periodName(start time.Time) string {
	return start.Format(time.DateOnly)
}

// assetKey is where a file lies in the object store, in the period of this name.
func assetKey(period, name string) string {
	return assetPrefix + period + "/" + name
}

// splitAssetKey reads the period and what lies in it from a key under web/assets/: for a file a pod put there,
// its name. Every directory named by a day counts as a period, whichever day: a later release may count them
// differently, and its pods run beside these during a rollout. ok is false for a key in no such directory:
// nobody here put it there, and nobody here reads or removes it.
func splitAssetKey(key string) (period, name string, start time.Time, ok bool) {
	rest, found := strings.CutPrefix(key, assetPrefix)
	if !found {
		return "", "", time.Time{}, false
	}
	period, name, found = strings.Cut(rest, "/")
	if !found || name == "" {
		return "", "", time.Time{}, false
	}
	start, err := time.Parse(time.DateOnly, period)
	if err != nil {
		return "", "", time.Time{}, false
	}
	return period, name, start, true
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
	// files keeps files the object store answered with. That it lacks a file is not kept: the next list says so
	// again, and a file a pod has published in the meantime is found at once.
	files  *cache
	flight singleflight.Group
	// reads holds a place for every read from the object store that is running, readsAtOnce at most.
	reads chan struct{}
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
	// periods names the newest period that has a file, by the name of the file: the copy that stays longest.
	periods map[string]string
}

// key returns where the newest copy of a file lies, "" if the list names none.
func (l *listing) key(name string) string {
	period, ok := l.periods[name]
	if !ok {
		return ""
	}
	return assetKey(period, name)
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
		files:     newCache(cacheSize),
		reads:     make(chan struct{}, readsAtOnce),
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

// contentType is what a file under assets/ is put into the object store as: by its extension. What it is served
// as, serve decides like the file server does for the files of the pod's own build.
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
		notThere(w, r)
		return
	default:
		a.answers.WithLabelValues(resultError).Inc()
		if a.failures.Due(a.now(), time.Minute) {
			slog.WarnContext(r.Context(), "file of another build of the web client not read from the object store", "error", err)
		}
		notThere(w, r)
		return
	}
	a.answers.WithLabelValues(resultServed).Inc()
	assetHeaders(w.Header(), name)
	// The type as the file server gives it to a file of the pod's own build: by the extension, and for one it
	// does not know by the content. Which pod answers makes no difference.
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(data))
}

// notThere answers 404 for a file this pod cannot give. During a rollout it may be a file of the other build: one
// under assets/ that a pod of that build publishes a moment later, or one under a fixed name that only the new
// pods have. No cache between here and the browser may keep this answer.
func notThere(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	http.NotFound(w, r)
}

// load returns the content of a file of another build: from the cache, or from the object store.
// storage.ErrNotFound means the store lacks it.
func (a *Assets) load(ctx context.Context, name string) ([]byte, error) {
	if data, found := a.files.get(name); found {
		return data, nil
	}
	// The list and the read below go on without the browser; one that has left already starts neither.
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	// Only a file the object store has is asked for: a made-up name costs no request of its own.
	key, err := a.find(ctx, name)
	if err != nil {
		return nil, err
	}
	if key == "" {
		return nil, storage.ErrNotFound
	}
	// After a rollout, many browsers ask for the same file at once: one request to the object store answers
	// all of them. It runs on its own, so that a browser that leaves does not end it for the others.
	result := a.flight.DoChan(name, func() (any, error) {
		data, err := a.shared(ctx, name, key)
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

// find returns where the newest copy of a file lies in the object store, "" if it has none. The last list may
// be older than the file, which a pod of its build may have published a moment ago: for a name it does not
// name, find waits for a list that began after the request came.
func (a *Assets) find(ctx context.Context, name string) (string, error) {
	came := time.Now()
	if last := a.listing.Load(); last != nil {
		if key := last.key(name); key != "" {
			return key, nil
		}
	}
	for {
		current, err := a.list(ctx)
		if err != nil {
			return "", err
		}
		// A list that names the file will do, also one that was under way already. That the store lacks the file,
		// only a list begun after the request came can say.
		if key := current.key(name); key != "" || !current.started.Before(came) {
			return key, nil
		}
	}
}

// listSince returns a list of the object store that began at since or later.
func (a *Assets) listSince(ctx context.Context, since time.Time) (*listing, error) {
	for {
		current, err := a.list(ctx)
		if err != nil {
			return nil, err
		}
		if !current.started.Before(since) {
			return current, nil
		}
	}
}

// shared is the read of a file that all requests for it share at a time. A request that found nothing in the
// cache a moment ago may get here after the read of another has ended: it takes what that one kept.
func (a *Assets) shared(ctx context.Context, name, key string) ([]byte, error) {
	if data, found := a.files.get(name); found {
		return data, nil
	}
	readCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), fetchTimeout)
	defer cancel()
	data, err := a.read(readCtx, name, key)
	if err == nil {
		a.files.put(name, data)
	}
	return data, err
}

// read reads the copy of a file that a list named. That list may be old, and the copy gone since: the cleanup
// removes a period that ended long ago, while a build that has the file again has put it into the current one.
// So a copy that is gone is looked up once more, in a list made after it was found gone. One that was under
// way already may name another copy that is gone as well.
func (a *Assets) read(ctx context.Context, name, key string) ([]byte, error) {
	data, err := a.fetch(ctx, key)
	if !errors.Is(err, storage.ErrNotFound) {
		return data, err
	}
	current, err := a.listSince(ctx, time.Now())
	if err != nil {
		return nil, err
	}
	newer := current.key(name)
	if newer == "" {
		return nil, storage.ErrNotFound
	}
	return a.fetch(ctx, newer)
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
		current := &listing{started: started, periods: make(map[string]string, len(keys))}
		for _, key := range keys {
			// The same file lies in every period a pod of its build ran in; a date sorts like its text.
			if period, name, _, ok := splitAssetKey(key); ok && period > current.periods[name] {
				current.periods[name] = period
			}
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

// fetch reads what lies under a key, as one of readsAtOnce reads at a time.
func (a *Assets) fetch(ctx context.Context, key string) ([]byte, error) {
	select {
	case a.reads <- struct{}{}:
		defer func() { <-a.reads }()
	case <-ctx.Done():
		return nil, fmt.Errorf("read file of the web client: %w", ctx.Err())
	}
	body, err := a.bucket.Open(ctx, key)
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
	return data, nil
}

// listAll returns every key under prefix, a page at a time.
func listAll(ctx context.Context, bucket Bucket, prefix string) ([]string, error) {
	var all []string
	after := ""
	for {
		keys, more, err := bucket.ListAfter(ctx, prefix, after)
		if errors.Is(err, storage.ErrNotFound) {
			return nil, errNoBucket
		}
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

// publish makes sure the files of a build lie in the current period of the object store: names, under assets/
// of root. A list of the period says what is there, one request per thousand keys; usually that is everything,
// and publishing costs no more. Every file that is missing is put there, only if its key is still free. A file
// of an earlier period is not counted as there: that period ends, and the cleanup removes it without looking at
// who still needs it. publish says how many files it put there.
func (a *Assets) publish(ctx context.Context, root fs.FS, names []string) (int, error) {
	period := periodName(periodStart(a.now()))
	keys, err := listAll(ctx, a.bucket, assetKey(period, ""))
	if err != nil {
		return 0, fmt.Errorf("list files of the web client: %w", err)
	}
	present := make(map[string]bool, len(keys))
	for _, key := range keys {
		present[key] = true
	}
	var uploaded atomic.Int64
	group, groupCtx := errgroup.WithContext(ctx)
	group.SetLimit(uploadsAtOnce)
	for _, name := range names {
		key := assetKey(period, name)
		if present[key] {
			continue
		}
		group.Go(func() error {
			data, err := fs.ReadFile(root, "assets/"+name)
			if err != nil {
				return fmt.Errorf("read file of the web client: %w", err)
			}
			err = a.bucket.Create(groupCtx, key, contentType(name), data)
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
