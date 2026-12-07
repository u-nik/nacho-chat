package clamav

import (
	"archive/zip"
	"bytes"
	"testing"
)

// eicar is the test file of the antivirus makers: harmless, and every scanner reports it. The clamd of the
// tests knows only its signature.
const eicar = `X5O!P%@AP[4\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*`

// zipped packs files into an archive; encrypted marks every entry as encrypted, as a password would: a
// scanner cannot look into it.
func zipped(t *testing.T, encrypted bool, files map[string]string) []byte {
	t.Helper()
	var out bytes.Buffer
	archive := zip.NewWriter(&out)
	for name, content := range files {
		header := &zip.FileHeader{Name: name, Method: zip.Deflate}
		if encrypted {
			header.Flags |= 0x1
		}
		w, err := archive.CreateHeader(header)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}
