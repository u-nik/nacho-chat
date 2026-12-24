package ratelimit

import (
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus/testutil"
)

// A class without a rule is not limited, and a refusal is counted for its class only.
func TestTheSetBrakesEachClassByItsRuleAndCountsRefusals(t *testing.T) {
	c := &clock{at: time.Unix(1_000_000, 0)}
	set := NewSet(Rules{Messages: {Burst: 1, Every: time.Hour}, Search: {Burst: 1, Every: time.Hour}}, c.now)
	if n := testutil.CollectAndCount(set, "nacho_rate_limited_total"); n != 2 {
		t.Fatalf("%d series before the first refusal, want one per class", n)
	}
	for range 3 {
		if ok, _ := set.Allow(Pictures, "ada"); !ok {
			t.Fatal("a class without a rule is limited")
		}
	}
	set.Allow(Messages, "ada")
	ok, wait := set.Allow(Messages, "ada")
	if ok || wait != time.Hour {
		t.Fatalf("second message: allowed %v, wait %v; want refused for an hour", ok, wait)
	}
	if ok, _ := set.Allow(Search, "ada"); !ok {
		t.Fatal("the messages used the bucket of the search")
	}
	if got := testutil.ToFloat64(set.refused.WithLabelValues(string(Messages))); got != 1 {
		t.Errorf("%v refusals counted for messages, want 1", got)
	}
	if got := testutil.ToFloat64(set.refused.WithLabelValues(string(Search))); got != 0 {
		t.Errorf("%v refusals counted for the search, want 0", got)
	}
}

// Scaling multiplies the burst and the pace; a factor of 1 or less leaves the rules as they are.
func TestScaledRulesAllowFactorTimesAsMuch(t *testing.T) {
	rules := Rules{Messages: {Burst: 30, Every: time.Second}}
	if got := rules.Scaled(20)[Messages]; got != (Rule{Burst: 600, Every: 50 * time.Millisecond}) {
		t.Errorf("scaled by 20: %+v", got)
	}
	for _, factor := range []int{1, 0} {
		if got := rules.Scaled(factor)[Messages]; got != rules[Messages] {
			t.Errorf("scaled by %d: %+v", factor, got)
		}
	}
}

// Every class has a rule by default, and the pages after the first of the member list allow more than the
// list itself: whoever reads a space of 10 000 members to the end may do so again when it changes.
func TestEveryClassHasARule(t *testing.T) {
	defaults := Defaults()
	for _, class := range []Class{Messages, Commands, Search, Reactions, Members, MemberPages, Pictures, Notifications, SignInFailures} {
		rule, ok := defaults[class]
		if !ok || rule.Burst < 1 || rule.Every <= 0 {
			t.Errorf("%s: %+v", class, rule)
		}
	}
	if pages := defaults[MemberPages]; pages.Burst < 2*10_000/100 {
		t.Errorf("member pages: a burst of %d does not read the largest space twice in pages of 100", pages.Burst)
	}
}

// A bot's token gets half the burst of a person, at least one, at the same pace, in buckets of its own: what
// a token spends costs no account anything (docs/specification.md 5.7).
func TestTokensGetHalfTheBurstInBucketsOfTheirOwn(t *testing.T) {
	c := &clock{at: time.Unix(1_000_000, 0)}
	set := NewSet(Rules{Messages: {Burst: 4, Every: time.Minute}, Exports: {Burst: 1, Every: time.Hour}}, c.now)
	for i := range 2 {
		if ok, _ := set.AllowToken(Messages, "token"); !ok {
			t.Fatalf("message %d of the token refused within half the burst", i+1)
		}
	}
	ok, wait := set.AllowToken(Messages, "token")
	if ok || wait != time.Minute {
		t.Fatalf("third message of the token: allowed %v, wait %v; want refused for a minute", ok, wait)
	}
	for i := range 4 {
		if ok, _ := set.Allow(Messages, "token"); !ok {
			t.Fatalf("message %d of an account with the same key refused: the token used its bucket", i+1)
		}
	}
	if ok, _ := set.AllowToken(Exports, "token"); !ok {
		t.Fatal("a burst of one leaves a token nothing")
	}
	if got := testutil.ToFloat64(set.refused.WithLabelValues(string(Messages))); got != 1 {
		t.Errorf("%v refusals counted for messages, want 1", got)
	}
	c.at = c.at.Add(time.Minute)
	if ok, _ := set.AllowToken(Messages, "token"); !ok {
		t.Error("the bucket of the token did not refill at the pace of the rule")
	}
}
