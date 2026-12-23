package main

import (
	"os"
	"path/filepath"
	"testing"

	"go.yaml.in/yaml/v3"

	"github.com/u-nik/nacho-chat/apps/server/internal/imaging/sandbox"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

// Whoever gives a queue more workers has to look at the pool as well: the chart sets it, in both profiles.
func TestThePoolOfWorkerInTheChartIsEnoughForItsQueues(t *testing.T) {
	needed, found := worker.PoolSize(), false
	for _, profile := range []string{"values.yaml", "values-production.yaml"} {
		content, err := os.ReadFile(filepath.Join("..", "..", "..", "..", ".infra", profile))
		if err != nil {
			t.Fatal(err)
		}
		var values struct {
			Worker struct {
				Database struct {
					PoolSize *int32 `yaml:"poolSize"`
				} `yaml:"database"`
			} `yaml:"worker"`
		}
		if err := yaml.Unmarshal(content, &values); err != nil {
			t.Fatalf("%s: %v", profile, err)
		}
		size := values.Worker.Database.PoolSize
		if size == nil {
			continue
		}
		found = true
		if *size < needed {
			t.Errorf("%s: worker.database.poolSize is %d, its queues need %d together", profile, *size, needed)
		}
	}
	if !found {
		t.Error("no profile sets worker.database.poolSize")
	}
}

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
