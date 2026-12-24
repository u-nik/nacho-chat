// Command generate writes the list of common passwords anew (package commonpasswords). It takes the published list as
// a file, since nothing here loads anything from the network by itself, and the file to write:
//
//	curl -fLO https://raw.githubusercontent.com/ignis-sec/Pwdb-Public/9b53917431ed5cd57cd6cbec8c3a19cf9a5cd8dd/wordlists/ignis-1M.txt
//	go run ./internal/auth/commonpasswords/generate ignis-1M.txt internal/auth/commonpasswords/passwords.bin
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth/commonpasswords"
)

// source is the SHA-256 of the published list, the commit above: another version changes it here.
const source = "e9a88f67aafe65496682dc374559ee714e978bee50314767494c3e37a18c9fc8"

func main() {
	if len(os.Args) != 3 {
		fmt.Fprintln(os.Stderr, "usage: generate <published list> <file to write>")
		os.Exit(2)
	}
	if err := run(os.Args[1], os.Args[2]); err != nil {
		fmt.Fprintln(os.Stderr, "generate:", err)
		os.Exit(1)
	}
}

func run(from, to string) error {
	published, err := os.ReadFile(from)
	if err != nil {
		return err
	}
	if sum := sha256.Sum256(published); hex.EncodeToString(sum[:]) != source {
		return errors.New("this is not the version of the list named in source")
	}
	list, err := encode(string(published))
	if err != nil {
		return err
	}
	return os.WriteFile(to, list, 0o644)
}

// encode turns the published list, the most common password first, into the file of the package.
func encode(published string) ([]byte, error) {
	keys := make([]uint64, 0, commonpasswords.Entries)
	seen := make(map[uint64]bool, commonpasswords.Entries)
	for line := range strings.Lines(published) {
		password := commonpasswords.Fold(line)
		if utf8.RuneCountInString(password) < commonpasswords.MinLength {
			continue
		}
		key := commonpasswords.Key(password)
		if seen[key] {
			// The same password in another case.
			continue
		}
		seen[key] = true
		keys = append(keys, key)
		if len(keys) == commonpasswords.Entries {
			break
		}
	}
	if len(keys) < commonpasswords.Entries {
		return nil, fmt.Errorf("only %d passwords of %d characters or more", len(keys), commonpasswords.MinLength)
	}
	slices.Sort(keys)
	var out bytes.Buffer
	for _, key := range keys {
		out.Write(binary.BigEndian.AppendUint64(nil, key))
	}
	return out.Bytes(), nil
}
