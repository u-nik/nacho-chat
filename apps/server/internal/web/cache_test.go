package web

import (
	"bytes"
	"strings"
	"testing"
	"time"
)

func TestTheCacheStaysWithinItsBytesAndDropsTheLeastRecentlyUsedFirst(t *testing.T) {
	now := time.Date(2026, 12, 9, 10, 0, 0, 0, time.UTC)
	entry := 1000
	c := newCache(3*(1+entry+missCost), time.Minute)
	c.put("a", bytes.Repeat([]byte("a"), entry), now)
	c.put("b", bytes.Repeat([]byte("b"), entry), now)
	c.put("c", bytes.Repeat([]byte("c"), entry), now)
	// a is used, so b is the oldest.
	if _, found := c.get("a", now); !found {
		t.Fatal("a is gone")
	}
	c.put("d", bytes.Repeat([]byte("d"), entry), now)
	if _, found := c.get("b", now); found {
		t.Error("b stayed although it was used least recently")
	}
	for _, name := range []string{"a", "c", "d"} {
		if data, found := c.get(name, now); !found || len(data) != entry {
			t.Errorf("%s: found %v, %d bytes", name, found, len(data))
		}
	}
	if c.size > c.limit {
		t.Errorf("size %d above the limit %d", c.size, c.limit)
	}
	// What is larger than the whole cache is not kept, and pushes nothing out.
	c.put("huge", make([]byte, c.limit), now)
	if _, found := c.get("huge", now); found {
		t.Error("an entry larger than the cache was kept")
	}
	if _, found := c.get("a", now); !found {
		t.Error("an entry too large to keep pushed others out")
	}
	// Putting a name again replaces it and counts it once.
	size := c.size
	c.put("a", bytes.Repeat([]byte("A"), entry), now)
	if data, _ := c.get("a", now); data[0] != 'A' || c.size != size {
		t.Errorf("replacing: first byte %q, size %d, want %d", data[0], c.size, size)
	}
}

func TestTheCacheForgetsAMissAfterItsTime(t *testing.T) {
	now := time.Date(2026, 12, 9, 10, 0, 0, 0, time.UTC)
	c := newCache(1<<20, 30*time.Second)
	c.put("gone", nil, now)
	if data, found := c.get("gone", now.Add(29*time.Second)); !found || data != nil {
		t.Errorf("within its time: found %v, data %v", found, data)
	}
	if _, found := c.get("gone", now.Add(30*time.Second)); found {
		t.Error("the miss is still kept after its time")
	}
	if c.size != 0 || len(c.entries) != 0 || c.order.Len() != 0 {
		t.Errorf("a forgotten miss left %d bytes, %d entries", c.size, len(c.entries))
	}
	// A name counts with its length: made-up names are as long as a client likes.
	long := strings.Repeat("x", 100)
	c.put(long, nil, now)
	if c.size != len(long)+missCost {
		t.Errorf("a miss of %d characters counts %d bytes, want %d", len(long), c.size, len(long)+missCost)
	}
	// A file the store has stays, however old.
	c.put("there", []byte{}, now)
	if data, found := c.get("there", now.Add(24*time.Hour)); !found || data == nil {
		t.Error("an empty file was taken for a miss or forgotten")
	}
}
