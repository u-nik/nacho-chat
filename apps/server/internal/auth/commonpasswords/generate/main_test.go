package main

import (
	"encoding/binary"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth/commonpasswords"
)

// The most common passwords that are long enough, each once whatever its case, in the order the search needs.
func TestTheListHoldsTheMostCommonLongPasswordsOnce(t *testing.T) {
	var published strings.Builder
	published.WriteString("123456\nPassword-First\r\npassword-first\nkürzer\n")
	for i := range commonpasswords.Entries {
		fmt.Fprintf(&published, "password-%06d\n", i)
	}
	list, err := encode(published.String())
	if err != nil {
		t.Fatal(err)
	}
	keys := make([]uint64, 0, commonpasswords.Entries)
	for entry := range slices.Chunk(list, commonpasswords.KeySize) {
		keys = append(keys, binary.BigEndian.Uint64(entry))
	}
	if len(keys) != commonpasswords.Entries || !slices.IsSorted(keys) || len(slices.Compact(slices.Clone(keys))) != len(keys) {
		t.Fatalf("%d keys, sorted %v", len(keys), slices.IsSorted(keys))
	}
	last := fmt.Sprintf("password-%06d", commonpasswords.Entries-1)
	for password, want := range map[string]bool{"PASSWORD-FIRST": true, "password-000000": true, "123456": false, "kürzer": false, last: false} {
		if _, found := slices.BinarySearch(keys, commonpasswords.Key(password)); found != want {
			t.Errorf("%q on the list: %v, want %v", password, found, want)
		}
	}
	if _, err := encode("password-first\n"); err == nil {
		t.Error("a list that is too short was taken")
	}
}
