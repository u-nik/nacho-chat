package openapi

import (
	"bytes"
	"encoding/json"
	"errors"
)

// ColorsUpdate is `colors` in MemberUpdate as it arrived: missing changes nothing, `null` takes the colors away,
// an object sets them. A pointer could not tell the first two apart; encoding/json hands `null` to UnmarshalJSON
// and leaves out an empty value when encoding, so the three survive a round trip.
type ColorsUpdate []byte

var null = []byte("null")

// SetColors is the update that gives a member these colors.
func SetColors(colors ThemeColors) ColorsUpdate {
	encoded, err := json.Marshal(colors)
	if err != nil {
		// ThemeColors holds four strings, which always encode.
		panic(err)
	}
	return encoded
}

// ClearColors is the update that takes a member's colors away.
func ClearColors() ColorsUpdate {
	return ColorsUpdate(null)
}

// Given reports whether the request names colors at all.
func (u ColorsUpdate) Given() bool {
	return len(u) > 0
}

// Colors returns what the request asks for: nil to take the colors away. Only for an update that is given.
func (u ColorsUpdate) Colors() (*ThemeColors, error) {
	if bytes.Equal(bytes.TrimSpace(u), null) {
		return nil, nil
	}
	var colors ThemeColors
	if err := json.Unmarshal(u, &colors); err != nil {
		return nil, err
	}
	return &colors, nil
}

func (u *ColorsUpdate) UnmarshalJSON(data []byte) error {
	if u == nil {
		return errors.New("openapi.ColorsUpdate: UnmarshalJSON on a nil pointer")
	}
	*u = append((*u)[:0], data...)
	return nil
}

func (u ColorsUpdate) MarshalJSON() ([]byte, error) {
	if len(u) == 0 {
		return null, nil
	}
	return u, nil
}
