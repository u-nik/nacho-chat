package ops

import (
	"sync/atomic"
	"time"
)

// Seldom lets one call through per span of time: for a warning that every job or every scrape would
// repeat while a store or the database is down. The zero value lets the first call through.
type Seldom struct {
	last atomic.Int64
}

// Due reports whether the call at now may go through: the first one, and then one per span.
func (s *Seldom) Due(now time.Time, span time.Duration) bool {
	last := s.last.Load()
	return now.UnixNano()-last >= int64(span) && s.last.CompareAndSwap(last, now.UnixNano())
}
