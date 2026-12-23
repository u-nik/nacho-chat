package config

import (
	"strings"
	"testing"
)

func TestConnectedApplicationsAreOffUnlessSwitchedOn(t *testing.T) {
	setAPIEnv(t, nil)
	cfg, err := LoadAPI()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.MCP.Enabled || len(cfg.MCP.Applications) != 0 {
		t.Errorf("MCP = %+v", cfg.MCP)
	}
}

func TestTheInstallationNamesApplications(t *testing.T) {
	setAPIEnv(t, map[string]string{
		"NACHO_MCP_ENABLED": "true",
		"NACHO_MCP_APPLICATIONS": `[{"clientId":"intranet-assistant","name":"Intranet assistant","redirectUris":["https://intranet.example/back","http://localhost/callback"]},` +
			`{"clientId":"cli","name":"Command line","redirectUris":["http://127.0.0.1/callback"]}]`,
	})
	cfg, err := LoadAPI()
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.MCP.Enabled || len(cfg.MCP.Applications) != 2 {
		t.Fatalf("MCP = %+v", cfg.MCP)
	}
	if first := cfg.MCP.Applications[0]; first.ClientID != "intranet-assistant" || first.Name != "Intranet assistant" || len(first.RedirectURIs) != 2 {
		t.Errorf("first application: %+v", first)
	}
}

func TestWhatAnApplicationGetsWrongIsNamed(t *testing.T) {
	application := func(clientID, name, uris string) string {
		return `{"clientId":"` + clientID + `","name":"` + name + `","redirectUris":[` + uris + `]}`
	}
	valid := application("cli", "Command line", `"http://localhost/callback"`)
	for name, tc := range map[string]struct{ enabled, applications, want string }{
		"neither on nor off":     {enabled: "maybe", want: "NACHO_MCP_ENABLED"},
		"no JSON":                {applications: "cli", want: "JSON list"},
		"unknown field":          {applications: `[{"clientId":"cli","secret":"x"}]`, want: "JSON list"},
		"an address as name":     {applications: "[" + application("https://assistant.example/client", "A", `"https://a.example/"`) + "]", want: "clientId"},
		"no name":                {applications: "[" + application("cli", "", `"https://a.example/"`) + "]", want: "name:"},
		"no way back":            {applications: "[" + application("cli", "C", "") + "]", want: "redirectUris"},
		"http elsewhere":         {applications: "[" + application("cli", "C", `"http://a.example/"`) + "]", want: "redirectUris"},
		"a scheme of its own":    {applications: "[" + application("cli", "C", `"cli://back"`) + "]", want: "redirectUris"},
		"a fragment":             {applications: "[" + application("cli", "C", `"https://a.example/#x"`) + "]", want: "redirectUris"},
		"an address in brackets": {applications: "[" + application("cli", "C", `"https://[2001:db8::1]/"`) + "]", want: "redirectUris"},
		"twice":                  {applications: "[" + valid + "," + valid + "]", want: "twice"},
	} {
		t.Run(name, func(t *testing.T) {
			setAPIEnv(t, map[string]string{"NACHO_MCP_ENABLED": tc.enabled, "NACHO_MCP_APPLICATIONS": tc.applications})
			if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Errorf("error %v, want one about %q", err, tc.want)
			}
		})
	}
}
