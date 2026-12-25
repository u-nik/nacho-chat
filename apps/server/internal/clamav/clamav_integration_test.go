//go:build integration

package clamav

import (
	"bytes"
	"context"
	"strings"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

// Against the clamd of the test run, with the settings of the chart (.infra/files/clamd.conf).
func TestClamdJudgesWhatItCanAndSaysWhatItCannot(t *testing.T) {
	t.Parallel()
	client := New(testenv.ClamdAddress(t))
	for _, c := range []struct {
		name    string
		content []byte
		verdict Verdict
		found   string
	}{
		{"plain text", []byte("Hallo, das ist eine harmlose Datei."), Clean, ""},
		{"the test file", []byte(eicar), Infected, "Eicar-Test-Signature"},
		{"the test file in an archive", zipped(t, false, map[string]string{"eicar.com": eicar}), Infected, "Eicar-Test-Signature"},
		{"an encrypted archive", zipped(t, true, map[string]string{"notes.txt": strings.Repeat("geheim ", 100)}), Unscannable, "Heuristics.Encrypted.Zip"},
		// The largest file there may be: clamd takes all of it.
		{"100 MiB", bytes.Repeat([]byte{0}, 100<<20), Clean, ""},
	} {
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		result, err := client.Scan(ctx, bytes.NewReader(c.content))
		cancel()
		if err != nil {
			t.Errorf("%s: %v", c.name, err)
			continue
		}
		if result.Verdict != c.verdict || !strings.HasPrefix(result.Name, c.found) {
			t.Errorf("%s: %v %q, want %v %q", c.name, result.Verdict, result.Name, c.verdict, c.found)
		}
	}
}
