package web

import (
	"container/list"
	"sync"
	"time"
)

// missCost is what a name the object store does not have counts against the bound of the cache: the name and
// what the cache keeps beside it.
const missCost = 256

// cache keeps what the object store answered for files of other builds, bounded by bytes: the content of a
// file it has, and for a while that it lacks one. The entry used least recently goes first.
type cache struct {
	mu      sync.Mutex
	limit   int
	size    int
	missTTL time.Duration
	order   *list.List
	entries map[string]*list.Element
}

type cacheEntry struct {
	name string
	// data is nil for a file the object store lacks.
	data []byte
	// expires is when a miss is asked again; a file the store has stays until it is pushed out.
	expires time.Time
}

func newCache(limit int, missTTL time.Duration) *cache {
	return &cache{limit: limit, missTTL: missTTL, order: list.New(), entries: map[string]*list.Element{}}
}

func (e *cacheEntry) cost() int {
	if e.data == nil {
		return missCost
	}
	return len(e.data) + missCost
}

// get returns what the cache knows of the file at now: its content, or nil with found true for a file the
// object store lacks.
func (c *cache) get(name string, now time.Time) (data []byte, found bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	element, ok := c.entries[name]
	if !ok {
		return nil, false
	}
	entry := element.Value.(*cacheEntry)
	if entry.data == nil && !now.Before(entry.expires) {
		c.remove(element)
		return nil, false
	}
	c.order.MoveToFront(element)
	return entry.data, true
}

// put keeps the content of a file; data nil keeps that the object store lacks it, until missTTL has passed.
// Content larger than the whole cache is not kept.
func (c *cache) put(name string, data []byte, now time.Time) {
	entry := &cacheEntry{name: name, data: data}
	if data == nil {
		entry.expires = now.Add(c.missTTL)
	}
	if entry.cost() > c.limit {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if element, ok := c.entries[name]; ok {
		c.remove(element)
	}
	c.entries[name] = c.order.PushFront(entry)
	c.size += entry.cost()
	for c.size > c.limit {
		c.remove(c.order.Back())
	}
}

func (c *cache) remove(element *list.Element) {
	entry := c.order.Remove(element).(*cacheEntry)
	delete(c.entries, entry.name)
	c.size -= entry.cost()
}
