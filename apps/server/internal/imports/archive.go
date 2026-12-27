package imports

import (
	"context"
	"errors"
	"fmt"
	"io"

	"github.com/u-nik/nacho-chat/apps/server/internal/clamav"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/slack"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
)

// remoteBlock is how much of an archive one request to the object store fetches. The files of an export lie one behind
// the other, so a block holds many of them.
const remoteBlock = storage.MaxRange

// keptBlocks is how many blocks stay in memory: the one being read, and those the reader of the directory comes back to.
const keptBlocks = 4

// remote reads an archive where it lies, block by block: nothing of it is written to a disk.
type remote struct {
	ctx   context.Context //nolint:containedctx // io.ReaderAt takes none, and a remote lives as long as one job
	store Store
	key   string
	size  int64
	// blocks are the last ones read, the latest first.
	blocks []block
}

type block struct {
	index int64
	data  []byte
}

func (r *remote) ReadAt(p []byte, off int64) (int, error) {
	if off < 0 {
		return 0, errors.New("negative offset")
	}
	read := 0
	for read < len(p) {
		if off >= r.size {
			return read, io.EOF
		}
		data, err := r.block(off / remoteBlock)
		if err != nil {
			return read, err
		}
		n := copy(p[read:], data[off%remoteBlock:])
		read, off = read+n, off+int64(n)
	}
	return read, nil
}

func (r *remote) block(index int64) ([]byte, error) {
	for _, kept := range r.blocks {
		if kept.index == index {
			return kept.data, nil
		}
	}
	start := index * remoteBlock
	want := int(min(r.size-start, remoteBlock))
	data, err := r.store.Range(r.ctx, r.key, start, want)
	if err != nil {
		return nil, err
	}
	if len(data) < want {
		return nil, fmt.Errorf("the object store returned %d bytes of %d", len(data), want)
	}
	r.blocks = append([]block{{index: index, data: data}}, r.blocks[:min(len(r.blocks), keptBlocks-1)]...)
	return data, nil
}

// open opens the archive of an import.
func (s *Service) open(ctx context.Context, of dbgen.SpaceImport) (*slack.Archive, error) {
	if of.ObjectKey == nil {
		return nil, storage.ErrNotFound
	}
	return slack.Open(&remote{ctx: ctx, store: s.store, key: *of.ObjectKey, size: of.FileSize}, of.FileSize, s.limits)
}

// errInfected says that a file of the archive holds known malware.
var errInfected = errors.New("known malware in the archive")

// scan hands files of the archive to the virus scanner, each on its own: together they are more than it takes. What the
// import does not read of an archive is not scanned either; nobody ever gets it. A file that cannot be read passes, and
// is counted by whoever reads it next.
func (w *StepWorker) scan(ctx context.Context, archive *slack.Archive, files ...slack.File) error {
	if w.scanner == nil {
		return nil
	}
	for _, file := range files {
		content, err := archive.Open(file)
		if errors.Is(err, slack.ErrUnreadable) {
			continue
		}
		if err != nil {
			return err
		}
		result, err := w.scanner.Scan(ctx, content)
		_ = content.Close()
		if errors.Is(err, slack.ErrUnreadable) {
			continue
		}
		if err != nil {
			return fmt.Errorf("scan archive: %w", err)
		}
		if result.Verdict == clamav.Infected {
			return fmt.Errorf("%w: %s", errInfected, result.Name)
		}
	}
	return nil
}
