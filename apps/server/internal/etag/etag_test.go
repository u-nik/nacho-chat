package etag_test

import (
	"errors"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
)

func TestVersionReadsWhatOfWrote(t *testing.T) {
	for _, version := range []int32{1, 2, 41, 2147483647} {
		header := etag.Of(version)
		got, err := etag.Version(&header)
		if err != nil || got != version {
			t.Errorf("Version(%s) = %d, %v; want %d", header, got, err, version)
		}
	}
}

func TestVersionRefusesWhatMatchesNothing(t *testing.T) {
	cases := map[string]apierror.Code{
		"":             apierror.CodePreconditionRequired,
		"  ":           apierror.CodePreconditionRequired,
		"*":            apierror.CodePreconditionFailed,
		"3":            apierror.CodePreconditionFailed,
		`W/"3"`:        apierror.CodePreconditionFailed,
		`"3", "4"`:     apierror.CodePreconditionFailed,
		`"0"`:          apierror.CodePreconditionFailed,
		`"-1"`:         apierror.CodePreconditionFailed,
		`"03"`:         apierror.CodePreconditionFailed,
		`"+3"`:         apierror.CodePreconditionFailed,
		`"abc"`:        apierror.CodePreconditionFailed,
		`""`:           apierror.CodePreconditionFailed,
		`"2147483648"`: apierror.CodePreconditionFailed,
	}
	for header, want := range cases {
		_, err := etag.Version(&header)
		var apiErr *apierror.Error
		if !errors.As(err, &apiErr) || apiErr.Code != want {
			t.Errorf("Version(%q) = %v, want %s", header, err, want)
		}
	}
	var apiErr *apierror.Error
	if _, err := etag.Version(nil); !errors.As(err, &apiErr) || apiErr.Code != apierror.CodePreconditionRequired {
		t.Errorf("Version(nil) = %v, want %s", err, apierror.CodePreconditionRequired)
	}
}
