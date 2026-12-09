package web

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"time"

	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
)

const (
	// AssetKeep is how long the files of a build stay in the object store after a pod of it last published
	// them: as long as a tab of that build can still load its chunks from pods of other builds.
	AssetKeep = 90 * 24 * time.Hour
	// AssetCleanupInterval is how often the files of old builds are removed.
	AssetCleanupInterval = 24 * time.Hour
	assetCleanupTimeout  = 10 * time.Minute
	// maxMarkSize bounds what is read of the mark of one build: a name per line.
	maxMarkSize = 1 << 20
)

// AssetCleanupArgs removes the files of the client that no build has published for AssetKeep, and the marks
// older than that. Periodic.
type AssetCleanupArgs struct{}

func (AssetCleanupArgs) Kind() string { return "web_assets_cleanup" }

type AssetCleanupWorker struct {
	river.WorkerDefaults[AssetCleanupArgs]
	bucket Bucket
	now    func() time.Time
}

func NewAssetCleanupWorker(bucket Bucket) *AssetCleanupWorker {
	return &AssetCleanupWorker{bucket: bucket, now: time.Now}
}

func (w *AssetCleanupWorker) Timeout(*river.Job[AssetCleanupArgs]) time.Duration {
	return assetCleanupTimeout
}

// Work lists the files first and the marks after them: a pod marks its build before it puts a file there
// (Assets.publish), so every file it put there and that is listed here has its mark by the time the marks are
// read. A file that is put there after the listing stays until the next run.
//
// A file the build finds there already, it does not put there again. If no mark the run read names such a file,
// the run removes it while a pod may be marking a build that needs it: the pod decides on a list made after its
// mark, so the run reads each file before it removes it, looks at the marks again afterwards, and puts the file
// back if a mark it had not seen names it. Either the pod's list still found the file, and then its mark came
// before the removal and the run sees it, or the pod puts the file there itself.
func (w *AssetCleanupWorker) Work(ctx context.Context, _ *river.Job[AssetCleanupArgs]) error {
	files, err := listAll(ctx, w.bucket, assetPrefix)
	if err != nil {
		return fmt.Errorf("list files of the web client: %w", err)
	}
	marks := &retention{worker: w, expired: w.now().Add(-AssetKeep), seen: map[string]bool{}, published: map[string]bool{}}
	if err := marks.update(ctx); err != nil {
		return err
	}
	removed, restored := 0, 0
	for _, key := range files {
		if marks.published[strings.TrimPrefix(key, assetPrefix)] {
			continue
		}
		back, err := w.remove(ctx, marks, key)
		if err != nil {
			return err
		}
		if back {
			restored++
		} else {
			removed++
		}
	}
	for _, key := range marks.old {
		if err := w.bucket.Delete(ctx, key); err != nil {
			return fmt.Errorf("remove mark of a build of the web client: %w", err)
		}
	}
	if removed > 0 || restored > 0 || len(marks.old) > 0 {
		slog.InfoContext(ctx, "files of old builds of the web client removed",
			"files", removed, "builds", len(marks.old), "kept for a new build", restored)
	}
	return nil
}

// remove removes a file no mark read so far names, and puts it back if a mark that appears meanwhile names it.
// back says whether it did.
func (w *AssetCleanupWorker) remove(ctx context.Context, marks *retention, key string) (back bool, err error) {
	name := strings.TrimPrefix(key, assetPrefix)
	body, err := w.bucket.Open(ctx, key)
	if errors.Is(err, storage.ErrNotFound) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("read file of the web client: %w", err)
	}
	data, err := io.ReadAll(io.LimitReader(body, maxAssetSize+1))
	_ = body.Close()
	if err != nil {
		return false, fmt.Errorf("read file of the web client: %w", err)
	}
	if err := w.bucket.Delete(ctx, key); err != nil {
		return false, fmt.Errorf("remove file of the web client: %w", err)
	}
	// No pod puts a larger file there (NewSite), so none needs it back.
	if len(data) > maxAssetSize {
		return false, nil
	}
	if err := marks.update(ctx); err != nil {
		// A mark that could not be read may name the file: it goes back.
		return false, errors.Join(err, w.putBack(ctx, key, name, data))
	}
	if !marks.published[name] {
		return false, nil
	}
	return true, w.putBack(ctx, key, name, data)
}

// putBack puts a removed file there again, unless a pod did so first. It runs on its own, even when the job is
// ending: the file is only in memory now.
func (w *AssetCleanupWorker) putBack(ctx context.Context, key, name string, data []byte) error {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), fetchTimeout)
	defer cancel()
	err := w.bucket.Create(ctx, key, contentType(name), data)
	if err != nil && !errors.Is(err, storage.ErrExists) {
		return fmt.Errorf("put back file of the web client: %w", err)
	}
	return nil
}

// retention is what the marks of the builds say: the names of the files that a build of the last AssetKeep
// lists, and the older marks.
type retention struct {
	worker    *AssetCleanupWorker
	expired   time.Time
	seen      map[string]bool
	published map[string]bool
	old       []string
}

// update lists the marks and reads those it has not read yet.
func (r *retention) update(ctx context.Context) error {
	keys, err := listAll(ctx, r.worker.bucket, buildPrefix)
	if err != nil {
		return fmt.Errorf("list builds of the web client: %w", err)
	}
	for _, key := range keys {
		if r.seen[key] {
			continue
		}
		r.seen[key] = true
		day, ok := parseBuildMark(key)
		if !ok {
			continue
		}
		// A pod may have published up to the end of the mark's day.
		if day.AddDate(0, 0, 1).Before(r.expired) {
			r.old = append(r.old, key)
			continue
		}
		names, err := r.worker.readMark(ctx, key)
		if err != nil {
			return err
		}
		for _, name := range names {
			r.published[name] = true
		}
	}
	return nil
}

// readMark returns the names of the files a mark lists. A mark that cannot be read whole stops the run: a
// file it names must not go.
func (w *AssetCleanupWorker) readMark(ctx context.Context, key string) ([]string, error) {
	body, err := w.bucket.Open(ctx, key)
	if err != nil {
		return nil, fmt.Errorf("read build of the web client: %w", err)
	}
	defer func() { _ = body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(body, maxMarkSize+1))
	if err != nil {
		return nil, fmt.Errorf("read build of the web client: %w", err)
	}
	if len(raw) > maxMarkSize {
		return nil, fmt.Errorf("build of the web client %s lists more than %d bytes of names", key, maxMarkSize)
	}
	return strings.Fields(string(raw)), nil
}
