package auth

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/commonpasswords"
)

// testPasswordParams keep the tests fast; DefaultPasswordParams are checked once below.
var testPasswordParams = PasswordParams{Memory: 64, Passes: 1, Lanes: 1, SaltLen: 16, KeyLen: 32}

func TestAPasswordMatchesItsHashAndNothingElse(t *testing.T) {
	ctx := context.Background()
	passwords, err := NewPasswords(testPasswordParams)
	if err != nil {
		t.Fatal(err)
	}
	hash, err := passwords.Hash(ctx, "correct horse battery")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(hash, "$argon2id$v=19$m=64,t=1,p=1$") {
		t.Errorf("hash %q does not carry its parameters", hash)
	}
	other, err := passwords.Hash(ctx, "correct horse battery")
	if err != nil || other == hash {
		t.Errorf("two hashes of one password are equal: no salt (%v)", err)
	}
	for password, want := range map[string]bool{
		"correct horse battery":  true,
		"correct horse battery ": false,
		"Correct horse battery":  false,
		"":                       false,
	} {
		matches, rehash, err := passwords.Verify(ctx, hash, password)
		if err != nil || matches != want || rehash {
			t.Errorf("Verify(%q) = %t, rehash %t, %v; want %t", password, matches, rehash, err, want)
		}
	}
}

// A hash made with other parameters still checks, and asks to be made anew with the current ones.
func TestAHashOfOtherParametersStillChecksAndIsMadeAnew(t *testing.T) {
	ctx := context.Background()
	older, err := NewPasswords(PasswordParams{Memory: 32, Passes: 2, Lanes: 1, SaltLen: 8, KeyLen: 16})
	if err != nil {
		t.Fatal(err)
	}
	hash, err := older.Hash(ctx, "a password of old")
	if err != nil {
		t.Fatal(err)
	}
	current, err := NewPasswords(testPasswordParams)
	if err != nil {
		t.Fatal(err)
	}
	matches, rehash, err := current.Verify(ctx, hash, "a password of old")
	if err != nil || !matches || !rehash {
		t.Errorf("Verify = %t, rehash %t, %v; want a match that is made anew", matches, rehash, err)
	}
}

// Without a stored hash (no account, or one without a password) nothing matches, not even the empty password, and the
// stand-in is checked in its place so that it takes as long.
func TestWithoutAStoredHashNothingMatches(t *testing.T) {
	passwords, err := NewPasswords(testPasswordParams)
	if err != nil {
		t.Fatal(err)
	}
	for _, password := range []string{"", "anything at all", string(make([]byte, MaxPasswordBytes+1))} {
		matches, _, err := passwords.Verify(context.Background(), "", password)
		if err != nil || matches {
			t.Errorf("Verify without a hash = %t, %v", matches, err)
		}
	}
}

func TestStoredHashesThatCannotBeReadAreRefused(t *testing.T) {
	passwords, err := NewPasswords(testPasswordParams)
	if err != nil {
		t.Fatal(err)
	}
	salt, key := base64.RawStdEncoding.EncodeToString(make([]byte, 16)), base64.RawStdEncoding.EncodeToString(make([]byte, 32))
	for _, stored := range []string{
		"plain",
		"$argon2i$v=19$m=64,t=1,p=1$" + salt + "$" + key,
		"$argon2id$v=16$m=64,t=1,p=1$" + salt + "$" + key,
		"$argon2id$v=19$m=999999999,t=1,p=1$" + salt + "$" + key,
		"$argon2id$v=19$m=64,t=99,p=1$" + salt + "$" + key,
		"$argon2id$v=19$m=64,t=1,p=0$" + salt + "$" + key,
		"$argon2id$v=19$m=64,t=1,p=1$$" + key,
		"$argon2id$v=19$m=64,t=1,p=1$" + salt + "$",
	} {
		if _, _, err := passwords.Verify(context.Background(), stored, "password1234"); err == nil {
			t.Errorf("stored %q was read", stored)
		}
	}
}

// The parameters of new hashes cost what the specification says (5.3): 19 MiB, two passes, one lane.
func TestNewHashesUseTheRecommendedParameters(t *testing.T) {
	passwords, err := NewPasswords(DefaultPasswordParams)
	if err != nil {
		t.Fatal(err)
	}
	hash, err := passwords.Hash(context.Background(), "a long enough password")
	if err != nil || !strings.HasPrefix(hash, "$argon2id$v=19$m=19456,t=2,p=1$") {
		t.Errorf("hash %q, %v", hash, err)
	}
}

// Hashing waits for a slot, and gives up when its request does.
func TestHashingGivesUpWithItsRequest(t *testing.T) {
	passwords, err := NewPasswords(testPasswordParams)
	if err != nil {
		t.Fatal(err)
	}
	for range concurrentHashes {
		passwords.slots <- struct{}{}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if _, err := passwords.Hash(ctx, "password1234"); err == nil {
		t.Error("a hash ran without a slot")
	}
}

func TestTheRulesOfANewPassword(t *testing.T) {
	for _, tc := range []struct {
		password, email, want string
	}{
		{"8402756193", "ada@example.com", ""},
		{"äöüßäöüßäö", "ada@example.com", ""},
		{"012345678", "ada@example.com", apierror.FieldTooShort},
		{"  password  ", "ada@example.com", apierror.FieldTooShort},
		{"            ", "ada@example.com", apierror.FieldTooShort},
		{"", "ada@example.com", apierror.FieldRequired},
		{"Ada@Example.com", "ada@example.com", apierror.FieldNotAllowed},
		{" ada@example.com ", "ada@example.com", apierror.FieldNotAllowed},
		{"\xff\xfe0123456789", "ada@example.com", apierror.FieldInvalid},
		{"0123456789\x00", "ada@example.com", apierror.FieldInvalid},
		{strings.Repeat("ab", MaxPasswordBytes/2), "ada@example.com", ""},
		{strings.Repeat("a", MaxPasswordBytes+1), "ada@example.com", apierror.FieldTooLong},
	} {
		if got := CheckPassword(tc.password, tc.email); got != tc.want {
			t.Errorf("CheckPassword(%q) = %q, want %q", tc.password, got, tc.want)
		}
	}
}

// A password on the list and one that follows a simple pattern are refused with codes of their own; what only looks a
// little like one is not (docs/specification.md 5.3).
func TestCommonAndSimplePasswordsAreRefused(t *testing.T) {
	const email = "niklas.boehm+chat@example.com"
	for password, want := range map[string]string{
		"password123":   apierror.FieldTooCommon,
		" PassWord123 ": apierror.FieldTooCommon,
		"1234567890":    apierror.FieldTooCommon,
		"§§§§§§§§§§§§":  apierror.FieldTooSimple,
		"ÄÄÄÄÄäääää":    apierror.FieldTooSimple,
		// Longer than any list has them, over the end of the row, and backwards.
		"34567890123456789012": apierror.FieldTooSimple,
		"98765432109876543":    apierror.FieldTooSimple,
		"uvwxyzabcdefghijk":    apierror.FieldTooSimple,
		"KJIHGFEDCBAZYXWV":     apierror.FieldTooSimple,
		// The product, the installation's own name, the person's, and what the address says of it.
		"Nacho-20261223":      apierror.FieldTooSimple,
		"2026 Acme Chat 7!":   apierror.FieldTooSimple,
		"acme19850417":        apierror.FieldTooSimple,
		"Ada_19850417":        apierror.FieldTooSimple,
		"Lovelace1985!":       apierror.FieldTooSimple,
		"AdaLovelace1985":     apierror.FieldTooSimple,
		"ada.lovelace.1985":   apierror.FieldTooSimple,
		"Boehm1985-04-17":     apierror.FieldTooSimple,
		"niklas.boehm1985":    apierror.FieldTooSimple,
		"niklasundada1985":    "",
		"8402756193":          "",
		"a8402756193":         "",
		"aaaaaaaaab":          "",
		"1234567890 Möwen":    "",
		"Ada mag Leuchttürme": "",
		"nacho-e2e-7f3k":      "",
	} {
		if got := CheckPassword(password, email, "Nacho", "Acme Chat", "Ada Lovelace"); got != want {
			t.Errorf("CheckPassword(%q) = %q, want %q", password, got, want)
		}
	}
	// Names nobody knows make no rule: an installation without a name of its own, an account without one.
	if got := CheckPassword("8402756193", "", "Nacho", "", ""); got != "" {
		t.Errorf("without names: %q", got)
	}
}

// The list begins where the shortest password does: a shorter minimum would let through common passwords that the list
// leaves out.
func TestTheListCoversEveryLengthAPasswordMayHave(t *testing.T) {
	if commonpasswords.MinLength > MinPasswordLength {
		t.Errorf("the list holds passwords from %d characters on, a password may have %d", commonpasswords.MinLength, MinPasswordLength)
	}
}

// Whatever stores a password a person chose holds it against the rules first: a new way to set one that forgets them
// fails here.
func TestEverythingThatSetsAPasswordChecksIt(t *testing.T) {
	setters := 0
	err := filepath.WalkDir("../..", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() && entry.Name() == "dbgen" {
			return filepath.SkipDir
		}
		if entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		file, err := parser.ParseFile(token.NewFileSet(), path, nil, 0)
		if err != nil {
			return err
		}
		for _, declared := range file.Decls {
			function, ok := declared.(*ast.FuncDecl)
			if !ok {
				continue
			}
			names := map[string]bool{}
			ast.Inspect(function, func(node ast.Node) bool {
				if selector, ok := node.(*ast.SelectorExpr); ok {
					names[selector.Sel.Name] = true
				}
				return true
			})
			if !names["SetPasswordParams"] {
				continue
			}
			setters++
			if !names["checkPassword"] {
				t.Errorf("%s: %s sets a password without checkPassword", path, function.Name.Name)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if setters != 2 {
		t.Errorf("%d functions set a password, want the link (SetPassword) and the settings (ChangePassword)", setters)
	}
}

// What the widget of ALTCHA 3.9.1 sends for a challenge the library made the way api makes them (PBKDF2/SHA-256, a
// known counter, a signed key), with the library's own secrets. The check accepts it: both sides write the same
// parameters and the same key.
const altchaPayload = "eyJjaGFsbGVuZ2UiOnsicGFyYW1ldGVycyI6eyJhbGdvcml0aG0iOiJQQktERjIvU0hBLTI1NiIsImNvc3QiOjEwMDAsImV4cGlyZXNBdCI6NDEwMjQ0NDgwMCwia2V5TGVuZ3RoIjozMiwia2V5UHJlZml4IjoiYmFmYTcwOGZmNmQ3NGIxMDcyN2Y1MDg4MmM2ZTUxYTkiLCJrZXlTaWduYXR1cmUiOiJmMTIzOTVkMWYzZGQ4OGU2OGQ3MjE4MDVkZTU5MmVjOGUwY2U1NThkMDQyMzM5YjcwNzMwOTQyNWI3OTljYWYwIiwibm9uY2UiOiJkMTQyNzAzNmEyZTZlMjliMTgzMTcwM2Y0ZTM4N2NlNyIsInNhbHQiOiJhMDY1OGNkMWJkYTUwODU0ZjNiZTFhZmRjOGRlZDE1YyJ9LCJzaWduYXR1cmUiOiI1OWVhN2M2MjI2NGI5MGI2YTM2OTNkMjJiZDhmMzY0NTA2Y2ViNjNmYTAwYWQxOGY3NmI3MDU0NmVjZTgxMGM4In0sInNvbHV0aW9uIjp7ImNvdW50ZXIiOjM3LCJkZXJpdmVkS2V5IjoiYmFmYTcwOGZmNmQ3NGIxMDcyN2Y1MDg4MmM2ZTUxYTk4Njc5ODZjOTBiOTZkYTY2OTViYTg4ZmE5NTVjNzUzYiIsInRpbWUiOjcuMX19"

func libraryCaptcha(now time.Time) *Captcha {
	return &Captcha{
		signatureKey: []byte("test-signature-secret"),
		keyKey:       []byte("test-key-secret"),
		maxCounter:   60,
		lifetime:     15 * time.Minute,
		now:          func() time.Time { return now },
	}
}

func TestTheCaptchaTakesWhatTheWidgetOfALTCHASends(t *testing.T) {
	now := time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)
	signature, expires, err := libraryCaptcha(now).Verify(altchaPayload)
	if err != nil {
		t.Fatalf("Verify: %v", err)
	}
	if hex.EncodeToString(signature) != "59ea7c62264b90b6a3693d22bd8f364506ceb63fa00ad18f76b70546ece810c8" || expires.Unix() != 4102444800 {
		t.Errorf("signature %x, expires %v", signature, expires)
	}
	// Another installation's key does not take it.
	other := libraryCaptcha(now)
	other.signatureKey = []byte("another installation")
	if _, _, err := other.Verify(altchaPayload); err == nil {
		t.Error("a challenge signed with another key counts")
	}
	other = libraryCaptcha(now)
	other.keyKey = []byte("another installation")
	if _, _, err := other.Verify(altchaPayload); err == nil {
		t.Error("a key signed with another key counts")
	}
}

// solve does what the widget does: try counters from 0 until the key starts with the prefix.
func solve(t *testing.T, challenge CaptchaChallenge) string {
	t.Helper()
	nonce, _ := hex.DecodeString(challenge.Parameters.Nonce)
	salt, _ := hex.DecodeString(challenge.Parameters.Salt)
	for counter := uint32(0); counter < 1<<20; counter++ {
		key, err := captchaKey(nonce, salt, counter)
		if err != nil {
			t.Fatal(err)
		}
		if strings.HasPrefix(hex.EncodeToString(key), challenge.Parameters.KeyPrefix) {
			payload, err := json.Marshal(captchaPayload{Challenge: challenge, Solution: captchaSolution{Counter: counter, DerivedKey: hex.EncodeToString(key), Time: 12.3}})
			if err != nil {
				t.Fatal(err)
			}
			return base64.StdEncoding.EncodeToString(payload)
		}
	}
	t.Fatal("no counter gives the prefix")
	return ""
}

func TestACaptchaOfThisInstallationIsSolvedAndChecked(t *testing.T) {
	now := time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)
	captcha, err := NewCaptcha([]byte("0123456789abcdef0123456789abcdef"), 30, 15*time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	captcha.now = func() time.Time { return now }
	challenge, err := captcha.Challenge()
	if err != nil {
		t.Fatal(err)
	}
	if challenge.Parameters.ExpiresAt != now.Add(15*time.Minute).Unix() || challenge.Parameters.Cost != captchaCost {
		t.Errorf("parameters %+v", challenge.Parameters)
	}
	payload := solve(t, challenge)
	if _, _, err := captcha.Verify(payload); err != nil {
		t.Fatalf("Verify of a solved challenge: %v", err)
	}

	// Expired: no longer.
	later := *captcha
	later.now = func() time.Time { return now.Add(15 * time.Minute) }
	if _, _, err := later.Verify(payload); err == nil {
		t.Error("an expired challenge counts")
	}

	// An easier challenge of one's own making: the signature does not hold.
	easier := challenge
	easier.Parameters.Cost = 1
	if _, _, err := captcha.Verify(solve(t, easier)); err == nil {
		t.Error("a challenge with changed parameters counts")
	}

	// A key that is not the one api derived: its signature does not hold.
	raw, _ := base64.StdEncoding.DecodeString(payload)
	var tampered captchaPayload
	if err := json.Unmarshal(raw, &tampered); err != nil {
		t.Fatal(err)
	}
	tampered.Solution.DerivedKey = tampered.Challenge.Parameters.KeyPrefix + strings.Repeat("0", 32)
	forged, _ := json.Marshal(tampered)
	if _, _, err := captcha.Verify(base64.StdEncoding.EncodeToString(forged)); err == nil {
		t.Error("a key with the right prefix but not derived counts")
	}

	for _, bad := range []string{"", "not base64", base64.StdEncoding.EncodeToString([]byte(`{"challenge":{},"solution":{},"extra":1}`)), strings.Repeat("A", maxCaptchaPayload+4)} {
		if _, _, err := captcha.Verify(bad); err == nil {
			t.Errorf("payload %.40q counts", bad)
		}
	}
}

func TestACaptchaNeedsAKeyAndAComplexity(t *testing.T) {
	if _, err := NewCaptcha([]byte("short"), 3000, time.Minute); err == nil {
		t.Error("a short key was taken")
	}
	if _, err := NewCaptcha([]byte("0123456789abcdef"), 2, time.Minute); err == nil {
		t.Error("a complexity of 2 was taken")
	}
}

// The test vectors of RFC 6238, appendix B, for SHA-1, as six digits (the last six of the eight there).
func TestOneTimeCodesFollowRFC6238(t *testing.T) {
	secret := []byte("12345678901234567890")
	for unix, want := range map[int64]string{
		59:          "287082",
		1111111109:  "081804",
		1111111111:  "050471",
		1234567890:  "005924",
		2000000000:  "279037",
		20000000000: "353130",
	} {
		if got := totpCode(secret, totpStep(time.Unix(unix, 0))); got != want {
			t.Errorf("code at %d = %s, want %s", unix, got, want)
		}
	}
}

// A code of the step before or after counts, each step once, and nothing further off.
func TestAOneTimeCodeCountsAroundNowAndOnce(t *testing.T) {
	secret := []byte("12345678901234567890")
	now := time.Unix(1234567890, 0)
	current := totpStep(now)
	for offset, want := range map[int64]bool{-2: false, -1: true, 0: true, 1: true, 2: false} {
		step, ok := MatchTOTP(secret, totpCode(secret, current+offset), now, 0)
		if ok != want || (ok && step != current+offset) {
			t.Errorf("offset %d: step %d, %t; want %t", offset, step, ok, want)
		}
	}
	if _, ok := MatchTOTP(secret, totpCode(secret, current), now, current); ok {
		t.Error("the code of a step taken already counts again")
	}
	if _, ok := MatchTOTP(secret, " "+totpCode(secret, current)+" ", now, 0); !ok {
		t.Error("a code with spaces around it does not count")
	}
	for _, code := range []string{"", "12345", "1234567", "abcdef"} {
		if _, ok := MatchTOTP(secret, code, now, 0); ok {
			t.Errorf("%q counts", code)
		}
	}
}

func TestRecoveryCodesAreReadAsTyped(t *testing.T) {
	if got := NormalizeRecoveryCode(" AB3D-EF4G H2 "); got != "ab3def4gh2" {
		t.Errorf("normalized %q", got)
	}
	for code, want := range map[string]bool{"ab3def4gh2": true, "ab3def4gh": false, "ab3def4gh0": false, "123456": false} {
		if got := LooksLikeRecoveryCode(code); got != want {
			t.Errorf("LooksLikeRecoveryCode(%q) = %t", code, got)
		}
	}
	ada, bob := uuid.New(), uuid.New()
	if string(HashRecoveryCode(ada, "ab3def4gh2")) == string(HashRecoveryCode(ada, "ab3def4gh3")) || len(HashRecoveryCode(ada, "x")) != 32 {
		t.Error("hashes of recovery codes")
	}
	// The same code of two accounts hashes apart: a copy of the database is not searched for all accounts at once.
	if string(HashRecoveryCode(ada, "ab3def4gh2")) == string(HashRecoveryCode(bob, "ab3def4gh2")) {
		t.Error("the same code of two accounts has one hash")
	}
}
