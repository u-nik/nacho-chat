package main

import (
	"bytes"
	"context"
	"strings"
	"testing"
)

// `nacho account` takes one of its commands and an address, and says what it takes otherwise.
func TestAccountCommandsSayWhatTheyTake(t *testing.T) {
	for _, args := range [][]string{
		nil,
		{"create"},
		{"create", "a@example.com", "b@example.com"},
		{"delete", "a@example.com"},
	} {
		var out, errOut bytes.Buffer
		if code := runAccount(context.Background(), args, &out, &errOut); code != 2 {
			t.Errorf("%q: exit code %d, want 2", args, code)
		}
		if out.Len() != 0 || !strings.HasPrefix(errOut.String(), "usage: nacho account create") {
			t.Errorf("%q: out %q, errors %q", args, out.String(), errOut.String())
		}
	}
}

// Without the configuration of api, a command fails before it touches anything, and says why.
func TestAccountCommandsNeedTheConfigurationOfAPI(t *testing.T) {
	t.Setenv("NACHO_DB_HOST", "")
	var out, errOut bytes.Buffer
	if code := runAccount(context.Background(), []string{"end-sessions", "a@example.com"}, &out, &errOut); code != 1 {
		t.Errorf("exit code %d, want 1", code)
	}
	if out.Len() != 0 || errOut.Len() == 0 || strings.Contains(errOut.String(), "a@example.com") {
		t.Errorf("out %q, errors %q", out.String(), errOut.String())
	}
}
