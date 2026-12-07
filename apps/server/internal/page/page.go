// Package page holds what every list of the API shares: the limit of a page and the cursor that leads to
// the next one. A cursor is the position after the last entry of a page, opaque to clients; lists never
// page by offset, so entries that appear or vanish in between neither repeat nor hide others.
package page

import (
	"encoding/base64"
	"encoding/json"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
)

const (
	DefaultLimit = 50
	MaxLimit     = 100
	// MaxCursorLength is the longest cursor a list takes; the API description says the same. A cursor
	// carries the sort key of the last entry: with the longest name, all of it characters that JSON
	// escapes, it comes to a little over 700.
	MaxCursorLength = 1000
)

// Limit returns how many entries a page holds. The generated router has already refused a value that is
// no number; the range is checked here.
func Limit(requested *int) (int, error) {
	if requested == nil {
		return DefaultLimit, nil
	}
	if *requested < 1 || *requested > MaxLimit {
		return 0, apierror.InvalidFields([]apierror.FieldError{{Field: "limit", Code: apierror.FieldInvalid}})
	}
	return *requested, nil
}

// InvalidCursor answers a cursor that no list has handed out.
func InvalidCursor() error {
	return apierror.InvalidFields([]apierror.FieldError{{Field: "cursor", Code: apierror.FieldInvalid}})
}

// Decode reads the cursor of a request into position. Without a cursor position stays as the caller set
// it, which is the start of the list.
func Decode(cursor *string, position any) error {
	if cursor == nil || *cursor == "" {
		return nil
	}
	if len(*cursor) > MaxCursorLength {
		return InvalidCursor()
	}
	raw, err := base64.RawURLEncoding.DecodeString(*cursor)
	if err != nil {
		return InvalidCursor()
	}
	if err := json.Unmarshal(raw, position); err != nil {
		return InvalidCursor()
	}
	return nil
}

// Encode returns the cursor for the page after position.
func Encode(position any) (*string, error) {
	raw, err := json.Marshal(position)
	if err != nil {
		return nil, err
	}
	cursor := base64.RawURLEncoding.EncodeToString(raw)
	return &cursor, nil
}

// Next cuts rows, fetched with one more than limit, down to a page. It returns the page and whether more
// follow; the cursor then comes from the last entry of the page.
func Next[T any](rows []T, limit int) ([]T, bool) {
	if len(rows) > limit {
		return rows[:limit], true
	}
	return rows, false
}
