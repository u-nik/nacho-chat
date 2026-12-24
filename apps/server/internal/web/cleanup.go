package web

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
)

const (
	// AssetKeep is how long the files of a build stay in the object store at least after a pod of it last
	// published them: as long as a tab of that build can still load its chunks from pods of other builds.
	AssetKeep = 90 * 24 * time.Hour
	// AssetCleanupInterval is how often the files of old builds are removed.
	AssetCleanupInterval = 24 * time.Hour
	assetCleanupTimeout  = 10 * time.Minute
)

// AssetCleanupArgs removes the files of the client from the periods that ended AssetKeep ago or longer.
// Periodic.
type AssetCleanupArgs struct{}

func (AssetCleanupArgs) Kind() string { return "web_assets_cleanup" }

func (AssetCleanupArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: queue.Maintenance}
}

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

// Work removes every file of a period that began more than AssetKeep before the current one, and so ended
// AssetKeep ago or longer: whatever a pod published last in it, it did so at least that long ago. The run asks
// nobody whether a build still needs a file. A pod writes only into the current period (Assets.publish), and a
// build that has a file of an old one again has put its own copy there: the run and a publication never meet at
// a key. A run that ends early leaves the rest to the next one.
func (w *AssetCleanupWorker) Work(ctx context.Context, _ *river.Job[AssetCleanupArgs]) error {
	keys, err := listAll(ctx, w.bucket, assetPrefix)
	if err != nil {
		return fmt.Errorf("list files of the web client: %w", err)
	}
	oldest := periodStart(w.now()).Add(-AssetKeep)
	removed := 0
	for _, key := range keys {
		_, _, start, ok := splitAssetKey(key)
		if !ok || !start.Before(oldest) {
			continue
		}
		if err := w.bucket.Delete(ctx, key); err != nil {
			return fmt.Errorf("remove file of the web client: %w", err)
		}
		removed++
	}
	if removed > 0 {
		slog.InfoContext(ctx, "files of old builds of the web client removed",
			"files", removed, "from before", periodName(oldest))
	}
	return nil
}
