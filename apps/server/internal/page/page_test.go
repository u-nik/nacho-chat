package page_test

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
)

type position struct {
	Name string    `json:"n"`
	At   time.Time `json:"t"`
}

func invalidField(t *testing.T, err error) string {
	t.Helper()
	var apiErr *apierror.Error
	if !errors.As(err, &apiErr) || apiErr.Code != apierror.CodeInvalidRequest || len(apiErr.Fields) != 1 {
		t.Fatalf("error = %v, want invalid_request with one field", err)
	}
	return apiErr.Fields[0].Field
}

func TestLimit(t *testing.T) {
	if got, err := page.Limit(nil); err != nil || got != page.DefaultLimit {
		t.Errorf("Limit(nil) = %d, %v", got, err)
	}
	for _, valid := range []int{1, 50, page.MaxLimit} {
		if got, err := page.Limit(&valid); err != nil || got != valid {
			t.Errorf("Limit(%d) = %d, %v", valid, got, err)
		}
	}
	for _, invalid := range []int{0, -1, page.MaxLimit + 1} {
		_, err := page.Limit(&invalid)
		if field := invalidField(t, err); field != "limit" {
			t.Errorf("Limit(%d) blames %q", invalid, field)
		}
	}
}

func TestCursorLeadsBackToThePosition(t *testing.T) {
	want := position{Name: "ada", At: time.Date(2026, 12, 5, 10, 0, 0, 123456000, time.UTC)}
	cursor, err := page.Encode(want)
	if err != nil {
		t.Fatal(err)
	}
	var got position
	if err := page.Decode(cursor, &got); err != nil || got.Name != want.Name || !got.At.Equal(want.At) {
		t.Errorf("Decode = %+v, %v; want %+v", got, err, want)
	}
}

func TestNoCursorKeepsTheStart(t *testing.T) {
	start := position{Name: "start"}
	empty := ""
	for _, cursor := range []*string{nil, &empty} {
		got := start
		if err := page.Decode(cursor, &got); err != nil || got != start {
			t.Errorf("Decode = %+v, %v; want the start untouched", got, err)
		}
	}
}

func TestAForeignCursorIsRefused(t *testing.T) {
	// The last one would be a cursor, were it not longer than any the server hands out.
	long, err := page.Encode(position{Name: strings.Repeat("a", page.MaxCursorLength)})
	if err != nil {
		t.Fatal(err)
	}
	for _, cursor := range []string{"not base64!", "bm90IGpzb24", "WzEsMl0", *long} {
		var got position
		if field := invalidField(t, page.Decode(&cursor, &got)); field != "cursor" {
			t.Errorf("Decode(%q) blames %q", cursor, field)
		}
	}
}

// The limit is the one of the description, which counts it in: a cursor of exactly that length is read.
func TestTheLongestCursorIsStillRead(t *testing.T) {
	// Four characters of cursor for three of JSON, eight of which stand around the name.
	name := strings.Repeat("a", page.MaxCursorLength/4*3-8)
	cursor, err := page.Encode(struct {
		Name string `json:"n"`
	}{name})
	if err != nil {
		t.Fatal(err)
	}
	if len(*cursor) != page.MaxCursorLength {
		t.Fatalf("the cursor has %d characters, the test needs one of %d", len(*cursor), page.MaxCursorLength)
	}
	var got position
	if err := page.Decode(cursor, &got); err != nil || got.Name != name {
		t.Errorf("a cursor of %d characters: %v", len(*cursor), err)
	}
	// One more character, and base64 no longer gets a look at it.
	longer := *cursor + "A"
	if field := invalidField(t, page.Decode(&longer, &got)); field != "cursor" {
		t.Errorf("a cursor of %d characters blames %q", len(longer), field)
	}
}

func TestNext(t *testing.T) {
	if rows, more := page.Next([]int{1, 2, 3}, 2); len(rows) != 2 || !more {
		t.Errorf("three rows for a page of two: %v, more = %t", rows, more)
	}
	if rows, more := page.Next([]int{1, 2}, 2); len(rows) != 2 || more {
		t.Errorf("two rows for a page of two: %v, more = %t", rows, more)
	}
	if rows, more := page.Next([]int(nil), 2); len(rows) != 0 || more {
		t.Errorf("no rows: %v, more = %t", rows, more)
	}
}
