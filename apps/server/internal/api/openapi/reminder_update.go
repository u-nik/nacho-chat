package openapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"time"
)

// ReminderUpdate is `remindAt` in SavedMessageUpdate as it arrived: missing changes nothing, `null` takes the reminder
// away, a time sets it. Like ColorsUpdate, it keeps the first two apart.
type ReminderUpdate []byte

// SetReminder is the update that reminds the member at a time.
func SetReminder(at time.Time) ReminderUpdate {
	encoded, err := json.Marshal(at)
	if err != nil {
		// Only a year beyond 9999 does not encode.
		panic(err)
	}
	return encoded
}

// ClearReminder is the update that takes a reminder away.
func ClearReminder() ReminderUpdate {
	return ReminderUpdate(null)
}

// Given reports whether the request names a reminder at all.
func (u ReminderUpdate) Given() bool {
	return len(u) > 0
}

// Time returns what the request asks for: nil for no reminder. Only for an update that is given.
func (u ReminderUpdate) Time() (*time.Time, error) {
	if bytes.Equal(bytes.TrimSpace(u), null) {
		return nil, nil
	}
	var at time.Time
	if err := json.Unmarshal(u, &at); err != nil {
		return nil, err
	}
	return &at, nil
}

func (u *ReminderUpdate) UnmarshalJSON(data []byte) error {
	if u == nil {
		return errors.New("openapi.ReminderUpdate: UnmarshalJSON on a nil pointer")
	}
	*u = append((*u)[:0], data...)
	return nil
}

func (u ReminderUpdate) MarshalJSON() ([]byte, error) {
	if len(u) == 0 {
		return null, nil
	}
	return u, nil
}
