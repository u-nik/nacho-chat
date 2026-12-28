package openapi

import (
	"bytes"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
)

// RoleIDUpdate is `roleId` in MemberUpdate as it arrived: missing changes nothing, an ID names the role. `null` is neither:
// a pointer would take it for missing, and a request that asks for something would be answered as if it had been done.
type RoleIDUpdate []byte

// Given reports whether the request names the field at all, whatever it holds.
func (u RoleIDUpdate) Given() bool {
	return len(u) > 0
}

// RoleID returns the role the request names, an error if it holds anything else. Only for an update that is given.
func (u RoleIDUpdate) RoleID() (uuid.UUID, error) {
	if bytes.Equal(bytes.TrimSpace(u), null) {
		return uuid.Nil, errors.New("openapi.RoleIDUpdate: null names no role")
	}
	var id uuid.UUID
	err := json.Unmarshal(u, &id)
	return id, err
}

func (u *RoleIDUpdate) UnmarshalJSON(data []byte) error {
	if u == nil {
		return errors.New("openapi.RoleIDUpdate: UnmarshalJSON on a nil pointer")
	}
	*u = append((*u)[:0], data...)
	return nil
}

func (u RoleIDUpdate) MarshalJSON() ([]byte, error) {
	if len(u) == 0 {
		return null, nil
	}
	return u, nil
}
