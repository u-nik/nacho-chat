package web

import (
	"container/list"
	"sync"
)

// entryCost is what an entry counts against the bound of the cache beside its name and content: what the cache
// keeps for it.
const entryCost = 256

// cache keeps the files of other builds that the object store answered with, bounded by bytes. The entry used
// least recently goes first.
type cache struct {
	mu      sync.Mutex
	limit   int
	size    int
	order   *list.List
	entries map[string]*list.Element
}

type cacheEntry struct {
	name string
	data []byte
}

func newCache(limit int) *cache {
	return &cache{limit: limit, order: list.New(), entries: map[string]*list.Element{}}
}

// cost is the memory an entry holds: of its content, all that was allocated for it, which may be more than the
// file is long.
func (e *cacheEntry) cost() int {
	return len(e.name) + cap(e.data) + entryCost
}

// get returns the content of a file the cache keeps.
func (c *cache) get(name string) (data []byte, found bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	element, ok := c.entries[name]
	if !ok {
		return nil, false
	}
	c.order.MoveToFront(element)
	return element.Value.(*cacheEntry).data, true
}

// put keeps the content of a file. Content larger than the whole cache is not kept.
func (c *cache) put(name string, data []byte) {
	entry := &cacheEntry{name: name, data: data}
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
