package urls

import (
	"net/url"
	"testing"
)

func public(t *testing.T, raw string) *Public {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	return New(u)
}

func TestPublicAddresses(t *testing.T) {
	p := public(t, "https://app.nacho.localhost:8443")

	if got := p.Origin(); got != "https://app.nacho.localhost:8443" {
		t.Errorf("Origin = %q", got)
	}
	if got := p.WebSocketOrigin(); got != "wss://app.nacho.localhost:8443" {
		t.Errorf("WebSocketOrigin = %q", got)
	}
	if got := p.Absolute("/auth/callback"); got != "https://app.nacho.localhost:8443/auth/callback" {
		t.Errorf("Absolute = %q", got)
	}
}

// The addresses the server hands out lead to routes of the web client: /s/<slug> and, below it, the
// conversation with one of its messages.
func TestAddressesOfASpaceAndOfAMessage(t *testing.T) {
	p := public(t, "https://app.nacho.localhost:8443")
	conversation, message := "0193a5b0-7c1e-7000-8000-000000000001", "0193a5b0-7c1e-7000-8000-000000000002"

	if got := p.Space("acme"); got != "https://app.nacho.localhost:8443/s/acme" {
		t.Errorf("Space = %q", got)
	}
	want := "https://app.nacho.localhost:8443/s/acme/c/" + conversation + "/m/" + message
	if got := p.Message("acme", conversation, message); got != want {
		t.Errorf("Message = %q, want %q", got, want)
	}
	// Whatever stands in for an id stays one segment of the path.
	if got := p.Message("acme", "a/b", "c?d#e"); got != "https://app.nacho.localhost:8443/s/acme/c/a%2Fb/m/c%3Fd%23e" {
		t.Errorf("Message with characters of a path = %q", got)
	}
}

// The endpoint of connected applications, and where they read how to get a token for it (RFC 9728, RFC 8414).
func TestAddressesOfConnectedApplications(t *testing.T) {
	if got := public(t, "https://app.nacho.localhost:8443").MCP(); got != "https://app.nacho.localhost:8443/mcp" {
		t.Errorf("MCP = %q", got)
	}
	if ResourceMetadataPath != "/.well-known/oauth-protected-resource/mcp" || AuthorizationMetadataPath != "/.well-known/oauth-authorization-server" {
		t.Errorf("metadata at %s and %s", ResourceMetadataPath, AuthorizationMetadataPath)
	}
}

func TestOriginAllowed(t *testing.T) {
	p := public(t, "https://app.nacho.example")
	cases := map[string]bool{
		"https://app.nacho.example":      true,
		"":                               false,
		"null":                           false,
		"http://app.nacho.example":       false,
		"https://app.nacho.example:8443": false,
		"https://evil.example":           false,
		"https://app.nacho.example.evil": false,
		"https://sub.app.nacho.example":  false,
		"https://app.nacho.example/":     false,
	}
	for origin, want := range cases {
		if got := p.OriginAllowed(origin); got != want {
			t.Errorf("OriginAllowed(%q) = %v, want %v", origin, got, want)
		}
	}
}

// The return address after sign-in comes from a query parameter. It must stay inside the application.
func TestLocalPath(t *testing.T) {
	const fallback = "/"
	cases := map[string]string{
		"/":                         "/",
		"/s/acme/c/general":         "/s/acme/c/general",
		"/search?q=a%20b#result":    "/search?q=a%20b#result",
		"":                          fallback,
		"relative":                  fallback,
		"https://evil.example/":     fallback,
		"//evil.example/":           fallback,
		"/\\evil.example":           fallback,
		"\\\\evil.example":          fallback,
		"javascript:alert(1)":       fallback,
		"/auth/login?returnTo=/":    fallback,
		"/auth/callback":            fallback,
		"/api/v1/account":           fallback,
		"/%2e%2e/auth/login":        fallback,
		"/x/../api/v1/account":      fallback,
		"/auth":                     fallback,
		"/api":                      fallback,
		"/ws":                       fallback,
		"/mcp":                      fallback,
		"/.well-known/anything":     fallback,
		"/connect-application?a=b":  "/connect-application?a=b",
		"/wsx":                      "/wsx",
		"/authors":                  "/authors",
		"/apis":                     "/apis",
		"/a\x00b":                   fallback,
		"/path with space\nnewline": fallback,
	}
	for target, want := range cases {
		if got := LocalPath(target, fallback); got != want {
			t.Errorf("LocalPath(%q) = %q, want %q", target, got, want)
		}
	}
}

// The link of an invitation into a shared channel leads to the page of the web client that accepts it, with the
// token as one segment of the path.
func TestAddressOfAChannelInvitation(t *testing.T) {
	p := public(t, "https://app.nacho.localhost:8443")
	if got := p.ChannelInvitation("abc_DEF-123"); got != "https://app.nacho.localhost:8443/channel-invitations/abc_DEF-123" {
		t.Errorf("ChannelInvitation = %q", got)
	}
	if got := p.ChannelInvitation("a/b"); got != "https://app.nacho.localhost:8443/channel-invitations/a%2Fb" {
		t.Errorf("ChannelInvitation = %q", got)
	}
}

// What Space, Conversation and Message build, Place reads back; everything else leads nowhere here.
func TestPlaceReadsALinkBack(t *testing.T) {
	base, err := url.Parse("https://nacho.example:8443")
	if err != nil {
		t.Fatal(err)
	}
	public := New(base)
	for link, want := range map[string]Place{
		public.Space("acme"):                          {Slug: "acme"},
		public.Conversation("acme", "c1"):             {Slug: "acme", ConversationID: "c1"},
		public.Message("acme", "c1", "m1"):            {Slug: "acme", ConversationID: "c1", MessageID: "m1"},
		public.Conversation("acme", "c1") + "/":       {Slug: "acme", ConversationID: "c1"},
		public.Message("acme", "c1", "m1") + "?a=b#c": {Slug: "acme", ConversationID: "c1", MessageID: "m1"},
		"HTTPS://NACHO.example:8443/s/acme/c/c1":      {Slug: "acme", ConversationID: "c1"},
		"":                                            {},
		"c1":                                          {},
		"/s/acme":                                     {},
		"https://nacho.example/s/acme":                {},
		"https://nacho.example:8443.evil.example/s/acme":       {},
		"http://nacho.example:8443/s/acme":                     {},
		"https://nacho.example:8443/":                          {},
		"https://nacho.example:8443/s/":                        {},
		"https://nacho.example:8443/s/acme/members":            {},
		"https://nacho.example:8443/s/acme/c/":                 {},
		"https://nacho.example:8443/s/acme/c/c1/m/":            {},
		"https://nacho.example:8443/s/acme/x/c1/m/m1":          {},
		"https://nacho.example:8443/s/acme/c/c1/thread/m1":     {},
		"https://nacho.example:8443/s/acme/c/c1/m/m1/m2":       {},
		"https://nacho.example:8443/invitations/s/acme/c/c1/m": {},
	} {
		got, ok := public.Place(link)
		if got != want || ok != (want != Place{}) {
			t.Errorf("%q leads to %+v, %v; want %+v", link, got, ok, want)
		}
	}
}
