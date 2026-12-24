package ratelimit

import (
	"testing"
	"time"
)

type clock struct{ at time.Time }

func (c *clock) now() time.Time { return c.at }

func (c *clock) advance(d time.Duration) { c.at = c.at.Add(d) }

func TestABurstGoesThroughAndThenOneActionPerInterval(t *testing.T) {
	c := &clock{at: time.Unix(1_000_000, 0)}
	limiter := New(Rule{Burst: 3, Every: time.Second}, c.now)
	for i := range 3 {
		if ok, _ := limiter.Allow("ada"); !ok {
			t.Fatalf("action %d of the burst refused", i+1)
		}
	}
	ok, wait := limiter.Allow("ada")
	if ok || wait != time.Second {
		t.Fatalf("after the burst: allowed %v, wait %v; want refused for a second", ok, wait)
	}
	c.advance(400 * time.Millisecond)
	if ok, wait := limiter.Allow("ada"); ok || wait != 600*time.Millisecond {
		t.Fatalf("before the interval: allowed %v, wait %v; want refused for 600ms", ok, wait)
	}
	c.advance(600 * time.Millisecond)
	if ok, _ := limiter.Allow("ada"); !ok {
		t.Fatal("after the interval the next action is refused")
	}
	if ok, _ := limiter.Allow("ada"); ok {
		t.Fatal("one interval earned two actions")
	}
}

func TestEveryKeyHasItsOwnBucket(t *testing.T) {
	c := &clock{at: time.Unix(1_000_000, 0)}
	limiter := New(Rule{Burst: 1, Every: time.Minute}, c.now)
	if ok, _ := limiter.Allow("ada"); !ok {
		t.Fatal("ada refused")
	}
	if ok, _ := limiter.Allow("ada"); ok {
		t.Fatal("ada allowed twice")
	}
	if ok, _ := limiter.Allow("mia"); !ok {
		t.Fatal("mia pays for ada")
	}
}

// A pause fills the bucket up to the burst, not beyond: who waited an hour does not get an hour of actions.
func TestAPauseEarnsNoMoreThanTheBurst(t *testing.T) {
	c := &clock{at: time.Unix(1_000_000, 0)}
	limiter := New(Rule{Burst: 2, Every: time.Second}, c.now)
	limiter.Allow("ada")
	c.advance(time.Hour)
	for i := range 2 {
		if ok, _ := limiter.Allow("ada"); !ok {
			t.Fatalf("action %d after the pause refused", i+1)
		}
	}
	if ok, _ := limiter.Allow("ada"); ok {
		t.Fatal("the pause earned more than the burst")
	}
}

// Refused attempts cost nothing: who keeps knocking gets in as soon as the interval has passed.
func TestARefusedActionCostsNothing(t *testing.T) {
	c := &clock{at: time.Unix(1_000_000, 0)}
	limiter := New(Rule{Burst: 1, Every: time.Second}, c.now)
	limiter.Allow("ada")
	for range 10 {
		c.advance(50 * time.Millisecond)
		limiter.Allow("ada")
	}
	c.advance(500 * time.Millisecond)
	if ok, _ := limiter.Allow("ada"); !ok {
		t.Fatal("the refused attempts used up what the interval earned")
	}
}

// The limiter forgets whoever has been quiet long enough for a full bucket, so its memory follows the
// accounts that act, not all that ever did. Whoever still waits for a token is kept.
func TestQuietKeysAreForgotten(t *testing.T) {
	c := &clock{at: time.Unix(1_000_000, 0)}
	limiter := New(Rule{Burst: 2, Every: time.Hour}, c.now)
	limiter.Allow("ada")
	c.advance(sweepEvery)
	limiter.Allow("eve")
	if n := limiter.Len(); n != 2 {
		t.Fatalf("%d buckets after the first sweep, want ada's, still short of a token, and eve's", n)
	}
	c.advance(2 * time.Hour)
	limiter.Allow("mia")
	if n := limiter.Len(); n != 1 {
		t.Fatalf("%d buckets after the second sweep, want only mia's", n)
	}
}

// An action given back leaves the bucket as if it had not been: only what counts in the end empties it, and never more
// than the burst comes back.
func TestAnActionGivenBackDoesNotCount(t *testing.T) {
	c := &clock{at: time.Unix(1_000_000, 0)}
	limiter := New(Rule{Burst: 2, Every: time.Hour}, c.now)
	for i := range 5 {
		if ok, _ := limiter.Allow("office"); !ok {
			t.Fatalf("action %d refused though the ones before were given back", i+1)
		}
		limiter.Return("office")
	}
	limiter.Return("office")
	limiter.Return("nobody")
	if limiter.Len() != 1 {
		t.Errorf("%d buckets, want one: giving back makes none", limiter.Len())
	}
	limiter.Allow("office")
	limiter.Allow("office")
	if ok, _ := limiter.Allow("office"); ok {
		t.Error("giving back filled the bucket beyond its burst")
	}
	// While two are under way, a third waits for one of them: many at once do not outrun the bucket.
	limiter.Return("office")
	if ok, _ := limiter.Allow("office"); !ok {
		t.Error("the action given back is not there for the next one")
	}
}
