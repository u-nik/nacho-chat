// Package etag turns the version counter of a record into the ETag of its representation and back. A
// form that saves a whole record sends the ETag it read as If-Match; the change only happens if that is
// still the current version (AGENTS.md, API-Konventionen).
package etag

import (
	"strconv"
	"strings"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
)

func Of(version int32) string {
	return `"` + strconv.FormatInt(int64(version), 10) + `"`
}

// Version reads the If-Match header of a request. Without the header the change is refused, and so is a
// value this package cannot have produced: it matches no version, and "*" would overwrite whatever is there.
func Version(ifMatch *string) (int32, error) {
	if ifMatch == nil || strings.TrimSpace(*ifMatch) == "" {
		return 0, apierror.PreconditionRequired()
	}
	value := strings.TrimSpace(*ifMatch)
	if len(value) < 3 || value[0] != '"' || value[len(value)-1] != '"' {
		return 0, apierror.PreconditionFailed()
	}
	version, err := strconv.ParseInt(value[1:len(value)-1], 10, 32)
	if err != nil || version < 1 || Of(int32(version)) != value {
		return 0, apierror.PreconditionFailed()
	}
	return int32(version), nil
}
