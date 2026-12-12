package chat

import (
	"slices"
	"testing"

	"github.com/google/uuid"
)

// A place counts as the list is without what moves; none, or one beyond the end, is last.
func TestTheChannelOfAGroupGoesToItsPlace(t *testing.T) {
	a, b, c, d := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	names := map[uuid.UUID]string{a: "a", b: "b", c: "c", d: "d"}
	at := func(n int) *int { return &n }
	for _, test := range []struct {
		name string
		ids  []uuid.UUID
		id   uuid.UUID
		at   *int
		want string
	}{
		{"into an empty group", nil, a, nil, "a"},
		{"new, without a place", []uuid.UUID{a, b}, c, nil, "abc"},
		{"new, at the front", []uuid.UUID{a, b}, c, at(0), "cab"},
		{"new, in between", []uuid.UUID{a, b}, c, at(1), "acb"},
		{"new, at the end", []uuid.UUID{a, b}, c, at(2), "abc"},
		{"new, beyond the end", []uuid.UUID{a, b}, c, at(9), "abc"},
		{"forward", []uuid.UUID{a, b, c, d}, d, at(1), "adbc"},
		{"back, counted without it", []uuid.UUID{a, b, c, d}, a, at(2), "bcad"},
		{"to the end", []uuid.UUID{a, b, c, d}, b, nil, "acdb"},
		{"where it is", []uuid.UUID{a, b, c}, b, at(1), "abc"},
		{"last where it is", []uuid.UUID{a, b, c}, c, nil, "abc"},
		{"a negative place is last", []uuid.UUID{a, b}, c, at(-1), "abc"},
	} {
		ids := slices.Clone(test.ids)
		got := ""
		for _, id := range placed(ids, test.id, test.at) {
			got += names[id]
		}
		if got != test.want {
			t.Errorf("%s: %s, want %s", test.name, got, test.want)
		}
		if !slices.Equal(ids, test.ids) {
			t.Errorf("%s: the list given changed", test.name)
		}
	}
}
