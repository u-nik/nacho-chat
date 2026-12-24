package auth_test

import (
	"net/url"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// A passkey belongs to a host name: an installation reached under an IP address has none, one with a port has.
func TestPasskeysNeedAHostName(t *testing.T) {
	for host, works := range map[string]bool{
		"chat.example":             true,
		"Chat.Example":             true,
		"app.nacho.localhost:8443": true,
		"localhost":                true,
		"192.0.2.10":               false,
		"[2001:db8::1]:8443":       false,
	} {
		_, err := auth.NewPasskeys(urls.New(&url.URL{Scheme: "https", Host: host}))
		if (err == nil) != works {
			t.Errorf("%s: %v, want passkeys to work: %t", host, err, works)
		}
	}
}
