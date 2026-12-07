package spaces

import (
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// A cursor carries the name the list is sorted by: of the space, or of the member, which is the name of
// the account unless the member chose another. The longest name, made of characters that JSON writes as
// six, must still give a cursor the lists take back.
func TestTheCursorOfTheLongestNameFits(t *testing.T) {
	name := strings.Repeat("<", validate.MaxNameLength)
	id := uuid.Max
	for kind, position := range map[string]any{
		"space":  spaceCursor{Deleted: false, Name: name, ID: id},
		"member": memberCursor{Name: name, ID: id},
	} {
		cursor, err := page.Encode(position)
		if err != nil {
			t.Fatalf("%s: %v", kind, err)
		}
		if len(*cursor) > page.MaxCursorLength {
			t.Errorf("%s: the cursor of the longest name has %d characters, lists take %d", kind, len(*cursor), page.MaxCursorLength)
		}
	}
}
