package chat

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestTheNamesOfImportedChannels(t *testing.T) {
	long := strings.Repeat("x", MaxChannelNameLength-len("o-slack"))
	for name, c := range map[string]struct {
		used, wanted, want []string
	}{
		"free":                  {nil, []string{"ideas", "general"}, []string{"ideas", "general"}},
		"taken":                 {[]string{"general"}, []string{"general"}, []string{"general-slack"}},
		"taken with the ending": {[]string{"general", "general-slack"}, []string{"general"}, []string{"general-slack-2"}},
		"twice":                 {nil, []string{"a", "a", "a"}, []string{"a", "a-slack", "a-slack-2"}},
		"long and almost the same": {
			[]string{long + "one", long + "two"}, []string{long + "one", long + "two", long + "one"}, []string{long + "o-slack", long + "t-slack", long[:len(long)-1] + "-slack-2"},
		},
		"the ending is a name too": {nil, []string{"a", "a", "a-slack"}, []string{"a", "a-slack-2", "a-slack"}},
	} {
		used := map[string]bool{}
		for _, one := range c.used {
			used[one] = true
		}
		if got := freeNames(c.wanted, used); !slices.Equal(got, c.want) {
			t.Errorf("%s: %q, want %q", name, got, c.want)
		}
	}
}

// Names that Slack tells apart and Nacho does not can be the same by the hundreds, and the longest leave no room for an
// ending.
func TestManyChannelsOfOneName(t *testing.T) {
	const many = 10_000
	longest := strings.Repeat("ж", MaxChannelNameLength)
	wanted := make([]string, 0, 3*many)
	for i := range many {
		wanted = append(wanted, "slack", longest[:len(longest)-2*(i%5)], strings.Repeat("x", MaxChannelNameLength-5)+fmt.Sprintf("%05d", i%(many/2)))
	}
	seen := map[string]bool{}
	for i, name := range freeNames(wanted, map[string]bool{"slack": true}) {
		if !validChannelName(name) || utf8.RuneCountInString(name) > MaxChannelNameLength {
			t.Fatalf("channel %d gets the name %q", i, name)
		}
		if seen[name] {
			t.Fatalf("channel %d gets the name %q again", i, name)
		}
		seen[name] = true
	}
	if !seen[fmt.Sprintf("slack-slack-%d", many)] {
		t.Error("the endings are not counted up")
	}
}
