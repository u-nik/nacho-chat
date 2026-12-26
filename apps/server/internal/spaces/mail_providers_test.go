package spaces

import (
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// AddDomain compares the list with a domain the way the DNS spells it: an entry in any other spelling never matches.
func TestThePublicMailProvidersAreSpelledLikeTheDNS(t *testing.T) {
	for provider := range publicMailProviders {
		fields := &validate.Fields{}
		if domain, _ := fields.Domain("domain", provider, 253); domain != provider || fields.Err() != nil {
			t.Errorf("%s is listed, but the DNS knows it as %q", provider, domain)
		}
	}
	for _, provider := range []string{"gmail.com", "gmx.de", "web.de", "outlook.com", "icloud.com", "proton.me"} {
		if !publicMailProviders[provider] {
			t.Errorf("%s is not listed", provider)
		}
	}
}
