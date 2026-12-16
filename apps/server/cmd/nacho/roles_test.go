package main

import (
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/imaging/sandbox"
)

// worker counts as its own what the decoder of images leaves of the container's limit, but at least half
// of it; a limit too small for both is tight.
func TestWorkerKeepsWhatTheDecoderLeavesButAtLeastHalfTheLimit(t *testing.T) {
	const mib = 1 << 20
	if sandbox.Memory != 256*mib {
		t.Fatalf("the decoder's share is %d MiB; the cases below assume 256", sandbox.Memory/mib)
	}
	for _, c := range []struct {
		limit, memory int64
		tight         bool
	}{
		{768 * mib, 512 * mib, false},
		{512 * mib, 256 * mib, false},
		{384 * mib, 192 * mib, true},
		{256 * mib, 128 * mib, true},
		{0, 0, false},
	} {
		memory, tight := workerMemory(c.limit)
		if memory != c.memory || tight != c.tight {
			t.Errorf("limit %d MiB: %d MiB, tight %v; want %d MiB, tight %v",
				c.limit/mib, memory/mib, tight, c.memory/mib, c.tight)
		}
	}
}
