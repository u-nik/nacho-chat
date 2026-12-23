// Package commonpasswords knows the passwords that are tried first (docs/specification.md 5.3, 6). The list is part of
// the program: nothing about a password leaves the server.
//
// passwords.bin holds the 100,000 most common entries with ten characters or more of Pwdb-Public by Ata Hakçıl (MIT,
// the text in the file LICENSE), of each only the first eight bytes of its SHA-256, in ascending order. As hashes, the
// words of the list stand neither in the repository nor in the program. generate writes the file anew.
package commonpasswords

import (
	"crypto/sha256"
	_ "embed"
	"encoding/binary"
	"sort"
	"strings"
)

const (
	// MinLength is the length in characters from which on the list holds passwords. A shorter one is refused for its
	// length (auth.MinPasswordLength).
	MinLength = 10
	// Entries is how many passwords the list holds.
	Entries = 100_000
	// KeySize is how many bytes of its hash stand for a password: with eight, one in 184 trillion passwords that are
	// not on the list is taken for one that is.
	KeySize = 8
)

//go:embed passwords.bin
var list string

// Fold returns the password as the list compares it: without regard to case and to spaces around it.
func Fold(password string) string {
	return strings.ToLower(strings.TrimSpace(password))
}

// Key returns what stands for a password in the list. Keys sort as numbers in the order of the file.
func Key(password string) uint64 {
	sum := sha256.Sum256([]byte(Fold(password)))
	return binary.BigEndian.Uint64(sum[:KeySize])
}

// Contains reports whether the password is on the list.
func Contains(password string) bool {
	return search(Key(password)) >= 0
}

// search returns the place of a key in the list, or -1.
func search(key uint64) int {
	i := sort.Search(size(), func(i int) bool { return at(i) >= key })
	if i < size() && at(i) == key {
		return i
	}
	return -1
}

func size() int { return len(list) / KeySize }

func at(i int) uint64 {
	return binary.BigEndian.Uint64([]byte(list[i*KeySize : (i+1)*KeySize]))
}
