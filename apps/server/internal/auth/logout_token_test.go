package auth_test

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
)

const logoutEvent = "http://schemas.openid.net/event/backchannel-logout"

// signer signs tokens the way Keycloak does (RS256) and publishes the key they are checked with.
type signer struct {
	key *rsa.PrivateKey
	id  string
}

func newSigner(t *testing.T, id string) signer {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	return signer{key: key, id: id}
}

func encode(part any) string {
	raw, err := json.Marshal(part)
	if err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(raw)
}

func (s signer) keySet() string {
	public := s.key.PublicKey
	return `{"keys":[{"kty":"RSA","alg":"RS256","use":"sig","kid":"` + s.id + `","n":"` +
		base64.RawURLEncoding.EncodeToString(public.N.Bytes()) + `","e":"` +
		base64.RawURLEncoding.EncodeToString(big.NewInt(int64(public.E)).Bytes()) + `"}]}`
}

func (s signer) sign(t *testing.T, claims map[string]any) string {
	t.Helper()
	signed := encode(map[string]string{"alg": "RS256", "kid": s.id, "typ": "logout+jwt"}) + "." + encode(claims)
	digest := sha256.Sum256([]byte(signed))
	signature, err := rsa.SignPKCS1v15(rand.Reader, s.key, crypto.SHA256, digest[:])
	if err != nil {
		t.Fatal(err)
	}
	return signed + "." + base64.RawURLEncoding.EncodeToString(signature)
}

// Keycloak reports an ended session with a token it signs. The route that takes it is open to whoever
// reaches the internal port, so the token is all that stands between a caller and everybody's sessions:
// it must come from this realm, be meant for this client, be a logout token and say whom it is about.
func TestLogoutTokenIsAcceptedOnlyAsKeycloakSendsIt(t *testing.T) {
	fake := newKeycloak(t, answer{}, answer{}, false)
	keycloakKey, strangerKey := newSigner(t, "realm-key"), newSigner(t, "realm-key")
	fake.keys = keycloakKey.keySet()
	idp := fake.client()

	valid := func(change func(claims map[string]any)) map[string]any {
		claims := map[string]any{
			"iss":    fake.URL,
			"aud":    "nacho",
			"sub":    "kc-ada",
			"sid":    "session-1",
			"iat":    time.Now().Unix(),
			"exp":    time.Now().Add(2 * time.Minute).Unix(),
			"jti":    "token-1",
			"events": map[string]any{logoutEvent: map[string]any{}},
		}
		if change != nil {
			change(claims)
		}
		return claims
	}
	verify := func(raw string) (auth.LogoutToken, error) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return idp.VerifyLogoutToken(ctx, raw)
	}

	accepted := map[string]struct {
		change func(claims map[string]any)
		want   auth.LogoutToken
	}{
		"session of a person":    {nil, auth.LogoutToken{Subject: "kc-ada", SessionID: "session-1"}},
		"everything of a person": {func(c map[string]any) { delete(c, "sid") }, auth.LogoutToken{Subject: "kc-ada"}},
		"a session alone":        {func(c map[string]any) { delete(c, "sub") }, auth.LogoutToken{SessionID: "session-1"}},
		"several audiences":      {func(c map[string]any) { c["aud"] = []string{"account", "nacho"} }, auth.LogoutToken{Subject: "kc-ada", SessionID: "session-1"}},
	}
	for name, tc := range accepted {
		got, err := verify(keycloakKey.sign(t, valid(tc.change)))
		if err != nil || got != tc.want {
			t.Errorf("%s: token = %+v, error %v; want %+v", name, got, err, tc.want)
		}
	}

	refused := map[string]string{
		"signed by somebody else":  strangerKey.sign(t, valid(nil)),
		"meant for another client": keycloakKey.sign(t, valid(func(c map[string]any) { c["aud"] = "other-client" })),
		"issued by another realm":  keycloakKey.sign(t, valid(func(c map[string]any) { c["iss"] = fake.URL + "/realms/other" })),
		"run out":                  keycloakKey.sign(t, valid(func(c map[string]any) { c["exp"] = time.Now().Add(-time.Minute).Unix() })),
		"without an end":           keycloakKey.sign(t, valid(func(c map[string]any) { delete(c, "exp") })),
		"an ID token":              keycloakKey.sign(t, valid(func(c map[string]any) { delete(c, "events") })),
		"another event":            keycloakKey.sign(t, valid(func(c map[string]any) { c["events"] = map[string]any{"http://example.com/other": map[string]any{}} })),
		"with a nonce":             keycloakKey.sign(t, valid(func(c map[string]any) { c["nonce"] = "n" })),
		"about nobody":             keycloakKey.sign(t, valid(func(c map[string]any) { delete(c, "sub"); delete(c, "sid") })),
		"unsigned":                 encode(map[string]string{"alg": "none"}) + "." + encode(valid(nil)) + ".",
		"not a token":              "logout",
		"empty":                    "",
	}
	for name, raw := range refused {
		if got, err := verify(raw); err == nil {
			t.Errorf("%s: accepted as %+v", name, got)
		}
	}
}
