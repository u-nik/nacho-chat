package chat

import (
	"testing"

	"github.com/google/uuid"
)

// The place of a ranked list names the newest message that was ranked, and the search looks for what comes before an ID:
// the next one behind it.
func TestTheIDBehindAnotherOne(t *testing.T) {
	for id, want := range map[string]string{
		"0198c0de-0000-7000-8000-000000000001": "0198c0de-0000-7000-8000-000000000002",
		"0198c0de-0000-7000-8000-0000000000ff": "0198c0de-0000-7000-8000-000000000100",
		"0198c0de-0000-7000-8000-ffffffffffff": "0198c0de-0000-7000-8001-000000000000",
	} {
		if got := following(uuid.MustParse(id)); got != uuid.MustParse(want) {
			t.Errorf("behind %s comes %s, want %s", id, got, want)
		}
	}
}
