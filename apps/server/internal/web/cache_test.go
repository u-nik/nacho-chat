package web

import (
	"bytes"
	"testing"
)

func TestTheCacheStaysWithinItsBytesAndDropsTheLeastRecentlyUsedFirst(t *testing.T) {
	entry := 1000
	c := newCache(3 * (1 + entry + entryCost))
	c.put("a", bytes.Repeat([]byte("a"), entry))
	c.put("b", bytes.Repeat([]byte("b"), entry))
	c.put("c", bytes.Repeat([]byte("c"), entry))
	// a is used, so b is the oldest.
	if _, found := c.get("a"); !found {
		t.Fatal("a is gone")
	}
	c.put("d", bytes.Repeat([]byte("d"), entry))
	if _, found := c.get("b"); found {
		t.Error("b stayed although it was used least recently")
	}
	for _, name := range []string{"a", "c", "d"} {
		if data, found := c.get(name); !found || len(data) != entry {
			t.Errorf("%s: found %v, %d bytes", name, found, len(data))
		}
	}
	if c.size > c.limit {
		t.Errorf("size %d above the limit %d", c.size, c.limit)
	}
	// What is larger than the whole cache is not kept, and pushes nothing out.
	c.put("huge", make([]byte, c.limit))
	if _, found := c.get("huge"); found {
		t.Error("an entry larger than the cache was kept")
	}
	if _, found := c.get("a"); !found {
		t.Error("an entry too large to keep pushed others out")
	}
	// Putting a name again replaces it and counts it once.
	size := c.size
	c.put("a", bytes.Repeat([]byte("A"), entry))
	if data, _ := c.get("a"); data[0] != 'A' || c.size != size {
		t.Errorf("replacing: first byte %q, size %d, want %d", data[0], c.size, size)
	}
	// What counts is the memory an entry holds, not only how long the file is.
	short := newCache(1 << 10)
	short.put("short", make([]byte, 10, 512))
	if short.size != len("short")+512+entryCost {
		t.Errorf("10 bytes in an allocation of 512 count %d bytes, want %d", short.size, len("short")+512+entryCost)
	}
	// An empty file is a file, and counts with its name.
	small := newCache(1 << 10)
	small.put("empty", nil)
	if data, found := small.get("empty"); !found || len(data) != 0 || small.size != len("empty")+entryCost {
		t.Errorf("an empty file: found %v, %d bytes, size %d", found, len(data), small.size)
	}
}
