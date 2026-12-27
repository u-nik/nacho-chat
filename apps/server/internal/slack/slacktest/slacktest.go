// Package slacktest has an export of a Slack workspace for the tests: a small one, made up by hand, with something of
// everything an import has to deal with (docs/specification.md 3.34). Nobody in it exists.
package slacktest

import (
	"archive/zip"
	"bytes"
	"embed"
	"io/fs"
	"maps"
	"slices"
	"strings"
	"testing"
)

//go:embed export
var export embed.FS

// Files returns the files of the export by their names in the archive. A test may change them before it packs them.
func Files(t testing.TB) map[string]string {
	t.Helper()
	files := map[string]string{}
	err := fs.WalkDir(export, "export", func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		content, err := export.ReadFile(path)
		files[strings.TrimPrefix(path, "export/")] = string(content)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return files
}

// Pack packs files into an archive.
func Pack(t testing.TB, files map[string]string) []byte {
	t.Helper()
	var packed bytes.Buffer
	writer := zip.NewWriter(&packed)
	for _, name := range slices.Sorted(maps.Keys(files)) {
		file, err := writer.Create(name)
		if err == nil {
			_, err = file.Write([]byte(files[name]))
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return packed.Bytes()
}
