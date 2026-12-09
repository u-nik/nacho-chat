package web

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

const document = `<!doctype html><html><head>
<script id="public-config" type="application/json">"__NACHO_PUBLIC_CONFIG__"</script>
<script type="module" nonce="__NACHO_CSP_NONCE__" src="/assets/index-abc12345.js"></script>
</head><body><div id="root"></div></body></html>`

func newSite(t *testing.T, index string) (*Site, error) {
	t.Helper()
	return newSiteWith(t, index, installation.Registration{Mode: installation.RegistrationOpen})
}

func newSiteWith(t *testing.T, index string, registration installation.Registration) (*Site, error) {
	t.Helper()
	dir := t.TempDir()
	files := map[string]string{
		"index.html":                index,
		"favicon.svg":               "<svg/>",
		"sw.js":                     "self.skipWaiting()",
		"assets/index-abc12345.js":  "console.log(1)",
		"assets/index-abc12345.css": "body{}",
	}
	for name, content := range files {
		path := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	origin, err := url.Parse("https://app.nacho.example")
	if err != nil {
		t.Fatal(err)
	}
	return NewSite(dir, urls.New(origin), "https://auth.nacho.example/realms/nacho/account", "https://files.nacho.example", registration, nil)
}

func serve(site *Site, method, target string) *httptest.ResponseRecorder {
	recorder := httptest.NewRecorder()
	site.ServeHTTP(recorder, httptest.NewRequest(method, target, nil))
	return recorder
}

var nonceInPolicy = regexp.MustCompile(`script-src 'self' 'nonce-([^']+)'`)

func TestDocumentCarriesNonceAndPublicConfig(t *testing.T) {
	site, err := newSite(t, document)
	if err != nil {
		t.Fatal(err)
	}
	// Every path without a file extension is a route of the client.
	for _, target := range []string{"/", "/s/acme/c/general", "/login-failed?reason=expired", "/index.html"} {
		response := serve(site, http.MethodGet, target)
		body := response.Body.String()
		if response.Code != http.StatusOK || !strings.HasPrefix(response.Header().Get("Content-Type"), "text/html") {
			t.Fatalf("%s: status %d, type %q", target, response.Code, response.Header().Get("Content-Type"))
		}
		if strings.Contains(body, "__NACHO_") {
			t.Errorf("%s: a marker is left in the document", target)
		}
		if !strings.Contains(body, `<script id="public-config" type="application/json">{"build":"dev","accountConsoleUrl":"https://auth.nacho.example/realms/nacho/account","registration":true}</script>`) {
			t.Errorf("%s: public configuration missing: %s", target, body)
		}
		policy := response.Header().Get("Content-Security-Policy")
		match := nonceInPolicy.FindStringSubmatch(policy)
		if match == nil || !strings.Contains(body, `nonce="`+match[1]+`"`) {
			t.Errorf("%s: nonce of the policy is not the one in the document; policy %q", target, policy)
		}
		for _, directive := range []string{
			"default-src 'self'", "object-src 'none'", "frame-ancestors 'none'",
			// Uploads go to the object store, and images of messages come from there.
			"connect-src 'self' wss://app.nacho.example https://files.nacho.example",
			"img-src 'self' data: blob: https://files.nacho.example",
		} {
			if !strings.Contains(policy, directive) {
				t.Errorf("%s: policy lacks %q", target, directive)
			}
		}
		if strings.Contains(policy, "unsafe") {
			t.Errorf("%s: policy allows unsafe sources: %q", target, policy)
		}
		if response.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s: the document may be cached, but its nonce is single-use", target)
		}
	}
}

func TestEveryDocumentGetsItsOwnNonce(t *testing.T) {
	site, err := newSite(t, document)
	if err != nil {
		t.Fatal(err)
	}
	first := nonceInPolicy.FindStringSubmatch(serve(site, http.MethodGet, "/").Header().Get("Content-Security-Policy"))
	second := nonceInPolicy.FindStringSubmatch(serve(site, http.MethodGet, "/").Header().Get("Content-Security-Policy"))
	if first == nil || second == nil || first[1] == second[1] {
		t.Fatal("two documents share a nonce")
	}
}

func TestStaticFiles(t *testing.T) {
	site, err := newSite(t, document)
	if err != nil {
		t.Fatal(err)
	}

	asset := serve(site, http.MethodGet, "/assets/index-abc12345.js")
	if asset.Code != http.StatusOK || asset.Header().Get("Cache-Control") != "public, max-age=31536000, immutable" {
		t.Errorf("asset: status %d, cache %q", asset.Code, asset.Header().Get("Cache-Control"))
	}
	// A worker started from a script under assets/ may load and call nothing.
	if policy := asset.Header().Get("Content-Security-Policy"); policy != "default-src 'none'" {
		t.Errorf("asset: policy %q", policy)
	}
	// Every other file under assets/ runs nothing when opened as a page.
	if policy := serve(site, http.MethodGet, "/assets/index-abc12345.css").Header().Get("Content-Security-Policy"); policy != "default-src 'none'; sandbox" {
		t.Errorf("stylesheet: policy %q", policy)
	}
	icon := serve(site, http.MethodGet, "/favicon.svg")
	if icon.Code != http.StatusOK || icon.Header().Get("Cache-Control") != "no-cache" {
		t.Errorf("favicon: status %d, cache %q", icon.Code, icon.Header().Get("Cache-Control"))
	}
	if policy := icon.Header().Get("Content-Security-Policy"); policy != "" {
		t.Errorf("favicon: policy %q, want none", policy)
	}
	// The browser asks for the service worker again on every visit, and the worker may only call its own origin
	// and give a notification pictures from there.
	worker := serve(site, http.MethodGet, "/sw.js")
	if worker.Code != http.StatusOK || worker.Header().Get("Cache-Control") != "no-cache" {
		t.Errorf("service worker: status %d, cache %q", worker.Code, worker.Header().Get("Cache-Control"))
	}
	if got := worker.Header().Get("Content-Type"); !strings.HasPrefix(got, "text/javascript") {
		t.Errorf("service worker: content type %q", got)
	}
	if policy := worker.Header().Get("Content-Security-Policy"); policy != "default-src 'none'; connect-src 'self'; img-src 'self'" {
		t.Errorf("service worker: policy %q", policy)
	}
	// A missing file must not answer with the document: a broken script tag would load HTML.
	for _, target := range []string{"/assets/gone-000.js", "/missing.png", "/assets/../../etc/passwd.txt"} {
		if response := serve(site, http.MethodGet, target); response.Code != http.StatusNotFound {
			t.Errorf("%s: status %d, want 404", target, response.Code)
		}
	}
	if response := serve(site, http.MethodPost, "/"); response.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST /: status %d, want 405", response.Code)
	}
}

// Only where nobody registers does the client hear that there is no registration to offer.
func TestPublicConfigSaysWhetherAnybodyRegisters(t *testing.T) {
	for mode, want := range map[installation.RegistrationMode]string{
		installation.RegistrationOpen:    `"registration":true`,
		installation.RegistrationDomains: `"registration":true`,
		installation.RegistrationOff:     `"registration":false`,
	} {
		site, err := newSiteWith(t, document, installation.Registration{Mode: mode, Domains: []string{"example.com"}})
		if err != nil {
			t.Fatal(err)
		}
		body := serve(site, http.MethodGet, "/").Body.String()
		if !strings.Contains(body, want) {
			t.Errorf("%s: public configuration lacks %s: %s", mode, want, body)
		}
		// Which domains may register is Keycloak's business; the page does not list them.
		if strings.Contains(body, "example.com") {
			t.Errorf("%s: the page names the domains: %s", mode, body)
		}
	}
}

func TestNewSiteRefusesDocumentWithoutMarkers(t *testing.T) {
	for name, index := range map[string]string{
		"no nonce":  strings.ReplaceAll(document, "__NACHO_CSP_NONCE__", ""),
		"no config": strings.ReplaceAll(document, `"__NACHO_PUBLIC_CONFIG__"`, "{}"),
	} {
		if _, err := newSite(t, index); err == nil {
			t.Errorf("%s: NewSite accepted the document", name)
		}
	}
}
