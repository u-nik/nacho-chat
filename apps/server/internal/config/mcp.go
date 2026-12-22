package config

import (
	"encoding/json"
	"net/url"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// MCP is whether people may connect applications to the installation (docs/specification.md 3.30), and the ones it names
// itself: applications without a document about themselves, or every one of an installation without a way out. Without
// Enabled nothing of it exists.
type MCP struct {
	Enabled      bool
	Applications []MCPApplication
}

// MCPApplication is an application the installation names (mcp.applications of the chart's values).
type MCPApplication struct {
	// ClientID is how the application introduces itself.
	ClientID string `json:"clientId"`
	// Name is what people read.
	Name string `json:"name"`
	// RedirectURIs are the addresses the browser may go back to.
	RedirectURIs []string `json:"redirectUris"`
}

const (
	maxMCPApplications   = 50
	maxMCPRedirectURIs   = 20
	maxMCPRedirectLength = 500
	mcpNameLength        = 80
)

// mcpClientID is the form of a name the installation gives an application: never an address, which leads to a document.
var mcpClientID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$`)

// mcpHost is a host as the page that asks shows it: no address in brackets.
var mcpHost = regexp.MustCompile(`^[A-Za-z0-9.-]+$`)

// mcp reads the connected applications. Until all of it is there (docs/specification.md 3.30, phase 3) they are off
// unless the installation says otherwise.
func (r *reader) mcp() MCP {
	const enabledName, applicationsName = "NACHO_MCP_ENABLED", "NACHO_MCP_APPLICATIONS"
	var cfg MCP
	switch r.optional(enabledName, "false") {
	case "true":
		cfg.Enabled = true
	case "false":
	default:
		r.fail(enabledName, "expected true or false")
	}
	raw := r.optional(applicationsName, "")
	if raw == "" {
		return cfg
	}
	decoder := json.NewDecoder(strings.NewReader(raw))
	decoder.DisallowUnknownFields()
	var listed []MCPApplication
	if err := decoder.Decode(&listed); err != nil {
		r.fail(applicationsName, "expected a JSON list of applications")
		return cfg
	}
	if len(listed) > maxMCPApplications {
		r.fail(applicationsName, "at most 50 applications")
		return cfg
	}
	seen := map[string]bool{}
	for _, application := range listed {
		if problem := checkMCPApplication(application); problem != "" {
			r.fail(applicationsName, "application "+quoted(application.ClientID)+": "+problem)
			continue
		}
		if seen[application.ClientID] {
			r.fail(applicationsName, "application "+quoted(application.ClientID)+" twice")
			continue
		}
		seen[application.ClientID] = true
		cfg.Applications = append(cfg.Applications, application)
	}
	return cfg
}

func checkMCPApplication(application MCPApplication) string {
	if !mcpClientID.MatchString(application.ClientID) {
		return "clientId: letters, digits, dots, underscores and hyphens, at most 100"
	}
	breaks := func(c rune) bool { return unicode.IsControl(c) || unicode.In(c, unicode.Zl, unicode.Zp) }
	if application.Name == "" || !utf8.ValidString(application.Name) || application.Name != strings.TrimSpace(application.Name) ||
		strings.ContainsFunc(application.Name, breaks) || utf8.RuneCountInString(application.Name) > mcpNameLength {
		return "name: one line of at most 80 characters"
	}
	if len(application.RedirectURIs) == 0 || len(application.RedirectURIs) > maxMCPRedirectURIs {
		return "redirectUris: from 1 to 20 addresses"
	}
	for _, uri := range application.RedirectURIs {
		if !mcpRedirectURI(uri) {
			return "redirectUris: https, or http at localhost or 127.0.0.1, without a fragment"
		}
	}
	return ""
}

// mcpRedirectURI reports whether the browser may go back to an address; the sign-in applies the same rule to what an
// application asks for (auth.Application).
func mcpRedirectURI(uri string) bool {
	if len(uri) > maxMCPRedirectLength || strings.ContainsFunc(uri, func(c rune) bool { return c <= ' ' || c > '~' }) {
		return false
	}
	address, err := url.Parse(uri)
	if err != nil || !mcpHost.MatchString(address.Hostname()) || address.User != nil || strings.Contains(uri, "#") {
		return false
	}
	switch address.Scheme {
	case "https":
		return true
	case "http":
		return address.Hostname() == "localhost" || address.Hostname() == "127.0.0.1"
	}
	return false
}
