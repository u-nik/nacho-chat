package auth

import (
	"net/http"
	"testing"
)

// The scheme Bearer with the prefix of a bot's or a connected application's token names a token, whatever the case
// of the scheme; anything else, such as the Basic or Bearer of a proxy in front of an installation, is no token, and
// the request goes on as before bots (docs/specification.md 5.3). Two tokens are refused, not chosen from.
func TestOnlyTheSchemeBearerPresentsAToken(t *testing.T) {
	cases := []struct {
		name    string
		headers []string
		value   string
		present bool
	}{
		{"none", nil, "", false},
		{"bearer", []string{"Bearer nacho_bot_x"}, "nacho_bot_x", true},
		{"lower case", []string{"bearer nacho_bot_x"}, "nacho_bot_x", true},
		{"only the prefix", []string{"Bearer nacho_bot_"}, "nacho_bot_", true},
		{"empty bearer", []string{"Bearer"}, "", false},
		{"bearer of a proxy", []string{"Bearer eyJhbGciOiJSUzI1NiJ9.e30.c2ln"}, "", false},
		{"basic of a proxy", []string{"Basic YWRhOnNlY3JldA=="}, "", false},
		{"empty header", []string{""}, "", false},
		{"basic and bearer", []string{"Basic YWRhOnNlY3JldA==", "Bearer nacho_bot_x"}, "nacho_bot_x", true},
		{"connected application", []string{"Bearer nacho_mcp_x"}, "nacho_mcp_x", true},
		{"bot and connected application", []string{"Bearer nacho_bot_x", "Bearer nacho_mcp_x"}, "", true},
		{"two tokens", []string{"Bearer nacho_bot_x", "Bearer nacho_bot_y"}, "", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			request, err := http.NewRequest(http.MethodGet, "https://app.nacho.example/api/v1/account", nil)
			if err != nil {
				t.Fatal(err)
			}
			for _, header := range tc.headers {
				request.Header.Add("Authorization", header)
			}
			value, present := PresentedToken(request)
			if value != tc.value || present != tc.present {
				t.Errorf("PresentedToken = %q, %v; want %q, %v", value, present, tc.value, tc.present)
			}
		})
	}
}

func TestATokenAllowsWhatItWasGiven(t *testing.T) {
	token := Token{Scopes: []string{"messages:read", "messages:write"}}
	if !token.Allows("messages:write") || token.Allows("reactions:write") || (Token{}).Allows("messages:read") {
		t.Error("Allows does not follow the scopes of the token")
	}
}
