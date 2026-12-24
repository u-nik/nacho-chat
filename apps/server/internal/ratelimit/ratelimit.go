// Package ratelimit brakes frequent actions of one account, or failures of one IP address before there is an account,
// with counters in the memory of one pod
// (docs/specification.md 5.7). It is deliberately inexact: with n pods, up to n times as much can get
// through. As a brake against abuse that is enough, and it needs no store of its own.
package ratelimit

import (
	"math"
	"sync"
	"time"
)

// Rule is a bucket of tokens: Burst actions may come at once, and one more is earned every Every.
type Rule struct {
	Burst int
	Every time.Duration
}

// sweepEvery is how often a limiter forgets the buckets that are full again. A full bucket says nothing a
// new one would not.
const sweepEvery = time.Minute

// Limiter keeps one bucket per key, usually an account.
type Limiter struct {
	rule Rule
	now  func() time.Time

	mu        sync.Mutex
	buckets   map[string]bucket
	lastSweep time.Time
}

type bucket struct {
	tokens float64
	at     time.Time
}

// New returns a limiter for rule. now is the clock; nil means time.Now.
func New(rule Rule, now func() time.Time) *Limiter {
	if now == nil {
		now = time.Now
	}
	return &Limiter{rule: rule, now: now, buckets: map[string]bucket{}, lastSweep: now()}
}

// Allow takes one action for key. When the bucket is empty, it takes nothing and says how long until the
// next action would be allowed.
func (l *Limiter) Allow(key string) (bool, time.Duration) {
	now := l.now()
	l.mu.Lock()
	defer l.mu.Unlock()
	if now.Sub(l.lastSweep) >= sweepEvery {
		l.sweep(now)
	}
	b, ok := l.buckets[key]
	if !ok {
		b = bucket{tokens: float64(l.rule.Burst), at: now}
	} else {
		b = l.refill(b, now)
	}
	if b.tokens < 1 {
		l.buckets[key] = b
		wait := time.Duration(math.Ceil((1 - b.tokens) * float64(l.rule.Every)))
		return false, wait
	}
	b.tokens--
	l.buckets[key] = b
	return true, 0
}

// Return gives back an action that Allow took for key, one that turned out not to count: whatever counts only in the
// end takes its action first, so that many at once cannot outrun the bucket.
func (l *Limiter) Return(key string) {
	now := l.now()
	l.mu.Lock()
	defer l.mu.Unlock()
	b, ok := l.buckets[key]
	if !ok {
		// Swept, and so full.
		return
	}
	b = l.refill(b, now)
	b.tokens = math.Min(float64(l.rule.Burst), b.tokens+1)
	l.buckets[key] = b
}

// refill adds what was earned since the bucket was last looked at, up to Burst.
func (l *Limiter) refill(b bucket, now time.Time) bucket {
	elapsed := now.Sub(b.at)
	if elapsed > 0 {
		b.tokens = math.Min(float64(l.rule.Burst), b.tokens+float64(elapsed)/float64(l.rule.Every))
		b.at = now
	}
	return b
}

func (l *Limiter) sweep(now time.Time) {
	for key, b := range l.buckets {
		if l.refill(b, now).tokens >= float64(l.rule.Burst) {
			delete(l.buckets, key)
		}
	}
	l.lastSweep = now
}

// Len is how many buckets the limiter holds: the keys that acted recently.
func (l *Limiter) Len() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.buckets)
}
