package web

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"time"

	"github.com/riverqueue/river"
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
// (Assets.publish), so every file listed here has its mark by the time the marks are read. A file that is put
// there after the listing stays until the next run.
func (w *AssetCleanupWorker) Work(ctx context.Context, _ *river.Job[AssetCleanupArgs]) error {
	files, err := listAll(ctx, w.bucket, assetPrefix)
	if err != nil {
		return fmt.Errorf("list files of the web client: %w", err)
	}
	marks, err := listAll(ctx, w.bucket, buildPrefix)
	if err != nil {
		return fmt.Errorf("list builds of the web client: %w", err)
	}
	expired := w.now().Add(-AssetKeep)
	published := map[string]bool{}
	var old []string
	for _, key := range marks {
		day, ok := parseBuildMark(key)
		if !ok {
			continue
		}
		// A pod may have published up to the end of the mark's day.
		if day.AddDate(0, 0, 1).Before(expired) {
			old = append(old, key)
			continue
		}
		names, err := w.readMark(ctx, key)
		if err != nil {
			return err
		}
		for _, name := range names {
			published[name] = true
		}
	}
	removed := 0
	for _, key := range files {
		if published[strings.TrimPrefix(key, assetPrefix)] {
			continue
		}
		if err := w.bucket.Delete(ctx, key); err != nil {
			return fmt.Errorf("remove file of the web client: %w", err)
		}
		removed++
	}
	for _, key := range old {
		if err := w.bucket.Delete(ctx, key); err != nil {
			return fmt.Errorf("remove mark of a build of the web client: %w", err)
		}
	}
	if removed > 0 || len(old) > 0 {
		slog.InfoContext(ctx, "files of old builds of the web client removed", "files", removed, "builds", len(old))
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
