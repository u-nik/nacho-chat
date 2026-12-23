package secret

import (
	"bytes"
	"errors"
	"strings"
	"testing"
)

func key(fill byte) []byte { return bytes.Repeat([]byte{fill}, 32) }

func mustBox(t *testing.T, keys ...[]byte) *Box {
	t.Helper()
	box, err := NewBox(keys)
	if err != nil {
		t.Fatalf("NewBox: %v", err)
	}
	return box
}

func TestBoxOpensWhatItSealed(t *testing.T) {
	box := mustBox(t, key(1))
	sealed := box.Seal("refresh-token", []byte("value"))
	if bytes.Contains(sealed, []byte("value")) {
		t.Fatal("sealed value contains the plaintext")
	}
	got, err := box.Open("refresh-token", sealed)
	if err != nil || string(got) != "value" {
		t.Fatalf("Open = %q, %v; want the plaintext", got, err)
	}
}

func TestBoxSealsDifferentlyEachTime(t *testing.T) {
	box := mustBox(t, key(1))
	if bytes.Equal(box.Seal("p", []byte("value")), box.Seal("p", []byte("value"))) {
		t.Fatal("two seals of the same value are identical: the nonce repeats")
	}
}

func TestBoxRejectsOtherPurposeKeyAndAlteredValue(t *testing.T) {
	box := mustBox(t, key(1))
	sealed := box.Seal("login-state", []byte("value"))

	if _, err := box.Open("refresh-token", sealed); !errors.Is(err, ErrInvalid) {
		t.Errorf("other purpose: err = %v, want ErrInvalid", err)
	}
	if _, err := mustBox(t, key(2)).Open("login-state", sealed); !errors.Is(err, ErrInvalid) {
		t.Errorf("other key: err = %v, want ErrInvalid", err)
	}
	altered := bytes.Clone(sealed)
	altered[len(altered)-1] ^= 1
	if _, err := box.Open("login-state", altered); !errors.Is(err, ErrInvalid) {
		t.Errorf("altered value: err = %v, want ErrInvalid", err)
	}
	for _, short := range [][]byte{nil, {}, sealed[:5]} {
		if _, err := box.Open("login-state", short); !errors.Is(err, ErrInvalid) {
			t.Errorf("value of %d bytes: err = %v, want ErrInvalid", len(short), err)
		}
	}
}

// A key is replaced across three releases. Pods of two releases run side by side during a rollout, and
// each has to open what the other seals.
func TestBoxKeyIsReplacedAcrossThreeReleases(t *testing.T) {
	type release struct {
		name string
		box  *Box
	}
	before := release{"the old key alone", mustBox(t, key(1))}
	added := release{"the new key at the end", mustBox(t, key(1), key(2))}
	moved := release{"the new key at the front", mustBox(t, key(2), key(1))}
	dropped := release{"the new key alone", mustBox(t, key(2))}

	opens := func(reader, writer release) bool {
		got, err := reader.box.Open("p", writer.box.Seal("p", []byte("value")))
		return err == nil && string(got) == "value"
	}
	for _, rollout := range [][2]release{{before, added}, {added, moved}, {moved, dropped}} {
		for _, pair := range [][2]release{rollout, {rollout[1], rollout[0]}} {
			if reader, writer := pair[0], pair[1]; !opens(reader, writer) {
				t.Errorf("pods with %s do not open what pods with %s seal", reader.name, writer.name)
			}
		}
	}
	// Why the new key starts at the end: put at the front at once, pods of the release before could not
	// open what the new ones seal.
	if opens(before, moved) {
		t.Error("a box sealed with a key it does not put first")
	}
	// Why the old key stays for as long as a session lives without activity: what was sealed with it and
	// never sealed anew is lost with it.
	if opens(dropped, before) {
		t.Error("a box opened a value of a key it does not hold")
	}
}

func TestNewBoxRejectsMissingAndShortKeys(t *testing.T) {
	if _, err := NewBox(nil); err == nil {
		t.Error("NewBox without keys succeeded")
	}
	if _, err := NewBox([][]byte{[]byte("short")}); err == nil {
		t.Error("NewBox with a short key succeeded")
	}
}

func TestTokenAndHash(t *testing.T) {
	token, hash := NewToken()
	again, ok := HashToken(token)
	if !ok || !bytes.Equal(hash, again) {
		t.Fatal("HashToken does not return the hash NewToken stored")
	}
	other, _ := NewToken()
	if other == token {
		t.Fatal("two tokens are identical")
	}
	for _, bad := range []string{"", "not base64!", "c2hvcnQ", token + "A"} {
		if _, ok := HashToken(bad); ok {
			t.Errorf("HashToken(%q) accepted a value NewToken cannot have produced", bad)
		}
	}
}

// The tokens of bots and of connected applications differ in their prefix, and neither passes for the other.
func TestTokensOfBotsAndOfConnectedApplicationsStayApart(t *testing.T) {
	bot, _ := NewBotToken()
	connection, stored := NewConnectionToken()
	if !strings.HasPrefix(connection, "nacho_mcp_") {
		t.Errorf("token of a connected application %q", connection[:12])
	}
	if hash, ok := HashConnectionToken(connection); !ok || !bytes.Equal(hash, stored) {
		t.Error("a new token does not lead to its stored form")
	}
	if _, ok := HashConnectionToken(bot); ok {
		t.Error("the token of a bot passes for one of a connected application")
	}
	if _, ok := HashBotToken(connection); ok {
		t.Error("the token of a connected application passes for one of a bot")
	}
	if _, ok := HashConnectionToken(ConnectionTokenPrefix); ok {
		t.Error("the prefix alone passes for a token")
	}
}
