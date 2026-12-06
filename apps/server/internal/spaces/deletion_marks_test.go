package spaces

import (
	"testing"
	"time"

	"github.com/google/uuid"
)

// A mark names the day in UTC, so that every pod reads the same day from it; any other key is no mark.
func TestAMarkNamesDayAndAccountAndNothingElseIsOne(t *testing.T) {
	accountID := uuid.MustParse("01938a5e-0000-7000-8000-000000000001")
	began := time.Date(2026, 12, 6, 0, 30, 0, 0, time.FixedZone("CET", 3600))
	key := DeletionMark(accountID, began)
	if key != "deleted-accounts/2026-12-05/01938a5e-0000-7000-8000-000000000001" {
		t.Fatalf("DeletionMark = %q", key)
	}
	day, id, ok := parseDeletionMark(key)
	if !ok || id != accountID || !day.Equal(time.Date(2026, 12, 5, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("parseDeletionMark(%q) = %v, %v, %v", key, day, id, ok)
	}
	for _, other := range []string{
		"spaces/01938a5e-0000-7000-8000-000000000001/a",
		"deleted-accounts/2026-12-05",
		"deleted-accounts/05.12.2026/01938a5e-0000-7000-8000-000000000001",
		"deleted-accounts/2026-12-05/someone",
	} {
		if _, _, ok := parseDeletionMark(other); ok {
			t.Errorf("parseDeletionMark(%q) took it for a mark", other)
		}
	}
}
