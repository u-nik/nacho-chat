package openapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"time"
)

// MomentUpdate is a moment in an update as it arrived, such as `pausedUntil` in AccountUpdate: missing changes
// nothing, `null` takes the moment away, a time sets it. As with ColorsUpdate, a pointer could not tell the first two
// apart.
type MomentUpdate []byte

// SetMoment is the update that sets a moment.
func SetMoment(at time.Time) MomentUpdate {
	encoded, err := json.Marshal(at)
	if err != nil {
		// A time encodes unless its year has more than four digits, which no caller's has.
		panic(err)
	}
	return encoded
}

// ClearMoment is the update that takes a moment away.
func ClearMoment() MomentUpdate {
	return MomentUpdate(null)
}

// Given reports whether the request names the moment at all.
func (u MomentUpdate) Given() bool {
	return len(u) > 0
}

// Moment returns what the request asks for: nil to take the moment away. Only for an update that is given.
func (u MomentUpdate) Moment() (*time.Time, error) {
	if bytes.Equal(bytes.TrimSpace(u), null) {
		return nil, nil
	}
	var at time.Time
	if err := json.Unmarshal(u, &at); err != nil {
		return nil, err
	}
	return &at, nil
}

func (u *MomentUpdate) UnmarshalJSON(data []byte) error {
	if u == nil {
		return errors.New("openapi.MomentUpdate: UnmarshalJSON on a nil pointer")
	}
	*u = append((*u)[:0], data...)
	return nil
}

func (u MomentUpdate) MarshalJSON() ([]byte, error) {
	if len(u) == 0 {
		return null, nil
	}
	return u, nil
}
