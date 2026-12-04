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
